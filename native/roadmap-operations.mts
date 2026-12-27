// The fourteen roadmap operations. Each one takes the saved roadmap, or what a new one starts from, and returns a result, so nothing is stored here.
// The engine decides scores, order, cycles, protected steps and completion. The saved roadmap stays the source of every field.

import { analyzeGraph, findCycles } from '../lib/core/dag.mts';
import { buildAgentPrompts, mergeProposals } from '../lib/core/eip-orchestration.mts';
import { validateRegistry } from '../lib/core/pipeline.mts';
import {
  DEFAULT_AUTONOMY_MODE, EFFORTS, normalizeStep, SCHEMA_VERSION, type RoadmapRegistry, type RoadmapStep, type StepImpact,
} from '../lib/core/types.mts';
import {
  OPERATION_INPUTS, parseInput, Refusal, type Actor, type BriefInput, type ChangeSet, type DeleteInput, type Deletion, type FactsInput, type GitHubSyncInput, type GitHubSyncPlan, type HarvestDossier, type Idea, type ImportInput, type InitializeInput, type Issue, type Objective, type OperationName, type Panel,
  type Portfolio, type PortfolioInput, type ProjectInput, type RenderInput, type RepositoryFacts, type Roadmap, type RoadmapOperations, type SteerInput, type Step,
  type StepChange, type SwarmBrief, type SyncInput, type SyncReceipt, type TrajectoryChange, type TrajectoryInput, type UpsertInput, type VerifyInput,
} from './roadmap-contract.mts';
import { planGitHubSync } from './github-sync.mts';
import { readRoadmapFiles } from './roadmap-import.mts';
import { drawPanel } from './roadmap-panel.mts';

/** The engine has four impact levels. Level 3 counts as Medium in its analysis, and replies keep the saved number. */
const IMPACT_LEVELS: readonly StepImpact[] = ['Low', 'Medium', 'Medium', 'High', 'Transformative'];
/** The engine stamps its own copy of a step. That copy is never returned, so any fixed date works. */
const UNUSED_DATE = '2000-01-01';

const lastParts = (path: string, parts: number): string => path.split('/').filter(Boolean).slice(-parts).join('/');

function openRoadmap(repoPath: string, saved: Roadmap | undefined): Roadmap {
  if (!saved) {
    return {
      revision: 0, repoSlug: lastParts(repoPath, 2), repoPath, initialized: false,
      trajectory: { vision: '', nonGoals: [], decisionTriggers: [], canonicalBranch: '', canonicalSha: '', wikiProjectionState: 'disabled' },
      objectives: [], steps: [], ideas: [], providerId: '', usedFallback: false,
    };
  }
  if (saved.repoPath !== repoPath) throw new Refusal('INVALID_PARAMS', 'The roadmap belongs to another project.');
  const steps = new Set(saved.steps.map(({ id }) => id));
  const ideas = new Set(saved.ideas.map(({ id }) => id));
  const objectives = new Set(saved.objectives.map(({ id }) => id));
  if (steps.size !== saved.steps.length || ideas.size !== saved.ideas.length || objectives.size !== saved.objectives.length) {
    throw new Refusal('INVALID_PARAMS', 'The roadmap repeats an ID.');
  }
  for (const id of ideas) if (!steps.has(id)) throw new Refusal('INVALID_PARAMS', `Idea ${id} has no step.`);
  return saved;
}

/** The engine names objectives NS-1, NS-2 and so on. The contract allows any text, so each one gets its position as a name. */
function toEngine({ repoSlug, repoPath, objectives, steps }: Roadmap): RoadmapRegistry {
  const names = new Map(objectives.map(({ id }, index) => [id, `NS-${index + 1}`]));
  return {
    schema_version: SCHEMA_VERSION, repo: repoSlug || repoPath, last_run_at: '', last_analyzed_sha: null, autonomy_mode: DEFAULT_AUTONOMY_MODE,
    north_stars: objectives.map(({ id, title }) => ({ id: names.get(id) ?? id, title })),
    steps: steps.map((step) => toEngineStep(step, step.objectiveIDs.flatMap((id) => names.get(id) ?? []))),
  };
}

function toEngineStep(step: Step, northStars: readonly string[] = []): RoadmapStep {
  const { id, title, summary, tier, status, horizon, impact, effort } = step;
  return normalizeStep({
    id, title, summary, tier, status, horizon, impact: IMPACT_LEVELS[impact - 1] ?? 'Medium', effort: EFFORTS[effort - 1] ?? 'M',
    human_pin: step.humanPin, north_stars: [...northStars], depends_on: [...step.dependsOn], exit_criteria: [...step.exitCriteria],
    github: { issue: step.issueNumber ?? null }, updated_at: UNUSED_DATE,
  });
}

function withSteps(registry: RoadmapRegistry, steps: RoadmapStep[]): RoadmapRegistry {
  return { ...registry, steps };
}

function score(roadmap: Roadmap): readonly Objective[] {
  const registry = toEngine(roadmap);
  // Scores do not depend on the order of the steps, so leave the dependencies out.
  const { scorecard } = analyzeGraph(withSteps(registry, registry.steps.map((step) => ({ ...step, depends_on: [] }))));
  const rows = new Map(scorecard.map((row) => [row.id, row]));
  return roadmap.objectives.map((objective, index) => {
    const row = rows.get(`NS-${index + 1}`);
    if (!row) return objective;
    const { total, shipped, in_progress: inProgress, ready, blocked, percent, health } = row;
    return { ...objective, total, shipped, inProgress, ready, blocked, percent, health };
  });
}

function loadWorkspace({ repoPath, roadmap: saved }: ProjectInput, providerID: string): Roadmap {
  const roadmap = openRoadmap(repoPath, saved);
  const known = new Set(roadmap.ideas.map(({ id }) => id));
  const unsaved = roadmap.steps.filter(({ id, status }) => status === 'idea' && !known.has(id))
    .map(({ id, title, summary, tier }): Idea => ({ id, title, summary, tier, splitNeedsHuman: false, agentPositions: {} }));
  return { ...roadmap, objectives: score(roadmap), ideas: [...roadmap.ideas, ...unsaved], providerId: providerID, usedFallback: false };
}

function importRoadmap(files: ImportInput, providerID: string): Roadmap {
  const roadmap: Roadmap = { ...readRoadmapFiles(files), providerId: providerID };
  return loadWorkspace(parseInput(OPERATION_INPUTS.load_workspace, { repoPath: files.repoPath, roadmap }), providerID);
}

/** Each objective takes more than 105 bytes of the reply, so a longer list could never fit in one. */
const MAX_NEW_OBJECTIVES = 10_000;

function refuseManyObjectives(objectives: readonly unknown[]): void {
  if (objectives.length > MAX_NEW_OBJECTIVES) throw new Refusal('ROADMAP_TOO_LARGE', `This operation handles at most ${MAX_NEW_OBJECTIVES} objectives.`);
}

/** The engine fills in the counts. */
const newObjective = (id: string, title: string): Objective =>
  ({ id, title, total: 0, shipped: 0, inProgress: 0, ready: 0, blocked: 0, percent: 0, health: '' });

function initializeRoadmap({ repoPath, repoSlug, revision, vision, nonGoals, objectives }: InitializeInput, providerID: string): Roadmap {
  refuseManyObjectives(objectives);
  const empty = openRoadmap(repoPath, undefined);
  const roadmap: Roadmap = {
    ...empty, repoSlug, revision, initialized: true, trajectory: { ...empty.trajectory, vision, nonGoals },
    objectives: objectives.map((title, index) => newObjective(`NS-${index + 1}`, title)),
  };
  return loadWorkspace({ repoPath, roadmap }, providerID);
}

/** Asks the engine whether agents may change this step. */
function refuseProtected(roadmap: Roadmap, step: Step, actor: Actor): void {
  if (actor === 'human') return;
  const registry = withSteps(toEngine({ ...roadmap, steps: [] }), [toEngineStep({ ...step, dependsOn: [] })]);
  const { delta } = mergeProposals(registry, { proposals: [{ id: step.id, action: 'update' }], today: UNUSED_DATE });
  if (delta.skippedPinned.length > 0) throw new Refusal('DENIED', `Only a person can edit ${step.id}, because it is pinned, blocked or parked.`);
}

function engineErrors(roadmap: Roadmap, step: Step | undefined): readonly string[] {
  const steps = step ? [toEngineStep({ ...step, dependsOn: [] })] : [];
  return validateRegistry(withSteps(toEngine({ ...roadmap, steps: [] }), steps)).errors;
}

/** Refuses only problems that this edit adds, so an old fault never blocks other work. */
function refuseNewProblems(roadmap: Roadmap, before: Step | undefined, after: Step): void {
  const old = engineErrors(roadmap, before);
  const problem = engineErrors(roadmap, after).find((error) => !old.includes(error));
  if (problem) throw new Refusal('INVALID_PARAMS', `${problem}.`);

  const added = after.dependsOn.filter((id) => !before?.dependsOn.includes(id));
  const edges = new Map(roadmap.steps.map(({ id, dependsOn }) => [id, { id, depends_on: dependsOn }]));
  edges.set(after.id, { id: after.id, depends_on: added });
  const unknown = added.find((id) => !edges.has(id));
  if (unknown !== undefined) throw new Refusal('INVALID_PARAMS', `Step ${after.id} depends on unknown step ${unknown}.`);
  // Starting at the edited step finds every loop that its new dependencies close.
  const start = { id: after.id, depends_on: added };
  const cycle = findCycles([start], edges).find((path) => path.includes(after.id));
  if (cycle) throw new Refusal('DAG_CYCLE', `This would create a dependency cycle: ${cycle.join(' -> ')}.`);
}

/** No operation changes an issue number. */
const CHANGEABLE = [
  'title', 'summary', 'tier', 'horizon', 'status', 'objectiveIDs', 'dependsOn', 'exitCriteria', 'verifiedCriteriaIndices',
  'humanPin', 'impact', 'effort', 'assignedWorktree', 'correlatedThreadID',
] as const satisfies readonly (keyof Step)[];

function changeStep({ revision }: Roadmap, before: Step, after: Step): ChangeSet {
  // Only a link can be absent, and that means the same as an empty one.
  const changed = CHANGEABLE.filter((key) => JSON.stringify(before[key] ?? '') !== JSON.stringify(after[key] ?? ''));
  const fields: Partial<Step> = Object.fromEntries(changed.map((key) => [key, after[key] ?? '']));
  const change: StepChange = { ...fields, id: after.id };
  return { baseRevision: revision, addedSteps: [], changedSteps: changed.length > 0 ? [change] : [] };
}

/**
 * Gives IDs whose number is one higher than every used one. It skips numbers over 15 digits, because
 * JavaScript cannot count them exactly, and then checks that the ID is free.
 */
function unusedIDs(prefix: 'rm' | 'NS', digits: number, used: ReadonlySet<string>): () => string {
  const pattern = new RegExp(`^${prefix}-0*(\\d{1,15})$`);
  let last = 0;
  for (const id of used) last = Math.max(last, Number(pattern.exec(id)?.[1] ?? 0));
  return () => {
    let id: string;
    do id = `${prefix}-${String(++last).padStart(digits, '0')}`; while (used.has(id));
    return id;
  };
}

function upsertStep({ repoPath, roadmap: saved, command, actor = 'agent', deletedStepIDs = [] }: UpsertInput): ChangeSet {
  const roadmap = openRoadmap(repoPath, saved);
  const id = command.id ?? unusedIDs('rm', 3, new Set([...roadmap.steps.map((step) => step.id), ...deletedStepIDs]))();
  const before = roadmap.steps.find((step) => step.id === id);
  if (!before && deletedStepIDs.includes(id)) throw new Refusal('INVALID_PARAMS', `Step ${id} was deleted, so a new step cannot use its ID.`);
  if (before) refuseProtected(roadmap, before, actor);
  if (actor !== 'human') {
    if (command.humanPin) throw new Refusal('DENIED', 'Only a person can pin a step.');
    if (command.status === 'shipped' && before?.status !== 'shipped') {
      throw new Refusal('DENIED', 'An agent must use verify_ship to mark a step as shipped.');
    }
  }
  const after: Step = {
    ...command, id, verifiedCriteriaIndices: (before?.verifiedCriteriaIndices ?? []).filter((index) => index < command.exitCriteria.length),
    ...(before?.issueNumber === undefined ? {} : { issueNumber: before.issueNumber }),
  };
  refuseNewProblems(roadmap, before, after);
  return before ? changeStep(roadmap, before, after) : { baseRevision: roadmap.revision, addedSteps: [after], changedSteps: [] };
}

const SHOWN_STEPS = 5;

/** Names the first few steps, and counts the rest. */
function nameSteps(steps: readonly Step[]): string {
  const names = steps.slice(0, SHOWN_STEPS).map(({ id }) => id).join(', ');
  return steps.length > SHOWN_STEPS ? `${names} and ${steps.length - SHOWN_STEPS} more` : names;
}

/** Opens a saved roadmap for a change that only a person can make. */
function openForPerson(repoPath: string, saved: Roadmap | undefined, actor: Actor | undefined): Roadmap {
  if (actor !== 'human') throw new Refusal('DENIED', 'Only a person can make this change.');
  if (!saved) throw new Refusal('NOT_FOUND', 'The project has no saved roadmap.');
  return openRoadmap(repoPath, saved);
}

function deleteStep({ repoPath, roadmap: saved, stepID, actor }: DeleteInput): Deletion {
  const { revision, steps } = openForPerson(repoPath, saved, actor);
  if (!steps.some(({ id }) => id === stepID)) throw new Refusal('NOT_FOUND', `The roadmap has no step ${stepID}.`);
  const dependents = steps.filter(({ id, dependsOn }) => id !== stepID && dependsOn.includes(stepID));
  if (dependents.length > 0) throw new Refusal('STEP_IN_USE', `Step ${stepID} cannot be deleted, because other steps depend on it: ${nameSteps(dependents)}.`);
  return { baseRevision: revision, deletedStepID: stepID };
}

function editTrajectory({ repoPath, roadmap: saved, command, actor, deletedObjectiveIDs = [] }: TrajectoryInput, providerID: string): TrajectoryChange {
  const roadmap = openForPerson(repoPath, saved, actor);
  const { vision, nonGoals, objectives } = command;
  refuseManyObjectives(objectives);
  const known = new Set(roadmap.objectives.map(({ id }) => id));
  const kept = new Set<string>();
  for (const { id } of objectives) {
    if (id === undefined) continue;
    if (!known.has(id)) throw new Refusal('NOT_FOUND', `The roadmap has no objective ${id}.`);
    if (kept.has(id)) throw new Refusal('INVALID_PARAMS', `The list repeats objective ${id}.`);
    kept.add(id);
  }
  const named = new Set(roadmap.steps.flatMap(({ objectiveIDs }) => objectiveIDs));
  const lost = roadmap.objectives.find(({ id }) => !kept.has(id) && named.has(id));
  if (lost) {
    const steps = roadmap.steps.filter(({ objectiveIDs }) => objectiveIDs.includes(lost.id));
    throw new Refusal('OBJECTIVE_IN_USE', `Objective ${lost.id} cannot be removed, because steps name it: ${nameSteps(steps)}.`);
  }
  const nextID = unusedIDs('NS', 1, new Set([...known, ...named, ...deletedObjectiveIDs]));
  const edited: Roadmap = { ...roadmap, objectives: objectives.map(({ id, title }) => newObjective(id ?? nextID(), title)) };
  return { baseRevision: roadmap.revision, vision, nonGoals, objectives: loadWorkspace({ repoPath, roadmap: edited }, providerID).objectives };
}

function steerIdea({ repoPath, roadmap: saved, ideaID, action, actor = 'agent' }: SteerInput): ChangeSet {
  const roadmap = openRoadmap(repoPath, saved);
  const idea = roadmap.steps.find(({ id, status }) => id === ideaID && status === 'idea');
  if (!idea) throw new Refusal('NOT_FOUND', `The roadmap has no idea ${ideaID}.`);
  refuseProtected(roadmap, idea, actor);
  switch (action) {
    case 'promote': {
      const tier = idea.tier === 'moonshot' || idea.tier === 'maybe-later' ? 'nice-to-have' : idea.tier;
      return changeStep(roadmap, idea, { ...idea, status: 'ready', horizon: 'next', tier, humanPin: idea.humanPin || actor === 'human' });
    }
    case 'defer': return changeStep(roadmap, idea, { ...idea, tier: 'maybe-later' });
    case 'park': return changeStep(roadmap, idea, { ...idea, status: 'parked' });
  }
}

function issueState({ issueNumber }: Step, facts: RepositoryFacts | undefined): Issue['state'] | undefined {
  return facts?.issues.find(({ number }) => number === issueNumber)?.state;
}

/** Every criterion must be verified. A linked issue must be closed, but a person may ship while its state is unknown. */
function mayShip(step: Step, facts: RepositoryFacts | undefined, actor: Actor): boolean {
  const { exitCriteria, verifiedCriteriaIndices } = step;
  const state = issueState(step, facts) ?? (step.issueNumber === undefined || actor === 'human' ? 'closed' : 'open');
  return exitCriteria.length > 0 && verifiedCriteriaIndices.length === exitCriteria.length && state === 'closed';
}

function verifyShip({ repoPath, roadmap: saved, command, facts, actor = 'agent' }: VerifyInput): ChangeSet {
  const roadmap = openRoadmap(repoPath, saved);
  const before = roadmap.steps.find(({ id }) => id === command.stepID);
  if (!before) throw new Refusal('NOT_FOUND', `The roadmap has no step ${command.stepID}.`);
  refuseProtected(roadmap, before, actor);
  const verifiedCriteriaIndices = before.exitCriteria.map((_, index) => index).filter((index) => command.verifiedCriteriaIndices.includes(index));
  const verified: Step = { ...before, verifiedCriteriaIndices };
  return changeStep(roadmap, before, command.markShipped && mayShip(verified, facts, actor) ? { ...verified, status: 'shipped' } : verified);
}

function driftNotes({ steps }: Roadmap, facts: RepositoryFacts | undefined): readonly string[] {
  if (!facts) return ['Workshop supplied no repository facts.'];
  return steps.flatMap((step) => {
    const state = issueState(step, facts);
    if (!state || (step.status === 'shipped') === (state === 'closed')) return [];
    return [`${step.id} is ${step.status}, but issue #${step.issueNumber} is ${state}.`];
  });
}

const commitLines = (facts: RepositoryFacts | undefined): readonly string[] =>
  (facts?.commits ?? []).map(({ sha, subject }) => `${sha.slice(0, 7)} ${subject}`);

function harvestReality({ repoPath, roadmap: saved, facts }: FactsInput): HarvestDossier {
  const roadmap = openRoadmap(repoPath, saved);
  return {
    repoSlug: roadmap.repoSlug,
    harvestedAt: facts?.observedAt ?? '',
    recentCommits: commitLines(facts),
    humanPinnedIssues: roadmap.steps.filter(({ humanPin, issueNumber }) => humanPin && typeof issueNumber === 'number')
      .map(({ id, title, issueNumber }) => `#${issueNumber} ${id}: ${title}`),
    readyToVerifyStepIDs: roadmap.steps.filter(({ status, verifiedCriteriaIndices }) => status === 'in-progress' && verifiedCriteriaIndices.length > 0)
      .map(({ id }) => id),
    driftNotes: driftNotes(roadmap, facts),
  };
}

function generateSwarmBrief({ repoPath, roadmap: saved, focusTopic, horizon, facts, context }: BriefInput): SwarmBrief {
  const roadmap = openRoadmap(repoPath, saved);
  const { vision, nonGoals } = roadmap.trajectory;
  const open = roadmap.steps.filter((step) => step.horizon === horizon && step.status !== 'shipped' && step.status !== 'superseded');
  const section = (title: string, lines: readonly string[]): readonly string[] => (lines.length > 0 ? [`${title}:`, ...lines.map((line) => `- ${line}`)] : []);
  const dossierSummary = [
    `Target horizon: ${horizon}`,
    ...(vision ? [`Vision: ${vision}`] : []),
    ...section('Non-goals', nonGoals),
    // Three prompts repeat this list, so it leaves the summaries out.
    ...section('Open steps', open.map(({ id, title, status }) => `${id} (${status}): ${title}`)),
    ...section('Recent commits', commitLines(facts)),
    ...section('Drift', driftNotes(roadmap, facts)),
    ...(context ? ['Context from Workshop:', context] : []),
  ].join('\n');
  const { round1 } = buildAgentPrompts({ repo: roadmap.repoSlug || repoPath, focusPrompt: focusTopic, dossierSummary });
  return {
    focusTopic, targetHorizon: horizon,
    antigravityPrompt: round1.antigravity_explorer, claudePrompt: round1.claude_strategist, codexPrompt: round1.codex_auditor,
  };
}

const SHOWN_ERRORS = 5;
/** The engine keeps the longest path to every open step. In one chain, more steps than this could use up the memory limit. */
const MAX_OPEN_STEPS = 2_000;

function validateAndSync({ repoPath, roadmap: saved, facts }: SyncInput): SyncReceipt {
  const roadmap = openRoadmap(repoPath, saved);
  if (roadmap.steps.filter(({ status }) => status !== 'shipped' && status !== 'superseded').length > MAX_OPEN_STEPS) {
    throw new Refusal('ROADMAP_TOO_LARGE', `This check handles at most ${MAX_OPEN_STEPS} open steps.`);
  }
  const registry = toEngine(roadmap);
  const { ok, errors, stepCount, cycles } = validateRegistry(registry);
  const acyclicDAG = cycles.length === 0;
  const drift = facts ? driftNotes(roadmap, facts).length : 0;
  const summary = [
    `Checked ${stepCount} steps.`,
    ...errors.slice(0, SHOWN_ERRORS).map((error) => `${error}.`),
    ...(errors.length > SHOWN_ERRORS ? [`${errors.length - SHOWN_ERRORS} more problems.`] : []),
    ...(drift > 0 ? [`Steps that disagree with GitHub: ${drift}.`] : []),
    'Nothing was synced.',
  ].join(' ');
  return { ok, validatedStepCount: stepCount, acyclicDAG, criticalPath: acyclicDAG ? analyzeGraph(registry).criticalPath : [], syncedSurfaces: [], summary };
}

function portfolioRollup({ projectPaths, roadmaps = [] }: PortfolioInput): Portfolio {
  const saved = new Map(roadmaps.map((roadmap) => [roadmap.repoPath, roadmap]));
  if (saved.size !== roadmaps.length) throw new Refusal('INVALID_PARAMS', 'Two roadmaps belong to the same project.');
  const paths = new Set(projectPaths);
  for (const path of saved.keys()) if (!paths.has(path)) throw new Refusal('INVALID_PARAMS', 'A roadmap belongs to a project that was not requested.');
  return {
    projects: [...paths].map((path) => {
      const { initialized, objectives, steps } = openRoadmap(path, saved.get(path));
      return {
        id: path, projectName: lastParts(path, 1) || path, repoPath: path, initialized, objectivesCount: objectives.length,
        shippedSteps: steps.filter(({ status }) => status === 'shipped').length, totalSteps: steps.length,
        nowHorizonCount: steps.filter(({ horizon }) => horizon === 'now').length, blockedCount: steps.filter(({ status }) => status === 'blocked').length,
      };
    }),
  };
}

/** Loading first gives the panel the engine's scores and every open idea. */
function renderPanel({ repoPath, roadmap, view, facts }: RenderInput, providerID: string): Panel {
  return drawPanel(loadWorkspace({ repoPath, roadmap }, providerID), view, facts);
}

function planSync({ roadmap: saved, ...input }: GitHubSyncInput): GitHubSyncPlan {
  if (!saved) throw new Refusal('NOT_FOUND', 'The project has no saved roadmap.');
  const roadmap = openRoadmap(input.repoPath, saved);
  return planGitHubSync(roadmap, input, (step) => toEngineStep({ ...step, dependsOn: [] }), { includeMetadata: false });
}

export const OPERATIONS: { readonly [K in OperationName]: (input: RoadmapOperations[K]['input'], providerID: string) => RoadmapOperations[K]['result'] } = {
  import_roadmap: importRoadmap,
  initialize_roadmap: initializeRoadmap,
  load_workspace: loadWorkspace,
  upsert_step: upsertStep,
  delete_step: deleteStep,
  edit_trajectory: editTrajectory,
  steer_idea: steerIdea,
  verify_ship: verifyShip,
  harvest_reality: harvestReality,
  generate_swarm_brief: generateSwarmBrief,
  validate_and_sync: validateAndSync,
  portfolio_rollup: portfolioRollup,
  render_panel: renderPanel,
  plan_github_sync: planSync,
};
