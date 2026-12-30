#!/usr/bin/env node
// Unified strict TypeScript CLI and MCP stdio entrypoint for Northstar.
// Runs natively on Node 22.18+ / Node 24+ with zero runtime dependencies.

import { checkPayload, ISOLATION_ERROR, requireIsolation } from '../lib/core/repository-isolation.mts';
import { workspaceRepo, workspacePath } from '../lib/runtime/workspace.mts';
import fs from 'node:fs';
import path from 'node:path';
import { parseRegistryMarkdown } from '../lib/core/registry-codec.mts';
import { renderSidebar, renderSwarmStatement, renderTrajectoryTemplate } from '../lib/core/renderers.mts';
import { isWikiProjectionMode } from '../lib/core/storage.mts';
import {
  CORE_VERSION,
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PEER_MODE,
  isAutonomyMode,
  STANDARD_LABELS,
  type AutonomyMode,
  type PeerMode,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type WikiProjectionMode,
  normalizeStep,
} from '../lib/core/types.mts';
import { parseIssueEdits } from '../lib/runtime/issue-edits.mts';
import { parseSchedule } from '../lib/runtime/project-sync.mts';
import { executeWebhookDispatches, parseWebhookDispatchEnvelope, WebhookPayloadError } from '../lib/runtime/webhook-actions.mts';
import { NorthstarRuntimeFacade } from '../lib/runtime/github-adapter.mts';
import { serveAgentBusExtension } from '../lib/runtime/agent-bus-extension.mts';
import { serveMcp } from '../lib/runtime/mcp-server.mts';
import { registerNorthstarContextProvider, serveSpiProvider } from '../lib/runtime/spi-provider.mts';

function parseFlags(argv: readonly string[]): { readonly positionals: string[]; readonly flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function parseBooleanFlag(
  flags: Record<string, string | boolean>,
  name: string,
  defaultValue: boolean,
): boolean | null {
  const positive = flags[name];
  const negative = flags[`no-${name}`];
  if (negative === true || negative === 'true') return false;
  if (positive === undefined) return defaultValue;
  if (positive === true || positive === 'true') return true;
  if (positive === false || positive === 'false') return false;
  return null;
}

function loadRegistryFile(
  filePath: string,
  options: { readonly deferLocalPathHygiene?: boolean | undefined } = {},
): RoadmapRegistry {
  const abs = workspacePath(filePath);
  const raw = fs.readFileSync(abs, 'utf8');
  checkPayload(workspaceRepo(), raw, options);
  if (abs.endsWith('.json')) {
    const parsed = JSON.parse(raw) as RoadmapRegistryInput;
    requireIsolation(typeof parsed?.repo === 'string');
    checkPayload(workspaceRepo(), parsed, options);
    return {
      schema_version: parsed.schema_version ?? 1,
      repo: parsed.repo,
      last_run_at: parsed.last_run_at ?? new Date().toISOString(),
      last_analyzed_sha: parsed.last_analyzed_sha ?? null,
      autonomy_mode: parsed.autonomy_mode ?? DEFAULT_AUTONOMY_MODE,
      north_stars: [...(parsed.north_stars ?? [])],
      steps: (parsed.steps ?? []).map((s) => normalizeStep(s)),
    };
  }
  const registry = parseRegistryMarkdown(raw);
  checkPayload(workspaceRepo(), registry, options);
  return registry;
}

function printHelp(): void {
  console.log(`northstar v${CORE_VERSION} — Autonomous tri-agent roadmap, trajectory & webhook router

Usage:
  northstar mcp
  northstar extension
  northstar spi-provider
  northstar spi-register
  northstar status [--repo <owner/name>] [--repo-path <dir>] [--wiki auto|off] [--project auto|none|<num>]
  northstar init [--repo <owner/name>] [--repo-path <dir>] [--vision <text>] [--trajectory <Trajectory.md>] [--wiki auto|off] [--project auto|none|<num>] [--allow-partial] [--enable-wiki] [--enable-discussions|--no-enable-discussions] [--protect-roadmap-branch|--no-protect-roadmap-branch] [--open-wiki] [--dry-run] [--no-push]
  northstar reconcile [--repo <owner/name>] [--repo-path <dir>] [--wiki auto|off] [--dry-run] [--no-push]
  northstar harvest [--repo <owner/name>] [--repo-path <dir>] [--limit <n>] [--wiki auto|off]
  northstar validate --file <Roadmap-Registry.md|registry.json>
  northstar render --file <Roadmap-Registry.md|registry.json> [--out-dir <dir>]
  northstar sync --file <Roadmap-Registry.md|registry.json> [--trajectory <Trajectory.md>] [--base-revision <sha>] [--wiki auto|off] [--mode full-auto|wiki-auto|review] [--project auto|none|<num>] [--allow-partial] [--dry-run] [--no-push]
  northstar swarm-statement [--repo <owner/name>] [--mode full-auto|wiki-auto|review] [--peer-mode hybrid|bus-only|cli-only] [--focus <text>] [--project <num>] [--json] [--execute] [--wiki auto|off]
  northstar webhook-route --event <github-event> --file <payload.json> [--delivery-id <uuid>]
  northstar webhook-execute (--file <payload.json> | --stdin) [--repo <owner/name>] [--repo-path <dir>] [--wiki auto|off] [--project auto|none|<num>] [--dry-run] [--no-push]
  northstar template <trajectory|sidebar|labels> [--repo <owner/name>]
`);
}

async function main(): Promise<void> {
  const { positionals, flags } = parseFlags(process.argv.slice(2));
  const cmd = positionals[0];
  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'mcp') {
    await serveMcp(process.stdin, process.stdout, { defaultCwd: process.cwd() });
    return;
  }

  if (cmd === 'extension') {
    const spoolPath =
      typeof flags.spool === 'string' ? flags.spool : process.env.NORTHSTAR_EXTENSION_SPOOL || undefined;
    await serveAgentBusExtension(process.stdin, process.stdout, { spoolPath });
    return;
  }

  if (cmd === 'spi-provider') {
    await serveSpiProvider(process.stdin, process.stdout);
    return;
  }

  if (cmd === 'spi-register') {
    const res = registerNorthstarContextProvider();
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const runtime = new NorthstarRuntimeFacade();
  if (flags.project === true || (flags['allow-partial'] !== undefined && flags['allow-partial'] !== true)) {
    console.error('Use --project auto|none|<number>. Supply --allow-partial without a value only after reviewing missing features.');
    process.exitCode = 1;
    return;
  }
  const projectNumber = typeof flags.project === 'string' ? flags.project : null;

  const parseWikiMode = (): WikiProjectionMode | null => {
    if (flags.wiki === undefined) return 'auto';
    if (typeof flags.wiki === 'string' && isWikiProjectionMode(flags.wiki)) return flags.wiki;
    console.error('Error: --wiki must be "auto" or "off"');
    process.exitCode = 1;
    return null;
  };

  if (cmd === 'status') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    const repoPath = typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd();
    const result = await runtime.statusAsync({
      repoPath,
      projectNumber,
      repo: typeof flags.repo === 'string' ? flags.repo : null,
      wikiMode,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (['init', 'sync', 'validate', 'render', 'swarm-statement', 'webhook-route'].includes(cmd ?? '')) {
    const repo = workspaceRepo(typeof flags['repo-path'] === 'string' ? flags['repo-path'] : process.cwd(),
      typeof flags.repo === 'string' ? flags.repo : null);
    checkPayload(repo, [flags.focus, flags.vision, flags.project]);
  }

  if (cmd === 'init') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    if (wikiMode === 'off' && flags['enable-wiki']) {
      console.error('Error: cannot combine --wiki off with --enable-wiki');
      process.exitCode = 1;
      return;
    }
    const enableDiscussions = parseBooleanFlag(flags, 'enable-discussions', true);
    const protectRoadmapBranch = parseBooleanFlag(flags, 'protect-roadmap-branch', true);
    if (enableDiscussions === null || protectRoadmapBranch === null) {
      console.error('Error: --enable-discussions and --protect-roadmap-branch accept true/false or --no-<flag>');
      process.exitCode = 1;
      return;
    }
    const trajectory =
      typeof flags.trajectory === 'string' ? fs.readFileSync(workspacePath(flags.trajectory), 'utf8') : undefined;
    const result = runtime.initRepository({
      projectNumber,
      allowPartial: flags['allow-partial'] === true,
      repoPath: typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd(),
      repo: typeof flags.repo === 'string' ? flags.repo : null,
      vision: typeof flags.vision === 'string' ? flags.vision : '',
      trajectory,
      wikiMode,
      enableWiki: Boolean(flags['enable-wiki']),
      enableDiscussions,
      protectRoadmapBranch,
      openWiki: Boolean(flags['open-wiki']),
      dryRun: Boolean(flags['dry-run']),
      push: !flags['no-push'],
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'reconcile') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    const result = runtime.reconcileWiki({
      repoPath: typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd(),
      repo: typeof flags.repo === 'string' ? flags.repo : null,
      wikiMode,
      dryRun: Boolean(flags['dry-run']),
      push: !flags['no-push'],
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'harvest') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    const result = runtime.harvest({
      projectNumber,
      repoPath: typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd(),
      repo: typeof flags.repo === 'string' ? flags.repo : null,
      commitLimit: typeof flags.limit === 'string' ? Number.parseInt(flags.limit, 10) : 40,
      wikiMode,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'validate') {
    if (typeof flags.file !== 'string') {
      console.error('Error: --file <path> is required');
      process.exitCode = 1;
      return;
    }
    const result = await runtime.validateWithDlp(loadRegistryFile(flags.file, { deferLocalPathHygiene: true }));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'render') {
    if (typeof flags.file !== 'string') {
      console.error('Error: --file <path> is required');
      process.exitCode = 1;
      return;
    }
    const rendered = runtime.core.renderWikiBundle(loadRegistryFile(flags.file, { deferLocalPathHygiene: true }), { links: 'file' });
    if (!rendered.ok) {
      console.error(JSON.stringify(rendered, null, 2));
      process.exitCode = 1;
      return;
    }
    if (typeof flags['out-dir'] === 'string') {
      const outDir = workspacePath(flags['out-dir']);
      checkPayload(workspaceRepo(), rendered.files);
      for (const name of Object.keys(rendered.files)) workspacePath(path.join(outDir, name));
      fs.mkdirSync(outDir, { recursive: true });
      for (const [name, content] of Object.entries(rendered.files)) {
        fs.writeFileSync(path.join(outDir, name), content, 'utf8');
      }
      console.log(JSON.stringify({ ok: true, outDir, files: Object.keys(rendered.files) }, null, 2));
    } else {
      console.log(rendered.files['Roadmap.md']);
    }
    return;
  }

  if (cmd === 'sync') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    if (typeof flags.file !== 'string') {
      console.error('Error: --file <path> is required');
      process.exitCode = 1;
      return;
    }
    const reg = loadRegistryFile(flags.file, { deferLocalPathHygiene: true });
    const trajectory =
      typeof flags.trajectory === 'string' ? fs.readFileSync(workspacePath(flags.trajectory), 'utf8') : undefined;
    const result = runtime.syncAllSurfaces({
      issueEdits: flags['issue-edits'] === undefined ? undefined : parseIssueEdits(flags['issue-edits']),
      projectSchedule: flags['project-schedule'] === undefined ? undefined : parseSchedule(flags['project-schedule']),
      projectStatus: flags['project-status'] === undefined ? undefined : String(flags['project-status']),
      repoPath: typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd(),
      repo: typeof flags.repo === 'string' ? flags.repo : reg.repo,
      registry: reg,
      trajectory,
      baseRevision: typeof flags['base-revision'] === 'string' ? flags['base-revision'] : null,
      wikiMode,
      autonomyMode: (typeof flags.mode === 'string' ? flags.mode : DEFAULT_AUTONOMY_MODE) as AutonomyMode,
      projectNumber,
      allowPartial: flags['allow-partial'] === true,
      dryRun: Boolean(flags['dry-run']),
      push: !flags['no-push'],
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'swarm-statement') {
    if (flags.execute !== undefined) {
      const wikiMode = parseWikiMode();
      if (!wikiMode) return;
      const mode = flags.mode ?? DEFAULT_AUTONOMY_MODE;
      if (flags.execute !== true || !isAutonomyMode(mode) || projectNumber !== null ||
          (flags['peer-mode'] ?? DEFAULT_PEER_MODE) !== 'hybrid' || flags['dry-run'] !== undefined) {
        console.error('Use --execute alone in hybrid mode without --project or --dry-run. Omit --execute for prompts only.');
        process.exitCode = 1;
        return;
      }
      const result = await runtime.reviews.execute(runtime, {
        repoPath: typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd(),
        repo: workspaceRepo(), peerMode: 'hybrid', autonomyMode: mode, wikiMode,
        focusPrompt: typeof flags.focus === 'string' ? flags.focus : undefined,
      });
      // CLI invocations do not retain a live review session for publication.
      const { reviewId: _sessionOnly, ...preview } = result;
      console.log(JSON.stringify(preview, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    const bundle = runtime.core.buildSwarmBundle({
      repo: workspaceRepo(),
      autonomyMode: (typeof flags.mode === 'string' ? flags.mode : DEFAULT_AUTONOMY_MODE) as AutonomyMode,
      peerMode: (typeof flags['peer-mode'] === 'string' ? flags['peer-mode'] : DEFAULT_PEER_MODE) as PeerMode,
      focusPrompt: typeof flags.focus === 'string' ? flags.focus : undefined,
      projectNumber: typeof flags.project === 'string' ? flags.project : 'auto',
    });
    if (flags.json) console.log(JSON.stringify(bundle, null, 2));
    else console.log(renderSwarmStatement(bundle.config));
    return;
  }

  if (cmd === 'webhook-route') {
    if (typeof flags.event !== 'string' || typeof flags.file !== 'string') {
      console.error('Error: --event <name> and --file <payload.json> are required');
      process.exitCode = 1;
      return;
    }
    const rawBody = fs.readFileSync(workspacePath(flags.file), 'utf8');
    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    checkPayload(workspaceRepo(), payload);
    const decision = await runtime.core.routeWebhook({
      event: flags.event,
      deliveryId: typeof flags['delivery-id'] === 'string' ? flags['delivery-id'] : `cli-${Date.now()}`,
      rawBody,
      payload,
    });
    console.log(JSON.stringify(decision, null, 2));
    if (!decision.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'webhook-execute') {
    const wikiMode = parseWikiMode();
    if (!wikiMode) return;
    let rawBody: string;
    if (flags.stdin === true) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      rawBody = Buffer.concat(chunks).toString('utf8');
    } else if (typeof flags.file === 'string') {
      rawBody = fs.readFileSync(workspacePath(flags.file), 'utf8');
    } else {
      console.error('Error: --file <payload.json> or --stdin is required');
      process.exitCode = 1;
      return;
    }
    const repoPath = typeof flags['repo-path'] === 'string' ? path.resolve(flags['repo-path']) : process.cwd();
    const repo = workspaceRepo(repoPath, typeof flags.repo === 'string' ? flags.repo : null);
    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(rawBody);
    } catch {
      throw new WebhookPayloadError('Invalid webhook dispatch payload: body is not valid JSON.');
    }
    const envelope = parseWebhookDispatchEnvelope(rawPayload);
    const report = executeWebhookDispatches(envelope, runtime, {
      repo,
      repoPath,
      wikiMode,
      projectNumber,
      dryRun: Boolean(flags['dry-run']),
      push: !flags['no-push'],
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'template') {
    const kind = positionals[1];
    if (kind === 'trajectory') {
      console.log(renderTrajectoryTemplate({ repo: workspaceRepo(process.cwd(), typeof flags.repo === 'string' ? flags.repo : null) }));
    } else if (kind === 'sidebar') {
      console.log(renderSidebar());
    } else if (kind === 'labels') {
      console.log(JSON.stringify(STANDARD_LABELS, null, 2));
    } else {
      console.error('Unknown template kind. Expected: trajectory | sidebar | labels');
      process.exitCode = 1;
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  if (err instanceof WebhookPayloadError) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }
  console.error(err instanceof Error && err.message === ISOLATION_ERROR ? ISOLATION_ERROR : 'Northstar operation failed. Check inputs and access.');
  process.exitCode = 1;
});
