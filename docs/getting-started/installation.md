---
type: Guide
title: Installation
description: Install Northstar across Claude Code, OpenAI Codex, and Google Antigravity.
status: stable
tags: [installation, quickstart, northstar]
generated:
  by: process:forge-adoption
  at: "2026-12-13T21:15:34Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Installation

## Claude Code

```bash
/plugin install northstar --marketplace ryanhelms/marketplace
```

Or via CLI:

```bash
claude plugin marketplace add ryanhelms/marketplace
claude plugin install northstar@ryanhelms
```

## OpenAI Codex

```bash
codex plugin marketplace add https://github.com/ryanhelms/marketplace
```

## Google Antigravity

Copy the vendored `plugins/northstar` directory into `~/.gemini/config/plugins/northstar`.

## Contributor checks

From a source checkout with Node 24, run `npm run hooks:install` once. When you stage release metadata or Forge files, the pre-commit hook runs `node scripts/check-lifecycle.mts` before the existing documentation checks. It checks version consistency and the structure of the four JSON files in `.forge/`. Run the same command after staging changes to reproduce a failure.

The read-only Plugin Forge workflow compares the checkout with the recorded baseline on pull requests, on Mondays and on manual runs. Review reported differences before changing the baseline.

Return to [Northstar Overview](overview.md).
