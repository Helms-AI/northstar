---
type: Specification
title: Universal GitHub Wiki & Storage Contract
description: Single-authority canonical storage on refs/heads/northstar-roadmap with automatic reconciled GitHub Wiki projection across every Northstar-enabled repository.
status: stable
tags: [architecture, github-wiki, trajectory, roadmap, storage]
generated:
  by: northstar/0.4.2
  at: "2026-12-13T04:46:47Z"
stale_after: "2027-06-11T04:46:47Z"
---

# Universal GitHub Wiki & Storage Contract

Northstar uses a **Single-Authority Storage + Reconciled Wiki Projection** model so every repository works on **day 0 with zero UI clicks** while still providing predictable `/wiki/Trajectory` and `/wiki/Roadmap` pages across your organization.

## Canonical Authority & Wiki Projection

1. **Canonical Source of Truth (`refs/heads/northstar-roadmap`):**
   - Orphan Git branch carrying `.northstar/store.json` (`{ "schema": 1, "repo": "<owner>/<name>" }`) and the 6 flat top-level Markdown files.
   - Created with zero clicks via Git plumbing and create-only compare-and-swap push (`--force-with-lease=refs/heads/northstar-roadmap:`).
   - Never modifies `main`, never triggers OKF 0.2 loose-doc checks, and works identically in headless CI and on private repositories without GitHub Wikis.
2. **Reconciled GitHub Wiki Projection (`/wiki/*`):**
   - Every Wiki publication commit embeds a `Northstar-Source: <branch-sha>` Git trailer so 3-way reconciliation survives crashes with zero external state files.
   - Issue and Discussion bodies automatically link to `blob/northstar-roadmap/<Page>.md` until the Wiki projection is confirmed current and conflict-free, then upgrade idempotently to `/wiki/<Page>`.

## Canonical Pages & Ownership Rules

Local renders and explicit `--wiki off` runs use relative `.md` links between generated pages. Wiki navigation uses page names without extensions. Northstar preserves custom sidebar links outside its managed block.

When a configured data scanner fails, Northstar blocks the write and identifies the unavailable provider if its ID is safe to display. Check that the provider starts and responds at its registered path, including through symlinks. Retry after restoring it. The diagnostic omits raw provider errors and scanned text.

| File | URL Path | Owner | Reconciliation Policy |
| :--- | :--- | :--- | :--- |
| `_Sidebar.md` | *(sidebar)* | Shared (`<!-- northstar:begin -->`) | Preserves custom human Wiki links outside managed markers |
| `Trajectory.md` | `/wiki/Trajectory` | **Human** | Unilateral human edits on `/wiki/Trajectory` auto-import byte-for-byte into `northstar-roadmap` (with `Northstar-Imported-Wiki` trailer); dual edits or deletions report an explicit conflict keeping both copies intact |
| `Roadmap.md` | `/wiki/Roadmap` | **Swarm** (generated) | North Star Scorecard, Delta, Mermaid DAG, Quadrant Matrix, Step Cards; manual Wiki edits report `drift` rather than silently overwriting |
| `Roadmap-Registry.md` | `/wiki/Roadmap-Registry` | **Swarm** (SSOT) | Canonical fenced `yaml` catalog of every `rm-NNN` step |
| `Roadmap-Ideas.md` | `/wiki/Roadmap-Ideas` | **Swarm + Human** | Trigger-gated `maybe-later` / `moonshot` parking lot, tri-agent debates, Trajectory proposals |
| `Roadmap-Log.md` | `/wiki/Roadmap-Log` | **Swarm** (append-only) | Immutable dated ledger of every autonomous run |
| `Home.md` & other pages | `/wiki/Home` | **Human** | Strictly outside Northstar's write set (preserved byte-for-byte) |

## Writing North Star objectives

Write one objective per line in `Trajectory.md`. A title can include a colon, as in `- **NS-1 — Delivery: regional rollout:** Reach three regions.` The title is `Delivery: regional rollout`. If you leave the outcome blank, Northstar keeps the next objective separate.

## Reading the run log

When a run omits its transport, `Roadmap-Log.md` shows `not recorded`. Check the [review verdict](../reference/taxonomy.md#readiness-and-review) on each step before attributing it to a swarm.

## Automating First-Page Wiki Projection

Because GitHub does not expose an API to materialize `<repo>.wiki.git` before the first page is saved:
- `northstar init` succeeds immediately on day 0 via `refs/heads/northstar-roadmap` and reports `nextAction: "create-first-page"` (or `enable-wiki` when `--enable-wiki` is needed).
- In interactive Antigravity sessions, `northstar-init` can open `/wiki`, save a neutral `Home` stub through your signed-in browser session (stopping at any login/2FA/CAPTCHA challenge), and immediately run `northstar reconcile`.
- For webhook-wired repos, saving `Home` fires a `gollum` event routed directly to `reconcile-wiki`.

## Related Concepts

- [Step Taxonomy & Labels](../reference/taxonomy.md)
- [Tri-Agent Swarm Protocol](tri-agent-swarm.md)
- [MCP Tools & CLI Reference](../reference/mcp-and-cli.md)
