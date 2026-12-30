// GoF Chain of Responsibility (Validation & Publish Admission Pipeline),
// GoF Strategy + Fixed Factory Registry (Autonomy Policies),
// EIP Control Bus, and EIP Dead Letter Channel — 100% browser-native strict TS.

import { findCycles } from './dag.mts';
import { RecentHistory, type DomainEventBus } from './event-bus.mts';
import {
  AUTONOMY_MODES,
  CONFIDENCES,
  EFFORTS,
  HORIZONS,
  IMPACTS,
  NORTH_STAR_PATTERN,
  RISKS,
  SCHEMA_VERSION,
  STATUSES,
  STEP_ID_PATTERN,
  TIERS,
  VERDICTS,
  type AutonomyMode,
  type DeadLetterEntry,
  type HygieneFinding,
  type PayloadSanitizerPort,
  type PayloadScanResult,
  type RoadmapRegistryInput,
  type RoadmapStepInput,
  type ValidationResult,
} from './types.mts';

interface LeakPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly isPath?: boolean;
}

const SECRET_PATTERNS: readonly LeakPattern[] = [
  { name: 'github-token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'github-pat', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'private-key', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g },
  { name: 'aws-access-key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'api-secret-key', regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'slack-token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'bearer-secret', regex: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}/gi },
  { name: 'personal-macos-path', regex: /\/Users\/[A-Za-z0-9._-]+\//g, isPath: true },
  { name: 'personal-linux-path', regex: /\/home\/[A-Za-z0-9._-]+\//g, isPath: true },
  { name: 'personal-windows-path', regex: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g, isPath: true },
];

const MAX_FINDINGS = 25;
const MAX_PATH_EXCERPT = 80;

function formatLeakExcerpt(pattern: LeakPattern, match: RegExpExecArray, text: string): string {
  if (!pattern.isPath) return `${match[0].slice(0, 12)}...`;
  const rest = text.slice(match.index);
  const token = /^[^\s"'`<>()[\]{},;]+/.exec(rest)?.[0] ?? match[0];
  return token.length > MAX_PATH_EXCERPT ? `${token.slice(0, MAX_PATH_EXCERPT)}...` : token;
}

export function scanTextForLeaks(
  text: string,
  source = 'payload',
  context?: { readonly stepId?: string | undefined; readonly field?: string | undefined },
): HygieneFinding[] {
  if (!text) return [];
  const findings: HygieneFinding[] = [];
  for (const pattern of SECRET_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      findings.push({
        rule: pattern.name,
        source,
        excerpt: formatLeakExcerpt(pattern, match, text),
        ...(context?.stepId !== undefined ? { stepId: context.stepId } : {}),
        ...(context?.field !== undefined ? { field: context.field } : {}),
      });
      if (findings.length >= MAX_FINDINGS) return findings;
    }
  }
  return findings;
}

export function scanRegistryForLeaks(
  registry: RoadmapRegistryInput | null | undefined,
  source = 'Roadmap-Registry.md',
): HygieneFinding[] {
  if (!registry || typeof registry !== 'object') return [];
  const findings: HygieneFinding[] = [];
  const pushText = (value: unknown, field: string, stepId?: string): void => {
    if (findings.length >= MAX_FINDINGS || typeof value !== 'string' || !value) return;
    const remaining = MAX_FINDINGS - findings.length;
    findings.push(...scanTextForLeaks(value, source, { stepId, field }).slice(0, remaining));
  };
  const pushList = (value: unknown, field: string, stepId?: string): void => {
    if (!Array.isArray(value)) return;
    for (let i = 0; i < value.length && findings.length < MAX_FINDINGS; i += 1) {
      pushText(value[i], `${field}[${i}]`, stepId);
    }
  };

  pushText(registry.repo, 'repo');
  pushText(registry.last_run_at, 'last_run_at');
  pushText(registry.last_analyzed_sha, 'last_analyzed_sha');

  if (Array.isArray(registry.north_stars)) {
    for (let i = 0; i < registry.north_stars.length && findings.length < MAX_FINDINGS; i += 1) {
      const ns = registry.north_stars[i];
      if (!ns || typeof ns !== 'object') continue;
      pushText(ns.id, `north_stars[${i}].id`);
      pushText(ns.title, `north_stars[${i}].title`);
      pushText(ns.outcome, `north_stars[${i}].outcome`);
    }
  }

  if (Array.isArray(registry.steps)) {
    for (let i = 0; i < registry.steps.length && findings.length < MAX_FINDINGS; i += 1) {
      const step = registry.steps[i];
      if (!step || typeof step !== 'object') continue;
      const stepId = typeof step.id === 'string' && step.id.trim() ? step.id.trim() : `steps[${i}]`;
      pushText(step.id, 'id', stepId);
      pushText(step.title, 'title', stepId);
      pushText(step.summary, 'summary', stepId);
      pushText(step.rationale, 'rationale', stepId);
      pushText(step.risk_note, 'risk_note', stepId);
      pushText(step.revisit_trigger, 'revisit_trigger', stepId);
      pushText(step.superseded_by, 'superseded_by', stepId);
      pushText(step.updated_at, 'updated_at', stepId);
      pushList(step.north_stars, 'north_stars', stepId);
      pushList(step.tags, 'tags', stepId);
      pushList(step.depends_on, 'depends_on', stepId);
      pushList(step.synergizes_with, 'synergizes_with', stepId);
      pushList(step.exit_criteria, 'exit_criteria', stepId);
      pushList(step.shipped_evidence, 'shipped_evidence', stepId);
      if (step.github && typeof step.github === 'object') {
        pushText(step.github.milestone, 'github.milestone', stepId);
        pushText(step.github.project_item_id, 'github.project_item_id', stepId);
      }
      if (step.consensus && typeof step.consensus === 'object') {
        pushText(step.consensus.claude, 'consensus.claude', stepId);
        pushText(step.consensus.codex, 'consensus.codex', stepId);
        pushText(step.consensus.antigravity, 'consensus.antigravity', stepId);
      }
    }
  }
  return findings;
}

export function formatHygieneFindingsSummary(findings: readonly HygieneFinding[]): string {
  return findings
    .slice(0, 5)
    .map((f) => {
      const loc = f.stepId && f.field
        ? `${f.stepId}.${f.field}`
        : f.field ?? f.stepId ?? f.source;
      return `${loc} (${f.rule}: "${f.excerpt}")`;
    })
    .join('; ');
}

export function scanPayloadMap(filesMap: Readonly<Record<string, string>>): PayloadScanResult {
  const findings: HygieneFinding[] = [];
  for (const [name, content] of Object.entries(filesMap)) {
    findings.push(...scanTextForLeaks(content, name));
  }
  return { ok: findings.length === 0, findings, provider: 'builtin-regex-fallback' };
}

/** GoF Strategy: built-in browser-native regex sanitizer fallback when no dlp-sanitizer@0.1 SPI provider is installed. */
export class BuiltinPayloadSanitizerStrategy implements PayloadSanitizerPort {
  readonly id = 'builtin-regex-fallback';

  scanPayloadMap(filesMap: Readonly<Record<string, string>>): PayloadScanResult {
    return scanPayloadMap(filesMap);
  }
}

/** EIP Dead Letter / Invalid Message Channel collecting rejected or invalid payloads. */
export class DeadLetterChannel {
  readonly #entries = new RecentHistory<DeadLetterEntry>(256);
  #sequence = 0;
  readonly #bus: DomainEventBus | undefined;

  constructor(bus?: DomainEventBus) {
    this.#bus = bus;
  }

  record(channel: string, reason: string, payloadSummary: string): DeadLetterEntry {
    const entry: DeadLetterEntry = {
      id: `dlq-${++this.#sequence}`,
      channel,
      reason,
      timestamp: new Date().toISOString(),
      payloadSummary,
    };
    this.#entries.push(entry);
    this.#bus?.emit('dead-letter:recorded', entry);
    return entry;
  }

  entries(): readonly DeadLetterEntry[] {
    return this.#entries.snapshot();
  }
}

export type CompletionReference =
  | { readonly kind: 'commit'; readonly value: string }
  | { readonly kind: 'pull'; readonly value: number }
  | { readonly kind: 'release'; readonly value: string };

/** Parse only repository-local references. Existence and completion require runtime verification. */
export function completionEvidence(repo: string, evidence: string): CompletionReference | null {
  if (typeof repo !== 'string' || typeof evidence !== 'string') return null;
  const text = evidence.trim();
  const link = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|commit|releases\/tag)\/([^/?#\s]+)\/?$/i.exec(text);
  if (link && link[1]?.toLowerCase() !== repo.toLowerCase()) return null;
  const resource = link?.[2]?.toLowerCase();
  const token = link?.[3] ?? text;
  const pull = /^(?:PR\s*|([\w.-]+\/[\w.-]+))?#([1-9]\d*)$/i.exec(text);
  if (pull || resource === 'pull') {
    if (pull?.[1] && pull[1].toLowerCase() !== repo.toLowerCase()) return null;
    const digits = pull?.[2] ?? token;
    const number = Number(digits);
    return /^[1-9]\d*$/.test(digits) && Number.isSafeInteger(number) ? { kind: 'pull', value: number } : null;
  }
  if (!resource || resource === 'commit') {
    const sha = /^(?:commit\s+)?([0-9a-f]{7,40})$/i.exec(token)?.[1];
    if (sha && !/^0+$/.test(sha)) return { kind: 'commit', value: sha.toLowerCase() };
  }
  if (!resource || resource === 'releases/tag') {
    const tag = /^(?:release\s+)?(v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/i.exec(token)?.[1];
    if (tag) return { kind: 'release', value: tag };
  }
  return null;
}

export function hasCompletionInputs(repo: string, step: RoadmapStepInput): boolean {
  return Array.isArray(step.exit_criteria) && step.exit_criteria.length > 0 &&
    step.exit_criteria.every((criterion) => typeof criterion === 'string' && criterion.trim().length > 0) &&
    Array.isArray(step.shipped_evidence) && step.shipped_evidence.length > 0 &&
    step.shipped_evidence.every((item) => completionEvidence(repo, item) !== null);
}

/** GoF Chain of Responsibility stage interface. */
export interface ValidationStage {
  readonly name: string;
  execute(ctx: ValidationPipelineContext): void;
}

export interface ValidationPipelineContext {
  readonly registry: RoadmapRegistryInput | null | undefined;
  readonly errors: string[];
  readonly warnings: string[];
  readonly byId: Map<string, NonNullable<RoadmapRegistryInput['steps']>[number]>;
  cycles: string[][];
}

class SchemaValidationStage implements ValidationStage {
  readonly name = 'schema-validation';

  execute(ctx: ValidationPipelineContext): void {
    const registry = ctx.registry;
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
      ctx.errors.push('Registry must be an object');
      return;
    }
    if (registry.schema_version !== SCHEMA_VERSION) {
      ctx.errors.push(`Unsupported schema_version "${String(registry.schema_version)}" (expected ${SCHEMA_VERSION})`);
    }
    if (!registry.repo || typeof registry.repo !== 'string') {
      ctx.errors.push('Registry must specify a non-empty "repo" (owner/name)');
    }
    if (registry.autonomy_mode && !(AUTONOMY_MODES as readonly string[]).includes(registry.autonomy_mode)) {
      ctx.errors.push(`Invalid autonomy_mode "${String(registry.autonomy_mode)}" (allowed: ${AUTONOMY_MODES.join(', ')})`);
    }
    if (!Array.isArray(registry.steps)) {
      ctx.errors.push('Registry "steps" must be an array');
      return;
    }

    const seenIds = new Set<string>();
    for (let i = 0; i < registry.steps.length; i += 1) {
      const step = registry.steps[i];
      const loc = `steps[${i}]${step?.id ? ` (${step.id})` : ''}`;
      if (!step || typeof step !== 'object') {
        ctx.errors.push(`${loc}: step must be an object`);
        continue;
      }
      if (!STEP_ID_PATTERN.test(String(step.id ?? ''))) {
        ctx.errors.push(`${loc}: invalid id "${String(step.id)}" (expected lowercase rm-NNN, e.g. rm-001)`);
      } else if (seenIds.has(step.id!)) {
        ctx.errors.push(`${loc}: duplicate step id "${step.id}"`);
      } else {
        seenIds.add(step.id!);
        ctx.byId.set(step.id!, step);
      }

      if (!step.title || typeof step.title !== 'string' || !step.title.trim()) {
        ctx.errors.push(`${loc}: missing non-empty title`);
      }
      if (!step.tier || !(TIERS as readonly string[]).includes(step.tier)) {
        ctx.errors.push(`${loc}: invalid tier "${String(step.tier)}" (allowed: ${TIERS.join(', ')})`);
      }
      if (!step.status || !(STATUSES as readonly string[]).includes(step.status)) {
        ctx.errors.push(`${loc}: invalid status "${String(step.status)}" (allowed: ${STATUSES.join(', ')})`);
      }
      if (!step.horizon || !(HORIZONS as readonly string[]).includes(step.horizon)) {
        ctx.errors.push(`${loc}: invalid horizon "${String(step.horizon)}" (allowed: ${HORIZONS.join(', ')})`);
      }
      if (step.effort && !(EFFORTS as readonly string[]).includes(step.effort)) {
        ctx.errors.push(`${loc}: invalid effort "${String(step.effort)}"`);
      }
      if (step.impact && !(IMPACTS as readonly string[]).includes(step.impact)) {
        ctx.errors.push(`${loc}: invalid impact "${String(step.impact)}"`);
      }
      if (step.confidence && !(CONFIDENCES as readonly string[]).includes(step.confidence)) {
        ctx.errors.push(`${loc}: invalid confidence "${String(step.confidence)}"`);
      }
      if (step.risk && !(RISKS as readonly string[]).includes(step.risk)) {
        ctx.errors.push(`${loc}: invalid risk "${String(step.risk)}"`);
      }
      if (step.consensus?.verdict && !(VERDICTS as readonly string[]).includes(step.consensus.verdict)) {
        ctx.errors.push(`${loc}: invalid consensus.verdict "${String(step.consensus.verdict)}"`);
      }
      if (Array.isArray(step.north_stars)) {
        for (const ns of step.north_stars) {
          if (!NORTH_STAR_PATTERN.test(String(ns))) {
            ctx.warnings.push(`${loc}: north_stars entry "${String(ns)}" does not match NS-N format`);
          }
        }
      }
      const deferred = step.tier === 'maybe-later' || step.tier === 'moonshot' || step.status === 'parked';
      if (deferred && !step.revisit_trigger) {
        ctx.warnings.push(`${loc}: deferred/moonshot step should declare a revisit_trigger so future swarms know when to resurface it`);
      }
      if (step.status === 'shipped' && !hasCompletionInputs(registry.repo ?? '', step)) {
        ctx.warnings.push(`${loc}: shipped step needs exit criteria and repository-local shipped_evidence (commit SHA, PR, or release tag) for automatic issue closure`);
      }
      if (step.status !== 'idea' && (!Array.isArray(step.exit_criteria) || step.exit_criteria.length === 0)) {
        ctx.warnings.push(`${loc}: active/planned step has no exit_criteria for autonomous verification`);
      }
    }
  }
}

class ReferenceIntegrityStage implements ValidationStage {
  readonly name = 'reference-integrity';

  execute(ctx: ValidationPipelineContext): void {
    const steps = ctx.registry?.steps;
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const stepLabel = step.id ?? '(unknown)';
      for (const dep of step.depends_on ?? []) {
        if (dep === step.id) {
          ctx.errors.push(`steps (${stepLabel}): cannot depend on itself`);
        } else if (!ctx.byId.has(dep)) {
          ctx.errors.push(`steps (${stepLabel}): depends_on references unknown step "${dep}"`);
        }
      }
      for (const syn of step.synergizes_with ?? []) {
        if (syn === step.id) {
          ctx.warnings.push(`steps (${stepLabel}): synergizes_with references itself`);
        } else if (!ctx.byId.has(syn)) {
          ctx.warnings.push(`steps (${stepLabel}): synergizes_with references unknown step "${syn}"`);
        }
      }
      if (step.superseded_by && !ctx.byId.has(step.superseded_by)) {
        ctx.errors.push(`steps (${stepLabel}): superseded_by references unknown step "${step.superseded_by}"`);
      }
    }
  }
}

class AcyclicDagStage implements ValidationStage {
  readonly name = 'acyclic-dag';

  execute(ctx: ValidationPipelineContext): void {
    const steps = ctx.registry?.steps;
    if (!Array.isArray(steps)) return;
    const cycles = findCycles(steps, ctx.byId);
    ctx.cycles = cycles;
    for (const cycle of cycles) {
      ctx.errors.push(`Dependency cycle detected: ${cycle.join(' -> ')}`);
    }
  }
}

/** GoF Chain of Responsibility executor for registry validation. */
export class ValidationPipeline {
  readonly #stages: readonly ValidationStage[];
  readonly #bus: DomainEventBus | undefined;

  constructor(stages?: readonly ValidationStage[], bus?: DomainEventBus) {
    this.#stages = stages ?? [
      new SchemaValidationStage(),
      new ReferenceIntegrityStage(),
      new AcyclicDagStage(),
    ];
    this.#bus = bus;
  }

  run(registry: RoadmapRegistryInput | null | undefined): ValidationResult {
    const ctx: ValidationPipelineContext = {
      registry,
      errors: [],
      warnings: [],
      byId: new Map(),
      cycles: [],
    };
    for (const stage of this.#stages) {
      const before = ctx.errors.length;
      stage.execute(ctx);
      this.#bus?.emit('pipeline:stage', {
        stage: stage.name,
        ok: ctx.errors.length === before,
      });
    }
    return {
      ok: ctx.errors.length === 0,
      errors: ctx.errors,
      warnings: ctx.warnings,
      stepCount: Array.isArray(registry?.steps) ? registry.steps.length : 0,
      cycles: ctx.cycles,
    };
  }
}

export function validateRegistry(
  registry: RoadmapRegistryInput | null | undefined,
  bus?: DomainEventBus,
): ValidationResult {
  return new ValidationPipeline(undefined, bus).run(registry);
}

/** GoF Strategy + EIP Control Bus governing write permissions per autonomy mode. */
export interface AutonomyPolicyStrategy {
  readonly mode: AutonomyMode;
  readonly allowsWikiPush: boolean;
  readonly allowsExistingIssueUpdate: boolean;
  readonly allowsNewIssueCreation: boolean;
  readonly allowsDiscussionPost: boolean;
  readonly allowsProjectSync: boolean;
}

const FULL_AUTO_POLICY: AutonomyPolicyStrategy = Object.freeze({
  mode: 'full-auto',
  allowsWikiPush: true,
  allowsExistingIssueUpdate: true,
  allowsNewIssueCreation: true,
  allowsDiscussionPost: true,
  allowsProjectSync: true,
});

const WIKI_AUTO_POLICY: AutonomyPolicyStrategy = Object.freeze({
  mode: 'wiki-auto',
  allowsWikiPush: true,
  allowsExistingIssueUpdate: true,
  allowsNewIssueCreation: false,
  allowsDiscussionPost: true,
  allowsProjectSync: false,
});

const REVIEW_ONLY_POLICY: AutonomyPolicyStrategy = Object.freeze({
  mode: 'review',
  allowsWikiPush: false,
  allowsExistingIssueUpdate: false,
  allowsNewIssueCreation: false,
  allowsDiscussionPost: false,
  allowsProjectSync: false,
});

/** GoF Fixed Factory Table resolving autonomy policy strategies with zero dynamic loading. */
export const AUTONOMY_POLICY_REGISTRY: Readonly<Record<AutonomyMode, AutonomyPolicyStrategy>> = Object.freeze({
  'full-auto': FULL_AUTO_POLICY,
  'wiki-auto': WIKI_AUTO_POLICY,
  review: REVIEW_ONLY_POLICY,
});

export function resolveAutonomyPolicy(mode: AutonomyMode): AutonomyPolicyStrategy {
  return AUTONOMY_POLICY_REGISTRY[mode];
}
