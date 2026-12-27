import { repositoryRoom } from './repository-isolation.mts';
// Browser-Native / Cloudflare-Worker-Native Event-Driven Webhook Processor &
// Content-Based Router (EIP: Channel Adapter, Envelope Wrapper, Idempotent Receiver,
// Message Filter, Content-Based Router, Recipient List, Aggregator, Dead Letter Channel).
// Uses Web Standard crypto.subtle HMAC-SHA256 & Fetch Request/Response — zero Node imports.

import { createEnvelope, extractRoadmapIdFromBody, IdempotencyLedger } from './eip-orchestration.mts';
import type { DomainEventBus } from './event-bus.mts';
import { DeadLetterChannel } from './pipeline.mts';
import type {
  AutonomyMode,
  MessagingWebhookVerifierStrategy,
  MessagingWebhookVerifyInput,
  MessagingWebhookVerifyResult,
  NorthstarEnvelope,
} from './types.mts';

export type GitHubWebhookEventName =
  | 'gollum'
  | 'projects_v2_item'
  | 'sub_issues'
  | 'issues'
  | 'issue_comment'
  | 'pull_request'
  | 'release'
  | 'discussion'
  | 'discussion_comment'
  | 'ping'
  | string;

export const SUPPORTED_WEBHOOK_GITHUB_ACTIONS = [
  'reconcile-wiki',
  'harvest-roadmap',
  'sync-project-v2',
  'promote-step',
] as const;

export type WebhookGitHubAction = (typeof SUPPORTED_WEBHOOK_GITHUB_ACTIONS)[number];

export function isSupportedWebhookGitHubAction(value: unknown): value is WebhookGitHubAction {
  return typeof value === 'string' && (SUPPORTED_WEBHOOK_GITHUB_ACTIONS as readonly string[]).includes(value);
}

export const REPOSITORY_DISPATCH_EVENT_TYPE = 'northstar-webhook-event' as const;

export type WebhookRouteTarget =
  | 'tri-agent-swarm'
  | 'codex-reality-auditor'
  | 'claude-strategist'
  | 'github-fast-path-sync'
  | 'agent-bus-room'
  | 'antigravity-wakeup'
  | 'github-repository-dispatch'
  | 'debounce-aggregator'
  | 'dead-letter'
  | 'noop';

export interface IncomingWebhookRequest {
  readonly event: GitHubWebhookEventName;
  readonly deliveryId: string;
  readonly signature256?: string | null | undefined;
  readonly rawBody: string;
  readonly payload: Record<string, unknown>;
}

export interface WebhookDispatchAction {
  readonly target: WebhookRouteTarget;
  readonly priority: 'immediate' | 'normal' | 'batched';
  readonly autonomyMode: AutonomyMode;
  readonly repo: string;
  readonly reason: string;
  readonly stepId?: string | null | undefined;
  readonly focusPrompt?: string | undefined;
  readonly agentBusRoom?: string | undefined;
  readonly githubActions?: readonly WebhookGitHubAction[] | undefined;
}

export interface WebhookRoutingDecision {
  readonly ok: boolean;
  readonly accepted: boolean;
  readonly duplicate: boolean;
  readonly filteredBotLoop: boolean;
  readonly ruleMatched: string;
  readonly envelope: NorthstarEnvelope<{
    readonly event: GitHubWebhookEventName;
    readonly action: string | null;
    readonly repo: string;
    readonly actor: string;
  }>;
  readonly dispatches: readonly WebhookDispatchAction[];
}

export interface WebhookRuleStrategy {
  readonly name: string;
  matches(ctx: NormalizedWebhookContext): boolean;
  route(ctx: NormalizedWebhookContext): readonly WebhookDispatchAction[];
}

export interface NormalizedWebhookContext {
  readonly event: GitHubWebhookEventName;
  readonly action: string | null;
  readonly deliveryId: string;
  readonly repo: string;
  readonly repoShort: string;
  readonly actor: string;
  readonly isBotActor: boolean;
  readonly hasManagedMarker: boolean;
  readonly payload: Record<string, unknown>;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Browser / Cloudflare Worker / Node 24 native HMAC-SHA256 webhook signature verifier. */
export async function verifyGitHubSignature256(
  rawBody: string,
  secret: string,
  signatureHeader: string | null | undefined,
): Promise<boolean> {
  if (!secret || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const expected = `sha256=${toHex(sig)}`;
  return timingSafeEqualString(expected, signatureHeader.trim().toLowerCase());
}

/** Helper to sign test or outbound webhook payloads with Web Crypto HMAC-SHA256. */
export async function signGitHubSignature256(rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  return `sha256=${toHex(sig)}`;
}

/**
 * Browser / Cloudflare Worker / Node 24 native verifier for messaging webhook deliveries
 * (`sha256=HMAC(key, "<timestamp>.<body>")`) with replay-skew protection.
 */
export async function verifyMessagingWebhookSignature(
  rawBody: string,
  timestampHeader: string | null | undefined,
  signatureHeader: string | null | undefined,
  secret: string,
  options: { readonly maxSkewSeconds?: number | undefined; readonly nowEpochSeconds?: number | undefined } = {},
): Promise<boolean> {
  if (!secret || !signatureHeader || !signatureHeader.startsWith('sha256=') || !timestampHeader) {
    return false;
  }
  const tsStr = timestampHeader.trim();
  if (!/^\d+$/.test(tsStr)) return false;
  const tsSec = Number.parseInt(tsStr, 10);
  const maxSkew = options.maxSkewSeconds ?? 300;
  const nowSec = options.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsSec) > maxSkew) return false;

  const expected = await signMessagingWebhookSignature(rawBody, tsStr, secret);
  return timingSafeEqualString(expected, signatureHeader.trim().toLowerCase());
}

/** Helper to sign messaging webhook payloads for testing or bridge verification. */
export async function signMessagingWebhookSignature(
  rawBody: string,
  timestampSeconds: string,
  secret: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestampSeconds}.${rawBody}`));
  return `sha256=${toHex(sig)}`;
}

/** GoF Strategy: Web Crypto HMAC-SHA256 fallback verifier when no agent-messaging@1 SPI provider is present. */
export class WebCryptoMessagingWebhookVerifier implements MessagingWebhookVerifierStrategy {
  readonly name = 'builtin-webcrypto-hmac';

  async verify(input: MessagingWebhookVerifyInput): Promise<MessagingWebhookVerifyResult> {
    if (!input.secret) {
      return {
        valid: false,
        reason: 'Missing webhook signing secret',
        provider: this.name,
      };
    }
    const valid = await verifyMessagingWebhookSignature(
      input.rawBody,
      input.timestampHeader,
      input.signatureHeader,
      input.secret,
      {
        maxSkewSeconds: input.maxSkewSeconds,
        nowEpochSeconds: input.nowEpochSeconds,
      },
    );
    return {
      valid,
      reason: valid ? null : 'Invalid HMAC signature or expired timestamp',
      provider: this.name,
      verifiedAt: valid ? new Date().toISOString() : null,
    };
  }
}

/** Backward-compatible alias for verifyMessagingWebhookSignature. */
export async function verifyAgentBusWebhookSignature(
  rawBody: string,
  timestampHeader: string | null | undefined,
  signatureHeader: string | null | undefined,
  secret: string,
  options: { readonly maxSkewSeconds?: number | undefined; readonly nowEpochSeconds?: number | undefined } = {},
): Promise<boolean> {
  return verifyMessagingWebhookSignature(rawBody, timestampHeader, signatureHeader, secret, options);
}

/** Backward-compatible alias for signMessagingWebhookSignature. */
export async function signAgentBusWebhookSignature(
  rawBody: string,
  timestampSeconds: string,
  secret: string,
): Promise<string> {
  return signMessagingWebhookSignature(rawBody, timestampSeconds, secret);
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function extractContext(req: IncomingWebhookRequest): NormalizedWebhookContext {
  const payload = req.payload;
  const repoObj = asRecord(payload.repository);
  const senderObj = asRecord(payload.sender);
  const repo = typeof repoObj.full_name === 'string' ? repoObj.full_name : '';
  const repoShort = repo.split('/').pop() ?? 'repo';
  const actor = typeof senderObj.login === 'string' ? senderObj.login : 'unknown';
  const senderType = typeof senderObj.type === 'string' ? senderObj.type : '';
  const isBotActor = senderType === 'Bot' || actor.endsWith('[bot]') || actor === 'northstar-bot';

  const commentObj = asRecord(payload.comment);
  const commentBody = typeof commentObj.body === 'string' ? commentObj.body : '';
  const hasManagedMarker =
    (req.event === 'issue_comment' || req.event === 'discussion_comment') &&
    commentBody.includes('<!-- northstar:managed -->');

  return {
    event: req.event,
    action: typeof payload.action === 'string' ? payload.action : null,
    deliveryId: req.deliveryId,
    repo,
    repoShort,
    actor,
    isBotActor,
    hasManagedMarker,
    payload,
  };
}

// --- GoF Strategy Rules for Content-Based Webhook Routing ---

const TrajectoryWikiEditedRule: WebhookRuleStrategy = {
  name: 'wiki-trajectory-updated',
  matches(ctx) {
    if (ctx.event !== 'gollum') return false;
    const pages = Array.isArray(ctx.payload.pages) ? ctx.payload.pages : [];
    return pages.some((p) => {
      const rec = asRecord(p);
      const name = String(rec.page_name ?? rec.title ?? '').toLowerCase();
      return name === 'trajectory';
    });
  },
  route(ctx) {
    return [
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        githubActions: ['reconcile-wiki'],
        reason: `Reconcile human (${ctx.actor}) /wiki/Trajectory edit into canonical northstar-roadmap branch before re-alignment.`,
      },
      {
        target: 'agent-bus-room',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        agentBusRoom: repositoryRoom(ctx.repo),
        reason: `Human (${ctx.actor}) updated /wiki/Trajectory — alerting live peers.`,
      },
      {
        target: 'tri-agent-swarm',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        focusPrompt: `Trajectory.md was updated by ${ctx.actor}. Reconcile canonical branch import, re-align North Star objectives, verify Non-Goals, re-score priorities, and regenerate the Roadmap DAG.`,
        reason: 'Human North Star update requires full Claude + Codex + Antigravity re-alignment.',
      },
      {
        target: 'antigravity-wakeup',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        reason: 'Kickstart Antigravity coordinator for Trajectory update.',
      },
    ];
  },
};

const WikiPageReconcileRule: WebhookRuleStrategy = {
  name: 'wiki-page-reconcile',
  matches(ctx) {
    if (ctx.event !== 'gollum') return false;
    const pages = Array.isArray(ctx.payload.pages) ? ctx.payload.pages : [];
    return pages.length > 0;
  },
  route(ctx) {
    const pages = Array.isArray(ctx.payload.pages) ? ctx.payload.pages : [];
    const names = pages
      .map((p) => String(asRecord(p).page_name ?? asRecord(p).title ?? 'page'))
      .slice(0, 5)
      .join(', ');
    return [
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        githubActions: ['reconcile-wiki'],
        reason: `Wiki page event (${names}) by ${ctx.actor} — reconcile canonical northstar-roadmap projection into /wiki/*.`,
      },
    ];
  },
};

const PROJECT_V2_ITEM_ACTIONS = new Set([
  'edited',
  'created',
  'restored',
  'archived',
  'deleted',
  'converted',
]);

const ProjectItemUpdatedRule: WebhookRuleStrategy = {
  name: 'project-v2-item-updated',
  matches(ctx) {
    if (ctx.event !== 'projects_v2_item') return false;
    if (!ctx.action || !PROJECT_V2_ITEM_ACTIONS.has(ctx.action)) return false;
    const item = asRecord(ctx.payload.projects_v2_item);
    const contentType = typeof item.content_type === 'string' ? item.content_type : '';
    return contentType === '' || contentType === 'Issue';
  },
  route(ctx) {
    const changes = asRecord(ctx.payload.changes);
    const fieldValue = asRecord(changes.field_value);
    const fieldLabel = String(fieldValue.field_name ?? fieldValue.field_type ?? ctx.action ?? 'item');
    const issue = asRecord(ctx.payload.issue);
    const stepId = extractRoadmapIdFromBody(String(issue.body ?? ''));
    return [
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        githubActions: ['sync-project-v2'],
        reason: `Human (${ctx.actor}) updated Projects v2 item (${ctx.action ?? 'edited'}: ${fieldLabel}) — harvest board changes and reconcile fields.`,
      },
      {
        target: 'agent-bus-room',
        priority: 'normal',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        agentBusRoom: repositoryRoom(ctx.repo),
        reason: `Broadcast Projects v2 board update (${fieldLabel}) to subscribed peers.`,
      },
    ];
  },
};

const SUB_ISSUE_ACTIONS = new Set([
  'sub_issue_added',
  'sub_issue_removed',
  'parent_issue_added',
  'parent_issue_removed',
  'sub_issue_completed',
  'sub_issue_reopened',
]);

function isTrackedIssueRecord(issue: Record<string, unknown>): boolean {
  return (
    Boolean(extractRoadmapIdFromBody(String(issue.body ?? ''))) ||
    (Array.isArray(issue.labels) && issue.labels.some((l) => asRecord(l).name === 'roadmap:step'))
  );
}

const SubIssuesUpdatedRule: WebhookRuleStrategy = {
  name: 'sub-issue-hierarchy-updated',
  matches(ctx) {
    if (ctx.event !== 'sub_issues') return false;
    if (!ctx.action || !SUB_ISSUE_ACTIONS.has(ctx.action)) return false;
    const parentIssue = asRecord(ctx.payload.parent_issue);
    const subIssue = asRecord(ctx.payload.sub_issue);
    return isTrackedIssueRecord(parentIssue) || isTrackedIssueRecord(subIssue);
  },
  route(ctx) {
    const parentIssue = asRecord(ctx.payload.parent_issue);
    const subIssue = asRecord(ctx.payload.sub_issue);
    const stepId =
      extractRoadmapIdFromBody(String(subIssue.body ?? '')) ??
      extractRoadmapIdFromBody(String(parentIssue.body ?? ''));
    const dispatches: WebhookDispatchAction[] = [];
    if (ctx.action === 'sub_issue_completed') {
      dispatches.push({
        target: 'codex-reality-auditor',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        focusPrompt: `Sub-issue #${String(subIssue.number ?? '')} (${stepId ?? 'tracked step'}) completed under parent #${String(parentIssue.number ?? '')}. Verify exit_criteria against commits/PRs before marking shipped.`,
        reason: 'Completed sub-issue requires code-grounded exit criteria verification.',
      });
    }
    dispatches.push(
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        githubActions: ['harvest-roadmap'],
        reason: `Human (${ctx.actor}) triggered sub_issues "${ctx.action ?? 'updated'}" — refresh issue hierarchy and dependency facts.`,
      },
      {
        target: 'agent-bus-room',
        priority: 'normal',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        agentBusRoom: repositoryRoom(ctx.repo),
        reason: `Broadcast sub-issue hierarchy change (${ctx.action ?? 'updated'}) for ${stepId ?? 'issue'} to subscribed agents.`,
      },
    );
    return dispatches;
  },
};

const HumanPinLabelRule: WebhookRuleStrategy = {
  name: 'issue-human-pin-label-change',
  matches(ctx) {
    if (ctx.event !== 'issues' || (ctx.action !== 'labeled' && ctx.action !== 'unlabeled')) return false;
    const issue = asRecord(ctx.payload.issue);
    const label = asRecord(ctx.payload.label);
    const labelName = String(label.name ?? '');
    const isTracked = isTrackedIssueRecord(issue);
    return (
      isTracked &&
      (labelName.startsWith('tier:') || labelName.startsWith('horizon:') || labelName.startsWith('status:'))
    );
  },
  route(ctx) {
    const issue = asRecord(ctx.payload.issue);
    const stepId = extractRoadmapIdFromBody(String(issue.body ?? ''));
    const labelName = String(asRecord(ctx.payload.label).name ?? '');
    return [
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        githubActions: ['sync-project-v2'],
        reason: `Human (${ctx.actor}) changed label "${labelName}" on tracked roadmap issue — harvest human_pin and reconcile roadmap and board.`,
      },
      {
        target: 'agent-bus-room',
        priority: 'normal',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        agentBusRoom: repositoryRoom(ctx.repo),
        reason: `Broadcast human_pin update (${labelName}) for ${stepId ?? 'issue'} to subscribed agents.`,
      },
    ];
  },
};

const TrackedIssueClosedRule: WebhookRuleStrategy = {
  name: 'tracked-issue-closed-verify-shipped',
  matches(ctx) {
    if (ctx.event !== 'issues' || ctx.action !== 'closed') return false;
    const issue = asRecord(ctx.payload.issue);
    return Boolean(extractRoadmapIdFromBody(String(issue.body ?? '')));
  },
  route(ctx) {
    const issue = asRecord(ctx.payload.issue);
    const stepId = extractRoadmapIdFromBody(String(issue.body ?? ''));
    return [
      {
        target: 'codex-reality-auditor',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        focusPrompt: `Issue #${String(issue.number ?? '')} (${stepId}) was closed. Verify its exit_criteria against git commits/PRs, mark shipped if verified, and identify newly unblocked downstream steps.`,
        reason: 'Closed roadmap issue requires code-grounded exit criteria verification.',
      },
      {
        target: 'github-fast-path-sync',
        priority: 'normal',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        githubActions: ['harvest-roadmap'],
        reason: 'Refresh issue facts, blockers, and closing PR evidence after tracked issue closure.',
      },
    ];
  },
};

const MentionCommandRule: WebhookRuleStrategy = {
  name: 'comment-mention-northstar-command',
  matches(ctx) {
    if ((ctx.event !== 'issue_comment' && ctx.event !== 'discussion_comment') || ctx.action !== 'created') {
      return false;
    }
    const body = String(asRecord(ctx.payload.comment).body ?? '');
    return /@northstar\b/i.test(body);
  },
  route(ctx) {
    const body = String(asRecord(ctx.payload.comment).body ?? '');
    const issueOrDisc = asRecord(ctx.payload.issue ?? ctx.payload.discussion);
    const stepId = extractRoadmapIdFromBody(String(issueOrDisc.body ?? ''));
    const lower = body.toLowerCase();

    if (lower.includes('@northstar promote') && stepId) {
      return [
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: ctx.repo,
          stepId,
          githubActions: ['promote-step'],
          reason: `${ctx.actor} explicitly commanded "@northstar promote" for ${stepId}.`,
        },
      ];
    }
    if (lower.includes('@northstar audit')) {
      return [
        {
          target: 'codex-reality-auditor',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: ctx.repo,
          stepId,
          focusPrompt: `Direct @northstar audit request from ${ctx.actor}: ${body.slice(0, 300)}`,
          reason: `${ctx.actor} requested targeted Codex engineering/dependency audit.`,
        },
      ];
    }
    return [
      {
        target: 'tri-agent-swarm',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        focusPrompt: `Direct @northstar request from ${ctx.actor}: ${body.slice(0, 400)}`,
        reason: `${ctx.actor} invoked @northstar in comment — routing to full tri-agent swarm.`,
      },
      {
        target: 'antigravity-wakeup',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        reason: 'Wake Antigravity coordinator for @northstar mention command.',
      },
    ];
  },
};

const MergedPullRequestRule: WebhookRuleStrategy = {
  name: 'pull-request-merged-batch-evolve',
  matches(ctx) {
    if (ctx.event !== 'pull_request' || ctx.action !== 'closed') return false;
    const pr = asRecord(ctx.payload.pull_request);
    return pr.merged === true;
  },
  route(ctx) {
    const pr = asRecord(ctx.payload.pull_request);
    const prNum = String(pr.number ?? '');
    const prTitle = String(pr.title ?? '');
    return [
      {
        target: 'debounce-aggregator',
        priority: 'batched',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        focusPrompt: `PR #${prNum} ("${prTitle}") merged. Audit exit criteria, resurface maybe-later revisit triggers, and detect Trajectory Drift.`,
        reason: 'Coalesce merged PR bursts before triggering Codex audit + Roadmap evolution.',
      },
      {
        target: 'github-repository-dispatch',
        priority: 'batched',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        githubActions: ['harvest-roadmap'],
        reason: `Dispatch ${REPOSITORY_DISPATCH_EVENT_TYPE} workflow to refresh roadmap evidence when no local workstation agent is connected.`,
      },
    ];
  },
};

const ReleasePublishedRule: WebhookRuleStrategy = {
  name: 'release-published-horizon-swarm',
  matches(ctx) {
    return ctx.event === 'release' && ctx.action === 'published';
  },
  route(ctx) {
    const rel = asRecord(ctx.payload.release);
    const tag = String(rel.tag_name ?? 'new-release');
    return [
      {
        target: 'tri-agent-swarm',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        focusPrompt: `Release ${tag} published! Verify shipped horizon steps, evaluate maybe-later revisit triggers, and brainstorm the next horizon toward the North Stars.`,
        reason: `New release ${tag} is a major milestone boundary for roadmap evolution.`,
      },
      {
        target: 'agent-bus-room',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        agentBusRoom: repositoryRoom(ctx.repo),
        reason: `Notify live Claude/Codex/Antigravity peers of release ${tag}.`,
      },
      {
        target: 'antigravity-wakeup',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        reason: `Kickstart Antigravity post-release roadmap swarm for ${tag}.`,
      },
    ];
  },
};

const DiscussionActivityRule: WebhookRuleStrategy = {
  name: 'discussion-roadmap-activity',
  matches(ctx) {
    if (ctx.event !== 'discussion' && ctx.event !== 'discussion_comment') return false;
    const disc = asRecord(ctx.payload.discussion);
    return Boolean(extractRoadmapIdFromBody(String(disc.body ?? '')));
  },
  route(ctx) {
    const disc = asRecord(ctx.payload.discussion);
    const stepId = extractRoadmapIdFromBody(String(disc.body ?? ''));
    return [
      {
        target: 'claude-strategist',
        priority: 'normal',
        autonomyMode: 'full-auto',
        repo: ctx.repo,
        stepId,
        focusPrompt: `Human feedback arrived on Discussion #${String(disc.number ?? '')} for ${stepId}. Synthesize feedback and check whether to promote or refine.`,
        reason: 'Human brainstorm/debate feedback on tracked Northstar Discussion.',
      },
    ];
  },
};

/** Fixed ordered strategy table for Content-Based Webhook Routing. */
export const DEFAULT_WEBHOOK_RULES: readonly WebhookRuleStrategy[] = Object.freeze([
  TrajectoryWikiEditedRule,
  WikiPageReconcileRule,
  ProjectItemUpdatedRule,
  SubIssuesUpdatedRule,
  HumanPinLabelRule,
  TrackedIssueClosedRule,
  MentionCommandRule,
  ReleasePublishedRule,
  MergedPullRequestRule,
  DiscussionActivityRule,
]);

/** EIP Aggregator: coalesces bursty batched events per repo within a sliding window. */
export class WebhookBurstAggregator {
  readonly #buckets = new Map<string, { readonly sinceMs: number; readonly actions: WebhookDispatchAction[] }>();
  readonly #windowMs: number;

  constructor(windowMs = 5 * 60 * 1000) {
    this.#windowMs = windowMs;
  }

  enqueue(action: WebhookDispatchAction, nowMs = Date.now()): { readonly readyToFlush: boolean; readonly count: number } {
    const existing = this.#buckets.get(action.repo);
    if (!existing) {
      this.#buckets.set(action.repo, { sinceMs: nowMs, actions: [action] });
      return { readyToFlush: false, count: 1 };
    }
    existing.actions.push(action);
    return {
      readyToFlush: nowMs - existing.sinceMs >= this.#windowMs || existing.actions.length >= 5,
      count: existing.actions.length,
    };
  }

  flush(repo: string): readonly WebhookDispatchAction[] {
    const bucket = this.#buckets.get(repo);
    this.#buckets.delete(repo);
    return bucket ? bucket.actions : [];
  }
}

/**
 * EIP Content-Based Webhook Processor combining:
 * - Signature verification (Web Crypto HMAC-SHA256)
 * - Idempotent delivery deduplication (X-GitHub-Delivery)
 * - Anti-loop bot echo Message Filter
 * - Content-Based Rule Table Router -> Recipient List dispatches
 * - Dead Letter Channel for unauthorized/malformed deliveries
 */
export class WebhookProcessor {
  readonly #rules: readonly WebhookRuleStrategy[];
  readonly #dedupe: IdempotencyLedger;
  readonly #dlq: DeadLetterChannel;
  readonly #bus: DomainEventBus | undefined;
  readonly #secret: string | undefined;

  constructor(options: {
    readonly rules?: readonly WebhookRuleStrategy[] | undefined;
    readonly dedupe?: IdempotencyLedger | undefined;
    readonly dlq?: DeadLetterChannel | undefined;
    readonly bus?: DomainEventBus | undefined;
    readonly webhookSecret?: string | undefined;
  } = {}) {
    this.#rules = options.rules ?? DEFAULT_WEBHOOK_RULES;
    this.#dedupe = options.dedupe ?? new IdempotencyLedger(2000);
    this.#bus = options.bus;
    this.#dlq = options.dlq ?? new DeadLetterChannel(options.bus);
    this.#secret = options.webhookSecret;
  }

  async process(req: IncomingWebhookRequest): Promise<WebhookRoutingDecision> {
    const ctx = extractContext(req);
    const envelope = createEnvelope(
      ctx.isBotActor ? 'system' : 'human',
      `github-webhook:${ctx.event}`,
      { event: ctx.event, action: ctx.action, repo: ctx.repo, actor: ctx.actor },
      { correlationId: ctx.deliveryId },
    );

    // Stage 1: Fail-closed HMAC-SHA256 verification when a secret is configured
    if (this.#secret) {
      const valid = await verifyGitHubSignature256(req.rawBody, this.#secret, req.signature256);
      if (!valid) {
        this.#dlq.record('github-webhook', 'invalid-hmac-signature', `${ctx.event} (${ctx.deliveryId})`);
        return {
          ok: false,
          accepted: false,
          duplicate: false,
          filteredBotLoop: false,
          ruleMatched: 'signature-rejected',
          envelope,
          dispatches: [
            {
              target: 'dead-letter',
              priority: 'normal',
              autonomyMode: 'review',
              repo: ctx.repo,
              reason: 'Invalid X-Hub-Signature-256 header; rejected fail-closed.',
            },
          ],
        };
      }
    }

    if (!ctx.repo) {
      return { ok: false, accepted: false, duplicate: false, filteredBotLoop: false,
        ruleMatched: 'missing-repository', envelope, dispatches: [] };
    }
    // Stage 2: Idempotent Receiver deduplication
    if (!this.#dedupe.recordIfNew(ctx.repo.toLowerCase() + ':' + req.deliveryId)) {
      return {
        ok: true,
        accepted: false,
        duplicate: true,
        filteredBotLoop: false,
        ruleMatched: 'duplicate-delivery-ignored',
        envelope,
        dispatches: [],
      };
    }

    // Stage 3: Anti-loop Message Filter
    if (ctx.isBotActor || ctx.hasManagedMarker) {
      return {
        ok: true,
        accepted: false,
        duplicate: false,
        filteredBotLoop: true,
        ruleMatched: 'bot-loop-filtered',
        envelope,
        dispatches: [],
      };
    }

    // Stage 4: Content-Based Router rule evaluation
    for (const rule of this.#rules) {
      if (rule.matches(ctx)) {
        const dispatches = rule.route(ctx);
        this.#bus?.emit('pipeline:stage', {
          stage: `webhook:${rule.name}`,
          ok: true,
          detail: `${dispatches.length} dispatch(es)`,
        });
        return {
          ok: true,
          accepted: true,
          duplicate: false,
          filteredBotLoop: false,
          ruleMatched: rule.name,
          envelope,
          dispatches,
        };
      }
    }

    return {
      ok: true,
      accepted: false,
      duplicate: false,
      filteredBotLoop: false,
      ruleMatched: 'unmatched-noop',
      envelope,
      dispatches: [
        {
          target: 'noop',
          priority: 'normal',
          autonomyMode: 'review',
          repo: ctx.repo,
          reason: `Event "${ctx.event}" (action: ${ctx.action ?? 'none'}) did not match an active routing rule.`,
        },
      ],
    };
  }
}

/**
 * Browser / Cloudflare Worker Web-Standard Fetch handler adapter.
 * Deploy directly on Cloudflare Workers (`export default { fetch }`) with zero Node.js deps!
 */
export function createWebhookFetchHandler(options: {
  readonly webhookSecret?: string | undefined;
  readonly processor?: WebhookProcessor | undefined;
  readonly onDispatch?: (decision: WebhookRoutingDecision) => Promise<void> | void;
}): (request: Request) => Promise<Response> {
  const processor = options.processor ?? new WebhookProcessor({ webhookSecret: options.webhookSecret });

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'Method Not Allowed' }), {
        status: 405,
        headers: { 'content-type': 'application/json' },
      });
    }
    const event = request.headers.get('x-github-event') ?? 'unknown';
    const deliveryId = request.headers.get('x-github-delivery') ?? `local-${Date.now()}`;
    const signature256 = request.headers.get('x-hub-signature-256');
    const rawBody = await request.text();

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON payload' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }

    const decision = await processor.process({ event, deliveryId, signature256, rawBody, payload });
    if (!decision.ok) {
      return new Response(JSON.stringify(decision), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (decision.accepted && options.onDispatch) {
      await options.onDispatch(decision);
    }
    return new Response(JSON.stringify(decision), {
      status: decision.accepted ? 202 : 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}
