---
type: Reference
title: Projects v2 Template Board
description: Canonical GitHub Projects v2 template board schema (9 fields, 2-week iterations, 4 views), copyProjectV2 async readback verification, Status option ID preservation, and auto-add workflow guidance.
status: stable
tags: [reference, projects-v2, template, provisioning, workflows]
generated:
  by: northstar/0.5.7
  at: "2026-12-26T22:25:00Z"
stale_after: "2027-06-24T00:00:00Z"
---

# Projects v2 Template Board

Northstar reconciles roadmap steps against any open, writable GitHub Projects v2 board that matches the canonical template schema. Provisioning new boards from a single reusable Projects v2 template keeps custom fields, 2-week iterations, views, and built-in workflows consistent across repositories.

## Template Schema

### Required Fields (9)

Every board provisioned from the template defines these 9 fields with exact GraphQL `dataType` values and unique option names per single-select field:

| Field | Data Type | Expected Values / Constraints | Ownership & Sync Behavior |
| :--- | :--- | :--- | :--- |
| `Status` | `SINGLE_SELECT` | Preserves the board's default option IDs (`Todo`, `In Progress`, `Done`) plus additional roadmap states (`Ready`, `Blocked`, `Parked`, etc.) as needed | Two-way with `Roadmap-Registry.md`; `Done` confirms an already-shipped step during harvest and reopen previews, and never establishes shipment alone |
| `Priority` | `SINGLE_SELECT` | Prioritization levels such as `P0`, `P1`, `P2`, `P3` | Managed on GitHub; empty cells can be filled via `--project-schedule` |
| `Effort` | `SINGLE_SELECT` | `XS`, `S`, `M`, `L`, `XL` | Two-way with `Roadmap-Registry.md` |
| `Start date` | `DATE` | `YYYY-MM-DD` | Managed on GitHub; empty cells can be filled via `--project-schedule` |
| `Target date` | `DATE` | `YYYY-MM-DD` (must not precede `Start date`) | Managed on GitHub; empty cells can be filled via `--project-schedule` |
| `Tier` | `SINGLE_SELECT` | `North Star`, `Critical`, `Very Important`, `Nice to Have`, `Maybe Later`, `Moonshot` | Two-way with `Roadmap-Registry.md` |
| `Horizon` | `SINGLE_SELECT` | `Now`, `Next`, `Later`, `Someday` | Two-way with `Roadmap-Registry.md` |
| `Step ID` | `TEXT` | Canonical lowercase `rm-NNN` identifier | Synced from `Roadmap-Registry.md`; populated values are never silently overwritten |
| `Iteration` | `ITERATION` | **2-week iterations** (`duration: 14` days on every iteration entry) | Managed on GitHub; empty cells can be filled via `--project-schedule` with a non-expired iteration ID |

Northstar matches field and option names case-insensitively with normalized word separators (spaces, hyphens, and underscores are equivalent) against the selected board copy, because option and field IDs belong only to each individual copy.

### Standard Views (4)

Configure the template with 4 views so every copied board opens with ready-to-use planning lenses:

1. **Roadmap** — Roadmap/timeline layout driven by `Start date` and `Target date` with `Iteration` markers.
2. **Current iteration** — Filtered to the active 2-week `Iteration` (for example `iteration:@current`), grouped by `Status` or `Priority`.
3. **Backlog by tier and horizon** — Grouped and sorted by `Tier` and `Horizon` for prioritization and grooming.
4. **Blocked / needs decision** — Filtered to blocked items (`Status: Blocked`) or steps waiting on human review decisions.

## Preserving `Status` Option IDs for Built-In Workflows

GitHub Projects v2 wires its **6 built-in lifecycle workflows** (excluding *Auto-add to project* — covering events such as item added, reopened, closed, pull request merged, and review state transitions) directly to the original `Status` single-select option IDs created with the board.

- **Keep the original `Status` option IDs intact.** When configuring a template board, edit the existing default `Status` options in place or append new options.
- **Never delete and recreate the original `Status` options.** Recreating options assigns new option IDs and silently disables the built-in workflows that reference the original IDs.
- **Verify workflows stay enabled.** Northstar inspects `workflows(first: 100)` before harvesting or syncing and refuses to proceed if a copied board has zero enabled workflows. Never rely on Northstar to enable workflows — configure and preserve them on the template before copying.

## Provisioning with `copyProjectV2` and Async Readback Verification

Provision a repository or team board from the template using GitHub's GraphQL `copyProjectV2` mutation (`projectId`, `ownerId`, `title`, `includeDraftIssues: false`), then link target repositories with `linkProjectV2ToRepository`.

Because `copyProjectV2` returns the new project ID immediately while GitHub copies fields, options, iterations, views, and built-in workflows **asynchronously**, reading or syncing right after the mutation can observe an incomplete board. Always run an async readback verification loop (polling `node(id: $board)` with bounded backoff and timeout) before linking or running `northstar harvest` / `northstar sync`:

1. **Identity, state, and visibility:** Confirm `id` matches the copied board, `closed === false`, `viewerCanUpdate === true`, and `public` matches the intended visibility (private repositories require private boards).
2. **All 9 fields and options:** Query `fields(first: 100)` and confirm `pageInfo.hasNextPage === false`, every required field exists with the exact `dataType`, and each single-select field contains its complete, unique option set.
3. **2-week iterations:** Confirm the `Iteration` field configuration exposes active iterations with `duration === 14` days and valid `YYYY-MM-DD` `startDate` values.
4. **All 4 views:** Query `views(first: 100)` and confirm `Roadmap`, `Current iteration`, `Backlog by tier and horizon`, and `Blocked / needs decision` are present.
5. **All 6 built-in workflows enabled:** Query `workflows(first: 100)` (`pageInfo.hasNextPage === false`) and verify the 6 built-in workflows (excluding *Auto-add to project*) are present with `enabled: true`.

Once GraphQL readback passes, confirm end-to-end engine readiness before syncing:

```bash
node scripts/northstar.mts status --project <number>
node scripts/northstar.mts harvest --project <number>
```

Check `preflight.selectedProject`, `github.projectWorkflows`, and `github.projectError` in the output before running a live `sync`.

## Auto-Add Workflow Note

GitHub's **Auto-add to project** workflow is repository- and query-specific, so `copyProjectV2` does not carry active auto-add rules from a template to a copied board (and auto-add is excluded from the 6 built-in workflow check above).

After copying the template and linking repositories, choose one of two modes:

- **Sync-managed enrollment (recommended default):** Leave *Auto-add to project* off and let `northstar sync --project <number>` enroll eligible tracked roadmap issues idempotently.
- **Manual per-board auto-add:** Configure *Auto-add to project* directly on the copied board with repository-scoped filters (for example `is:issue label:roadmap:step`). Northstar re-checks item membership before adding issues and preserves any default `Status` supplied by a project workflow on attachment.

## Related Concepts

- [MCP Tools & CLI Reference](mcp-and-cli.md)
- [Step Taxonomy & GitHub Labels](taxonomy.md)
- [Event-Driven Webhook Router](../architecture/webhook-router.md)
