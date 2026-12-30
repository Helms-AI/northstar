---
type: Reference
title: MCP Tools & CLI Reference
description: Complete reference for Northstar MCP server tools, subscribable resources, and Node 24 CLI commands.
status: stable
tags: [reference, mcp, cli, tools]
generated:
  by: northstar/0.6.0
  at: "2026-12-30T20:15:00Z"
stale_after: "2027-06-28T20:15:00Z"
---

# MCP Tools & CLI Reference

All tools run via the zero-dependency strict TypeScript MCP stdio server (`node scripts/northstar.mts mcp`) or directly via the CLI (`node scripts/northstar.mts <command>`).

## Repository isolation

Start the CLI, MCP server and extension in the checkout you intend to operate on. Use a GitHub.com HTTPS or SSH `origin` with matching fetch and push identities. The GitHub CLI must authenticate and resolve that same repository. An explicit repository or path can confirm the checkout but cannot switch it. Restart persistent processes when switching repositories.

If preflight blocks a valid checkout, check Git URL rewrite rules, including `insteadOf` and `pushInsteadOf`. Northstar needs no extra named remote.

Keep inputs and output directories in the checkout. Symlinks, hard-linked files and nested repositories are blocked. Supply the exact repository slug in every registry. Sync requires each existing issue backlink to match a roadmap marker in the issue lookup. If an issue falls outside the 150 results, sync stops.

Checks also apply to previews and partial setup. They catch structured identities, recognizable GitHub links, local paths and qualified issue references. Plain prose without provenance can still come from elsewhere. Keep sessions separate and review the full content before publishing.

## MCP Tools (`northstar_*`)

| Tool | CLI Equivalent | Purpose |
| :--- | :--- | :--- |
| `northstar_status` | `status [--wiki auto\|off] [--project <number\|auto\|none>]` | Inspect repository access, GitHub features, `ruleset` protection state, linked projects, roadmap storage, harnesses and the North Star scorecard without writing. |
| `northstar_init` | `init [--enable-wiki] [--enable-discussions\|--no-enable-discussions] [--protect-roadmap-branch\|--no-protect-roadmap-branch] [--open-wiki] [--wiki auto\|off] [--trajectory <path>] [--project <number\|auto\|none>] [--allow-partial] [--dry-run] [--no-push]` | Check setup before creating the roadmap branch and standard labels. Enables Discussions and ensures the lightweight `northstar-roadmap-protection` branch ruleset by default with non-fatal warnings when permissions or plan lack access. Import an existing Northstar wiki or publish to an initialized wiki when enabled. |
| `northstar_reconcile` | `reconcile [--wiki auto\|off] [--dry-run] [--no-push]` | Idempotently reconcile `refs/heads/northstar-roadmap` ↔ GitHub Wiki (imports human `/wiki/Trajectory` edits and projects managed pages preserving `Home.md`) |
| `northstar_harvest` | `harvest [--limit <n>] [--wiki auto\|off] [--project <number\|auto\|none>]` | Collect preflight findings, roadmap history, commits, pull requests, releases, issues, milestones, discussions and linked projects. |
| `northstar_validate` | `validate --file <path>` | Execute Chain of Responsibility validation (schema, refs, acyclic DAG, critical path, `dlp-sanitizer@0.1` SPI / built-in hygiene with step ID, field name, and matched path snippet) |
| `northstar_render` | `render --file <path>` | Deterministically compile `Roadmap.md` (Mermaid DAG + Quadrant + Scorecard), `Roadmap-Ideas.md`, `Roadmap-Log.md`, and `_Sidebar.md` |
| `northstar_merge` | *(MCP)* | EIP `ProposalAggregator` merging tri-agent Round 1/Round 2 proposals & votes while protecting `human_pin` |
| `northstar_step_upsert` | *(MCP)* | Pin, create or update a step. With `sync: true`, the same preflight checks, `project_number` and `allow_partial` settings apply as on sync. |
| `northstar_sync` | `sync --file <path> [--base-revision <sha>] [--wiki auto\|off] [--mode full-auto\|wiki-auto\|review] [--project <number\|auto\|none>] [--allow-partial] [--dry-run] [--no-push]` | Check readiness and sync the registry (inline `registry`, `registry_markdown`, or local `registry_path` / `--file`) to GitHub. Only full sync with a selected project adds eligible issues to that project. |
| `northstar_swarm_statement` | `swarm-statement [--execute] [--wiki auto\|off]` | Emit prompts by default. Explicit execution runs a read-only [verified review](#verified-review). |
| `northstar_webhook_route` | `webhook-route --event <e> --file <p>` | Route incoming GitHub Webhooks through the EIP Content-Based Router |
| *(CLI)* | `webhook-execute (--file <p> \| --stdin) [--project <num\|auto\|none>] [--dry-run]` | Execute wired `WebhookGitHubAction` handlers (`reconcile-wiki`, `harvest-roadmap`, `sync-project-v2`, `promote-step`) from a routing decision or `northstar-webhook-event` payload. Rejects a malformed payload with `Invalid webhook dispatch payload` |
| *(SPI Provider)* | `spi-provider` / `spi-register` | Serve `context-provider@1` (`collect`, `spi.ping`) over NDJSON stdio and register provider descriptor in `$HARNESS_SPI_HOME` |

## Verified review

Check readiness first. Only request execution when model usage is authorized. Use `northstar_swarm_statement` with `{"execute":true,"peer_mode":"hybrid"}`. The CLI equivalent `node scripts/northstar.mts swarm-statement --execute` prints a preview and exits. Both require a canonical roadmap, trajectory and readable evidence. Use separate prompt generation for bus-only and CLI-only coordination.

Inspect the [independent reviews](../architecture/tri-agent-swarm.md) and merged registry. An incomplete or conflicting review has no publication ID. Never reconstruct participation by passing a list of votes to sync.

1. Keep the same MCP server running. Pass the returned `reviewId` as `review_id` to `northstar_sync` with `dry_run: true` and the intended `project_number`.
2. After authorization repeat with `dry_run: false`. Only `project_number`, `allow_partial`, `push` and `dry_run` may accompany the ID. Review mode remains a preview. A new review replaces the previous ID.
3. If the repository commit, roadmap revision, trajectory or captured evidence changes, repeat the review. A restarted server has no saved review IDs.

For direct live sync of an existing roadmap, pass the full `storageRevision` from harvest as `base_revision` or `--base-revision`. For large registries in MCP, pass a checkout-relative `registry_path` to `northstar_sync` (matching `northstar_validate` and CLI `--file`) instead of embedding the full Markdown or JSON payload inline. Direct input cannot assert new swarm verdicts. Use `northstar_step_upsert` for explicit human decisions. With `sync: true`, omit `registry` to read the canonical revision. Supply `base_revision` to pin a previous preview.

When public path hygiene blocks a local absolute path (such as `/Users/...`, `/home/...`, or `C:\Users\...`) inside a registry during validate, render, or sync, findings report `stepId`, `field`, and the bounded matched path snippet while secrets remain redacted to a 12-character prefix. Foreign repository identities, `file://` URLs, and encoded path separators remain blocked with the opaque repository isolation error.

SessionStart reads local pages or a single owned roadmap commit from the local branch or its origin tracking ref. It never fetches. Harvest omits an optional document in full when it contains out-of-scope references.

## GitHub preflight

Start with `northstar_status`. Status, initialization, harvest and sync report a `preflight` result covering Issues, Projects, Wiki, Discussions, repository permissions, access to the Projects API and linked open Projects v2. Status also reports `ruleset` (`protected`, `missing`, `drifted`, or `unavailable`) for the `northstar-roadmap-protection` branch ruleset targeting `refs/heads/northstar-roadmap`.

By default, `northstar_init` sets `enable_discussions: true` (`--enable-discussions` / `--no-enable-discussions`) and `protect_roadmap_branch: true` (`--protect-roadmap-branch` / `--no-protect-roadmap-branch`). It enables `has_discussions: true` idempotently and creates an active `northstar-roadmap-protection` ruleset with `deletion` and `non_fast_forward` only (no pull-request requirement, so direct fast-forward pushes from `northstar_sync` and `northstar_reconcile` keep working). When the token or plan lacks permission for either step, or when an existing ruleset with that name drifted, initialization records a non-fatal warning in `warnings` and completes branch and label setup. Dry runs never change Discussions or create rulesets.

1. Inspect `preflight.findings`. Distinguish disabled features, missing permissions and unavailable checks. A denied Projects query leaves the project list unknown.
2. If setup is incomplete, use `preflight.prompt` to ask one question covering **all** gaps. Include the target repository, the effect of each gap and any project choice. Check `storage.wikiState` for an empty wiki and include permission to create its first page if needed. The check never changes settings, grants access or creates a project.
3. Recheck after approved changes. Read `preflight.ready` for full readiness and `preflight.canProceed` to see whether setup allows live changes. A successful read or preview does not establish write access.

Live initialization and sync stop before writing when gaps remain unresolved. Use `--dry-run` or MCP `dry_run: true` to inspect a plan. Use `--allow-partial` or MCP `allow_partial: true` only after the user explicitly accepts the listed optional omissions. Required access still applies. A live full sync needs Issues. An unresolved explicit project blocks even a preview.

For each issue with a roadmap marker, harvest returns a read-only entry in `github.issueFacts`. Check `parent` and `subIssues` for hierarchy. Only `blockedBy` contributes to `blockerStepIDs`, which maps blockers to roadmap markers in this repository. The entry also includes issue type, assignee logins, milestone and linked closing pull requests. A merged pull request alone does not establish shipment.

Check each entry’s `unread` list before using its fields. An empty list of links means GitHub returned none. A missing field can mean denied access, an incomplete connection (including more than 100 entries), or a reference outside this repository. Preserve existing links in those cases.

Harvest reads the roadmap without importing human Wiki edits. If preflight reports a pending trajectory edit, review it, run `northstar reconcile` and harvest again before planning against the updated revision. If GitHub denies an explicit Wiki enablement request, initialization stops before creating the roadmap or labels.

### Review issue evidence

Find the step by `stepID` in `github.issueFacts`. Compare its exit criteria with `evidence.mergedPullRequests` and `evidence.releaseTags`. Harvest checks linked closing pull requests and reads all pages of published releases. It matches release notes that mention the issue or a merged closing pull request by number or GitHub URL in this repository. A mention is a lead for review. It cannot prove that every criterion was met, change `shipped_evidence` or close the issue.

A missing evidence field indicates an incomplete read. Check `evidenceAvailable` before review. An unread release page leaves release tags unavailable while verified PR numbers remain visible. Release descriptions stay out of the dossier.

### Keep freeform links on issues

Put notes and links to Wiki pages or Discussions outside the generated section, after `<!-- /northstar:managed -->`. Full sync retains surrounding text on the issue and carries forward Wiki and Discussion links from older generated sections. For issues created by the native provider, sync updates only the marked criteria section of the body. Sync skips an unchanged issue and checks the body again before editing. If the body changed, harvest again. Issue notes and checklists stay out of the roadmap registry.

### Reconcile issue edits

Pass a JSON array with `--issue-edits` on sync or use `issue_edits` in `northstar_sync`. This mode edits existing issues only. It leaves the roadmap branch, issue bodies, labels, discussions and board alone. Ordinary sync can set a milestone on creation and leaves existing issue milestones to GitHub.

Supply the current registry and full base revision from harvest. Preview with `--dry-run` or `dry_run: true`. Review the returned `issueEdits` and submit the same inputs without dry run only after approval. Each entry names the canonical `stepID`, its GitHub number in `issue`, a `field`, the observed `expected` value and the approved `next` value.

| Field | Values and constraints |
| --- | --- |
| `parent` | Give the parent’s number in `relatedIssue`. The subject is the child. Use false to true to attach or true to false to detach. Review removal separately before changing parents. |
| `blockedBy` | Give the blocking number in `relatedIssue`. The next boolean must agree with the saved step’s `depends_on`. Other blockers stay in place. |
| `assignees` | Supply full arrays of GitHub logins. An empty array clears assignments. Agent labels stay separate. |
| `type` | Choose Epic, Feature, Task or Bug for the new type, or empty text to clear. |
| `milestone` | Supply an existing milestone title or empty text to clear. |

Both ends of a link must be unlocked steps in this repository. A stale value, missing marker, incomplete relationship or protected step stops the batch. Northstar checks the batch before writing, checks each planned edit again just before applying it and reads GitHub back. Earlier verified changes remain in place if a later edit fails. Harvest again and review the remaining changes. Retrying skips values already in place.

### Choose a GitHub project

Status and initialization can check a project choice. Pass the choice again on sync. Harvest reports available projects. Pass a project number or `auto` to read its fields. An eligible project must be linked to the repository, open and writable. Private repositories exclude public projects. Check `preflight.projects.access` before interpreting `preflight.projects.linked`. A null list means the check could not establish what is linked.

| CLI option | MCP field | Effect on full sync |
| --- | --- | --- |
| `--project 7` | `project_number: "7"` | Select the eligible linked project numbered 7. MCP accepts the number as a string. |
| `--project auto` | `project_number: "auto"` | Select a project only when exactly one eligible linked open project is available. Otherwise resolve the choice before retrying. |
| `--project none` | `project_number: "none"` | Explicitly skip project enrollment. |
| Omitted | Omitted | Leave project enrollment off. Status can still report setup gaps. |

Preview automatic selection with a local registry. The preview leaves GitHub unchanged. Check `preflight.selectedProject` to confirm the destination.

```bash
node scripts/northstar.mts sync --file Roadmap-Registry.md --project auto --dry-run
```

On a live full sync, Northstar checks each linked issue’s project memberships before writing. An archived item, duplicate match or incomplete read stops the sync. Check the reported issue and restore an archived item on GitHub if it should be active.

After creating or editing an issue, Northstar checks membership again so a project workflow can add it first. It reuses an existing item or adds the issue and confirms the returned item ID on the selected board. If readback or saving the backlink fails, check the project result and the overall `ok` field. Retry from the current roadmap revision. Northstar can recover the existing item even when the saved step has no item ID.


### Reconcile project fields

Use `harvest --project 7` or `northstar_harvest` with `project_number: "7"` to inspect the linked board. Check `github.projectError` and `evidenceAvailable` before using the result. A partial read cannot authorize a removal.

The board needs Status, Tier, Horizon, Effort and Priority as single selects, Step ID as text, Start date and Target date as dates, and Iteration with two-week cycles. The engine reads enabled workflows and returns their names in `projectWorkflows`. It stops if none are enabled or a field, workflow or item query is incomplete. It never enables workflows. Compare the returned names with the intended template. See [Projects v2 Template Board](project-template.md) for the full 9-field, 4-view schema, `copyProjectV2` async readback verification, Status option ID preservation, and auto-add workflow guidance.

Harvest returns board values in `github.projectFields`. Recognized changes to Status, Tier, Horizon or Effort on unlocked steps set a human pin in the returned registry. A locked step stays unchanged. For an already shipped step, `Done` matches `shipped` during harvest and when previewing a reopen. Setting `Done` on GitHub cannot establish shipment. Unmapped statuses and conflicts need review. Only the existing verification process can ship work.

Full sync previews the field changes in `projectFields`. Check each current and proposed value. A workflow may supply a status when GitHub attaches an issue. Northstar keeps that status. To change a populated roadmap field, the live value must still match the previous saved value. Replacements run before the new roadmap revision is stored so a failed field can be retried. If saving fails, re-read both sides before retrying. Other writes can already have succeeded.

Priority, dates and iteration stay on GitHub. To fill empty values, pass `--project-schedule` as a JSON array or supply the array in MCP `project_schedule`. Each entry needs `stepID`. It may include `priority` by option name, `startDate` and `targetDate` as YYYY-MM-DD, and `iteration` by the selected board’s iteration ID. An ended or changed iteration requires a new preview. Edit existing schedule values on GitHub.

To request a project status post, use `--project-status` or MCP `project_status` with `ON_TRACK`, `AT_RISK`, `OFF_TRACK`, `INACTIVE` or `COMPLETE`. The post summarizes counts of shipped, total and blocked steps. It runs only after successful sync. The engine checks the project history for the same repository, status and counts before posting and confirms the post afterwards. Without this option no post is sent.

```sh
node scripts/northstar.mts sync --file Roadmap-Registry.md --mode full-auto --project 7 --dry-run \
  --project-schedule '[{"stepID":"rm-101","priority":"P1","startDate":"2027-01-04"}]' \
  --project-status ON_TRACK
```

### Wiki availability

Private GitHub.com repositories on a confirmed Free plan automatically use branch storage. Status shows `repo.wikiPlanLimited: true`, `storage.wikiState: "skipped"` and no Wiki action. Leave Wiki setup out of the request. Automatic mode checks the plan again on the next run.

For branch-only storage choose `--wiki off` or MCP `wiki: "off"`. Status still reports repository features when you skip a destination. See [first wiki page](../architecture/wiki-contract.md#first-wiki-page) for the separate enablement and first-page decisions.

If existing Wiki links open raw Markdown, preview `node scripts/northstar.mts reconcile --dry-run`. Check the proposed pages and any human edits, then run `node scripts/northstar.mts reconcile` to refresh the [Wiki links](../architecture/wiki-contract.md#canonical-pages--ownership-rules).

## Repository lookup failures

If Northstar cannot identify or access the repository, `northstar_status` returns `ok: false` with the lookup error. The CLI prints the JSON result and exits with code 1. Check the repository name and GitHub access before retrying.

## MCP Resources

- `northstar://templates/trajectory` — Starter `Trajectory.md` template
- `northstar://templates/swarm-statement` — Default `full-auto` hybrid `/swarm` statement
- `northstar://taxonomy/labels` — Standardized 15-label JSON catalog
- `northstar://architecture/webhook-rules` — Ordered EIP Webhook Router rule list

## Related Concepts

- [Northstar Overview](../getting-started/overview.md)
- [Projects v2 Template Board](project-template.md)
- [Universal GitHub Wiki & Storage Contract](../architecture/wiki-contract.md)
- [Event-Driven Webhook Router](../architecture/webhook-router.md)
- [Design Patterns & Strict TypeScript](../architecture/patterns.md)
