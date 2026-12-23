// The types of @helms-ai/northstar-roadmap@1 version 1.3.0, and the checks for its inputs.
// Every object is closed: an unknown field is an error.

import { HORIZONS, STATUSES, TIERS, type NorthStarScorecardRow, type StepHorizon, type StepStatus, type StepTier } from '../lib/core/types.mts';

export const ROADMAP_CONTRACT = '@helms-ai/northstar-roadmap@1' as const;
export const ROADMAP_CONTRACT_VERSION = '1.3.0' as const;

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

export interface RepositoryFacts {
  readonly observedAt: string;
  readonly commits: readonly Commit[];
  readonly issues: readonly Issue[];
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

export interface RenderInput extends ProjectInput {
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
  | { readonly verify_ship: Pick<VerifyInput, 'command'> };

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

const facts = object<RepositoryFacts>({
  observedAt: name, commits: list(object<Commit>({ sha: name, subject: text }, {})),
  issues: list(object<Issue>({ number: count, title: text, state: oneOf(['open', 'closed']) }, {})),
}, {});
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
  render_panel: object<RenderInput>({ ...project, view }, { roadmap }),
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
