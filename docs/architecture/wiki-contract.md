---
type: Specification
title: Universal GitHub Wiki & Storage Contract
description: Single-authority canonical storage on refs/heads/northstar-roadmap with automatic reconciled GitHub Wiki projection across every Northstar-enabled repository.
status: stable
tags: [architecture, github-wiki, trajectory, roadmap, storage]
generated:
  by: northstar/0.6.0
  at: "2026-12-30T20:15:00Z"
stale_after: "2027-06-28T20:15:00Z"
---

# Universal GitHub Wiki & Storage Contract

Northstar stores the roadmap on a dedicated branch. A GitHub wiki can mirror that branch. Run the [GitHub preflight](../reference/mcp-and-cli.md#github-preflight) before setup to see which features and permissions are available.

## Repository ownership

Northstar checks the literal branch and Wiki URLs locally with Git before network access. It stops if Git changes a fetch URL or a push-only rewrite matches the target, including in the bare cache. These checks leave configured remotes untouched.

The roadmap branch and Wiki use separate caches keyed by the full repository identity. Northstar verifies branch ownership before reconciliation and checks managed pages, registry identity, trajectory references and commit metadata before publication. On an isolation error, correct the offending input in its original workspace. Keep unrelated material out of diagnostics.

## Canonical Authority & Wiki Projection

1. **Canonical Source of Truth (`refs/heads/northstar-roadmap`):**
   - Orphan Git branch carrying `.northstar/store.json` (`{ "schema": 1, "repo": "<owner>/<name>" }`) and the 6 flat top-level Markdown files.
   - Created with zero clicks via Git plumbing and create-only compare-and-swap push (`--force-with-lease=refs/heads/northstar-roadmap:`).
   - Never modifies `main`, never triggers OKF 0.2 loose-doc checks, and works identically in headless CI and on private repositories without GitHub Wikis.
   - `northstar_init` protects `refs/heads/northstar-roadmap` by default with an active `northstar-roadmap-protection` branch ruleset enforcing `deletion` and `non_fast_forward` only (no pull-request rule, keeping direct fast-forward pushes working). Existing drifted rulesets and permission/plan limits emit non-fatal warnings without blocking setup. `northstar_status` reports the current `ruleset` state.
2. **Reconciled GitHub Wiki Projection (`/wiki/*`):**
   - Every Wiki publication commit embeds a `Northstar-Source: <branch-sha>` Git trailer so 3-way reconciliation survives crashes with zero external state files.
   - Issue and Discussion bodies automatically link to `blob/northstar-roadmap/<Page>.md` until the Wiki projection is confirmed current and conflict-free, then upgrade idempotently to `/wiki/<Page>`.

## Canonical Pages & Ownership Rules

Local renders and explicit `--wiki off` runs use relative `.md` links between generated pages. When publishing to the Wiki, Northstar converts relative links to standard roadmap pages and Home into page names without the `.md` suffix. The Wiki copy preserves anchors, external links, code samples and the fenced registry. The original branch files stay intact. Reconciliation compares the rendered Wiki copy with the last publication to distinguish link changes from human edits. Northstar preserves custom sidebar links outside its managed block.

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

## First wiki page

For private GitHub.com repositories, Northstar checks the organization plan or the authenticated personal owner's plan on each run. When GitHub confirms Free, the roadmap branch holds all pages and links. Northstar skips Wiki reads, enablement, browser prompts and projection even if the repository reports Wikis enabled. After a plan upgrade, rerun status in automatic mode to check Wiki availability. When the plan is unknown, normal Wiki checks still apply.

An enabled wiki needs a first page before Northstar can publish to it. Include wiki enablement and permission to create the first page in the same question as the other setup gaps.

1. If the wiki is disabled, use `--enable-wiki` on initialization only with explicit permission and repository administration access. Choose `--wiki off` for branch-only storage.
2. If the wiki is empty, confirm the target repository and permission to save a neutral `Home` page. Use the signed-in browser only after approval. Pause at login, two-factor authentication or a CAPTCHA. Preserve existing pages.
3. Recheck status after setup. For an existing roadmap, preview reconciliation with `northstar_reconcile` and `dry_run: true` before publishing. A configured `gollum` webhook can also trigger reconciliation when someone saves the first page.

## Related Concepts

- [Step Taxonomy & Labels](../reference/taxonomy.md)
- [Tri-Agent Swarm Protocol](tri-agent-swarm.md)
- [MCP Tools & CLI Reference](../reference/mcp-and-cli.md)
