// Read-only roadmap provider. It applies the engine's own rules to invented data.
// Pure: one request in, one reply out. native/build.mts embeds this file and lib/core in the binary.

import { analyzeGraph } from '../lib/core/dag.mts';
import { DISPOSABLE_DATE, DISPOSABLE_WORKSPACES, type DisposablePath } from './disposable-workspaces.mts';
import { mergeProposals } from '../lib/core/eip-orchestration.mts';
import { EFFORTS, type NorthStarScorecardRow, type ProposalInput, type RoadmapRegistry, type RoadmapStep, type StepHorizon, type StepImpact, type StepStatus, type StepTier } from '../lib/core/types.mts';

export const ROADMAP_CONTRACT = '@helms-ai/northstar-roadmap@1' as const;
export const ROADMAP_CONTRACT_VERSION = '1.0.0' as const;
export const ROADMAP_PROVIDER_ID = 'northstar-engine' as const;
export const MAX_PROVIDER_INPUT_BYTES = 65_536;
export const MAX_PROVIDER_OUTPUT_BYTES = 65_536;

/** The contract scores impact from 1 to 5. The engine has four levels, so 3 is unused. */
export const IMPACT_SCORE: Readonly<Record<StepImpact, number>> = { Low: 1, Medium: 2, High: 4, Transformative: 5 };

const LOAD = 'load_workspace';
const DENIED_OPERATIONS: readonly string[] = [
  'upsert_step', 'steer_idea', 'verify_ship', 'harvest_reality', 'generate_swarm_brief', 'validate_and_sync', 'portfolio_rollup',
];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

export interface ProviderOffer {
  readonly id: string;
  readonly contract: string;
  readonly contractVersion: string;
  readonly operations: readonly string[];
}

/** Supplied when the provider is built, so the engine never hard-codes a consumer's identity. */
export interface ProviderIdentity {
  readonly pluginID: string;
  readonly version: string;
  readonly offers: readonly ProviderOffer[];
}

export interface ProviderReply {
  readonly exitCode: 0 | 64;
  readonly output: string;
}

export interface WorkspaceObjective {
  readonly id: string;
  readonly title: string;
  readonly total: number;
  readonly shipped: number;
  readonly inProgress: number;
  readonly ready: number;
  readonly blocked: number;
  readonly percent: number;
  readonly health: NorthStarScorecardRow['health'];
}

export interface WorkspaceStep {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tier: StepTier;
  readonly horizon: StepHorizon;
  readonly status: StepStatus;
  readonly objectiveIDs: readonly string[];
  readonly dependsOn: readonly string[];
  readonly exitCriteria: readonly string[];
  readonly verifiedCriteriaIndices: readonly number[];
  readonly humanPin: boolean;
  readonly issueNumber: number | null;
  readonly impact: number;
  readonly effort: number;
  readonly assignedWorktree: string | null;
  readonly correlatedThreadID: string | null;
}

export interface WorkspaceIdea {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tier: StepTier;
  readonly splitNeedsHuman: boolean;
  readonly agentPositions: Readonly<Record<string, string>>;
  readonly discussionNumber: number | null;
}

export interface WorkspaceTrajectory {
  readonly vision: string;
  readonly nonGoals: readonly string[];
  readonly decisionTriggers: readonly string[];
  readonly canonicalBranch: string;
  readonly canonicalSha: string;
  readonly wikiProjectionState: string;
}

export interface WorkspaceSnapshot {
  readonly repoSlug: string;
  readonly repoPath: DisposablePath;
  readonly initialized: boolean;
  readonly trajectory: WorkspaceTrajectory;
  readonly objectives: readonly WorkspaceObjective[];
  readonly steps: readonly WorkspaceStep[];
  readonly ideas: readonly WorkspaceIdea[];
  readonly providerId: string;
  readonly usedFallback: boolean;
}

interface JsonObject {
  readonly [key: string]: unknown;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function hasExactKeys(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isDisposablePath(value: unknown): value is DisposablePath {
  return typeof value === 'string' && Object.hasOwn(DISPOSABLE_WORKSPACES, value);
}

/** Counts bytes from code points, because QuickJS has no TextEncoder. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function toStep(step: RoadmapStep): WorkspaceStep {
  return {
    id: step.id,
    title: step.title,
    summary: step.summary,
    tier: step.tier,
    horizon: step.horizon,
    status: step.status,
    objectiveIDs: step.north_stars,
    dependsOn: step.depends_on,
    exitCriteria: step.exit_criteria,
    verifiedCriteriaIndices: step.status === 'shipped' ? step.exit_criteria.map((_, index) => index) : [],
    humanPin: step.human_pin,
    issueNumber: step.github.issue,
    impact: IMPACT_SCORE[step.impact],
    effort: EFFORTS.indexOf(step.effort) + 1,
    assignedWorktree: null,
    correlatedThreadID: null,
  };
}

function toIdea(step: RoadmapStep): WorkspaceIdea {
  const { verdict, claude, codex, antigravity } = step.consensus;
  return {
    id: step.id,
    title: step.title,
    summary: step.summary,
    tier: step.tier,
    splitNeedsHuman: verdict === 'split-needs-human',
    agentPositions: { claude, codex, antigravity },
    discussionNumber: step.github.discussion,
  };
}

function toObjective(row: NorthStarScorecardRow): WorkspaceObjective {
  const { id, title, total, shipped, ready, blocked, percent, health } = row;
  return { id, title, total, shipped, inProgress: row.in_progress, ready, blocked, percent, health };
}

export interface RoadmapProjection {
  readonly ok: boolean;
  readonly skippedPinned: readonly string[];
  readonly objectives: readonly WorkspaceObjective[];
  readonly steps: readonly WorkspaceStep[];
  readonly ideas: readonly WorkspaceIdea[];
}

/** Everything the engine decides about a roadmap. */
export function projectRoadmap(source: RoadmapRegistry, proposals: readonly ProposalInput[]): RoadmapProjection {
  const { registry, validation, delta } = mergeProposals(source, { proposals, today: DISPOSABLE_DATE });
  if (!validation.ok) return { ok: false, skippedPinned: [], objectives: [], steps: [], ideas: [] };
  const analysis = analyzeGraph(registry);
  const byId = new Map(registry.steps.map((step) => [step.id, step]));
  const ordered = analysis.topoOrder.flatMap((id) => byId.get(id) ?? []);
  return {
    ok: true,
    skippedPinned: delta.skippedPinned,
    objectives: analysis.scorecard.map(toObjective),
    steps: ordered.map(toStep),
    ideas: ordered.filter((step) => step.status === 'idea').map(toIdea),
  };
}

export function loadWorkspace(repoPath: DisposablePath): WorkspaceSnapshot {
  const source = DISPOSABLE_WORKSPACES[repoPath];
  const { ok, objectives, steps, ideas } = projectRoadmap(source.registry, source.proposals);
  if (!ok) throw new Error('The disposable roadmap is invalid.');
  return {
    repoSlug: source.registry.repo,
    repoPath,
    initialized: true,
    trajectory: {
      vision: source.vision,
      nonGoals: source.nonGoals,
      decisionTriggers: source.decisionTriggers,
      canonicalBranch: '',
      canonicalSha: '',
      wikiProjectionState: 'disabled',
    },
    objectives,
    steps,
    ideas,
    providerId: ROADMAP_PROVIDER_ID,
    usedFallback: false,
  };
}

const REJECTED: ProviderReply = { exitCode: 64, output: '' };

function accept(value: object): ProviderReply {
  return { exitCode: 0, output: JSON.stringify(value) };
}

type ProviderErrorCode = 'DENIED' | 'UNSUPPORTED_OP' | 'INVALID_PARAMS';

function answerDirect(request: JsonObject): ProviderReply {
  const { spi, id, contract, op, params } = request;
  if (spi !== '0.2' || typeof id !== 'string' || id === '' || contract !== ROADMAP_CONTRACT || typeof op !== 'string') return REJECTED;
  const header = { spi, id, provider: ROADMAP_PROVIDER_ID, contractVersion: ROADMAP_CONTRACT_VERSION };
  const fail = (code: ProviderErrorCode, message: string): ProviderReply => accept({ ...header, ok: false, error: { code, message, retryable: false } });
  if (DENIED_OPERATIONS.includes(op)) return fail('DENIED', 'This provider is read-only.');
  if (op !== LOAD) return fail('UNSUPPORTED_OP', 'This provider does not know that operation.');
  const repoPath = isObject(params) ? params['repoPath'] : undefined;
  if (typeof repoPath !== 'string') return fail('INVALID_PARAMS', 'repoPath must be a string.');
  return isDisposablePath(repoPath) ? accept({ ...header, ok: true, result: loadWorkspace(repoPath) }) : REJECTED;
}

function answerWorker(request: JsonObject): ProviderReply {
  const { schema, id, operation, text } = request;
  if (!hasExactKeys(request, ['schema', 'id', 'operation', 'text']) || typeof id !== 'string' || !UUID.test(id) ||
    !isObject(operation) || !hasExactKeys(operation, ['contract', 'version', 'name']) || operation['contract'] !== ROADMAP_CONTRACT ||
    operation['version'] !== ROADMAP_CONTRACT_VERSION || operation['name'] !== LOAD || typeof text !== 'string') return REJECTED;
  const inner = parseObject(text);
  // Worker requests report every failure with the exit code, never with an error reply.
  if (!inner || inner['op'] !== LOAD || !isObject(inner['params']) || !isDisposablePath(inner['params']['repoPath'])) return REJECTED;
  const reply = answerDirect(Object.hasOwn(inner, 'contract') ? inner : { ...inner, contract: ROADMAP_CONTRACT });
  return reply.exitCode === 0 ? accept({ schema, id, operation, text: reply.output }) : REJECTED;
}

function answerLifecycle(request: JsonObject, identity: ProviderIdentity): ProviderReply {
  const { phase, nonce, artifactDigest } = request;
  if (!hasExactKeys(request, ['schema', 'phase', 'nonce', 'artifactDigest']) || (phase !== 'handshake' && phase !== 'health') ||
    typeof nonce !== 'string' || !UUID.test(nonce) || typeof artifactDigest !== 'string' || !SHA256.test(artifactDigest)) return REJECTED;
  const { pluginID, version, offers } = identity;
  const operations = offers.flatMap((offer) => offer.operations.map((operation) => ({
    contractID: offer.contract, version: offer.contractVersion, operation,
  })));
  return accept({ ...request, pluginID, version, offers, operations, healthy: true });
}

function route(request: JsonObject, identity: ProviderIdentity): ProviderReply {
  switch (request['schema']) {
    case 'workshop-worker@1': return answerWorker(request);
    case 'workshop-lifecycle-probe@1': return answerLifecycle(request, identity);
    case undefined: return answerDirect(request);
    default: return REJECTED;
  }
}

export function handleProviderInput(input: string, identity: ProviderIdentity): ProviderReply {
  if (utf8Length(input) > MAX_PROVIDER_INPUT_BYTES) return REJECTED;
  const request = parseObject(input);
  if (!request) return REJECTED;
  // Replies repeat the request ID, so a long ID can make the reply too large.
  const reply = route(request, identity);
  return utf8Length(reply.output) > MAX_PROVIDER_OUTPUT_BYTES ? REJECTED : reply;
}
