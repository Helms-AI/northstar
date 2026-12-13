---
type: Architecture
title: Design Patterns & Strict TypeScript
description: Browser-native strict TypeScript core, Gang of Four patterns, Enterprise Integration Patterns, and Atomic Design frontend architecture powering Northstar.
status: stable
tags: [architecture, typescript, gof, eip, atomic-design]
generated:
  by: process:codex
  at: "2026-12-13T20:42:00Z"
stale_after: "2027-06-11T20:42:00Z"
---

# Design Patterns & Strict TypeScript

Northstar runs **100% browser-native strict TypeScript** (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`, `verbatimModuleSyntax`) with zero runtime dependencies. Every file inside `lib/core/*.mts` has zero `node:*` imports (enforced by automated tests) so the exact same domain core runs in Node 24 natively, Cloudflare Workers, and the browser frontend under `site/src/`.

## Gang of Four (GoF) Patterns

- **Facade:** `RoadmapCoreFacade` (`lib/core/facade.mts`), `NorthstarRuntimeFacade` (`lib/runtime/github-adapter.mts`), and `RoadmapExplorerFacade` (`site/src/state/roadmapExplorerFacade.ts`).
- **Strategy & Fixed Registry Factories:** `RENDERER_REGISTRY` (`ArtifactRendererStrategy`), `AUTONOMY_POLICY_REGISTRY` (`AutonomyPolicyStrategy`), and `DEFAULT_WEBHOOK_RULES` (`WebhookRuleStrategy`).
- **Chain of Responsibility:** `ValidationPipeline` (`SchemaValidationStage` → `ReferenceIntegrityStage` → `AcyclicDagStage`) plus webhook admission stages.
- **Command & Memento:** Declarative `SyncCommand[]` plans and `RegistryHistoryCaretaker` (`RegistryMemento` snapshots via `structuredClone` for diffing and undo).
- **Observer:** Browser-native `EventTarget`-backed `DomainEventBus`.
- **Composite:** `PortfolioComposite` → `HorizonComposite` → `StepLeaf` recursive progress rollup.

## Enterprise Integration Patterns

- **Envelope Wrapper:** Immutable `NorthstarEnvelope<TPayload>` carrying `correlationId`, `causationId`, `producer`, and `channel`.
- **Channel Adapter:** `GitHubWikiChannelAdapter`, `gh` CLI Issues/Discussions/Projects adapters, and `createWebhookFetchHandler`.
- **Scatter-Gather & Aggregator:** Tri-agent Round 1/Round 2 coordination, `ProposalAggregator`, and `WebhookBurstAggregator`.
- **Content-Based Router & Recipient List:** `SyncCommandRouter` and `WebhookProcessor`.
- **Idempotent Receiver / Deduplicator:** `IdempotencyLedger` (`X-GitHub-Delivery`) and `<!-- roadmap-id: rm-NNN -->` body correlation markers.
- **Message Filter, Dead Letter Channel, Wire Tap & Control Bus:** Bot anti-loop filtering, `DeadLetterChannel`, `AuditWireTap`, and `AutonomyPolicyStrategy` + `human_pin` protection. Each facade retains the latest 1,024 audit events and 256 dead letters in chronological order. Each merge returns every rejection from that batch, even when it exceeds the history limit. Publication checks use the full batch.

## Atomic Design Frontend (`site/src/`)

`App` opens `NorthstarSitePage` by default. Its `NorthstarSiteTemplate` keeps the interactive roadmap, pin and undo controls, and webhook simulator on the landing page. Passing a local `GuideExtension` to `App` opts into `GuideSite`. The extension supplies navigation, searchable entries and a page renderer. Both paths use the same Northstar documentation at `/docs`.

| Layer | Components |
| --- | --- |
| Atoms | `TierChip`, `StatusIndicator` |
| Molecules | `ScorecardCard`, `StepInspectorCard`, `WebhookEventCard` |
| Organisms | `InteractiveDagSvg`, `WebhookRouterWorkbench`, `NorthstarWorkbench`, `GuideSearch` |
| Templates | `NorthstarSiteTemplate`, `GuideSite`, `Shell` |
| Pages | `NorthstarSitePage` |

The site uses the shared Helms design system from `@helms-ai/tokens` and `@helms-ai/ui`, followed by `@helms-ai/docs` and local styles. The workbench uses square panels, theme tokens, visible keyboard focus and reduced-motion settings. The build serves Space Grotesk, Geist and Geist Mono locally as WOFF2 files and includes their Open Font Licenses.

## Preview and verify site dependency updates

Both `.rules/config.json` and `site/deploy.config.json` select the public `plugin-full` pack from [ryanhelms/rulebook-global-hub](https://github.com/ryanhelms/rulebook-global-hub). Review the commit and file hashes in `.rules/hub-lock.json` when refreshing the pack. Rulebook 0.8.0 imports `AGENTS.md` through `.claude/rules/rulebook-agent-instructions.md` so project instructions stay out of the plugin root.

Use [Helms-AI/northstar](https://github.com/Helms-AI/northstar) as the repository in both `site/plugin.site.json` and `site/deploy.config.json`. The shared packages use the `@helms-ai` scope.

With GitHub Packages read access, run `npm --prefix site run sync:deps -- --dry-run` from the repository root.

In `site/deploy.config.json`, `orgDeps.dirs` limits the preview to `site/package.json`. The dry run leaves the manifest and lockfile unchanged. When applying updates, the synchronizer resolves every eligible package before writing the manifest. If a lookup fails or returns an invalid version, check GitHub Packages read access and retry.

Helms AI Site Sync uses the `HELMS_SITE_APP_PRIVATE_KEY` Actions secret to request a token for this repository only. When adding a site, grant the repository access to both the app installation and the organization secret.

Dependabot checks the root package on npmjs.org and uses GitHub Packages for `/site` only.

The `sync-ryanhelms-deps` workflow checks `site/` on package notifications, daily at 07:00 UTC and on manual runs. Regenerating the workflow preserves `orgDeps.dirs` and `orgDeps.commitMode` from `site/deploy.config.json`.

With `orgDeps.commitMode` set to `direct`, the workflow pushes updates to `main` only if installation, type checking, tests and the build all pass and GitHub issues an App token. If verification fails or the token is unavailable, the workflow opens or updates a pull request for review.

## Related Concepts

- [Universal Wiki Contract](wiki-contract.md)
- [Event-Driven Webhook Router](webhook-router.md)
- [MCP Tools & CLI Reference](../reference/mcp-and-cli.md)
