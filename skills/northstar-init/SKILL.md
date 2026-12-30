---
name: northstar-init
description: Set up a Northstar roadmap on GitHub. Check features, access, ruleset state and linked projects first, then initialize branch storage, labels, Discussions, lightweight branch protection and an optional wiki.
---

# Set up a repository for Northstar

When status reports `storage.wikiState: "skipped"`, use the roadmap branch and omit Wiki setup from the request. This happens automatically for private repositories on a confirmed GitHub Free plan.

## Check the repository before starting

1. Run `northstar_status` (CLI `node scripts/northstar.mts status`) in the target workspace. Confirm the GitHub owner, repository, default branch and authenticated account. Check the existing roadmap branch, `ruleset` protection state, wiki state and available harnesses.
2. Read all `preflight.findings` before asking for action. Check Issues, Projects, Wiki, Discussions, repository permissions, Projects API access and open linked projects. Report an inaccessible project list as unknown. Only a successful complete query can establish that no projects are linked.
3. When gaps exist, use `preflight.prompt` to ask **one question covering all missing features, access and choices**. Explain what each gap prevents. Include the project choice and whether to enable a disabled wiki. Check `storage.wikiState` separately. If the wiki is uninitialized, include permission to create its first page even if the preflight prompt is empty. Note that `northstar_init` enables Discussions and creates the `northstar-roadmap-protection` branch ruleset by default unless opted out. Offer a preview or a limited setup where possible.
4. Wait for the decision before making changes. Never refresh authorizations, modify repository settings, create or link projects, or create a wiki page on the user's behalf without explicit permission for that action. Recheck status after approved changes and before starting setup. Report unresolved required access and pause live writes.

## Choose the destinations

- Check the selected project with `project_number` on status and initialization. Supply it again on sync to enroll eligible issues. Use a quoted number such as `"7"` or `"auto"` for exactly one eligible linked open project. If the choice is ambiguous, show the candidates and ask the user to choose. Never guess.
- Use `"none"` for an explicit opt-out. Omitting the selector also leaves issue enrollment off. An invalid or inaccessible requested project must be resolved even for a preview.
- For branch-only storage, use `wiki: "off"` (CLI `--wiki off`). Only set `enable_wiki: true` (CLI `--enable-wiki`) after the user specifically approves enabling the wiki and the account has administration access.
- `enable_discussions` defaults to `true` (CLI `--enable-discussions` / `--no-enable-discussions`). When Discussions is disabled, `northstar_init` sets `has_discussions: true` idempotently and emits a non-fatal warning if the token lacks `Administration: write`.
- `protect_roadmap_branch` defaults to `true` (CLI `--protect-roadmap-branch` / `--no-protect-roadmap-branch`). It idempotently ensures an active `northstar-roadmap-protection` branch ruleset targeting `refs/heads/northstar-roadmap` with `deletion` and `non_fast_forward` only (no pull-request rule, so direct fast-forward pushes keep working). If the token or plan cannot manage rulesets, or if an existing ruleset with that name drifted, `northstar_init` emits a non-fatal warning without failing setup.
- If the wiki needs a first page and the user approved it, verify the repository in the signed-in browser and save a neutral `Home` page. Preserve existing content. Pause for the user at sign-in, two-factor authentication or a CAPTCHA. Without browser access, offer `gh browse --wiki --repo <owner>/<repo>` and recheck after the page is saved.

## Preview and initialize

1. Preserve the human-owned `Trajectory.md` from the roadmap branch or an existing Northstar wiki. If neither exists, use the repository documentation to propose a vision, two to four measurable objectives and explicit non-goals. Confirm the new trajectory with the user.
2. Preview `northstar_init` with `dry_run: true`. Check the findings, `enableDiscussions`, `ruleset` and planned changes. Only after the user accepts specific optional omissions may you set `allow_partial: true` (CLI `--allow-partial`). This cannot override a required permission or a failed project selection.
3. For an approved live run, recheck status with the agreed options. Run `northstar_init` to set up `refs/heads/northstar-roadmap`, standard labels, Discussions (when enabled by default), `northstar-roadmap-protection` (when enabled by default) and the wiki when available. If enabling the wiki reveals an empty wiki, follow the first-page decision above. For an existing roadmap, use `northstar_reconcile` to update the wiki after the first page is saved.
4. Verify the branch, `ruleset` state and intended destinations with `northstar_status`. Report what changed, any non-fatal warnings, what remains unavailable and any next action. Do not claim a project received issues until a sync confirms it.
