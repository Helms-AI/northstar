import { checkPayload } from '../../lib/core/repository-isolation.mts';
// Pure Web-Standard Worker fetch handler separated from cloudflare:workers runtime
// imports so it is 100% unit-testable under standard Vitest as well as Workers.

import { CORE_VERSION, type MessagingWebhookVerifierStrategy } from '../../lib/core/types.mts';
import {
  WebCryptoMessagingWebhookVerifier,
  verifyGitHubSignature256,
} from '../../lib/core/webhook-router.mts';
import type { DurableProcessResult, DurableRepoStatus, WorkerRuntimeEnv } from './repo-router-do.ts';

export type RouterStub = {
  processDelivery(req: Parameters<import('./repo-router-do.ts').RepoRouterDO['processDelivery']>[0]): Promise<DurableProcessResult>;
  recordAgentBusEvent(input: { readonly deliveryId: string; readonly event: string; readonly payloadJson: string }): Promise<{ readonly ok: true; readonly duplicate: boolean }>;
  getStatus(): Promise<DurableRepoStatus>;
};

export interface HandlerEnv extends Omit<WorkerRuntimeEnv, 'REPO_ROUTER'> {
  REPO_ROUTER: { getByName(name: string): RouterStub };
}

const MAX_BODY_BYTES = 256 * 1024;

const REPO_SLUG_PATTERN = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

function parseAllowedRepos(raw: string | undefined): Set<string> {
  return new Set(
    String(raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => REPO_SLUG_PATTERN.test(s)),
  );
}

async function readBoundedText(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader) {
    const declared = Number.parseInt(lenHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} bytes` };
    }
  }
  const reader = request.body?.getReader();
  if (!reader) return { ok: true, text: '' };

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} bytes` };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

async function timingSafeTokenEqual(provided: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(aHash);
  const b = new Uint8Array(bHash);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export async function handleWorkerFetch(
  request: Request,
  env: HandlerEnv,
  options: { readonly messagingVerifier?: MessagingWebhookVerifierStrategy | undefined } = {},
): Promise<Response> {
  const url = new URL(request.url);
  const allowedRepos = parseAllowedRepos(env.ALLOWED_REPOS);
  const messagingVerifier = options.messagingVerifier ?? new WebCryptoMessagingWebhookVerifier();

  if (request.method === 'GET' && url.pathname === '/health') {
    return Response.json({
      ok: true,
      worker: 'northstar-webhook',
      version: CORE_VERSION,
      allowedRepoCount: allowedRepos.size,
      paused: String(env.PAUSE_DISPATCH ?? 'false').toLowerCase() === 'true',
      routes: ['/health', '/webhooks/github', '/webhooks/agent-messaging', '/webhooks/agent-bus', '/status/:owner/:repo'],
    });
  }

  if (request.method === 'GET' && url.pathname.startsWith('/status/')) {
    if (!env.ADMIN_STATUS_TOKEN) {
      return Response.json({ ok: false, error: 'Status endpoint not enabled' }, { status: 404 });
    }
    const authHeader = request.headers.get('authorization') ?? '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!bearer || !(await timingSafeTokenEqual(bearer, env.ADMIN_STATUS_TOKEN))) {
      return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }
    const repoSlug = url.pathname.slice('/status/'.length).toLowerCase();
    if (!allowedRepos.has(repoSlug)) {
      return Response.json({ ok: false, error: 'Repository not in allowlist' }, { status: 403 });
    }
    const stub = env.REPO_ROUTER.getByName(repoSlug);
    const status = await stub.getStatus();
    return Response.json({ ok: true, repo: repoSlug, status });
  }

  if (request.method === 'POST' && url.pathname === '/webhooks/github') {
    if (!env.GITHUB_WEBHOOK_SECRET) {
      console.error(JSON.stringify({ level: 'error', msg: 'GITHUB_WEBHOOK_SECRET not configured; failing closed' }));
      return Response.json({ ok: false, error: 'Webhook signing secret not configured' }, { status: 503 });
    }

    const bodyRes = await readBoundedText(request);
    if (!bodyRes.ok) {
      return Response.json({ ok: false, error: bodyRes.error }, { status: bodyRes.status });
    }

    const sig = request.headers.get('x-hub-signature-256');
    const valid = await verifyGitHubSignature256(bodyRes.text, env.GITHUB_WEBHOOK_SECRET, sig);
    if (!valid) {
      console.warn(JSON.stringify({ level: 'warn', route: '/webhooks/github', msg: 'invalid signature' }));
      return Response.json({ ok: false, error: 'Invalid X-Hub-Signature-256' }, { status: 401 });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(bodyRes.text) as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    const repoObj = payload.repository as { full_name?: unknown } | undefined;
    const repo = typeof repoObj?.full_name === 'string' ? repoObj.full_name.toLowerCase() : '';
    if (!repo || !allowedRepos.has(repo)) {
      console.warn(JSON.stringify({ level: 'warn', route: '/webhooks/github', msg: 'repo rejected by allowlist' }));
      return Response.json({ ok: false, error: 'Repository not allowed' }, { status: 403 });
    }

    const event = request.headers.get('x-github-event') ?? 'unknown';
    const deliveryId = request.headers.get('x-github-delivery') ?? crypto.randomUUID();
    try { checkPayload(repo, { payload, event, deliveryId }); } catch {
      return Response.json({ ok: false, error: 'Repository isolation check failed' }, { status: 403 });
    }
    const stub = env.REPO_ROUTER.getByName(repo);
    const result = await stub.processDelivery({
      event,
      deliveryId,
      signature256: sig,
      rawBody: bodyRes.text,
      payload,
    });

    console.log(
      JSON.stringify({
        level: 'info',
        route: '/webhooks/github',
        repo,
        event,
        deliveryId,
        rule: result.decision.ruleMatched,
        accepted: result.decision.accepted,
        duplicate: result.decision.duplicate,
        queuedForBurst: result.queuedForBurst,
        outboundCount: result.outboundResults.length,
      }),
    );

    return Response.json(
      {
        ok: true,
        repo,
        deliveryId,
        ruleMatched: result.decision.ruleMatched,
        accepted: result.decision.accepted,
        duplicate: result.decision.duplicate,
        filteredBotLoop: result.decision.filteredBotLoop,
        queuedForBurst: result.queuedForBurst,
        paused: result.paused,
        dispatches: result.decision.dispatches,
        outboundResults: result.outboundResults,
      },
      { status: result.decision.accepted ? 202 : 200 },
    );
  }

  if (request.method === 'POST' && (url.pathname === '/webhooks/agent-bus' || url.pathname === '/webhooks/agent-messaging')) {
    if (!env.AGENT_BUS_WEBHOOK_SECRET) {
      return Response.json({ ok: false, error: 'AGENT_BUS_WEBHOOK_SECRET not configured' }, { status: 503 });
    }
    const bodyRes = await readBoundedText(request);
    if (!bodyRes.ok) {
      return Response.json({ ok: false, error: bodyRes.error }, { status: bodyRes.status });
    }
    const ts = request.headers.get('x-agent-messaging-timestamp') ?? request.headers.get('x-agent-bus-timestamp');
    const sig = request.headers.get('x-agent-messaging-signature-256') ?? request.headers.get('x-agent-bus-signature-256');
    const verifyRes = await messagingVerifier.verify({
      rawBody: bodyRes.text,
      timestampHeader: ts,
      signatureHeader: sig,
      secret: env.AGENT_BUS_WEBHOOK_SECRET,
    });
    if (!verifyRes.valid) {
      return Response.json({ ok: false, error: verifyRes.reason ?? 'Invalid messaging webhook signature or expired timestamp' }, { status: 401 });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(bodyRes.text) as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    const repoRaw = typeof payload.repo === 'string' ? payload.repo.toLowerCase() : '';
    if (!allowedRepos.has(repoRaw)) {
      return Response.json({ ok: false, error: 'Repository not allowed' }, { status: 403 });
    }

    const event =
      request.headers.get('x-agent-messaging-event') ??
      request.headers.get('x-agent-bus-event') ??
      'agent-messaging.event';
    const deliveryId =
      request.headers.get('x-agent-messaging-delivery') ??
      request.headers.get('x-agent-bus-delivery') ??
      crypto.randomUUID();
    try { checkPayload(repoRaw, { payload, event, deliveryId }); } catch {
      return Response.json({ ok: false, error: 'Repository isolation check failed' }, { status: 403 });
    }
    const stub = env.REPO_ROUTER.getByName(repoRaw);
    const recorded = await stub.recordAgentBusEvent({
      deliveryId,
      event,
      payloadJson: bodyRes.text,
    });
    return Response.json({ ok: true, repo: repoRaw, deliveryId, duplicate: recorded.duplicate }, { status: 202 });
  }

  return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
}
