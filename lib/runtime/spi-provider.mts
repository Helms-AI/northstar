import { checkPayload, repositoryKey, requireIsolation } from '../core/repository-isolation.mts';
import { parseStoreMarker } from '../core/storage.mts';
import { workspaceRepo, workspacePath } from './workspace.mts';
// Harness SPI v0.2 `context-provider@1` Provider Implementation & Registration Helper for Northstar.
// Contributes token-budgeted, DLP-scanned workspace Trajectory & Roadmap context on SessionStart
// without network calls or secret leaks.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { analyzeGraph } from '../core/dag.mts';
import { parseRegistryMarkdown, parseTrajectoryNorthStars } from '../core/registry-codec.mts';
import { CORE_VERSION, DEFAULT_ROADMAP_REF, STANDARD_WIKI_FILES, STORE_MARKER_FILE, type RoadmapRegistry } from '../core/types.mts';
import {
  CONTEXT_PROVIDER_CONTRACT,
  CONTEXT_PROVIDER_VERSION,
  SPI_VERSION,
  SpiDlpSanitizerPipeline,
  contractSlug,
  resolveSpiHome,
  type SpiProviderDescriptor,
} from './spi-port.mts';

const NORTHSTAR_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export interface ContextItem {
  readonly id: string;
  readonly priority: number;
  readonly tokens: number;
  readonly markdown: string;
}

export interface CollectContextParams {
  readonly repoRoot?: string | null | undefined;
  readonly harness?: string | null | undefined;
  readonly maxTokens?: number | undefined;
}

export interface CollectContextResult {
  readonly items: readonly ContextItem[];
}

export interface ContextProviderWireResponse {
  readonly spi: typeof SPI_VERSION;
  readonly id: string;
  readonly ok: boolean;
  readonly provider: 'northstar';
  readonly contractVersion: typeof CONTEXT_PROVIDER_VERSION;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean } | undefined;
}

export interface RegisterContextProviderResult {
  readonly ok: true;
  readonly skipped?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly file?: string | undefined;
  readonly descriptor?: SpiProviderDescriptor | undefined;
}

function estimateTokens(markdown: string): number {
  return Math.max(1, Math.ceil(markdown.length / 4));
}

function truncateToTokens(markdown: string, maxTokens: number): string {
  const maxChars = Math.max(16, maxTokens * 4);
  if (markdown.length <= maxChars) return markdown;
  return `${markdown.slice(0, Math.max(0, maxChars - 14)).trimEnd()}\n…(truncated)`;
}

function tryReadLocalGitBlob(repoRoot: string, ref: string, filePath: string): string | null {
  try {
    return execFileSync('git', ['-C', repoRoot, 'show', `${ref}:${filePath}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 1500,
    });
  } catch {
    return null;
  }
}

function loadLocalNorthstarPages(repoRoot: string): {
  readonly trajectory: string | null;
  readonly registryRaw: string | null;
} {
  let trajectory: string | null = null;
  let registryRaw: string | null = null;

  const localTraj = path.join(repoRoot, STANDARD_WIKI_FILES.trajectory);
  const localReg = path.join(repoRoot, STANDARD_WIKI_FILES.registry);
  if (fs.existsSync(localTraj)) {
    try {
      trajectory = fs.readFileSync(localTraj, 'utf8');
    } catch {
      trajectory = null;
    }
  }
  if (fs.existsSync(localReg)) {
    try {
      registryRaw = fs.readFileSync(localReg, 'utf8');
    } catch {
      registryRaw = null;
    }
  }

  // Pin both blobs to one locally available commit, even if fetch advances origin.
  if (!trajectory && !registryRaw && fs.existsSync(path.join(repoRoot, '.git'))) {
    for (const ref of [DEFAULT_ROADMAP_REF, 'refs/remotes/origin/northstar-roadmap']) {
      let oid: string;
      try {
        oid = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', ref + '^{commit}'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim();
      } catch { continue; }
      const marker = parseStoreMarker(tryReadLocalGitBlob(repoRoot, oid, STORE_MARKER_FILE));
      requireIsolation(!!marker && repositoryKey(marker.repo) === workspaceRepo(repoRoot));
      trajectory = tryReadLocalGitBlob(repoRoot, oid, STANDARD_WIKI_FILES.trajectory);
      registryRaw = tryReadLocalGitBlob(repoRoot, oid, STANDARD_WIKI_FILES.registry);
      break;
    }
  }
  return { trajectory, registryRaw };
}

function summarizeTrajectory(trajectory: string): string {
  const northStars = parseTrajectoryNorthStars(trajectory);
  const lines: string[] = ['## Northstar Trajectory'];
  if (northStars.length > 0) {
    for (const ns of northStars.slice(0, 6)) {
      lines.push(`- **${ns.id}** (${ns.title}): ${ns.outcome ?? ''}`.trim());
    }
  } else {
    const snippet = trajectory
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('>'))
      .slice(0, 6)
      .join('\n');
    if (snippet) lines.push(snippet);
  }
  return lines.join('\n');
}

function summarizeRegistry(registry: RoadmapRegistry): string {
  const analysis = analyzeGraph(registry);
  const active = registry.steps.filter((s) => s.status === 'in-progress' || s.status === 'ready' || s.status === 'blocked');
  const lines: string[] = [
    `## Northstar Roadmap (${registry.repo})`,
    `- **Totals:** ${analysis.counts.total} steps (${analysis.counts.shipped} shipped, ${analysis.counts.in_progress} in-progress, ${analysis.counts.ready} ready, ${analysis.counts.blocked} blocked)`,
  ];
  if (analysis.criticalPath.length > 0) {
    lines.push(`- **Critical Path:** ${analysis.criticalPath.join(' -> ')}`);
  }
  for (const step of active.slice(0, 5)) {
    lines.push(`- \`${step.id}\` [${step.tier} / ${step.status}]: ${step.title}`);
  }
  return lines.join('\n');
}

/** Collect token-budgeted, DLP-verified Northstar context items for `context-provider@1`. */
export function collectNorthstarContext(
  params: CollectContextParams = {},
  options: { readonly env?: NodeJS.ProcessEnv | undefined } = {},
): CollectContextResult {
  const env = options.env ?? process.env;
  const maxTokens = typeof params.maxTokens === 'number' && Number.isFinite(params.maxTokens) ? Math.max(0, Math.floor(params.maxTokens)) : 2000;
  if (maxTokens === 0) return { items: [] };

  const repoRoot = params.repoRoot ? path.resolve(params.repoRoot) : process.cwd();
  if (!fs.existsSync(repoRoot)) return { items: [] };

  let pages: ReturnType<typeof loadLocalNorthstarPages>;
  try {
    const repo = workspaceRepo(repoRoot);
    workspacePath(STANDARD_WIKI_FILES.trajectory, repoRoot);
    workspacePath(STANDARD_WIKI_FILES.registry, repoRoot);
    pages = loadLocalNorthstarPages(repoRoot);
    checkPayload(repo, pages);
    if (pages.registryRaw) checkPayload(repo, parseRegistryMarkdown(pages.registryRaw));
  } catch { return { items: [] }; }
  const { trajectory, registryRaw } = pages;
  const candidates: Array<{ readonly id: string; readonly priority: number; readonly markdown: string }> = [];

  if (trajectory) {
    candidates.push({
      id: 'northstar-trajectory',
      priority: 90,
      markdown: summarizeTrajectory(trajectory),
    });
  }

  if (registryRaw) {
    try {
      const reg = parseRegistryMarkdown(registryRaw);
      candidates.push({
        id: 'northstar-roadmap',
        priority: 80,
        markdown: summarizeRegistry(reg),
      });
    } catch {
      // ignore malformed local registry in fail-open SessionStart context collection
    }
  }

  if (candidates.length === 0) {
    return { items: [] };
  }

  // Enforce dlp-sanitizer@0.1 / built-in leak check invariant before returning context blocks
  const dlp = new SpiDlpSanitizerPipeline({ env, workspaceRoot: repoRoot });
  const sorted = [...candidates].sort((a, b) => b.priority - a.priority);
  const items: ContextItem[] = [];
  let remaining = maxTokens;

  for (const cand of sorted) {
    if (remaining <= 0) break;
    const scan = dlp.scanPayloadMap({ [cand.id]: cand.markdown });
    if (!scan.ok) continue;

    let markdown = cand.markdown;
    let tokens = estimateTokens(markdown);
    if (tokens > remaining) {
      if (remaining < 16) break;
      markdown = truncateToTokens(markdown, remaining);
      tokens = estimateTokens(markdown);
    }
    items.push({
      id: cand.id,
      priority: cand.priority,
      tokens,
      markdown,
    });
    remaining -= tokens;
  }

  return { items };
}

export function handleContextProviderWireRequest(
  rawReq: unknown,
  options: { readonly env?: NodeJS.ProcessEnv | undefined } = {},
): ContextProviderWireResponse {
  const req = rawReq && typeof rawReq === 'object' ? (rawReq as Record<string, unknown>) : {};
  const id = typeof req.id === 'string' && req.id ? req.id : 'req';
  const op = typeof req.op === 'string' ? req.op : '';
  const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? (req.params as Record<string, unknown>) : {};
  const ctx = req.context && typeof req.context === 'object' && !Array.isArray(req.context) ? (req.context as Record<string, unknown>) : {};

  if (op === 'spi.ping') {
    return {
      spi: SPI_VERSION,
      id,
      ok: true,
      provider: 'northstar',
      contractVersion: CONTEXT_PROVIDER_VERSION,
      result: { pong: true },
    };
  }

  if (op === 'collect') {
    if (params.maxTokens !== undefined && (typeof params.maxTokens !== 'number' || !Number.isFinite(params.maxTokens) || params.maxTokens < 0)) {
      return {
        spi: SPI_VERSION,
        id,
        ok: false,
        provider: 'northstar',
        contractVersion: CONTEXT_PROVIDER_VERSION,
        error: { code: 'INVALID_PARAMS', message: 'maxTokens must be a non-negative integer', retryable: false },
      };
    }
    const repoRoot =
      typeof params.repoRoot === 'string'
        ? params.repoRoot
        : typeof ctx.workspace === 'string'
          ? ctx.workspace
          : null;
    const result = collectNorthstarContext(
      {
        repoRoot,
        harness: typeof params.harness === 'string' ? params.harness : null,
        maxTokens: typeof params.maxTokens === 'number' ? params.maxTokens : undefined,
      },
      options,
    );
    return {
      spi: SPI_VERSION,
      id,
      ok: true,
      provider: 'northstar',
      contractVersion: CONTEXT_PROVIDER_VERSION,
      result,
    };
  }

  return {
    spi: SPI_VERSION,
    id,
    ok: false,
    provider: 'northstar',
    contractVersion: CONTEXT_PROVIDER_VERSION,
    error: { code: 'UNSUPPORTED_OP', message: `Unsupported op "${op}"`, retryable: false },
  };
}

export async function serveSpiProvider(
  stream: Readable = process.stdin,
  output: Writable = process.stdout,
  options: { readonly env?: NodeJS.ProcessEnv | undefined } = {},
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '{}');
  } catch (err) {
    const resp: ContextProviderWireResponse = {
      spi: SPI_VERSION,
      id: 'req',
      ok: false,
      provider: 'northstar',
      contractVersion: CONTEXT_PROVIDER_VERSION,
      error: {
        code: 'INVALID_REQUEST',
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      },
    };
    output.write(`${JSON.stringify(resp)}\n`);
    return;
  }
  const resp = handleContextProviderWireRequest(parsed, options);
  output.write(`${JSON.stringify(resp)}\n`);
}

function writeJsonAtomicPrivate(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore
    }
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
  }
}

export function registerNorthstarContextProvider(
  options: { readonly env?: NodeJS.ProcessEnv | undefined; readonly pluginRoot?: string | undefined } = {},
): RegisterContextProviderResult {
  const env = options.env ?? process.env;
  const hasCustomSpiHome = Boolean(env.HARNESS_SPI_HOME && String(env.HARNESS_SPI_HOME).trim());
  const isIsolatedTest = env.NORTHSTAR_TEST_ISOLATED === '1' || env.NODE_ENV === 'test';
  if (isIsolatedTest && !hasCustomSpiHome && env.NORTHSTAR_FORCE_SPI_REGISTER !== '1') {
    return {
      ok: true,
      skipped: true,
      reason: 'isolated-test-without-spi-home',
    };
  }

  const root = options.pluginRoot ? path.resolve(options.pluginRoot) : NORTHSTAR_ROOT;
  const entryScript = path.join(root, 'scripts', 'northstar.mts');
  const providersDir = path.join(resolveSpiHome(env), 'contracts', contractSlug(CONTEXT_PROVIDER_CONTRACT), 'providers');
  const file = path.join(providersDir, 'northstar.json');

  const descriptor: SpiProviderDescriptor = {
    spiVersion: SPI_VERSION,
    contract: CONTEXT_PROVIDER_CONTRACT,
    contractVersion: CONTEXT_PROVIDER_VERSION,
    id: 'northstar',
    name: 'Northstar Roadmap Context Provider',
    version: CORE_VERSION,
    enabled: true,
    priority: 60,
    stage: 'default',
    features: ['collect', 'budget-aware'],
    transport: 'exec',
    exec: {
      command: process.execPath,
      args: [entryScript, 'spi-provider'],
      timeoutMs: 3000,
    },
  };

  writeJsonAtomicPrivate(file, descriptor);
  return { ok: true, file, descriptor };
}
