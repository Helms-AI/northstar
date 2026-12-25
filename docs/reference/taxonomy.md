---
type: Reference
title: Step Taxonomy & GitHub Labels
description: Orthogonal tiers, statuses, horizons, metadata fields, and standardized GitHub label taxonomy for Northstar roadmaps.
status: stable
tags: [reference, taxonomy, labels, metadata]
generated:
  by: process:codex
  at: "2026-12-25T20:54:00Z"
stale_after: "2027-06-11T04:46:47Z"
---

# Step Taxonomy & GitHub Labels

Every step in `Roadmap-Registry.md` uses a lowercase `rm-NNN` identifier (avoiding false positives in uppercase ticket-token hygiene linters) and composable metadata dimensions mirrored onto GitHub Issues.

## Importance Tiers (`tier:*`)

- `north-star` — Prime objective defining the repository's end state (always promoted to Issue + highlighted in DAG).
- `critical` — Foundational requirement blocking a North Star.
- `very-important` — High-leverage core milestone.
- `nice-to-have` — Useful ergonomics or polish.
- `maybe-later` — Promising deferred bet with an explicit `revisit_trigger` evaluated on every run.
- `moonshot` — Speculative high-upside R&D bet incubated in `Roadmap-Ideas.md` and GitHub Discussions.

## Lifecycle Status & Horizons

- **Statuses:** `idea` · `proposed` · `ready` · `in-progress` · `blocked` · `shipped` · `parked` · `superseded`
- **Horizons:** `horizon:now` · `horizon:next` · `horizon:later` · `horizon:someday`

## How issue labels sync

Harvest reads every page of issues. On an unpinned step, changing a recognized tier or horizon, adding `status:blocked` or `status:parked`, or voting to promote or park a step in a linked Discussion can set `human_pin: true`.

If a label conflicts with a pinned value or two labels give different values for one field, harvest reports the difference. Sync stops before saving the roadmap or editing issues. Compare the reported values and resolve the difference before retrying. A reviewed tier change can replace the prior tier without authorizing a different horizon.

Sync adds missing standard labels and removes obsolete ones. For example, changing the horizon from `later` to `now` replaces `horizon:later` with `horizon:now`. Agent labels and custom labels such as `tier:custom` stay intact. If GitHub cannot return the issue labels, sync stops.

## Readiness and review

The **Ready / Unblocked Now** list includes `ready` and `proposed` steps with no unmet dependencies. A step marked `blocked` stays off the list even if its last dependency ships. Change its status when the blocker clears.

The `consensus.verdict` field records review separately from readiness. Its values are `unreviewed`, `unanimous`, `majority` and `split-needs-human`. Northstar uses `unreviewed` when a step has no recorded verdict.

## Related Concepts

- [Universal Wiki Contract](../architecture/wiki-contract.md)
- [Tri-Agent Swarm Protocol](../architecture/tri-agent-swarm.md)
- [MCP Tools & CLI Reference](mcp-and-cli.md)
