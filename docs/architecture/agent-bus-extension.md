---
type: Architecture
title: Agent Bus Extension Integration
description: How Northstar attaches to agent-bus via the native SubprocessExtension (JSON-RPC 2.0 v1) and WebhookExtension interfaces without modifying agent-bus core.
status: stable
tags: [architecture, agent-bus, extensions, webhooks, nats]
generated:
  by: northstar/0.5.5
  at: "2026-12-13T20:20:00Z"
stale_after: "2027-06-11T20:20:00Z"
---

# Agent Bus Extension Integration

`agent-bus` enforces a strict **transport-only** boundary — roadmap logic, GitHub API calls, and task semantics must never be added to `agent-bus` core. Instead, Northstar plugs directly into `agent-bus`'s existing **Backbone Extension Framework** (`ExtensionHost`) via two zero-coupling contracts:

Launch a separate extension in each checkout. Join the lowercase `roadmap-<owner>_<repo>` room and include the repository slug in messaging webhooks. The packaged extension uses `--spool auto` to keep its queue in the checkout’s Git metadata directory, outside tracked files. Keep custom spool paths inside the checkout and exclude them from version control. Do not copy old shared queues into a checkout.

## 1. Installable GitHub Release Package (`extension.json` v1 + NATS JetStream)

Northstar packages `northstar-bridge` as a portable, SHA-256-verified GitHub Release extension bundle (`scripts/package-extension.mts` + `.github/workflows/release-extension.yml`):

- `northstar-bridge-v<version>.tar.gz` — flat portable archive (`scripts/northstar.mts`, `lib/core/*.mts`, `lib/runtime/*.mts`, `extension.json`, `package.json`, `LICENSE`, zero `node_modules`).
- `extension.json` — `schema_version: 1`, `protocol_version: 1`, runtime command/version check (`node >= 22.18.0`), default room/marker filters (`roadmap-*`, `NORTHSTAR-EVENT`, `NORTHSTAR-SWARM`, `DECISION`), and SHA-256 digests (`artifact.sha256`, `artifact.entrypoint_sha256`, `artifact.files_sha256`).
- `checksums.txt` — standard `sha256sum` manifest verified fail-closed on install.

Install directly into `agent-bus` (`v2.4.0+`) so the verified package persists in NATS JetStream KV (`ABEXT_REGISTRY_<ns>`) + Object Store (`ABEXT_BLOBS_<ns>`) and auto-loads on every `agent-bus` server start:

```bash
agent-bus extension install Helms-AI/northstar@v0.5.5 --enable
agent-bus extension health --json
```

### Manual Local Config (Pre-v2.4.0 Fallback)

For manual local registration in `~/.config/agent-bus/config.json`, use `agent-bus`'s **name-keyed `extensions` map** with a pinned `sha256` digest of `scripts/northstar.mts`:

```json
{
  "extensions": {
    "northstar-bridge": {
      "type": "subprocess",
      "mode": "bridge",
      "command": "node",
      "args": ["/path/to/northstar/scripts/northstar.mts", "extension", "--spool", "auto"],
      "sha256": "<sha256-of-scripts-northstar-mts>",
      "rooms": ["roadmap-*"],
      "markers": ["NORTHSTAR-EVENT", "NORTHSTAR-SWARM", "DECISION"],
      "env_vars": ["GH_TOKEN", "NORTHSTAR_EXTENSION_SPOOL"]
    }
  }
}
```

> [!NOTE]
> Passing `--spool <path>` (or `NORTHSTAR_EXTENSION_SPOOL`) enables crash-safe disk-backed inbound spooling: polled items remain in-flight on disk until `ackInbound` clears them, and `nackInbound` or restarts requeue unacknowledged deliveries cleanly.

**What `agent-bus` `ExtensionHost` gives Northstar automatically:**
- Durable per-extension NATS JetStream sequence checkpoints (`ABUS_<ns>`).
- Instant pause/resume kill switches (`agent-bus extension pause northstar-bridge`).
- Loop prevention via `via: ["northstar-bridge"]` headers and mandatory secret scrubbing.
- Automatic Dead-Letter Queue capture and replay (`agent-bus extension dlq replay northstar-bridge`).

## 2. Outbound `WebhookExtension` & `agent-messaging@1` Verification

When deploying Northstar's webhook router on Cloudflare Workers, `verifyMessagingWebhookSignature` (and backward-compatible `verifyAgentBusWebhookSignature`) in `lib/core/webhook-router.mts` verifies inbound deliveries (`X-Agent-Messaging-Signature-256` / `X-Agent-Bus-Signature-256` + timestamp replay-skew window) alongside GitHub's `X-Hub-Signature-256`, using Web Standard `crypto.subtle` with zero Node.js dependencies. In Node 24 runtime environments, `SpiMessagingWebhookVerifier` delegates to the active `agent-messaging@1` SPI provider (`webhook-verify`) first, and `dispatchWebhookDecisionViaSpi` routes outbound room dispatches through `agent-messaging@1` (`rooms` + `send`).

## Related Concepts

- [Event-Driven Webhook Router](webhook-router.md)
- [Tri-Agent Swarm Protocol](tri-agent-swarm.md)
- [Design Patterns & Strict TypeScript](patterns.md)
