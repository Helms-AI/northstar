// Converts invented Northstar files into the contract's roadmap.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeRegistryYaml } from '../lib/core/registry-codec.mts';
import { EFFORTS, IMPACTS, STORE_MARKER_FILE, type RoadmapRegistryInput } from '../lib/core/types.mts';
import { OPERATION_INPUTS, parseInput } from '../native/roadmap-contract.mts';
import { importRoadmap, type RoadmapImport } from '../native/roadmap-import.mts';
import { OPERATIONS } from '../native/roadmap-operations.mts';
import { PROVIDER_ID } from './roadmap-fixtures.mts';

const TRAJECTORY = `# Trajectory

## Ultimate Vision

Bake good bread
for every street.

It should smell of butter.

## North Star Objectives (Prime Directives)

- **NS-1 — Fresh: every day:** Sell out by noon.
- **NS-2 — Zero waste:** Bin nothing.

## Non-Goals & Guardrails (Explicitly Out of Scope)

- No cakes,
  not even small ones.
* No \`franchise\`.

## Decision Triggers (When to Pivot or Resurface Deferred Bets)

- When flour doubles in price -> bake less.
`;

const REGISTRY: RoadmapRegistryInput = {
  repo: 'invented/bakery',
  north_stars: [{ id: 'NS-9', title: 'Old name' }],
  steps: [
    { id: 'rm-001', title: 'Light the oven: early', summary: 'Heat', tier: 'critical', status: 'shipped', horizon: 'now', north_stars: ['NS-1'], effort: 'XS', impact: 'Transformative', exit_criteria: ['Hot'], shipped_evidence: ['abc'], github: { issue: 4 } },
    { id: 'rm-002', title: 'Bake', status: 'blocked', horizon: 'next', depends_on: ['rm-001'], north_stars: ['NS-1', 'NS-2'], effort: 'L', impact: 'High', human_pin: true },
    { id: 'rm-003', title: 'Drone', summary: 'Fly it', tier: 'moonshot', status: 'idea', horizon: 'someday', github: { discussion: 7 }, consensus: { verdict: 'split-needs-human', claude: 'Wait', codex: 'Yes' } },
    { id: 'rm-004', title: 'Cafe', tier: 'maybe-later', status: 'proposed', consensus: { verdict: 'split-needs-human', claude: 'No' } },
  ],
};

const page = (registry: RoadmapRegistryInput): string => `# Roadmap Registry\n\n\`\`\`yaml\n${serializeRegistryYaml(registry)}\`\`\`\n`;

function source(changes: Partial<RoadmapImport> = {}): RoadmapImport {
  return {
    repoSlug: 'invented/bakery', repoPath: '/invented/bakery', revision: 1, providerID: PROVIDER_ID, branch: 'northstar-roadmap', sha: 'a1b2c3',
    marker: '{"schema":1,"repo":"invented/bakery"}', registry: page(REGISTRY), trajectory: TRAJECTORY, ...changes,
  };
}

test('the files become a roadmap that the provider accepts and scores', () => {
  const roadmap = importRoadmap(source());
  const input = parseInput(OPERATION_INPUTS.load_workspace, { repoPath: roadmap.repoPath, roadmap });
  assert.deepEqual(OPERATIONS.load_workspace(input, PROVIDER_ID), roadmap, 'the scores are already filled in');
  assert.deepEqual(roadmap.trajectory, {
    vision: 'Bake good bread\nfor every street.\n\nIt should smell of butter.', nonGoals: ['No cakes, not even small ones.', 'No `franchise`.'],
    decisionTriggers: ['When flour doubles in price -> bake less.'], canonicalBranch: 'northstar-roadmap', canonicalSha: 'a1b2c3', wikiProjectionState: 'unavailable',
  });
  assert.deepEqual(roadmap.objectives.map(({ id, title, total, shipped }) => [id, title, total, shipped]), [['NS-1', 'Fresh: every day', 2, 1], ['NS-2', 'Zero waste', 1, 0]]);
  assert.deepEqual(roadmap.steps[0], {
    id: 'rm-001', title: 'Light the oven: early', summary: 'Heat', tier: 'critical', horizon: 'now', status: 'shipped', objectiveIDs: ['NS-1'], dependsOn: [],
    exitCriteria: ['Hot'], verifiedCriteriaIndices: [], humanPin: false, impact: 5, effort: 1, issueNumber: 4,
  });
  const { humanPin, effort, impact, dependsOn } = roadmap.steps[1] ?? assert.fail();
  assert.deepEqual({ humanPin, effort, impact, dependsOn }, { humanPin: true, effort: 4, impact: 4, dependsOn: ['rm-001'] });
});

test('only steps with the idea status become ideas, and they keep every vote', () => {
  const roadmap = importRoadmap(source());
  assert.deepEqual(roadmap.ideas, [{
    id: 'rm-003', title: 'Drone', summary: 'Fly it', tier: 'moonshot', splitNeedsHuman: true, agentPositions: { claude: 'Wait', codex: 'Yes' }, discussionNumber: 7,
  }]);
  const { changedSteps } = OPERATIONS.steer_idea({ repoPath: roadmap.repoPath, roadmap, ideaID: 'rm-003', action: 'park', actor: 'human' }, PROVIDER_ID);
  assert.deepEqual(changedSteps, [{ id: 'rm-003', status: 'parked' }]);
});

test('every effort and impact level becomes a different number', () => {
  const convert = (steps: RoadmapRegistryInput['steps']) => importRoadmap(source({ registry: page({ ...REGISTRY, steps: steps ?? [] }) })).steps;
  assert.deepEqual(convert(EFFORTS.map((effort, index) => ({ id: `rm-10${index}`, title: 'A', effort }))).map(({ effort }) => effort), [1, 2, 3, 4, 5]);
  assert.deepEqual(convert(IMPACTS.map((impact, index) => ({ id: `rm-10${index}`, title: 'A', impact }))).map(({ impact }) => impact), [1, 3, 4, 5]);
});

test('missing trajectory text falls back to the registry objectives and empty lists', () => {
  const { trajectory, objectives } = importRoadmap(source({ trajectory: '' }));
  assert.deepEqual([trajectory.vision, trajectory.nonGoals, trajectory.decisionTriggers], ['', [], []]);
  assert.deepEqual(objectives.map(({ id, title }) => [id, title]), [['NS-9', 'Old name']]);
});

test('Windows line endings give the same roadmap', () => {
  const crlf = (text: string): string => text.replaceAll('\n', '\r\n');
  assert.deepEqual(importRoadmap(source({ registry: crlf(page(REGISTRY)), trajectory: crlf(TRAJECTORY) })), importRoadmap(source()));
});

test('files of another repository, or damaged files, are refused', () => {
  const refuses = (changes: Partial<RoadmapImport>, message: RegExp): void => { assert.throws(() => importRoadmap(source(changes)), message); };
  refuses({ marker: '{"schema":1,"repo":"invented/cafe"}' }, new RegExp(`${STORE_MARKER_FILE.replaceAll('.', '\\.')} does not name invented/bakery`));
  refuses({ marker: 'x' }, /does not name/);
  refuses({ registry: page({ ...REGISTRY, repo: 'invented/cafe' }) }, /registry belongs to another repository/);
  refuses({ registry: '# Nothing' }, /could not be read/);
  refuses({ registry: page({ ...REGISTRY, steps: [{ id: 'rm-001', title: 'A' }, { id: 'rm-001', title: 'B' }] }) }, /repeats an ID/);
  refuses({ registry: page({ ...REGISTRY, steps: [{ id: 'rm-001', title: '' }] }) }, /title must be text that is not empty/);
});
