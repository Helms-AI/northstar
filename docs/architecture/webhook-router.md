---
type: Architecture
title: Event-Driven Webhook Router
description: Browser-native and Cloudflare-Worker-native Enterprise Integration Patterns Webhook Processor that routes GitHub events to fast-path sync, agent-bus rooms, and tri-agent swarms.
status: stable
tags: [architecture, webhooks, eip, cloudflare-workers, automation]
generated:
  by: northstar/0.5.7
  at: "2026-12-26T22:40:00Z"
stale_after: "2027-06-24T00:00:00Z"
---

# Event-Driven Webhook Router

`lib/core/webhook-router.mts` and the production Cloudflare Worker under `worker/` (`northstar-webhook`) extend Northstar from on-demand and scheduled runs into a **reactive, stateful event-driven architecture** powered by Web Standard `Request`, `Response`, `crypto.subtle`, and per-repository SQLite **Durable Objects** (`RepoRouterDO`).

## Production Worker Architecture (`worker/`)

- **Endpoints:**
  - `GET /health` — Readiness & allowlist count (never leaks secrets).
  - `POST /webhooks/github` — Bounded `256 KiB` body read, fail-closed `GITHUB_WEBHOOK_SECRET` check (`503`), Web Crypto HMAC-SHA256 verification (`401`), explicit validated `owner/repo` `ALLOWED_REPOS` allowlist (`403`; configure private repositories only via deployment secrets/env outside public `wrangler.jsonc`), per-repo `RepoRouterDO` RPC (`env.REPO_ROUTER.getByName(repo)`).
  - `POST /webhooks/agent-messaging` / `POST /webhooks/agent-bus` — Verifies `X-Agent-Messaging-Signature-256` (or `X-Agent-Bus-Signature-256`) + replay-skew window via `MessagingWebhookVerifierStrategy` (backed by `agent-messaging@1` `webhook-verify` in Node 24 or Web Crypto in Workers) and records verified bus events in `RepoRouterDO`.
  - `GET /status/:owner/:repo` — Constant-time bearer-token-protected per-repo delivery, burst queue, and DLQ counters.
- **SQLite Durable Object (`RepoRouterDO`):** Persists `deliveries` (cross-isolate `IdempotencyLedger` written **before** `202` ack), `burst_queue` (flushed via Durable Object `alarm()`), `dead_letters`, and `agent_bus_events`.
- **Recipient List Outbound Adapters (`worker/src/dispatchers.ts`):** Fault-isolated fan-out to `AgentBusIngressAdapter` (signed `X-Agent-Bus-Signature-256`) and `GitHubRepositoryDispatchAdapter` (`northstar-webhook-event`, handled by `.github/workflows/northstar-webhook-event.yml` -> `node scripts/northstar.mts webhook-execute`), with `PAUSE_DISPATCH` Control Bus kill-switch.

## Admission & Routing Pipeline

1. **HMAC-SHA256 Gate:** Constant-time Web Crypto verification of `X-Hub-Signature-256`; fails closed (`401`) and logs to `DeadLetterChannel`.
2. **Idempotent Receiver:** `IdempotencyLedger` deduplicates GitHub retries by `X-GitHub-Delivery`.
3. **Anti-Loop Message Filter:** Drops bot actors (`type: "Bot"`, `*[bot]`, `northstar-bot`) and `issue_comment` / `discussion_comment` bodies containing `<!-- northstar:managed -->` to guarantee zero feedback loops.
4. **Content-Based Router → Recipient List Dispatches:**
   - `gollum` (`Trajectory.md` edited) → `github-fast-path-sync` (`reconcile-wiki`) + `agent-bus-room` + `tri-agent-swarm` + `antigravity-wakeup`.
   - `gollum` (any other Wiki page, including first-page `Home` creation) → `github-fast-path-sync` (`reconcile-wiki`).
   - `projects_v2_item` (`edited`, `created`, `restored`, `archived`, `deleted`, `converted` for `Issue` items) → `github-fast-path-sync` (`sync-project-v2`) + `agent-bus-room`. Pure `reordered` events and `DraftIssue` items are ignored; payloads missing `repository.full_name` fail closed.
   - `sub_issues` (`sub_issue_added`, `sub_issue_removed`, `parent_issue_added`, `parent_issue_removed`, `sub_issue_completed`, `sub_issue_reopened` on tracked roadmap issues) → `github-fast-path-sync` (`harvest-roadmap`) + `agent-bus-room` (+ `codex-reality-auditor` on `sub_issue_completed`).
   - `issues` (`labeled`/`unlabeled` with `tier:*`/`horizon:*`/`status:*`) → `github-fast-path-sync` (`sync-project-v2`) + `agent-bus-room`.
   - `issues` (`closed`) → `codex-reality-auditor` (verify `exit_criteria`) + `github-fast-path-sync` (`harvest-roadmap`).
   - `issue_comment` / `discussion_comment` (`@northstar ...`) → `github-fast-path-sync` (`promote-step` when `stepId` is present), targeted `codex-reality-auditor`, or full `tri-agent-swarm` + `antigravity-wakeup`.
   - `release` (`published`) → post-release `tri-agent-swarm` + `agent-bus-room` + `antigravity-wakeup`.
   - `pull_request` (`closed` + `merged`) → `debounce-aggregator` (`WebhookBurstAggregator`) + `github-repository-dispatch` (`harvest-roadmap` via `northstar-webhook-event`).
   - `discussion` / `discussion_comment` on tracked `rm-NNN` threads → `claude-strategist`.

## Wired Runtime Actions (`lib/runtime/webhook-actions.mts`)

Every `githubActions` entry emitted by `DEFAULT_WEBHOOK_RULES` is constrained to the closed `WebhookGitHubAction` union and mapped exhaustively in `WEBHOOK_ACTION_HANDLERS`:

- `reconcile-wiki` → `runtime.reconcileWiki`
- `harvest-roadmap` → `runtime.harvest`
- `sync-project-v2` → `runtime.harvest` followed by `runtime.syncAllSurfaces`
- `promote-step` → `runtime.harvest`, sets `tier: "very-important"` and `human_pin: true` on `stepId`, then `runtime.syncAllSurfaces`

## Related Concepts

- [Tri-Agent Swarm Protocol](tri-agent-swarm.md)
- [Design Patterns & Strict TypeScript](patterns.md)
- [MCP Tools & CLI Reference](../reference/mcp-and-cli.md)
