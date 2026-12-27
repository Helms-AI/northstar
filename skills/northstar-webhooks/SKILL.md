---
name: northstar-webhooks
description: Configure and operate the Northstar Event-Driven Webhook Processor & Content-Based Router (Cloudflare Worker / Web-Standard Fetch handler) to automatically kickstart Antigravity, Claude Code, Codex, agent-bus rooms, or fast-path GitHub Wiki/Issue sync whenever GitHub events happen.
---

# Event-Driven Webhook Processor & Content-Based Router (`northstar-webhooks`)

Turn Northstar from scheduled/on-demand runs into a **reactive, event-driven architecture** using `lib/core/webhook-router.mts` — a browser-native / Cloudflare-Worker-native strict TypeScript processor built on **Enterprise Integration Patterns** (`enterpriseintegrationpatterns.com`).

Before a dispatched workflow writes to GitHub, run `northstar_status` using that workflow's identity. A webhook does not grant permission to change settings, create a project or accept missing access. If setup is incomplete, hold writes, ask about all gaps together and recheck after the user responds. Treat unavailable project data as unknown.

## Processing Pipeline (Chain of Responsibility)

1. **Web Crypto HMAC-SHA256 Gate:** Verifies `X-Hub-Signature-256` with `crypto.subtle` in constant time; fails closed (`401`) and records invalid attempts in `DeadLetterChannel`.
2. **Idempotent Receiver (`IdempotencyLedger`):** Deduplicates GitHub webhook retries by `X-GitHub-Delivery` UUID.
3. **Anti-Loop Message Filter:** Drops bot actors and `<!-- northstar:managed -->` echo comments to prevent infinite feedback loops.
4. **Content-Based Router (`DEFAULT_WEBHOOK_RULES`) → Recipient List Dispatches:**

| GitHub Event | Condition | Routed Targets & Actions |
| :--- | :--- | :--- |
| `gollum` | Human edits `/wiki/Trajectory` or other Wiki page | `github-fast-path-sync` (`reconcile-wiki`) + `agent-bus-room` + `tri-agent-swarm` + `antigravity-wakeup` (for Trajectory) |
| `projects_v2_item` | Human updates board status, field, or iteration on an `Issue` item | `github-fast-path-sync` (`sync-project-v2`) + `agent-bus-room` |
| `sub_issues` | Parent/child link or completion change on a tracked roadmap issue | `github-fast-path-sync` (`harvest-roadmap`) + `agent-bus-room` (+ `codex-reality-auditor` on `sub_issue_completed`) |
| `issues` (`labeled`/`unlabeled`) | Human changes `tier:*`, `horizon:*`, or `status:*` on tracked step | `github-fast-path-sync` (`sync-project-v2`) + `agent-bus-room` |
| `issues` (`closed`) | Tracked step issue closed | `codex-reality-auditor` (verify `exit_criteria` in commits) + `github-fast-path-sync` (`harvest-roadmap`) |
| `issue_comment` / `discussion_comment` | Mentions `@northstar` (`promote`, `audit`, or free-form) | `github-fast-path-sync` (`promote-step` when tracked), `codex-reality-auditor`, or full `tri-agent-swarm` + `antigravity-wakeup` |
| `release` (`published`) | New release published | `tri-agent-swarm` + `agent-bus-room` + `antigravity-wakeup` (horizon completion & next-horizon brainstorm) |
| `pull_request` (`closed` + `merged`) | PR merged to default branch | `debounce-aggregator` (coalesces noisy PR bursts) + `github-repository-dispatch` (`harvest-roadmap` via `northstar-webhook-event`) |
| `discussion` / `discussion_comment` | Activity on tracked `<!-- roadmap-id: rm-NNN -->` thread | `claude-strategist` (synthesizes human brainstorm feedback) |

## Testing & Simulation

Use the MCP tool `northstar_webhook_route` or CLI:

```bash
node scripts/northstar.mts webhook-route --event release --file payload.json
```

## Attaching to `agent-messaging@1` & Subprocess Bridges

Run the extension in the target checkout with `--spool auto` for a private queue in its Git metadata directory. Use the lowercase `roadmap-<owner>_<repo>` room. Reject mismatched identities and never forward shared queue contents.

Northstar dispatches outbound webhook room notifications (`dispatchWebhookDecisionViaSpi`) through the active `agent-messaging@1` SPI provider (`send`, `rooms`, `webhook-verify`) with zero hardcoded messaging daemon coupling, and also ships a `SubprocessExtension` worker (`SubprocessProtocolVersion = 1`) at `node scripts/northstar.mts extension` with crash-safe disk spooling (`ackInbound` / `nackInbound`).

For Cloudflare Worker and runtime interop with inbound messaging webhooks, `RouterHandler` supports standard `X-Agent-Messaging-*` headers on `/webhooks/agent-messaging` (alongside backward-compatible `X-Agent-Bus-*` headers on `/webhooks/agent-bus`) and accepts an injectable `MessagingWebhookVerifierStrategy` (backed by `agent-messaging@1` `webhook-verify` in Node 24 via `SpiMessagingWebhookVerifier`, or Web Crypto `WebCryptoMessagingWebhookVerifier` in Workers).

## Deploying as a Cloudflare Worker

Because `createWebhookFetchHandler` in `lib/core/webhook-router.mts` uses only Web Standard `Request`, `Response`, and `crypto.subtle` (zero `node:*` imports), mount it directly in any Cloudflare Worker:

```ts
import { createWebhookFetchHandler } from './lib/core/webhook-router.mts';

export default {
  async fetch(request: Request, env: { GITHUB_WEBHOOK_SECRET: string }): Promise<Response> {
    const handler = createWebhookFetchHandler({
      webhookSecret: env.GITHUB_WEBHOOK_SECRET,
      onDispatch: async (decision) => {
        // Fan out decision.dispatches to agent-bus webhook bridge,
        // Antigravity wakeup queue, or GitHub repository_dispatch.
      },
    });
    return handler(request);
  },
};
```
