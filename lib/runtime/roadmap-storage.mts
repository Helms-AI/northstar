import { workspaceRepo } from './workspace.mts';
import { checkPayload, repositoryKey, requireIsolation } from '../core/repository-isolation.mts';
// RoadmapStorageService (GoF Facade over GitRefStore + pure core storage reconciler).
// Enforces the Single-Authority Consensus Model:
//   - `refs/heads/northstar-roadmap` is always the canonical SSOT (bootstraps zero-click on day 0).
//   - GitHub Wiki (`/wiki/*`) is an optional reconciled projection with safe byte-for-byte
//     import of unilateral human `Trajectory.md` edits and explicit conflict preservation.

import { execFileSync } from 'node:child_process';
import os from 'node:os';
import type { DomainEventBus } from '../core/event-bus.mts';
import { formatHygieneFindingsSummary, validateRegistry } from '../core/pipeline.mts';
import { parseRegistryMarkdown, parseTrajectoryNorthStars } from '../core/registry-codec.mts';
import { renderTrajectoryTemplate } from '../core/renderers.mts';
import { SpiDlpSanitizerPipeline } from './spi-port.mts';
import {
  TRAILER_SOURCE_SHA,
  TRAILER_TRAJECTORY_IMPORT,
  branchNameFromRef,
  checkBaseRevision,
  parseStoreMarker,
  planReconcile,
  resolveAllPageUrls,
  resolveStorageNextAction,
  serializeStoreMarker,
} from '../core/storage.mts';
import {
  DEFAULT_ROADMAP_REF,
  STANDARD_WIKI_FILES,
  STORE_MARKER_FILE,
  type NorthStarObjective,
  type PageMap,
  type PayloadSanitizerPort,
  type PayloadScanResult,
  type ProjectionState,
  type ReconcileConflictEntry,
  type ReconcileDriftEntry,
  type RoadmapRegistry,
  type StorageStatusSummary,
  type WikiProbeState,
  type WikiProjectionMode,
} from '../core/types.mts';
import { GitRefStore, defaultGitCacheDir } from './git-ref-store.mts';

export interface StorageRepoTarget {
  readonly repo: string;
  readonly hasWikiEnabled: boolean;
  readonly wikiPlanLimited?: boolean;
  readonly defaultBranch: string | null;
  readonly description?: string | undefined;
}

export function resolveWikiMode(repo: StorageRepoTarget, requested: WikiProjectionMode = 'auto'): WikiProjectionMode {
  return repo.wikiPlanLimited ? 'off' : requested;
}

export interface StorageServiceDependencies {
  readonly branchRemoteUrlForRepo?: ((repo: string) => string) | undefined;
  readonly wikiRemoteUrlForRepo?: ((repo: string) => string) | undefined;
  readonly cacheRoot?: string | undefined;
  readonly enableWikiFn?: ((repo: string) => { readonly ok: boolean; readonly enabled: boolean; readonly error?: string }) | undefined;
  readonly bus?: DomainEventBus | undefined;
  readonly maxRetries?: number | undefined;
  readonly dlpSanitizer?: PayloadSanitizerPort | undefined;
}

export interface EnableWikiResult {
  readonly ok: boolean;
  readonly enabled: boolean;
  readonly alreadyEnabled?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface CanonicalLoadResult {
  readonly pendingImport?: boolean;
  readonly ok: boolean;
  readonly initialized: boolean;
  readonly revision: string | null;
  readonly pages: PageMap;
  readonly registry: RoadmapRegistry | null;
  readonly trajectory: string | null;
  readonly registryParseError: string | null;
  readonly importedTrajectory: boolean;
  readonly storage: StorageStatusSummary;
  readonly error?: string | undefined;
}

function scanFailureMessage(scan: PayloadScanResult, findingMessage: string): string {
  if (!scan.failClosed) {
    const detail = formatHygieneFindingsSummary(scan.findings) || scan.findings.map((f) => f.rule).join(', ');
    return `${findingMessage} (${detail})`;
  }
  // A provider failure can carry raw stderr or payload excerpts. Only disclose a valid harness-spi ID.
  const id = scan.provider;
  const provider = typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && !id.includes('..')
    ? ` (provider ${id})` : '';
  return `DLP scan unavailable${provider}. Write blocked.`;
}

function defaultEnableWikiViaGh(repo: string): EnableWikiResult {
  workspaceRepo(process.cwd(), repo);
  try {
    execFileSync('gh', ['api', '-X', 'PATCH', `repos/${repo}`, '-F', 'has_wiki=true', '--jq', '.has_wiki'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    const verify = execFileSync('gh', ['api', `repos/${repo}`, '--jq', '.has_wiki'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    }).trim();
    const enabled = verify === 'true';
    return enabled
      ? { ok: true, enabled: true }
      : { ok: false, enabled: false, error: `GitHub API did not enable Wiki on ${repo}` };
  } catch (err) {
    const e = err as { stderr?: unknown; message?: string };
    return {
      ok: false,
      enabled: false,
      error: String(e.stderr ?? e.message ?? 'Unable to enable Wiki via GitHub API (requires Administration: write)').trim(),
    };
  }
}

export class RoadmapStorageService {
  readonly #branchRemoteUrl: (repo: string) => string;
  readonly #wikiRemoteUrl: (repo: string) => string;
  readonly #cacheRoot: string;
  readonly #enableWikiFn: (repo: string) => EnableWikiResult;
  readonly #bus: DomainEventBus | undefined;
  readonly #maxRetries: number;
  readonly #dlpSanitizer: PayloadSanitizerPort;

  constructor(deps: StorageServiceDependencies = {}) {
    this.#branchRemoteUrl = deps.branchRemoteUrlForRepo ?? ((repo) => `https://github.com/${repo}.git`);
    this.#wikiRemoteUrl = deps.wikiRemoteUrlForRepo ?? ((repo) => `https://github.com/${repo}.wiki.git`);
    this.#cacheRoot = deps.cacheRoot ?? os.tmpdir();
    this.#enableWikiFn = deps.enableWikiFn ?? defaultEnableWikiViaGh;
    this.#bus = deps.bus;
    this.#maxRetries = deps.maxRetries ?? 3;
    this.#dlpSanitizer = deps.dlpSanitizer ?? new SpiDlpSanitizerPipeline();
  }

  private storesFor(repo: string): { readonly branchStore: GitRefStore; readonly wikiStore: GitRefStore } {
    repositoryKey(repo);
    return {
      branchStore: new GitRefStore({
        repo,
        remoteUrl: this.#branchRemoteUrl(repo),
        cacheDir: defaultGitCacheDir(repo, 'branch', this.#cacheRoot),
      }),
      wikiStore: new GitRefStore({
        repo,
        remoteUrl: this.#wikiRemoteUrl(repo),
        cacheDir: defaultGitCacheDir(repo, 'wiki', this.#cacheRoot),
      }),
    };
  }

  private probeWikiState(repoTarget: StorageRepoTarget, wikiStore: GitRefStore, wikiMode: WikiProjectionMode): {
    readonly state: WikiProbeState;
    readonly defaultRef: string | null;
    readonly headSha: string | null;
    readonly message: string | null;
  } {
    if (wikiMode === 'off') {
      return {
        state: 'skipped',
        defaultRef: null,
        headSha: null,
        message: repoTarget.wikiPlanLimited
          ? 'GitHub Free does not include private Wikis. Using the roadmap branch.'
          : 'Wiki projection skipped (--wiki off).',
      };
    }
    if (!repoTarget.hasWikiEnabled) {
      return {
        state: 'disabled',
        defaultRef: null,
        headSha: null,
        message: `GitHub Wiki is disabled on ${repoTarget.repo}. Run with --enable-wiki (requires repo admin) or enable Wikis in repository settings.`,
      };
    }
    const probe = wikiStore.probe('HEAD');
    if (probe.reachable) {
      return {
        state: 'ready',
        defaultRef: probe.defaultRef ?? 'refs/heads/master',
        headSha: probe.headSha,
        message: null,
      };
    }
    if (probe.notFound) {
      return {
        state: 'uninitialized',
        defaultRef: null,
        headSha: null,
        message: `GitHub Wiki for ${repoTarget.repo} needs its first page saved once at https://github.com/${repoTarget.repo}/wiki before Wiki projection can publish. Canonical branch storage is active.`,
      };
    }
    return {
      state: 'error',
      defaultRef: null,
      headSha: null,
      message: `Unable to probe GitHub Wiki for ${repoTarget.repo}: ${probe.stderr || 'access or network error'}`,
    };
  }

  private buildStatusSummary(input: {
    readonly repoTarget: StorageRepoTarget;
    readonly canonicalRef: string;
    readonly canonicalSha: string | null;
    readonly initialized: boolean;
    readonly created?: boolean | undefined;
    readonly wikiState: WikiProbeState;
    readonly projectionState: ProjectionState;
    readonly published?: readonly string[] | undefined;
    readonly imported?: readonly string[] | undefined;
    readonly drift?: readonly ReconcileDriftEntry[] | undefined;
    readonly conflicts?: readonly ReconcileConflictEntry[] | undefined;
    readonly message?: string | null | undefined;
  }): StorageStatusSummary {
    const branch = branchNameFromRef(input.canonicalRef);
    const drift = input.drift ?? [];
    const conflicts = input.conflicts ?? [];
    const affected = new Set<string>([...drift.map((d) => d.page), ...conflicts.map((c) => c.page)]);
    const wikiReadyAndCurrent =
      input.wikiState === 'ready' && (input.projectionState === 'current' || input.projectionState === 'degraded' || input.projectionState === 'conflict');
    const pageUrls = resolveAllPageUrls(input.repoTarget.repo, {
      wikiReadyAndCurrent: input.wikiState === 'ready' && input.projectionState === 'current' && affected.size === 0,
      branch,
      conflictedOrDriftedPages: wikiReadyAndCurrent ? affected : undefined,
    });
    const nextAction = resolveStorageNextAction({
      hasWikiEnabled: input.repoTarget.hasWikiEnabled,
      wikiState: input.wikiState,
      conflicts,
    });
    return {
      canonicalRef: input.canonicalRef,
      canonicalBranch: branch,
      canonicalSha: input.canonicalSha,
      initialized: input.initialized,
      created: input.created,
      wikiState: input.wikiState,
      projectionState: input.projectionState,
      wikiUrl: `https://github.com/${input.repoTarget.repo}/wiki`,
      branchUrl: `https://github.com/${input.repoTarget.repo}/tree/${encodeURIComponent(branch)}`,
      pageUrls,
      published: input.published ?? [],
      imported: input.imported ?? [],
      drift,
      conflicts,
      nextAction,
      message: input.message ?? null,
    };
  }

  ensureWikiEnabled(repoTarget: StorageRepoTarget): EnableWikiResult {
    if (repoTarget.hasWikiEnabled) {
      return { ok: true, enabled: true, alreadyEnabled: true };
    }
    return this.#enableWikiFn(repoTarget.repo);
  }

  private resolveBaselinePages(
    branchStore: GitRefStore,
    branchRevision: string | null,
    wikiStore: GitRefStore,
    wikiRevision: string | null,
  ): PageMap | null {
    if (!wikiRevision) return null;
    const projected = wikiStore.findLastProjectionBaseline(wikiRevision);
    const baselinePages: Record<string, string> = projected ? { ...projected.pages } : {};
    let hasAnyBaseline = Boolean(projected);

    // If the canonical branch recently imported a human Trajectory edit from Wiki commit W_imp,
    // and W_imp is an ancestor of current wikiRevision (and newer than projected), use W_imp's Trajectory
    // as the exact Trajectory baseline so consecutive human Wiki edits never trigger false conflicts.
    if (branchRevision) {
      const impSha = branchStore.findLastImportedWikiSha(branchRevision);
      if (impSha && wikiStore.isAncestor(impSha, wikiRevision)) {
        const isNewerThanProjected =
          !projected || (projected.baselineCommitSha !== impSha && wikiStore.isAncestor(projected.baselineCommitSha, impSha));
        if (isNewerThanProjected) {
          const impPages = wikiStore.readTreePages(impSha, true);
          if (impPages[STANDARD_WIKI_FILES.trajectory] !== undefined) {
            baselinePages[STANDARD_WIKI_FILES.trajectory] = impPages[STANDARD_WIKI_FILES.trajectory]!;
            hasAnyBaseline = true;
          }
        }
      }
    }

    return hasAnyBaseline ? baselinePages : null;
  }

  /** Strictly read-only inspection of canonical branch and Wiki projection status. Zero remote writes. */
  probeStatus(
    repoTarget: StorageRepoTarget,
    options: { readonly ref?: string | undefined; readonly wikiMode?: WikiProjectionMode | undefined } = {},
  ): CanonicalLoadResult {
    const ref = options.ref ?? DEFAULT_ROADMAP_REF;
    requireIsolation(ref === DEFAULT_ROADMAP_REF);
    checkPayload(repoTarget.repo, options);
    const wikiMode = resolveWikiMode(repoTarget, options.wikiMode);
    const { branchStore, wikiStore } = this.storesFor(repoTarget.repo);

    const branchSnap = branchStore.readSnapshot(ref, { onlyManagedPaths: true });
    const wikiProbe = this.probeWikiState(repoTarget, wikiStore, wikiMode);

    if (!branchSnap.ok) {
      return {
        ok: false,
        initialized: false,
        revision: null,
        pages: {},
        registry: null,
        trajectory: null,
        registryParseError: null,
        importedTrajectory: false,
        storage: this.buildStatusSummary({
          repoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: wikiProbe.state,
          projectionState: 'unavailable',
          message: branchSnap.error ?? 'Unable to read canonical roadmap branch',
        }),
        error: branchSnap.error,
      };
    }

    if (branchSnap.exists) {
      const marker = parseStoreMarker(branchSnap.pages[STORE_MARKER_FILE]);
      if (!marker || marker.repo !== repoTarget.repo) {
        const msg = `Branch ${ref} already exists on ${repoTarget.repo} without a valid ${STORE_MARKER_FILE} Northstar ownership marker; refusing to adopt an unrelated branch.`;
        return {
          ok: false,
          initialized: false,
          revision: branchSnap.revision,
          pages: {},
          registry: null,
          trajectory: null,
          registryParseError: null,
          importedTrajectory: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: branchSnap.revision,
            initialized: false,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: msg,
          }),
          error: msg,
        };
      }
    }

    let pages: PageMap = branchSnap.exists ? branchSnap.pages : {};
    let projectionState: ProjectionState = wikiMode === 'off' ? 'skipped' : wikiProbe.state === 'ready' ? 'degraded' : 'unavailable';
    let drift: ReconcileDriftEntry[] = [];
    let conflicts: ReconcileConflictEntry[] = [];
    let pendingImport = false;

    if (wikiMode !== 'off' && wikiProbe.state === 'ready' && wikiProbe.defaultRef) {
      const wikiSnap = wikiStore.readSnapshot(wikiProbe.defaultRef, { onlyManagedPaths: true });
      if (wikiSnap.ok && wikiSnap.exists) {
        if (!branchSnap.exists) {
          pages = wikiSnap.pages;
        } else {
          const baselinePages = this.resolveBaselinePages(branchStore, branchSnap.revision, wikiStore, wikiSnap.revision);
          const plan = planReconcile({
            branchPages: branchSnap.pages,
            branchRevision: branchSnap.revision,
            wikiPages: wikiSnap.pages,
            wikiRevision: wikiSnap.revision,
            baselinePages,
          });
          drift = plan.drift;
          conflicts = plan.conflicts;
          pendingImport = plan.importTrajectory !== null;
          projectionState = plan.converged ? 'current' : plan.projectionState;
        }
      }
    }

    let registry: RoadmapRegistry | null = null;
    let registryParseError: string | null = null;
    const rawRegistry = pages[STANDARD_WIKI_FILES.registry];
    if (rawRegistry) {
      try {
        registry = parseRegistryMarkdown(rawRegistry);
      } catch (e) {
        registryParseError = e instanceof Error ? e.message : String(e);
      }
    }
    if (registry) checkPayload(repoTarget.repo, registry);
    const trajectory = pages[STANDARD_WIKI_FILES.trajectory] ?? null;
    if (registry && trajectory) {
      const parsedNs = parseTrajectoryNorthStars(trajectory);
      if (parsedNs.length > 0 && registry.north_stars.length === 0) {
        registry.north_stars = parsedNs;
      }
    }

    return {
      ok: true,
      initialized: branchSnap.exists,
      revision: branchSnap.revision,
      pendingImport,
      pages,
      registry,
      trajectory,
      registryParseError,
      importedTrajectory: false,
      storage: this.buildStatusSummary({
        repoTarget,
        canonicalRef: ref,
        canonicalSha: branchSnap.revision,
        initialized: branchSnap.exists,
        wikiState: wikiProbe.state,
        projectionState,
        drift,
        conflicts,
        message: wikiProbe.message,
      }),
    };
  }

  /**
   * Zero-click day-0 orphan branch bootstrap:
   * - Refuses empty repo (no default branch) and refuses unrelated branch collision (no marker).
   * - Imports readable valid legacy Wiki pages byte-for-byte on first adoption; refuses malformed legacy Wiki.
   * - Creates orphan root with create-only CAS lease (`--force-with-lease=<ref>:`) and handles concurrent init.
   */
  bootstrap(
    repoTarget: StorageRepoTarget,
    options: {
      readonly ref?: string | undefined;
      readonly wikiMode?: WikiProjectionMode | undefined;
      readonly enableWiki?: boolean | undefined;
      readonly vision?: string | undefined;
      readonly trajectory?: string | undefined;
      readonly northStars?: readonly NorthStarObjective[] | undefined;
      readonly nonGoals?: readonly string[] | undefined;
      readonly renderInitialBundle: (input: {
        readonly registry: RoadmapRegistry | null;
        readonly trajectory: string;
        readonly existingSidebar?: string | undefined;
        readonly existingLog?: string | undefined;
      }) => { readonly ok: boolean; readonly files: Record<string, string>; readonly error?: string | undefined };
      readonly dryRun?: boolean | undefined;
      readonly push?: boolean | undefined;
    },
  ): {
    readonly ok: boolean;
    readonly storage: StorageStatusSummary;
    readonly enableWikiResult?: EnableWikiResult | undefined;
    readonly files: readonly string[];
    readonly error?: string | undefined;
  } {
    const ref = options.ref ?? DEFAULT_ROADMAP_REF;
    requireIsolation(ref === DEFAULT_ROADMAP_REF);
    checkPayload(repoTarget.repo, options);
    const wikiMode = resolveWikiMode(repoTarget, options.wikiMode);
    const dryRun = Boolean(options.dryRun);
    const shouldPush = !dryRun && options.push !== false;

    if (options.wikiMode === 'off' && options.enableWiki) {
      const err = 'Cannot combine --wiki off with --enable-wiki';
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: repoTarget.hasWikiEnabled ? 'uninitialized' : 'disabled',
          projectionState: 'skipped',
          message: err,
        }),
        files: [],
        error: err,
      };
    }

    const { branchStore, wikiStore } = this.storesFor(repoTarget.repo);

    // Optionally enable GitHub Wiki via REST API when explicitly requested
    let effectiveRepoTarget = repoTarget;
    let enableWikiResult: EnableWikiResult | undefined;
    if (wikiMode !== 'off' && options.enableWiki && !repoTarget.hasWikiEnabled) {
      if (dryRun || !shouldPush) {
        enableWikiResult = { ok: true, enabled: false };
      } else {
        enableWikiResult = this.ensureWikiEnabled(repoTarget);
        if (!enableWikiResult.ok || !enableWikiResult.enabled) {
          const error = enableWikiResult.error ?? 'GitHub did not confirm Wiki enablement. Check repository access and plan eligibility.';
          return {
            ok: false,
            storage: this.buildStatusSummary({
              repoTarget, canonicalRef: ref, canonicalSha: null, initialized: false,
              wikiState: 'disabled', projectionState: 'unavailable', message: error,
            }),
            enableWikiResult,
            files: [],
            error,
          };
        }
        effectiveRepoTarget = { ...repoTarget, hasWikiEnabled: true };
      }
    }

    // Verify repository already has an existing default branch so northstar-roadmap never becomes default branch
    const headProbe = branchStore.probe('HEAD');
    if (!headProbe.reachable) {
      const err = `Unable to reach repository ${effectiveRepoTarget.repo}: ${headProbe.stderr || 'remote unreachable'}`;
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: 'error',
          projectionState: 'unavailable',
          message: err,
        }),
        enableWikiResult,
        files: [],
        error: err,
      };
    }
    if (!headProbe.headSha && !effectiveRepoTarget.defaultBranch) {
      const err = `Repository ${effectiveRepoTarget.repo} is empty (no default branch exists yet). Push an initial commit to the default branch before initializing ${ref}.`;
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: effectiveRepoTarget.hasWikiEnabled ? 'uninitialized' : 'disabled',
          projectionState: 'unavailable',
          message: err,
        }),
        enableWikiResult,
        files: [],
        error: err,
      };
    }

    // Check existing canonical branch first
    const existingBranch = branchStore.readSnapshot(ref, { onlyManagedPaths: true });
    if (existingBranch.ok && existingBranch.exists) {
      const marker = parseStoreMarker(existingBranch.pages[STORE_MARKER_FILE]);
      if (!marker || marker.repo !== effectiveRepoTarget.repo) {
        const err = `Branch ${ref} already exists without a valid ${STORE_MARKER_FILE} marker for ${effectiveRepoTarget.repo}; refusing to overwrite an unrelated branch.`;
        return {
          ok: false,
          storage: this.buildStatusSummary({
            repoTarget: effectiveRepoTarget,
            canonicalRef: ref,
            canonicalSha: existingBranch.revision,
            initialized: false,
            wikiState: effectiveRepoTarget.hasWikiEnabled ? 'uninitialized' : 'disabled',
            projectionState: 'unavailable',
            message: err,
          }),
          enableWikiResult,
          files: [],
          error: err,
        };
      }
      // Already initialized — reconcile with Wiki if enabled
      const rec = this.reconcile(effectiveRepoTarget, { ref, wikiMode, dryRun, push: shouldPush });
      return {
        ok: rec.ok,
        storage: { ...rec.storage, created: false },
        enableWikiResult,
        files: Object.keys(existingBranch.pages),
        error: rec.error,
      };
    }

    // First-time adoption: probe Wiki to see if legacy Northstar pages exist
    const wikiProbe = this.probeWikiState(effectiveRepoTarget, wikiStore, wikiMode);
    if (wikiMode !== 'off' && wikiProbe.state === 'error') {
      const err = `Ambiguous Wiki probe on first-time adoption (${wikiProbe.message}). Resolve Wiki access or pass --wiki off to bootstrap an isolated branch.`;
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: 'error',
          projectionState: 'unavailable',
          message: err,
        }),
        enableWikiResult,
        files: [],
        error: err,
      };
    }

    let legacyPages: PageMap = {};
    let legacyRegistry: RoadmapRegistry | null = null;
    let importedWikiSha: string | null = null;

    if (wikiMode !== 'off' && wikiProbe.state === 'ready' && wikiProbe.defaultRef) {
      const wikiSnap = wikiStore.readSnapshot(wikiProbe.defaultRef, { onlyManagedPaths: true });
      if (!wikiSnap.ok) {
        const err = `Failed to read existing Wiki on first adoption: ${wikiSnap.error}`;
        return {
          ok: false,
          storage: this.buildStatusSummary({
            repoTarget: effectiveRepoTarget,
            canonicalRef: ref,
            canonicalSha: null,
            initialized: false,
            wikiState: 'error',
            projectionState: 'unavailable',
            message: err,
          }),
          enableWikiResult,
          files: [],
          error: err,
        };
      }
      legacyPages = wikiSnap.pages;
      importedWikiSha = wikiSnap.revision;
      const rawLegacyReg = legacyPages[STANDARD_WIKI_FILES.registry];
      if (rawLegacyReg) {
        try {
          const parsed = parseRegistryMarkdown(rawLegacyReg);
          checkPayload(repoTarget.repo, parsed);
          const val = validateRegistry(parsed);
          if (!val.ok) {
            const err = `Legacy Wiki Roadmap-Registry.md failed validation: ${val.errors.join('; ')}`;
            return {
              ok: false,
              storage: this.buildStatusSummary({
                repoTarget: effectiveRepoTarget,
                canonicalRef: ref,
                canonicalSha: null,
                initialized: false,
                wikiState: 'ready',
                projectionState: 'conflict',
                message: err,
              }),
              enableWikiResult,
              files: [],
              error: err,
            };
          }
          legacyRegistry = parsed;
        } catch (e) {
          const err = `Legacy Wiki Roadmap-Registry.md could not be parsed: ${e instanceof Error ? e.message : String(e)}`;
          return {
            ok: false,
            storage: this.buildStatusSummary({
              repoTarget: effectiveRepoTarget,
              canonicalRef: ref,
              canonicalSha: null,
              initialized: false,
              wikiState: 'ready',
              projectionState: 'conflict',
              message: err,
            }),
            enableWikiResult,
            files: [],
            error: err,
          };
        }
      }
    }

    const trajectoryContent =
      legacyPages[STANDARD_WIKI_FILES.trajectory] ??
      options.trajectory ??
      renderTrajectoryTemplate({
        links: wikiMode === 'off' ? 'file' : 'wiki',
        repo: effectiveRepoTarget.repo,
        vision: options.vision || effectiveRepoTarget.description || '',
        northStars: options.northStars,
        nonGoals: options.nonGoals,
      });

    const bundle = options.renderInitialBundle({
      registry: legacyRegistry,
      trajectory: trajectoryContent,
      existingSidebar: legacyPages[STANDARD_WIKI_FILES.sidebar],
      existingLog: legacyPages[STANDARD_WIKI_FILES.log],
    });
    if (!bundle.ok) {
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: wikiProbe.state,
          projectionState: 'unavailable',
          message: bundle.error ?? 'Failed to render initial roadmap bundle',
        }),
        enableWikiResult,
        files: [],
        error: bundle.error,
      };
    }

    const filesToCommit: Record<string, string> = {
      ...bundle.files,
      [STANDARD_WIKI_FILES.trajectory]: trajectoryContent,
      [STORE_MARKER_FILE]: serializeStoreMarker(effectiveRepoTarget.repo),
    };
    checkPayload(repoTarget.repo, filesToCommit);
    const scan = this.#dlpSanitizer.scanPayloadMap(filesToCommit);
    if (!scan.ok) {
      const err = scanFailureMessage(scan, 'Public hygiene check failed before canonical branch creation');
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          wikiState: wikiProbe.state,
          projectionState: 'unavailable',
          message: err,
        }),
        enableWikiResult,
        files: Object.keys(filesToCommit),
        error: err,
      };
    }

    if (dryRun || !shouldPush) {
      return {
        ok: true,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: null,
          initialized: false,
          created: false,
          wikiState: wikiProbe.state,
          projectionState: wikiMode === 'off' ? 'skipped' : 'unavailable',
          message: dryRun ? 'Dry run: no remote branches or wiki commits were pushed.' : 'Push suppressed (--no-push).',
        }),
        enableWikiResult,
        files: Object.keys(filesToCommit),
      };
    }

    const commitRes = branchStore.commitPages({
      ref,
      expectedSha: null,
      createOnly: true,
      pages: filesToCommit,
      preserveExistingUnmanaged: false,
      message: 'northstar: bootstrap canonical roadmap storage',
      trailers: importedWikiSha ? { [TRAILER_TRAJECTORY_IMPORT]: importedWikiSha } : undefined,
      push: true,
    });

    if (!commitRes.ok) {
      // Handle concurrent init race: if another runner created the branch with a valid marker, treat as idempotent!
      if (commitRes.conflict) {
        const raced = branchStore.readSnapshot(ref, { onlyManagedPaths: true });
        const marker = raced.ok && raced.exists ? parseStoreMarker(raced.pages[STORE_MARKER_FILE]) : null;
        if (marker && marker.repo === effectiveRepoTarget.repo) {
          const rec = this.reconcile(effectiveRepoTarget, { ref, wikiMode, dryRun: false, push: true });
          return {
            ok: rec.ok,
            storage: { ...rec.storage, created: false },
            enableWikiResult,
            files: Object.keys(raced.pages),
            error: rec.error,
          };
        }
      }
      return {
        ok: false,
        storage: this.buildStatusSummary({
          repoTarget: effectiveRepoTarget,
          canonicalRef: ref,
          canonicalSha: commitRes.revision,
          initialized: false,
          wikiState: wikiProbe.state,
          projectionState: 'unavailable',
          message: commitRes.error ?? 'Failed to push orphan roadmap branch',
        }),
        enableWikiResult,
        files: Object.keys(filesToCommit),
        error: commitRes.error,
      };
    }

    if (commitRes.revision) {
      this.#bus?.emit('storage:committed', { repo: effectiveRepoTarget.repo, ref, revision: commitRes.revision });
    }

    // Project onto Wiki if Wiki is ready and mode is auto
    if (wikiMode !== 'off' && wikiProbe.state === 'ready') {
      const rec = this.reconcile(effectiveRepoTarget, { ref, wikiMode, dryRun: false, push: true });
      return {
        ok: true,
        storage: { ...rec.storage, created: true },
        enableWikiResult,
        files: Object.keys(filesToCommit),
      };
    }

    return {
      ok: true,
      storage: this.buildStatusSummary({
        repoTarget: effectiveRepoTarget,
        canonicalRef: ref,
        canonicalSha: commitRes.revision,
        initialized: true,
        created: true,
        wikiState: wikiProbe.state,
        projectionState: wikiMode === 'off' ? 'skipped' : 'unavailable',
        message: wikiProbe.message,
      }),
      enableWikiResult,
      files: Object.keys(filesToCommit),
    };
  }

  /**
   * Load canonical roadmap state from `refs/heads/northstar-roadmap`.
   * When Wiki is ready and `importWikiEdits` is true (default), imports unilateral human
   * `/wiki/Trajectory` edits into the canonical branch before returning the snapshot.
   */
  loadCanonical(
    repoTarget: StorageRepoTarget,
    options: {
      readonly ref?: string | undefined;
      readonly wikiMode?: WikiProjectionMode | undefined;
      readonly importWikiEdits?: boolean | undefined;
      readonly dryRun?: boolean | undefined;
    } = {},
  ): CanonicalLoadResult {
    const ref = options.ref ?? DEFAULT_ROADMAP_REF;
    requireIsolation(ref === DEFAULT_ROADMAP_REF);
    checkPayload(repoTarget.repo, options);
    const wikiMode = resolveWikiMode(repoTarget, options.wikiMode);
    if (options.importWikiEdits !== false && wikiMode !== 'off' && !options.dryRun) {
      const probe = this.probeStatus(repoTarget, { ref, wikiMode });
      if (probe.ok && probe.initialized && probe.storage.wikiState === 'ready') {
        const rec = this.reconcile(repoTarget, { ref, wikiMode, dryRun: false, push: true, importOnly: true });
        if (rec.importedTrajectory) {
          const fresh = this.probeStatus(repoTarget, { ref, wikiMode });
          return {
            ...fresh,
            importedTrajectory: true,
            storage: { ...fresh.storage, imported: rec.storage.imported },
          };
        }
        return {
          ...probe,
          storage: {
            ...probe.storage,
            drift: rec.storage.drift,
            conflicts: rec.storage.conflicts,
            projectionState: rec.storage.projectionState,
            nextAction: rec.storage.nextAction,
          },
        };
      }
      return probe;
    }
    return this.probeStatus(repoTarget, { ref, wikiMode });
  }

  /**
   * Save validated canonical bundle to `refs/heads/northstar-roadmap` with optimistic concurrency
   * (`baseRevision`), secret/path hygiene scan, CAS push, and optional Wiki projection.
   */
  saveCanonical(
    repoTarget: StorageRepoTarget,
    options: {
      readonly ref?: string | undefined;
      readonly baseRevision?: string | null | undefined;
      readonly files: Readonly<Record<string, string>>;
      readonly preserveCanonicalTrajectory?: boolean | undefined;
      readonly commitMessage: string;
      readonly wikiMode?: WikiProjectionMode | undefined;
      readonly dryRun?: boolean | undefined;
      readonly push?: boolean | undefined;
    },
  ): {
    readonly ok: boolean;
    readonly conflict?: 'stale-base' | 'concurrent-push' | undefined;
    readonly currentRevision?: string | null | undefined;
    readonly changed: boolean;
    readonly storage: StorageStatusSummary;
    readonly error?: string | undefined;
  } {
    const ref = options.ref ?? DEFAULT_ROADMAP_REF;
    requireIsolation(ref === DEFAULT_ROADMAP_REF);
    checkPayload(repoTarget.repo, options);
    const wikiMode = resolveWikiMode(repoTarget, options.wikiMode);
    const dryRun = Boolean(options.dryRun);
    const shouldPush = !dryRun && options.push !== false;
    const { branchStore, wikiStore } = this.storesFor(repoTarget.repo);

    for (let attempt = 0; attempt < this.#maxRetries; attempt += 1) {
      const snap = branchStore.readSnapshot(ref, { onlyManagedPaths: true });
      const wikiProbe = this.probeWikiState(repoTarget, wikiStore, wikiMode);
      if (!snap.ok) {
        return {
          ok: false,
          changed: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: null,
            initialized: false,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: snap.error,
          }),
          error: snap.error,
        };
      }

      if (snap.exists) {
        const marker = parseStoreMarker(snap.pages[STORE_MARKER_FILE]);
        if (!marker || marker.repo !== repoTarget.repo) {
          const err = `Branch ${ref} lacks a valid ${STORE_MARKER_FILE} Northstar marker; refusing write.`;
          return {
            ok: false,
            changed: false,
            storage: this.buildStatusSummary({
              repoTarget,
              canonicalRef: ref,
              canonicalSha: snap.revision,
              initialized: false,
              wikiState: wikiProbe.state,
              projectionState: 'unavailable',
              message: err,
            }),
            error: err,
          };
        }
      }

      const revCheck = checkBaseRevision(options.baseRevision, snap.revision);
      if (!revCheck.ok) {
        this.#bus?.emit('storage:conflict', { repo: repoTarget.repo, reason: 'stale-base' });
        return {
          ok: false,
          conflict: 'stale-base',
          currentRevision: revCheck.currentRevision,
          changed: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: snap.revision,
            initialized: snap.exists,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: `Stale base revision: expected ${revCheck.expectedRevision}, current is ${revCheck.currentRevision ?? 'none'}. Re-run harvest and retry.`,
          }),
          error: `Stale base revision: expected ${revCheck.expectedRevision}, current is ${revCheck.currentRevision ?? 'none'}`,
        };
      }

      const nextPages: Record<string, string> = {
        ...snap.pages,
        ...options.files,
        [STORE_MARKER_FILE]: serializeStoreMarker(repoTarget.repo),
      };
      if (options.preserveCanonicalTrajectory !== false && snap.pages[STANDARD_WIKI_FILES.trajectory]) {
        nextPages[STANDARD_WIKI_FILES.trajectory] = snap.pages[STANDARD_WIKI_FILES.trajectory]!;
      }

      checkPayload(repoTarget.repo, nextPages);
      const scan = this.#dlpSanitizer.scanPayloadMap(nextPages);
      if (!scan.ok) {
        const err = scanFailureMessage(scan, 'Secret or personal-path leak detected; aborting canonical write');
        return {
          ok: false,
          changed: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: snap.revision,
            initialized: snap.exists,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: err,
          }),
          error: err,
        };
      }

      if (dryRun || !shouldPush) {
        return {
          ok: true,
          changed: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: snap.revision,
            initialized: snap.exists,
            wikiState: wikiProbe.state,
            projectionState: wikiMode === 'off' ? 'skipped' : wikiProbe.state === 'ready' ? 'current' : 'unavailable',
            message: dryRun ? 'Dry run: no remote commits pushed.' : 'Push suppressed (--no-push).',
          }),
        };
      }

      // If canonical branch doesn't exist yet, verify default branch exists before orphan create
      if (!snap.exists) {
        const headProbe = branchStore.probe('HEAD');
        if (!headProbe.headSha && !repoTarget.defaultBranch) {
          const err = `Repository ${repoTarget.repo} is empty; push an initial commit to the default branch first.`;
          return {
            ok: false,
            changed: false,
            storage: this.buildStatusSummary({
              repoTarget,
              canonicalRef: ref,
              canonicalSha: null,
              initialized: false,
              wikiState: wikiProbe.state,
              projectionState: 'unavailable',
              message: err,
            }),
            error: err,
          };
        }
      }

      const commitRes = branchStore.commitPages({
        ref,
        expectedSha: snap.exists ? snap.revision : null,
        createOnly: !snap.exists,
        pages: nextPages,
        preserveExistingUnmanaged: false,
        message: options.commitMessage,
        push: true,
      });

      if (commitRes.ok) {
        if (commitRes.changed && commitRes.revision) {
          this.#bus?.emit('storage:committed', { repo: repoTarget.repo, ref, revision: commitRes.revision });
        }
        if (wikiMode !== 'off' && wikiProbe.state === 'ready') {
          const rec = this.reconcile(repoTarget, { ref, wikiMode, dryRun: false, push: true });
          return {
            ok: true,
            changed: commitRes.changed,
            currentRevision: rec.storage.canonicalSha,
            storage: rec.storage,
          };
        }
        return {
          ok: true,
          changed: commitRes.changed,
          currentRevision: commitRes.revision,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: commitRes.revision,
            initialized: true,
            wikiState: wikiProbe.state,
            projectionState: wikiMode === 'off' ? 'skipped' : wikiProbe.state === 'error' ? 'degraded' : 'unavailable',
            message: wikiProbe.message,
          }),
        };
      }

      // If baseRevision was explicitly pinned by caller, do not silently overwrite a concurrent advance
      if (commitRes.conflict && options.baseRevision) {
        this.#bus?.emit('storage:conflict', { repo: repoTarget.repo, reason: 'stale-base' });
        return {
          ok: false,
          conflict: 'stale-base',
          currentRevision: commitRes.revision,
          changed: false,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: commitRes.revision,
            initialized: true,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: commitRes.error ?? 'Concurrent update rejected push',
          }),
          error: commitRes.error,
        };
      }

      if (!commitRes.conflict) {
        return {
          ok: false,
          changed: false,
          currentRevision: commitRes.revision,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: commitRes.revision,
            initialized: snap.exists,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: commitRes.error,
          }),
          error: commitRes.error,
        };
      }
    }

    return {
      ok: false,
      conflict: 'concurrent-push',
      changed: false,
      storage: this.buildStatusSummary({
        repoTarget,
        canonicalRef: ref,
        canonicalSha: null,
        initialized: true,
        wikiState: 'error',
        projectionState: 'degraded',
        message: `Exceeded ${this.#maxRetries} concurrent push retry attempts on ${ref}`,
      }),
      error: `Exceeded ${this.#maxRetries} concurrent push retry attempts on ${ref}`,
    };
  }

  /**
   * Idempotently reconcile canonical branch (`refs/heads/northstar-roadmap`) <-> GitHub Wiki:
   * - Imports valid unilateral human `/wiki/Trajectory` edits into the canonical branch first.
   * - Projects managed pages into Wiki preserving `Home.md` & unrelated pages byte-for-byte.
   * - Embeds `Northstar-Source: <branch-sha>` trailer in every Wiki projection commit.
   */
  reconcile(
    repoTarget: StorageRepoTarget,
    options: {
      readonly ref?: string | undefined;
      readonly wikiMode?: WikiProjectionMode | undefined;
      readonly dryRun?: boolean | undefined;
      readonly push?: boolean | undefined;
      readonly importOnly?: boolean | undefined;
    } = {},
  ): {
    readonly ok: boolean;
    readonly importedTrajectory: boolean;
    readonly storage: StorageStatusSummary;
    readonly error?: string | undefined;
  } {
    const ref = options.ref ?? DEFAULT_ROADMAP_REF;
    requireIsolation(ref === DEFAULT_ROADMAP_REF);
    checkPayload(repoTarget.repo, options);
    const wikiMode = resolveWikiMode(repoTarget, options.wikiMode);
    const dryRun = Boolean(options.dryRun);
    const shouldPush = !dryRun && options.push !== false;
    const { branchStore, wikiStore } = this.storesFor(repoTarget.repo);

    let importedTrajectory = false;

    for (let attempt = 0; attempt < this.#maxRetries; attempt += 1) {
      const branchSnap = branchStore.readSnapshot(ref, { onlyManagedPaths: true });
      const wikiProbe = this.probeWikiState(repoTarget, wikiStore, wikiMode);

      if (!branchSnap.ok) {
        return {
          ok: false,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: null,
            initialized: false,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: branchSnap.error,
          }),
          error: branchSnap.error,
        };
      }

      if (!branchSnap.exists) {
        const msg = `Canonical roadmap branch ${ref} is not initialized yet. Run northstar init first.`;
        return {
          ok: false,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: null,
            initialized: false,
            wikiState: wikiProbe.state,
            projectionState: 'unavailable',
            message: msg,
          }),
          error: msg,
        };
      }

      if (wikiMode === 'off') {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: branchSnap.revision,
            initialized: true,
            wikiState: wikiProbe.state,
            projectionState: 'skipped',
            message: wikiProbe.message,
          }),
        };
      }

      if (wikiProbe.state !== 'ready' || !wikiProbe.defaultRef) {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: branchSnap.revision,
            initialized: true,
            wikiState: wikiProbe.state,
            projectionState: wikiProbe.state === 'error' ? 'degraded' : 'unavailable',
            message: wikiProbe.message,
          }),
        };
      }

      const wikiSnap = wikiStore.readSnapshot(wikiProbe.defaultRef, { onlyManagedPaths: true });
      if (!wikiSnap.ok) {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: branchSnap.revision,
            initialized: true,
            wikiState: 'error',
            projectionState: 'degraded',
            message: wikiSnap.error ?? 'Failed reading Wiki snapshot',
          }),
        };
      }

      const baselinePages = this.resolveBaselinePages(branchStore, branchSnap.revision, wikiStore, wikiSnap.revision);
      const marker = parseStoreMarker(branchSnap.pages[STORE_MARKER_FILE]);
      requireIsolation(!!marker && repositoryKey(marker.repo) === repositoryKey(repoTarget.repo));
      const wikiTraj = wikiSnap.pages[STANDARD_WIKI_FILES.trajectory];
      const trajectoryValid =
        wikiTraj === undefined ? true : this.#dlpSanitizer.scanPayloadMap({ [STANDARD_WIKI_FILES.trajectory]: wikiTraj }).ok;

      const plan = planReconcile({
        branchPages: branchSnap.pages,
        branchRevision: branchSnap.revision,
        wikiPages: wikiSnap.pages,
        wikiRevision: wikiSnap.revision,
        baselinePages,
        trajectoryValid,
      });

      for (const d of plan.drift) {
        this.#bus?.emit('wiki:drift', { repo: repoTarget.repo, page: d.page, wikiRevision: d.wikiRevision });
      }
      for (const c of plan.conflicts) {
        this.#bus?.emit('storage:conflict', { repo: repoTarget.repo, reason: c.reason, page: c.page });
      }

      const imported: string[] = [];
      let currentBranchSha = branchSnap.revision;

      // Step 1: Import unilateral human Trajectory.md edit into canonical branch
      if (plan.importTrajectory !== null) {
        if (shouldPush) {
          const importCommit = branchStore.commitPages({
            ref,
            expectedSha: branchSnap.revision,
            pages: {
              ...branchSnap.pages,
              [STANDARD_WIKI_FILES.trajectory]: plan.importTrajectory,
              [STORE_MARKER_FILE]: serializeStoreMarker(repoTarget.repo),
            },
            preserveExistingUnmanaged: false,
            message: 'northstar: import human Trajectory.md edit from GitHub Wiki',
            trailers: wikiSnap.revision ? { [TRAILER_TRAJECTORY_IMPORT]: wikiSnap.revision } : undefined,
            push: true,
          });
          if (!importCommit.ok) {
            if (importCommit.conflict) continue;
            return {
              ok: false,
              importedTrajectory,
              storage: this.buildStatusSummary({
                repoTarget,
                canonicalRef: ref,
                canonicalSha: branchSnap.revision,
                initialized: true,
                wikiState: 'ready',
                projectionState: 'degraded',
                drift: plan.drift,
                conflicts: plan.conflicts,
                message: importCommit.error,
              }),
              error: importCommit.error,
            };
          }
          currentBranchSha = importCommit.revision;
          if (importCommit.changed) {
            importedTrajectory = true;
            imported.push(STANDARD_WIKI_FILES.trajectory);
            this.#bus?.emit('wiki:imported', {
              repo: repoTarget.repo,
              page: STANDARD_WIKI_FILES.trajectory,
              branchRevision: currentBranchSha,
            });
          }
        } else {
          imported.push(STANDARD_WIKI_FILES.trajectory);
        }
      }

      if (options.importOnly) {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: currentBranchSha,
            initialized: true,
            wikiState: 'ready',
            projectionState: plan.projectionState,
            imported,
            drift: plan.drift,
            conflicts: plan.conflicts,
          }),
        };
      }

      // Step 2: Publish projection onto Wiki (preserving Home.md and all unmanaged pages!)
      const publishNames = Object.keys(plan.publishFiles);
      if (publishNames.length === 0) {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: currentBranchSha,
            initialized: true,
            wikiState: 'ready',
            projectionState: plan.projectionState,
            published: [],
            imported,
            drift: plan.drift,
            conflicts: plan.conflicts,
          }),
        };
      }

      checkPayload(repoTarget.repo, plan.publishFiles);
      const scan = this.#dlpSanitizer.scanPayloadMap(plan.publishFiles);
      if (!scan.ok) {
        const err = scanFailureMessage(scan, 'Public hygiene check failed before Wiki projection');
        return {
          ok: false,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: currentBranchSha,
            initialized: true,
            wikiState: 'ready',
            projectionState: 'degraded',
            imported,
            drift: plan.drift,
            conflicts: plan.conflicts,
            message: err,
          }),
          error: err,
        };
      }

      if (!shouldPush) {
        return {
          ok: true,
          importedTrajectory,
          storage: this.buildStatusSummary({
            repoTarget,
            canonicalRef: ref,
            canonicalSha: currentBranchSha,
            initialized: true,
            wikiState: 'ready',
            projectionState: plan.projectionState,
            published: publishNames,
            imported,
            drift: plan.drift,
            conflicts: plan.conflicts,
            message: dryRun ? 'Dry run: wiki projection planned without pushing.' : 'Push suppressed (--no-push).',
          }),
        };
      }

      // If only Trajectory was imported, publish nothing changed on Wiki tree (already has new Trajectory),
      // unless there are actual publishFiles; when publishFiles exist, commit with Northstar-Source trailer.
      if (publishNames.length > 0) {
        const wikiCommit = wikiStore.commitPages({
          ref: wikiProbe.defaultRef,
          expectedSha: wikiSnap.revision,
          pages: plan.publishFiles,
          preserveExistingUnmanaged: true,
          message: `northstar: project roadmap from ${currentBranchSha?.slice(0, 7) ?? 'canonical'}`,
          trailers: currentBranchSha ? { [TRAILER_SOURCE_SHA]: currentBranchSha } : undefined,
          push: true,
        });

        if (!wikiCommit.ok) {
          if (wikiCommit.conflict) continue;
          return {
            ok: true,
            importedTrajectory,
            storage: this.buildStatusSummary({
              repoTarget,
              canonicalRef: ref,
              canonicalSha: currentBranchSha,
              initialized: true,
              wikiState: 'error',
              projectionState: 'degraded',
              imported,
              drift: plan.drift,
              conflicts: plan.conflicts,
              message: `Canonical branch is current, but Wiki projection failed: ${wikiCommit.error ?? 'push failed'}`,
            }),
          };
        }

        if (wikiCommit.changed) {
          this.#bus?.emit('wiki:published', {
            repo: repoTarget.repo,
            files: publishNames,
            revision: wikiCommit.revision,
          });
        }
      }

      return {
        ok: true,
        importedTrajectory,
        storage: this.buildStatusSummary({
          repoTarget,
          canonicalRef: ref,
          canonicalSha: currentBranchSha,
          initialized: true,
          wikiState: 'ready',
          projectionState: plan.projectionState,
          published: publishNames,
          imported,
          drift: plan.drift,
          conflicts: plan.conflicts,
        }),
      };
    }

    return {
      ok: true,
      importedTrajectory,
      storage: this.buildStatusSummary({
        repoTarget,
        canonicalRef: ref,
        canonicalSha: null,
        initialized: true,
        wikiState: 'error',
        projectionState: 'degraded',
        message: `Exceeded ${this.#maxRetries} concurrent Wiki reconciliation retries`,
      }),
    };
  }
}
