// Invented roadmaps and requests for the native provider tests.
import { serializeRegistryYaml } from '../lib/core/registry-codec.mts';
import type { RoadmapRegistryInput } from '../lib/core/types.mts';
import type { Board, GitHubFacts, GitHubIssue, ImportInput, InitializeInput, OperationName, RepositoryFacts, Roadmap, Step } from '../native/roadmap-contract.mts';
import type { ProviderIdentity } from '../native/roadmap-provider.mts';

export const CONTRACT = '@helms-ai/northstar-roadmap@1';
export const CONTRACT_VERSION = '1.4.0';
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

export const REPO = 'invented/bakery';

/** A board with the fields of the approved template. */
export const BOARD: Board = {
  id: 'board-1', title: 'Bakery', url: 'https://github.com/orgs/invented/projects/1',
  fields: [
    ...Object.entries({
      Status: ['Proposed', 'Ready', 'In progress', 'Blocked', 'Parked', 'Shipped'], Effort: ['XS', 'S', 'M', 'L', 'XL'],
      Tier: ['North star', 'Critical', 'Very important', 'Nice to have', 'Maybe later', 'Moonshot'], Horizon: ['Now', 'Next', 'Later', 'Someday'],
    }).map(([name, options]) => ({ id: `field-${name}`, name, kind: 'single-select' as const, options: options.map((option) => ({ id: `${name}-${option}`, name: option })) })),
    { id: 'field-Step ID', name: 'Step ID', kind: 'text' },
  ],
};

/** An open issue that agrees with makeStep. */
export function makeIssue(number: number, stepID: string, changes: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    repo: REPO, number, title: `Issue ${number}`, state: 'open', stepID, labels: ['roadmap:step', 'tier:critical', 'horizon:now', 'agent:codex'], blockedBy: [], unread: [],
    item: [{ id: `item-${number}`, values: Object.entries({ Status: 'Ready', Tier: 'Critical', Horizon: 'Now', Effort: 'S', 'Step ID': stepID }).map(([field, value]) => ({ field, value })) }],
    criteria: ['## Exit criteria\n\n- Baked\n- Tasted'],
    ...changes,
  };
}

export const makeFacts = (issues: readonly GitHubIssue[], changes: Partial<GitHubFacts> = {}): RepositoryFacts =>
  ({ ...FACTS, github: { repo: REPO, issues, issuesComplete: true, board: BOARD, releases: [], unread: [], ...changes } });

export const registryPage = (registry: RoadmapRegistryInput): string => `# Roadmap Registry\n\n\`\`\`yaml\n${serializeRegistryYaml(registry)}\`\`\`\n`;

export const REGISTRY: RoadmapRegistryInput = {
  repo: 'invented/bakery', last_run_at: '2026-01-02T03:04:05Z', north_stars: [{ id: 'NS-9', title: 'Old name' }],
  steps: [
    { id: 'rm-001', title: 'Light the oven: early', summary: 'Heat', tier: 'critical', status: 'shipped', horizon: 'now', north_stars: ['NS-1'], effort: 'XS', impact: 'Transformative', exit_criteria: ['Hot'], shipped_evidence: ['abc'], github: { issue: 4 } },
    { id: 'rm-002', title: 'Bake', status: 'blocked', horizon: 'next', depends_on: ['rm-001'], north_stars: ['NS-1', 'NS-2'], effort: 'L', impact: 'High', human_pin: true },
    { id: 'rm-003', title: 'Drone', summary: 'Fly it', tier: 'moonshot', status: 'idea', horizon: 'someday', github: { discussion: 7 }, consensus: { verdict: 'split-needs-human', claude: 'Wait', codex: 'Yes' } },
    { id: 'rm-004', title: 'Cafe', tier: 'maybe-later', status: 'proposed', consensus: { verdict: 'split-needs-human', claude: 'No' } },
  ],
};

export const FILES: ImportInput = {
  repoPath: PROJECT, repoSlug: 'invented/bakery', revision: 1, branch: 'northstar-roadmap', sha: 'a1b2c3', marker: '{"schema":1,"repo":"invented/bakery"}',
  registry: registryPage(REGISTRY), trajectory: '## Ultimate Vision\n\nBake good bread\n\n- **NS-1 — Fresh:** Sell out by noon.\n',
};

export const START: InitializeInput = {
  repoPath: PROJECT, repoSlug: 'invented/bakery', revision: 1, vision: 'Bake good bread', nonGoals: ['No cakes'], objectives: ['Fresh bread', 'Zero waste'],
};

const base = { repoPath: PROJECT, roadmap: makeRoadmap() };

export const VALID_PARAMS = {
  load_workspace: base,
  upsert_step: { ...base, command: { title: 'New', summary: '', tier: 'critical', horizon: 'now', status: 'ready', objectiveIDs: [], dependsOn: [], exitCriteria: [], humanPin: false, impact: 3, effort: 1 } },
  delete_step: { ...base, stepID: 'rm-103', actor: 'human' },
  edit_trajectory: { ...base, actor: 'human', command: { vision: 'Bake better bread', nonGoals: ['No cakes'], objectives: [{ id: 'NS-2', title: 'Happy guests' }, { title: 'Quiet nights' }, { id: 'Fresh bread', title: 'Fresh bread' }] } },
  steer_idea: { ...base, ideaID: 'rm-104', action: 'promote' },
  verify_ship: { ...base, command: { stepID: 'rm-103', verifiedCriteriaIndices: [0, 1], markShipped: true }, facts: FACTS },
  harvest_reality: { ...base, facts: FACTS },
  generate_swarm_brief: { ...base, focusTopic: 'crust', horizon: 'now', facts: FACTS, context: 'The oven runs cold.' },
  validate_and_sync: { ...base, dryRun: true },
  import_roadmap: FILES,
  initialize_roadmap: START,
  portfolio_rollup: { projectPaths: [PROJECT, '/invented/new-shop'], roadmaps: [base.roadmap] },
  render_panel: { ...base, view: { screen: 'step', page: 0, pageSize: 8, stepID: 'rm-103' } },
  plan_github_sync: { ...base, facts: makeFacts([makeIssue(11, 'rm-101', { state: 'closed' }), makeIssue(12, 'rm-102', { labels: ['roadmap:step', 'tier:critical', 'horizon:later'] })]) },
} as const satisfies Record<OperationName, object>;

export const IDENTITY: ProviderIdentity = {
  pluginID: 'example.roadmap',
  version: '9.8.7',
  offers: [{ id: PROVIDER_ID, contract: CONTRACT, contractVersion: CONTRACT_VERSION, operations: Object.keys(VALID_PARAMS) }],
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
    operation: { contract: CONTRACT, version: CONTRACT_VERSION, name: op }, text: JSON.stringify(inner),
  };
}

/** Files with random damage. Seeded, so a failure always repeats. */
export function damagedFiles(count: number): readonly ImportInput[] {
  const pieces = ['\n', '  ', '- ', '## ', '```', '```yaml\n', '```json\n', '"', ':', '{', '[', '|', '&a', '*a', '__proto__:', 'constructor:', 'null', '1e999', '\u0000', '\u202e', '\ud800', 'steps:\n'];
  let seed = 1;
  const below = (limit: number): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return (seed >>> 8) % limit;
  };
  const damage = (text: string): string => {
    const start = below(text.length + 1);
    return text.slice(0, start) + (pieces[below(pieces.length)] ?? '').repeat(1 + below(5)) + text.slice(start + below(40));
  };
  return Array.from({ length: count }, () => ({ ...FILES, registry: damage(damage(FILES.registry)), trajectory: damage(damage(FILES.trajectory)) }));
}

/** A registry with one step, whose dependencies are a list inside a list, and so on. Every list is closed. */
export function nestedLists(levels: number, format: 'yaml' | 'json'): ImportInput {
  const lists = '['.repeat(levels) + ']'.repeat(levels);
  const text = format === 'yaml' ? `repo: ${FILES.repoSlug}\nsteps:\n  - id: rm-101\n    title: Light the oven\n    depends_on: ${lists}`
    : `{"repo":"${FILES.repoSlug}","steps":[{"id":"rm-101","title":"Light the oven","depends_on":${lists}}]}`;
  return { ...FILES, registry: `\`\`\`${format}\n${text}\n\`\`\`` };
}

/** Files that make a careless parser slow, or use up its memory or stack. */
export function hugeFiles(size: number): Readonly<Record<string, ImportInput>> {
  const fill = (text: string): string => text.repeat(Math.floor(size / text.length));
  const yaml = (text: string): ImportInput => ({ ...FILES, registry: `\`\`\`yaml\n${text}\n\`\`\`` });
  return {
    'blank lines': { ...FILES, registry: `\`\`\`yaml${fill('\n')}` }, 'open fences': { ...FILES, registry: fill('```yaml\n') }, 'backticks': { ...FILES, registry: fill('`') },
    'closed YAML lists': nestedLists(Math.floor(size / 3), 'yaml'), 'closed JSON lists': nestedLists(Math.floor(size / 3), 'json'),
    'nested JSON': { ...FILES, registry: `\`\`\`json\n${fill('[')}\n\`\`\`` }, 'nested YAML list': yaml(`steps: ${fill('[')}`), 'nested YAML keys': yaml(Array.from({ length: Math.floor(Math.sqrt(size)) }, (_, depth) => `${' '.repeat(depth)}a:`).join('\n')),
    'YAML items': yaml(`steps:\n${fill('  - a\n')}`), 'flat list': yaml(`steps:\n  - id: rm-101\n    title: Long\n    depends_on: [${fill('a,')}]`), 'commas': yaml(`steps: [${fill(',')}]`), 'quotes': yaml(`repo: ${fill('"')}`), 'colons': yaml(fill('a:')), 'comments': yaml(fill(' #')),
    'spaces in a bullet': { ...FILES, trajectory: `## Non-Goals\n- a${fill(' ')}b` }, 'bullets': { ...FILES, trajectory: `## Non-Goals\n${fill('- a\n')}` },
    'headings': { ...FILES, trajectory: fill('\n## ') }, 'objectives': { ...FILES, trajectory: fill('- **NS-1 ') }, 'marker': { ...FILES, marker: fill('[') },
  };
}
