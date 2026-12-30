# Documentation Log

## 2026-12-30

- Version 0.6.0 enables GitHub Discussions (`enable_discussions`, default `true`) and creates the lightweight PR-free `northstar-roadmap-protection` branch ruleset (`protect_roadmap_branch`, default `true`, rules `deletion` and `non_fast_forward`) by default in `northstar_init` (CLI and MCP), with non-fatal warnings on permission or plan limits.
- `northstar_status` now reports `ruleset` state (`protected`, `missing`, `drifted`, or `unavailable`), updated in [MCP Tools & CLI Reference](reference/mcp-and-cli.md) and [Wiki & Storage Contract](architecture/wiki-contract.md).
- Added `registry_path` to MCP `northstar_sync` for parity with `northstar_validate` and CLI `--file`, and pinpointed `stepId`, `field`, and matched local path snippets in registry hygiene diagnostics while keeping secrets redacted and foreign repository checks opaque.

## 2026-12-27

- `webhook-execute` in the [command reference](reference/mcp-and-cli.md) checks the payload before it runs anything. Malformed JSON or a bad field stops it with an `Invalid webhook dispatch payload` message and exit code 1.

## 2026-12-26

- The [webhook router](architecture/webhook-router.md) now routes `projects_v2_item` and `sub_issues` events, removes dead action names, validates `ALLOWED_REPOS` slugs, and wires every emitted action (`reconcile-wiki`, `harvest-roadmap`, `sync-project-v2`, `promote-step`) plus `northstar-webhook-event` `repository_dispatch` through `webhook-execute`.

- Added the [Projects v2 template board reference](reference/project-template.md) covering the 9-field schema, 2-week iterations, 4 views, `copyProjectV2` async readback verification, Status option ID preservation for built-in workflows, and auto-add workflow guidance.

- The [native roadmap provider](architecture/native-provider.md#which-side-wins) treats Done on a board as Shipped, as the command line already does. A shipped step now sets Done and closes its issue.

- [Issue evidence](reference/mcp-and-cli.md#review-issue-evidence) connects merged pull requests and published releases to roadmap steps. Issue refreshes preserve Wiki and Discussion links.

- [Issue edits](reference/mcp-and-cli.md#reconcile-issue-edits) preview and verify approved hierarchy, dependency and metadata changes independently of full sync.

- [Harvest](reference/mcp-and-cli.md) reports issue hierarchy, blockers, metadata and closing pull requests separately and identifies unread fields.

- [Project field sync](reference/mcp-and-cli.md#reconcile-project-fields) recognizes Done for a previously shipped step during harvest and reopen previews.

- [Project field sync](reference/mcp-and-cli.md#reconcile-project-fields) reads the selected board, checks workflow and iteration availability, verifies field writes and supports optional status updates.

- [Project enrollment](reference/mcp-and-cli.md#choose-a-github-project) checks issue membership across pages and confirms new attachments before saving their IDs. Retries reuse existing items.

## 2026-12-25

- The [native roadmap provider](architecture/native-provider.md#plan-a-github-sync) moves to contract version 1.4.0. It adds `plan_github_sync`, which compares the roadmap with GitHub and returns a plan for a person to review.
- [Issue label sync](reference/taxonomy.md#how-issue-labels-sync) now replaces outdated standard labels, checks all issue pages and reports conflicts on pinned steps before writing.

## 2026-12-23

- The [native roadmap provider](architecture/native-provider.md#delete-a-step) moves to contract version 1.3.0. It adds `delete_step` and `edit_trajectory`, which only a person can use. New steps and objectives never get an ID that was used before.

## 2026-12-22

- The [native roadmap provider](architecture/native-provider.md#draw-a-panel) adds `render_panel`, which lays out one screen of the roadmap for the host to draw.
- The [native roadmap provider](architecture/native-provider.md#start-a-new-roadmap) adds `initialize_roadmap`, which starts a roadmap without Northstar files. Agents can now ship a step with a linked issue only when the supplied facts show that issue as closed.
- The [native roadmap provider](architecture/native-provider.md#import-northstar-files) moves to contract version 1.2.0, which adds `import_roadmap`. Long runs of blank lines no longer slow the registry parser. It now refuses a YAML list inside another list, because deep nesting could stop the provider.
- The [native roadmap provider](architecture/native-provider.md#build-the-provider) takes its ID from the identity file instead of a fixed name.
- Added a converter from Northstar files to the [native provider](architecture/native-provider.md#import-northstar-files)'s roadmap format.
- `native/build.mts --sources` exports the [native roadmap provider](architecture/native-provider.md#build-it-inside-another-swift-package) for a host's own Swift package.
- The [native roadmap provider](architecture/native-provider.md) now runs all eight roadmap operations on the roadmap that the host sends, up to 1 MB. This replaces the read-only version with invented data.
- The [native roadmap provider](architecture/native-provider.md) now runs the engine's own modules in QuickJS. This replaces the Swift copy of the rules.

## 2026-12-21

- Added the [native roadmap provider](architecture/native-provider.md), a self-contained macOS binary with invented data, and the tests that compare it with the engine.

## 2026-12-14

- Version 0.5.7 uses the `helms-ai` marketplace name in install commands. The catalog was renamed from `ryanhelms`.

- Added canonical `operations.spec.json` (`OperationSpec v1`) covering all 11 `northstar_*` MCP/CLI operations (included in `vendor.json`), read-only guard support (`NORTHSTAR_READ_ONLY=true` and `x-mcp-read-only`) in [MCP & CLI reference](reference/mcp-and-cli.md), and the 5-layer black-box stdio JSON-RPC conformance suite (`test/mcp-kit-conformance.test.mts`).

## 2026-12-13

- Updated the webhook allowlist and roadmap examples to use the transferred Helms-AI repositories.

- Updated the site deployment workflow to upload and download the verified build with GitHub Actions running on Node.js 24.

- Updated the [installation guide](getting-started/installation.md) and site prompts to use `Helms-AI/marketplace`. The catalog alias remains `ryanhelms`.

- Added [contributor checks](getting-started/installation.md#contributor-checks) for staged metadata and a read-only Plugin Forge workflow for baseline drift.

- Version 0.5.6 limits [audit and dead letter history](architecture/patterns.md) while keeping all current review rejections available for publication checks. Updated the [extension installation example](architecture/agent-bus-extension.md).

- Version 0.5.5 verifies [swarm execution](architecture/tri-agent-swarm.md), checks evidence before [publishing a review](reference/mcp-and-cli.md#verified-review) and updates the [extension installation example](architecture/agent-bus-extension.md).

- Version 0.5.4 restores [Git URL verification](architecture/wiki-contract.md#repository-ownership) in clean checkouts and checks push-only rewrites in the bare cache.

- Version 0.5.3 enforces [repository isolation](reference/mcp-and-cli.md#repository-isolation) and scopes [messages and queues](architecture/agent-bus-extension.md) to one checkout.

- Switched the [project and site](architecture/patterns.md) to the public `plugin-full` pack from `ryanhelms/rulebook-global-hub` and regenerated the lockfile and harness instructions.
- Version 0.5.2 fixes [inline Wiki navigation](architecture/wiki-contract.md#canonical-pages--ownership-rules) for roadmaps originally published with branch links.
- Version 0.5.1 skips [Wiki setup](architecture/wiki-contract.md#first-wiki-page) for private repositories on GitHub Free.
- Version 0.5.0 adds [GitHub preflight checks and project selection](reference/mcp-and-cli.md#github-preflight). Full sync can add newly created issues to the selected project.
- Updated the [setup workflow](architecture/wiki-contract.md#first-wiki-page) and [swarm procedure](architecture/tri-agent-swarm.md#before-a-run) to ask about all setup gaps together and recheck before writing.

## 2026-12-12

- Fixed [navigation for local and branch pages](architecture/wiki-contract.md#canonical-pages--ownership-rules) and documented how storage reports an unavailable data scanner.

- Version 0.4.2 keeps [blocked steps](reference/taxonomy.md) off the ready list, reports [repository lookup failures](reference/mcp-and-cli.md) to scripts and preserves [North Star titles and blank outcomes](architecture/wiki-contract.md).
- Northstar marks steps without a verdict as `unreviewed` and shows `not recorded` for missing transport in the [run log](architecture/wiki-contract.md#reading-the-run-log).
- Rulebook 0.8.0 now imports `AGENTS.md` through a Claude project rule. The repository passes strict plugin validation with project instructions outside the plugin root.
- Scoped [Dependabot registry access](architecture/patterns.md) to npm directories configured for GitHub Packages.
- Updated [site dependency sync](architecture/patterns.md) and its workflow generator to request a repository-scoped token from Helms AI Site Sync.
- Updated [package setup](architecture/patterns.md) to use the `@helms-ai` scope on GitHub Packages. Other dependencies continue to install from npm. Website provisioning now uses `Helms-AI/plugin-deploy-vault`.
- [Version 0.4.1](architecture/patterns.md) — The extension package and website now identify Helms-AI/northstar as their source repository.
- Updated the [website configuration](architecture/patterns.md) to point to `Helms-AI/northstar` after the GitHub transfer.
- Documented the [Northstar workbench and optional guide](architecture/patterns.md), shared Helms styles and locally served fonts.
- Added the dependency preview command, the guarantee that failed lookups leave manifests unchanged, and the verification and GitHub App token requirements for direct updates. The workflow falls back to a pull request when either requirement is unmet.
- Aligned the local dependency preview with the workflow. Both check only `site/`. Regenerating the workflow preserves that scope and `direct` mode.

## 2026-12-11

- Shipped `northstar` v0.4.0 Harness SPI Migration (`lib/runtime/spi-port.mts`, `lib/runtime/spi-provider.mts`, `capabilities.json`): migrated `detectEnvironment`/`detectEnvironmentAsync`, `AgentBusSubprocessWorker` + `dispatchWebhookDecisionViaSpi`, `WebhookRouter` + Cloudflare Worker `/webhooks/agent-messaging` (`MessagingWebhookVerifierStrategy`), `northstar-swarm`, and DLP hygiene gates to consume `agent-messaging@1` (`status`, `send`, `rooms`, `peers`, `webhook-verify`), `harness-discovery@1` (`detect`, `resolve-homes`), `agent-invocation@0.1` (`list-targets`, `invoke-turn`, `fanout`, `list-sessions`), and `dlp-sanitizer@0.1` (`scan-payload`, `redact-payload`) with clean fail-open/fail-closed fallbacks, and registered Northstar as a `context-provider@1` SPI provider (`spi-provider` / `spi-register`).
- Shipped `northstar` v0.3.0 Single-Authority Branch-First Storage (`refs/heads/northstar-roadmap`) + Reconciled GitHub Wiki Projection (`lib/core/storage.mts`, `lib/runtime/git-ref-store.mts`, `lib/runtime/roadmap-storage.mts`), zero-working-tree Git plumbing with CAS push leases, automatic byte-for-byte import of human `/wiki/Trajectory` edits with `Northstar-Source` / `Northstar-Imported-Wiki` trailers, `northstar_reconcile` (11 MCP tools), dynamic branch-vs-Wiki `resolvePageUrl`, `gollum` first-page reconciliation webhook rule, and browser-assisted `northstar-init` workflow.
- Added the production Cloudflare Webhook Router Worker (`worker/` with per-repo SQLite Durable Object `RepoRouterDO`, alarm-driven burst coalescing, fail-closed HMAC/allowlist admission, `/webhooks/agent-bus` endpoint, and `deploy-webhook-worker.yml`), added crash-safe disk-backed inbound spooling to `AgentBusSubprocessWorker`, corrected the `agent-bus` name-keyed `extensions` config schema, and recorded learnings from the first live tri-agent pilot swarm.
- Initialized canonical OKF 0.2 documentation bundle for `northstar` v0.1.0 covering the Universal GitHub Wiki Contract, Tri-Agent Swarm Protocol, Event-Driven EIP Webhook Router, GoF/EIP/Atomic Design strict TypeScript architecture, composable taxonomy, and MCP/CLI reference.
