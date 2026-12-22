import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildNativeProvider, buildParityTool, nativeToolchainProblem } from '../native/build.mts';
import { handleProviderInput, MAX_PROVIDER_INPUT_BYTES, projectRoadmap, type ProviderIdentity } from '../native/reference-provider.mts';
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
let parity = '';

before(async () => {
  if (skip) return;
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-native-')));
  const identityFile = path.join(temp, 'identity.json');
  fs.writeFileSync(identityFile, JSON.stringify(IDENTITY));
  const copy = path.join(temp, 'another', 'checkout');
  for (const dir of ['native', 'lib/core']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
  secondProvider = path.join(temp, 'second', 'Provider');
  [provider, parity] = await Promise.all([
    buildNativeProvider({ identity: IDENTITY, outDir: path.join(temp, 'first') }),
    buildParityTool(path.join(temp, 'parity')),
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
function run(input: string | Buffer, profile?: string): NativeReply {
  const command = [...(profile ? ['/usr/bin/sandbox-exec', '-f', profile, '-D', `WORKER=${provider}`] : []), provider];
  const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', 'ulimit -t 2; ulimit -n 32; ulimit -f 0; exec "$@"', 'sh', ...command],
    { input, cwd: '/', env: { LC_ALL: 'C' }, timeout: 3000, encoding: 'utf8' });
  return { status, stdout, stderr };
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
  wrap({ ...DIRECT, op: 'upsert_step' }), wrap({ ...DIRECT, params: {} }), wrap([]), { ...WORKER, text: 'bad' }, { ...WORKER, text: 5 },
  { ...WORKER, id: 'bad' }, { ...WORKER, extra: true }, { ...WORKER, schema: 'workshop-worker@2' },
  ...[{ name: 'upsert_step' }, { version: '2.0.0' }, { contract: 'other@1' }, { extra: true }].map((change) => ({ ...WORKER, operation: { ...WORKER.operation, ...change } })),
  PROBE, { ...PROBE, phase: 'health' }, { ...PROBE, phase: 'other' }, { ...PROBE, nonce: 'bad' }, { ...PROBE, artifactDigest: 'A'.repeat(64) }, { ...PROBE, extra: 1 },
];

function decode(output: string): unknown {
  if (output === '') return null;
  const value = JSON.parse(output) as { text?: string };
  return typeof value.text === 'string' ? { ...value, text: JSON.parse(value.text) as unknown } : value;
}

function checkRequests(profile?: string): void {
  for (const request of REQUESTS) {
    const input = JSON.stringify(request);
    const expected = handleProviderInput(input, IDENTITY);
    const actual = run(input, profile);
    assert.deepEqual([actual.status, actual.stderr], [expected.exitCode, ''], input);
    assert.deepEqual(decode(actual.stdout), decode(expected.output), input);
  }
}

test('the binary answers every request like the engine reference', { skip }, () => checkRequests());

test('the binary gives the same answers in the host sandbox', { skip: skip || (HOST_PROFILE ? false : 'Set NORTHSTAR_HOST_PROFILE to the host profile.') },
  () => checkRequests(HOST_PROFILE));

test('size limits, broken input and hostile input are rejected cleanly within the limits', { skip }, () => {
  const pad = (size: number): string => JSON.stringify(DIRECT).padEnd(size, ' ');
  assert.equal(run(pad(MAX_PROVIDER_INPUT_BYTES)).status, 0);
  const nested = '['.repeat(30_000) + ']'.repeat(30_000);
  const wide = `{"params":[${'1,'.repeat(32_000)}1]}`;
  for (const input of [pad(MAX_PROVIDER_INPUT_BYTES + 1), '', '{', nested, wide, Buffer.from([0x7b, 0xff, 0x7d])]) {
    assert.deepEqual(run(input), { status: 64, stdout: '', stderr: '' });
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
  const open = STATUSES.filter((status) => status !== 'shipped');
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
      id, action: pick(['update', 'defer', 'promote'] as const), title: `New ${id}`, tier: pick(TIERS), horizon: pick(HORIZONS),
      ...(next(3) === 0 ? { status: pick(open) } : {}), ...(next(6) === 0 ? { depends_on: some(ids, 4) } : {}),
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

test('the Swift rules match the engine on 2,000 generated roadmaps', { skip }, () => {
  const cases = randomCases(2000);
  const expected = cases.map(({ registry, proposals }) => projectRoadmap(registry, proposals));
  assert.ok(expected.filter((item) => item.ok).length > 500, 'enough valid roadmaps');
  assert.ok(expected.filter((item) => !item.ok).length > 100, 'enough invalid roadmaps');
  assert.ok(expected.filter((item) => item.skippedPinned.length > 0).length > 100, 'enough refused changes');
  const { status, stdout, stderr } = spawnSync(parity, { input: JSON.stringify(cases), encoding: 'utf8', maxBuffer: 1 << 28, timeout: 60_000 });
  assert.deepEqual([status, stderr], [0, '']);
  const actual = JSON.parse(stdout) as unknown[];
  assert.equal(actual.length, expected.length);
  expected.forEach((item, index) => assert.deepEqual(actual[index], item, `case ${index}`));
});

test('two checkouts build identical, universal, signed bytes without local paths', { skip }, () => {
  const bytes = fs.readFileSync(provider);
  assert.ok(bytes.equals(fs.readFileSync(secondProvider)), 'builds differ');
  const tool = (name: string, ...args: string[]): string => {
    const result = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    return result.stdout;
  };
  assert.deepEqual(tool('lipo', '-archs', provider).trim().split(' ').sort(), ['arm64', 'x86_64']);
  for (const arch of ['arm64', 'x86_64']) assert.match(tool('vtool', '-arch', arch, '-show-build', provider), /minos 14\.0/);
  tool('codesign', '--verify', '--strict', provider);
  assert.doesNotMatch(tool('strings', '-a', provider), /\/Users\/|\/home\/|PRIVATE KEY|\/workspace\/|\.build\/|rm-00/);
});
