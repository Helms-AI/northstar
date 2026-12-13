import { useSyntheticWorkspace } from './synthetic-workspace.mts';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { handleRpc, serveMcp } from '../lib/runtime/mcp-server.mts';

useSyntheticWorkspace();

test('MCP initialize, resources, tools/list, and northstar_webhook_route adhere to JSON-RPC 2.0', async () => {
  const init = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  assert.ok(init && 'result' in init);
  assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, 'northstar');

  const resList = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} });
  assert.ok(resList && 'result' in resList);
  const resources = (resList.result as { resources: Array<{ uri: string }> }).resources;
  assert.ok(resources.some((r) => r.uri === 'northstar://architecture/webhook-rules'));

  const tools = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
  assert.ok(tools && 'result' in tools);
  const names = (tools.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
  assert.ok(names.every((n) => n.startsWith('northstar_')));
  assert.ok(names.includes('northstar_webhook_route'));

  const hookCall = await handleRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'northstar_webhook_route',
      arguments: {
        event: 'release',
        delivery_id: 'mcp-test-1',
        payload: {
          action: 'published',
          repository: { full_name: 'acme/widget' },
          sender: { login: 'ryanhelms', type: 'User' },
          release: { tag_name: 'v0.1.0' },
        },
      },
    },
  });
  assert.ok(hookCall && 'result' in hookCall);
  const text = (hookCall.result as { content: Array<{ text: string }> }).content[0]!.text;
  const parsed = JSON.parse(text) as { accepted: boolean; ruleMatched: string };
  assert.equal(parsed.accepted, true);
  assert.equal(parsed.ruleMatched, 'release-published-horizon-swarm');
});

test('serveMcp handles NDJSON frames over stdio streams', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));

  const serverDone = serveMcp(input, output);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: {} })}\n`);
  input.end();
  await serverDone;

  const reply = JSON.parse(chunks.join('').trim()) as { id: number; result: Record<string, never> };
  assert.equal(reply.id, 99);
  assert.deepEqual(reply.result, {});
});
