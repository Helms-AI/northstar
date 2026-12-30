import { parseIssueEdits } from './issue-edits.mts';
import { parseSchedule, PROJECT_STATUSES } from './project-sync.mts';
import { checkPayload, ISOLATION_ERROR, requireIsolation } from '../core/repository-isolation.mts';
import { workspaceRepo, workspacePath } from './workspace.mts';
// Zero-dependency strict TypeScript stdio JSON-RPC 2.0 MCP server for Northstar.
// Exposes northstar_* tools (including northstar_webhook_route) and canonical resources
// across Claude Code, OpenAI Codex, and Google Antigravity.

import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { analyzeGraph } from '../core/dag.mts';
import { parseRegistryMarkdown } from '../core/registry-codec.mts';
import { renderSwarmStatement, renderTrajectoryTemplate } from '../core/renderers.mts';
import {
  AUTONOMY_MODES,
  CORE_VERSION,
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PEER_MODE,
  DEFAULT_PROMOTE_TIERS,
  PEER_MODES,
  STANDARD_LABELS,
  WIKI_PROJECTION_MODES,
  nextStepId,
  normalizeStep,
  type AutonomyMode,
  type MergeDelta,
  type NorthStarObjective,
  type PeerMode,
  type ProposalInput,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type RoadmapStepInput,
  type StepTier,
  type WikiProjectionMode,
} from '../core/types.mts';
import { DEFAULT_WEBHOOK_RULES } from '../core/webhook-router.mts';
import { NorthstarRuntimeFacade } from './github-adapter.mts';

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export const READ_ONLY_HEADER = 'x-mcp-read-only' as const;
export const READ_ONLY_ENV_VAR = 'NORTHSTAR_READ_ONLY' as const;

export type ToolAccessLevel = 'read' | 'write' | 'destructive';

export interface RpcRequest {
  readonly jsonrpc?: string | undefined;
  readonly id?: string | number | null | undefined;
  readonly method?: string | undefined;
  readonly params?: Record<string, unknown> | undefined;
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface RpcHandleOptions {
  readonly sessionRepo?: string | undefined;
  readonly defaultCwd?: string | undefined;
  readonly runtime?: NorthstarRuntimeFacade | undefined;
  readonly readOnly?: boolean | undefined;
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface ServeMcpOptions {
  readonly defaultCwd?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined;
}

function isTruthyFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return /^(?:true|1)$/i.test(value.trim());
  return false;
}

function hasReadOnlyHeader(headers: Readonly<Record<string, string | undefined>> | undefined): boolean {
  if (!headers) return false;
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === READ_ONLY_HEADER && isTruthyFlag(val)) return true;
  }
  return false;
}

export function isReadOnlyMode(request?: RpcRequest | null, options?: RpcHandleOptions): boolean {
  if (hasReadOnlyHeader(request?.headers) || hasReadOnlyHeader(options?.headers)) return true;
  const meta = request?.params?._meta;
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const rec = meta as Record<string, unknown>;
    for (const [key, val] of Object.entries(rec)) {
      if (key.toLowerCase() === READ_ONLY_HEADER && isTruthyFlag(val)) return true;
    }
  }
  if (options?.readOnly !== undefined) return options.readOnly;
  return isTruthyFlag(process.env[READ_ONLY_ENV_VAR]);
}

interface JsonSchemaProperty {
  readonly items?: JsonSchemaObject;
  readonly type: 'string' | 'boolean' | 'number' | 'array' | 'object' | readonly ['string', 'boolean', 'array'];
  readonly description?: string;
  readonly enum?: readonly string[];
}

interface JsonSchemaObject {
  readonly type: 'object';
  readonly additionalProperties: false;
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
}

interface ToolDescriptor {
  readonly name: string;
  readonly access: ToolAccessLevel;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

function validateArgs(schema: JsonSchemaObject, args: unknown): asserts args is Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Tool arguments must be an object');
  }
  const rec = args as Record<string, unknown>;
  for (const key of schema.required ?? []) {
    if (rec[key] === undefined) throw new Error(`Missing required argument "${key}"`);
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(rec)) {
      if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
        throw new Error(`Unknown argument "${key}"`);
      }
    }
  }
  for (const [key, val] of Object.entries(rec)) {
    if (val === undefined) continue;
    const def = schema.properties[key];
    if (!def) continue;
    if (def.type === 'string') {
      if (typeof val !== 'string') throw new Error(`Argument "${key}" must be a string`);
      if (def.enum && !def.enum.includes(val)) {
        throw new Error(`Argument "${key}" must be one of: ${def.enum.join(', ')}`);
      }
    } else if (def.type === 'boolean') {
      if (typeof val !== 'boolean') throw new Error(`Argument "${key}" must be a boolean`);
    } else if (def.type === 'number') {
      if (typeof val !== 'number' || Number.isNaN(val)) throw new Error(`Argument "${key}" must be a number`);
    } else if (def.type === 'array') {
      if (!Array.isArray(val)) throw new Error(`Argument "${key}" must be an array`);
    } else if (def.type === 'object') {
      if (val === null || typeof val !== 'object' || Array.isArray(val)) {
        throw new Error(`Argument "${key}" must be an object`);
      }
    }
  }
}

function loadRegistryInput(
  args: Record<string, unknown>,
  runtime: NorthstarRuntimeFacade,
  defaultCwd: string,
  options: { readonly deferLocalPathHygiene?: boolean | undefined } = {},
): RoadmapRegistry {
  const baseDir = typeof args.repo_path === 'string' ? path.resolve(args.repo_path) : defaultCwd;
  const key = workspaceRepo(baseDir);
  const registry = readRegistry(args, runtime, baseDir, options);
  checkPayload(key, registry, options);
  return registry;
}

function readRegistry(
  args: Record<string, unknown>,
  runtime: NorthstarRuntimeFacade,
  defaultCwd: string,
  options: { readonly deferLocalPathHygiene?: boolean | undefined } = {},
): RoadmapRegistry {
  if (args.registry && typeof args.registry === 'object') {
    const raw = args.registry as RoadmapRegistryInput;
    requireIsolation(typeof raw.repo === 'string');
    return {
      schema_version: raw.schema_version ?? 1,
      repo: raw.repo,
      last_run_at: raw.last_run_at ?? new Date().toISOString(),
      last_analyzed_sha: raw.last_analyzed_sha ?? null,
      autonomy_mode: raw.autonomy_mode ?? DEFAULT_AUTONOMY_MODE,
      north_stars: [...(raw.north_stars ?? [])],
      steps: (raw.steps ?? []).map((s) => normalizeStep(s)),
    };
  }
  if (typeof args.registry_markdown === 'string') {
    return parseRegistryMarkdown(args.registry_markdown);
  }
  if (typeof args.registry_path === 'string') {
    const abs = workspacePath(args.registry_path, defaultCwd);
    const raw = fs.readFileSync(abs, 'utf8');
    checkPayload(workspaceRepo(defaultCwd), raw, options);
    if (abs.endsWith('.json')) {
      const parsed = JSON.parse(raw) as RoadmapRegistryInput;
      checkPayload(workspaceRepo(defaultCwd), parsed, options);
      return loadRegistryInput({ registry: parsed, repo_path: defaultCwd }, runtime, defaultCwd, options);
    }
    return parseRegistryMarkdown(raw);
  }
  const repoPath = typeof args.repo_path === 'string' ? path.resolve(args.repo_path) : defaultCwd;
  const loaded = runtime.loadCanonicalRegistry({
    repoPath,
    repo: typeof args.repo === 'string' ? args.repo : null,
    wikiMode: (args.wiki as WikiProjectionMode | undefined) ?? 'auto',
    // Input resolution must not import Wiki edits before a requested sync passes preflight.
    dryRun: true,
  });
  return loaded.registry;
}

function buildResources() {
  return [
    {
      uri: 'northstar://templates/trajectory',
      name: 'Canonical Trajectory.md Template',
      description: 'Standard human-owned GitHub Wiki Trajectory.md template with North Stars, Non-Goals, Horizons, and Decision Triggers.',
      mimeType: 'text/markdown',
      read: () => renderTrajectoryTemplate(),
    },
    {
      uri: 'northstar://templates/swarm-statement',
      name: 'Default Tri-Agent Swarm Statement',
      description: 'Ready-to-run Antigravity /swarm statement orchestrating Claude Code, Codex, and Antigravity in full-auto hybrid mode.',
      mimeType: 'text/markdown',
      read: () => renderSwarmStatement(),
    },
    {
      uri: 'northstar://taxonomy/labels',
      name: 'Standardized Northstar Label Taxonomy',
      description: 'JSON catalog of standard GitHub labels (tiers, horizons, statuses, structural markers) used across every Northstar repo.',
      mimeType: 'application/json',
      read: () => JSON.stringify(STANDARD_LABELS, null, 2),
    },
    {
      uri: 'northstar://architecture/webhook-rules',
      name: 'Event-Driven Webhook Routing Rules',
      description: 'Ordered EIP Content-Based Router rule table mapping GitHub Webhooks to fast-path GitHub sync, agent-bus rooms, and tri-agent swarms.',
      mimeType: 'application/json',
      read: () => JSON.stringify(DEFAULT_WEBHOOK_RULES.map((r) => r.name), null, 2),
    },
  ];
}

function buildToolDefinitions(runtime: NorthstarRuntimeFacade, defaultCwd: string): ToolDescriptor[] {
  const repoPathProp: JsonSchemaProperty = {
    type: 'string',
    description: 'Path to the local git repository (defaults to current working directory).',
  };
  const repoProp: JsonSchemaProperty = {
    type: 'string',
    description: 'Explicit GitHub repo slug "owner/name" (optional; auto-detected via gh CLI).',
  };
  const projectProp: JsonSchemaProperty = {
    type: 'string', description: 'Use a linked GitHub Projects v2 number, auto for a single eligible project, or none to opt out.',
  };
  const partialProp: JsonSchemaProperty = {
    type: 'boolean', description: 'Only after the user accepts limited operation in response to preflight.prompt. Never grants permissions.',
  };

  return [
    {
      name: 'northstar_status',
      access: 'read',
      description:
        'Read repository features, permissions, linked Projects v2, roadmap, Wiki, harnesses and scorecard. Present preflight.prompt for all missing setup before starting work.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES, description: 'Wiki projection probe mode ("auto" or "off").' },
          project_number: projectProp,
        },
      },
      handler: async (a) =>
        runtime.statusAsync({
          projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : null,
          wikiMode: (a.wiki as WikiProjectionMode | undefined) ?? 'auto',
        }),
    },
    {
      name: 'northstar_init',
      access: 'write',
      description:
        'Check all required GitHub features before creating the roadmap branch and standard labels. Ask the user about preflight.prompt before retrying. Wiki enablement requires explicit approval.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          vision: { type: 'string', description: 'Optional initial Ultimate Vision paragraph for Trajectory.md.' },
          project_number: projectProp,
          allow_partial: partialProp,
          north_stars: { type: 'array', description: 'Optional list of { id, title, outcome } North Star objectives.' },
          non_goals: { type: 'array', description: 'Optional list of explicit Non-Goal strings.' },
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES, description: 'Wiki projection mode ("auto" default, or "off").' },
          enable_wiki: { type: 'boolean', description: 'Attempt to enable repository Wiki via GitHub API when disabled (requires Administration: write).' },
          enable_discussions: { type: 'boolean', description: 'Enable GitHub Discussions via GitHub API when disabled (default true). Emits a non-fatal warning if token lacks Administration: write.' },
          protect_roadmap_branch: { type: 'boolean', description: 'Ensure an active northstar-roadmap-protection branch ruleset blocking deletion and non-fast-forward pushes without requiring PRs (default true). Emits a non-fatal warning if permissions or plan lack rulesets.' },
          dry_run: { type: 'boolean', description: 'Preview without mutating GitHub or pushing branches/wiki.' },
          push: { type: 'boolean', description: 'Commit and push canonical branch and Wiki projection (default true).' },
          push_wiki: { type: 'boolean', description: 'Deprecated alias for push (default true).' },
        },
      },
      handler: (a) =>
        runtime.initRepository({
          projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
          allowPartial: a.allow_partial === true,
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : null,
          vision: typeof a.vision === 'string' ? a.vision : '',
          northStars: Array.isArray(a.north_stars) ? (a.north_stars as NorthStarObjective[]) : undefined,
          nonGoals: Array.isArray(a.non_goals) ? (a.non_goals as string[]) : undefined,
          wikiMode: (a.wiki as WikiProjectionMode | undefined) ?? 'auto',
          enableWiki: Boolean(a.enable_wiki),
          enableDiscussions: a.enable_discussions !== false,
          protectRoadmapBranch: a.protect_roadmap_branch !== false,
          dryRun: Boolean(a.dry_run),
          push: a.push !== false && a.push_wiki !== false,
        }),
    },
    {
      name: 'northstar_reconcile',
      access: 'write',
      description:
        'Idempotently reconcile canonical refs/heads/northstar-roadmap with GitHub Wiki: imports unilateral human /wiki/Trajectory edits into the branch and projects managed pages to /wiki/* while preserving Home.md and reporting drift or conflicts.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES, description: 'Wiki projection mode ("auto" default, or "off").' },
          dry_run: { type: 'boolean', description: 'Preview reconciliation without pushing commits.' },
          push: { type: 'boolean', description: 'Push branch imports and Wiki projection commits (default true).' },
        },
      },
      handler: (a) =>
        runtime.reconcileWiki({
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : null,
          wikiMode: (a.wiki as WikiProjectionMode | undefined) ?? 'auto',
          dryRun: Boolean(a.dry_run),
          push: a.push !== false,
        }),
    },
    {
      name: 'northstar_harvest',
      access: 'read',
      description:
        'Harvest the full Reality Dossier for a tri-agent roadmap swarm: Wiki Trajectory & Registry, git commits since last run, PRs, Releases, Issues with two-way human-pin reconciliation, Milestones, Discussions + reactions, and Projects v2.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          project_number: projectProp,
          commit_limit: { type: 'number', description: 'Maximum commits since last run (default 40).' },
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES },
        },
      },
      handler: (a) =>
        runtime.harvest({
          projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
          wikiMode: a.wiki === 'off' ? 'off' : 'auto',
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : null,
          commitLimit: typeof a.commit_limit === 'number' ? a.commit_limit : 40,
        }),
    },
    {
      name: 'northstar_validate',
      access: 'read',
      description:
        'Run the Chain of Responsibility validation pipeline: schema compliance, lowercase rm-NNN IDs, referential integrity, acyclic DAG check, critical path computation, and dlp-sanitizer@0.1 SPI / built-in hygiene scan.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          registry: { type: 'object' },
          registry_markdown: { type: 'string' },
          registry_path: { type: 'string' },
        },
      },
      handler: async (a) => {
        const reg = loadRegistryInput(a, runtime, defaultCwd, { deferLocalPathHygiene: true });
        return runtime.validateWithDlp(reg);
      },
    },
    {
      name: 'northstar_render',
      access: 'read',
      description:
        'Deterministically render Roadmap.md (Mermaid DAG, Quadrant Matrix, Scorecard, Metadata Cards), Roadmap-Registry.md, Roadmap-Ideas.md, Roadmap-Log.md, and _Sidebar.md.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          registry: { type: 'object' },
          registry_markdown: { type: 'string' },
          registry_path: { type: 'string' },
          delta: { type: 'object' },
          drift_notes: { type: 'array' },
          trajectory_proposals: { type: 'array' },
          questions: { type: 'array' },
          transport: { type: 'string' },
        },
      },
      handler: (a) => {
        const reg = loadRegistryInput(a, runtime, defaultCwd, { deferLocalPathHygiene: true });
        return runtime.core.renderWikiBundle(reg, {
          delta: (a.delta as Partial<MergeDelta> | undefined) ?? undefined,
          driftNotes: Array.isArray(a.drift_notes) ? (a.drift_notes as string[]) : undefined,
          trajectoryProposals: Array.isArray(a.trajectory_proposals) ? (a.trajectory_proposals as string[]) : undefined,
          questions: Array.isArray(a.questions) ? (a.questions as string[]) : undefined,
          transport: typeof a.transport === 'string' ? a.transport : undefined,
        });
      },
    },
    {
      name: 'northstar_merge',
      access: 'read',
      description:
        'EIP Proposal Aggregator: deterministically merge tri-agent Round 1/Round 2 proposals & votes into a Roadmap-Registry while honoring human_pin: true, recording majority Non-Goal rejections in DeadLetterChannel, and validating DAG acyclicity.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          registry: { type: 'object' },
          proposals: { type: 'array' },
        },
        required: ['proposals'],
      },
      handler: (a) => {
        const base = loadRegistryInput(a, runtime, defaultCwd);
        const merged = runtime.core.merge(base, a.proposals as ProposalInput[]);
        return { ok: merged.validation.ok, ...merged, analysis: analyzeGraph(merged.registry) };
      },
    },
    {
      name: 'northstar_step_upsert',
      access: 'write',
      description:
        'Add or update a single roadmap step (pinning with human_pin: true by default), re-validate the DAG, and optionally publish across all GitHub surfaces.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          registry: { type: 'object' },
          step: { type: 'object' },
          base_revision: { type: 'string' },
          human_pin: { type: 'boolean' },
          project_number: projectProp,
          allow_partial: partialProp,
          sync: { type: 'boolean' },
          autonomy_mode: { type: 'string', enum: AUTONOMY_MODES },
        },
        required: ['step'],
      },
      handler: (a) => {
        if (a.sync && a.registry) return { ok: false, error: 'Publish a human step against canonical state without a replacement registry.' };
        const source = a.sync ? runtime.loadCanonicalRegistry({
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : null, dryRun: true,
        }) : null;
        const reg = source?.registry ?? loadRegistryInput(a, runtime, defaultCwd);
        const stepIn = a.step as RoadmapStepInput;
        if (stepIn.consensus !== undefined) throw new Error('Human edits cannot assign swarm verdicts.');
        const idx = stepIn.id ? reg.steps.findIndex((s) => s.id === stepIn.id) : -1;
        const pin = a.human_pin !== undefined ? Boolean(a.human_pin) : true;
        const today = new Date().toISOString().slice(0, 10);
        let step;
        if (idx >= 0) {
          const prev = reg.steps[idx]!;
          step = normalizeStep({ ...prev, ...stepIn, human_pin: pin, updated_at: today });
          reg.steps[idx] = step;
        } else {
          step = normalizeStep({ ...stepIn, id: stepIn.id || nextStepId(reg.steps), human_pin: pin, updated_at: today });
          reg.steps.push(step);
        }
        const val = runtime.core.validate(reg);
        if (!val.ok) return { ...val, ok: false, step };
        if (a.sync) {
          return runtime.syncAllSurfaces({
            humanStepId: step.id,
            baseRevision: typeof a.base_revision === 'string' ? a.base_revision : source?.revision,
            projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
            allowPartial: a.allow_partial === true,
            repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
            repo: typeof a.repo === 'string' ? a.repo : reg.repo,
            registry: reg,
            autonomyMode: (a.autonomy_mode as AutonomyMode | undefined) ?? DEFAULT_AUTONOMY_MODE,
          });
        }
        return { ...val, ok: true, step, registry: reg };
      },
    },
    {
      name: 'northstar_sync',
      access: 'write',
      description:
        'Validate, secret-scrub, plan declarative SyncCommands, and publish across GitHub Wiki, Labels, Milestones, idempotent Issues, Discussions, and Projects v2. Defaults to full-auto mode.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          registry: { type: 'object' },
          registry_markdown: { type: 'string' },
          registry_path: { type: 'string', description: 'Path to a local Roadmap-Registry.md or registry.json file inside the checkout.' },
          base_revision: { type: 'string', description: 'Expected canonical refs/heads/northstar-roadmap commit SHA for optimistic concurrency.' },
          review_id: { type: 'string', description: 'Verified review from this MCP session. Uses the exact reviewed registry and revision.' },
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES, description: 'Wiki projection mode ("auto" default, or "off").' },
          autonomy_mode: { type: 'string', enum: AUTONOMY_MODES },
          promote_tiers: { type: 'array' },
          use_discussions: { type: 'boolean' },
          issue_edits: { type: 'array', description: 'Only reconcile approved issue edits against the canonical base revision. Use dry_run to preview.',
            items: { type: 'object', required: ['stepID', 'issue', 'field', 'expected', 'next'], additionalProperties: false, properties: {
              stepID: { type: 'string' }, issue: { type: 'number' }, field: { type: 'string', enum: ['parent','blockedBy','assignees','milestone','type'] },
              relatedIssue: { type: 'number' }, expected: { type: ['string', 'boolean', 'array'], description: 'Current name, membership boolean or list of assignee logins.' },
              next: { type: ['string', 'boolean', 'array'], description: 'Approved name, membership boolean or list of assignee logins.' },
            } } },
          project_status: { type: 'string', enum: PROJECT_STATUSES },
          project_schedule: { type: 'array', items: { type: 'object', required: ['stepID'], additionalProperties: false, properties: {
            stepID: { type: 'string' }, priority: { type: 'string' }, startDate: { type: 'string' }, targetDate: { type: 'string' }, iteration: { type: 'string' },
          } } },
          project_number: projectProp,
          allow_partial: partialProp,
          delta: { type: 'object' },
          drift_notes: { type: 'array' },
          trajectory_proposals: { type: 'array' },
          questions: { type: 'array' },
          transport: { type: 'string' },
          focus: { type: 'string' },
          notes: { type: 'string' },
          dry_run: { type: 'boolean' },
          push: { type: 'boolean' },
        },
      },
      handler: (a) => {
        if (typeof a.review_id === 'string') {
          const allowed = new Set(['review_id', 'project_number', 'allow_partial', 'push', 'dry_run']);
          if (Object.keys(a).some(key => !allowed.has(key))) {
            return { ok: false, error: 'A verified review cannot be combined with replacement inputs.' };
          }
          let plan;
          try {
            plan = runtime.reviews.resolve(runtime, a.review_id);
          } catch {
            return { ok: false, error: 'Review unavailable or evidence changed. Re-run the review.' };
          }
          return runtime.syncAllSurfaces({
              repoPath: plan.request.repoPath, repo: plan.request.repo, registry: plan.registry,
              autonomyMode: plan.request.autonomyMode, wikiMode: plan.request.wikiMode, focus: plan.request.focusPrompt,
              transport: 'agent-invocation@0.1', reviewId: plan.id, delta: plan.delta, baseRevision: plan.baseRevision,
              projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
              allowPartial: a.allow_partial === true, dryRun: Boolean(a.dry_run), push: a.push !== false,
          });
        }
        const reg = loadRegistryInput(a, runtime, defaultCwd, { deferLocalPathHygiene: true });
        return runtime.syncAllSurfaces({
          repoPath: typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd,
          repo: typeof a.repo === 'string' ? a.repo : reg.repo,
          registry: reg,
          baseRevision: typeof a.base_revision === 'string' ? a.base_revision : null,
          wikiMode: (a.wiki as WikiProjectionMode | undefined) ?? 'auto',
          autonomyMode: (a.autonomy_mode as AutonomyMode | undefined) ?? DEFAULT_AUTONOMY_MODE,
          promoteTiers: Array.isArray(a.promote_tiers) ? (a.promote_tiers as StepTier[]) : DEFAULT_PROMOTE_TIERS,
          useDiscussions: a.use_discussions !== false,
          allowPartial: a.allow_partial === true,
          projectNumber: typeof a.project_number === 'string' ? a.project_number : null,
          issueEdits: a.issue_edits === undefined ? undefined : parseIssueEdits(a.issue_edits),
          projectSchedule: a.project_schedule === undefined ? undefined : parseSchedule(a.project_schedule),
          projectStatus: a.project_status === undefined ? undefined : String(a.project_status),
          delta: (a.delta as Partial<MergeDelta> | undefined) ?? undefined,
          driftNotes: Array.isArray(a.drift_notes) ? (a.drift_notes as string[]) : undefined,
          trajectoryProposals: Array.isArray(a.trajectory_proposals) ? (a.trajectory_proposals as string[]) : undefined,
          questions: Array.isArray(a.questions) ? (a.questions as string[]) : undefined,
          transport: typeof a.transport === 'string' ? a.transport : undefined,
          focus: typeof a.focus === 'string' ? a.focus : undefined,
          notes: typeof a.notes === 'string' ? a.notes : undefined,
          dryRun: Boolean(a.dry_run),
          push: a.push !== false,
        });
      },
    },
    {
      name: 'northstar_swarm_statement',
      access: 'read',
      description:
        'Generate swarm prompts. Only execute=true starts read-only agent turns through the configured invocation provider. Never publishes.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo_path: repoPathProp,
          repo: repoProp,
          autonomy_mode: { type: 'string', enum: AUTONOMY_MODES },
          peer_mode: { type: 'string', enum: PEER_MODES },
          execute: { type: 'boolean', description: 'Explicitly run two rounds of read-only reviews in hybrid mode. May consume model usage.' },
          wiki: { type: 'string', enum: WIKI_PROJECTION_MODES },
          focus_prompt: { type: 'string' },
          promote_tiers: { type: 'array' },
          use_discussions: { type: 'boolean' },
          project_number: { type: 'string' },
        },
      },
      handler: (a) => {
        if (a.execute === true) {
          const repoPath = typeof a.repo_path === 'string' ? path.resolve(a.repo_path) : defaultCwd;
          if (a.promote_tiers !== undefined || a.project_number !== undefined || a.use_discussions !== undefined) {
            return { ok: false, error: 'Run a review without publication settings. Select the project on sync.' };
          }
          return runtime.reviews.execute(runtime, {
            repoPath, repo: workspaceRepo(repoPath, typeof a.repo === 'string' ? a.repo : null),
            peerMode: (a.peer_mode as PeerMode | undefined) ?? DEFAULT_PEER_MODE,
            autonomyMode: (a.autonomy_mode as AutonomyMode | undefined) ?? DEFAULT_AUTONOMY_MODE,
            wikiMode: a.wiki === 'off' ? 'off' : 'auto',
            focusPrompt: typeof a.focus_prompt === 'string' ? a.focus_prompt : undefined,
          });
        }
        return runtime.core.buildSwarmBundle({
          repo: workspaceRepo(defaultCwd),
          autonomyMode: (a.autonomy_mode as AutonomyMode | undefined) ?? DEFAULT_AUTONOMY_MODE,
          peerMode: (a.peer_mode as PeerMode | undefined) ?? DEFAULT_PEER_MODE,
          focusPrompt: typeof a.focus_prompt === 'string' ? a.focus_prompt : undefined,
          promoteTiers: Array.isArray(a.promote_tiers) ? (a.promote_tiers as StepTier[]) : undefined,
          useDiscussions: a.use_discussions !== false,
          projectNumber: typeof a.project_number === 'string' ? a.project_number : 'auto',
        });
      },
    },
    {
      name: 'northstar_webhook_route',
      access: 'read',
      description:
        'Process an incoming GitHub Webhook event through the EIP Content-Based Webhook Router (HMAC check, delivery deduplication, anti-loop filter, and multi-target Recipient List dispatch plan to agents, agent-messaging@1 rooms, or fast-path GitHub sync).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          event: { type: 'string', description: 'GitHub X-GitHub-Event name (e.g. gollum, issues, issue_comment, pull_request, release, discussion).' },
          delivery_id: { type: 'string', description: 'Unique X-GitHub-Delivery UUID for idempotent deduplication.' },
          payload: { type: 'object', description: 'Parsed GitHub webhook JSON payload.' },
          signature256: { type: 'string', description: 'Optional X-Hub-Signature-256 header when webhookSecret is configured.' },
        },
        required: ['event', 'payload'],
      },
      handler: async (a) => {
        const payload = a.payload as Record<string, unknown>;
        return runtime.core.routeWebhook({
          event: String(a.event),
          deliveryId: typeof a.delivery_id === 'string' ? a.delivery_id : `mcp-${Date.now()}`,
          signature256: typeof a.signature256 === 'string' ? a.signature256 : null,
          rawBody: JSON.stringify(payload),
          payload,
        });
      },
    },
  ];
}

export async function handleRpc(
  request: RpcRequest | null | undefined,
  options: RpcHandleOptions = {},
) {
  const { method, id, params = {} } = request ?? {};
  if (id === undefined) return null;

  const ok = (result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
  const err = (code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } });

  if (request?.jsonrpc !== '2.0') return err(-32600, 'Invalid JSON-RPC request');

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const version = (PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : PROTOCOL_VERSIONS[0];
    return ok({
      protocolVersion: version,
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'northstar', version: CORE_VERSION },
    });
  }

  if (method === 'ping') return ok({});

  const resources = buildResources();
  if (method === 'resources/list') {
    return ok({
      resources: resources.map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })),
    });
  }
  if (method === 'resources/templates/list') return ok({ resourceTemplates: [] });
  if (method === 'resources/read') {
    const found = resources.find((r) => r.uri === params.uri);
    if (!found) return err(-32002, `Unknown northstar resource: ${String(params.uri)}`);
    return ok({ contents: [{ uri: found.uri, mimeType: found.mimeType, text: found.read() }] });
  }

  const runtime = options.runtime ?? new NorthstarRuntimeFacade();
  const tools = buildToolDefinitions(runtime, options.defaultCwd ?? process.cwd());
  const readOnly = isReadOnlyMode(request, options);

  if (method === 'tools/list') {
    const visibleTools = readOnly ? tools.filter((t) => t.access === 'read') : tools;
    return ok({ tools: visibleTools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  }

  if (method !== 'tools/call') return err(-32601, `Unknown MCP method: ${String(method)}`);

  const descriptor = tools.find((t) => t.name === params.name);
  if (!descriptor) return err(-32602, `Unknown tool: ${String(params.name)}`);
  if (readOnly && descriptor.access !== 'read') {
    return err(-32602, `Tool "${descriptor.name}" is disabled in read-only mode`);
  }

  const toolArgs = params.arguments ?? {};
  try {
    validateArgs(descriptor.inputSchema, toolArgs);
  } catch (e) {
    return err(-32602, e instanceof Error ? e.message : String(e));
  }

  try {
    const { repo_path, registry_path, ...payload } = toolArgs;
    const key = workspaceRepo(typeof repo_path === 'string' ? repo_path : options.defaultCwd, options.sessionRepo);
    if (descriptor.name === 'northstar_validate' || descriptor.name === 'northstar_render' || descriptor.name === 'northstar_sync') {
      const { registry, registry_markdown, ...rest } = payload;
      checkPayload(key, rest);
      checkPayload(key, { registry, registry_markdown }, { deferLocalPathHygiene: true });
    } else {
      checkPayload(key, payload);
    }
    const value = await descriptor.handler(toolArgs);
    return ok({
      content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      isError: false,
    });
  } catch (e) {
    return ok({
      content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e instanceof Error && e.message === ISOLATION_ERROR ? ISOLATION_ERROR : 'Northstar operation failed. Check inputs and access.' }, null, 2) }],
      isError: true,
    });
  }
}

export async function serveMcp(
  stream: Readable = process.stdin,
  output: Writable = process.stdout,
  options: ServeMcpOptions = {},
): Promise<void> {
  const sessionRepo = workspaceRepo(options.defaultCwd);
  const runtime = new NorthstarRuntimeFacade();
  const write = (msg: unknown): void => {
    output.write(`${JSON.stringify(msg)}\n`);
  };
  let buffer = Buffer.alloc(0);

  for await (const chunk of stream) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    buffer = Buffer.concat([buffer, piece]);
    for (;;) {
      const nl = buffer.indexOf(0x0a);
      if (nl < 0) break;
      if (nl > MAX_FRAME_BYTES) throw new Error('MCP frame exceeds size limit');
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
        continue;
      }
      const reply = await handleRpc(msg as RpcRequest, {
        sessionRepo,
        defaultCwd: options.defaultCwd,
        runtime,
        readOnly: options.readOnly,
        headers: options.headers,
      });
      if (reply) write(reply);
    }
    if (buffer.length > MAX_FRAME_BYTES) throw new Error('MCP frame exceeds size limit');
  }
}
