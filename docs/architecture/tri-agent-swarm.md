---
type: Architecture
title: Tri-Agent Swarm Protocol
description: Four-round Scatter-Gather and Cross-Critique protocol coordinating Antigravity, Claude Code, and Codex with hybrid agent-bus and headless CLI transport.
status: stable
tags: [architecture, swarm, claude, codex, antigravity, agent-bus]
generated:
  by: northstar/0.5.3
  at: "2026-12-13T06:16:00Z"
stale_after: "2027-06-11T06:16:00Z"
---

# Tri-Agent Swarm Protocol

Northstar eliminates single-model blind spots by combining three distinct harnesses with complementary personas:

| Agent | Persona | Primary Mandate |
| :--- | :--- | :--- |
| **Antigravity (Gemini)** | Coordinator & Possibilities Explorer | Recon harvesting, divergent `moonshot`/`maybe-later` brainstorming, synergy discovery, deterministic DAG/Wiki synthesis, GitHub publishing |
| **Claude (Claude Code)** | Trajectory Architect & Product Visionary | North Star progress evaluation, emergent leverage unlocked by shipped PRs, `revisit_trigger` checks, Trajectory Drift detection |
| **Codex** | Engineering Reality & Dependency Auditor | Read-only codebase verification of `exit_criteria` before marking `shipped`, hidden technical dependencies, effort/risk realism, Non-Goal defense |

## Hybrid Transport (`PEER_MODE: hybrid`)

1. **Live `agent-messaging@1` Mode:** When active Claude Code or Codex sessions are connected via `agent-messaging@1` SPI (`peers`, `rooms`, `send`), Antigravity coordinates with them in a dedicated `roadmap-<owner>_<repo>` room without hardcoding any bus daemon.
2. **SPI Invocation & Headless CLI Fallback:** When running solo or via scheduled Antigravity `/automation`, `northstar-swarm` resolves harnesses via `harness-discovery@1` and invokes read-only peer turns via `agent-invocation@0.1` (`invoke-turn` / `fanout` / `list-sessions`), falling back to read-only CLI sessions (`claude -p --session-id <UUID>` / `codex exec -s read-only`) only when zero SPI invocation providers are registered.

## Before a run

Check `northstar_status` for the intended repository and project. Present the [preflight findings](../reference/mcp-and-cli.md#github-preflight) in one question covering all missing features, access and choices. Recheck after changes. If access to Projects is denied, the available projects are unknown. Keep unattended work in review until the user resolves new gaps or explicitly accepts optional limits.

## Four Rounds

1. **Round 0 (Recon):** `northstar_harvest` gathers Wiki files, git commits, PRs, Releases, Issues (reconciling human label pins), Milestones, Discussions + emoji reactions, and Projects v2.
2. **Round 1 (Scatter-Gather):** Independent parallel generation by Claude, Codex, and Antigravity with zero cross-visibility to prevent groupthink.
3. **Round 2 (Cross-Critique Debate):** Resumed sessions vote `ENDORSE`, `REFINE`, `DEFER_MAYBE_LATER`, `REJECT_NON_GOAL`, or `ESCALATE_TO_HUMAN`. Majority Non-Goal rejections route to `DeadLetterChannel`; genuine 2-vs-1 splits surface cleanly as `split-needs-human`.
4. **Round 3–4 (Merge, validate and sync)** — Merge proposals with `northstar_merge`, check dependencies and sensitive data with `northstar_validate`, then preview `northstar_sync` with `dry_run: true`. When publishing, pass the agreed project selector again to enroll eligible issues, including those created during this sync.

## Related Concepts

- [Universal Wiki Contract](wiki-contract.md)
- [Event-Driven Webhook Router](webhook-router.md)
- [Design Patterns & Strict TypeScript](patterns.md)
