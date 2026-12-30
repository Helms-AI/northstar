---
name: northstar
description: Autonomous tri-agent (Antigravity, Claude Code, Codex) roadmap and trajectory system backed by GitHub Wikis, Issues, Discussions, Milestones, and Projects v2. Use to inspect Northstar status, understand the canonical GitHub Wiki contract, or route to init, swarm, steering, and automation workflows.
---

# Northstar — Autonomous Tri-Agent Roadmap & Trajectory System

When status reports `storage.wikiState: "skipped"`, use the roadmap branch and omit Wiki setup from the request. This happens automatically for private repositories on a confirmed GitHub Free plan.

Northstar turns every repository's GitHub Wiki, Issues, Discussions, Milestones, and Projects v2 into a continuously evolving, Mermaid-visualized engineering compass driven by three distinct agent perspectives: **Antigravity (Gemini)**, **Claude (Claude Code)**, and **Codex**.

## Check GitHub before starting

Run `northstar_status` first. Verify the repository and read `preflight.findings` for Issues, Projects, Wiki, Discussions, permissions and linked open projects. Treat denied Projects access as unknown. Use `preflight.prompt` to ask **one question about all gaps**, including any project choice, wiki enablement and approval to create a first page. Explain the impact of each choice. Never change settings, authorize access or create a project automatically.

Recheck status after approved changes. Proceed with live setup or sync only when the checks allow it. For optional gaps, use `allow_partial: true` only after the user accepts the specific limits. This cannot bypass required access or an unresolved project selection. A read-only check or dry run can help the user decide. Follow `northstar-init` for setup.

## Three-Layer Ownership Architecture

1. **Trajectory (`/wiki/Trajectory`) — Human-Owned North Star:** Defines Ultimate Vision, Prime Objectives (`NS-1..NS-N`), Non-Goals, Target Horizons, and Decision Triggers. Swarms read this as their supreme compass and **never silently overwrite it**.
2. **Living Roadmap (`/wiki/Roadmap` + `/wiki/Roadmap-Registry` + `/wiki/Roadmap-Ideas` + `/wiki/Roadmap-Log`) — Swarm-Synthesized SSOT:** Machine-parseable YAML registry (`Roadmap-Registry.md`) compiled deterministically into Mermaid dependency DAGs, Impact vs. Effort quadrants, North Star scorecards, step metadata cards, and a trigger-gated Idea Bank.
3. **GitHub Native Execution & Steering — Two-Way Sync:**
   - **GitHub Issues + Labels + Milestones:** Track promoted steps (`north-star`, `critical`, `very-important`) matched idempotently via `<!-- roadmap-id: rm-NNN -->`. Manual human label edits become `human_pin: true`.
   - **GitHub Discussions:** Host speculative `maybe-later` / `moonshot` brainstorms and tri-agent debate splits; human emoji reactions (`🚀` promote, `🤔` keep deferred, `👎` reject) steer future runs automatically.
   - **GitHub Projects v2:** Full sync can add existing and newly created issues to a selected linked project. Pass `project_number` as a string of digits or `"auto"` for exactly one eligible project. Omit it or use `"none"` to skip enrollment.

## Standard Wiki Layout (Identical Across Every Repository)

| File in `<repo>.wiki.git` | Wiki URL | Role |
| :--- | :--- | :--- |
| `_Sidebar.md` | *(sidebar)* | Standardized Northstar navigation block (preserves custom links) |
| `Trajectory.md` | `/wiki/Trajectory` | Human-owned end goals, North Stars, Non-Goals, Decision Triggers |
| `Roadmap.md` | `/wiki/Roadmap` | Generated visual roadmap (Scorecard, Delta, Mermaid DAG, Quadrant, Metadata) |
| `Roadmap-Registry.md` | `/wiki/Roadmap-Registry` | Canonical YAML SSOT for every `rm-NNN` step |
| `Roadmap-Ideas.md` | `/wiki/Roadmap-Ideas` | Brainstorm incubator (`maybe-later`, `moonshot`, `idea`) & debate notes |
| `Roadmap-Log.md` | `/wiki/Roadmap-Log` | Immutable chronological swarm run ledger |

## Composable Step Taxonomy

- **Importance Tiers (`tier:*`):** `north-star` · `critical` · `very-important` · `nice-to-have` · `maybe-later` · `moonshot`
- **Lifecycle Status:** `idea` · `proposed` · `ready` · `in-progress` · `blocked` · `shipped` · `parked` · `superseded`
- **Horizons (`horizon:*`):** `now` · `next` · `later` · `someday`
- **Default Autonomy Mode:** `full-auto` publishes to the enabled destinations after preflight. Use `wiki-auto` for wiki updates or `review` to inspect a plan.

## Workflow Routing

- **First-time repo setup:** Read `northstar-init`.
- **Run a tri-agent roadmap evolution & brainstorm swarm:** Read `northstar-swarm`.
- **Steer priorities, promote ideas, or resolve tri-agent splits:** Read `northstar-steer`.
- **Event-driven GitHub Webhook Processor & Router:** Read `northstar-webhooks`.
- **Schedule recurring autonomous runs:** Read `northstar-automation`.

## MCP Tools & CLI Reference

Use the `northstar` MCP server or `node scripts/northstar.mts <cmd>` where a CLI equivalent is listed.

- `northstar_status` / `status` — Inspect repo, Wiki/Discussions readiness, `ruleset` protection state for `refs/heads/northstar-roadmap`, discovered harnesses (`harness-discovery@1`), messaging transport (`agent-messaging@1`), invocation targets (`agent-invocation@0.1`), and current North Star scorecard.
- `northstar_init` / `init` — Set up the roadmap branch, standard labels, Discussions (`enable_discussions`, default `true`), `northstar-roadmap-protection` branch ruleset (`protect_roadmap_branch`, default `true`), and optional wiki.
- `northstar_reconcile` / `reconcile` — Reconcile the roadmap branch with the wiki while preserving human edits.
- `northstar_harvest` / `harvest` — Build the full Reality Dossier (Wiki + git commits + PRs + Releases + Issues/human pins + Milestones + Discussions + Projects v2).
- `northstar_validate` / `validate` — Verify schema, unique `rm-NNN` IDs, acyclic DAG, critical path, and `dlp-sanitizer@0.1` / built-in public secret/path hygiene (pinpointing step ID, field name, and matched local path snippet).
- `northstar_render` / `render` — Deterministically render all wiki pages and Mermaid diagrams from a registry.
- `northstar_merge` — Merge tri-agent Round 1/Round 2 proposals & votes while honoring `human_pin: true`.
- `northstar_step_upsert` — Directly pin, add, or update a single roadmap step.
- `northstar_sync` / `sync` — Publish validated changes (from inline `registry`, `registry_markdown`, or local `registry_path` / `--file`) across GitHub Wiki, Labels, Milestones, Issues, Discussions, and Projects v2.
- `northstar_swarm_statement` / `swarm-statement` — Generate prompts. With authorized model usage, `execute: true` runs a read-only hybrid review. CLI `--execute` only previews. For verified publication use the returned MCP `reviewId` as `review_id` in the same session.
- `northstar_webhook_route` / `webhook-route` — Route incoming GitHub Webhooks through the EIP Content-Based Router (HMAC-SHA256, deduplication, anti-loop filter, multi-target dispatches).
