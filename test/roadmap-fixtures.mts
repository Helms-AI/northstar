// Invented roadmaps and requests for the native provider tests.
import type { OperationName, RepositoryFacts, Roadmap, Step } from '../native/roadmap-contract.mts';
import type { ProviderIdentity } from '../native/roadmap-provider.mts';

export const CONTRACT = '@helms-ai/northstar-roadmap@1';
export const PROVIDER_ID = 'invented-provider';
export const PROJECT = '/invented/bakery';

export const FACTS: RepositoryFacts = { observedAt: '2026-01-02T03:04:05Z', commits: [{ sha: 'abcdef0123', subject: 'Warm the oven' }], issues: [] };

export function makeStep(id: string, changes: Partial<Step> = {}): Step {
  return {
    id, title: `Step ${id}`, summary: 'Invented', tier: 'critical', horizon: 'now', status: 'ready', objectiveIDs: ['Fresh bread'], dependsOn: [],
    exitCriteria: ['Baked', 'Tasted'], verifiedCriteriaIndices: [], humanPin: false, impact: 4, effort: 2, ...changes,
  };
}

export function makeRoadmap(changes: Partial<Roadmap> = {}): Roadmap {
  const objective = (id: string): Roadmap['objectives'][number] => ({ id, title: id, total: 0, shipped: 0, inProgress: 0, ready: 0, blocked: 0, percent: 0, health: '' });
  return {
    revision: 3, repoSlug: 'invented/bakery', repoPath: PROJECT, initialized: true,
    trajectory: { vision: 'Bake good bread', nonGoals: ['No cakes'], decisionTriggers: [], canonicalBranch: 'main', canonicalSha: '', wikiProjectionState: 'disabled' },
    // Any text can be an objective ID.
    objectives: [objective('Fresh bread'), objective('NS-2'), objective('Zero waste')],
    steps: [
      makeStep('rm-103', { dependsOn: ['rm-102'], horizon: 'next', status: 'in-progress', objectiveIDs: ['Fresh bread', 'NS-2'], impact: 3 }),
      makeStep('rm-101', { status: 'shipped', verifiedCriteriaIndices: [0, 1], issueNumber: 11 }),
      makeStep('rm-102', { dependsOn: ['rm-101'], humanPin: true, assignedWorktree: '/w/2', correlatedThreadID: '' }),
      makeStep('rm-104', { status: 'idea', tier: 'moonshot', horizon: 'someday', objectiveIDs: [] }),
    ],
    ideas: [{ id: 'rm-104', title: 'Bread by drone', summary: 'Fly it', tier: 'moonshot', splitNeedsHuman: true, agentPositions: { claude: 'Wait' }, discussionNumber: 9 }],
    providerId: 'another', usedFallback: true, ...changes,
  };
}

const base = { repoPath: PROJECT, roadmap: makeRoadmap() };

export const VALID_PARAMS = {
  load_workspace: base,
  upsert_step: { ...base, command: { title: 'New', summary: '', tier: 'critical', horizon: 'now', status: 'ready', objectiveIDs: [], dependsOn: [], exitCriteria: [], humanPin: false, impact: 3, effort: 1 } },
  steer_idea: { ...base, ideaID: 'rm-104', action: 'promote' },
  verify_ship: { ...base, command: { stepID: 'rm-103', verifiedCriteriaIndices: [0, 1], markShipped: true }, facts: FACTS },
  harvest_reality: { ...base, facts: FACTS },
  generate_swarm_brief: { ...base, focusTopic: 'crust', horizon: 'now', facts: FACTS, context: 'The oven runs cold.' },
  validate_and_sync: { ...base, dryRun: true },
  portfolio_rollup: { projectPaths: [PROJECT, '/invented/new-shop'], roadmaps: [base.roadmap] },
} as const satisfies Record<OperationName, object>;

export const IDENTITY: ProviderIdentity = {
  pluginID: 'example.roadmap',
  version: '9.8.7',
  offers: [{ id: PROVIDER_ID, contract: CONTRACT, contractVersion: '1.1.0', operations: Object.keys(VALID_PARAMS) }],
};

export interface DirectRequest {
  readonly spi: string;
  readonly id: string;
  readonly contract: string;
  readonly op: string;
  readonly params: unknown;
}

export interface WorkerRequest {
  readonly schema: string;
  readonly id: string;
  readonly operation: { readonly contract: string; readonly version: string; readonly name: string };
  readonly text: string;
}

export const request = (op: string, params: unknown, id = 'request-1'): DirectRequest => ({ spi: '0.2', id, contract: CONTRACT, op, params });

/** The inner request leaves out its contract, because the envelope already names it. */
export function wrapRequest(op: string, params: unknown, id?: string): WorkerRequest {
  const { contract: _contract, ...inner } = request(op, params, id);
  return {
    schema: 'workshop-worker@1', id: '0F0E0D0C-1111-4222-8333-444455556666',
    operation: { contract: CONTRACT, version: '1.1.0', name: op }, text: JSON.stringify(inner),
  };
}
