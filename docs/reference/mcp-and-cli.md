---
type: Reference
title: MCP Tools & CLI Reference
description: Complete reference for Northstar MCP server tools, subscribable resources, and Node 24 CLI commands.
status: stable
tags: [reference, mcp, cli, tools]
generated:
  by: northstar/0.4.2
  at: "2026-12-13T04:46:47Z"
stale_after: "2027-06-11T04:46:47Z"
---

# MCP Tools & CLI Reference

All tools run via the zero-dependency strict TypeScript MCP stdio server (`node scripts/northstar.mts mcp`) or directly via the CLI (`node scripts/northstar.mts <command>`).

## MCP Tools (`northstar_*`)

| Tool | CLI Equivalent | Purpose |
| :--- | :--- | :--- |
| `northstar_status` | `status [--wiki auto\|off]` | Read-only check of repo, `refs/heads/northstar-roadmap` canonical storage, Wiki projection status, Discussions, SPI-discovered harnesses/messaging/invocation (`harness-discovery@1`, `agent-messaging@1`, `agent-invocation@0.1`), and North Star scorecard |
| `northstar_init` | `init [--enable-wiki] [--open-wiki] [--wiki auto\|off] [--trajectory <path>] [--dry-run] [--no-push]` | Zero-click day-0 bootstrap of `refs/heads/northstar-roadmap`, legacy Wiki import, 15 standard labels, and optional Wiki projection |
| `northstar_reconcile` | `reconcile [--wiki auto\|off] [--dry-run] [--no-push]` | Idempotently reconcile `refs/heads/northstar-roadmap` ↔ GitHub Wiki (imports human `/wiki/Trajectory` edits and projects managed pages preserving `Home.md`) |
| `northstar_harvest` | `harvest [--limit <n>] [--wiki auto\|off]` | Collect full Reality Dossier including `storageRevision`, auto-imported human `Trajectory.md`, commits, PRs, Releases, Issues/human pins, Milestones, Discussions, and Projects v2 |
| `northstar_validate` | `validate --file <path>` | Execute Chain of Responsibility validation (schema, refs, acyclic DAG, critical path, `dlp-sanitizer@0.1` SPI / built-in hygiene) |
| `northstar_render` | `render --file <path>` | Deterministically compile `Roadmap.md` (Mermaid DAG + Quadrant + Scorecard), `Roadmap-Ideas.md`, `Roadmap-Log.md`, and `_Sidebar.md` |
| `northstar_merge` | *(MCP)* | EIP `ProposalAggregator` merging tri-agent Round 1/Round 2 proposals & votes while protecting `human_pin` |
| `northstar_step_upsert` | *(MCP)* | Pin, create, or update a single roadmap step (loading from canonical branch storage) and optionally sync immediately |
| `northstar_sync` | `sync --file <path> [--base-revision <sha>] [--wiki auto\|off] [--mode ...] [--dry-run] [--no-push]` | Optimistically concurrent canonical commit + Wiki projection + Labels, Milestones, idempotent Issues, Discussions, and Projects v2 (`full-auto` default) |
| `northstar_swarm_statement` | `swarm-statement` | Emit customized Antigravity `/swarm` statement and Claude/Codex/Antigravity Round 1–2 prompts |
| `northstar_webhook_route` | `webhook-route --event <e> --file <p>` | Route incoming GitHub Webhooks through the EIP Content-Based Router |
| *(SPI Provider)* | `spi-provider` / `spi-register` | Serve `context-provider@1` (`collect`, `spi.ping`) over NDJSON stdio and register provider descriptor in `$HARNESS_SPI_HOME` |

## Repository lookup failures

If Northstar cannot identify or access the repository, `northstar_status` returns `ok: false` with the lookup error. The CLI prints the JSON result and exits with code 1. Check the repository name and GitHub access before retrying.

## MCP Resources

- `northstar://templates/trajectory` — Starter `Trajectory.md` template
- `northstar://templates/swarm-statement` — Default `full-auto` hybrid `/swarm` statement
- `northstar://taxonomy/labels` — Standardized 15-label JSON catalog
- `northstar://architecture/webhook-rules` — Ordered EIP Webhook Router rule list

## Related Concepts

- [Northstar Overview](../getting-started/overview.md)
- [Universal GitHub Wiki & Storage Contract](../architecture/wiki-contract.md)
- [Event-Driven Webhook Router](../architecture/webhook-router.md)
- [Design Patterns & Strict TypeScript](../architecture/patterns.md)
