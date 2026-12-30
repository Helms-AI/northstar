import { useSyntheticWorkspace } from './synthetic-workspace.mts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { renderRegistryMarkdown } from '../lib/core/registry-codec.mts';
import { createEmptyRegistry, normalizeStep } from '../lib/core/types.mts';
import type { NorthstarRuntimeFacade } from '../lib/runtime/github-adapter.mts';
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

test('MCP northstar_init exposes enable_discussions and protect_roadmap_branch and northstar_sync supports registry_path', async () => {
  const tools = await handleRpc({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} });
  assert.ok(tools && 'result' in tools);
  const defs = (tools.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools;
  const initTool = defs.find((t) => t.name === 'northstar_init');
  const syncTool = defs.find((t) => t.name === 'northstar_sync');
  assert.ok(initTool?.inputSchema.properties.enable_discussions);
  assert.ok(initTool?.inputSchema.properties.protect_roadmap_branch);
  assert.ok(syncTool?.inputSchema.properties.registry_path);

  const reg = createEmptyRegistry('acme/widget');
  const padding = 'Synthetic roadmap step description for testing registry_path loading at scale. '.repeat(28);
  for (let i = 1; i <= 26; i += 1) {
    reg.steps.push(normalizeStep({
      id: `rm-${String(i).padStart(3, '0')}`,
      title: `Step ${i}`,
      summary: padding,
      tier: 'very-important',
      status: 'proposed',
      horizon: 'next',
      exit_criteria: [`Criterion ${i} passes`],
    }));
  }
  const md = renderRegistryMarkdown(reg);
  assert.ok(md.length > 55_000, `expected >55KB fixture, got ${md.length}`);
  const filePath = path.join(process.cwd(), 'large-roadmap-registry.md');
  fs.writeFileSync(filePath, md, 'utf8');

  let receivedStepCount = 0;
  let receivedRepo = '';
  const stubRuntime = {
    syncAllSurfaces(opts: { readonly registry: { readonly repo: string; readonly steps: readonly unknown[] } }) {
      receivedRepo = opts.registry.repo;
      receivedStepCount = opts.registry.steps.length;
      return { ok: true, dryRun: true, stepCount: receivedStepCount };
    },
  } as unknown as NorthstarRuntimeFacade;

  const syncCall = await handleRpc(
    {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'northstar_sync', arguments: { registry_path: 'large-roadmap-registry.md', dry_run: true } },
    },
    { runtime: stubRuntime, defaultCwd: process.cwd(), sessionRepo: 'acme/widget' },
  );
  assert.ok(syncCall && 'result' in syncCall);
  const body = JSON.parse((syncCall.result as { content: Array<{ text: string }> }).content[0]!.text) as { ok: boolean; stepCount: number };
  assert.equal(body.ok, true);
  assert.equal(receivedRepo, 'acme/widget');
  assert.equal(receivedStepCount, 26);
});
