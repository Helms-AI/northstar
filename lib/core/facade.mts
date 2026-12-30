// GoF Facade: RoadmapCoreFacade unifies all browser-native core collaborators
// (ValidationPipeline, DAG Analyzer, Composite Tree, Registry Codec, Memento Caretaker,
// ProposalAggregator, SyncCommandRouter, Renderers, WebhookProcessor, and EventBus)
// for both the browser frontend (site/) and the Node 24 runtime (lib/runtime/).

import { analyzeGraph, buildRoadmapComposite, type PortfolioComposite } from './dag.mts';
import {
  ProposalAggregator,
  SyncCommandRouter,
  buildAgentPrompts,
  reconcileHumanPins,
  type ReconcileDiscussionInput,
  type ReconcileIssueInput,
} from './eip-orchestration.mts';
import { AuditWireTap, DomainEventBus } from './event-bus.mts';
import { RegistryHistoryCaretaker } from './memento.mts';
import { DeadLetterChannel, scanPayloadMap, scanRegistryForLeaks, validateRegistry } from './pipeline.mts';
import { parseRegistryMarkdown, renderRegistryMarkdown } from './registry-codec.mts';
import {
  prependLogEntry,
  renderIdeasMarkdown,
  renderRoadmapMarkdown,
  renderSidebar,
  renderSwarmStatement,
  type SwarmStatementInput,
} from './renderers.mts';
import {
  checkBaseRevision,
  planReconcile,
  resolveAllPageUrls,
  resolvePageUrl,
  type ReconcileInput,
  type ReconcilePlan,
} from './storage.mts';
import {
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PEER_MODE,
  DEFAULT_PROMOTE_TIERS,
  type AutonomyMode,
  type GraphAnalysis,
  type PageLinkStyle,
  type ProposalInput,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type StepTier,
  type SyncCommand,
  type ValidationResult,
} from './types.mts';
import { WebhookProcessor, type IncomingWebhookRequest, type WebhookRoutingDecision } from './webhook-router.mts';

export class RoadmapCoreFacade {
  readonly bus: DomainEventBus;
  readonly dlq: DeadLetterChannel;
  readonly history: RegistryHistoryCaretaker;
  readonly wireTap: AuditWireTap;
  readonly #aggregator: ProposalAggregator;
  readonly #commandRouter: SyncCommandRouter;
  readonly #webhookProcessor: WebhookProcessor;

  constructor(options: { readonly webhookSecret?: string | undefined } = {}) {
    this.bus = new DomainEventBus();
    this.dlq = new DeadLetterChannel(this.bus);
    this.history = new RegistryHistoryCaretaker(25);
    this.wireTap = new AuditWireTap(this.bus);
    this.#aggregator = new ProposalAggregator({ dlq: this.dlq, bus: this.bus });
    this.#commandRouter = new SyncCommandRouter();
    this.#webhookProcessor = new WebhookProcessor({
      dlq: this.dlq,
      bus: this.bus,
      webhookSecret: options.webhookSecret,
    });
  }

  parseRegistry(markdown: string): RoadmapRegistry {
    return parseRegistryMarkdown(markdown);
  }

  validate(registry: RoadmapRegistry | RoadmapRegistryInput): {
    readonly ok: boolean;
    readonly validation: ValidationResult;
    readonly hygiene: ReturnType<typeof scanPayloadMap>;
    readonly analysis: GraphAnalysis;
  } {
    const validation = validateRegistry(registry, this.bus);
    const analysis = analyzeGraph(registry);
    const findings = scanRegistryForLeaks(registry, 'Roadmap-Registry.md');
    const hygiene = { ok: findings.length === 0, findings, provider: 'builtin-regex-fallback' };
    return { ok: validation.ok && hygiene.ok, validation, hygiene, analysis };
  }

  composite(registry: RoadmapRegistry | RoadmapRegistryInput): PortfolioComposite {
    return buildRoadmapComposite(registry);
  }

  reconcile(
    registry: RoadmapRegistry | RoadmapRegistryInput,
    issues: readonly ReconcileIssueInput[],
    discussions: readonly ReconcileDiscussionInput[],
  ) {
    const result = reconcileHumanPins(registry, issues, discussions, this.bus);
    this.history.capture(result.registry, 'reconcile-human-pins');
    return result;
  }

  merge(registry: RoadmapRegistry | RoadmapRegistryInput, proposals: readonly ProposalInput[], today?: string) {
    const result = this.#aggregator.aggregate(registry, { proposals, today });
    this.history.capture(result.registry, 'merge-proposals');
    return result;
  }

  renderWikiBundle(
    registry: RoadmapRegistry | RoadmapRegistryInput,
    options: {
      readonly existingSidebar?: string | undefined;
      readonly links?: PageLinkStyle | undefined;
      readonly existingLog?: string | undefined;
      readonly delta?: Parameters<typeof renderRoadmapMarkdown>[2] extends infer O ? (O extends { delta?: infer D } ? D : never) : never;
      readonly driftNotes?: readonly string[] | undefined;
      readonly trajectoryProposals?: readonly string[] | undefined;
      readonly questions?: readonly string[] | undefined;
      readonly transport?: string | undefined;
      readonly focus?: string | undefined;
      readonly notes?: string | undefined;
    } = {},
  ) {
    const validation = validateRegistry(registry, this.bus);
    const analysis = analyzeGraph(registry);
    const files: Record<string, string> = {
      '_Sidebar.md': renderSidebar(options.existingSidebar, options.links),
      'Roadmap-Registry.md': renderRegistryMarkdown(registry, options.links),
      'Roadmap.md': renderRoadmapMarkdown(registry, analysis, {
        links: options.links,
        delta: options.delta,
        driftNotes: options.driftNotes,
        runMeta: { transport: options.transport },
      }),
      'Roadmap-Ideas.md': renderIdeasMarkdown(registry, {
        links: options.links,
        trajectoryProposals: options.trajectoryProposals,
        questions: options.questions,
      }),
      'Roadmap-Log.md': prependLogEntry(options.existingLog, {
        sha: registry.last_analyzed_sha ?? 'HEAD',
        autonomyMode: registry.autonomy_mode ?? DEFAULT_AUTONOMY_MODE,
        transport: options.transport,
        focus: options.focus,
        shipped: options.delta?.shipped,
        added: options.delta?.added,
        promoted: options.delta?.promoted,
        resurfaced: options.delta?.resurfaced,
        decisionsNeeded: analysis.splits.map((s) => s.id),
        notes: options.notes,
      }),
    };
    const registryFindings = scanRegistryForLeaks(registry, 'Roadmap-Registry.md');
    const seen = new Set(registryFindings.map((f) => `${f.rule}\0${f.excerpt}`));
    const otherFiles: Record<string, string> = {};
    for (const [name, content] of Object.entries(files)) {
      if (name !== 'Roadmap-Registry.md') otherFiles[name] = content;
    }
    const otherScan = scanPayloadMap(otherFiles);
    const combined = [
      ...registryFindings,
      ...otherScan.findings.filter((f) => !seen.has(`${f.rule}\0${f.excerpt}`)),
    ];
    const hygiene = { ok: combined.length === 0, findings: combined, provider: 'builtin-regex-fallback' };
    return { ok: validation.ok && hygiene.ok, validation, hygiene, analysis, files };
  }

  planSyncCommands(options: {
    readonly registry: RoadmapRegistry;
    readonly autonomyMode?: AutonomyMode | undefined;
    readonly promoteTiers?: readonly StepTier[] | undefined;
    readonly useDiscussions?: boolean | undefined;
    readonly discussionsEnabled?: boolean | undefined;
    readonly projectNumber?: string | null | undefined;
    readonly existingIssueByStep?: ReadonlyMap<string, number> | undefined;
    readonly existingDiscussionByStep?: ReadonlySet<string> | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  }): SyncCommand[] {
    const commands = this.#commandRouter.plan(options);
    this.bus.emit('sync:planned', {
      repo: options.registry.repo,
      autonomyMode: options.autonomyMode ?? DEFAULT_AUTONOMY_MODE,
      commandCount: commands.length,
    });
    return commands;
  }

  buildSwarmBundle(input: SwarmStatementInput = {}) {
    const config = {
      repo: input.repo ?? 'auto-detect',
      autonomyMode: input.autonomyMode ?? DEFAULT_AUTONOMY_MODE,
      peerMode: input.peerMode ?? DEFAULT_PEER_MODE,
      focusPrompt: input.focusPrompt ?? 'General roadmap evolution, shipped verification, dependency audit, and fresh North Star brainstorming.',
      promoteTiers: input.promoteTiers ?? [...DEFAULT_PROMOTE_TIERS],
      useDiscussions: input.useDiscussions ?? true,
      projectNumber: input.projectNumber ?? 'auto',
    };
    return {
      config,
      swarmStatement: renderSwarmStatement(config),
      agentPrompts: buildAgentPrompts({ repo: config.repo, focusPrompt: config.focusPrompt }),
    };
  }

  async routeWebhook(req: IncomingWebhookRequest): Promise<WebhookRoutingDecision> {
    return this.#webhookProcessor.process(req);
  }

  planStorageReconcile(input: ReconcileInput): ReconcilePlan {
    return planReconcile(input);
  }

  resolvePageUrl(
    repo: string,
    pageFile: string,
    options: {
      readonly wikiReadyAndCurrent: boolean;
      readonly branch?: string | undefined;
      readonly conflictedOrDriftedPages?: ReadonlySet<string> | undefined;
    },
  ): string {
    return resolvePageUrl(repo, pageFile, options);
  }

  resolveAllPageUrls(
    repo: string,
    options: {
      readonly wikiReadyAndCurrent: boolean;
      readonly branch?: string | undefined;
      readonly conflictedOrDriftedPages?: ReadonlySet<string> | undefined;
    },
  ): Record<string, string> {
    return resolveAllPageUrls(repo, options);
  }

  checkBaseRevision(expected: string | null | undefined, actual: string | null) {
    return checkBaseRevision(expected, actual);
  }
}
