import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeGraph } from '../lib/core/dag.mts';
import { DISPOSABLE_WORKSPACES } from '../native/disposable-workspaces.mts';
import {
  handleProviderInput,
  loadWorkspace,
  MAX_PROVIDER_INPUT_BYTES,
  type ProviderIdentity,
  type ProviderReply,
} from '../native/roadmap-provider.mts';

const CONTRACT = '@helms-ai/northstar-roadmap@1';
const IDENTITY: ProviderIdentity = {
  pluginID: 'example.roadmap',
  version: '9.8.7',
  offers: [{ id: 'northstar-engine', contract: CONTRACT, contractVersion: '1.0.0', operations: ['load_workspace'] }],
};
const DIRECT = { spi: '0.2', id: 'request-1', contract: CONTRACT, op: 'load_workspace', params: { repoPath: '/fixture/alpha' } };
const WRAPPED = {
  schema: 'workshop-worker@1',
  id: '0F0E0D0C-1111-4222-8333-444455556666',
  operation: { contract: CONTRACT, version: '1.0.0', name: 'load_workspace' },
  text: JSON.stringify(DIRECT),
};
const REJECTED: ProviderReply = { exitCode: 64, output: '' };

const send = (value: unknown): ProviderReply => handleProviderInput(JSON.stringify(value), IDENTITY);
const wrap = (inner: unknown): ProviderReply => send({ ...WRAPPED, text: JSON.stringify(inner) });

for (const name of ['alpha', 'beta'] as const) {
  test(`${name}: the engine orders steps and refuses to downgrade the pinned step`, () => {
    const path = `/fixture/${name}` as const;
    const source = DISPOSABLE_WORKSPACES[path];
    const snapshot = loadWorkspace(path);
    const order = snapshot.steps.map((step) => step.id);
    assert.deepEqual(order, analyzeGraph(source.registry).topoOrder);
    assert.notDeepEqual(order, source.registry.steps.map((step) => step.id), 'source data must start out of order');

    const pinned = snapshot.steps[0];
    const before = source.registry.steps.find((step) => step.id === pinned?.id);
    const attack = source.proposals.find((proposal) => proposal.id === pinned?.id);
    assert.equal(pinned?.humanPin, true);
    assert.ok(attack?.tier && attack.tier !== before?.tier, 'data must try to downgrade the pinned step');
    assert.equal(pinned.tier, before?.tier);

    const accepted = source.proposals.find((proposal) => proposal.id !== pinned.id);
    assert.ok(accepted?.title);
    assert.equal(snapshot.steps.find((step) => step.id === accepted.id)?.title, accepted.title);
    assert.equal(snapshot.repoPath, path);
    assert.equal(snapshot.providerId, 'northstar-engine');
    assert.equal(snapshot.usedFallback, false);
  });
}

test('projects are distinct and repeated loads are identical', () => {
  assert.notDeepEqual(loadWorkspace('/fixture/alpha').steps, loadWorkspace('/fixture/beta').steps);
  assert.deepEqual(loadWorkspace('/fixture/alpha'), loadWorkspace('/fixture/alpha'));
});

test('direct requests return the workspace, and other contract operations are denied', () => {
  const reply = send(DIRECT);
  assert.equal(reply.exitCode, 0);
  assert.deepEqual(JSON.parse(reply.output), {
    spi: '0.2', id: 'request-1', ok: true, provider: 'northstar-engine', contractVersion: '1.0.0',
    result: loadWorkspace('/fixture/alpha'),
  });
  for (const op of ['upsert_step', 'steer_idea', 'verify_ship', 'harvest_reality', 'generate_swarm_brief', 'validate_and_sync', 'portfolio_rollup']) {
    const denied = send({ spi: '0.2', id: 'w', contract: CONTRACT, op });
    const body = JSON.parse(denied.output) as { ok: boolean; error: { code: string } };
    assert.deepEqual([denied.exitCode, body.ok, body.error.code], [0, false, 'DENIED'], op);
  }
});

test('direct requests report an unknown operation and wrong parameter types', () => {
  const failure = (request: object): unknown => {
    const reply = send(request);
    assert.equal(reply.exitCode, 0, JSON.stringify(request));
    return JSON.parse(reply.output);
  };
  const header = { spi: '0.2', id: 'request-1', provider: 'northstar-engine', contractVersion: '1.0.0', ok: false };
  for (const op of ['unknown', 'LOAD_WORKSPACE', 'toString', '']) {
    assert.deepEqual(failure({ ...DIRECT, op }), {
      ...header, error: { code: 'UNSUPPORTED_OP', message: 'This provider does not know that operation.', retryable: false },
    }, op);
  }
  for (const params of [undefined, null, 5, 'text', [], {}, { repoPath: 5 }, { repoPath: null }, { repoPath: ['/fixture/alpha'] }]) {
    assert.deepEqual(failure({ ...DIRECT, params }), {
      ...header, error: { code: 'INVALID_PARAMS', message: 'repoPath must be a string.', retryable: false },
    }, JSON.stringify(params));
  }
});

test('malformed or foreign direct requests exit 64 with no output', () => {
  for (const bad of [
    {}, [], null, 'text', { schema: 'unknown' }, { ...DIRECT, contract: 'wrong' }, { ...DIRECT, contract: undefined },
    { ...DIRECT, spi: '0.1' }, { ...DIRECT, op: 5 }, { ...DIRECT, id: '' }, { ...DIRECT, op: 'unknown', id: '' },
    { ...DIRECT, params: { repoPath: '/fixture/other' } }, { ...DIRECT, params: { repoPath: 'toString' } },
  ]) assert.deepEqual(send(bad), REJECTED, JSON.stringify(bad));
  assert.deepEqual(handleProviderInput('{', IDENTITY), REJECTED);
  assert.deepEqual(handleProviderInput(' '.repeat(MAX_PROVIDER_INPUT_BYTES + 1), IDENTITY), REJECTED);
});

test('input size is measured in UTF-8 bytes', () => {
  const fill = (size: number): string => {
    const params = { ...DIRECT.params, note: '' };
    const room = size - JSON.stringify({ ...DIRECT, params }).length;
    return JSON.stringify({ ...DIRECT, params: { ...params, note: 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2) } });
  };
  assert.equal(handleProviderInput(fill(MAX_PROVIDER_INPUT_BYTES), IDENTITY).exitCode, 0);
  assert.deepEqual(handleProviderInput(fill(MAX_PROVIDER_INPUT_BYTES + 1), IDENTITY), REJECTED);
});

test('a reply that would exceed the output limit is rejected', () => {
  for (const reply of [send({ ...DIRECT, id: 'é'.repeat(32_000) }), wrap({ ...DIRECT, id: '"'.repeat(15_900) })]) assert.deepEqual(reply, REJECTED);
  assert.equal(send({ ...DIRECT, id: 'x'.repeat(60_000) }).exitCode, 0);
});

test('worker envelopes keep their identity and may omit the inner contract', () => {
  const { contract: _contract, ...inherited } = DIRECT;
  for (const inner of [DIRECT, inherited]) {
    const reply = wrap(inner);
    assert.equal(reply.exitCode, 0);
    const { text, ...outer } = JSON.parse(reply.output) as typeof WRAPPED;
    const { text: _text, ...expected } = WRAPPED;
    assert.deepEqual(outer, expected);
    assert.deepEqual(JSON.parse(text), JSON.parse(send(DIRECT).output));
  }
});

test('unsupported worker envelopes exit 64 with no output', () => {
  const operation = WRAPPED.operation;
  for (const bad of [
    { ...WRAPPED, schema: 'workshop-worker@2' }, { ...WRAPPED, id: 'bad' }, { ...WRAPPED, extra: true }, { ...WRAPPED, text: 'bad' },
    { ...WRAPPED, operation: { ...operation, name: 'upsert_step' } }, { ...WRAPPED, operation: { ...operation, version: '2.0.0' } },
    { ...WRAPPED, operation: { ...operation, contract: 'other@1' } }, { ...WRAPPED, operation: { ...operation, extra: true } },
  ]) assert.deepEqual(send(bad), REJECTED, JSON.stringify(bad));
  for (const inner of [{ ...DIRECT, op: 'upsert_step' }, { ...DIRECT, contract: 'wrong' }, { ...DIRECT, contract: null }, { ...DIRECT, op: 'unknown' },
    { ...DIRECT, params: undefined }, { ...DIRECT, params: {} }, { ...DIRECT, params: { repoPath: 5 } }]) {
    assert.deepEqual(wrap(inner), REJECTED, JSON.stringify(inner));
  }
});

test('lifecycle probes echo the challenge and report the supplied identity', () => {
  for (const phase of ['handshake', 'health']) {
    const probe = { schema: 'workshop-lifecycle-probe@1', phase, nonce: WRAPPED.id, artifactDigest: 'a'.repeat(64) };
    const reply = send(probe);
    assert.equal(reply.exitCode, 0);
    assert.deepEqual(JSON.parse(reply.output), {
      ...probe, ...IDENTITY, healthy: true,
      operations: [{ contractID: CONTRACT, version: '1.0.0', operation: 'load_workspace' }],
    });
    for (const bad of [{ ...probe, phase: 'other' }, { ...probe, nonce: 'bad' }, { ...probe, artifactDigest: 'A'.repeat(64) }, { ...probe, extra: 1 }]) {
      assert.deepEqual(send(bad), REJECTED);
    }
  }
});
