import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildEngineBinary, buildNativeProvider, cText, exportSources, nativeToolchainProblem, QUICKJS_FILES, verifyQuickJS } from '../native/build.mts';
import type { Roadmap, Step } from '../native/roadmap-contract.mts';
import { handleProviderInput, MAX_PROVIDER_INPUT_BYTES } from '../native/roadmap-provider.mts';
import { HORIZONS, STATUSES, TIERS } from '../lib/core/types.mts';
import { damagedFiles, FACTS, FILES, hugeFiles, IDENTITY, makeFacts, makeIssue, makeRoadmap, makeStep, nestedLists, PROJECT, PROVIDER_ID, registryPage, REPO, request, START, VALID_PARAMS, wrapRequest } from './roadmap-fixtures.mts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Optional path to the host's own sandbox profile. Host configuration stays out of this repository. */
const HOST_PROFILE = process.env['NORTHSTAR_HOST_PROFILE'];
const skip = nativeToolchainProblem() ?? false;

let temp = '';
let provider = '';
let secondProvider = '';
let tool = '';
let packaged = '';

/** What a host's own Swift package needs. docs/architecture/native-provider.md shows the same file. */
const PACKAGE = `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "RoadmapProvider",
    platforms: [.macOS(.v14)],
    targets: [
        .target(
            name: "NorthstarEngine",
            exclude: ["LICENSE"],
            cSettings: [.define("NDEBUG"), .define("QUICKJS_NG_BUILD")]
        ),
        .executableTarget(name: "Provider", dependencies: ["NorthstarEngine"]),
    ],
    cLanguageStandard: .c11
)
`;

/** Builds the exported sources the way a host does, with no unsafe flags. */
async function buildPackage(): Promise<string> {
  const directory = path.join(temp, 'package');
  exportSources({ identity: IDENTITY, outDir: path.join(directory, 'Sources') });
  fs.writeFileSync(path.join(directory, 'Package.swift'), PACKAGE);
  const options = ['build', '-c', 'release', '--package-path', directory];
  await promisify(execFile)('swift', options, { maxBuffer: 1 << 26 });
  const { stdout } = await promisify(execFile)('swift', [...options, '--show-bin-path']);
  return path.join(stdout.trim(), 'Provider');
}

before(async () => {
  if (skip) return;
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-native-')));
  const identityFile = path.join(temp, 'identity.json');
  fs.writeFileSync(identityFile, JSON.stringify(IDENTITY));
  const copy = path.join(temp, 'another', 'checkout');
  for (const dir of ['native', 'lib/core', 'package.json']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
  secondProvider = path.join(temp, 'second', 'Provider');
  [provider, tool, packaged] = await Promise.all([
    buildNativeProvider({ identity: IDENTITY, outDir: path.join(temp, 'first') }),
    buildEngineBinary({ entry: 'test/native-tool.mts', config: JSON.stringify(IDENTITY), archs: ['arm64'], output: path.join(temp, 'tool') }),
    buildPackage(),
    promisify(execFile)(process.execPath, [path.join(copy, 'native/build.mts'), '--identity', identityFile, '--out', path.dirname(secondProvider)]),
  ]);
});

after(() => {
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});

interface NativeReply {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Applies the documented limits: 2 seconds of CPU, 3 seconds in total, 32 open files and no file writes. */
async function run(input: string | Buffer, profile?: string, binary = provider): Promise<NativeReply> {
  const command = [...(profile ? ['/usr/bin/sandbox-exec', '-f', profile, '-D', `WORKER=${binary}`] : []), binary];
  const child = spawn('/bin/sh', ['-c', 'ulimit -t 2; ulimit -n 32; ulimit -f 0; exec "$@"', 'sh', ...command], { cwd: '/', env: { LC_ALL: 'C' }, timeout: 3000 });
  // A rejected request can close its input early.
  child.stdin.on('error', () => undefined).end(input);
  const [stdout, stderr, status] = await Promise.all([
    text(child.stdout), text(child.stderr), new Promise<number | null>((resolve, reject) => child.on('close', resolve).on('error', reject)),
  ]);
  return { status, stdout, stderr };
}

/** Runs a few processes at a time, so the checks finish sooner without crowding the machine. */
async function forEachInput<T>(items: readonly T[], check: (item: T, index: number) => Promise<void>): Promise<void> {
  const queue = items.entries();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const [index, item] of queue) await check(item, index);
  }));
}

const DIRECT = request('load_workspace', VALID_PARAMS.load_workspace);
const WORKER = wrapRequest('load_workspace', VALID_PARAMS.load_workspace);
const PROBE = { schema: 'workshop-lifecycle-probe@1', phase: 'handshake', nonce: WORKER.id, artifactDigest: 'a'.repeat(64) };
const HALF = MAX_PROVIDER_INPUT_BYTES / 2;

/** Every outcome that the provider can give. test/roadmap-provider.test.mts checks what each one means. */
const REQUESTS: readonly unknown[] = [
  ...Object.entries(VALID_PARAMS).flatMap(([op, params]) => [request(op, params), wrapRequest(op, params), wrapRequest(op, { ...params, extra: 1 })]),
  request('load_workspace', { repoPath: '/invented/é😀' }), { ...DIRECT, id: 'é😀"\\\n/' }, { ...DIRECT, id: '\ud800' },
  request('steer_idea', { ...VALID_PARAMS.steer_idea, ideaID: 'rm-404' }), request('unknown', {}), request('verify_ship', { ...VALID_PARAMS.verify_ship, command: { stepID: 'rm-102', verifiedCriteriaIndices: [], markShipped: false } }),
  { ...DIRECT, contract: 'wrong' }, { ...DIRECT, spi: '0.1' }, { ...DIRECT, id: 7 }, { ...DIRECT, params: null }, {}, [], null, 'text', 5,
  request('generate_swarm_brief', { ...VALID_PARAMS.generate_swarm_brief, context: 'é'.repeat(HALF / 2) }), { ...DIRECT, id: '"'.repeat(HALF - 9_000) },
  { ...DIRECT, schema: null }, { schema: 'unknown' }, { ...WORKER, text: 'bad' }, { ...WORKER, id: 'bad' }, { ...WORKER, extra: true },
  ...[{ name: 'upsert_step' }, { version: '1.0.0' }, { contract: 'other@1' }, { extra: true }].map((change) => ({ ...WORKER, operation: { ...WORKER.operation, ...change } })),
  request('import_roadmap', { ...FILES, registry: 'none' }), request('import_roadmap', { ...FILES, repoSlug: 'invented/cafe' }), request('import_roadmap', { ...FILES, trajectory: `## Non-Goals\n- a${' '.repeat(HALF)}b` }),
  request('initialize_roadmap', { ...START, repoSlug: 'bakery' }), request('initialize_roadmap', { ...START, objectives: Array.from({ length: 5_000 }, (_, index) => `Goal ${index}`) }),
  PROBE, { ...PROBE, phase: 'health' }, { ...PROBE, phase: 'other' }, { ...PROBE, extra: 1 },
];

async function checkRequests(profile?: string, binary = provider): Promise<void> {
  await forEachInput(REQUESTS, async (request) => {
    const input = JSON.stringify(request);
    const expected = handleProviderInput(input, IDENTITY);
    assert.deepEqual(await run(input, profile, binary), { status: expected.exitCode, stdout: expected.output, stderr: '' }, input.slice(0, 300));
  });
}

test('the binary gives the same bytes as the engine in Node for every request', { skip }, () => checkRequests());

test('the exported sources build as a plain Swift package that gives the same bytes', { skip }, () => checkRequests(undefined, packaged));

test('the exported engine text is readable, and C reads it back unchanged', () => {
  const outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-sources-')), 'out');
  try {
    exportSources({ identity: IDENTITY, outDir });
    const header = fs.readFileSync(path.join(outDir, 'NorthstarEngine/embedded.h'), 'utf8');
    assert.ok(header.includes('export function analyzeGraph(registry'));
    assert.equal(header.split(PROVIDER_ID).length - 1, 1, 'only the identity holds the provider ID');
    assert.ok(!header.includes('northstar-engine'));
    assert.throws(() => exportSources({ identity: IDENTITY, outDir }), /already exists/);
    assert.equal(cText('a"\\b?\n\té\u0001'), '"a\\"\\\\b\\?\\n"\n"\\té\\001"');
  } finally {
    fs.rmSync(path.dirname(outDir), { recursive: true, force: true });
  }
});

test('the binary gives the same answers in the host sandbox', { skip: skip || (HOST_PROFILE ? false : 'Set NORTHSTAR_HOST_PROFILE to the host profile.') },
  () => checkRequests(HOST_PROFILE));

const pad = (size: number): string => JSON.stringify(DIRECT).padEnd(size, ' ');
/** A roadmap close to the size limit, in one long chain of dependencies. This is the slowest shape for the engine. */
function chain(length: number, summary: string): Roadmap {
  const steps = Array.from({ length }, (_, index) => makeStep(`rm-${index + 101}`, { summary, dependsOn: index > 0 ? [`rm-${index + 100}`] : [] }));
  return makeRoadmap({ steps, ideas: [] });
}

/** Every step has an issue that needs changes, and the new dependencies of the last step close a loop through all of them. */
function largeSync(length: number): object {
  const { steps, ...rest } = chain(length, 'x'.repeat(660));
  const linked = steps.map((step, index) => ({ ...step, issueNumber: index + 1 }));
  const issues = linked.map(({ id, issueNumber }) => makeIssue(issueNumber, id, { blockedBy: issueNumber === 1 ? [{ repo: REPO, number: length }] : [], labels: ['roadmap:step', 'tier:moonshot', 'horizon:now'] }));
  const synced = linked.map(({ id, issueNumber, dependsOn }) => ({ stepID: id, issue: { repo: REPO, number: issueNumber }, status: 'proposed', tier: 'critical', horizon: 'now', dependsOn }));
  return { repoPath: PROJECT, roadmap: { ...rest, steps: linked }, facts: makeFacts(issues), synced };
}

test('broken, oversized and hostile input gets a refusal within the limits', { skip }, async () => {
  assert.equal(JSON.parse((await run(pad(MAX_PROVIDER_INPUT_BYTES))).stdout).ok, true);
  const nested = '['.repeat(HALF) + ']'.repeat(HALF);
  const cases: readonly (readonly [string | Buffer, string])[] = [
    [pad(MAX_PROVIDER_INPUT_BYTES + 1), 'ROADMAP_TOO_LARGE'], [`${' '.repeat(MAX_PROVIDER_INPUT_BYTES)}é`, 'ROADMAP_TOO_LARGE'], [pad(5 * MAX_PROVIDER_INPUT_BYTES), 'ROADMAP_TOO_LARGE'],
    ['', 'INVALID_PARAMS'], ['{', 'INVALID_PARAMS'], [nested, 'INVALID_PARAMS'], [`{"params":[${'1,'.repeat(HALF - 100)}1]}`, 'INVALID_PARAMS'],
    [Buffer.from(JSON.stringify(DIRECT).replace('Invented', '\xff'), 'latin1'), 'INVALID_PARAMS'],
  ];
  await forEachInput(cases, async ([input, code]) => {
    const { status, stdout, stderr } = await run(input);
    assert.deepEqual([status, stderr], [0, ''], code);
    assert.equal(JSON.parse(stdout).error.code, code);
  });
});

test('every operation handles a roadmap near the size limit within the time limits', { skip }, async (t) => {
  const roadmap = chain(600, 'x'.repeat(1_300));
  await forEachInput(Object.entries(VALID_PARAMS), async ([op, params]) => {
    const change = op === 'verify_ship' ? { command: { stepID: 'rm-400', verifiedCriteriaIndices: [0, 1], markShipped: true } }
      : op === 'steer_idea' ? { ideaID: 'rm-400', roadmap: { ...roadmap, steps: roadmap.steps.map((step) => (step.id === 'rm-400' ? { ...step, status: 'idea' } : step)) } } : {};
    const large = op === 'import_roadmap' ? { ...params, registry: registryPage({ repo: FILES.repoSlug, steps: roadmap.steps.slice(0, 480).map(({ id, title, summary, dependsOn }) => ({ id, title, summary, depends_on: [...dependsOn] })) }) }
      : op === 'initialize_roadmap' ? { ...params, vision: 'x'.repeat(950_000) }
      : op === 'plan_github_sync' ? largeSync(600)
      : op === 'delete_step' ? { ...params, roadmap, stepID: 'rm-700' }
      : op === 'portfolio_rollup' ? { ...params, roadmaps: [roadmap] } : { ...params, roadmap, ...change };
    const input = JSON.stringify(request(op, large));
    assert.ok(input.length > 0.85 * MAX_PROVIDER_INPUT_BYTES && input.length < MAX_PROVIDER_INPUT_BYTES, `${input.length}`);
    const started = performance.now();
    const reply = await run(input);
    t.diagnostic(`${op}: ${Math.round(performance.now() - started)} ms`);
    assert.deepEqual(reply, { status: 0, stdout: handleProviderInput(input, IDENTITY).output, stderr: '' }, op);
    assert.equal(JSON.parse(reply.stdout).ok, true, reply.stdout.slice(0, 300));
  });
});

test('a very long dependency chain gets an answer or a refusal, never a crash', { skip }, async () => {
  for (const [length, expected] of [[2_000, { validate_and_sync: 'ok', upsert_step: 'ok' }], [4_000, { validate_and_sync: 'ROADMAP_TOO_LARGE', upsert_step: null }]] as const) {
    const { steps, ...rest } = chain(length, '');
    const small = steps.map((step) => ({ ...step, title: 'x', objectiveIDs: [], exitCriteria: [] }));
    // Reversed steps make the engine follow the whole chain at once.
    for (const order of [small, [...small].reverse()]) {
      const project = { repoPath: PROJECT, roadmap: { ...rest, steps: order } };
      const command = { ...VALID_PARAMS.upsert_step.command, dependsOn: [`rm-${length + 100}`] };
      await forEachInput([request('validate_and_sync', { ...project, dryRun: true }), request('upsert_step', { ...project, command })], async (value) => {
        const input = JSON.stringify(value);
        assert.ok(input.length < MAX_PROVIDER_INPUT_BYTES, `${input.length}`);
        const { status, stdout } = await run(input);
        assert.equal(status, 0, `${value.op} ${length}`);
        const outcome: string = JSON.parse(stdout).error?.code ?? 'ok';
        // Near the stack limit, either result is correct.
        const wanted = expected[value.op as keyof typeof expected];
        assert.ok(wanted ? outcome === wanted : ['ok', 'ROADMAP_TOO_LARGE'].includes(outcome), `${value.op} ${length}: ${outcome}`);
      });
    }
  }
});

/** Seeded, so a failure always repeats. */
function randomRequests(count: number): readonly string[] {
  let seed = 64;
  const next = (limit: number): number => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  const pick = <T,>(values: readonly T[]): T => values[next(values.length)]!;
  const some = <T,>(values: readonly T[], odds: number): T[] => values.filter(() => next(odds) === 0);
  const goals = ['Fresh bread', 'NS-2', 'Zero waste', 'unknown'];
  return Array.from({ length: count }, () => {
    const ids = Array.from({ length: 1 + next(9) }, (_, index) => `rm-${101 + index}`);
    const order = ids.map((id) => ({ id, key: next(1e6) })).sort((a, b) => a.key - b.key).map(({ id }) => id);
    const randomStep = (id: string): Step => makeStep(id, {
      title: next(20) === 0 ? ' ' : `Step ${id}`, tier: pick(TIERS), status: pick(STATUSES), horizon: pick(HORIZONS), effort: 1 + next(5), impact: 1 + next(5),
      dependsOn: [...some(next(8) === 0 ? ids : ids.slice(0, ids.indexOf(id)), 3), ...(next(10) === 0 ? ['rm-999'] : [])],
      objectiveIDs: some(goals, 2), exitCriteria: some(['one', 'two'], 2), verifiedCriteriaIndices: some([0, 1], 2), humanPin: next(4) === 0, ...(next(2) ? { issueNumber: next(4) } : {}), assignedWorktree: pick(['', '/w/1']),
    });
    const { verifiedCriteriaIndices: _verified, issueNumber: _issue, id, ...plan } = randomStep(pick(ids));
    const project = { repoPath: PROJECT, roadmap: makeRoadmap({ steps: order.map(randomStep), ideas: [] }) };
    const facts = next(3) === 0 ? {} : { facts: { ...FACTS, issues: [0, 1, 2].map((number) => ({ number, title: '', state: pick(['open', 'closed']) })) } };
    const words = (values: readonly string[]): string => pick(['', ...values]);
    const labels = (): string[] => ['roadmap:step', ...some(['tier:critical', 'tier:moonshot', 'horizon:now', 'horizon:later', 'status:blocked', 'bug'], 3)];
    const github = makeFacts(project.roadmap.steps.flatMap((step, index) => (next(5) === 0 ? [] : [makeIssue(step.issueNumber ?? 50 + index, step.id, {
      state: pick(['open', 'open', 'closed']), blockedBy: some([0, 1, 2, 3, 50, 51], 4).map((number) => ({ repo: REPO, number })),
      ...(next(6) === 0 ? { labels: [] } : { labels: labels() }), criteria: some(['## Exit criteria'], 2),
      item: some([{ id: index % 6 === 0 ? 'item' : `item-${index}`, values: [{ field: 'Status', value: words(['Ready', 'Blocked', 'Shipped', 'Odd']) }, { field: 'Tier', value: words(['Critical', 'Moonshot']) }, { field: 'Effort', value: words(['S', 'XL']) }] }], 1),
    })])).filter(({ number }, index, all) => all.findIndex((issue) => issue.number === number) === index), { issuesComplete: next(2) === 0 });
    const synced = some(project.roadmap.steps, 2).map((step) => ({ stepID: step.id, issue: { repo: REPO, number: step.issueNumber ?? 50 }, status: pick(STATUSES), tier: pick(TIERS), dependsOn: some(ids, 3) }));
    const actor = next(3) === 0 ? {} : { actor: pick(['human', 'agent']) };
    const op = pick(Object.keys(VALID_PARAMS) as (keyof typeof VALID_PARAMS)[]);
    const params = {
      load_workspace: project,
      upsert_step: { ...project, ...actor, command: { ...plan, ...(next(4) === 0 ? {} : { id }) }, ...(next(4) === 0 ? { deletedStepIDs: ['rm-105', 'rm-120'] } : {}) },
      delete_step: { ...project, ...actor, stepID: id },
      edit_trajectory: { ...project, ...actor, command: { vision: pick(['', 'Bread']), nonGoals: some(['No cakes'], 2), objectives: [...goals.slice(0, next(5)).map((id) => ({ id, title: 'Kept' })), ...some([{ title: 'New' }, { title: 'Newer' }], 2)] }, ...(next(2) ? { deletedObjectiveIDs: ['NS-7'] } : {}) },
      steer_idea: { ...project, ...actor, ideaID: project.roadmap.steps.find(({ status }) => status === 'idea')?.id ?? id, action: pick(['promote', 'defer', 'park']) },
      verify_ship: { ...project, ...actor, ...facts, command: { stepID: id, verifiedCriteriaIndices: [next(3), 0, 1], markShipped: next(3) > 0 } },
      harvest_reality: { ...project, ...facts },
      generate_swarm_brief: { ...project, ...facts, focusTopic: 'crust', horizon: pick(HORIZONS) },
      validate_and_sync: { ...project, ...facts, dryRun: true },
      import_roadmap: { ...FILES, registry: registryPage({ repo: FILES.repoSlug, steps: project.roadmap.steps.map(({ id, title, tier, status, horizon, humanPin, dependsOn }) => ({ id, title, tier, status, horizon, human_pin: humanPin, depends_on: [...dependsOn] })) }) },
      initialize_roadmap: { ...START, vision: pick(['', 'Bread']), nonGoals: some(['No cakes', ''], 3), objectives: some(goals, 2) },
      portfolio_rollup: { projectPaths: [PROJECT], roadmaps: [project.roadmap] },
      render_panel: { ...project, view: { screen: pick(['roadmap', 'step', 'step', 'objectives', 'ideas']), page: next(3), pageSize: 1 + next(16), stepID: id } },
      plan_github_sync: { ...project, ...actor, facts: github, synced },
    }[op];
    return JSON.stringify(request(op, params));
  });
}

test('the embedded engine matches Node on 3,500 generated requests', { skip }, async () => {
  const requests = randomRequests(3500);
  const expected = requests.map((input) => handleProviderInput(input, IDENTITY).output);
  const outcomes = new Map<string, number>();
  for (const output of expected) {
    const outcome: string = JSON.parse(output).error?.code ?? 'ok';
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
  }
  for (const [outcome, minimum] of [['ok', 1000], ['DENIED', 50], ['DAG_CYCLE', 5], ['INVALID_PARAMS', 5], ['NOT_FOUND', 20], ['STEP_IN_USE', 10], ['OBJECTIVE_IN_USE', 10]] as const) {
    assert.ok((outcomes.get(outcome) ?? 0) >= minimum, `${outcome}: ${outcomes.get(outcome)}`);
  }
  const starts = Array.from({ length: requests.length / 20 }, (_, index) => index * 20);
  await forEachInput(starts, async (start) => {
    const reply = await run(JSON.stringify(requests.slice(start, start + 20)), undefined, tool);
    assert.deepEqual(reply, { status: 0, stdout: JSON.stringify(expected.slice(start, start + 20)), stderr: '' }, `requests from ${start}`);
  });
});

test('the embedded engine matches Node on 1,000 damaged imports', { skip }, async () => {
  const requests = damagedFiles(1000).map((files) => JSON.stringify(request('import_roadmap', files)));
  const starts = Array.from({ length: requests.length / 20 }, (_, index) => index * 20);
  await forEachInput(starts, async (start) => {
    const batch = requests.slice(start, start + 20);
    const reply = await run(JSON.stringify(batch), undefined, tool);
    assert.deepEqual(reply, { status: 0, stdout: JSON.stringify(batch.map((input) => handleProviderInput(input, IDENTITY).output)), stderr: '' }, `requests from ${start}`);
  });
});

test('huge hostile imports get an answer or a refusal within the limits', { skip }, async (t) => {
  // Some characters double in size when JSON escapes them.
  await forEachInput(Object.entries({ ...hugeFiles(480_000), '5,000 YAML lists': nestedLists(5_000, 'yaml'), '20,000 YAML lists': nestedLists(20_000, 'yaml') }), async ([name, files]) => {
    const input = JSON.stringify(request('import_roadmap', files));
    assert.ok(input.length < MAX_PROVIDER_INPUT_BYTES, `${name}: ${input.length}`);
    const started = performance.now();
    const { status, stdout, stderr } = await run(input);
    t.diagnostic(`${name}: ${Math.round(performance.now() - started)} ms`);
    assert.deepEqual([status, stderr], [0, ''], name);
    const reply = JSON.parse(stdout);
    if (name.endsWith('YAML lists')) assert.equal(reply.error?.code, 'INVALID_PARAMS', name);
    assert.ok(reply.ok === true || ['INVALID_PARAMS', 'ROADMAP_TOO_LARGE'].includes(reply.error.code), `${name}: ${stdout.slice(0, 200)}`);
  });
});

test('huge hostile starts get an answer or a refusal within the limits', { skip }, async () => {
  const many = Array.from({ length: 250_000 }, () => 'A');
  const cases = { objectives: { objectives: many }, 'non-goals': { nonGoals: many }, slashes: { repoSlug: 'a/'.repeat(HALF - 200) }, 'long slug': { repoSlug: 'a'.repeat(950_000) }, 'escaped text': { vision: '\u0001'.repeat(170_000) } };
  await forEachInput(Object.entries(cases), async ([name, change]) => {
    const input = JSON.stringify(request('initialize_roadmap', { ...START, ...change }));
    assert.ok(input.length < MAX_PROVIDER_INPUT_BYTES, `${name}: ${input.length}`);
    assert.deepEqual(await run(input), { status: 0, stdout: handleProviderInput(input, IDENTITY).output, stderr: '' }, name);
  });
});

test('huge hostile deletions and trajectory edits get the same answer as in Node within the limits', { skip }, async (t) => {
  const { edit_trajectory: edit, delete_step: remove, upsert_step: upsert } = VALID_PARAMS;
  const numbers = (count: number, prefix: string): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const change = (command: object): object => ({ ...edit, command: { ...edit.command, ...command } });
  const small = (id: string, changes: Partial<Step>): Step => makeStep(id, { title: 'x', summary: '', exitCriteria: [], objectiveIDs: [], ...changes });
  const steps = numbers(4_000, 'rm-1').map((id) => small(id, { dependsOn: ['rm-9'] }));
  const cases: Readonly<Record<string, readonly [string, object]>> = {
    'new objectives': ['edit_trajectory', change({ objectives: Array.from({ length: 70_000 }, () => ({ title: 'A' })) })],
    'most objectives': ['edit_trajectory', change({ objectives: [...edit.command.objectives, ...Array.from({ length: 7_000 }, () => ({ title: 'A' }))] })],
    'non-goals': ['edit_trajectory', change({ nonGoals: numbers(90_000, '') })], 'long vision': ['edit_trajectory', change({ vision: 'x'.repeat(1_000_000) })],
    'deleted objectives': ['edit_trajectory', { ...edit, deletedObjectiveIDs: numbers(90_000, 'NS-') }], 'one long ID': ['edit_trajectory', { ...edit, deletedObjectiveIDs: [`NS-${'9'.repeat(900_000)}`] }],
    'zeros in an objective ID': ['edit_trajectory', { ...edit, deletedObjectiveIDs: [`NS-${'0'.repeat(900_000)}x`] }], 'zeros in a step ID': ['upsert_step', { ...upsert, deletedStepIDs: [`rm-${'0'.repeat(900_000)}x`] }],
    'deleted steps': ['upsert_step', { ...upsert, deletedStepIDs: numbers(90_000, 'rm-') }],
    // Each of these is the next free number, so the search for a free ID must stay fast.
    'crowded numbers': ['upsert_step', { ...upsert, deletedStepIDs: ['rm-999999999999999', ...numbers(40_000, 'rm-').map((_, index) => `rm-${1e15 + index}`)] }],
    'many dependents': ['delete_step', { ...remove, stepID: 'rm-9', roadmap: makeRoadmap({ steps: [small('rm-9', {}), ...steps], ideas: [] }) }],
  };
  await forEachInput(Object.entries(cases), async ([name, [op, params]]) => {
    const input = JSON.stringify(request(op, params));
    assert.ok(input.length < MAX_PROVIDER_INPUT_BYTES, `${name}: ${input.length}`);
    const started = performance.now();
    const reply = await run(input);
    t.diagnostic(`${name}: ${Math.round(performance.now() - started)} ms, ${JSON.parse(reply.stdout || '{}').error?.code ?? 'ok'}`);
    assert.deepEqual(reply, { status: 0, stdout: handleProviderInput(input, IDENTITY).output, stderr: '' }, name);
  });
});

/** Panels with the most text to clean, or the most to repeat. */
function hostilePanels(): Readonly<Record<string, object>> {
  const panel = (screen: string, step: Partial<Step>, trajectory: Partial<Roadmap['trajectory']> = {}): object => {
    const roadmap = makeRoadmap({ steps: [makeStep('rm-101', step)], ideas: [] });
    return { repoPath: PROJECT, roadmap: { ...roadmap, trajectory: { ...roadmap.trajectory, ...trajectory } }, view: { screen, page: 0, pageSize: 16, stepID: 'rm-101' } };
  };
  const many = Array.from({ length: 100_000 }, () => 'a');
  return {
    'long summary': panel('step', { summary: 'x'.repeat(1_000_000) }), 'wide summary': panel('step', { summary: '\u2603'.repeat(330_000) }), 'large but allowed': panel('step', { summary: 'x'.repeat(120_000) }),
    'hidden marks': panel('objectives', {}, { vision: '\u200b'.repeat(330_000) }), 'control marks': panel('objectives', {}, { vision: '\u0007'.repeat(165_000) }),
    'spaces': panel('objectives', {}, { vision: ' '.repeat(1_000_000) }), 'line breaks': panel('objectives', {}, { vision: '\n'.repeat(500_000) }), 'mixed marks': panel('objectives', {}, { vision: 'a\u0007\u200b\r'.repeat(80_000) }), 'marks in a summary': panel('step', { summary: '\u200b\n'.repeat(190_000) }),
    'line ends': panel('objectives', {}, { vision: '\r'.repeat(500_000) }), 'spaces inside': panel('objectives', {}, { vision: `a${' '.repeat(1_000_000)}b` }),
    'non-goals': panel('objectives', {}, { nonGoals: many }), 'many criteria': panel('step', { exitCriteria: many.slice(0, 80_000), verifiedCriteriaIndices: Array.from({ length: 80_000 }, (_, index) => index + 16) }),
    'dependencies': panel('step', { dependsOn: many }), 'emoji title': panel('step', { title: '\ud83d\ude00'.repeat(200_000) }),
  };
}

test('hostile panels get the same answer as in Node within the limits', { skip }, async (t) => {
  await forEachInput(Object.entries(hostilePanels()), async ([name, params]) => {
    const input = JSON.stringify(request('render_panel', params));
    assert.ok(Buffer.byteLength(input) < MAX_PROVIDER_INPUT_BYTES, `${name}: ${input.length}`);
    const started = performance.now();
    const reply = await run(input);
    t.diagnostic(`${name}: ${Math.round(performance.now() - started)} ms, ${JSON.parse(reply.stdout || '{}').error?.code ?? 'ok'}`);
    assert.deepEqual(reply, { status: 0, stdout: handleProviderInput(input, IDENTITY).output, stderr: '' }, name);
  });
});

function peakFootprint(binary: string, input: string): { readonly status: number | null; readonly bytes: number } {
  const { status, stderr } = spawnSync('/usr/bin/time', ['-l', binary], { input, encoding: 'utf8', maxBuffer: 1 << 26 });
  const value = (label: string): number => Number(new RegExp(`(\\d+)\\s+${label}`).exec(stderr)?.[1]);
  return { status, bytes: Math.max(value('peak memory footprint'), value('maximum resident set size')) };
}

test('hostile GitHub facts get the same answer as in Node within the limits', { skip }, async (t) => {
  const many = <T,>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
  const ref = (number: number): { repo: string; number: number } => ({ repo: REPO, number });
  const sync = (steps: readonly Step[], facts: object): object => ({ repoPath: PROJECT, roadmap: makeRoadmap({ steps, ideas: [] }), facts });
  const linked = (count: number, changes: (index: number) => Partial<Step> = () => ({})): readonly Step[] => many(count, (index) => makeStep(`rm-${101 + index}`, { issueNumber: index + 1, ...changes(index) }));
  const issue = makeIssue(1, 'rm-101');
  const small = (index: number): object => ({ ...ref(index + 1), title: '', state: 'open', unread: [] });
  const { github } = makeFacts([]);
  const [status, ...fields] = github?.board?.fields ?? [];
  const cases: Readonly<Record<string, object>> = {
    'one marker on many issues': sync([makeStep('rm-101')], makeFacts(many(9_000, (index) => ({ ...ref(index + 1), title: '', state: 'open' as const, stepID: 'rm-101', unread: [] })))),
    'many labels': sync(linked(1), makeFacts([{ ...issue, labels: many(60_000, (index) => `tier:${index}`) }])),
    'one label many times': sync(linked(1), makeFacts([{ ...issue, labels: many(50_000, () => 'tier:moonshot') }])),
    'many options': sync(linked(900), makeFacts(many(900, (index) => ({ ...makeIssue(index + 1, `rm-${101 + index}`), item: [{ id: `i${index}`, values: [] }] })), { board: { id: 'b', title: '', url: 'u', fields: [...(status ? [{ ...status, options: many(6_000, (index) => ({ id: `${index}`, name: `Option ${index}` })) }] : []), ...fields] } })),
    'all blockers in a loop': sync(linked(2_000), { ...FACTS, github: { ...github, issues: many(2_000, (index) => ({ ...small(index), blockedBy: [ref(((index + 1) % 2_000) + 1)] })) } }),
    'every step blocks every other': sync(linked(120), { ...FACTS, github: { ...github, issues: many(120, (index) => ({ ...small(index), blockedBy: many(120, (other) => ref(other + 1)) })) } }),
    'many dependencies': sync(linked(1, () => ({ dependsOn: many(60_000, (index) => `rm-${index + 200}`) })), makeFacts([issue])),
    'huge criterion': sync(linked(1, () => ({ exitCriteria: ['<!-- '.repeat(80_000), ' '.repeat(100_000)] })), makeFacts([issue])),
  };
  await forEachInput(Object.entries(cases), async ([name, params]) => {
    const input = JSON.stringify(request('plan_github_sync', params));
    assert.ok(input.length < MAX_PROVIDER_INPUT_BYTES, `${name}: ${input.length}`);
    const started = performance.now();
    const reply = await run(input);
    t.diagnostic(`${name}: ${Math.round(performance.now() - started)} ms, ${input.length} bytes, ${JSON.parse(reply.stdout || '{}').error?.code ?? 'ok'}`);
    assert.deepEqual(reply, { status: 0, stdout: handleProviderInput(input, IDENTITY).output, stderr: '' }, name);
  });
});

test('memory stays below 128 MiB, even when a script tries to use more', { skip }, (t) => {
  const limit = 128 * 1024 * 1024;
  for (const [name, binary, input, status] of [
    ['normal request', provider, JSON.stringify(DIRECT), 0], ['large roadmap', provider, JSON.stringify(request('load_workspace', { repoPath: PROJECT, roadmap: chain(600, 'x'.repeat(1_300)) })), 0],
    ['long chain', provider, JSON.stringify(request('validate_and_sync', { repoPath: PROJECT, roadmap: chain(2_000, ''), dryRun: true })), 0],
    ['YAML import', provider, JSON.stringify(request('import_roadmap', hugeFiles(800_000)['YAML items'])), 0], ['many objectives', provider, JSON.stringify(request('initialize_roadmap', { ...START, objectives: Array.from({ length: 250_000 }, () => 'A') })), 0], ['large step panel', provider, JSON.stringify(request('render_panel', hostilePanels()['wide summary'] ?? {})), 0], ['line break panel', provider, JSON.stringify(request('render_panel', hostilePanels()['line breaks'] ?? {})), 0], ['many criteria panel', provider, JSON.stringify(request('render_panel', hostilePanels()['many criteria'] ?? {})), 0], ['deep input', provider, '['.repeat(MAX_PROVIDER_INPUT_BYTES), 0], ['wide input', provider, `{"params":[${'{},'.repeat(340_000)}1]}`, 0], ['runaway script', tool, '"fill-memory"', 70],
  ] as const) {
    const peak = peakFootprint(binary, input);
    t.diagnostic(`${name}: ${(peak.bytes / 1024 / 1024).toFixed(1)} MiB`);
    assert.equal(peak.status, status, name);
    assert.ok(peak.bytes > 0 && peak.bytes < limit, `${name}: ${peak.bytes}`);
  }
});

test('the build refuses changed QuickJS files', () => {
  verifyQuickJS();
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-quickjs-'));
  try {
    for (const name of Object.keys(QUICKJS_FILES)) fs.copyFileSync(path.join(ROOT, 'native/vendor/quickjs', name), path.join(copy, name));
    verifyQuickJS(copy);
    fs.appendFileSync(path.join(copy, 'quickjs.h'), ' ');
    assert.throws(() => verifyQuickJS(copy), /quickjs\.h/);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('the binary holds the engine source, with only its types removed', { skip }, () => {
  const bytes = fs.readFileSync(provider);
  for (const name of ['dag', 'eip-orchestration', 'pipeline', 'types']) {
    const source = stripTypeScriptTypes(fs.readFileSync(path.join(ROOT, `lib/core/${name}.mts`), 'utf8'));
    assert.ok(bytes.includes(source), name);
  }
});

test('two checkouts build identical, universal, signed bytes without local paths', { skip }, () => {
  const bytes = fs.readFileSync(provider);
  assert.ok(bytes.equals(fs.readFileSync(secondProvider)), 'builds differ');
  const command = (name: string, ...args: string[]): string => {
    const result = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    return result.stdout;
  };
  assert.deepEqual(command('lipo', '-archs', provider).trim().split(' ').sort(), ['arm64', 'x86_64']);
  for (const arch of ['arm64', 'x86_64']) assert.match(command('vtool', '-arch', arch, '-show-build', provider), /minos 14\.0/);
  command('codesign', '--verify', '--strict', provider);
  assert.doesNotMatch(command('otool', '-L', provider), /JavaScriptCore/);
  const engine = new Set(fs.readFileSync(path.join(ROOT, 'lib/core/pipeline.mts'), 'utf8').split('\n').map((line) => line.trim()));
  const suspicious = command('strings', '-a', provider).split('\n').map((line) => line.trim())
    .filter((line) => /\/Users\/|\/home\/|PRIVATE KEY|\/workspace\/|\.build\/|rm-00/.test(line) && !engine.has(line));
  assert.deepEqual(suspicious, []);
});
