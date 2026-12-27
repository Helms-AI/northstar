import { checkPayload } from '../../lib/core/repository-isolation.mts';
// GoF Strategy & EIP Recipient List outbound channel adapters for the
// Cloudflare Webhook Router Worker. Zero Node.js imports.

import {
  REPOSITORY_DISPATCH_EVENT_TYPE,
  signMessagingWebhookSignature,
  type WebhookDispatchAction,
  type WebhookRoutingDecision,
} from '../../lib/core/webhook-router.mts';

export interface OutboundDispatchResult {
  readonly channel: string;
  readonly ok: boolean;
  readonly status?: number | undefined;
  readonly detail?: string | undefined;
}

export interface OutboundDispatchPayload {
  readonly repo: string;
  readonly deliveryId: string;
  readonly ruleMatched: string;
  readonly dispatches: readonly WebhookDispatchAction[];
  readonly coalescedCount?: number | undefined;
}

/** GoF Strategy interface for pluggable outbound webhook dispatch targets. */
export interface OutboundDispatcherStrategy {
  readonly name: string;
  canHandle(payload: OutboundDispatchPayload): boolean;
  send(payload: OutboundDispatchPayload, fetchImpl?: typeof fetch): Promise<OutboundDispatchResult>;
}

/** EIP Channel Adapter: triggers GitHub Actions `repository_dispatch` for cloud failover / fast-path workflows. */
export class GitHubRepositoryDispatchAdapter implements OutboundDispatcherStrategy {
  readonly name = 'github-repository-dispatch';
  readonly #token: string | undefined;

  constructor(token: string | undefined) {
    this.#token = token;
  }

  canHandle(payload: OutboundDispatchPayload): boolean {
    if (!this.#token) return false;
    return payload.dispatches.some(
      (d) =>
        d.target === 'github-repository-dispatch' ||
        d.target === 'github-fast-path-sync' ||
        d.target === 'tri-agent-swarm' ||
        d.target === 'codex-reality-auditor' ||
        d.target === 'claude-strategist',
    );
  }

  async send(payload: OutboundDispatchPayload, fetchImpl: typeof fetch = fetch): Promise<OutboundDispatchResult> {
    if (!this.#token) {
      return { channel: this.name, ok: false, detail: 'GITHUB_DISPATCH_TOKEN not configured' };
    }
    const url = `https://api.github.com/repos/${payload.repo}/dispatches`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.#token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'northstar-webhook-worker/0.1.0',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({
        event_type: REPOSITORY_DISPATCH_EVENT_TYPE,
        client_payload: {
          delivery_id: payload.deliveryId,
          rule_matched: payload.ruleMatched,
          coalesced_count: payload.coalescedCount ?? 1,
          dispatches: payload.dispatches,
        },
      }),
    });
    return {
      channel: this.name,
      ok: response.ok,
      status: response.status,
      detail: response.ok ? 'dispatched' : await response.text().catch(() => 'github api error'),
    };
  }
}

/** EIP Channel Adapter: forwards signed Northstar envelopes to an `agent-messaging@1` HTTP ingress endpoint. */
export class AgentMessagingIngressAdapter implements OutboundDispatcherStrategy {
  readonly name = 'agent-bus-ingress';
  readonly #ingressUrl: string | undefined;
  readonly #secret: string | undefined;

  constructor(ingressUrl: string | undefined, secret: string | undefined) {
    this.#ingressUrl = ingressUrl;
    this.#secret = secret;
  }

  canHandle(payload: OutboundDispatchPayload): boolean {
    if (!this.#ingressUrl || !this.#secret) return false;
    return payload.dispatches.some(
      (d) => d.target === 'agent-bus-room' || d.target === 'tri-agent-swarm' || d.target === 'antigravity-wakeup',
    );
  }

  async send(payload: OutboundDispatchPayload, fetchImpl: typeof fetch = fetch): Promise<OutboundDispatchResult> {
    if (!this.#ingressUrl || !this.#secret) {
      return { channel: this.name, ok: false, detail: 'AGENT_BUS_INGRESS_URL or AGENT_BUS_WEBHOOK_SECRET not configured' };
    }
    const body = JSON.stringify({
      source: 'northstar-webhook-worker',
      repo: payload.repo,
      delivery_id: payload.deliveryId,
      rule_matched: payload.ruleMatched,
      coalesced_count: payload.coalescedCount ?? 1,
      dispatches: payload.dispatches,
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signMessagingWebhookSignature(body, ts, this.#secret);
    const response = await fetchImpl(this.#ingressUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-agent-messaging-event': 'northstar.webhook',
        'x-agent-messaging-delivery': payload.deliveryId,
        'x-agent-messaging-timestamp': ts,
        'x-agent-messaging-signature-256': sig,
        'x-agent-bus-event': 'northstar.webhook',
        'x-agent-bus-delivery': payload.deliveryId,
        'x-agent-bus-timestamp': ts,
        'x-agent-bus-signature-256': sig,
      },
      body,
    });
    return {
      channel: this.name,
      ok: response.ok,
      status: response.status,
      detail: response.ok ? 'forwarded' : await response.text().catch(() => 'agent-messaging ingress error'),
    };
  }
}

export { AgentMessagingIngressAdapter as AgentBusIngressAdapter };

/** EIP Recipient List dispatcher executing all matching outbound adapters with fault isolation. */
export class RecipientListDispatcher {
  readonly #strategies: readonly OutboundDispatcherStrategy[];

  constructor(strategies: readonly OutboundDispatcherStrategy[]) {
    this.#strategies = strategies;
  }

  async fanOut(
    payload: OutboundDispatchPayload,
    fetchImpl: typeof fetch = fetch,
  ): Promise<OutboundDispatchResult[]> {
    checkPayload(payload.repo, payload);
    const results: OutboundDispatchResult[] = [];
    for (const strategy of this.#strategies) {
      if (!strategy.canHandle(payload)) continue;
      try {
        results.push(await strategy.send(payload, fetchImpl));
      } catch (err) {
        results.push({
          channel: strategy.name,
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }
}

export function payloadFromDecision(repo: string, decision: WebhookRoutingDecision): OutboundDispatchPayload {
  return {
    repo,
    deliveryId: decision.envelope.correlationId,
    ruleMatched: decision.ruleMatched,
    dispatches: decision.dispatches,
  };
}
