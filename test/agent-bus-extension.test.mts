import { useSyntheticWorkspace } from './synthetic-workspace.mts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  WebhookProcessor,
  signAgentBusWebhookSignature,
  verifyAgentBusWebhookSignature,
} from '../lib/core/webhook-router.mts';
import {
  AGENT_BUS_SUBPROCESS_PROTOCOL_VERSION,
  AgentBusSubprocessWorker,
  serveAgentBusExtension,
} from '../lib/runtime/agent-bus-extension.mts';

useSyntheticWorkspace();

test('verifyAgentBusWebhookSignature validates HMAC-SHA256 and enforces replay-skew window', async () => {
  const secret = 'bus-webhook-secret';
  const body = JSON.stringify({ kind: 'post', room: 'roadmap-acme_widget' });
  const nowSec = 1_765_400_000;
  const ts = String(nowSec);
  const sig = await signAgentBusWebhookSignature(body, ts, secret);

  assert.equal(await verifyAgentBusWebhookSignature(body, ts, sig, secret, { nowEpochSeconds: nowSec + 10 }), true);
  assert.equal(await verifyAgentBusWebhookSignature(body, ts, sig, secret, { nowEpochSeconds: nowSec + 600, maxSkewSeconds: 300 }), false);
  assert.equal(await verifyAgentBusWebhookSignature(body, ts, 'sha256=bad', secret, { nowEpochSeconds: nowSec }), false);
});

test('AgentBusSubprocessWorker implements agent-bus SubprocessProtocolVersion=1 lifecycle and bridges webhooks', async () => {
  const seenEvents: string[] = [];
  const worker = new AgentBusSubprocessWorker({
    extensionName: 'northstar-bridge',
    onBackboneEvent: (ev) => {
      seenEvents.push(ev.kind);
    },
  });

  const init = await worker.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocol_version: AGENT_BUS_SUBPROCESS_PROTOCOL_VERSION, extension: 'northstar-bridge', mode: 'bridge', backbone: 'nats' },
  });
  const initRes = init?.result as { protocol_version: number; capabilities: { ingest: boolean; replicate: boolean }; batch: boolean; poll_inbound: boolean };
  assert.equal(initRes.protocol_version, 1);
  assert.equal(initRes.capabilities.ingest, true);
  assert.equal(initRes.batch, true);
  assert.equal(initRes.poll_inbound, true);

  // Outbound agent-bus -> northstar eventBatch
  const batchRes = await worker.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'eventBatch',
    params: { events: [{ kind: 'post', envelope: { room: 'roadmap-acme_widget' }, seq: 10 }, { kind: 'post', envelope: { room: 'roadmap-acme_widget' }, seq: 11 }] },
  });
  assert.equal((batchRes?.result as { delivered: number }).delivered, 2);
  assert.deepEqual(seenEvents, ['post', 'post']);

  // Inbound GitHub Webhook -> agent-bus room message
  const processor = new WebhookProcessor();
  const decision = await processor.process({
    event: 'gollum',
    deliveryId: 'ext-del-1',
    rawBody: '{}',
    payload: {
      repository: { full_name: 'acme/widget' },
      sender: { login: 'ryanhelms', type: 'User' },
      pages: [{ page_name: 'Trajectory', title: 'Trajectory' }],
    },
  });
  const queued = worker.enqueueWebhookDecision(decision);
  assert.ok(queued.length >= 2);
  assert.equal(queued[0]?.envelope.room, 'roadmap-acme_widget');

  const polled = await worker.handleMessage({ jsonrpc: '2.0', id: 3, method: 'pollInbound', params: {} });
  const items = (polled?.result as { items: Array<{ id: string }> }).items;
  assert.equal(items.length, queued.length);

  // Ack notification updates health metrics
  const ackReply = await worker.handleMessage({ jsonrpc: '2.0', method: 'ackInbound', params: { ids: items.map((i) => i.id) } });
  assert.equal(ackReply, null);

  const health = await worker.handleMessage({ jsonrpc: '2.0', id: 4, method: 'health', params: {} });
  const hRes = health?.result as { ok: boolean; delivered: number; acked: number; queued_inbound: number };
  assert.equal(hRes.ok, true);
  assert.equal(hRes.delivered, 2);
  assert.equal(hRes.acked, items.length);
  assert.equal(hRes.queued_inbound, 0);
});

test('serveAgentBusExtension handles stdio JSON-RPC frames until shutdown', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (c: Buffer) => lines.push(c.toString('utf8')));

  const done = serveAgentBusExtension(input, output);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocol_version: 1 } })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'shutdown', params: {} })}\n`);
  input.end();
  await done;

  const replies = lines.join('').trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { ok?: boolean; protocol_version?: number } });
  assert.equal(replies.length, 2);
  assert.equal(replies[0]?.result.protocol_version, 1);
  assert.equal(replies[1]?.result.ok, true);
});

test('AgentBusSubprocessWorker persists inbound spool across restarts and requeues on nackInbound', async () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), 'ns-spool-'));
  const spoolPath = path.join(dir, 'inbound.json');
  try {
    const processor = new WebhookProcessor();
    const decision = await processor.process({
      event: 'release',
      deliveryId: 'spool-del-1',
      rawBody: '{}',
      payload: {
        action: 'published',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'ryanhelms', type: 'User' },
        release: { tag_name: 'v0.2.0' },
      },
    });

    const w1 = new AgentBusSubprocessWorker({ extensionName: 'northstar-bridge', spoolPath });
    await w1.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocol_version: 1 } });
    const queued = w1.enqueueWebhookDecision(decision);
    assert.ok(queued.length >= 1);

    // Poll moves items to in-flight, still persisted in spool until ackInbound
    const polled1 = await w1.handleMessage({ jsonrpc: '2.0', id: 2, method: 'pollInbound', params: {} });
    const items1 = (polled1?.result as { items: Array<{ id: string }> }).items;
    assert.equal(items1.length, queued.length);

    // Nack first item -> requeued immediately
    await w1.handleMessage({ jsonrpc: '2.0', method: 'nackInbound', params: { id: items1[0]!.id, reason: 'retry' } });

    // Simulate process restart from spoolPath (un-acked items survive restart!)
    const w2 = new AgentBusSubprocessWorker({ extensionName: 'northstar-bridge', spoolPath });
    await w2.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocol_version: 1 } });
    const polled2 = await w2.handleMessage({ jsonrpc: '2.0', id: 2, method: 'pollInbound', params: {} });
    const items2 = (polled2?.result as { items: Array<{ id: string }> }).items;
    assert.equal(items2.length, queued.length);

    // Ack all clears spool cleanly
    await w2.handleMessage({ jsonrpc: '2.0', method: 'ackInbound', params: { ids: items2.map((i) => i.id) } });
    const remaining = JSON.parse(fs.readFileSync(spoolPath, 'utf8')) as unknown[];
    assert.equal(remaining.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('automatic spool is private to the checkout and refuses a mixed queue', async () => {
  const worker = new AgentBusSubprocessWorker({ spoolPath: 'auto' });
  await worker.handleMessage({ id: 1, method: 'pollInbound' });
  const file = path.join('.git', 'northstar-acme_widget.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
  const mixed = JSON.stringify([{ id: 'message', envelope: { room: 'roadmap-beta_widget' } }]);
  fs.writeFileSync(file, mixed);
  assert.throws(() => new AgentBusSubprocessWorker({ spoolPath: 'auto' }), /Repository isolation/);
  assert.equal(fs.readFileSync(file, 'utf8'), mixed);
});
