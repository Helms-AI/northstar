---
type: Overview
title: Northstar Overview
description: Autonomous tri-agent (Antigravity, Claude Code, Codex) roadmap, trajectory, and event-driven webhook routing system backed by GitHub Wikis, Issues, Discussions, Milestones, and Projects v2.
status: stable
tags: [overview, northstar, roadmap, okf]
generated:
  by: northstar/0.5.0
  at: "2026-12-13T05:06:00Z"
stale_after: "2027-06-11T05:06:00Z"
---

# Northstar Overview

**Northstar** is a multi-harness plugin for **Google Antigravity**, **Claude Code**, and **OpenAI Codex** that turns every repository's GitHub Wiki, Issues, Discussions, Milestones, and Projects v2 into a continuously evolving, Mermaid-visualized engineering roadmap driven by a human-authored **Trajectory**.

## Check GitHub access first

Run a read-only check before setting up a repository or publishing its roadmap.

```bash
node scripts/northstar.mts status
```

Review the [preflight findings](../reference/mcp-and-cli.md#github-preflight) together. Pick the project that should receive roadmap issues, if any. Recheck after changing access or settings. You can preview setup without writing to GitHub.

```bash
node scripts/northstar.mts init --dry-run
```

## Three-Layer Compass

1. **Trajectory (`/wiki/Trajectory`) — Human-Owned North Star:** Captures Ultimate Vision, Prime Objectives (`NS-1..NS-N`), Non-Goals, Target Horizons, and Decision Triggers. Autonomous runs never overwrite your Trajectory silently.
2. **Living Roadmap (`/wiki/Roadmap` + `/wiki/Roadmap-Registry`) — Deterministic SSOT:** A strict YAML catalog compiled deterministically into Mermaid dependency DAGs, critical-path overlays, Impact vs. Effort quadrants, North Star scorecards, and a trigger-gated Idea Bank.
3. **Two-Way GitHub Sync & Event-Driven Webhooks:** Synchronizes promoted steps to Issues, Labels, Milestones, Discussions, and Projects v2 while reacting instantly to GitHub Webhooks via an Enterprise Integration Patterns Content-Based Router.

## Explore the Architecture

- [Installation](installation.md) — Install Northstar in Claude Code, Codex, and Antigravity
- [Universal Wiki Contract](../architecture/wiki-contract.md) — Standard 6-file layout across every repository wiki
- [Tri-Agent Swarm Protocol](../architecture/tri-agent-swarm.md) — 4-round Scatter-Gather & Cross-Critique across Claude, Codex, and Antigravity
- [Event-Driven Webhook Router](../architecture/webhook-router.md) — Web-Crypto HMAC verification, anti-loop filtering, and multi-target agent kickstarts
- [Design Patterns & Strict TypeScript](../architecture/patterns.md) — Browser-native core, GoF, EIP, and Atomic Design architecture
- [Step Taxonomy & Labels](../reference/taxonomy.md) — `north-star`, `critical`, `very-important`, `maybe-later`, `moonshot`, and `human_pin`
- [MCP Tools & CLI Reference](../reference/mcp-and-cli.md) — All 11 `northstar_*` MCP tools and Node 24 CLI commands
