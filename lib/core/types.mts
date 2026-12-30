// Browser-native strict TypeScript domain types, taxonomy constants, EIP Envelope Wrapper,
// GoF Command descriptors, Memento snapshots, and Dead Letter contracts.
// Zero Node.js host imports — executes identically in browsers, Workers, and Node 24+.

export const SCHEMA_VERSION = 1 as const;
export const CORE_VERSION = '0.6.0' as const;

export const DEFAULT_ROADMAP_BRANCH = 'northstar-roadmap' as const;
export const DEFAULT_ROADMAP_REF = 'refs/heads/northstar-roadmap' as const;
export const STORE_MARKER_FILE = '.northstar/store.json' as const;

export const WIKI_PROJECTION_MODES = ['auto', 'off'] as const;
export type WikiProjectionMode = (typeof WIKI_PROJECTION_MODES)[number];

export type WikiProbeState = 'skipped' | 'disabled' | 'uninitialized' | 'ready' | 'error';
export type ProjectionState = 'current' | 'skipped' | 'degraded' | 'conflict' | 'unavailable';
export type NextStorageAction = 'enable-wiki' | 'create-first-page' | 'resolve-conflict' | null;

export type PageMap = Readonly<Record<string, string>>;

export interface StoreMarker {
  readonly schema: 1;
  readonly repo: string;
}

export interface StoreSnapshot {
  readonly ref: string;
  readonly revision: string | null;
  readonly pages: PageMap;
  readonly marker: StoreMarker | null;
}

export interface ReconcileDriftEntry {
  readonly page: string;
  readonly wikiRevision: string | null;
}

export interface ReconcileConflictEntry {
  readonly page: string;
  readonly reason: 'divergent-trajectory-edits' | 'wiki-trajectory-deleted' | 'untracked-wiki-trajectory' | 'invalid-wiki-trajectory';
  readonly branchRevision: string | null;
  readonly wikiRevision: string | null;
}

export interface StorageStatusSummary {
  readonly canonicalRef: string;
  readonly canonicalBranch: string;
  readonly canonicalSha: string | null;
  readonly initialized: boolean;
  readonly created?: boolean | undefined;
  readonly wikiState: WikiProbeState;
  readonly projectionState: ProjectionState;
  readonly wikiUrl: string;
  readonly branchUrl: string;
  readonly pageUrls: Readonly<Record<string, string>>;
  readonly published: readonly string[];
  readonly imported: readonly string[];
  readonly drift: readonly ReconcileDriftEntry[];
  readonly conflicts: readonly ReconcileConflictEntry[];
  readonly nextAction: NextStorageAction;
  readonly message: string | null;
}

export const TIERS = [
  'north-star',
  'critical',
  'very-important',
  'nice-to-have',
  'maybe-later',
  'moonshot',
] as const;
export type StepTier = (typeof TIERS)[number];

export const STATUSES = [
  'idea',
  'proposed',
  'ready',
  'in-progress',
  'blocked',
  'shipped',
  'parked',
  'superseded',
] as const;
export type StepStatus = (typeof STATUSES)[number];

export const HORIZONS = ['now', 'next', 'later', 'someday'] as const;
export type StepHorizon = (typeof HORIZONS)[number];

export const EFFORTS = ['XS', 'S', 'M', 'L', 'XL'] as const;
export type StepEffort = (typeof EFFORTS)[number];

export const IMPACTS = ['Low', 'Medium', 'High', 'Transformative'] as const;
export type StepImpact = (typeof IMPACTS)[number];

export const CONFIDENCES = ['Low', 'Medium', 'High'] as const;
export type StepConfidence = (typeof CONFIDENCES)[number];

export const RISKS = ['Low', 'Medium', 'High'] as const;
export type StepRisk = (typeof RISKS)[number];

export const VERDICTS = ['unreviewed', 'unanimous', 'majority', 'split-needs-human'] as const;
export type ConsensusVerdict = (typeof VERDICTS)[number];

export const AUTONOMY_MODES = ['full-auto', 'wiki-auto', 'review'] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];

export const PEER_MODES = ['hybrid', 'bus-only', 'cli-only'] as const;
export type PeerMode = (typeof PEER_MODES)[number];

export const CRITIQUE_VOTES = [
  'ENDORSE',
  'REFINE',
  'DEFER_MAYBE_LATER',
  'REJECT_NON_GOAL',
  'ESCALATE_TO_HUMAN',
] as const;
export type CritiqueVote = (typeof CRITIQUE_VOTES)[number];

export type AgentRole = 'claude' | 'codex' | 'antigravity';
export type EnvelopeProducer = AgentRole | 'human' | 'system';

export const DEFAULT_AUTONOMY_MODE: AutonomyMode = 'full-auto';
export const DEFAULT_PEER_MODE: PeerMode = 'hybrid';
export const DEFAULT_PROMOTE_TIERS: readonly StepTier[] = [
  'north-star',
  'critical',
  'very-important',
] as const;

export const STANDARD_WIKI_FILES = {
  sidebar: '_Sidebar.md',
  trajectory: 'Trajectory.md',
  roadmap: 'Roadmap.md',
  registry: 'Roadmap-Registry.md',
  ideas: 'Roadmap-Ideas.md',
  log: 'Roadmap-Log.md',
} as const;
export type StandardWikiKey = keyof typeof STANDARD_WIKI_FILES;
export type PageLinkStyle = 'wiki' | 'file';

export function pageLink(key: StandardWikiKey, style: PageLinkStyle = 'wiki'): string {
  const filename = STANDARD_WIKI_FILES[key];
  return style === 'file' ? filename : filename.replace(/\.md$/, '');
}

export interface LabelSpec {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

export const STANDARD_LABELS: readonly LabelSpec[] = [
  { name: 'roadmap:step', color: '1D76DB', description: 'Tracked roadmap step synced with /wiki/Roadmap' },
  { name: 'origin:swarm', color: '5319E7', description: 'Proposed or synthesized by the tri-agent Northstar swarm' },
  { name: 'needs:human-decision', color: 'D93F0B', description: 'Tri-agent debate split or trajectory question needing human input' },
  { name: 'tier:north-star', color: 'FBCA04', description: 'Prime objective defining the repository trajectory' },
  { name: 'tier:critical', color: 'B60205', description: 'Foundational requirement blocking a North Star objective' },
  { name: 'tier:very-important', color: 'E99695', description: 'High-leverage core roadmap milestone' },
  { name: 'tier:nice-to-have', color: 'C2E0C6', description: 'Valuable ergonomics, polish, or secondary enhancement' },
  { name: 'tier:maybe-later', color: 'D4C5F9', description: 'Promising idea deferred with an explicit revisit trigger' },
  { name: 'tier:moonshot', color: 'F9D0C4', description: 'Speculative high-upside R&D or paradigm-shift bet' },
  { name: 'horizon:now', color: '0E8A16', description: 'Active current cycle focus' },
  { name: 'horizon:next', color: '006B75', description: 'Queued once active dependencies clear' },
  { name: 'horizon:later', color: 'BFD4F2', description: 'Future horizon milestone' },
  { name: 'horizon:someday', color: 'EDEDED', description: 'Unscheduled or trigger-gated' },
  { name: 'status:blocked', color: 'B60205', description: 'Blocked by upstream dependency or decision' },
  { name: 'status:parked', color: 'CCCCCC', description: 'Intentionally paused; revisit when trigger fires' },
] as const;

export const STEP_ID_PATTERN = /^rm-\d{3,}$/;
export const NORTH_STAR_PATTERN = /^NS-\d+$/;

export interface NorthStarObjective {
  readonly id: string;
  readonly title: string;
  readonly outcome?: string;
}

export interface StepGitHubLinks {
  issue: number | null;
  pr: number | null;
  milestone: string | null;
  discussion: number | null;
  project_item_id: string | null;
}

export interface StepConsensus {
  verdict: ConsensusVerdict;
  claude: string;
  codex: string;
  antigravity: string;
}

export interface RoadmapStep {
  id: string;
  title: string;
  summary: string;
  rationale: string;
  north_stars: string[];
  tier: StepTier;
  status: StepStatus;
  horizon: StepHorizon;
  effort: StepEffort;
  impact: StepImpact;
  confidence: StepConfidence;
  risk: StepRisk;
  risk_note: string;
  tags: string[];
  depends_on: string[];
  synergizes_with: string[];
  superseded_by: string | null;
  exit_criteria: string[];
  revisit_trigger: string | null;
  human_pin: boolean;
  shipped_evidence: string[];
  github: StepGitHubLinks;
  consensus: StepConsensus;
  updated_at: string;
}

export type RoadmapStepInput = Partial<Omit<RoadmapStep, 'github' | 'consensus'>> & {
  github?: Partial<StepGitHubLinks>;
  consensus?: Partial<StepConsensus>;
};

export interface RoadmapRegistry {
  schema_version: number;
  repo: string;
  last_run_at: string;
  last_analyzed_sha: string | null;
  autonomy_mode: AutonomyMode;
  north_stars: NorthStarObjective[];
  steps: RoadmapStep[];
}

export type RoadmapRegistryInput = Partial<Omit<RoadmapRegistry, 'steps'>> & {
  steps?: readonly RoadmapStepInput[];
};

/** EIP: Envelope Wrapper carrying correlation & routing metadata across agents and adapters. */
export interface NorthstarEnvelope<TPayload> {
  readonly id: string;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly producer: EnvelopeProducer;
  readonly channel: string;
  readonly timestamp: string;
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly payload: TPayload;
}

export interface HygieneFinding {
  readonly rule: string;
  readonly source: string;
  readonly excerpt: string;
  readonly stepId?: string | undefined;
  readonly field?: string | undefined;
}

export interface PayloadScanResult {
  readonly ok: boolean;
  readonly findings: HygieneFinding[];
  readonly provider?: string | undefined;
  readonly failClosed?: boolean | undefined;
}

/** GoF Strategy / Port for synchronous payload secret & PII hygiene scanning. */
export interface PayloadSanitizerPort {
  readonly id: string;
  scanPayloadMap(filesMap: Readonly<Record<string, string>>): PayloadScanResult;
}

/** GoF Strategy / Port for asynchronous SPI-backed DLP sanitization pipelines. */
export interface AsyncPayloadSanitizerPort {
  readonly id: string;
  scanPayloadMapAsync(filesMap: Readonly<Record<string, string>>): Promise<PayloadScanResult>;
}

export interface MessagingWebhookVerifyInput {
  readonly rawBody: string;
  readonly signatureHeader: string | null | undefined;
  readonly timestampHeader?: string | null | undefined;
  readonly secret?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly secretRef?: string | null | undefined;
  readonly maxSkewSeconds?: number | undefined;
  readonly nowEpochSeconds?: number | undefined;
}

export interface MessagingWebhookVerifyResult {
  readonly valid: boolean;
  readonly reason?: string | null | undefined;
  readonly provider?: string | undefined;
  readonly verifiedAt?: string | null | undefined;
  readonly keyId?: string | null | undefined;
}

/** GoF Strategy / Port for verifying inbound messaging webhook signatures. */
export interface MessagingWebhookVerifierStrategy {
  readonly name: string;
  verify(input: MessagingWebhookVerifyInput): Promise<MessagingWebhookVerifyResult>;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: string[];
  readonly warnings: string[];
  readonly stepCount: number;
  readonly cycles: string[][];
}

export interface NorthStarScorecardRow {
  readonly id: string;
  readonly title: string;
  readonly total: number;
  readonly shipped: number;
  readonly in_progress: number;
  readonly ready: number;
  readonly blocked: number;
  readonly steps: string[];
  readonly percent: number;
  readonly health: 'Achieved' | 'On Track' | 'At Risk' | 'Blocked' | 'Unmapped';
}

export interface BlockedStepDetail {
  readonly id: string;
  readonly title: string;
  readonly waiting_on: string[];
  readonly status: StepStatus;
}

export interface QuadrantPoint {
  readonly id: string;
  readonly title: string;
  readonly tier: StepTier;
  readonly x: number;
  readonly y: number;
}

export interface GraphAnalysis {
  readonly topoOrder: string[];
  readonly dependents: Record<string, string[]>;
  readonly unblocked: string[];
  readonly blockedDetails: BlockedStepDetail[];
  readonly criticalPath: string[];
  readonly criticalEdges: string[];
  readonly scorecard: NorthStarScorecardRow[];
  readonly quadrantPoints: QuadrantPoint[];
  readonly splits: Array<{ readonly id: string; readonly title: string; readonly consensus: StepConsensus }>;
  readonly deferredWithTriggers: Array<{
    readonly id: string;
    readonly title: string;
    readonly tier: StepTier;
    readonly status: StepStatus;
    readonly revisit_trigger: string | null;
  }>;
  readonly counts: {
    readonly total: number;
    readonly shipped: number;
    readonly in_progress: number;
    readonly ready: number;
    readonly blocked: number;
    readonly proposed: number;
    readonly ideas: number;
    readonly human_pinned: number;
  };
}

export interface ProposalInput extends RoadmapStepInput {
  action?: 'add' | 'update' | 'mark-shipped' | 'promote' | 'defer' | 'resurface' | 'supersede';
  votes?: Partial<Record<AgentRole, CritiqueVote>>;
  agent_note?: string;
}

export interface MergeDelta {
  readonly shipped: string[];
  readonly added: string[];
  readonly promoted: string[];
  readonly resurfaced: string[];
  readonly updated: string[];
  readonly skippedPinned: string[];
}

export interface DeadLetterEntry {
  readonly id: string;
  readonly channel: string;
  readonly reason: string;
  readonly timestamp: string;
  readonly payloadSummary: string;
}

export interface HumanPinEvent {
  readonly id: string;
  readonly source: string;
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

/** GoF Command: Immutable declarative sync command plan executed by Channel Adapters. */
export type SyncCommand =
  | { readonly kind: 'EnsureLabel'; readonly label: LabelSpec }
  | { readonly kind: 'EnsureMilestone'; readonly title: string }
  | {
      readonly kind: 'UpsertIssue';
      readonly stepId: string;
      readonly issueNumber: number | null;
      readonly title: string;
      readonly body: string;
      readonly labels: string[];
      readonly milestone: string | null;
      readonly closeAsCompleted: boolean;
      readonly requiresApproval: boolean;
    }
  | {
      readonly kind: 'CreateDiscussion';
      readonly stepId: string;
      readonly title: string;
      readonly body: string;
      readonly discussionKind: 'brainstorm' | 'debate';
    }
  | {
      readonly kind: 'SyncProjectItem';
      readonly stepId: string;
      readonly projectNumber: string;
      readonly issueNumber: number | null;
    }
  | {
      readonly kind: 'CommitRoadmap';
      readonly ref: string;
      readonly baseRevision: string | null;
      readonly files: Record<string, string>;
      readonly commitMessage: string;
      readonly push: boolean;
    }
  | {
      readonly kind: 'ReconcileWiki';
      readonly mode: WikiProjectionMode;
      readonly push: boolean;
    }
  | {
      readonly kind: 'PublishWiki';
      readonly files: Record<string, string>;
      readonly commitMessage: string;
      readonly push: boolean;
    };

export interface RegistryMemento {
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly snapshot: RoadmapRegistry;
}

export interface DomainEventMap {
  'pipeline:stage': { readonly stage: string; readonly ok: boolean; readonly detail?: string };
  'human-pin:detected': HumanPinEvent;
  'proposal:merged': { readonly delta: MergeDelta; readonly deadLetterCount: number };
  'dead-letter:recorded': DeadLetterEntry;
  'sync:planned': { readonly repo: string; readonly autonomyMode: AutonomyMode; readonly commandCount: number };
  'sync:completed': { readonly repo: string; readonly autonomyMode: AutonomyMode; readonly ok: boolean };
  'storage:committed': { readonly repo: string; readonly ref: string; readonly revision: string };
  'storage:conflict': { readonly repo: string; readonly reason: string; readonly page?: string };
  'wiki:published': { readonly repo: string; readonly files: readonly string[]; readonly revision: string | null };
  'wiki:imported': { readonly repo: string; readonly page: string; readonly branchRevision: string | null };
  'wiki:drift': { readonly repo: string; readonly page: string; readonly wikiRevision: string | null };
  'explorer:step-selected': { readonly stepId: string | null };
  'explorer:filter-changed': { readonly tier: StepTier | 'all'; readonly horizon: StepHorizon | 'all' };
}

export function isStepTier(val: unknown): val is StepTier {
  return typeof val === 'string' && (TIERS as readonly string[]).includes(val);
}

export function isStepStatus(val: unknown): val is StepStatus {
  return typeof val === 'string' && (STATUSES as readonly string[]).includes(val);
}

export function isStepHorizon(val: unknown): val is StepHorizon {
  return typeof val === 'string' && (HORIZONS as readonly string[]).includes(val);
}

export function isStepEffort(val: unknown): val is StepEffort {
  return typeof val === 'string' && (EFFORTS as readonly string[]).includes(val);
}

export function isStepImpact(val: unknown): val is StepImpact {
  return typeof val === 'string' && (IMPACTS as readonly string[]).includes(val);
}

export function isStepConfidence(val: unknown): val is StepConfidence {
  return typeof val === 'string' && (CONFIDENCES as readonly string[]).includes(val);
}

export function isStepRisk(val: unknown): val is StepRisk {
  return typeof val === 'string' && (RISKS as readonly string[]).includes(val);
}

export function isConsensusVerdict(val: unknown): val is ConsensusVerdict {
  return typeof val === 'string' && (VERDICTS as readonly string[]).includes(val);
}

export function isAutonomyMode(val: unknown): val is AutonomyMode {
  return typeof val === 'string' && (AUTONOMY_MODES as readonly string[]).includes(val);
}

export function normalizeStep(raw: RoadmapStepInput = {}): RoadmapStep {
  return {
    id: String(raw.id ?? '').trim(),
    title: String(raw.title ?? '').trim(),
    summary: raw.summary ? String(raw.summary).trim() : '',
    rationale: raw.rationale ? String(raw.rationale).trim() : '',
    north_stars: Array.isArray(raw.north_stars) ? raw.north_stars.map(String) : [],
    tier: isStepTier(raw.tier) ? raw.tier : 'very-important',
    status: isStepStatus(raw.status) ? raw.status : 'proposed',
    horizon: isStepHorizon(raw.horizon) ? raw.horizon : 'next',
    effort: isStepEffort(raw.effort) ? raw.effort : 'M',
    impact: isStepImpact(raw.impact) ? raw.impact : 'Medium',
    confidence: isStepConfidence(raw.confidence) ? raw.confidence : 'Medium',
    risk: isStepRisk(raw.risk) ? raw.risk : 'Low',
    risk_note: raw.risk_note ? String(raw.risk_note).trim() : '',
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    depends_on: Array.isArray(raw.depends_on) ? raw.depends_on.map(String) : [],
    synergizes_with: Array.isArray(raw.synergizes_with) ? raw.synergizes_with.map(String) : [],
    superseded_by: raw.superseded_by ? String(raw.superseded_by).trim() : null,
    exit_criteria: Array.isArray(raw.exit_criteria) ? raw.exit_criteria.map(String) : [],
    revisit_trigger: raw.revisit_trigger ? String(raw.revisit_trigger).trim() : null,
    human_pin: Boolean(raw.human_pin),
    shipped_evidence: Array.isArray(raw.shipped_evidence) ? raw.shipped_evidence.map(String) : [],
    github: {
      issue: typeof raw.github?.issue === 'number' ? raw.github.issue : null,
      pr: typeof raw.github?.pr === 'number' ? raw.github.pr : null,
      milestone: typeof raw.github?.milestone === 'string' ? raw.github.milestone : null,
      discussion: typeof raw.github?.discussion === 'number' ? raw.github.discussion : null,
      project_item_id: typeof raw.github?.project_item_id === 'string' ? raw.github.project_item_id : null,
    },
    consensus: {
      verdict: isConsensusVerdict(raw.consensus?.verdict) ? raw.consensus.verdict : 'unreviewed',
      claude: raw.consensus?.claude ?? '',
      codex: raw.consensus?.codex ?? '',
      antigravity: raw.consensus?.antigravity ?? '',
    },
    updated_at: raw.updated_at ?? new Date().toISOString().slice(0, 10),
  };
}

export function createEmptyRegistry(repo = 'owner/repo'): RoadmapRegistry {
  return {
    schema_version: SCHEMA_VERSION,
    repo,
    last_run_at: new Date().toISOString(),
    last_analyzed_sha: null,
    autonomy_mode: DEFAULT_AUTONOMY_MODE,
    north_stars: [],
    steps: [],
  };
}

export function nextStepId(steps: readonly { readonly id?: string }[] = []): string {
  let max = 0;
  for (const step of steps) {
    const match = /^rm-(\d+)$/.exec(String(step.id ?? ''));
    if (match && match[1]) {
      const n = Number.parseInt(match[1], 10);
      if (n > max) max = n;
    }
  }
  return `rm-${String(max + 1).padStart(3, '0')}`;
}
