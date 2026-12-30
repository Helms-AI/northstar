# Changelog

All notable changes to `northstar` will be documented in this file.

## [0.6.0] - 2026-12-30

### Added

- `northstar_init` (CLI and MCP) now enables GitHub Discussions by default via `enable_discussions` (`--enable-discussions` / `--no-enable-discussions`). It stays idempotent when already enabled and emits a non-fatal warning if the token lacks `Administration: write`.
- `northstar_init` (CLI and MCP) now creates the lightweight `northstar-roadmap-protection` branch ruleset targeting `refs/heads/northstar-roadmap` by default via `protect_roadmap_branch` (`--protect-roadmap-branch` / `--no-protect-roadmap-branch`). The ruleset enforces `deletion` and `non_fast_forward` only (no pull-request requirement, so direct fast-forward pushes keep working) and emits non-fatal warnings when permissions or plan lack ruleset access or when an existing ruleset drifted.
- `northstar_status` now reports `ruleset` state (`protected`, `missing`, `drifted`, or `unavailable`) for `northstar-roadmap-protection`.
- MCP `northstar_sync` now accepts `registry_path` with full parity to `northstar_validate` and CLI `sync --file`.

### Fixed

- Public path hygiene diagnostics now pinpoint the exact `stepId`, `field`, and bounded matched local path snippet for local absolute paths inside registries during validate, render, and sync, while keeping secrets redacted and keeping foreign repository identities opaque.

## 0.5.7 (2026-12-14)

- Install commands use the `helms-ai` marketplace name. The marketplace catalog was renamed from `ryanhelms`.

## [0.5.6] - 2026-12-13

### Fixed

- Bound long-running review history to 1,024 audit events and 256 dead letters. Preserve every rejection in the current merge so history rollover cannot hide a publication blocker.

## [0.5.5] - 2026-12-13

### Fixed

- Verify independent read-only reviews and same-session critique through `agent-invocation@0.1`. Use `execute: true` on `northstar_swarm_statement` or `swarm-statement --execute` for an explicit review. Prompt generation stays the default.
- Keep incomplete or conflicting reviews in preview. Bind verified publication to the original MCP session, reviewed evidence and canonical revision. Live sync of an existing roadmap requires the full base revision.
- Preserve holds and human pins, verify repository evidence before automated issue closure and report closure failures.
- Resolve owned local roadmap snapshots from a remote-tracking branch when needed. Omit optional documents that fail repository checks.

## [0.5.4] - 2026-12-13

### Fixed

- Restored branch and Wiki preflight in clean checkouts on Git 2.56.1. Northstar checks fetch and push rewrites without adding a remote.

## [0.5.3] - 2026-12-13

### Fixed

- CLI, MCP, context collection and roadmap storage reject conflicting checkout identities, foreign repository references and unsafe local paths. Sync checks issue ownership before editing.
- Restart the extension in each checkout. Use a separate local spool and join the lowercase `roadmap-<owner>_<repo>` room. The webhook worker rejects missing and conflicting repository identities.

## [0.5.2] - 2026-12-13

### Fixed

- Inline links between roadmap pages open the rendered GitHub Wiki pages. Reconcile an existing Wiki once to update its links without changing branch files.

## [0.5.1] - 2026-12-13

### Fixed

- Northstar automatically uses the roadmap branch for private repositories on GitHub Free and skips Wiki setup prompts.

## [0.5.0] - 2026-12-13

### Added

- Status, initialization, harvest and sync now report GitHub features, repository permissions, linked open projects and Projects API access in one preflight check.
- Initialization and sync pause before writing when setup is incomplete. After reviewing the findings, use `--allow-partial` to accept optional gaps. Required access and an explicitly selected project still need to pass.
- Choose a linked Projects v2 board by number or use `--project auto` when exactly one is eligible. Full sync can add issues created during the same run. Omit the selector or use `--project none` to skip enrollment.

## [0.4.2] - 2026-12-12

### Fixed

- Steps marked `blocked` stay off the ready list even after all dependencies ship.
- The `status` command exits with code 1 when repository lookup fails.
- Northstar preserves colons in North Star titles and reads the next objective separately when an outcome is blank.
- Steps without a verdict show `unreviewed`. The run log shows `not recorded` when the transport is missing.
- Local renders and `--wiki off` roadmaps link to the actual Markdown files. Custom sidebar links stay intact.
- Storage reports unavailable scanners separately from detected secrets and continues to block writes in both cases.

## [0.4.1] - 2026-12-12

- The extension package and website now identify Helms-AI/northstar as their source repository.

## [0.3.0] - 2026-12-11

### Added
- **Zero-Click Day-0 Canonical Storage (`refs/heads/northstar-roadmap`) + Reconciled GitHub Wiki Projection** (unanimous tri-agent Claude + Codex + Antigravity design):
  - Browser-native `lib/core/storage.mts` implementing 3-way ownership-classified reconciliation (`planReconcile`), optimistic concurrency (`checkBaseRevision`), Git trailer codecs (`Northstar-Source`, `Northstar-Imported-Wiki`), and dynamic `resolvePageUrl` Message Translator (links to `blob/northstar-roadmap/<Page>.md` on day 0 and switches idempotently to `/wiki/<Page>` once Wiki projection is confirmed current and conflict-free).
  - Zero-working-tree Git plumbing adapter (`lib/runtime/git-ref-store.mts`) with isolated bare caches, create-only/CAS push leases (`--force-with-lease`), lost-push-response recovery, and byte-for-byte preservation of `Home.md` and unrelated Wiki pages.
  - `RoadmapStorageService` (`lib/runtime/roadmap-storage.mts`) shared across all CLI and MCP entrypoints: zero-click orphan branch bootstrap (refusing empty repos and unrelated branches lacking `.northstar/store.json`), safe legacy Wiki adoption, automatic byte-for-byte import of consecutive human `/wiki/Trajectory` edits, explicit conflict/drift protection, and `--enable-wiki` / `--open-wiki` / `--wiki auto|off` / `--base-revision` flags.
  - New `northstar reconcile` CLI command and `northstar_reconcile` MCP tool (`11` MCP tools total).
  - Event-driven `wiki-page-reconcile` webhook rule on `gollum` events (including first-page `Home` creation) and interactive browser-assisted first-page workflow in `skills/northstar-init/SKILL.md`.

### Fixed
- Eliminated unsafe `rmSync` working-tree deletion on pull failure and global repo-name-colliding `/tmp/northstar-stage-*` writes during dry runs.
- Unified MCP registry loading (`northstar_status`, `northstar_harvest`, `northstar_step_upsert`, `northstar_sync`) through `RoadmapStorageService` so pre-Wiki operations work cleanly on day 0.

## [0.2.0] - 2026-12-11

### Added
- Production Cloudflare Webhook Router Worker (`worker/`) with per-repository SQLite Durable Object (`RepoRouterDO`), alarm-driven burst coalescing, fail-closed HMAC-SHA256 verification, repository allowlist, `/webhooks/agent-bus` endpoint, and fault-isolated Recipient List outbound dispatchers (`GitHubRepositoryDispatchAdapter`, `AgentBusIngressAdapter`), plus `.github/workflows/deploy-webhook-worker.yml`.
- Deployable & installable `northstar-bridge` `agent-bus` extension package (`scripts/package-extension.mts` + `.github/workflows/release-extension.yml`) emitting `northstar-bridge-vX.Y.Z.tar.gz`, `extension.json` (`schema_version: 1`, `protocol_version: 1`), and `checksums.txt` aligned with `agent-bus` NATS JetStream KV/Object Store persistence.
- Crash-safe disk-backed inbound spooling (`--spool` / `NORTHSTAR_EXTENSION_SPOOL`) in `AgentBusSubprocessWorker` with `ackInbound` deletion and `nackInbound`/restart recovery.

### Fixed
- Automatically close newly created `shipped` GitHub Issues during `northstar_sync`, and distinguish disabled wikis vs uninitialized wikis vs clone/auth failures.
- Aligned `northstar.helms.ai` workbench portfolio trigger (`>= 3 repositories`) with `Trajectory.md` and hardened headless Codex invocations with `--ignore-user-config`.

## [0.1.0] - 2026-12-11

### Added
- Browser-native strict TypeScript core (`lib/core/*.mts`) built on Gang of Four and Enterprise Integration Patterns with zero runtime dependencies.
- Universal 6-file GitHub Wiki contract (`_Sidebar.md`, `Trajectory.md`, `Roadmap.md`, `Roadmap-Registry.md`, `Roadmap-Ideas.md`, `Roadmap-Log.md`) with Mermaid dependency DAGs, critical path highlighting, and Impact vs. Effort quadrants.
- Full-auto multi-surface GitHub sync across Wikis, standardized Labels, Milestones, idempotent Issues, Discussions (GraphQL + emoji reaction steering), and Projects v2.
- Event-driven EIP Webhook Processor & Content-Based Router (`lib/core/webhook-router.mts`) with Web Crypto HMAC-SHA256 verification (GitHub + `agent-bus` replay-skew protection), delivery deduplication, bot anti-loop filtering, burst coalescing, and Cloudflare Worker `fetch` adapter.
- Native `agent-bus` `SubprocessExtension` worker (`node scripts/northstar.mts extension`, `SubprocessProtocolVersion = 1`) integrating with `agent-bus`'s `ExtensionHost` without modifying `agent-bus` core.
- Zero-dependency strict TypeScript MCP stdio server (`10` `northstar_*` tools + `4` resources) and CLI (`scripts/northstar.mts`).
- Six cross-harness skills (`northstar`, `northstar-init`, `northstar-swarm`, `northstar-steer`, `northstar-webhooks`, `northstar-automation`).
- Interactive Atomic Design frontend workbench (`site/src/`) on `@ryanhelms/tokens`, `@ryanhelms/ui`, and `@ryanhelms/docs` with canonical OKF 0.2 documentation portal.
