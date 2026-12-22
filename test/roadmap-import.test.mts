// Converts invented Northstar files into the contract's roadmap.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EFFORTS, IMPACTS, STORE_MARKER_FILE, type RoadmapRegistryInput } from '../lib/core/types.mts';
import { OPERATION_INPUTS, parseInput, Refusal, type ImportInput, type Roadmap } from '../native/roadmap-contract.mts';
import { OPERATIONS } from '../native/roadmap-operations.mts';
import { damagedFiles, FILES, nestedLists, PROVIDER_ID, REGISTRY, registryPage } from './roadmap-fixtures.mts';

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

const page = registryPage;
const source = (changes: Partial<ImportInput> = {}): ImportInput => ({ ...FILES, trajectory: TRAJECTORY, ...changes });
const importRoadmap = (input: ImportInput): Roadmap => OPERATIONS.import_roadmap(parseInput(OPERATION_INPUTS.import_roadmap, input), PROVIDER_ID);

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
  const refuses = (changes: Partial<ImportInput>, message: RegExp): void => { assert.throws(() => importRoadmap(source(changes)), message); };
  refuses({ marker: '{"schema":1,"repo":"invented/cafe"}' }, new RegExp(`${STORE_MARKER_FILE.replaceAll('.', '\\.')} does not name invented/bakery`));
  refuses({ marker: 'x' }, /does not name/);
  refuses({ registry: page({ ...REGISTRY, repo: 'invented/cafe' }) }, /registry belongs to another repository/);
  refuses({ registry: '# Nothing' }, /could not be read/);
  refuses({ registry: page({ ...REGISTRY, steps: [{ id: 'rm-001', title: 'A' }, { id: 'rm-001', title: 'B' }] }) }, /repeats an ID/);
  refuses({ registry: page({ ...REGISTRY, steps: [{ id: 'rm-001', title: '' }] }) }, /title must be text that is not empty/);
});

test('every field is required, and wrong values are refused', () => {
  const refuses = (value: object, message: RegExp): void => { assert.throws(() => parseInput(OPERATION_INPUTS.import_roadmap, value), message); };
  for (const key of Object.keys(FILES)) {
    refuses(Object.fromEntries(Object.entries(FILES).filter(([name]) => name !== key)), new RegExp(`${key} is missing`));
    refuses({ ...FILES, [key]: null }, new RegExp(`${key} must be`));
  }
  for (const key of ['repoPath', 'repoSlug', 'branch', 'sha']) refuses({ ...FILES, [key]: '' }, /not empty/);
  for (const revision of [-1, 1.5, '1']) refuses({ ...FILES, revision }, /whole number from 0/);
  refuses({ ...FILES, providerId: 'x' }, /not in the contract/);
});

test('damaged JSON registries are refused, never a crash', () => {
  for (const json of ['null', '[]', '5', '{"repo":"invented/bakery","steps":[null]}', '{"repo":"invented/bakery","steps":{}}', '{"repo":"invented/bakery","north_stars":[null]}', '{"repo":"invented/bakery","north_stars":[{"id":7}]}', '{']) {
    assert.throws(() => importRoadmap(source({ registry: `\`\`\`json\n${json}\n\`\`\``, trajectory: '' })), Refusal, json);
  }
});

test('long runs of blank text do not slow the import down', () => {
  const size = 300_000;
  const cases: readonly Partial<ImportInput>[] = [
    ...['\n', ' ', '\t', ' \n'].flatMap((run) => {
      const blank = run.repeat(size / run.length);
      return [{ trajectory: `## Non-Goals\n- a${blank}b` }, { trajectory: `## Ultimate Vision${blank}b` }, { trajectory: `${blank}- **NS-1${blank}` },
        { registry: `\`\`\`yaml${blank}` }, { registry: `\`\`\`json${blank}` }, { registry: FILES.registry.replace('Light', `"${blank}`) }];
    }),
    { trajectory: `## Non-Goals\n${'- a\n'.repeat(size / 4)}` }, { trajectory: '## '.repeat(size / 3) }, { trajectory: '\n- '.repeat(size / 3) }, { registry: '```yaml\n'.repeat(size / 8) }, { trajectory: `- **NS-1 - ${'a:'.repeat(size / 2)}` },
  ];
  for (const [index, change] of cases.entries()) {
    const started = performance.now();
    try { importRoadmap(source(change)); } catch (error) { assert.ok(error instanceof Refusal, `case ${index}`); }
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 700, `case ${index} took ${Math.round(elapsed)} ms`);
  }
});

test('a list inside a list is refused quickly, at any depth', () => {
  assert.deepEqual(importRoadmap(nestedLists(1, 'yaml')).steps[0]?.dependsOn, []);
  for (const levels of [2, 3, 5_000, 20_000]) {
    const started = performance.now();
    assert.throws(() => importRoadmap(nestedLists(levels, 'yaml')), Refusal, `${levels} levels`);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 200, `${levels} levels took ${Math.round(elapsed)} ms`);
  }
  const quoted = registryPage({ ...REGISTRY, steps: [{ id: 'rm-001', title: '[[not a list]]', exit_criteria: ['[not a list]'] }] });
  const [step] = importRoadmap(source({ registry: quoted })).steps;
  assert.deepEqual([step?.title, step?.exitCriteria], ['[[not a list]]', ['[not a list]']]);
});

test('damaged file text gives a valid roadmap or a refusal, and never changes built-in objects', () => {
  const builtIns = Object.getOwnPropertyNames(Object.prototype).join();
  const outcomes = { accepted: 0, refused: 0 };
  for (const [round, input] of damagedFiles(3000).entries()) {
    try {
      parseInput(OPERATION_INPUTS.load_workspace, { repoPath: FILES.repoPath, roadmap: importRoadmap(input) });
      outcomes.accepted += 1;
    } catch (error) {
      assert.ok(error instanceof Refusal, `Round ${round}: ${String(error)}`);
      outcomes.refused += 1;
    }
  }
  assert.ok(outcomes.accepted > 0 && outcomes.refused > 0);
  assert.equal(Object.getOwnPropertyNames(Object.prototype).join(), builtIns);
});
