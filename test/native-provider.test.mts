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
import { buildEngineBinary, buildNativeProvider, nativeToolchainProblem, QUICKJS_FILES, verifyQuickJS } from '../native/build.mts';
import { handleProviderInput, MAX_PROVIDER_INPUT_BYTES, projectRoadmap, type ProviderIdentity } from '../native/roadmap-provider.mts';
import {
  EFFORTS, HORIZONS, IMPACTS, normalizeStep, STATUSES, TIERS, type ProposalInput, type RoadmapRegistry,
} from '../lib/core/types.mts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTRACT = '@helms-ai/northstar-roadmap@1';
const IDENTITY: ProviderIdentity = {
  pluginID: 'example.roadmap',
  version: '9.8.7',
  offers: [{ id: 'northstar-engine', contract: CONTRACT, contractVersion: '1.0.0', operations: ['load_workspace'] }],
};
/** Optional path to the host's own sandbox profile. Host configuration stays out of this repository. */
const HOST_PROFILE = process.env['NORTHSTAR_HOST_PROFILE'];
const skip = nativeToolchainProblem() ?? false;

let temp = '';
let provider = '';
let secondProvider = '';
let tool = '';

before(async () => {
  if (skip) return;
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-native-')));
  const identityFile = path.join(temp, 'identity.json');
  fs.writeFileSync(identityFile, JSON.stringify(IDENTITY));
  const copy = path.join(temp, 'another', 'checkout');
  for (const dir of ['native', 'lib/core', 'package.json']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
  secondProvider = path.join(temp, 'second', 'Provider');
  [provider, tool] = await Promise.all([
    buildNativeProvider({ identity: IDENTITY, outDir: path.join(temp, 'first') }),
    buildEngineBinary({ entry: 'test/native-tool.mts', config: '', archs: ['arm64'], output: path.join(temp, 'tool') }),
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

const DIRECT = { spi: '0.2', id: 'request-1', contract: CONTRACT, op: 'load_workspace', params: { repoPath: '/fixture/alpha' } };
const { contract: _contract, ...INHERITED } = DIRECT;
const WORKER = {
  schema: 'workshop-worker@1', id: '0F0E0D0C-1111-4222-8333-444455556666',
  operation: { contract: CONTRACT, version: '1.0.0', name: 'load_workspace' }, text: JSON.stringify(DIRECT),
};
const PROBE = { schema: 'workshop-lifecycle-probe@1', phase: 'handshake', nonce: WORKER.id, artifactDigest: 'a'.repeat(64) };
const wrap = (inner: unknown): object => ({ ...WORKER, text: JSON.stringify(inner) });

const REQUESTS: readonly unknown[] = [
  DIRECT, { ...DIRECT, params: { repoPath: '/fixture/beta', extra: [1, 2.5, true, null] } }, { ...DIRECT, id: 'é😀"\\\n/' },
  { ...DIRECT, op: 'upsert_step' }, { ...DIRECT, op: 'portfolio_rollup', params: undefined }, { ...DIRECT, op: 'unknown' },
  { ...DIRECT, contract: 'wrong' }, { ...DIRECT, spi: '0.1' }, { ...DIRECT, id: '' }, { ...DIRECT, id: 7 }, { ...DIRECT, params: null },
  { ...DIRECT, params: { repoPath: '/fixture/other' } }, { ...DIRECT, params: { repoPath: 5 } }, INHERITED, {}, [], null, 'text', 5,
  { ...DIRECT, schema: null }, { schema: 'unknown' },
  { ...DIRECT, id: 'é'.repeat(32_000) }, wrap({ ...DIRECT, id: '"'.repeat(15_900) }), { ...DIRECT, id: 'x'.repeat(60_000) },
  WORKER, wrap(INHERITED), wrap({ ...DIRECT, params: { repoPath: '/fixture/beta' } }), wrap({ ...DIRECT, contract: null }),
  wrap({ ...DIRECT, op: 'upsert_step' }), wrap({ ...DIRECT, op: 'unknown' }), wrap({ ...DIRECT, params: {} }), wrap({ ...DIRECT, params: { repoPath: 5 } }), wrap([]), { ...WORKER, text: 'bad' }, { ...WORKER, text: 5 },
  { ...WORKER, id: 'bad' }, { ...WORKER, extra: true }, { ...WORKER, schema: 'workshop-worker@2' },
  ...[{ name: 'upsert_step' }, { version: '2.0.0' }, { contract: 'other@1' }, { extra: true }].map((change) => ({ ...WORKER, operation: { ...WORKER.operation, ...change } })),
  PROBE, { ...PROBE, phase: 'health' }, { ...PROBE, phase: 'other' }, { ...PROBE, nonce: 'bad' }, { ...PROBE, artifactDigest: 'A'.repeat(64) }, { ...PROBE, extra: 1 },
];

async function checkRequests(profile?: string): Promise<void> {
  await forEachInput(REQUESTS, async (request) => {
    const input = JSON.stringify(request);
    const expected = handleProviderInput(input, IDENTITY);
    assert.deepEqual(await run(input, profile), { status: expected.exitCode, stdout: expected.output, stderr: '' }, input);
  });
}

test('the binary gives the same bytes as the engine in Node for every request', { skip }, () => checkRequests());

test('the binary gives the same answers in the host sandbox', { skip: skip || (HOST_PROFILE ? false : 'Set NORTHSTAR_HOST_PROFILE to the host profile.') },
  () => checkRequests(HOST_PROFILE));

test('size limits, broken input and hostile input are rejected cleanly within the limits', { skip }, async () => {
  const pad = (size: number): string => JSON.stringify(DIRECT).padEnd(size, ' ');
  assert.equal((await run(pad(MAX_PROVIDER_INPUT_BYTES))).status, 0);
  const nested = '['.repeat(30_000) + ']'.repeat(30_000);
  const wide = `{"params":[${'1,'.repeat(32_000)}1]}`;
  for (const input of [pad(MAX_PROVIDER_INPUT_BYTES + 1), '', '{', nested, wide, Buffer.from([0x7b, 0xff, 0x7d])]) {
    assert.deepEqual(await run(input), { status: 64, stdout: '', stderr: '' });
  }
});

/** Seeded, so a failure always repeats. */
function randomCases(count: number): { registry: RoadmapRegistry; proposals: ProposalInput[] }[] {
  let seed = 64;
  const next = (limit: number): number => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  const pick = <T,>(values: readonly T[]): T => values[next(values.length)]!;
  const some = <T,>(values: readonly T[], odds: number): T[] => values.filter(() => next(odds) === 0);
  const ballots = ['ENDORSE', 'REFINE', 'DEFER_MAYBE_LATER', 'REJECT_NON_GOAL', 'ESCALATE_TO_HUMAN'] as const;
  return Array.from({ length: count }, () => {
    const ids = Array.from({ length: 1 + next(9) }, (_, index) => `rm-${100 + index}`);
    const shuffled = ids.map((id) => ({ id, key: next(1e6) })).sort((a, b) => a.key - b.key).map(({ id }) => id);
    const goals = ['NS-1', 'NS-2', 'NS-10', 'NS-11'];
    const steps = shuffled.map((id) => {
      const earlier = ids.slice(0, ids.indexOf(id));
      const depends = some(next(12) === 0 ? ids : earlier, 3);
      if (next(80) === 0) depends.push('rm-999');
      return normalizeStep({
        id, title: next(150) === 0 ? ' ' : `Step ${id}`, tier: pick(TIERS), status: pick(STATUSES), horizon: pick(HORIZONS), effort: pick(EFFORTS),
        impact: pick(IMPACTS), human_pin: next(4) === 0, depends_on: depends, north_stars: some(goals, 2), exit_criteria: some(['one', 'two'], 2),
        github: { issue: next(2) ? next(90) : null }, updated_at: '2026-01-15',
      });
    });
    const proposals = some(ids, 2).map((id): ProposalInput => ({
      id: next(8) === 0 ? 'NEW' : id, action: pick(['add', 'update', 'defer', 'promote', 'mark-shipped', 'supersede'] as const), title: `New ${id}`, tier: pick(TIERS), horizon: pick(HORIZONS),
      ...(next(3) === 0 ? { status: pick(STATUSES) } : {}), ...(next(6) === 0 ? { depends_on: some(ids, 4) } : {}),
      ...(next(3) === 0 ? { shipped_evidence: ['PR #7'] } : {}),
      ...(next(4) === 0 ? {} : { votes: { claude: pick(ballots), codex: pick(ballots), ...(next(4) ? { antigravity: pick(ballots) } : {}) } }),
    }));
    return {
      registry: {
        schema_version: 1, repo: 'example/generated', last_run_at: '2026-01-15T00:00:00Z', last_analyzed_sha: null, autonomy_mode: 'review',
        north_stars: goals.slice(0, 3).map((id) => ({ id, title: `Goal ${id}` })), steps,
      },
      proposals,
    };
  });
}

test('the embedded engine matches Node on 2,000 generated roadmaps', { skip }, async () => {
  const cases = randomCases(2000);
  const expected = cases.map(({ registry, proposals }) => projectRoadmap(registry, proposals));
  assert.ok(expected.filter((item) => item.ok).length > 500, 'enough valid roadmaps');
  assert.ok(expected.filter((item) => !item.ok).length > 100, 'enough invalid roadmaps');
  assert.ok(expected.filter((item) => item.skippedPinned.length > 0).length > 100, 'enough refused changes');
  const starts = Array.from({ length: cases.length / 10 }, (_, index) => index * 10);
  await forEachInput(starts, async (start) => {
    const reply = await run(JSON.stringify(cases.slice(start, start + 10)), undefined, tool);
    assert.deepEqual(reply, { status: 0, stdout: JSON.stringify(expected.slice(start, start + 10)), stderr: '' }, `cases from ${start}`);
  });
});

function peakFootprint(binary: string, input: string): { readonly status: number | null; readonly bytes: number } {
  const { status, stderr } = spawnSync('/usr/bin/time', ['-l', binary], { input, encoding: 'utf8', maxBuffer: 1 << 26 });
  const value = (label: string): number => Number(new RegExp(`(\\d+)\\s+${label}`).exec(stderr)?.[1]);
  return { status, bytes: Math.max(value('peak memory footprint'), value('maximum resident set size')) };
}

test('memory stays below 128 MiB, even when a script tries to use more', { skip }, (t) => {
  const limit = 128 * 1024 * 1024;
  for (const [name, binary, input, status] of [
    ['normal request', provider, JSON.stringify(DIRECT), 0], ['deep input', provider, '['.repeat(65_536), 64],
    ['wide input', provider, `{"params":[${'{},'.repeat(21_000)}1]}`, 64], ['runaway script', tool, '"fill-memory"', 70],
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
