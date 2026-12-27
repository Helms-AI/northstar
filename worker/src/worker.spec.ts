import { describe, expect, it } from 'vitest';
import {
  REPOSITORY_DISPATCH_EVENT_TYPE,
  SUPPORTED_WEBHOOK_GITHUB_ACTIONS,
  signAgentBusWebhookSignature,
  signGitHubSignature256,
} from '../../lib/core/webhook-router.mts';
import {
  AgentBusIngressAdapter,
  GitHubRepositoryDispatchAdapter,
  RecipientListDispatcher,
} from './dispatchers.ts';
import { handleWorkerFetch, type HandlerEnv } from './router-handler.ts';
import type { DurableProcessResult, DurableRepoStatus } from './repo-router-do.ts';
import { WebhookProcessor, type IncomingWebhookRequest } from '../../lib/core/webhook-router.mts';

/** In-memory DurableObjectNamespace test double exercising handleWorkerFetch end-to-end. */
function createMockEnv(overrides: Partial<HandlerEnv> = {}): HandlerEnv {
  const seenDeliveries = new Set<string>();
  const busDeliveries = new Set<string>();
  const processor = new WebhookProcessor();

  const stub = {
    async processDelivery(req: IncomingWebhookRequest): Promise<DurableProcessResult> {
      if (seenDeliveries.has(req.deliveryId)) {
        const probe = await processor.process({ ...req, deliveryId: `${req.deliveryId}:probe` });
        return {
          decision: { ...probe, accepted: false, duplicate: true, ruleMatched: 'duplicate-delivery-ignored', dispatches: [] },
          persisted: true,
          queuedForBurst: false,
          paused: false,
          outboundResults: [],
        };
      }
      const decision = await processor.process(req);
      seenDeliveries.add(req.deliveryId);
      const queuedForBurst = decision.dispatches.some((d) => d.target === 'debounce-aggregator');
      return { decision, persisted: true, queuedForBurst, paused: false, outboundResults: [] };
    },
    async recordAgentBusEvent(input: { deliveryId: string }) {
      if (busDeliveries.has(input.deliveryId)) return { ok: true as const, duplicate: true };
      busDeliveries.add(input.deliveryId);
      return { ok: true as const, duplicate: false };
    },
    async getStatus(): Promise<DurableRepoStatus> {
      return {
        deliveryCount: seenDeliveries.size,
        pendingBurstCount: 0,
        deadLetterCount: 0,
        agentBusEventCount: busDeliveries.size,
        paused: false,
      };
    },
  };

  return {
    ALLOWED_REPOS: 'acme/widget,beta/widget',
    BURST_WINDOW_MS: '300000',
    PAUSE_DISPATCH: 'false',
    GITHUB_WEBHOOK_SECRET: 'gh-test-secret',
    AGENT_BUS_WEBHOOK_SECRET: 'bus-test-secret',
    ADMIN_STATUS_TOKEN: 'admin-token-xyz',
    REPO_ROUTER: {
      getByName: () => stub,
    },
    ...overrides,
  };
}

describe('Northstar Cloudflare Webhook Router Worker', () => {
  it('serves /health cleanly without exposing secrets', async () => {
    const res = await handleWorkerFetch(new Request('https://webhook.northstar.helms.ai/health'), createMockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; worker: string; allowedRepoCount: number };
    expect(body.ok).toBe(true);
    expect(body.worker).toBe('northstar-webhook');
    expect(body.allowedRepoCount).toBe(2);
    expect(JSON.stringify(body)).not.toContain('gh-test-secret');
  });

  it('fails closed (503) when GITHUB_WEBHOOK_SECRET is missing and rejects bad signatures (401) & unapproved repos (403)', async () => {
    const payload = JSON.stringify({
      action: 'published',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'fixture-user', type: 'User' },
      release: { tag_name: 'v0.2.0' },
    });

    const noSecret = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', { method: 'POST', body: payload }),
      createMockEnv({ GITHUB_WEBHOOK_SECRET: undefined }),
    );
    expect(noSecret.status).toBe(503);

    const badSig = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: { 'x-github-event': 'release', 'x-hub-signature-256': 'sha256=deadbeef' },
        body: payload,
      }),
      createMockEnv(),
    );
    expect(badSig.status).toBe(401);

    const evilPayload = JSON.stringify({
      action: 'published',
      repository: { full_name: 'stranger/unapproved-repo' },
      sender: { login: 'stranger', type: 'User' },
      release: { tag_name: 'v1.0.0' },
    });
    const evilSig = await signGitHubSignature256(evilPayload, 'gh-test-secret');
    const forbidden = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: { 'x-github-event': 'release', 'x-hub-signature-256': evilSig },
        body: evilPayload,
      }),
      createMockEnv(),
    );
    expect(forbidden.status).toBe(403);
  });

  it('accepts signed GitHub webhooks, deduplicates retries, and verifies /webhooks/agent-bus signatures', async () => {
    const env = createMockEnv();
    const payload = JSON.stringify({
      action: 'published',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'fixture-user', type: 'User' },
      release: { tag_name: 'v0.2.0' },
    });
    const sig = await signGitHubSignature256(payload, 'gh-test-secret');

    const first = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'release',
          'x-github-delivery': 'del-100',
          'x-hub-signature-256': sig,
        },
        body: payload,
      }),
      env,
    );
    expect(first.status).toBe(202);
    const firstJson = (await first.json()) as { ruleMatched: string; accepted: boolean };
    expect(firstJson.accepted).toBe(true);
    expect(firstJson.ruleMatched).toBe('release-published-horizon-swarm');

    const retry = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'release',
          'x-github-delivery': 'del-100',
          'x-hub-signature-256': sig,
        },
        body: payload,
      }),
      env,
    );
    expect(retry.status).toBe(200);
    const retryJson = (await retry.json()) as { duplicate: boolean };
    expect(retryJson.duplicate).toBe(true);

    // Verified agent-bus WebhookExtension delivery
    const busBody = JSON.stringify({ repo: 'acme/widget', room: 'roadmap-acme_widget', kind: 'post' });
    const ts = String(Math.floor(Date.now() / 1000));
    const busSig = await signAgentBusWebhookSignature(busBody, ts, 'bus-test-secret');
    const busRes = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/agent-bus', {
        method: 'POST',
        headers: {
          'x-agent-bus-event': 'post',
          'x-agent-bus-delivery': 'bus-1',
          'x-agent-bus-timestamp': ts,
          'x-agent-bus-signature-256': busSig,
        },
        body: busBody,
      }),
      env,
    );
    expect(busRes.status).toBe(202);

    // Authenticated status endpoint reports DO counters
    const statusRes = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/status/acme/widget', {
        headers: { authorization: 'Bearer admin-token-xyz' },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { status: DurableRepoStatus };
    expect(statusJson.status.deliveryCount).toBe(1);
    expect(statusJson.status.agentBusEventCount).toBe(1);
  });

  it('rejects signed messages with missing or mixed repository routing', async () => {
    const env = createMockEnv({ ALLOWED_REPOS: 'acme/widget,beta/widget' });
    for (const message of [{}, { repo: 'acme/widget', room: 'roadmap-beta_widget' },
      { repo: 'beta/widget', dispatches: [{ repo: 'acme/widget' }] }]) {
      const body = JSON.stringify(message);
      const ts = String(Math.floor(Date.now() / 1000));
      const signature = await signAgentBusWebhookSignature(body, ts, 'bus-test-secret');
      const result = await handleWorkerFetch(new Request('https://example.com/webhooks/agent-bus', {
        method: 'POST', headers: { 'x-agent-bus-timestamp': ts, 'x-agent-bus-signature-256': signature }, body,
      }), env);
      expect(result.status).toBe(403);
    }
  });

  it('supports /webhooks/agent-messaging with X-Agent-Messaging-* headers and injected SPI verifier', async () => {
    const env = createMockEnv();
    const msgBody = JSON.stringify({ repo: 'acme/widget', room: 'roadmap-acme_widget', kind: 'message.received' });
    const res = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/agent-messaging', {
        method: 'POST',
        headers: {
          'x-agent-messaging-event': 'message.received',
          'x-agent-messaging-delivery': 'msg-spi-1',
          'x-agent-messaging-timestamp': '1765400000',
          'x-agent-messaging-signature-256': 'sha256=spi-trusted',
        },
        body: msgBody,
      }),
      env,
      {
        messagingVerifier: {
          name: 'mock-spi-verifier',
          async verify(input) {
            return {
              valid: input.signatureHeader === 'sha256=spi-trusted',
              provider: 'mock-spi-verifier',
            };
          },
        },
      },
    );
    expect(res.status).toBe(202);
  });

  it('fans out via RecipientListDispatcher with per-target fault isolation', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('agent-bus.example')) {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response(null, { status: 204 });
    };

    const dispatcher = new RecipientListDispatcher([
      new AgentBusIngressAdapter('https://agent-bus.example/ingress', 'bus-secret'),
      new GitHubRepositoryDispatchAdapter('gh-token'),
    ]);

    const results = await dispatcher.fanOut(
      {
        repo: 'acme/widget',
        deliveryId: 'del-fanout-1',
        ruleMatched: 'release-published-horizon-swarm',
        dispatches: [
          {
            target: 'tri-agent-swarm',
            priority: 'immediate',
            autonomyMode: 'full-auto',
            repo: 'acme/widget',
            reason: 'Release published',
          },
        ],
      },
      mockFetch,
    );

    expect(calls.length).toBe(2);
    expect(results.find((r) => r.channel === 'agent-bus-ingress')?.ok).toBe(false);
    expect(results.find((r) => r.channel === 'github-repository-dispatch')?.ok).toBe(true);
  });

  it('routes signed projects_v2_item and sub_issues webhooks, deduplicates retries, and filters bot loops', async () => {
    const env = createMockEnv();

    const projectPayload = JSON.stringify({
      action: 'edited',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'alice', type: 'User' },
      projects_v2_item: { node_id: 'PVTI_1', content_type: 'Issue' },
      changes: { field_value: { field_name: 'Status', field_type: 'single_select' } },
    });
    const projectSig = await signGitHubSignature256(projectPayload, 'gh-test-secret');
    const projectRes = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'projects_v2_item',
          'x-github-delivery': 'pv2-worker-1',
          'x-hub-signature-256': projectSig,
        },
        body: projectPayload,
      }),
      env,
    );
    expect(projectRes.status).toBe(202);
    const projectJson = (await projectRes.json()) as {
      ruleMatched: string;
      dispatches: Array<{ target: string; githubActions?: string[] }>;
    };
    expect(projectJson.ruleMatched).toBe('project-v2-item-updated');
    expect(projectJson.dispatches.find((d) => d.target === 'github-fast-path-sync')?.githubActions).toEqual(['sync-project-v2']);

    const projectDup = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'projects_v2_item',
          'x-github-delivery': 'pv2-worker-1',
          'x-hub-signature-256': projectSig,
        },
        body: projectPayload,
      }),
      env,
    );
    expect(projectDup.status).toBe(200);
    expect(((await projectDup.json()) as { duplicate: boolean }).duplicate).toBe(true);

    const subPayload = JSON.stringify({
      action: 'sub_issue_added',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'alice', type: 'User' },
      parent_issue: { number: 15, body: '<!-- roadmap-id: rm-015 -->' },
      sub_issue: { number: 23, body: '<!-- roadmap-id: rm-023 -->' },
    });
    const subSig = await signGitHubSignature256(subPayload, 'gh-test-secret');
    const subRes = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'sub_issues',
          'x-github-delivery': 'sub-worker-1',
          'x-hub-signature-256': subSig,
        },
        body: subPayload,
      }),
      env,
    );
    expect(subRes.status).toBe(202);
    const subJson = (await subRes.json()) as {
      ruleMatched: string;
      dispatches: Array<{ target: string; githubActions?: string[] }>;
    };
    expect(subJson.ruleMatched).toBe('sub-issue-hierarchy-updated');
    expect(subJson.dispatches.find((d) => d.target === 'github-fast-path-sync')?.githubActions).toEqual(['harvest-roadmap']);

    // Bot-authored sub_issues event is filtered by anti-loop
    const botSubPayload = JSON.stringify({
      action: 'sub_issue_added',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'github-actions[bot]', type: 'Bot' },
      parent_issue: { number: 15, body: '<!-- roadmap-id: rm-015 -->' },
      sub_issue: { number: 23, body: '<!-- roadmap-id: rm-023 -->' },
    });
    const botSubSig = await signGitHubSignature256(botSubPayload, 'gh-test-secret');
    const botSubRes = await handleWorkerFetch(
      new Request('https://webhook.northstar.helms.ai/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'sub_issues',
          'x-github-delivery': 'sub-worker-bot-1',
          'x-hub-signature-256': botSubSig,
        },
        body: botSubPayload,
      }),
      env,
    );
    expect(botSubRes.status).toBe(200);
    expect(((await botSubRes.json()) as { filteredBotLoop: boolean }).filteredBotLoop).toBe(true);
  });

  it('ignores malformed allowlist entries and emits only wired repository_dispatch payloads', async () => {
    const env = createMockEnv({ ALLOWED_REPOS: '*, invalid-slug, acme/widget, acme/widget/extra' });
    const health = await handleWorkerFetch(new Request('https://webhook.northstar.helms.ai/health'), env);
    const healthJson = (await health.json()) as { allowedRepoCount: number };
    expect(healthJson.allowedRepoCount).toBe(1);

    let sentBody = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      sentBody = String(init?.body ?? '');
      return new Response(null, { status: 204 });
    };
    const adapter = new GitHubRepositoryDispatchAdapter('gh-token');
    const payload = {
      repo: 'acme/widget',
      deliveryId: 'del-dispatch-1',
      ruleMatched: 'project-v2-item-updated',
      dispatches: [
        {
          target: 'github-fast-path-sync' as const,
          priority: 'immediate' as const,
          autonomyMode: 'full-auto' as const,
          repo: 'acme/widget',
          githubActions: ['sync-project-v2' as const],
          reason: 'Board field updated',
        },
      ],
    };
    expect(adapter.canHandle(payload)).toBe(true);
    const res = await adapter.send(payload, mockFetch);
    expect(res.ok).toBe(true);
    const parsed = JSON.parse(sentBody) as {
      event_type: string;
      client_payload: { dispatches: Array<{ githubActions?: string[] }> };
    };
    expect(parsed.event_type).toBe(REPOSITORY_DISPATCH_EVENT_TYPE);
    for (const action of parsed.client_payload.dispatches[0]?.githubActions ?? []) {
      expect(SUPPORTED_WEBHOOK_GITHUB_ACTIONS).toContain(action);
    }
  });
});
