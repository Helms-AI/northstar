---
type: Guide
title: Installation
description: Install Northstar across Claude Code, OpenAI Codex, and Google Antigravity.
status: stable
tags: [installation, quickstart, northstar]
generated:
  by: process:marketplace-owner
  at: "2026-12-13T21:29:03Z"
stale_after: "2027-06-11T21:29:03Z"
---

# Installation

The GitHub repository is `Helms-AI/marketplace`. Its catalog alias is `ryanhelms`, so use `northstar@ryanhelms` when selecting the plugin.

## Claude Code

```bash
/plugin install northstar --marketplace Helms-AI/marketplace
```

Or via CLI:

```bash
claude plugin marketplace add Helms-AI/marketplace
claude plugin install northstar@ryanhelms
```

## OpenAI Codex

```bash
codex plugin marketplace add https://github.com/Helms-AI/marketplace
```

## Google Antigravity

Copy the vendored `plugins/northstar` directory into `~/.gemini/config/plugins/northstar`.

## Contributor checks

From a source checkout with Node 24, run `npm run hooks:install` once. When you stage release metadata or Forge files, the pre-commit hook runs `node scripts/check-lifecycle.mts` before the existing documentation checks. It checks version consistency and the structure of the four JSON files in `.forge/`. Run the same command after staging changes to reproduce a failure.

The read-only Plugin Forge workflow compares the checkout with the recorded baseline on pull requests, on Mondays and on manual runs. Review reported differences before changing the baseline.

Return to [Northstar Overview](overview.md).
