import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  AGENT_INVOCATION_CONTRACT, SpiAgentInvocationAdapter, contractSlug, contractToEnvVar,
  type AgentInvocationTurnParams, type SpiInjectedProvider, type SpiProviderDescriptor,
} from '../lib/runtime/spi-port.mts';
import { runSwarm } from '../lib/runtime/swarm.mts';
import { useSyntheticWorkspace } from './synthetic-workspace.mts';

useSyntheticWorkspace();

const audit: AgentInvocationTurnParams = { target: 'reviewer', prompt: 'Assess the candidate' };
const completed = { ok: true, target: audit.target, sessionId: 'review-1', model: 'alpha', output: 'Reviewed' };

function isolated(t: TestContext): NodeJS.ProcessEnv {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-turn-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { HOME: home, HARNESS_SPI_HOME: home };
}

function adapter(t: TestContext, invoke: SpiInjectedProvider['invoke']): SpiAgentInvocationAdapter {
  return new SpiAgentInvocationAdapter({
    env: isolated(t), injected: { [AGENT_INVOCATION_CONTRACT]: { id: 'alternate', invoke } },
  });
}

test('invocation preserves actual metadata, validates a resumed turn and pins the selected provider', async t => {
  let calls = 0;
  const client = adapter(t, (op, params) => {
    calls++;
    assert.equal(op, 'invoke-turn');
    assert.equal(params.model, 'alpha');
    assert.equal(params.sessionId, completed.sessionId);
    assert.equal(params.readOnly, true);
    assert.equal('expectedProvider' in params, false);
    return { ...completed, durationMs: 23, exitCode: 0 };
  });
  const result = await client.invokeTurn({ ...audit, model: 'alpha', sessionId: completed.sessionId, expectedProvider: 'alternate' });
  assert.equal(result.ok, true);
  assert.equal(result.model, 'alpha');
  assert.equal(result.sessionId, completed.sessionId);
  assert.equal(result.durationMs, 23);
  const changed = await client.invokeTurn({ ...audit, expectedProvider: 'original' });
  assert.equal(changed.ok, false);
  assert.equal(changed.fallback, false);
  assert.equal(calls, 1);
});

test('malformed, simulated, truncated and misattributed turns never count and never request CLI fallback', async t => {
  let answer: unknown;
  const client = adapter(t, () => answer);
  for (const response of [
    null, [], { ...completed, ok: undefined }, { ...completed, ok: false }, { ...completed, target: 'wrong' },
    { ...completed, model: 'wrong' }, { ...completed, sessionId: null }, { ...completed, sessionId: 'other' },
    { ...completed, exitCode: 1 }, { ...completed, durationMs: -1 }, { ...completed, output: ' ' },
    { ...completed, output: '[read-only dry-run] no agent' }, { ...completed, probe: true },
    { ...completed, dryRun: true }, { ...completed, truncated: true },
  ]) {
    answer = response;
    const turn = await client.invokeTurn({ ...audit, model: 'alpha', sessionId: completed.sessionId });
    assert.equal(turn.ok, false);
    assert.equal(turn.output, '');
    assert.equal(turn.fallback, false);
  }
  answer = completed;
  assert.equal((await client.invokeTurn({ ...audit, prompt: 'TCK health ping' })).ok, false);
});

test('discovery respects readiness and rejects ambiguous target and session identities', async t => {
  const candidate = { id: 'reviewer', harness: 'codex', status: 'degraded', available: true };
  let response: unknown = { targets: [candidate], defaultTarget: 'reviewer' };
  const client = adapter(t, () => response);
  const list = await client.listTargets();
  assert.equal(list.ok, true);
  assert.equal(list.targets[0]?.available, false);
  assert.equal(list.defaultTarget, null);
  response = { targets: [candidate, candidate] };
  assert.equal((await client.listTargets()).ok, false);
  response = { targets: [{ ...candidate, status: 'invalid' }] };
  assert.equal((await client.listTargets()).ok, false);
  const session = { sessionId: 's', target: 'reviewer', harness: 'codex', status: 'idle' };
  response = { sessions: [session] };
  assert.equal((await client.listSessions({ status: 'idle' })).sessions[0]?.sessionId, 's');
  response = { sessions: [session, session] };
  assert.equal((await client.listSessions()).ok, false);
});

test('failed, timed out or incompatible providers do not request CLI fallback', async t => {
  const failed = adapter(t, () => { throw new Error('External error with prompt'); });
  const list = await failed.listTargets();
  assert.equal(list.ok, false);
  assert.equal(list.provider, 'alternate');
  const error = await failed.invokeTurn(audit);
  assert.equal(error.fallback, false);
  assert.doesNotMatch(error.error ?? '', /prompt/);
  const blocked = adapter(t, () => new Promise<never>(() => {}));
  const timeout = await blocked.invokeTurn({ ...audit, timeoutMs: 20 });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.fallback, false);
  assert.match(timeout.error ?? '', /timed out/i);
  const client = new SpiAgentInvocationAdapter({
    env: isolated(t), injected: { [AGENT_INVOCATION_CONTRACT]: { id: 'outdated', contractVersion: '0.2.0', invoke: () => completed } },
  });
  assert.equal((await client.invokeTurn(audit)).fallback, false);
  assert.equal((await client.listTargets()).ok, false);
});

test('fanout returns attributable partial results in request order and rejects duplicate participants', async t => {
  const request = { targets: ['reviewer', 'second'], prompt: 'Critique', maxConcurrency: 2 };
  const failed = { target: 'second', ok: false, error: 'unavailable' };
  let response: unknown = { results: [failed, completed], succeeded: 1, failed: 1 };
  const client = adapter(t, (op, params) => {
    assert.equal(op, 'fanout');
    assert.equal(params.maxConcurrency, 2);
    return response;
  });
  const partial = await client.fanout(request);
  assert.equal(partial.ok, false);
  assert.equal(partial.fallback, false);
  assert.equal(partial.results[0]?.output, 'Reviewed');
  assert.equal(partial.results[1]?.ok, false);
  response = { results: [completed], succeeded: 1, failed: 0 };
  assert.equal((await client.fanout(request)).results[1]?.ok, false);
  response = { results: [completed, completed], succeeded: 2, failed: 0 };
  assert.equal((await client.fanout(request)).results.length, 0);
});

test('exec requests enforce SPI correlation, bounded deadlines and no hybrid replay', async t => {
  const env = isolated(t);
  const dir = path.join(env.HOME!, 'contracts', contractSlug(AGENT_INVOCATION_CONTRACT), 'providers');
  fs.mkdirSync(dir, { recursive: true });
  const fixture = path.resolve(import.meta.dirname, 'invocation-fixture.mts');
  const descriptor: SpiProviderDescriptor = {
    spiVersion: '0.2', contractVersion: '0.1.0', contract: AGENT_INVOCATION_CONTRACT, id: 'fixture',
    transport: 'hybrid', features: ['list-targets', 'invoke-turn'],
    transports: { exec: { command: process.execPath, args: [fixture], timeoutMs: 5000 } },
    opRouting: { 'invoke-turn': ['exec', 'exec'] },
  };
  const file = path.join(dir, 'fixture.json');
  fs.writeFileSync(file, JSON.stringify(descriptor), { mode: 0o600 });
  const client = new SpiAgentInvocationAdapter({ env });
  const result = await client.invokeTurn(audit);
  assert.equal(result.ok, true);
  assert.equal(result.output, '5000');
  const pinned = new SpiAgentInvocationAdapter({ env: { ...env, [contractToEnvVar(AGENT_INVOCATION_CONTRACT)]: 'other' } });
  const missing = await pinned.invokeTurn(audit);
  assert.equal(missing.ok, false);
  assert.equal(missing.fallback, false);
  for (const prompt of ['wrong id', 'wrong provider', 'wrong spi', 'exit failure']) {
    const turn = await client.invokeTurn({ ...audit, prompt });
    assert.equal(turn.ok, false);
    assert.equal(turn.fallback, false);
  }
  assert.equal(fs.readFileSync(path.join(env.HOME!, 'calls'), 'utf8'), '.....');
  const timed = await client.invokeTurn({ ...audit, prompt: 'timeout', timeoutMs: 100 });
  assert.equal(timed.ok, false);
  assert.match(timed.error ?? '', /timed out/i);
  fs.writeFileSync(file, '{');
  assert.equal((await client.invokeTurn(audit)).fallback, false);
  fs.unlinkSync(file);
  assert.equal((await client.invokeTurn(audit)).fallback, true);
  assert.equal((await client.invokeTurn({ ...audit, expectedProvider: 'fixture' })).fallback, false);
});

test('a registered exec provider completes both rounds with three distinct resumed sessions', async t => {
  const env = isolated(t);
  const dir = path.join(env.HOME!, 'contracts', contractSlug(AGENT_INVOCATION_CONTRACT), 'providers');
  fs.mkdirSync(dir, { recursive: true });
  const descriptor: SpiProviderDescriptor = {
    spiVersion: '0.2', contractVersion: '0.1.0', contract: AGENT_INVOCATION_CONTRACT, id: 'fixture',
    transport: 'exec', features: ['list-targets', 'invoke-turn'],
    exec: { command: process.execPath, args: [path.resolve(import.meta.dirname, 'invocation-fixture.mts')], timeoutMs: 10000 },
  };
  fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(descriptor), { mode: 0o600 });
  const repo = 'acme/widget';
  const headSha = 'b'.repeat(40);
  const baseRevision = 'a'.repeat(40);
  const result = await runSwarm({
    repo, headSha, baseRevision, cwd: process.cwd(),
    dossier: JSON.stringify({ repo, headSha, baseRevision, trajectory: 'Review objectives.', registry: { repo, steps: [] } }),
    invocation: new SpiAgentInvocationAdapter({ env, workspaceRoot: process.cwd() }),
    dlp: { id: 'fixture', async scanPayloadMapAsync() { return { ok: true, findings: [] }; } },
  });
  assert.equal(result.complete, true);
  assert.equal(result.provider, 'fixture');
  assert.equal(fs.readFileSync(path.join(env.HOME!, 'calls'), 'utf8'), '......');
  assert.deepEqual(result.proposals[0]?.votes, { claude: 'ENDORSE', codex: 'ENDORSE', antigravity: 'ENDORSE' });
});

test('auto-discovery prefers the router but respects an explicit workspace selection', async t => {
  const env = isolated(t);
  const home = env.HOME!;
  const dir = path.join(home, 'contracts', contractSlug(AGENT_INVOCATION_CONTRACT), 'providers');
  fs.mkdirSync(dir, { recursive: true });
  for (const id of ['harness-router', 'alternative']) {
    const provider: SpiProviderDescriptor = {
      spiVersion: '0.2', contractVersion: '0.1.0', contract: AGENT_INVOCATION_CONTRACT, id,
      priority: id === 'alternative' ? 200 : 100, transport: 'static', features: ['list-targets', 'invoke-turn'],
      static: { 'list-targets': { targets: [] } },
    };
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(provider), { mode: 0o600 });
  }
  const client = new SpiAgentInvocationAdapter({ env, workspaceRoot: home });
  assert.equal((await client.listTargets()).provider, 'harness-router');
  fs.writeFileSync(path.join(home, '.harness-spi.json'), JSON.stringify({
    bindings: { [AGENT_INVOCATION_CONTRACT]: { provider: 'alternative' } },
  }));
  assert.equal((await client.listTargets()).provider, 'alternative');
});
