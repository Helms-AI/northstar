import { useSyntheticWorkspace } from './synthetic-workspace.mts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { renderRegistryMarkdown } from '../lib/core/registry-codec.mts';
import { createEmptyRegistry } from '../lib/core/types.mts';
import { WebhookProcessor, signMessagingWebhookSignature } from '../lib/core/webhook-router.mts';
import { dispatchWebhookDecisionViaSpi } from '../lib/runtime/agent-bus-extension.mts';
import {
  NorthstarRuntimeFacade,
  detectEnvironment,
  detectEnvironmentAsync,
} from '../lib/runtime/github-adapter.mts';
import {
  AGENT_INVOCATION_CONTRACT,
  AGENT_MESSAGING_CONTRACT,
  DLP_SANITIZER_CONTRACT,
  HARNESS_DISCOVERY_CONTRACT,
  NorthstarSpiClient,
  SpiAgentInvocationAdapter,
  SpiAgentMessagingAdapter,
  SpiDlpSanitizerPipeline,
  SpiHarnessDiscoveryAdapter,
  SpiMessagingWebhookVerifier,
  contractSlug,
  type SpiInjectedProvider,
} from '../lib/runtime/spi-port.mts';
import {
  collectNorthstarContext,
  handleContextProviderWireRequest,
  registerNorthstarContextProvider,
  serveSpiProvider,
} from '../lib/runtime/spi-provider.mts';

function makeTempSpiEnv(): { readonly dir: string; readonly spiHome: string; readonly env: NodeJS.ProcessEnv; cleanup(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-spi-test-'));
  const spiHome = path.join(dir, 'harness-spi');
  fs.mkdirSync(spiHome, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: dir,
    HARNESS_SPI_HOME: spiHome,
    NORTHSTAR_TEST_ISOLATED: '1',
  };
  return {
    dir,
    spiHome,
    env,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function writeProviderDescriptor(
  spiHome: string,
  contractId: string,
  providerId: string,
  descriptor: Record<string, unknown>,
): string {
  const dir = path.join(spiHome, 'contracts', contractSlug(contractId), 'providers');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${providerId}.json`);
  fs.writeFileSync(file, `${JSON.stringify({ spiVersion: '0.2', contract: contractId, id: providerId, enabled: true, ...descriptor }, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return file;
}

function writeExecMockScript(dir: string, name: string, handlerSource: string): string {
  const file = path.join(dir, `${name}.mjs`);
  const code = `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(0, 'utf8').trim() || '{}');
const respond = (payload) => { process.stdout.write(JSON.stringify({ spi: '0.2', id: req.id || 'req', ...payload }) + '\\n'); };
${handlerSource}
`;
  fs.writeFileSync(file, code, { encoding: 'utf8', mode: 0o700 });
  return file;
}

useSyntheticWorkspace();

test('zero-provider fallback works cleanly across all 4 consumed SPI contracts', async () => {
  const tmp = makeTempSpiEnv();
  try {
    const discovery = new SpiHarnessDiscoveryAdapter({
      env: tmp.env,
      binaryProber: (bin) => ({ available: bin === 'claude', version: bin === 'claude' ? 'claude 2.0-fallback' : null }),
    });
    const messaging = new SpiAgentMessagingAdapter({ env: tmp.env });
    const invocation = new SpiAgentInvocationAdapter({ env: tmp.env, discovery });
    const dlp = new SpiDlpSanitizerPipeline({ env: tmp.env });
    const spi = new NorthstarSpiClient({ env: tmp.env, discovery, messaging, invocation, dlp });

    const fastDisc = discovery.detectFast();
    assert.equal(fastDisc.ok, true);
    assert.equal(fastDisc.tier, 'fallback');
    assert.equal(fastDisc.provider, 'builtin-binary-fallback');
    assert.deepEqual(fastDisc.detectedIds, ['claude']);

    const envSync = detectEnvironment({ spi });
    assert.equal(envSync.claude.available, true);
    assert.equal(envSync.codex.available, false);
    assert.equal(envSync.agentBus.available, false);
    assert.equal(envSync.hybridBusReady, false);

    const envAsync = await detectEnvironmentAsync(spi);
    assert.equal(envAsync.messaging.available, false);
    assert.equal(envAsync.messaging.connected, false);
    assert.equal(envAsync.messaging.transport, 'fallback');
    assert.equal(envAsync.invocation.targets.length, 1);
    assert.equal(envAsync.invocation.targets[0]?.id, 'claude');

    const msgStatus = await messaging.status();
    assert.equal(msgStatus.available, false);
    assert.equal(msgStatus.connected, false);

    const rooms = await messaging.rooms();
    assert.deepEqual(rooms.rooms, []);
    const peers = await messaging.peers();
    assert.deepEqual(peers.peers, []);
    const sendRes = await messaging.send({ to: 'room:roadmap-ns', body: 'hello' });
    assert.equal(sendRes.delivered, false);
    assert.equal(sendRes.fallback, true);

    // Webhook verification falls back cleanly to WebCrypto HMAC-SHA256
    const secret = 'fallback-webhook-secret';
    const body = JSON.stringify({ repo: 'acme/widget' });
    const nowSec = Math.floor(Date.now() / 1000);
    const ts = String(nowSec);
    const sig = await signMessagingWebhookSignature(body, ts, secret);
    const validWebhook = await messaging.verifyWebhook({
      rawBody: body,
      timestampHeader: ts,
      signatureHeader: sig,
      secret,
      nowEpochSeconds: nowSec,
    });
    assert.equal(validWebhook.valid, true);
    assert.equal(validWebhook.provider, 'builtin-webcrypto-hmac');

    // Agent invocation falls back gracefully without spawning raw CLIs
    const turn = await invocation.invokeTurn({ target: 'claude', prompt: 'Audit' });
    assert.equal(turn.fallback, true);
    assert.equal(turn.ok, false);
    const fanout = await invocation.fanout({ targets: ['claude', 'codex'], prompt: 'Audit' });
    assert.equal(fanout.fallback, true);
    const sessions = await invocation.listSessions();
    assert.deepEqual(sessions.sessions, []);

    // DLP falls back cleanly to built-in regex hygiene
    const cleanDlp = dlp.scanPayloadMap({ 'Roadmap.md': '# Clean roadmap' });
    assert.equal(cleanDlp.ok, true);
    assert.equal(cleanDlp.provider, 'builtin-regex-fallback');
    const dummyToken = ['ghp', '1234567890abcdefghij123456'].join('_');
    const leakedDlp = await dlp.scanPayloadMapAsync({ 'Roadmap.md': `token ${dummyToken}` });
    assert.equal(leakedDlp.ok, false);
    assert.ok(leakedDlp.findings.some((f) => f.rule === 'github-token'));

    // Webhook decision dispatch returns fallback outcome when no agent-messaging@1 provider exists
    const processor = new WebhookProcessor();
    const decision = await processor.process({
      event: 'release',
      deliveryId: 'fb-del-1',
      rawBody: '{}',
      payload: {
        action: 'published',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'ryanhelms', type: 'User' },
        release: { tag_name: 'v0.4.0' },
      },
    });
    const outcomes = await dispatchWebhookDecisionViaSpi(decision, messaging);
    assert.ok(outcomes.length >= 1);
    assert.equal(outcomes[0]?.fallback, true);
    assert.equal(outcomes[0]?.ok, false);
  } finally {
    tmp.cleanup();
  }
});

test('swapped mock exec providers & bindings.json hot-swap harness-discovery@1, agent-messaging@1, agent-invocation@0.1, and dlp-sanitizer@0.1', async () => {
  const tmp = makeTempSpiEnv();
  try {
    // 1. Register two harness-discovery@1 state providers and swap via bindings.json
    const stateFileA = path.join(tmp.dir, 'disc-a.json');
    const stateFileB = path.join(tmp.dir, 'disc-b.json');
    fs.writeFileSync(
      stateFileA,
      JSON.stringify({
        detectedIds: ['claude'],
        harnesses: { claude: { id: 'claude', detected: true, configDir: '~/.claude', binaryVersion: 'claude 1.0-A' } },
      }),
    );
    fs.writeFileSync(
      stateFileB,
      JSON.stringify({
        detectedIds: ['claude', 'codex'],
        harnesses: {
          claude: { id: 'claude', detected: true, configDir: '~/.claude', binaryVersion: 'claude 2.0-B' },
          codex: { id: 'codex', detected: true, configDir: '~/.codex', binaryVersion: 'codex 0.9-B' },
        },
      }),
    );
    writeProviderDescriptor(tmp.spiHome, HARNESS_DISCOVERY_CONTRACT, 'mock-disc-a', {
      contractVersion: '1.0.0',
      priority: 100,
      features: ['detect', 'resolve-homes'],
      transport: 'state',
      state: { registryFile: stateFileA },
    });
    writeProviderDescriptor(tmp.spiHome, HARNESS_DISCOVERY_CONTRACT, 'mock-disc-b', {
      contractVersion: '1.0.0',
      priority: 50,
      features: ['detect', 'resolve-homes'],
      transport: 'state',
      state: { registryFile: stateFileB },
    });

    // 2. Register mock agent-messaging@1 exec provider
    const sentLogFile = path.join(tmp.dir, 'sent-messages.jsonl');
    const msgScript = writeExecMockScript(
      tmp.dir,
      'mock-messaging',
      `
const fsMod = fs;
if (req.op === 'status') {
  respond({ ok: true, provider: 'mock-msg', result: { connected: true, identity: 'northstar-bot', transport: 'exec' } });
} else if (req.op === 'send') {
  fsMod.appendFileSync(${JSON.stringify(sentLogFile)}, JSON.stringify(req.params) + '\\n');
  respond({ ok: true, provider: 'mock-msg', result: { delivered: true, messageId: 'msg-mock-42' } });
} else if (req.op === 'rooms') {
  respond({ ok: true, provider: 'mock-msg', result: { rooms: [{ id: 'roadmap-acme_widget', name: 'Roadmap Northstar', memberCount: 3, members: ['claude', 'codex', 'antigravity'] }] } });
} else if (req.op === 'peers') {
  respond({ ok: true, provider: 'mock-msg', result: { peers: [{ id: 'claude-1', harness: 'claude', status: 'online', rooms: ['roadmap-acme_widget'] }] } });
} else if (req.op === 'webhook-verify') {
  const valid = req.params.signature === 'sha256=mock-trusted';
  respond({ ok: true, provider: 'mock-msg', result: { valid, reason: valid ? null : 'rejected by mock-msg', keyId: 'k-mock-1' } });
} else {
  respond({ ok: false, provider: 'mock-msg', error: { code: 'UNSUPPORTED_OP', message: 'unsupported' } });
}
`,
    );
    writeProviderDescriptor(tmp.spiHome, AGENT_MESSAGING_CONTRACT, 'mock-msg', {
      contractVersion: '1.1.0',
      priority: 100,
      features: ['status', 'send', 'rooms', 'peers', 'webhook-verify'],
      transport: 'exec',
      exec: { command: process.execPath, args: [msgScript], timeoutMs: 3000 },
    });

    // 3. Register mock agent-invocation@0.1 exec provider
    const invScript = writeExecMockScript(
      tmp.dir,
      'mock-invocation',
      `
if (req.op === 'list-targets') {
  respond({ ok: true, provider: 'mock-inv', result: { defaultTarget: 'claude', targets: [{ id: 'claude', harness: 'claude', status: 'ready', model: 'opus' }, { id: 'codex', harness: 'codex', status: 'ready', model: 'gpt-5' }] } });
} else if (req.op === 'invoke-turn') {
  respond({ ok: true, provider: 'mock-inv', result: { ok: true, target: req.params.target, output: 'SPI turn reply: ' + req.params.prompt, sessionId: 'sess-spi-99' } });
} else if (req.op === 'fanout') {
  const results = (req.params.targets || []).map((t) => ({ target: t, ok: true, sessionId: 'sess-' + t, output: 'fanout:' + t }));
  respond({ ok: true, provider: 'mock-inv', result: { results, succeeded: results.length, failed: 0 } });
} else if (req.op === 'list-sessions') {
  respond({ ok: true, provider: 'mock-inv', result: { sessions: [{ sessionId: 'sess-spi-99', target: 'claude', harness: 'claude', status: 'active' }] } });
} else {
  respond({ ok: false, provider: 'mock-inv', error: { code: 'UNSUPPORTED_OP', message: 'unsupported' } });
}
`,
    );
    writeProviderDescriptor(tmp.spiHome, AGENT_INVOCATION_CONTRACT, 'mock-inv', {
      contractVersion: '0.1.0',
      priority: 100,
      features: ['list-targets', 'invoke-turn', 'fanout', 'list-sessions'],
      transport: 'exec',
      exec: { command: process.execPath, args: [invScript], timeoutMs: 3000 },
    });

    // 4. Register mock dlp-sanitizer@0.1 exec provider
    const dlpScript = writeExecMockScript(
      tmp.dir,
      'mock-dlp',
      `
const raw = JSON.stringify(req.params.payload || '');
if (req.op === 'scan-payload') {
  if (raw.includes('CUSTOM_SECRET_MARKER')) {
    respond({ ok: true, provider: 'mock-dlp', result: { decision: 'deny', clean: false, findingCount: 1, findings: [{ ruleId: 'custom-corp-secret', category: 'secret', severity: 'critical', path: 'Roadmap-Registry.md', matchPreview: 'CUSTOM_SECRET...' }] } });
  } else {
    respond({ ok: true, provider: 'mock-dlp', result: { decision: 'allow', clean: true, findingCount: 0, findings: [] } });
  }
} else if (req.op === 'redact-payload') {
  respond({ ok: true, provider: 'mock-dlp', result: { clean: true, changed: true, redactedPayload: { doc: raw.replace(/CUSTOM_SECRET_MARKER/g, '[REDACTED]') }, findings: [], findingCount: 0 } });
} else {
  respond({ ok: false, provider: 'mock-dlp', error: { code: 'UNSUPPORTED_OP', message: 'unsupported' } });
}
`,
    );
    writeProviderDescriptor(tmp.spiHome, DLP_SANITIZER_CONTRACT, 'mock-dlp', {
      contractVersion: '0.1.0',
      priority: 100,
      features: ['scan-payload', 'redact-payload'],
      transport: 'exec',
      exec: { command: process.execPath, args: [dlpScript], timeoutMs: 3000 },
    });

    const spi = new NorthstarSpiClient({
      env: tmp.env,
      binaryProber: () => {
        throw new Error('binaryProber fallback should not be called when SPI discovery provider is registered');
      },
    });

    // Priority selects mock-disc-a first
    const envA = await detectEnvironmentAsync(spi);
    assert.equal(envA.discoveryProvider, 'mock-disc-a');
    assert.equal(envA.claude.version, 'claude 1.0-A');
    assert.equal(envA.messaging.connected, true);
    assert.equal(envA.messaging.provider, 'mock-msg');
    assert.equal(envA.messaging.rooms[0]?.id, 'roadmap-acme_widget');
    assert.equal(envA.hybridBusReady, true);
    assert.equal(envA.invocation.provider, 'mock-inv');
    assert.equal(envA.invocation.targets.length, 2);

    // Swap discovery provider via bindings.json to mock-disc-b
    fs.writeFileSync(
      path.join(tmp.spiHome, 'bindings.json'),
      JSON.stringify({
        spiVersion: '0.2',
        contracts: { 'harness-discovery@1': { provider: 'mock-disc-b' } },
      }),
    );
    const envB = await detectEnvironmentAsync(spi);
    assert.equal(envB.discoveryProvider, 'mock-disc-b');
    assert.equal(envB.claude.version, 'claude 2.0-B');
    assert.equal(envB.codex.version, 'codex 0.9-B');
    assert.equal(envB.triAgentReady, false, 'two ready harnesses cannot establish three-agent availability');

    // Verify agent-messaging@1 dispatch & SpiMessagingWebhookVerifier
    const processor = new WebhookProcessor();
    const decision = await processor.process({
      event: 'gollum',
      deliveryId: 'spi-del-1',
      rawBody: '{}',
      payload: {
        repository: { full_name: 'acme/widget' },
        sender: { login: 'ryanhelms', type: 'User' },
        pages: [{ page_name: 'Trajectory', title: 'Trajectory' }],
      },
    });
    const dispatched = await dispatchWebhookDecisionViaSpi(decision, spi.messaging);
    assert.ok(dispatched.length >= 2);
    assert.ok(dispatched.every((d) => d.ok && !d.fallback && d.messageId === 'msg-mock-42'));
    assert.ok(fs.existsSync(sentLogFile));

    const verifier = new SpiMessagingWebhookVerifier(spi.messaging);
    const badSig = await verifier.verify({
      rawBody: JSON.stringify({ repo: 'acme/widget' }),
      timestampHeader: '1765400000',
      signatureHeader: 'sha256=untrusted',
    });
    assert.equal(badSig.valid, false);
    assert.equal(badSig.provider, 'mock-msg');

    const okSig = await verifier.verify({
      rawBody: JSON.stringify({ repo: 'acme/widget' }),
      timestampHeader: '1765400000',
      signatureHeader: 'sha256=mock-trusted',
    });
    assert.equal(okSig.valid, true);
    assert.equal(okSig.provider, 'mock-msg');
    assert.equal(okSig.keyId, 'k-mock-1');

    // Verify agent-invocation@0.1 turn, fanout, and sessions
    const turn = await spi.invocation.invokeTurn({ target: 'claude', prompt: 'Check NS-1' });
    assert.equal(turn.ok, true);
    assert.equal(turn.sessionId, 'sess-spi-99');
    assert.match(turn.output, /SPI turn reply: Check NS-1/);
    const fanout = await spi.invocation.fanout({ targets: ['claude', 'codex'], prompt: 'Critique' });
    assert.equal(fanout.ok, true);
    assert.equal(fanout.results.length, 2);
    const sessions = await spi.invocation.listSessions({ target: 'claude' });
    assert.equal(sessions.sessions[0]?.sessionId, 'sess-spi-99');

    // Verify dlp-sanitizer@0.1 blocks custom secret and NorthstarRuntimeFacade.validateWithDlp honors it
    const facade = new NorthstarRuntimeFacade({ spi });
    const reg = createEmptyRegistry('acme/widget');
    reg.north_stars.push({ id: 'NS-1', title: 'Keep CUSTOM_SECRET_MARKER private' });
    const valBlocked = await facade.validateWithDlp(reg);
    assert.equal(valBlocked.ok, false);
    assert.equal(valBlocked.hygiene.findings[0]?.rule, 'custom-corp-secret');

    const syncDlpClean = spi.dlp.scanPayloadMap({ 'Roadmap.md': 'Safe public roadmap' });
    assert.equal(syncDlpClean.ok, true);
    assert.equal(syncDlpClean.provider, 'mock-dlp');

    const redacted = await spi.dlp.redactPayload({ doc: 'before CUSTOM_SECRET_MARKER after' });
    assert.equal(redacted.ok, true);
    assert.equal(redacted.redacted, true);
    assert.ok(!JSON.stringify(redacted.payload).includes('CUSTOM_SECRET_MARKER'));
  } finally {
    tmp.cleanup();
  }
});

test('dlp-sanitizer@0.1 enforces fail-closed when an injected or exec DLP stage crashes', async () => {
  const crashingProvider: SpiInjectedProvider = {
    id: 'crashing-dlp',
    contractVersion: '0.1.0',
    features: ['scan-payload', 'redact-payload'],
    invoke() {
      throw new Error('DLP daemon crashed');
    },
  };
  const dlp = new SpiDlpSanitizerPipeline({
    injected: { [DLP_SANITIZER_CONTRACT]: [crashingProvider] },
  });

  const syncRes = dlp.scanPayloadMap({ 'Roadmap.md': 'benign text' });
  assert.equal(syncRes.ok, false);
  assert.equal(syncRes.failClosed, true);
  assert.equal(syncRes.findings[0]?.rule, 'dlp-provider-error');

  const asyncRes = await dlp.scanPayloadMapAsync({ 'Roadmap.md': 'benign text' });
  assert.equal(asyncRes.ok, false);
  assert.equal(asyncRes.failClosed, true);
  assert.equal(asyncRes.findings[0]?.rule, 'dlp-provider-error');
});

test('context-provider@1 collects budgeted DLP-safe context, handles wire requests, and isolates registration', async () => {
  const tmp = makeTempSpiEnv();
  try {
    const repoDir = path.join(process.cwd(), 'sample-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'Trajectory.md'),
      '# Repository Trajectory — `acme/widget`\n\n- **NS-1 — Zero Drift:** Keep docs and roadmap synchronized.\n',
    );
    const reg = createEmptyRegistry('acme/widget');
    reg.north_stars.push({ id: 'NS-1', title: 'Zero Drift' });
    reg.steps.push({
      id: 'rm-001',
      title: 'Ship SPI provider',
      summary: 'Expose context-provider@1 cleanly.',
      rationale: 'Unlocks SessionStart budget sharing.',
      north_stars: ['NS-1'],
      tier: 'critical',
      status: 'in-progress',
      horizon: 'now',
      effort: 'S',
      impact: 'High',
      confidence: 'High',
      risk: 'Low',
      risk_note: '',
      tags: ['spi'],
      depends_on: [],
      synergizes_with: [],
      superseded_by: null,
      exit_criteria: ['TCK passes'],
      revisit_trigger: null,
      human_pin: true,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: null, discussion: null, project_item_id: null },
      consensus: { verdict: 'unanimous', claude: '', codex: '', antigravity: '' },
      updated_at: '2026-12-11',
    });
    fs.writeFileSync(path.join(repoDir, 'Roadmap-Registry.md'), renderRegistryMarkdown(reg));

    const collected = collectNorthstarContext({ repoRoot: repoDir, harness: 'claude', maxTokens: 500 }, { env: tmp.env });
    assert.equal(collected.items.length, 2);
    assert.equal(collected.items[0]?.id, 'northstar-trajectory');
    const totalTokens = collected.items.reduce((sum, item) => sum + item.tokens, 0);
    assert.ok(totalTokens <= 500);

    // Secrets in Trajectory.md are filtered by DLP invariant
    const dummyTrajToken = ['ghp', '1234567890abcdefghij123456'].join('_');
    fs.writeFileSync(path.join(repoDir, 'Trajectory.md'), `- **NS-1 — Leak:** ${dummyTrajToken}\n`);
    const filtered = collectNorthstarContext({ repoRoot: repoDir, maxTokens: 500 }, { env: tmp.env });
    assert.ok(!filtered.items.some((i) => i.id === 'northstar-trajectory'));

    // Wire protocol & stdio server
    const pingResp = handleContextProviderWireRequest({ spi: '0.2', id: 'p1', op: 'spi.ping', params: {} }, { env: tmp.env });
    assert.equal(pingResp.ok, true);
    assert.equal(pingResp.provider, 'northstar');
    assert.equal(pingResp.contractVersion, '1.0.0');

    const badResp = handleContextProviderWireRequest(
      { spi: '0.2', id: 'c1', op: 'collect', params: { maxTokens: -5 } },
      { env: tmp.env },
    );
    assert.equal(badResp.ok, false);
    assert.equal(badResp.error?.code, 'INVALID_PARAMS');

    const unknownResp = handleContextProviderWireRequest({ spi: '0.2', id: 'u1', op: '__unknown__', params: {} }, { env: tmp.env });
    assert.equal(unknownResp.ok, false);
    assert.equal(unknownResp.error?.code, 'UNSUPPORTED_OP');

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const outChunks: string[] = [];
    stdout.on('data', (c: Buffer) => outChunks.push(c.toString('utf8')));
    const served = serveSpiProvider(stdin, stdout, { env: tmp.env });
    stdin.end(`${JSON.stringify({ spi: '0.2', id: 'wire-1', op: 'collect', params: { repoRoot: repoDir, maxTokens: 400 } })}\n`);
    await served;
    const wireParsed = JSON.parse(outChunks.join('').trim()) as { ok: boolean; result: { items: unknown[] } };
    assert.equal(wireParsed.ok, true);
    assert.ok(Array.isArray(wireParsed.result.items));

    // Registration writes to HARNESS_SPI_HOME when set, and skips in isolated tests without HARNESS_SPI_HOME
    const regOk = registerNorthstarContextProvider({ env: tmp.env });
    assert.equal(regOk.ok, true);
    assert.equal(regOk.skipped, undefined);
    assert.ok(regOk.file && fs.existsSync(regOk.file));

    const isolatedNoSpiHome: NodeJS.ProcessEnv = { ...tmp.env };
    delete isolatedNoSpiHome.HARNESS_SPI_HOME;
    const regSkipped = registerNorthstarContextProvider({ env: isolatedNoSpiHome });
    assert.equal(regSkipped.ok, true);
    assert.equal(regSkipped.skipped, true);
  } finally {
    tmp.cleanup();
  }
});
