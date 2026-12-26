// Enterprise Integration Patterns (enterpriseintegrationpatterns.com) Core Engine:
// - Envelope Wrapper (createEnvelope)
// - Idempotent Receiver / Deduplicator (extractRoadmapIdFromBody, IdempotencyLedger, reconcileHumanPins)
// - Scatter-Gather Coordinator (buildAgentPrompts, ScatterGatherCoordinator)
// - Aggregator (ProposalAggregator / mergeProposals)
// - Content-Based Router (SyncCommandRouter -> declarative SyncCommand[])
// 100% browser-native strict TypeScript — zero Node.js imports.

import type { DomainEventBus } from './event-bus.mts';
import { DeadLetterChannel, hasCompletionInputs, resolveAutonomyPolicy, validateRegistry } from './pipeline.mts';
import { renderDiscussionBody, renderIssueBody } from './renderers.mts';
import {
  CRITIQUE_VOTES,
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PROMOTE_TIERS,
  SCHEMA_VERSION,
  STANDARD_LABELS,
  isStepHorizon,
  isStepTier,
  nextStepId,
  normalizeStep,
  type AutonomyMode,
  type ConsensusVerdict,
  type DeadLetterEntry,
  type EnvelopeProducer,
  type HumanPinEvent,
  type MergeDelta,
  type NorthstarEnvelope,
  type ProposalInput,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type RoadmapStep,
  type RoadmapStepInput,
  type StepTier,
  type SyncCommand,
  type ValidationResult,
} from './types.mts';

let envelopeSeq = 0;

/** EIP Envelope Wrapper creating immutable correlation-tracked envelopes. */
export function createEnvelope<TPayload>(
  producer: EnvelopeProducer,
  channel: string,
  payload: TPayload,
  options: { readonly correlationId?: string | undefined; readonly causationId?: string | null | undefined } = {},
): NorthstarEnvelope<TPayload> {
  envelopeSeq += 1;
  const id = `env-${Date.now()}-${envelopeSeq}`;
  return Object.freeze({
    id,
    correlationId: options.correlationId ?? id,
    causationId: options.causationId ?? null,
    producer,
    channel,
    timestamp: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    payload,
  });
}

/** EIP Idempotent Receiver: extracts canonical rm-NNN correlation marker from GitHub bodies. */
export function extractRoadmapIdFromBody(body = ''): string | null {
  const match = /<!--\s*roadmap-id:\s*(rm-\d{3,})\s*-->/i.exec(body);
  return match && match[1] ? match[1].toLowerCase() : null;
}

/** EIP Idempotent Receiver / Deduplicator bounded TTL set. */
export class IdempotencyLedger {
  readonly #seen = new Map<string, number>();
  readonly #maxEntries: number;

  constructor(maxEntries = 1000) {
    this.#maxEntries = maxEntries;
  }

  has(key: string): boolean {
    return this.#seen.has(key);
  }

  /** Returns true if key is new and recorded; false if duplicate. */
  recordIfNew(key: string, nowMs = Date.now()): boolean {
    if (this.#seen.has(key)) return false;
    this.#seen.set(key, nowMs);
    if (this.#seen.size > this.#maxEntries) {
      const oldest = this.#seen.keys().next().value;
      if (oldest !== undefined) this.#seen.delete(oldest);
    }
    return true;
  }

  size(): number {
    return this.#seen.size;
  }
}

export function labelsForStep(stepInput: RoadmapStepInput): string[] {
  const s = normalizeStep(stepInput);
  const labels = ['roadmap:step', `tier:${s.tier}`, `horizon:${s.horizon}`];
  if (s.status === 'blocked') labels.push('status:blocked');
  if (s.status === 'parked') labels.push('status:parked');
  if (s.consensus.verdict === 'split-needs-human') labels.push('needs:human-decision');
  if (!s.human_pin) labels.push('origin:swarm');
  return [...new Set(labels)];
}

const managedLabels = new Set(STANDARD_LABELS.map(label => label.name));

export interface LabelComparison {
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly conflict: Pick<HumanPinEvent, 'from' | 'to'> | null;
}

/** Only declared labels belong to Northstar. A custom label may share a prefix. */
export function compareIssueLabels(
  step: RoadmapStep, observed: readonly string[], approvedBase?: RoadmapStep,
): LabelComparison {
  const desired = labelsForStep(step);
  const current = new Set(observed.filter(name => managedLabels.has(name)));
  const remove = [...current].filter(name => !desired.includes(name));
  const add = desired.filter(name => !current.has(name));
  const locked = step.human_pin;
  const from: string[] = [];
  const to: string[] = [];
  for (const field of ['tier', 'horizon', 'status'] as const) {
    const labels = [...current].filter(name => name.startsWith(field + ':'));
    const expected = field + ':' + step[field];
    // A human upsert can replace the reviewed value, never a third value edited since review.
    const matchesBase = approvedBase && labels.includes(field + ':' + approvedBase[field]);
    if (labels.length > 1 || (locked && labels.length && !labels.includes(expected) && !matchesBase)) {
      from.push(expected);
      to.push(...labels.sort());
    }
  }
  return { add, remove, conflict: from.length ? { from: from.join(', '), to: to.join(', ') } : null };
}

export interface ReconcileIssueInput {
  readonly number: number;
  readonly state: string;
  readonly body?: string | null | undefined;
  readonly labels?: readonly (string | { readonly name: string })[] | undefined;
  readonly milestone?: { readonly title?: string | null | undefined } | null | undefined;
}

export interface ReconcileDiscussionInput {
  readonly number: number;
  readonly body?: string | null | undefined;
  readonly reactions?: Readonly<Record<string, number>> | undefined;
}

/**
 * Two-way human steering reconciliation: inspects GitHub Issues & Discussions
 * and updates RoadmapRegistry steps while marking human edits with human_pin: true.
 */
export function reconcileHumanPins(
  registry: RoadmapRegistry | RoadmapRegistryInput,
  githubIssues: readonly ReconcileIssueInput[] = [],
  githubDiscussions: readonly ReconcileDiscussionInput[] = [],
  bus?: DomainEventBus,
): { readonly registry: RoadmapRegistry; readonly pinEvents: HumanPinEvent[] } {
  const cloned: RoadmapRegistry = {
    schema_version: registry.schema_version ?? SCHEMA_VERSION,
    repo: registry.repo ?? 'owner/repo',
    last_run_at: registry.last_run_at ?? new Date().toISOString(),
    last_analyzed_sha: registry.last_analyzed_sha ?? null,
    autonomy_mode: registry.autonomy_mode ?? DEFAULT_AUTONOMY_MODE,
    north_stars: [...(registry.north_stars ?? [])],
    steps: (registry.steps ?? []).map((s) => normalizeStep(s)),
  };
  const byId = new Map<string, RoadmapStep>(cloned.steps.map((s) => [s.id, s]));
  const pinEvents: HumanPinEvent[] = [];
  const conflicted = new Set<string>();

  const emitPin = (evt: HumanPinEvent): void => {
    pinEvents.push(evt);
    bus?.emit('human-pin:detected', evt);
  };

  for (const issue of githubIssues) {
    const matchedByBody = extractRoadmapIdFromBody(issue.body ?? '');
    const matchedByNum = cloned.steps.find((s) => s.github.issue === issue.number)?.id ?? null;
    const id = matchedByBody ?? matchedByNum;
    if (!id) continue;
    const step = byId.get(id);
    if (!step) continue;

    const labelNames = (issue.labels ?? []).map(l => typeof l === 'string' ? l : l.name)
      .filter(name => managedLabels.has(name));
    const { conflict } = compareIssueLabels(step, labelNames);
    if (conflict) {
      conflicted.add(id);
      emitPin({ id, source: `issue#${issue.number}`, field: 'steering_conflict', ...conflict });
      continue;
    }
    step.github.issue = issue.number;
    const milestone = issue.milestone === null ? null : issue.milestone?.title;
    if ((milestone === null && issue.milestone === null || typeof milestone === 'string' && milestone.trim()) &&
        milestone !== step.github.milestone) {
      if (step.human_pin || ['blocked', 'parked', 'shipped'].includes(step.status)) {
        conflicted.add(id);
        emitPin({ id, source: `issue#${issue.number}`, field: 'steering_conflict',
          from: 'milestone:' + (step.github.milestone ?? ''), to: 'milestone:' + (milestone ?? '') });
      } else {
        step.github.milestone = milestone;
      }
    }
    const tiers = labelNames.filter(name => name.startsWith('tier:'));
    const horizons = labelNames.filter(name => name.startsWith('horizon:'));
    const parked = labelNames.includes('status:parked');
    const blocked = labelNames.includes('status:blocked');
    const [tierLabel] = tiers;
    if (tierLabel) {
      const candidate = tierLabel.slice('tier:'.length);
      if (isStepTier(candidate) && candidate !== step.tier) {
        emitPin({ id, source: `issue#${issue.number}`, field: 'tier', from: step.tier, to: candidate });
        step.tier = candidate;
        step.human_pin = true;
      }
    }

    const [horizonLabel] = horizons;
    if (horizonLabel) {
      const candidate = horizonLabel.slice('horizon:'.length);
      if (isStepHorizon(candidate) && candidate !== step.horizon) {
        emitPin({ id, source: `issue#${issue.number}`, field: 'horizon', from: step.horizon, to: candidate });
        step.horizon = candidate;
        step.human_pin = true;
      }
    }

    if (parked && step.status !== 'parked') {
      emitPin({ id, source: `issue#${issue.number}`, field: 'status', from: step.status, to: 'parked' });
      step.status = 'parked';
      step.human_pin = true;
    } else if (blocked && step.status !== 'blocked') {
      emitPin({ id, source: `issue#${issue.number}`, field: 'status', from: step.status, to: 'blocked' });
      step.status = 'blocked';
      step.human_pin = true;
    }

    if (issue.state.toUpperCase() === 'CLOSED' && step.status !== 'shipped' && step.status !== 'superseded') {
      emitPin({
        id,
        source: `issue#${issue.number}`,
        field: 'closed_issue_needs_verification',
        from: step.status,
        to: 'verify-shipped',
      });
    }
  }

  for (const disc of githubDiscussions) {
    const id = extractRoadmapIdFromBody(disc.body ?? '');
    if (!id) continue;
    const step = byId.get(id);
    if (!step) continue;

    if (conflicted.has(id)) continue;
    step.github.discussion = disc.number;
    const reactions = disc.reactions ?? {};
    const rockets = (reactions.ROCKET ?? 0) + (reactions.rocket ?? 0);
    const thumbsDown = (reactions.THUMBS_DOWN ?? 0) + (reactions.thumbs_down ?? 0);
    if (rockets > 0 && thumbsDown > 0) {
      emitPin({ id, source: `discussion#${disc.number}`, field: 'steering_conflict', from: 'conflicting-reactions', to: 'needs-human' });
      continue;
    }
    if (step.human_pin || step.status === 'shipped' || step.status === 'superseded' ||
      step.status === 'blocked' || step.status === 'parked') continue;
    if (rockets > 0 && (step.tier === 'maybe-later' || step.tier === 'moonshot' || step.status === 'idea')) {
      emitPin({ id, source: `discussion#${disc.number}`, field: 'reaction_promote', from: step.tier, to: 'very-important' });
      step.tier = 'very-important';
      if (step.status === 'idea') step.status = 'proposed';
      step.human_pin = true;
    } else if (thumbsDown > 0) {
      emitPin({ id, source: `discussion#${disc.number}`, field: 'reaction_reject', from: step.status, to: 'parked' });
      step.status = 'parked';
      step.human_pin = true;
    }
  }

  return { registry: cloned, pinEvents };
}

/** EIP Scatter-Gather prompt builder for Round 1 parallel broadcast & Round 2 critique gather. */
export function buildAgentPrompts({
  repo = 'owner/repo',
  focusPrompt = '',
  dossierSummary = '',
}: {
  readonly repo?: string | undefined;
  readonly focusPrompt?: string | undefined;
  readonly dossierSummary?: string | undefined;
} = {}): {
  readonly round1: {
    readonly claude_strategist: string;
    readonly codex_auditor: string;
    readonly antigravity_explorer: string;
  };
  readonly round2_cross_critique: string;
} {
  const contract = [
    'Return structured JSON with keys: `proposals` (array of step mutations), `drift_notes` (string[]), `trajectory_proposals` (string[]), `questions_for_human` (string[]).',
    'Each proposal must include: `action` (add|update|mark-shipped|promote|defer|resurface|supersede), `id` (existing rm-NNN or "NEW"), `title`, `summary`, `rationale`, `north_stars` (NS-N[]), `tier`, `status`, `horizon`, `effort`, `impact`, `confidence`, `risk`, `risk_note`, `tags`, `depends_on`, `synergizes_with`, `exit_criteria`, `revisit_trigger`, `shipped_evidence`, and `agent_note`.',
  ].join(' ');

  return {
    round1: {
      claude_strategist: [
        `You are the **Strategic Trajectory Architect (Claude)** in a Northstar tri-agent roadmap swarm for \`${repo}\`.`,
        `Focus: ${focusPrompt || 'Strategic North Star alignment, emergent leverage, and trigger resurfacing.'}`,
        'Audit progress against every North Star objective in Trajectory.md, identify emergent capabilities unlocked by recent commits/PRs, check whether any `maybe-later`/`moonshot`/`parked` step `revisit_trigger` has fired, and detect Trajectory Drift.',
        contract,
        dossierSummary ? `\nReality Dossier:\n${dossierSummary}` : '',
      ].join('\n\n'),
      codex_auditor: [
        `You are the **Engineering Reality & Dependency Auditor (Codex)** in a Northstar tri-agent roadmap swarm for \`${repo}\`.`,
        `Focus: ${focusPrompt || 'Code-grounded shipped verification, hidden prerequisites, effort/risk realism, and Non-Goal defense.'}`,
        'Inspect the repository read-only. Verify whether active steps genuinely satisfy their `exit_criteria` in code/commits/tests before marking `shipped`. Catch missing technical dependencies, underestimated complexity, and Non-Goal violations.',
        contract,
        dossierSummary ? `\nReality Dossier:\n${dossierSummary}` : '',
      ].join('\n\n'),
      antigravity_explorer: [
        `You are the **Possibilities & Ecosystem Explorer (Antigravity)** in a Northstar tri-agent roadmap swarm for \`${repo}\`.`,
        `Focus: ${focusPrompt || 'Divergent high-leverage brainstorming, cross-tool integrations, and constructive trajectory challenges.'}`,
        'Propose non-obvious `moonshot` and `maybe-later` ideas (each with a concrete `revisit_trigger`) that could leapfrog toward a North Star, identify synergies across existing steps, and raise 1–2 respectful "Challenge the Trajectory" questions for the human owner.',
        contract,
        dossierSummary ? `\nReality Dossier:\n${dossierSummary}` : '',
      ].join('\n\n'),
    },
    round2_cross_critique: [
      'Round 2 Cross-Critique: Review the Round 1 proposals from the other two agents.',
      'For each key proposal, return `{ id_or_title, vote: "ENDORSE" | "REFINE" | "DEFER_MAYBE_LATER" | "REJECT_NON_GOAL" | "ESCALATE_TO_HUMAN", note, dependency_fixes: [] }`.',
      'Be concrete, preserve Trajectory Non-Goals, and explicitly state where you disagree so genuine splits surface cleanly as `split-needs-human`.',
    ].join('\n'),
  };
}

export type ProposalDecision = Exclude<ConsensusVerdict, 'majority'> | 'rejected';

/** Count one vote per named role. Missing and malformed ballots never imply agreement. */
export function evaluateProposalVotes(votes: ProposalInput['votes']): ProposalDecision {
  if (!votes || typeof votes !== 'object' || Array.isArray(votes)) return 'unreviewed';
  const ballots = Object.entries(votes);
  if (ballots.some(([role, vote]) =>
    (role !== 'claude' && role !== 'codex' && role !== 'antigravity') || !CRITIQUE_VOTES.includes(vote))) {
    return 'unreviewed';
  }
  const values = ballots.map(([, vote]) => vote);
  if (values.includes('ESCALATE_TO_HUMAN')) return 'split-needs-human';
  if (values.filter((vote) => vote === 'REJECT_NON_GOAL').length >= 2) return 'rejected';
  const support = values.filter((vote) => vote === 'ENDORSE' || vote === 'REFINE').length;
  if (support === 3) return 'unanimous';
  if (support < values.length && (support > 0 || new Set(values).size > 1)) return 'split-needs-human';
  return 'unreviewed';
}

function canComplete(repo: string, step: RoadmapStep | undefined, proposal: ProposalInput, decision: ProposalDecision): boolean {
  if (!step || step.status === 'superseded') return false;
  if (proposal.votes !== undefined && decision !== 'unanimous') return false;
  // The same proposal must never redefine what counts as completion.
  const criteria = proposal.exit_criteria;
  if (criteria !== undefined && (!Array.isArray(criteria) || criteria.length !== step.exit_criteria.length ||
    criteria.some((criterion, index) => criterion !== step.exit_criteria[index]))) return false;
  return hasCompletionInputs(repo, {
    exit_criteria: step.exit_criteria,
    shipped_evidence: proposal.shipped_evidence ?? [],
  });
}

export interface ProposalBatch {
  readonly proposals: readonly ProposalInput[];
  readonly today?: string | undefined;
}

export interface ProposalMergeResult {
  readonly registry: RoadmapRegistry;
  readonly delta: MergeDelta;
  readonly validation: ValidationResult;
  readonly deadLetters: readonly DeadLetterEntry[];
}

/** EIP Aggregator: correlates tri-agent proposals & votes, enforces human_pin, records DLQ rejections. */
export class ProposalAggregator {
  readonly #dlq: DeadLetterChannel;
  readonly #bus: DomainEventBus | undefined;

  constructor(options: { readonly dlq?: DeadLetterChannel | undefined; readonly bus?: DomainEventBus | undefined } = {}) {
    this.#bus = options.bus;
    this.#dlq = options.dlq ?? new DeadLetterChannel(options.bus);
  }

  aggregate(
    baseRegistry: RoadmapRegistry | RoadmapRegistryInput,
    options: ProposalBatch,
  ): ProposalMergeResult {
    const today = options.today ?? new Date().toISOString().slice(0, 10);
    const registry: RoadmapRegistry = {
      schema_version: baseRegistry.schema_version ?? SCHEMA_VERSION,
      repo: baseRegistry.repo ?? 'owner/repo',
      last_run_at: baseRegistry.last_run_at ?? new Date().toISOString(),
      last_analyzed_sha: baseRegistry.last_analyzed_sha ?? null,
      autonomy_mode: baseRegistry.autonomy_mode ?? DEFAULT_AUTONOMY_MODE,
      north_stars: [...(baseRegistry.north_stars ?? [])],
      steps: (baseRegistry.steps ?? []).map((s) => normalizeStep(s)),
    };
    const byId = new Map<string, RoadmapStep>(registry.steps.map((s) => [s.id, s]));
    // Publication checks need every rejection in this batch even when the shared history wraps.
    const deadLetters: DeadLetterEntry[] = [];
    const reject = (reason: string, summary: string): void => {
      deadLetters.push(this.#dlq.record('proposal-aggregator', reason, summary));
    };
    const shipped: string[] = [];
    const added: string[] = [];
    const promoted: string[] = [];
    const resurfaced: string[] = [];
    const updated: string[] = [];
    const skippedPinned: string[] = [];

    for (const prop of options.proposals) {
      const action = prop.action ?? 'update';
      const decision = evaluateProposalVotes(prop.votes);
      if (decision === 'rejected') {
        reject('majority-rejected-non-goal', `${prop.id ?? 'NEW'}: ${prop.title ?? 'untitled'}`);
        continue;
      }

      const existing = prop.id ? byId.get(prop.id) : undefined;
      if (existing && action === 'add') {
        reject('duplicate-step', existing.id);
        continue;
      }
      const completion = action === 'mark-shipped' || prop.status === 'shipped';
      if (existing?.human_pin || existing?.status === 'parked' || existing?.status === 'blocked') {
        skippedPinned.push(existing.id);
        continue;
      }
      if (completion && !canComplete(registry.repo, existing, prop, decision)) {
        reject('unverified-completion', prop.id ?? 'NEW');
        continue;
      }
      if (!existing) {
        const id = prop.id && prop.id !== 'NEW' && !byId.has(prop.id) ? prop.id : nextStepId(registry.steps);
        const step = normalizeStep({
          ...prop,
          id,
          consensus: {
            verdict: decision,
            claude: prop.consensus?.claude ?? '',
            codex: prop.consensus?.codex ?? '',
            antigravity: prop.consensus?.antigravity ?? '',
          },
          updated_at: today,
        });
        registry.steps.push(step);
        byId.set(id, step);
        added.push(id);
        continue;
      }

      if (prop.consensus || prop.votes !== undefined) {
        existing.consensus = {
          verdict: prop.votes === undefined ? existing.consensus.verdict : decision,
          claude: prop.consensus?.claude || existing.consensus.claude,
          codex: prop.consensus?.codex || existing.consensus.codex,
          antigravity: prop.consensus?.antigravity || existing.consensus.antigravity,
        };
      }

      if (prop.votes !== undefined && decision !== 'unanimous') continue;

      const prevTier = existing.tier;
      const prevStatus = existing.status;
      if (prop.title) existing.title = prop.title;
      if (prop.summary) existing.summary = prop.summary;
      if (prop.rationale) existing.rationale = prop.rationale;
      if (Array.isArray(prop.north_stars) && prop.north_stars.length > 0) existing.north_stars = [...prop.north_stars];
      if (prop.tier && isStepTier(prop.tier)) existing.tier = prop.tier;
      if (prop.status) existing.status = prop.status;
      if (prop.horizon && isStepHorizon(prop.horizon)) existing.horizon = prop.horizon;
      if (prop.effort) existing.effort = prop.effort;
      if (prop.impact) existing.impact = prop.impact;
      if (prop.confidence) existing.confidence = prop.confidence;
      if (prop.risk) existing.risk = prop.risk;
      if (prop.risk_note) existing.risk_note = prop.risk_note;
      if (Array.isArray(prop.depends_on)) existing.depends_on = [...prop.depends_on];
      if (Array.isArray(prop.synergizes_with)) existing.synergizes_with = [...prop.synergizes_with];
      if (!completion && Array.isArray(prop.exit_criteria) && prop.exit_criteria.length > 0) existing.exit_criteria = [...prop.exit_criteria];
      if (prop.revisit_trigger !== undefined) existing.revisit_trigger = prop.revisit_trigger;
      if (Array.isArray(prop.shipped_evidence) && prop.shipped_evidence.length > 0) {
        existing.shipped_evidence = [...new Set([...existing.shipped_evidence, ...prop.shipped_evidence])];
      }
      existing.updated_at = today;

      if (action === 'mark-shipped' || (existing.status === 'shipped' && prevStatus !== 'shipped')) {
        existing.status = 'shipped';
        shipped.push(existing.id);
      } else if (
        action === 'resurface' ||
        (prevTier === 'maybe-later' && existing.status !== 'parked' && existing.tier !== 'maybe-later')
      ) {
        resurfaced.push(existing.id);
      } else if (action === 'promote') {
        promoted.push(existing.id);
      } else {
        updated.push(existing.id);
      }
    }

    const delta: MergeDelta = { shipped, added, promoted, resurfaced, updated, skippedPinned };
    const validation = validateRegistry(registry, this.#bus);
    this.#bus?.emit('proposal:merged', { delta, deadLetterCount: deadLetters.length });
    return { registry, delta, validation, deadLetters };
  }
}

export function mergeProposals(
  baseRegistry: RoadmapRegistry | RoadmapRegistryInput,
  options: ProposalBatch & { readonly bus?: DomainEventBus | undefined },
): ProposalMergeResult {
  return new ProposalAggregator({ bus: options.bus }).aggregate(baseRegistry, options);
}

/**
 * EIP Content-Based Router + GoF Command Planner:
 * Inspects a validated RoadmapRegistry and emits declarative SyncCommand[] routed
 * across Labels, Milestones, Issues, Discussions, Projects v2, and Wiki.
 */
export class SyncCommandRouter {
  plan(options: {
    readonly registry: RoadmapRegistry;
    readonly autonomyMode?: AutonomyMode | undefined;
    readonly promoteTiers?: readonly StepTier[] | undefined;
    readonly useDiscussions?: boolean | undefined;
    readonly discussionsEnabled?: boolean | undefined;
    readonly projectNumber?: string | null | undefined;
    readonly existingIssueByStep?: ReadonlyMap<string, number> | undefined;
    readonly existingDiscussionByStep?: ReadonlySet<string> | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  }): SyncCommand[] {
    const mode = options.autonomyMode ?? DEFAULT_AUTONOMY_MODE;
    const policy = resolveAutonomyPolicy(mode);
    const promoteTiers = options.promoteTiers ?? DEFAULT_PROMOTE_TIERS;
    const commands: SyncCommand[] = [];

    for (const label of STANDARD_LABELS) {
      commands.push({ kind: 'EnsureLabel', label });
    }

    const milestonesSeen = new Set<string>();
    const stepToIssue: Record<string, number> = {};
    for (const step of options.registry.steps) {
      const existingNum = options.existingIssueByStep?.get(step.id) ?? step.github.issue;
      if (existingNum) stepToIssue[step.id] = existingNum;
      if (!existingNum && step.github.milestone && !milestonesSeen.has(step.github.milestone)) {
        milestonesSeen.add(step.github.milestone);
        commands.push({ kind: 'EnsureMilestone', title: step.github.milestone });
      }
    }

    for (const step of options.registry.steps) {
      if (step.status === 'superseded') continue;
      const issueNum = stepToIssue[step.id] ?? null;
      const shouldHaveIssue =
        promoteTiers.includes(step.tier) ||
        step.status === 'in-progress' ||
        step.status === 'ready' ||
        issueNum !== null;

      if (shouldHaveIssue) {
        commands.push({
          kind: 'UpsertIssue',
          stepId: step.id,
          issueNumber: issueNum,
          title: `[${step.id}] ${step.title}`,
          body: renderIssueBody(step, { repo: options.registry.repo, stepToIssue, pageUrls: options.pageUrls }),
          labels: labelsForStep(step),
          milestone: issueNum === null ? step.github.milestone : null,
          closeAsCompleted: step.status === 'shipped' && hasCompletionInputs(options.registry.repo, step),
          requiresApproval: issueNum === null && !policy.allowsNewIssueCreation,
        });
      }

      if (
        options.useDiscussions !== false &&
        options.discussionsEnabled &&
        (step.tier === 'moonshot' || step.tier === 'maybe-later' || step.consensus.verdict === 'split-needs-human') &&
        step.status !== 'shipped' &&
        !options.existingDiscussionByStep?.has(step.id)
      ) {
        const discussionKind = step.consensus.verdict === 'split-needs-human' ? 'debate' : 'brainstorm';
        commands.push({
          kind: 'CreateDiscussion',
          stepId: step.id,
          title: `[Northstar ${discussionKind}] ${step.id}: ${step.title}`,
          body: renderDiscussionBody(step, { repo: options.registry.repo, kind: discussionKind, pageUrls: options.pageUrls }),
          discussionKind,
        });
      }

      if (
        options.projectNumber &&
        options.projectNumber !== 'none' &&
        options.projectNumber !== 'auto' &&
        policy.allowsProjectSync &&
        shouldHaveIssue &&
        (issueNum !== null || policy.allowsNewIssueCreation)
      ) {
        // A null number is resolved from this step's preceding UpsertIssue in the same sync.
        commands.push({
          kind: 'SyncProjectItem',
          stepId: step.id,
          projectNumber: options.projectNumber,
          issueNumber: issueNum,
        });
      }
    }

    return commands;
  }
}
