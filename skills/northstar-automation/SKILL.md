---
name: northstar-automation
description: Schedule recurring autonomous Northstar tri-agent roadmap runs via Antigravity Automations (/automation cron sidecars) or coordinate multi-repo portfolio roadmap aggregation across repositories sharing the standard /wiki/Trajectory contract.
---

# Recurring Autonomous Runs & Portfolio Mode (`northstar-automation`)

When status reports `storage.wikiState: "skipped"`, use the roadmap branch and omit Wiki setup from the request. This happens automatically for private repositories on a confirmed GitHub Free plan.

## 1. Scheduled Antigravity Automation (`/automation`)

Before scheduling, run `northstar_status` for each repository. Ask about all missing GitHub features, project choices, access and any first wiki page in one question. Recheck after approved changes. If Projects access fails, mark project availability as unknown. Record the approved destinations for each repository separately.

1. Follow the Antigravity `automation` skill to create a scheduled sidecar under `~/.gemini/config/sidecars/northstar-<repo-slug>/sidecar.json` with `"builtin": "schedule"`, `"restart_policy": "always"`, and a `CRON_TZ=<IANA-Zone>` schedule (e.g., `CRON_TZ=America/New_York 0 8 * * 1`).
2. Use a self-contained prompt that targets the repository path and invokes the `northstar-swarm` procedure in `full-auto` (or `wiki-auto`) mode:
   > Check this repository with Northstar status before each run. If setup has changed or there are unresolved gaps, report them together and pause writes. Never grant access, change GitHub settings, create a project or accept partial operation automatically. Otherwise follow the Northstar swarm procedure, verify the evidence and publish only to the configured destinations. Reuse the agreed project selector on sync and report failed additions.
3. Scope `agent_permissions` tightly to verified binaries (`gh`, `git`, `claude`, `codex`, `node`) and the `northstar` MCP server tools (`mcp(northstar/northstar_status)`, `mcp(northstar/northstar_harvest)`, `mcp(northstar/northstar_validate)`, `mcp(northstar/northstar_merge)`, `mcp(northstar/northstar_render)`, `mcp(northstar/northstar_sync)`, `mcp(northstar/northstar_swarm_statement)`), plus `workspace_uris` for the target repo.
4. Always run a one-time test pass and let the user enable the automation in the Antigravity Automations dashboard (`sidecar://dashboard`).

## 2. Multi-Repo Portfolio Aggregation

1. Check each target with `northstar_status`. For a read-only comparison use its scorecard. For a deeper approved review, call `northstar_harvest` after setup decisions. Include branch-only repositories and flag unavailable sources.
2. Compare North Star health scorecards, shared blockers, and cross-repo synergies (`tags`, `depends_on`, `revisit_trigger`s).
3. Produce a portfolio executive digest highlighting where shipping in one repository unlocks `revisit_trigger`s in sibling repositories.
