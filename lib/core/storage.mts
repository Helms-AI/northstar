// Browser-native pure storage domain logic (GoF State + Strategy + EIP Message Translator).
// Zero Node.js imports — executes identically in browsers, Workers, and Node 24+.
//
// Canonical Single-Authority Model:
//   - `refs/heads/northstar-roadmap` is ALWAYS the canonical source of truth (SSOT).
//   - GitHub Wiki (`/wiki/*`) is an optional reconciled projection with one human inbound path (`Trajectory.md`).
//   - Durable projection metadata is stored in Wiki Git commit trailers (`Northstar-Source: <branch-sha>`).

import { renderWikiLinks } from './wiki-links.mts';
import { renderSidebar } from './renderers.mts';
import {
  DEFAULT_ROADMAP_BRANCH,
  STANDARD_WIKI_FILES,
  STORE_MARKER_FILE,
  WIKI_PROJECTION_MODES,
  type NextStorageAction,
  type PageMap,
  type ProjectionState,
  type ReconcileConflictEntry,
  type ReconcileDriftEntry,
  type StoreMarker,
  type WikiProbeState,
  type WikiProjectionMode,
} from './types.mts';

export const TRAILER_SOURCE_SHA = 'Northstar-Source' as const;
export const TRAILER_TRAJECTORY_IMPORT = 'Northstar-Imported-Wiki' as const;

export const MANAGED_WIKI_FILENAMES: readonly string[] = Object.freeze([
  STANDARD_WIKI_FILES.sidebar,
  STANDARD_WIKI_FILES.trajectory,
  STANDARD_WIKI_FILES.roadmap,
  STANDARD_WIKI_FILES.registry,
  STANDARD_WIKI_FILES.ideas,
  STANDARD_WIKI_FILES.log,
]);

export const MACHINE_OWNED_PAGES: readonly string[] = Object.freeze([
  STANDARD_WIKI_FILES.roadmap,
  STANDARD_WIKI_FILES.registry,
  STANDARD_WIKI_FILES.ideas,
  STANDARD_WIKI_FILES.log,
]);

export function isWikiProjectionMode(val: unknown): val is WikiProjectionMode {
  return typeof val === 'string' && (WIKI_PROJECTION_MODES as readonly string[]).includes(val);
}

export function branchNameFromRef(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

export function serializeStoreMarker(repo: string): string {
  const marker: StoreMarker = { schema: 1, repo };
  return `${JSON.stringify(marker, null, 2)}\n`;
}

export function parseStoreMarker(raw: string | undefined | null): StoreMarker | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.schema !== 1 || typeof parsed.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(parsed.repo)) {
      return null;
    }
    return { schema: 1, repo: parsed.repo };
  } catch {
    return null;
  }
}

export function formatCommitWithTrailers(
  subject: string,
  trailers: Readonly<Record<string, string | null | undefined>>,
): string {
  const lines = Object.entries(trailers)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
    .map(([k, v]) => `${k}: ${v.trim()}`);
  if (lines.length === 0) return subject.trim();
  return `${subject.trim()}\n\n${lines.join('\n')}\n`;
}

export function parseProjectionTrailers(commitMessage: string | null | undefined): {
  readonly sourceSha: string | null;
  readonly importedWikiSha: string | null;
} {
  if (!commitMessage) return { sourceSha: null, importedWikiSha: null };
  let sourceSha: string | null = null;
  let importedWikiSha: string | null = null;
  for (const line of commitMessage.split(/\r?\n/)) {
    const srcMatch = new RegExp(`^${TRAILER_SOURCE_SHA}:\\s*([0-9a-fA-F]{7,40})\\s*$`).exec(line);
    if (srcMatch && srcMatch[1]) sourceSha = srcMatch[1];
    const impMatch = new RegExp(`^${TRAILER_TRAJECTORY_IMPORT}:\\s*([0-9a-fA-F]{7,40})\\s*$`).exec(line);
    if (impMatch && impMatch[1]) importedWikiSha = impMatch[1];
  }
  return { sourceSha, importedWikiSha };
}

export interface BaseRevisionCheckOk {
  readonly ok: true;
}

export interface BaseRevisionCheckConflict {
  readonly ok: false;
  readonly conflict: 'stale-base';
  readonly expectedRevision: string;
  readonly currentRevision: string | null;
}

/** Optimistic concurrency gate: rejects stale full-registry writes before any mutation. */
export function checkBaseRevision(
  expectedRevision: string | null | undefined,
  currentRevision: string | null,
): BaseRevisionCheckOk | BaseRevisionCheckConflict {
  if (!expectedRevision) return { ok: true };
  const exp = expectedRevision.trim();
  if (!exp) return { ok: true };
  if (currentRevision && (currentRevision === exp || currentRevision.startsWith(exp) || exp.startsWith(currentRevision))) {
    return { ok: true };
  }
  return {
    ok: false,
    conflict: 'stale-base',
    expectedRevision: exp,
    currentRevision,
  };
}

export interface ReconcileInput {
  readonly branchPages: PageMap;
  readonly branchRevision: string | null;
  readonly wikiPages: PageMap;
  readonly wikiRevision: string | null;
  readonly baselinePages: PageMap | null;
  readonly trajectoryValid?: boolean | undefined;
}

export interface ReconcilePlan {
  readonly importTrajectory: string | null;
  readonly publishFiles: Record<string, string>;
  readonly drift: ReconcileDriftEntry[];
  readonly conflicts: ReconcileConflictEntry[];
  readonly projectionState: ProjectionState;
  readonly converged: boolean;
}

/**
 * Pure 3-way reconciliation planner (GoF Strategy/State) classifying pages by owner:
 * - Trajectory.md (Human-owned): unilateral Wiki edits import byte-for-byte; dual edits/deletions conflict safely.
 * - _Sidebar.md (Shared): managed block merged into human Wiki sidebar outside markers.
 * - Roadmap*.md (Machine-owned): manual Wiki edits report drift and are never silently overwritten.
 * - Home.md & all unmanaged pages: strictly outside Northstar's write set.
 */
export function planReconcile(input: ReconcileInput): ReconcilePlan {
  const publishFiles: Record<string, string> = {};
  const drift: ReconcileDriftEntry[] = [];
  const conflicts: ReconcileConflictEntry[] = [];
  let importTrajectory: string | null = null;

  const trajFile = STANDARD_WIKI_FILES.trajectory;
  const sourceTraj = input.branchPages[trajFile];
  const bTraj = sourceTraj === undefined ? undefined : renderWikiLinks(sourceTraj);
  const wTraj = input.wikiPages[trajFile];
  const baseTraj = input.baselinePages?.[trajFile];

  if (bTraj !== wTraj) {
    if (bTraj !== undefined && wTraj === undefined) {
      if (baseTraj !== undefined) {
        conflicts.push({
          page: trajFile,
          reason: 'wiki-trajectory-deleted',
          branchRevision: input.branchRevision,
          wikiRevision: input.wikiRevision,
        });
      } else {
        publishFiles[trajFile] = bTraj;
      }
    } else if (bTraj === undefined && wTraj !== undefined) {
      if (input.trajectoryValid === false) {
        conflicts.push({
          page: trajFile,
          reason: 'invalid-wiki-trajectory',
          branchRevision: input.branchRevision,
          wikiRevision: input.wikiRevision,
        });
      } else {
        importTrajectory = wTraj;
      }
    } else if (bTraj !== undefined && wTraj !== undefined) {
      // Older projections copied branch destinations literally. Compare the branch
      // in Wiki form, but compare human edits to the exact last published bytes.
      if (wTraj === sourceTraj || wTraj === baseTraj) {
        publishFiles[trajFile] = bTraj;
      } else if (baseTraj === undefined) {
        conflicts.push({
          page: trajFile,
          reason: 'untracked-wiki-trajectory',
          branchRevision: input.branchRevision,
          wikiRevision: input.wikiRevision,
        });
      } else if (bTraj === renderWikiLinks(baseTraj)) {
        if (input.trajectoryValid === false) {
          conflicts.push({
            page: trajFile,
            reason: 'invalid-wiki-trajectory',
            branchRevision: input.branchRevision,
            wikiRevision: input.wikiRevision,
          });
        } else {
          importTrajectory = wTraj;
        }
      } else {
        conflicts.push({
          page: trajFile,
          reason: 'divergent-trajectory-edits',
          branchRevision: input.branchRevision,
          wikiRevision: input.wikiRevision,
        });
      }
    }
  }

  // _Sidebar.md preserves custom human Wiki lines outside northstar:begin/end markers
  const sidebarFile = STANDARD_WIKI_FILES.sidebar;
  const bSidebar = input.branchPages[sidebarFile];
  const wSidebar = input.wikiPages[sidebarFile];
  if (bSidebar !== undefined) {
    const mergedSidebar = renderSidebar(wSidebar ?? bSidebar);
    if (mergedSidebar !== wSidebar) {
      publishFiles[sidebarFile] = mergedSidebar;
    }
  }

  // Machine-owned generated pages: report drift instead of silently clobbering manual Wiki edits
  for (const page of MACHINE_OWNED_PAGES) {
    const bVal = input.branchPages[page];
    if (bVal === undefined) continue;
    const wVal = input.wikiPages[page];
    const baseVal = input.baselinePages?.[page];
    const projected = renderWikiLinks(bVal);
    if (wVal === projected) continue;
    if (wVal === undefined || wVal === baseVal || (baseVal === undefined && wVal === bVal)) {
      publishFiles[page] = projected;
    } else {
      drift.push({ page, wikiRevision: input.wikiRevision });
    }
  }

  const hasConflictOrDrift = conflicts.length > 0 || drift.length > 0;
  const needsWork = importTrajectory !== null || Object.keys(publishFiles).length > 0;
  const projectionState: ProjectionState = conflicts.length > 0 ? 'conflict' : drift.length > 0 ? 'degraded' : 'current';

  return {
    importTrajectory,
    publishFiles,
    drift,
    conflicts,
    projectionState,
    converged: !needsWork && !hasConflictOrDrift,
  };
}

/** EIP Message Translator: resolves canonical page URLs to Wiki when current & conflict-free, or branch blob otherwise. */
export function resolvePageUrl(
  repo: string,
  pageFile: string,
  options: {
    readonly wikiReadyAndCurrent: boolean;
    readonly branch?: string | undefined;
    readonly conflictedOrDriftedPages?: ReadonlySet<string> | undefined;
  },
): string {
  const branch = options.branch || DEFAULT_ROADMAP_BRANCH;
  const pageAffected = options.conflictedOrDriftedPages?.has(pageFile) ?? false;
  if (options.wikiReadyAndCurrent && !pageAffected) {
    const slug = pageFile.endsWith('.md') ? pageFile.slice(0, -3) : pageFile;
    return `https://github.com/${repo}/wiki/${encodeURIComponent(slug)}`;
  }
  return `https://github.com/${repo}/blob/${encodeURIComponent(branch)}/${encodeURIComponent(pageFile)}`;
}

export function resolveAllPageUrls(
  repo: string,
  options: {
    readonly wikiReadyAndCurrent: boolean;
    readonly branch?: string | undefined;
    readonly conflictedOrDriftedPages?: ReadonlySet<string> | undefined;
  },
): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const page of MANAGED_WIKI_FILENAMES) {
    urls[page] = resolvePageUrl(repo, page, options);
  }
  return urls;
}

export function resolveStorageNextAction(options: {
  readonly hasWikiEnabled: boolean;
  readonly wikiState: WikiProbeState;
  readonly conflicts: readonly ReconcileConflictEntry[];
}): NextStorageAction {
  if (options.conflicts.length > 0) return 'resolve-conflict';
  if (options.wikiState === 'skipped') return null;
  if (!options.hasWikiEnabled || options.wikiState === 'disabled') return 'enable-wiki';
  if (options.wikiState === 'uninitialized') return 'create-first-page';
  return null;
}

export function isManagedStoragePath(filePath: string): boolean {
  return filePath === STORE_MARKER_FILE || MANAGED_WIKI_FILENAMES.includes(filePath);
}
