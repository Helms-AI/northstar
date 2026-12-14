import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleRpc, READ_ONLY_HEADER } from '../lib/runtime/mcp-server.mts';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const CLI_ENTRY = path.join(ROOT, 'scripts', 'northstar.mts');
const SPEC_PATH = path.join(ROOT, 'operations.spec.json');
const MCP_JSON_PATH = path.join(ROOT, '.mcp.json');
const VENDOR_JSON_PATH = path.join(ROOT, 'vendor.json');
const PKG_JSON_PATH = path.join(ROOT, 'package.json');

interface OperationSpecOperation {
  readonly id: string;
  readonly cli: {
    readonly path: readonly string[];
    readonly summary?: string;
  };
  readonly mcp: {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly readOnlyDescription?: string;
  };
  readonly policy: {
    readonly access: 'read' | 'write' | 'destructive';
    readonly audit?: boolean;
    readonly idempotent?: boolean;
  };
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
  readonly compaction?: {
    readonly returnsRecord?: boolean;
    readonly maxBytes?: number;
  };
}

interface OperationSpecDocument {
  readonly specVersion: string;
  readonly service: {
    readonly name: string;
    readonly toolPrefix: string;
    readonly version: string;
    readonly description?: string;
  };
  readonly operations: readonly OperationSpecOperation[];
}

interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

interface McpToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

interface StdioMcpClient {
  readonly request: (method: string, params?: Record<string, unknown>) => Promise<JsonRpcResponse>;
  readonly close: () => Promise<void>;
}

function createSyntheticRepo(): { readonly dir: string; readonly cleanup: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ns-tck-')));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/acme/widget.git']);
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function createStdioClient(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): StdioMcpClient {
  const child: ChildProcessWithoutNullStreams = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map<number, { readonly resolve: (res: JsonRpcResponse) => void; readonly reject: (err: Error) => void }>();

  child.stderr.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8');
  });

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    for (;;) {
      const nl = stdoutBuf.indexOf('\n');
      if (nl < 0) break;
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as JsonRpcResponse;
      if (typeof msg.id === 'number') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          entry.resolve(msg);
        }
      }
    }
  });

  child.on('exit', (code) => {
    for (const [, entry] of pending) {
      entry.reject(new Error(`MCP process exited prematurely (code=${String(code)}): ${stderrBuf}`));
    }
    pending.clear();
  });

  const request = (method: string, params: Record<string, unknown> = {}): Promise<JsonRpcResponse> => {
    const id = nextId++;
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for MCP response to ${method} (stderr: ${stderrBuf})`));
      }, 15_000);
      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  };

  const close = async (): Promise<void> => {
    if (!child.stdin.destroyed) child.stdin.end();
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill('SIGTERM');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
  };

  return { request, close };
}

function makeSampleRegistry(): Record<string, unknown> {
  return {
    schema_version: 1,
    repo: 'acme/widget',
    last_run_at: '2026-12-14T00:00:00Z',
    last_analyzed_sha: null,
    autonomy_mode: 'full-auto',
    north_stars: [
      { id: 'ns-1', title: 'Zero-dep MCP conformance', outcome: 'All surfaces conform to OperationSpec v1.' },
    ],
    steps: [
      {
        id: 'rm-001',
        title: 'Adopt OperationSpec v1',
        tier: 'critical',
        horizon: 'now',
        status: 'ready',
        effort: 'S',
        impact: 'High',
        confidence: 'High',
        risk: 'Low',
        depends_on: [],
        north_star: 'ns-1',
        human_pin: true,
        consensus: 'unreviewed',
        exit_criteria: ['All 11 tools match operations.spec.json'],
      },
    ],
  };
}

test('Layer 4: operations.spec.json conforms to OperationSpec v1 and achieves 11/11 golden schema parity', async () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8')) as OperationSpecDocument;
  const pkg = JSON.parse(fs.readFileSync(PKG_JSON_PATH, 'utf8')) as { version: string };
  const vendor = JSON.parse(fs.readFileSync(VENDOR_JSON_PATH, 'utf8')) as { output: string[] };

  // Root and service constraints from mcp-operation-spec.v1.json
  assert.deepEqual(Object.keys(spec).sort(), ['operations', 'service', 'specVersion']);
  assert.equal(spec.specVersion, '1.0.0');
  assert.match(spec.service.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(spec.service.name, 'northstar');
  assert.match(spec.service.toolPrefix, /^[a-z][a-z0-9_]*$/);
  assert.equal(spec.service.toolPrefix, 'northstar_');
  assert.equal(spec.service.version, pkg.version);
  assert.equal(spec.operations.length, 11);
  assert.ok(vendor.output.includes('operations.spec.json'), 'vendor.json must include operations.spec.json');

  const allowedOpKeys = new Set(['id', 'cli', 'mcp', 'policy', 'inputSchema', 'outputSchema', 'compaction']);
  const seenIds = new Set<string>();
  const seenMcpNames = new Set<string>();

  for (const op of spec.operations) {
    for (const key of Object.keys(op)) {
      assert.ok(allowedOpKeys.has(key), `Unexpected operation key: ${key}`);
    }
    assert.match(op.id, /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_-]*)*$/);
    assert.ok(!seenIds.has(op.id), `Duplicate operation id: ${op.id}`);
    seenIds.add(op.id);

    assert.ok(Array.isArray(op.cli.path) && op.cli.path.length >= 1);
    for (const seg of op.cli.path) {
      assert.match(seg, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }

    assert.match(op.mcp.name, /^[a-z][a-z0-9_]*$/);
    assert.ok(op.mcp.name.startsWith(spec.service.toolPrefix));
    assert.ok(!seenMcpNames.has(op.mcp.name), `Duplicate MCP name: ${op.mcp.name}`);
    seenMcpNames.add(op.mcp.name);
    assert.ok(op.mcp.title.length > 0);
    assert.ok(op.mcp.description.length > 0);

    assert.ok(['read', 'write', 'destructive'].includes(op.policy.access));
    assert.equal(typeof op.inputSchema, 'object');
    assert.equal(typeof op.outputSchema, 'object');
  }

  // Golden parity against live handleRpc tools/list
  const repo = createSyntheticRepo();
  try {
    const listReply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { defaultCwd: repo.dir, readOnly: false },
    );
    assert.ok(listReply && 'result' in listReply);
    const liveTools = (listReply.result as { tools: readonly McpToolSummary[] }).tools;
    assert.equal(liveTools.length, spec.operations.length);

    for (let i = 0; i < spec.operations.length; i += 1) {
      const expected = spec.operations[i]!;
      const actual = liveTools[i]!;
      assert.equal(actual.name, expected.mcp.name, `Tool name mismatch at index ${i}`);
      assert.equal(actual.description, expected.mcp.description, `Description mismatch for ${actual.name}`);
      assert.deepEqual(actual.inputSchema, expected.inputSchema, `inputSchema mismatch for ${actual.name}`);
    }
  } finally {
    repo.cleanup();
  }
});

test('Layer 3a: Live stdio JSON-RPC TCK verifies initialize, tools/list, tools/call, and CLI <-> MCP parity', async () => {
  const repo = createSyntheticRepo();
  const client = createStdioClient(process.execPath, [CLI_ENTRY, 'mcp'], {
    cwd: repo.dir,
    env: { NORTHSTAR_READ_ONLY: 'false' },
  });

  try {
    const init = await client.request('initialize', { protocolVersion: '2025-11-25' });
    assert.equal(init.error, undefined);
    assert.equal((init.result?.protocolVersion as string), '2025-11-25');
    assert.equal((init.result?.serverInfo as { name: string }).name, 'northstar');

    const toolsRes = await client.request('tools/list');
    assert.equal(toolsRes.error, undefined);
    const tools = (toolsRes.result as { tools: readonly McpToolSummary[] }).tools;
    assert.equal(tools.length, 11);

    // Webhook route CLI <-> MCP parity
    const webhookPayload = {
      action: 'published',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'ryanhelms', type: 'User' },
      release: { tag_name: 'v0.5.7' },
    };
    const payloadFile = path.join(repo.dir, 'webhook.json');
    fs.writeFileSync(payloadFile, JSON.stringify(webhookPayload), 'utf8');

    const cliWebhookRaw = execFileSync(
      process.execPath,
      [CLI_ENTRY, 'webhook-route', '--event', 'release', '--file', payloadFile, '--delivery-id', 'parity-hook-1'],
      { cwd: repo.dir, encoding: 'utf8' },
    );
    const cliWebhook = JSON.parse(cliWebhookRaw) as { ok: boolean; accepted: boolean; ruleMatched: string; targets: unknown[] };

    const mcpWebhookRes = await client.request('tools/call', {
      name: 'northstar_webhook_route',
      arguments: {
        event: 'release',
        delivery_id: 'parity-hook-1',
        payload: webhookPayload,
      },
    });
    assert.equal(mcpWebhookRes.error, undefined);
    const mcpWebhookText = ((mcpWebhookRes.result as { content: Array<{ text: string }> }).content[0])!.text;
    const mcpWebhook = JSON.parse(mcpWebhookText) as { ok: boolean; accepted: boolean; ruleMatched: string; targets: unknown[] };

    assert.equal(mcpWebhook.ok, cliWebhook.ok);
    assert.equal(mcpWebhook.accepted, cliWebhook.accepted);
    assert.equal(mcpWebhook.ruleMatched, cliWebhook.ruleMatched);
    assert.deepEqual(mcpWebhook.targets, cliWebhook.targets);

    // Validate CLI <-> MCP parity
    const regFile = path.join(repo.dir, 'registry.json');
    const registry = makeSampleRegistry();
    fs.writeFileSync(regFile, JSON.stringify(registry), 'utf8');

    const cliValidateRaw = execFileSync(
      process.execPath,
      [CLI_ENTRY, 'validate', '--file', regFile],
      { cwd: repo.dir, encoding: 'utf8' },
    );
    const cliValidate = JSON.parse(cliValidateRaw) as { ok: boolean; errors: unknown[]; analysis: unknown };

    const mcpValidateRes = await client.request('tools/call', {
      name: 'northstar_validate',
      arguments: { registry },
    });
    assert.equal(mcpValidateRes.error, undefined);
    const mcpValidateText = ((mcpValidateRes.result as { content: Array<{ text: string }> }).content[0])!.text;
    const mcpValidate = JSON.parse(mcpValidateText) as { ok: boolean; errors: unknown[]; analysis: unknown };

    assert.equal(mcpValidate.ok, true);
    assert.equal(mcpValidate.ok, cliValidate.ok);
    assert.deepEqual(mcpValidate.errors, cliValidate.errors);
    assert.deepEqual(mcpValidate.analysis, cliValidate.analysis);

    // Swarm statement CLI <-> MCP parity
    const cliSwarmRaw = execFileSync(
      process.execPath,
      [CLI_ENTRY, 'swarm-statement', '--json'],
      { cwd: repo.dir, encoding: 'utf8' },
    );
    const cliSwarm = JSON.parse(cliSwarmRaw) as { config: Record<string, unknown>; statement: string };

    const mcpSwarmRes = await client.request('tools/call', {
      name: 'northstar_swarm_statement',
      arguments: {},
    });
    assert.equal(mcpSwarmRes.error, undefined);
    const mcpSwarmText = ((mcpSwarmRes.result as { content: Array<{ text: string }> }).content[0])!.text;
    const mcpSwarm = JSON.parse(mcpSwarmText) as { config: Record<string, unknown>; statement: string };

    assert.deepEqual(mcpSwarm.config, cliSwarm.config);
    assert.equal(mcpSwarm.statement, cliSwarm.statement);
  } finally {
    await client.close();
    repo.cleanup();
  }
});

test('Layer 3b: NORTHSTAR_READ_ONLY=true and x-mcp-read-only strip write tools and block write calls', async () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8')) as OperationSpecDocument;
  const expectedReadTools = spec.operations.filter((op) => op.policy.access === 'read').map((op) => op.mcp.name);
  const expectedWriteTools = spec.operations.filter((op) => op.policy.access !== 'read').map((op) => op.mcp.name);
  assert.equal(expectedReadTools.length, 7);
  assert.equal(expectedWriteTools.length, 4);

  const repo = createSyntheticRepo();
  const roClient = createStdioClient(process.execPath, [CLI_ENTRY, 'mcp'], {
    cwd: repo.dir,
    env: { NORTHSTAR_READ_ONLY: 'true' },
  });

  try {
    const toolsRes = await roClient.request('tools/list');
    assert.equal(toolsRes.error, undefined);
    const listedNames = (toolsRes.result as { tools: readonly McpToolSummary[] }).tools.map((t) => t.name);
    assert.deepEqual(listedNames, expectedReadTools);

    for (const writeTool of expectedWriteTools) {
      const blocked = await roClient.request('tools/call', { name: writeTool, arguments: {} });
      assert.ok(blocked.error, `Expected ${writeTool} to be blocked in NORTHSTAR_READ_ONLY=true mode`);
      assert.equal(blocked.error.code, -32602);
      assert.match(blocked.error.message, /read-only/i);
    }

    // Read tool still executes cleanly in read-only mode
    const allowed = await roClient.request('tools/call', {
      name: 'northstar_webhook_route',
      arguments: {
        event: 'release',
        delivery_id: 'ro-read-check-1',
        payload: {
          action: 'published',
          repository: { full_name: 'acme/widget' },
          sender: { login: 'ryanhelms', type: 'User' },
          release: { tag_name: 'v0.5.7' },
        },
      },
    });
    assert.equal(allowed.error, undefined);
    assert.equal((allowed.result as { isError: boolean }).isError, false);

    // Per-request x-mcp-read-only header & _meta gating via handleRpc
    const headerList = await handleRpc(
      { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} },
      { defaultCwd: repo.dir, readOnly: false, headers: { [READ_ONLY_HEADER]: 'true' } },
    );
    assert.ok(headerList && 'result' in headerList);
    assert.deepEqual(
      (headerList.result as { tools: readonly McpToolSummary[] }).tools.map((t) => t.name),
      expectedReadTools,
    );

    const metaBlocked = await handleRpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'northstar_sync', arguments: {}, _meta: { [READ_ONLY_HEADER]: true } },
      },
      { defaultCwd: repo.dir, readOnly: false },
    );
    assert.ok(metaBlocked && 'error' in metaBlocked);
    assert.equal(metaBlocked.error.code, -32602);
    assert.match(metaBlocked.error.message, /read-only/i);
  } finally {
    await roClient.close();
    repo.cleanup();
  }
});

test('Layer 5: Real .mcp.json inline launcher resolves plugin root, boots stdio MCP, and forwards NORTHSTAR_READ_ONLY', async () => {
  const mcpConfig = JSON.parse(fs.readFileSync(MCP_JSON_PATH, 'utf8')) as {
    mcpServers: {
      northstar: {
        type: string;
        command: string;
        args: string[];
        env_vars: string[];
      };
    };
  };
  const entry = mcpConfig.mcpServers.northstar;
  assert.equal(entry.type, 'stdio');
  assert.equal(entry.command, 'node');
  assert.ok(entry.env_vars.includes('NORTHSTAR_READ_ONLY'));

  const resolvedArgs = entry.args.map((arg) => (arg === '${CLAUDE_PLUGIN_ROOT}' ? ROOT : arg));
  const repo = createSyntheticRepo();

  const client = createStdioClient(process.execPath, resolvedArgs, {
    cwd: repo.dir,
    env: { CLAUDE_PLUGIN_ROOT: ROOT, NORTHSTAR_PLUGIN_ROOT: ROOT, NORTHSTAR_READ_ONLY: 'false' },
  });

  const roClient = createStdioClient(process.execPath, resolvedArgs, {
    cwd: repo.dir,
    env: { CLAUDE_PLUGIN_ROOT: ROOT, NORTHSTAR_PLUGIN_ROOT: ROOT, NORTHSTAR_READ_ONLY: 'true' },
  });

  try {
    const init = await client.request('initialize', { protocolVersion: '2025-11-25' });
    assert.equal(init.error, undefined);
    assert.equal((init.result?.serverInfo as { name: string }).name, 'northstar');

    const list = await client.request('tools/list');
    assert.equal(list.error, undefined);
    assert.equal((list.result as { tools: readonly McpToolSummary[] }).tools.length, 11);

    const roList = await roClient.request('tools/list');
    assert.equal(roList.error, undefined);
    assert.equal((roList.result as { tools: readonly McpToolSummary[] }).tools.length, 7);

    const call = await client.request('tools/call', {
      name: 'northstar_webhook_route',
      arguments: {
        event: 'release',
        delivery_id: 'launcher-smoke-1',
        payload: {
          action: 'published',
          repository: { full_name: 'acme/widget' },
          sender: { login: 'ryanhelms', type: 'User' },
          release: { tag_name: 'v0.5.7' },
        },
      },
    });
    assert.equal(call.error, undefined);
    const parsed = JSON.parse(((call.result as { content: Array<{ text: string }> }).content[0])!.text) as {
      accepted: boolean;
      ruleMatched: string;
    };
    assert.equal(parsed.accepted, true);
    assert.equal(parsed.ruleMatched, 'release-published-horizon-swarm');
  } finally {
    await client.close();
    await roClient.close();
    repo.cleanup();
  }
});
