// The types of @helms-ai/northstar-roadmap@1 version 1.4.0, and the checks for its inputs.
// Every object is closed: an unknown field is an error.

import { HORIZONS, STATUSES, TIERS, type NorthStarScorecardRow, type StepHorizon, type StepStatus, type StepTier } from '../lib/core/types.mts';

export const ROADMAP_CONTRACT = '@helms-ai/northstar-roadmap@1' as const;
export const ROADMAP_CONTRACT_VERSION = '1.4.0' as const;

export type Actor = 'human' | 'agent';
export type SteerAction = 'promote' | 'defer' | 'park';

export interface Trajectory {
  readonly vision: string;
  readonly nonGoals: readonly string[];
  readonly decisionTriggers: readonly string[];
  readonly canonicalBranch: string;
  readonly canonicalSha: string;
  readonly wikiProjectionState: string;
}

export interface Objective {
  readonly id: string;
  readonly title: string;
  readonly total: number;
  readonly shipped: number;
  readonly inProgress: number;
  readonly ready: number;
  readonly blocked: number;
  readonly percent: number;
  /** Any text when saved. The provider replies with one of the engine's health names. */
  readonly health: NorthStarScorecardRow['health'] | (string & {});
}

export interface StepPlan {
  readonly title: string;
  readonly summary: string;
  readonly tier: StepTier;
  readonly horizon: StepHorizon;
  readonly status: StepStatus;
  readonly objectiveIDs: readonly string[];
  readonly dependsOn: readonly string[];
  readonly exitCriteria: readonly string[];
  readonly humanPin: boolean;
  readonly impact: number;
  readonly effort: number;
}

/** An empty link, or none, means that the step has no link. */
export interface StepLinks {
  readonly assignedWorktree?: string | undefined;
  readonly correlatedThreadID?: string | undefined;
}

export interface Step extends StepPlan, StepLinks {
  readonly id: string;
  readonly verifiedCriteriaIndices: readonly number[];
  readonly issueNumber?: number | undefined;
}

export interface Idea {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tier: StepTier;
  readonly splitNeedsHuman: boolean;
  readonly agentPositions: Readonly<Record<string, string>>;
  readonly discussionNumber?: number | undefined;
}

/** What the host sends from its saved roadmap. The host keeps the fields that are missing here. */
export interface Roadmap {
  readonly revision: number;
  readonly repoSlug: string;
  readonly repoPath: string;
  readonly initialized: boolean;
  readonly trajectory: Trajectory;
  readonly objectives: readonly Objective[];
  readonly steps: readonly Step[];
  readonly ideas: readonly Idea[];
  readonly providerId: string;
  readonly usedFallback: boolean;
}

export interface Commit {
  readonly sha: string;
  readonly subject: string;
}

export interface Issue {
  readonly number: number;
  readonly title: string;
  readonly state: 'open' | 'closed';
}

/** An issue number means nothing without its repository. */
export interface IssueRef {
  /** owner/name */
  readonly repo: string;
  readonly number: number;
}

export type UnreadReason = 'denied' | 'failed' | 'incomplete';

/** Something that Workshop tried to read and could not. It never means that the value is empty. */
export interface Unread {
  readonly field: string;
  readonly reason: UnreadReason;
}

export interface PullRequest extends IssueRef {
  readonly state: 'open' | 'closed' | 'merged';
  readonly mergeCommit?: string | undefined;
}

export interface BoardValue {
  /** The field's name. No two fields of a board share one. */
  readonly field: string;
  /** What GitHub shows: the option's or iteration's name, the text, the number or the date. */
  readonly value: string;
}

export interface BoardItem {
  readonly id: string;
  /** Every field that has a value. */
  readonly values: readonly BoardValue[];
}

/** An optional field that is missing was not read. An empty list or text means that GitHub has no value. */
export interface GitHubIssue extends IssueRef {
  readonly title: string;
  readonly state: 'open' | 'closed';
  /** From the roadmap-id marker in the issue's text. */
  readonly stepID?: string | undefined;
  readonly type?: string | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly assignees?: readonly string[] | undefined;
  readonly milestone?: string | undefined;
  /** None or one. */
  readonly parent?: readonly IssueRef[] | undefined;
  readonly subIssues?: readonly IssueRef[] | undefined;
  readonly blockedBy?: readonly IssueRef[] | undefined;
  readonly pullRequests?: readonly PullRequest[] | undefined;
  /** None or one: the text between the northstar:criteria markers in the issue's text. */
  readonly criteria?: readonly string[] | undefined;
  /** None or one: the issue's place on the chosen board. */
  readonly item?: readonly BoardItem[] | undefined;
  /** Why fields are missing. If labels, item, blockedBy or criteria is named here, it counts as unread, even if it has a value. */
  readonly unread: readonly Unread[];
}

export interface BoardOption {
  readonly id: string;
  readonly name: string;
}

export interface BoardIteration {
  readonly id: string;
  readonly title: string;
  readonly startDate: string;
  readonly days: number;
}

export interface BoardField {
  readonly id: string;
  readonly name: string;
  readonly kind: 'text' | 'number' | 'date' | 'single-select' | 'iteration' | 'other';
  readonly options?: readonly BoardOption[] | undefined;
  readonly iterations?: readonly BoardIteration[] | undefined;
}

export interface Board {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly fields: readonly BoardField[];
}

export interface Release {
  readonly tag: string;
  readonly publishedAt: string;
}

export interface GitHubFacts {
  /** The project's own repository. Issues can come from others. */
  readonly repo: string;
  /** Only the issues that a step links to or that name a step. Others would only take space. */
  readonly issues: readonly GitHubIssue[];
  /** True only when Workshop looked for step markers in every issue of the repository. Without it, no issue is created. */
  readonly issuesComplete: boolean;
  /** The board that the project chose. If it was not read, unread names "board". */
  readonly board?: Board | undefined;
  readonly releases?: readonly Release[] | undefined;
  readonly unread: readonly Unread[];
}

export interface RepositoryFacts {
  readonly observedAt: string;
  readonly commits: readonly Commit[];
  readonly issues: readonly Issue[];
  readonly github?: GitHubFacts | undefined;
}

/** The step fields that Workshop and GitHub both hold. */
export const SYNC_FIELDS = ['status', 'tier', 'horizon', 'effort', 'dependsOn'] as const;
export type SyncField = (typeof SYNC_FIELDS)[number];

export type SyncValues = Partial<Pick<Step, SyncField>>;

/** The values that both sides had after an earlier sync. They show which side changed since then. */
export interface SyncedStep extends SyncValues {
  readonly stepID: string;
  readonly issue: IssueRef;
}

export interface SyncDecision {
  readonly stepID: string;
  readonly issue: IssueRef;
  readonly field: SyncField;
  /** The step is locked or has shipped, or GitHub shows two different new values. */
  readonly reason: 'locked' | 'shipped' | 'conflict';
  /** Each one holds a value for the field. The first one keeps Workshop's value. */
  readonly options: readonly SyncValues[];
}

/** A person's choice. It counts only while the decision still has the same issue and options. */
export interface SyncAnswer extends Pick<SyncDecision, 'stepID' | 'issue' | 'field' | 'options'> {
  /** The position in options. */
  readonly choice: number;
}

export interface GitHubSyncInput extends EditInput {
  readonly facts: RepositoryFacts;
  readonly synced?: readonly SyncedStep[] | undefined;
  readonly answers?: readonly SyncAnswer[] | undefined;
}

/**
 * One write to GitHub. The host reads the target again first. If it already has the new value, the write is done.
 * Otherwise, the host refuses the write when an expected value is different.
 */
export type GitHubWrite =
  | { readonly create_issue: { readonly repo: string; readonly title: string; readonly body: string; readonly labels: readonly string[] } }
  | { readonly set_state: { readonly issue: IssueRef; readonly expected: 'open' | 'closed'; readonly next: 'open' | 'closed' } }
  /** expected holds every label that the issue has now and that starts with tier:, horizon: or status:. */
  | { readonly set_labels: { readonly issue: IssueRef; readonly expected: readonly string[]; readonly add: readonly string[]; readonly remove: readonly string[] } }
  | { readonly set_blockers: { readonly issue: IssueRef; readonly expected: readonly IssueRef[]; readonly add: readonly IssueRef[]; readonly remove: readonly IssueRef[] } }
  /** Replaces only the text between the northstar:criteria markers. */
  | { readonly set_criteria: { readonly issue: IssueRef; readonly expected: string; readonly next: string } }
  | { readonly add_item: { readonly boardID: string; readonly issue: IssueRef } }
  | { readonly set_field: SetField };

export interface SetField {
  readonly boardID: string;
  readonly issue: IssueRef;
  /** Missing when the same plan adds the issue to the board. The board can then set values at once, so expected is missing too. */
  readonly itemID?: string | undefined;
  readonly fieldID: string;
  readonly name: string;
  /** Empty when the field has no value. */
  readonly expected?: string | undefined;
  readonly next: string;
  /** Only for a field with options. */
  readonly optionID?: string | undefined;
}

export type GitHubChange = GitHubWrite & {
  /** The same change has the same ID in every plan. */
  readonly id: string;
  readonly stepID: string;
};

export type SkipReason = UnreadReason
  /** Two steps claim one issue, or two issues claim one step or one board item. */
  | 'ambiguous'
  /** The linked issue names another step. */
  | 'wrong-issue'
  /** The issue names a step, but it lacks the roadmap:step label, which only a collaborator can add. */
  | 'unverified'
  /** GitHub says that the work is done. Only verify_ship can ship a step. */
  | 'needs-evidence'
  /** Someone opened the issue of a shipped step again. */
  | 'reopened'
  /** Someone removed the blocked or parked label, and nothing shows the new status. */
  | 'label-removed'
  /** The issue's text has no northstar:criteria markers. */
  | 'no-section'
  | 'no-field' | 'no-option' | 'unknown-value'
  /** The dependency would close a loop. */
  | 'cycle';

export interface SkippedField {
  /** Missing when the reason covers the whole board. */
  readonly stepID?: string | undefined;
  readonly field: string;
  readonly reason: SkipReason;
}

/**
 * Nothing here has happened yet. The host applies it only while baseRevision is still its saved revision.
 * A step's changes come first. The host saves the update of a step only after all its changes are done.
 * Otherwise, an old value that is left on GitHub looks like a new edit in the next plan.
 * A step with an open decision has no changes and no update.
 */
export interface GitHubSyncPlan {
  readonly baseRevision: number;
  readonly observedAt: string;
  readonly changes: readonly GitHubChange[];
  /** What Workshop takes from GitHub. Taking a value also pins the step. A step can also get its issue number here, which does not pin it. */
  readonly updates: readonly StepChange[];
  readonly decisions: readonly SyncDecision[];
  /** What both sides already have, with the earlier dependencies that this plan could not compare. The host saves it as synced. It replaces older values of the same fields. */
  readonly agreed: readonly SyncedStep[];
  readonly skipped: readonly SkippedField[];
}

export interface ProjectInput {
  readonly repoPath: string;
  readonly roadmap?: Roadmap | undefined;
}

/** The text of a repository's Northstar files, which the host reads from one commit. */
export interface ImportInput {
  readonly repoPath: string;
  readonly repoSlug: string;
  /** The revision number that the host gives the imported roadmap. */
  readonly revision: number;
  readonly branch: string;
  readonly sha: string;
  /** .northstar/store.json */
  readonly marker: string;
  /** Roadmap-Registry.md */
  readonly registry: string;
  /** Trajectory.md, or empty text when the repository has none. */
  readonly trajectory: string;
}

/** What a person decides before a project has a roadmap. Later, edit_trajectory changes the vision, non-goals and objectives. */
export interface InitializeInput {
  readonly repoPath: string;
  /** owner/name, or local/folder when the project has no remote. */
  readonly repoSlug: string;
  /** The revision number that the host gives the new roadmap. */
  readonly revision: number;
  readonly vision: string;
  readonly nonGoals: readonly string[];
  /** The titles, in order. */
  readonly objectives: readonly string[];
}

export interface FactsInput extends ProjectInput {
  readonly facts?: RepositoryFacts | undefined;
}

export interface EditInput extends ProjectInput {
  /** The host sets this. An edit without it counts as an agent's. */
  readonly actor?: Actor | undefined;
}

export interface EditCommand extends StepPlan, StepLinks {
  readonly id?: string | undefined;
}

export interface UpsertInput extends EditInput {
  readonly command: EditCommand;
  /** From the host's history. A new step never gets one of these IDs. */
  readonly deletedStepIDs?: readonly string[] | undefined;
}

export interface DeleteInput extends EditInput {
  readonly stepID: string;
}

/** An objective without an ID is new. */
export interface ObjectiveEdit {
  readonly id?: string | undefined;
  readonly title: string;
}

/** The complete new values. A saved objective that the list leaves out is removed. */
export interface TrajectoryCommand {
  readonly vision: string;
  readonly nonGoals: readonly string[];
  readonly objectives: readonly ObjectiveEdit[];
}

export interface TrajectoryInput extends EditInput {
  readonly command: TrajectoryCommand;
  /** From the host's history. A new objective never gets one of these IDs. */
  readonly deletedObjectiveIDs?: readonly string[] | undefined;
}

export interface SteerInput extends EditInput {
  readonly ideaID: string;
  readonly action: SteerAction;
}

export interface VerifyCommand {
  readonly stepID: string;
  readonly verifiedCriteriaIndices: readonly number[];
  readonly markShipped: boolean;
}

export interface VerifyInput extends EditInput, FactsInput {
  readonly command: VerifyCommand;
}

export interface BriefInput extends FactsInput {
  readonly focusTopic: string;
  readonly horizon: StepHorizon;
  readonly context?: string | undefined;
}

export interface SyncInput extends FactsInput {
  readonly dryRun: boolean;
}

export interface PortfolioInput {
  readonly projectPaths: readonly string[];
  readonly roadmaps?: readonly Roadmap[] | undefined;
}

/** The step's ID and only the fields that changed. An empty string clears a link. */
export type StepChange = Pick<Step, 'id'> & Partial<Omit<Step, 'id'>>;

/** The host applies this only while baseRevision is still its saved revision. */
export interface ChangeSet {
  readonly baseRevision: number;
  readonly addedSteps: readonly Step[];
  readonly changedSteps: readonly StepChange[];
}

/** The host also removes the idea with this ID, if it saved one. */
export interface Deletion {
  readonly baseRevision: number;
  readonly deletedStepID: string;
}

export interface TrajectoryChange extends Pick<Trajectory, 'vision' | 'nonGoals'> {
  readonly baseRevision: number;
  readonly objectives: readonly Objective[];
}

export interface HarvestDossier {
  readonly repoSlug: string;
  readonly harvestedAt: string;
  readonly recentCommits: readonly string[];
  readonly humanPinnedIssues: readonly string[];
  readonly readyToVerifyStepIDs: readonly string[];
  readonly driftNotes: readonly string[];
}

export interface SwarmBrief {
  readonly focusTopic: string;
  readonly targetHorizon: StepHorizon;
  readonly antigravityPrompt: string;
  readonly claudePrompt: string;
  readonly codexPrompt: string;
}

export interface SyncReceipt {
  readonly ok: boolean;
  readonly validatedStepCount: number;
  readonly acyclicDAG: boolean;
  readonly criticalPath: readonly string[];
  /** Always empty, because the provider is offline. */
  readonly syncedSurfaces: readonly [];
  readonly summary: string;
}

export interface PortfolioRow {
  readonly id: string;
  readonly projectName: string;
  readonly repoPath: string;
  readonly initialized: boolean;
  readonly objectivesCount: number;
  readonly shippedSteps: number;
  readonly totalSteps: number;
  readonly nowHorizonCount: number;
  readonly blockedCount: number;
}

export interface Portfolio {
  readonly projects: readonly PortfolioRow[];
}

export type PanelScreen = 'roadmap' | 'step' | 'objectives' | 'ideas';

export interface PanelView {
  readonly screen: PanelScreen;
  /** Starts at 0. A page past the end shows the last page. */
  readonly page: number;
  readonly pageSize: number;
  /** The step screen needs it, and the other screens ignore it. */
  readonly stepID?: string | undefined;
}

export interface RenderInput extends FactsInput {
  readonly view: PanelView;
}

export type PanelTone = 'primary' | 'secondary';
export type PanelLight = 'ok' | 'fail' | 'busy' | 'live' | 'neutral';
export type EmptyObject = Readonly<Record<string, never>>;

export interface PanelOption {
  readonly id: string;
  readonly label: string;
}

/** The parts of the host's panel format that the provider uses. The host's names for unnamed values are _0 and _1. */
export type PanelContent =
  | { readonly column: EmptyObject }
  | { readonly row: EmptyObject }
  | { readonly section: { readonly _0: string } }
  | { readonly label: { readonly _0: string; readonly _1: PanelTone } }
  | { readonly light: { readonly _0: PanelLight; readonly _1: string } }
  | { readonly text: { readonly _0: string } }
  | { readonly button: { readonly _0: string } }
  | { readonly choice: { readonly prompt: string; readonly options: readonly PanelOption[]; readonly action: string } };

export interface PanelNode {
  readonly id: string;
  readonly content: PanelContent;
  readonly children: readonly PanelNode[];
}

/** One request that the host can send. The host adds the project, the saved roadmap and the actor. */
export type PanelRequest =
  | { readonly render_panel: Pick<RenderInput, 'view'> }
  | { readonly upsert_step: Pick<UpsertInput, 'command'> }
  | { readonly steer_idea: Pick<SteerInput, 'ideaID' | 'action'> }
  | { readonly verify_ship: Pick<VerifyInput, 'command'> }
  /** Opens the host's review of a new plan. It writes nothing by itself. */
  | { readonly sync_github: EmptyObject }
  /** The host opens it only if it is on https://github.com/ and belongs to the project's repository or board. */
  | { readonly open_url: { readonly url: string } };

/** What a button does, or one option of a choice. */
export type PanelAction = PanelRequest & { readonly control: string; readonly option?: string | undefined };

export interface Panel {
  readonly baseRevision: number;
  readonly page: number;
  readonly pageCount: number;
  readonly panel: { readonly contract: 'ade/panel@0.1' | 'ade/panel@0.2' | 'ade/panel@0.4'; readonly revision: number; readonly root: PanelNode };
  readonly actions: readonly PanelAction[];
}

export interface RoadmapOperations {
  readonly import_roadmap: { readonly input: ImportInput; readonly result: Roadmap };
  readonly initialize_roadmap: { readonly input: InitializeInput; readonly result: Roadmap };
  readonly load_workspace: { readonly input: ProjectInput; readonly result: Roadmap };
  readonly upsert_step: { readonly input: UpsertInput; readonly result: ChangeSet };
  readonly delete_step: { readonly input: DeleteInput; readonly result: Deletion };
  readonly edit_trajectory: { readonly input: TrajectoryInput; readonly result: TrajectoryChange };
  readonly steer_idea: { readonly input: SteerInput; readonly result: ChangeSet };
  readonly verify_ship: { readonly input: VerifyInput; readonly result: ChangeSet };
  readonly harvest_reality: { readonly input: FactsInput; readonly result: HarvestDossier };
  readonly generate_swarm_brief: { readonly input: BriefInput; readonly result: SwarmBrief };
  readonly validate_and_sync: { readonly input: SyncInput; readonly result: SyncReceipt };
  readonly portfolio_rollup: { readonly input: PortfolioInput; readonly result: Portfolio };
  readonly render_panel: { readonly input: RenderInput; readonly result: Panel };
  readonly plan_github_sync: { readonly input: GitHubSyncInput; readonly result: GitHubSyncPlan };
}
export type OperationName = keyof RoadmapOperations;

export type RefusalCode = 'INVALID_PARAMS' | 'UNSUPPORTED_OP' | 'NOT_FOUND' | 'DENIED' | 'DAG_CYCLE' | 'STEP_IN_USE' | 'OBJECTIVE_IN_USE' | 'ROADMAP_TOO_LARGE';

/** An expected refusal. The provider sends it as an error reply. */
export class Refusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface JsonObject {
  readonly [key: string]: unknown;
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Counts bytes from code points, because QuickJS has no TextEncoder. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Describes the first problem in a value, or returns null when the value is a T. */
export interface Rule<T> {
  readonly problem: (value: unknown, path: string) => string | null;
  /** Never set. It ties the rule to its type. */
  readonly accepts?: T;
}

type OptionalKey<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type RequiredRules<T> = { readonly [K in Exclude<keyof T, OptionalKey<T>>]: Rule<T[K]> };
type OptionalRules<T> = { readonly [K in OptionalKey<T>]-?: Rule<Exclude<T[K], undefined>> };

const rule = <T,>(expected: string, accepts: (value: unknown) => boolean): Rule<T> =>
  ({ problem: (value, path) => (accepts(value) ? null : `${path} must be ${expected}`) });
const integer = (value: unknown, minimum: number, maximum = Infinity): boolean => Number.isInteger(value) && Number(value) >= minimum && Number(value) <= maximum;

const text = rule<string>('text', (value) => typeof value === 'string');
const name = rule<string>('text that is not empty', (value) => typeof value === 'string' && value !== '');
const slug = rule<string>('owner/name without spaces', (value) => typeof value === 'string' && /^[^/\s]+\/[^/\s]+$/.test(value));
const flag = rule<boolean>('true or false', (value) => typeof value === 'boolean');
const count = rule<number>('a whole number from 0', (value) => integer(value, 0));
const score = rule<number>('a whole number from 1 to 5', (value) => integer(value, 1, 5));
const oneOf = <T extends string>(values: readonly T[]): Rule<T> => rule<T>(`one of: ${values.join(', ')}`, (value) => values.some((item) => item === value));

function list<T>(item: Rule<T>): Rule<readonly T[]> {
  return {
    problem(value, path) {
      if (!Array.isArray(value)) return `${path} must be a list`;
      for (const [index, entry] of value.entries()) {
        const found = item.problem(entry, `${path}[${index}]`);
        if (found) return found;
      }
      return null;
    },
  };
}

const textMap: Rule<Readonly<Record<string, string>>> = {
  problem(value, path) {
    if (!isObject(value)) return `${path} must be an object`;
    for (const [key, entry] of Object.entries(value)) {
      const found = text.problem(entry, `${path}.${key}`);
      if (found) return found;
    }
    return null;
  },
};

function object<T extends object>(required: RequiredRules<T>, optional: OptionalRules<T>): Rule<T> {
  const needed = Object.keys(required);
  const rules = new Map<string, Rule<unknown>>(Object.entries({ ...required, ...optional }));
  return {
    problem(value, path) {
      if (!isObject(value)) return `${path} must be an object`;
      const missing = needed.find((key) => !Object.hasOwn(value, key));
      if (missing !== undefined) return `${path}.${missing} is missing`;
      for (const [key, entry] of Object.entries(value)) {
        const known = rules.get(key);
        const found = known ? known.problem(entry, `${path}.${key}`) : `${path}.${key} is not in the contract`;
        if (found) return found;
      }
      return null;
    },
  };
}

const tier = oneOf(TIERS);
const horizon = oneOf(HORIZONS);
const plan = {
  title: name, summary: text, tier, horizon, status: oneOf(STATUSES), objectiveIDs: list(name), dependsOn: list(name),
  exitCriteria: list(text), humanPin: flag, impact: score, effort: score,
};
const syncValues = { status: plan.status, tier, horizon, effort: score, dependsOn: plan.dependsOn };
const links = { assignedWorktree: text, correlatedThreadID: text };

const roadmap = object<Roadmap>({
  revision: count, repoSlug: text, repoPath: name, initialized: flag,
  trajectory: object<Trajectory>({
    vision: text, nonGoals: list(text), decisionTriggers: list(text), canonicalBranch: text, canonicalSha: text, wikiProjectionState: text,
  }, {}),
  objectives: list(object<Objective>({
    id: name, title: text, total: count, shipped: count, inProgress: count, ready: count, blocked: count, percent: count, health: text,
  }, {})),
  steps: list(object<Step>({ id: name, ...plan, verifiedCriteriaIndices: list(count) }, { issueNumber: count, ...links })),
  ideas: list(object<Idea>({ id: name, title: name, summary: text, tier, splitNeedsHuman: flag, agentPositions: textMap }, { discussionNumber: count })),
  providerId: name, usedFallback: flag,
}, {});

const issueRef = { repo: slug, number: count };
const refs = list(object<IssueRef>(issueRef, {}));
const unread = list(object<Unread>({ field: name, reason: oneOf<UnreadReason>(['denied', 'failed', 'incomplete']) }, {}));
const atMostOne = <T,>(items: Rule<readonly T[]>): Rule<readonly T[]> =>
  ({ problem: (value, path) => items.problem(value, path) ?? (Array.isArray(value) && value.length > 1 ? `${path} must have at most one item` : null) });
const github = object<GitHubFacts>({
  repo: slug, issuesComplete: flag, unread,
  issues: list(object<GitHubIssue>({ ...issueRef, title: text, state: oneOf(['open', 'closed']), unread }, {
    stepID: name, type: text, labels: list(name), assignees: list(name), milestone: text, parent: atMostOne(refs), subIssues: refs, blockedBy: refs,
    criteria: atMostOne(list(text)), pullRequests: list(object<PullRequest>({ ...issueRef, state: oneOf(['open', 'closed', 'merged']) }, { mergeCommit: text })),
    item: atMostOne(list(object<BoardItem>({ id: name, values: list(object<BoardValue>({ field: name, value: text }, {})) }, {}))),
  })),
}, {
  board: object<Board>({
    id: name, title: text, url: name,
    fields: list(object<BoardField>({ id: name, name, kind: oneOf(['text', 'number', 'date', 'single-select', 'iteration', 'other']) }, {
      options: list(object<BoardOption>({ id: name, name }, {})),
      iterations: list(object<BoardIteration>({ id: name, title: text, startDate: name, days: count }, {})),
    })),
  }, {}),
  releases: list(object<Release>({ tag: name, publishedAt: text }, {})),
});
const facts = object<RepositoryFacts>({
  observedAt: name, commits: list(object<Commit>({ sha: name, subject: text }, {})),
  issues: list(object<Issue>({ number: count, title: text, state: oneOf(['open', 'closed']) }, {})),
}, { github });
const project = { repoPath: name };
const actor = oneOf<Actor>(['human', 'agent']);

const MAX_PAGE_SIZE = 16;
const viewFields = object<PanelView>({
  screen: oneOf<PanelScreen>(['roadmap', 'step', 'objectives', 'ideas']), page: count,
  pageSize: rule<number>(`a whole number from 1 to ${MAX_PAGE_SIZE}`, (value) => integer(value, 1, MAX_PAGE_SIZE)),
}, { stepID: name });
const view: Rule<PanelView> = {
  problem: (value, path) => viewFields.problem(value, path) ??
    (isObject(value) && value['screen'] === 'step' && !Object.hasOwn(value, 'stepID') ? `${path}.stepID is missing` : null),
};

export const OPERATION_INPUTS: { readonly [K in OperationName]: Rule<RoadmapOperations[K]['input']> } = {
  import_roadmap: object<ImportInput>({ ...project, repoSlug: name, revision: count, branch: name, sha: name, marker: text, registry: text, trajectory: text }, {}),
  initialize_roadmap: object<InitializeInput>({ ...project, repoSlug: slug, revision: count, vision: text, nonGoals: list(name), objectives: list(name) }, {}),
  load_workspace: object<ProjectInput>(project, { roadmap }),
  upsert_step: object<UpsertInput>({ ...project, command: object<EditCommand>(plan, { id: name, ...links }) }, { roadmap, actor, deletedStepIDs: list(name) }),
  delete_step: object<DeleteInput>({ ...project, stepID: name }, { roadmap, actor }),
  edit_trajectory: object<TrajectoryInput>({
    ...project, command: object<TrajectoryCommand>({ vision: text, nonGoals: list(name), objectives: list(object<ObjectiveEdit>({ title: name }, { id: name })) }, {}),
  }, { roadmap, actor, deletedObjectiveIDs: list(name) }),
  steer_idea: object<SteerInput>({ ...project, ideaID: name, action: oneOf(['promote', 'defer', 'park']) }, { roadmap, actor }),
  verify_ship: object<VerifyInput>({
    ...project, command: object<VerifyCommand>({ stepID: name, verifiedCriteriaIndices: list(count), markShipped: flag }, {}),
  }, { roadmap, actor, facts }),
  harvest_reality: object<FactsInput>(project, { roadmap, facts }),
  generate_swarm_brief: object<BriefInput>({ ...project, focusTopic: text, horizon }, { roadmap, facts, context: text }),
  validate_and_sync: object<SyncInput>({ ...project, dryRun: flag }, { roadmap, facts }),
  portfolio_rollup: object<PortfolioInput>({ projectPaths: list(name) }, { roadmaps: list(roadmap) }),
  render_panel: object<RenderInput>({ ...project, view }, { roadmap, facts }),
  plan_github_sync: object<GitHubSyncInput>({ ...project, facts }, {
    roadmap, actor, synced: list(object<SyncedStep>({ stepID: name, issue: object<IssueRef>(issueRef, {}) }, syncValues)),
    answers: list(object<SyncAnswer>({ stepID: name, issue: object<IssueRef>(issueRef, {}), field: oneOf(SYNC_FIELDS), options: list(object<SyncValues>({}, syncValues)), choice: count }, {})),
  }),
};

export function isOperation(op: string): op is OperationName {
  return Object.hasOwn(OPERATION_INPUTS, op);
}

/** Returns the value with its checked type, or refuses it. */
export function parseInput<T>(input: Rule<T>, value: unknown): T {
  const found = input.problem(value, 'params');
  if (found) throw new Refusal('INVALID_PARAMS', `${found}.`);
  return value as T;
}
