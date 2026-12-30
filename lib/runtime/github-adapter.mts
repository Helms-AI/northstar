import { checkPayload, ISOLATION_ERROR, repositoryKey, repositoryRoom, requireIsolation } from '../core/repository-isolation.mts';
import { workspaceRepo, workspacePath } from './workspace.mts';
import { ReviewSession } from './review.mts';
import { isDeepStrictEqual } from 'node:util';
// Node 24 strict TypeScript EIP Channel Adapters wrapping git & gh CLI via execFileSync.
// Translates external GitHub canonical roadmap storage (`refs/heads/northstar-roadmap`),
// GitHub Wiki projection, Issues, Labels, Milestones, Discussions (GraphQL),
// and Projects v2 into canonical Northstar core commands and envelopes.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeGraph } from '../core/dag.mts';
import {
  compareIssueLabels,
  type LabelComparison,
  extractRoadmapIdFromBody,
  reconcileHumanPins,
  type ReconcileDiscussionInput,
  type ReconcileIssueInput,
} from '../core/eip-orchestration.mts';
import { RoadmapCoreFacade } from '../core/facade.mts';
import { completionEvidence, formatHygieneFindingsSummary, hasCompletionInputs, resolveAutonomyPolicy } from '../core/pipeline.mts';
import { parseTrajectoryNorthStars, renderRegistryMarkdown } from '../core/registry-codec.mts';
import {
  CORE_VERSION,
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PROMOTE_TIERS,
  DEFAULT_ROADMAP_REF,
  STANDARD_LABELS,
  STANDARD_WIKI_FILES,
  createEmptyRegistry,
  normalizeStep,
  type AutonomyMode,
  type GraphAnalysis,
  type MergeDelta,
  type NorthStarObjective,
  type PayloadScanResult,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type RoadmapStep,
  type StepTier,
  type ValidationResult,
  type WikiProjectionMode,
} from '../core/types.mts';
import { resolveWikiMode, RoadmapStorageService, type CanonicalLoadResult, type StorageServiceDependencies } from './roadmap-storage.mts';
import { ProjectGraph } from './project-graphql.mts';
import { ProjectSync, parseSchedule, type Schedule } from './project-sync.mts';
import { ensureMembership, readMembership } from './project-membership.mts';
import { parseIssueEdits, reconcileIssues, type IssueEdit } from './issue-edits.mts';
import { refreshIssueBody } from '../core/issue-body.mts';
import { evidenceFor, readReleases, type HarvestedIssue } from './release-evidence.mts';
import { readIssueFacts } from './issue-facts.mts';
import {
  ROADMAP_RULESET_NAME,
  ROADMAP_RULESET_RULES,
  checkRepository,
  privateWikiPlanLimited,
  probeRoadmapRuleset,
  type CheckOptions,
  type GitHubProbe,
  type RepositoryFeatures,
  type RepositoryPreflight,
  type RoadmapRulesetStatus,
} from './github-readiness.mts';
import {
  NorthstarSpiClient,
  type AgentInvocationTarget,
  type AgentMessagingRoomRecord,
  type DiscoveredHarnessRecord,
  type SpiResolutionOptions,
} from './spi-port.mts';

interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly status?: number | undefined;
}

function runExec(
  cmd: string,
  args: readonly string[],
  options: { readonly cwd?: string | undefined; readonly allowFail?: boolean | undefined; readonly input?: string } = {},
): ExecResult {
  try {
    const stdout = execFileSync(cmd, [...args], {
      cwd: options.cwd,
      input: options.input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
    });
    return { ok: true, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: string; status?: number };
    const stderr = String(e.stderr ?? e.message ?? '').trim();
    if (options.allowFail) {
      return {
        ok: false,
        stdout: String(e.stdout ?? '').trim(),
        stderr,
        status: e.status ?? 1,
      };
    }
    throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${stderr}`);
  }
}

function unchangedBody(repo: string, number: number, body: string, probe: GitHubProbe): boolean {
  const result = probe(['issue', 'view', String(number), '--repo', repo, '--json', 'number,url,body']);
  if (!result.ok) return false;
  try {
    const current: unknown = JSON.parse(result.stdout);
    return !!current && typeof current === 'object' && 'number' in current && current.number === number &&
      'url' in current && typeof current.url === 'string' && current.url.toLowerCase() === `https://github.com/${repo.toLowerCase()}/issues/${number}` &&
      'body' in current && current.body === body;
  } catch { return false; }
}

interface IssueSnapshot extends ReconcileIssueInput {
  readonly labels: readonly { readonly name: string }[];
  readonly title?: string;
  readonly url?: string;
}

function validIssue(value: unknown): value is IssueSnapshot {
  return typeof value === 'object' && value !== null &&
    'number' in value && typeof value.number === 'number' && Number.isSafeInteger(value.number) && value.number > 0 &&
    'state' in value && (value.state === 'OPEN' || value.state === 'CLOSED') &&
    'body' in value && (typeof value.body === 'string' || value.body === null) &&
    'labels' in value && Array.isArray(value.labels) && value.labels.every((label: unknown) =>
      typeof label === 'object' && label !== null && 'name' in label && typeof label.name === 'string');
}

// Emit one compact JSON array per page. Never treat a failed page as an empty issue list.
function readIssues(repo: string, cwd?: string): IssueSnapshot[] | null {
  const result = runExec('gh', ['api', `repos/${repo}/issues?state=all&per_page=100`, '--paginate', '--jq',
    '[.[] | select(.pull_request == null) | {number,title,body,state:(.state|ascii_upcase),labels:(.labels | map({name})),' +
    'url:.html_url,updatedAt:.updated_at} + (if has("milestone") then {milestone:(if .milestone == null then null else {title:.milestone.title} end)} else {} end)] | @json',
  ], { cwd, allowFail: true });
  if (!result.ok || !result.stdout) return null;
  const issues: IssueSnapshot[] = [];
  try {
    for (const line of result.stdout.split('\n')) {
      const page: unknown = JSON.parse(line);
      if (!Array.isArray(page) || !page.every(validIssue)) return null;
      issues.push(...page);
    }
  } catch {
    return null;
  }
  return issues;
}

export interface BinaryProbe {
  readonly available: boolean;
  readonly version: string | null;
}

function probeBinary(bin: string): BinaryProbe {
  try {
    const out = execFileSync(bin, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000,
    })
      .trim()
      .split('\n')[0];
    return { available: true, version: out ?? null };
  } catch {
    return { available: false, version: null };
  }
}

export interface MessagingEnvironmentSummary {
  readonly available: boolean;
  readonly connected: boolean;
  readonly provider: string | null;
  readonly transport: string;
  readonly identity: string | null;
  readonly rooms: readonly AgentMessagingRoomRecord[];
}

export interface InvocationEnvironmentSummary {
  readonly available: boolean;
  readonly error?: string | undefined;
  readonly provider: string | null;
  readonly targets: readonly AgentInvocationTarget[];
}

export interface EnvironmentDetectionResult {
  readonly git: BinaryProbe;
  readonly gh: BinaryProbe;
  readonly claude: BinaryProbe;
  readonly codex: BinaryProbe;
  readonly agentBus: BinaryProbe;
  readonly harnesses: Readonly<Record<string, DiscoveredHarnessRecord>>;
  readonly discoveryProvider: string | null;
  readonly messaging: MessagingEnvironmentSummary;
  readonly invocation: InvocationEnvironmentSummary;
  readonly triAgentReady: boolean;
  readonly hybridBusReady: boolean;
}

export function detectEnvironment(options: { readonly spi?: NorthstarSpiClient | undefined } = {}): EnvironmentDetectionResult {
  const spi = options.spi ?? new NorthstarSpiClient();
  const git = probeBinary('git');
  const gh = probeBinary('gh');
  const discovery = spi.discovery.detectFast();
  const claudeRec = discovery.harnesses.claude;
  const codexRec = discovery.harnesses.codex;
  const claude: BinaryProbe = claudeRec
    ? { available: claudeRec.detected, version: claudeRec.binaryVersion ?? claudeRec.version }
    : probeBinary('claude');
  const codex: BinaryProbe = codexRec
    ? { available: codexRec.detected, version: codexRec.binaryVersion ?? codexRec.version }
    : probeBinary('codex');
  const agentBus: BinaryProbe = { available: false, version: null };

  return {
    git,
    gh,
    claude,
    codex,
    agentBus,
    harnesses: discovery.harnesses,
    discoveryProvider: discovery.provider,
    messaging: {
      available: false,
      connected: false,
      provider: null,
      transport: 'fallback',
      identity: null,
      rooms: [],
    },
    invocation: {
      available: false,
      provider: null,
      targets: [],
    },
    triAgentReady: false,
    hybridBusReady: false,
  };
}

export async function detectEnvironmentAsync(spi: NorthstarSpiClient = new NorthstarSpiClient()): Promise<EnvironmentDetectionResult> {
  const git = probeBinary('git');
  const gh = probeBinary('gh');
  const [discovery, msgStatus, msgRooms, invTargets] = await Promise.all([
    spi.discovery.detect(),
    spi.messaging.status(),
    spi.messaging.rooms(),
    spi.invocation.listTargets(),
  ]);

  const claudeRec = discovery.harnesses.claude;
  const codexRec = discovery.harnesses.codex;
  const claudeTarget = invTargets.targets.find((t) => t.id === 'claude' || t.harness === 'claude');
  const codexTarget = invTargets.targets.find((t) => t.id === 'codex' || t.harness === 'codex');

  const claude: BinaryProbe = claudeRec
    ? { available: claudeRec.detected, version: claudeRec.binaryVersion ?? claudeRec.version }
    : claudeTarget
      ? { available: claudeTarget.available, version: claudeTarget.version }
      : probeBinary('claude');
  const codex: BinaryProbe = codexRec
    ? { available: codexRec.detected, version: codexRec.binaryVersion ?? codexRec.version }
    : codexTarget
      ? { available: codexTarget.available, version: codexTarget.version }
      : probeBinary('codex');

  const agentBus: BinaryProbe = msgStatus.available
    ? { available: true, version: msgStatus.provider ? `${msgStatus.provider} (${msgStatus.transport})` : null }
    : { available: false, version: null };
  const ready = invTargets.ok && invTargets.tier !== 'fallback'
    ? invTargets.targets.filter(t => t.status === 'ready' && t.available) : [];

  return {
    git,
    gh,
    claude,
    codex,
    agentBus,
    harnesses: discovery.harnesses,
    discoveryProvider: discovery.provider,
    messaging: {
      available: msgStatus.available,
      connected: msgStatus.connected,
      provider: msgStatus.provider,
      transport: msgStatus.transport,
      identity: msgStatus.identity,
      rooms: msgRooms.rooms,
    },
    invocation: {
      available: ready.length > 0,
      error: invTargets.error,
      provider: invTargets.provider,
      targets: invTargets.targets,
    },
    triAgentReady: ['claude', 'codex', 'antigravity'].every(role =>
      ready.some(t => t.harness === role && t.id === role) || ready.filter(t => t.harness === role).length === 1),
    hybridBusReady: msgStatus.available && msgStatus.connected,
  };
}

export interface DetectedRepoOk extends RepositoryFeatures {
  readonly ok: true;
  readonly url: string;
  readonly description: string;
}

export interface DetectedRepoErr {
  readonly ok: false;
  readonly error: string;
}

export type DetectedRepo = DetectedRepoOk | DetectedRepoErr;

export function detectRepo(repoPath = process.cwd(), explicitRepo: string | null = null): DetectedRepo {
  const blocked: DetectedRepoErr = { ok: false, error: ISOLATION_ERROR };
  let key: string;
  try { key = workspaceRepo(repoPath, explicitRepo); } catch { return blocked; }
  const viewer = runExec('gh', ['api', 'user', '--jq', '.login'], { cwd: repoPath, allowFail: true });
  if (!viewer.ok || !/^[a-z0-9-]+$/i.test(viewer.stdout)) return blocked;
  const args = ['repo', 'view', key];
  args.push('--json', 'nameWithOwner,url,hasWikiEnabled,hasDiscussionsEnabled,hasIssuesEnabled,hasProjectsEnabled,isPrivate,isArchived,viewerPermission,defaultBranchRef,description');
  const res = runExec('gh', args, { cwd: repoPath, allowFail: true });
  if (!res.ok) {
    return { ok: false, error: 'Unable to detect GitHub repository via gh CLI' };
  }
  const malformed: DetectedRepoErr = { ok: false, error: 'Incomplete GitHub repository settings. Check gh access and version.' };
  let data: unknown;
  try { data = JSON.parse(res.stdout); } catch { return malformed; }
  if (!data || typeof data !== 'object' ||
      !('nameWithOwner' in data) || typeof data.nameWithOwner !== 'string' || !/^[^/]+\/[^/]+$/.test(data.nameWithOwner) ||
      !('url' in data) || typeof data.url !== 'string' ||
      !('hasWikiEnabled' in data) || typeof data.hasWikiEnabled !== 'boolean' ||
      !('hasDiscussionsEnabled' in data) || typeof data.hasDiscussionsEnabled !== 'boolean' ||
      !('hasIssuesEnabled' in data) || typeof data.hasIssuesEnabled !== 'boolean' ||
      !('hasProjectsEnabled' in data) || typeof data.hasProjectsEnabled !== 'boolean' ||
      !('isPrivate' in data) || typeof data.isPrivate !== 'boolean' ||
      !('isArchived' in data) || typeof data.isArchived !== 'boolean' ||
      !('viewerPermission' in data) || typeof data.viewerPermission !== 'string' ||
      !('defaultBranchRef' in data)) return malformed;
  if (data.nameWithOwner.toLowerCase() !== key || data.url.toLowerCase() !== 'https://github.com/' + key ||
      !data.viewerPermission) return blocked;
  const branch = data.defaultBranchRef;
  if (branch !== null && (typeof branch !== 'object' || !('name' in branch) || typeof branch.name !== 'string')) return malformed;
  const parts = data.nameWithOwner.split('/');
  const owner = parts[0] ?? '';
  const name = parts[1] ?? '';
  return {
    ok: true,
    repo: data.nameWithOwner,
    owner,
    name,
    url: data.url,
    description: 'description' in data && typeof data.description === 'string' ? data.description : '',
    hasWikiEnabled: data.hasWikiEnabled,
    hasDiscussionsEnabled: data.hasDiscussionsEnabled,
    hasIssuesEnabled: data.hasIssuesEnabled,
    hasProjectsEnabled: data.hasProjectsEnabled,
    isPrivate: data.isPrivate,
    wikiPlanLimited: data.isPrivate && data.url.startsWith('https://github.com/') &&
      privateWikiPlanLimited(owner, (args) => runExec('gh', args, { cwd: repoPath, allowFail: true })),
    isArchived: data.isArchived,
    viewerPermission: data.viewerPermission,
    defaultBranch: branch && typeof branch.name === 'string' ? branch.name : null,
  };
}

function preflightFor(repo: DetectedRepoOk, options: CheckOptions, snapshot?: CanonicalLoadResult): RepositoryPreflight {
  return checkRepository(repo, {
    ...options,
    wikiState: snapshot?.storage.wikiState,
    pendingImport: snapshot?.pendingImport,
    conflicts: Boolean(snapshot?.storage.conflicts.length),
  }, (args) => runExec('gh', args, { allowFail: true }));
}

interface SetupRequired {
  readonly ok: false;
  readonly repo: string;
  readonly preflight: RepositoryPreflight;
  readonly error: string;
}

function setupRequired(repo: string, preflight: RepositoryPreflight, live: boolean): SetupRequired | null {
  if (preflight.canProceed || (!live && !preflight.findings.some((f) => f.required))) return null;
  return { ok: false, repo, preflight, error: preflight.prompt ?? 'GitHub setup required.' };
}

export function openWikiInBrowser(repo: string): { readonly ok: boolean; readonly url: string; readonly error?: string } {
  const url = `https://github.com/${repo}/wiki`;
  const res = runExec('gh', ['browse', '--wiki', '--repo', repo], { allowFail: true });
  return res.ok ? { ok: true, url } : { ok: false, url, error: res.stderr || 'Unable to open Wiki in browser' };
}

interface DiscussionNode {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly body: string;
  readonly updatedAt: string;
  readonly category: { readonly id: string; readonly name: string; readonly slug: string } | null;
  readonly reactions: Record<string, number>;
  readonly recentComments: readonly { readonly author?: { readonly login?: string } | null; readonly body: string; readonly createdAt: string }[];
}

function fetchDiscussionsGraphql(owner: string, name: string) {
  const query = `query($owner:String!,$name:String!){
    repository(owner:$owner,name:$name){
      discussionCategories(first:20){nodes{id name slug}}
      discussions(first:40,orderBy:{field:UPDATED_AT,direction:DESC}){
        nodes{
          id number title url body updatedAt
          category{id name slug}
          reactionGroups{content reactors{totalCount}}
          comments(last:5){nodes{author{login} body createdAt}}
        }
      }
    }
  }`;
  const res = runExec('gh', ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`], {
    allowFail: true,
  });
  if (!res.ok) return { ok: false, categories: [] as { id: string; name: string; slug: string }[], discussions: [] as DiscussionNode[], error: res.stderr };
  const parsed = JSON.parse(res.stdout) as {
    data?: {
      repository?: {
        discussionCategories?: { nodes?: { id: string; name: string; slug: string }[] };
        discussions?: {
          nodes?: Array<{
            id: string;
            number: number;
            title: string;
            url: string;
            body: string;
            updatedAt: string;
            category: { id: string; name: string; slug: string } | null;
            reactionGroups?: Array<{ content: string; reactors?: { totalCount?: number } }>;
            comments?: { nodes?: Array<{ author?: { login?: string } | null; body: string; createdAt: string }> };
          }>;
        };
      };
    };
  };
  const repoNode = parsed.data?.repository;
  const categories = repoNode?.discussionCategories?.nodes ?? [];
  const discussions: DiscussionNode[] = (repoNode?.discussions?.nodes ?? []).map((d) => {
    const reactions: Record<string, number> = {};
    for (const rg of d.reactionGroups ?? []) {
      reactions[rg.content] = rg.reactors?.totalCount ?? 0;
    }
    return {
      id: d.id,
      number: d.number,
      title: d.title,
      url: d.url,
      body: d.body ?? '',
      updatedAt: d.updatedAt,
      category: d.category,
      reactions,
      recentComments: d.comments?.nodes ?? [],
    };
  });
  return { ok: true, categories, discussions };
}

function findDiscussionCategory(categories: readonly { id: string; name: string; slug: string }[]) {
  const preferred = ['ideas', 'roadmap', 'general', 'q-a'];
  for (const slug of preferred) {
    const found = categories.find((c) => c.slug.toLowerCase() === slug || c.name.toLowerCase() === slug);
    if (found) return found;
  }
  return categories[0] ?? null;
}

function createDiscussionGraphql(args: { readonly repoId: string; readonly categoryId: string; readonly title: string; readonly body: string }) {
  const mutation = `mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){
    createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){
      discussion{number url}
    }
  }`;
  const res = runExec(
    'gh',
    ['api', 'graphql', '-f', `query=${mutation}`, '-f', `repoId=${args.repoId}`, '-f', `catId=${args.categoryId}`, '-f', `title=${args.title}`, '-f', `body=${args.body}`],
    { allowFail: true },
  );
  if (!res.ok) return { ok: false as const, error: res.stderr };
  const parsed = JSON.parse(res.stdout) as { data?: { createDiscussion?: { discussion?: { number: number; url: string } } } };
  return { ok: true as const, discussion: parsed.data?.createDiscussion?.discussion ?? null };
}

function bootstrapLabels({ repo, dryRun = false }: { readonly repo: string; readonly dryRun?: boolean | undefined }) {
  const actions: Array<{ action: string; name: string; color?: string; error?: string }> = [];
  for (const label of STANDARD_LABELS) {
    if (dryRun) {
      actions.push({ action: 'would-create-label', name: label.name, color: label.color });
      continue;
    }
    const res = runExec(
      'gh',
      ['label', 'create', label.name, '--repo', repo, '--color', label.color, '--description', label.description, '--force'],
      { allowFail: true },
    );
    actions.push(
      res.ok ? { action: 'ensured-label', name: label.name } : { action: 'label-error', name: label.name, error: res.stderr },
    );
  }
  return { ok: actions.every((a) => a.action !== 'label-error'), actions };
}

export interface EnableDiscussionsResult {
  readonly ok: boolean;
  readonly enabled: boolean;
  readonly alreadyEnabled?: boolean | undefined;
  readonly wouldEnable?: boolean | undefined;
  readonly skipped?: boolean | undefined;
  readonly warning?: string | undefined;
  readonly error?: string | undefined;
}

export type RoadmapRulesetAction = 'created' | 'present' | 'would-create' | 'skipped' | 'warning';

export interface RoadmapRulesetResult {
  readonly ok: boolean;
  readonly action: RoadmapRulesetAction;
  readonly state: RoadmapRulesetStatus['state'] | 'skipped';
  readonly name: string;
  readonly ref: string;
  readonly id: number | null;
  readonly enforcement: string | null;
  readonly rules: readonly string[];
  readonly requiresPullRequest: boolean;
  readonly warning?: string | undefined;
  readonly error?: string | undefined;
}

function sanitizeGitHubError(stderr: string): string {
  return stderr.trim().slice(0, 220);
}

function ensureDiscussionsEnabled(repo: DetectedRepoOk, cwd?: string): EnableDiscussionsResult {
  if (repo.hasDiscussionsEnabled) {
    return { ok: true, enabled: true, alreadyEnabled: true };
  }
  const res = runExec('gh', ['api', '-X', 'PATCH', `repos/${repo.repo}`, '-F', 'has_discussions=true', '--jq', '.has_discussions'], {
    cwd,
    allowFail: true,
  });
  if (res.ok && res.stdout === 'true') {
    return { ok: true, enabled: true };
  }
  const error = res.ok
    ? `GitHub API did not confirm Discussions enablement on ${repo.repo}.`
    : sanitizeGitHubError(res.stderr || `Unable to enable Discussions on ${repo.repo}.`);
  return {
    ok: false,
    enabled: false,
    warning: `Could not auto-enable GitHub Discussions on ${repo.repo} (requires Administration: write). Enable it in Settings -> General -> Features.`,
    error,
  };
}

function ensureRoadmapBranchProtection(repo: DetectedRepoOk, cwd?: string): RoadmapRulesetResult {
  const probe: GitHubProbe = (args) => runExec('gh', args, { cwd, allowFail: true });
  const current = probeRoadmapRuleset(repo, probe);
  if (current.state === 'protected') {
    return { ...current, ok: true, action: 'present' };
  }
  if (current.state === 'drifted') {
    return {
      ...current,
      ok: false,
      action: 'warning',
      warning: current.message ?? `Existing ${ROADMAP_RULESET_NAME} ruleset differs from the expected lightweight rule.`,
    };
  }
  if (current.state === 'unavailable') {
    return {
      ...current,
      ok: false,
      action: 'warning',
      warning: current.message ?? `Could not check or create ${ROADMAP_RULESET_NAME} ruleset (requires Administration: write and a supported GitHub plan).`,
    };
  }
  const payload = {
    name: ROADMAP_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [DEFAULT_ROADMAP_REF], exclude: [] } },
    rules: ROADMAP_RULESET_RULES.map((type) => ({ type })),
  };
  const createRes = runExec('gh', ['api', '-X', 'POST', `repos/${repo.repo}/rulesets`, '--input', '-'], {
    cwd,
    allowFail: true,
    input: JSON.stringify(payload),
  });
  if (!createRes.ok) {
    const error = sanitizeGitHubError(createRes.stderr || `Unable to create ${ROADMAP_RULESET_NAME} ruleset.`);
    return {
      ...current,
      state: 'unavailable',
      ok: false,
      action: 'warning',
      warning: `Could not create ${ROADMAP_RULESET_NAME} branch ruleset on ${repo.repo} (requires Administration: write and a supported GitHub plan).`,
      error,
    };
  }
  let createdId: number | null = null;
  try {
    const parsed = JSON.parse(createRes.stdout) as { readonly id?: unknown };
    if (typeof parsed.id === 'number' && Number.isSafeInteger(parsed.id) && parsed.id > 0) createdId = parsed.id;
  } catch {
    createdId = null;
  }
  return {
    ok: true,
    action: 'created',
    state: 'protected',
    name: ROADMAP_RULESET_NAME,
    ref: DEFAULT_ROADMAP_REF,
    id: createdId,
    enforcement: 'active',
    rules: [...ROADMAP_RULESET_RULES],
    requiresPullRequest: false,
  };
}

export interface RuntimeStatusResult {
  readonly preflight?: RepositoryPreflight;
  readonly ok: boolean;
  readonly version: typeof CORE_VERSION;
  readonly defaultAutonomyMode: AutonomyMode;
  readonly environment: EnvironmentDetectionResult;
  readonly repo: DetectedRepo;
  readonly ruleset?: RoadmapRulesetStatus | undefined;
  readonly storage?: unknown;
  readonly wiki?: {
    readonly initialized: boolean;
    readonly state: string;
    readonly projectionState: string;
    readonly hasTrajectory: boolean;
    readonly hasRegistry: boolean;
    readonly hasRoadmap: boolean;
    readonly message: string | null;
  } | undefined;
  readonly scorecard?: unknown[] | undefined;
  readonly counts?: unknown;
  readonly error?: string | undefined;
}

export interface RuntimeValidateResult {
  readonly ok: boolean;
  readonly validation: ValidationResult;
  readonly hygiene: PayloadScanResult;
  readonly analysis: GraphAnalysis;
}

export type ProjectSyncAction = {
  readonly id: string;
  readonly project: string;
} & (
  | { readonly action: 'would-sync-project-item'; readonly issueUrl: null; readonly pendingIssue: true }
  | { readonly action: 'would-sync-project-item'; readonly issueUrl: string; readonly pendingIssue: false }
  | { readonly action: 'synced-project-item'; readonly issueUrl: string; readonly itemId: string }
  | { readonly action: 'project-sync-error'; readonly issueUrl: string | null; readonly error: string }
);

function verifiedCompletion(repo: string, step: RoadmapStep, cwd: string): boolean {
  if (!hasCompletionInputs(repo, step)) return false;
  return step.shipped_evidence.every(raw => {
    const ref = completionEvidence(repo, raw);
    if (!ref) return false;
    const read = (endpoint: string, query: string): string | null => {
      const result = runExec('gh', ['api', 'repos/' + repo + '/' + endpoint, '--jq', query], { cwd, allowFail: true });
      return result.ok ? result.stdout : null;
    };
    if (ref.kind === 'pull') {
      return read('pulls/' + ref.value, 'select(.merged == true) | .base.repo.full_name')?.toLowerCase() === repo.toLowerCase();
    }
    if (ref.kind === 'release') {
      return read('releases/tags/' + ref.value, 'select(.draft == false and .published_at != null) | .tag_name') === ref.value;
    }
    const sha = read('commits/' + ref.value, '.sha');
    return !!sha && /^[a-f0-9]{40}$/.test(sha) && sha.startsWith(ref.value) &&
      runExec('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd, allowFail: true }).ok;
  });
}

/** GoF Runtime Facade wrapping RoadmapCoreFacade + RoadmapStorageService + SPI & GitHub Channel Adapters. */
export class NorthstarRuntimeFacade {
  private readonly projectProbe: GitHubProbe | undefined;
  readonly reviews = new ReviewSession();
  readonly core: RoadmapCoreFacade;
  readonly storage: RoadmapStorageService;
  readonly spi: NorthstarSpiClient;

  constructor(
    options: {
      readonly webhookSecret?: string | undefined;
      readonly projectProbe?: GitHubProbe;
      readonly storageDeps?: StorageServiceDependencies | undefined;
      readonly spi?: NorthstarSpiClient | undefined;
      readonly spiOptions?: SpiResolutionOptions | undefined;
    } = {},
  ) {
    this.projectProbe = options.projectProbe;
    this.core = new RoadmapCoreFacade(options);
    this.spi = options.spi ?? new NorthstarSpiClient({ workspaceRoot: process.cwd(), ...options.spiOptions });
    this.storage = new RoadmapStorageService({
      bus: this.core.bus,
      dlpSanitizer: this.spi.dlp,
      ...options.storageDeps,
    });
  }

  /** Read-only repository + canonical branch + Wiki projection status (zero remote mutations). */
  status(options: {
    readonly projectNumber?: string | null | undefined;
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
  } = {}): RuntimeStatusResult {
    const environment = detectEnvironment({ spi: this.spi });
    return this.#buildStatus(options, environment);
  }

  /** Async SPI-aware repository status consulting harness-discovery@1, agent-messaging@1, and agent-invocation@0.1. */
  async statusAsync(options: {
    readonly projectNumber?: string | null | undefined;
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
  } = {}): Promise<RuntimeStatusResult> {
    const environment = await detectEnvironmentAsync(this.spi);
    return this.#buildStatus(options, environment);
  }

  /** Validate registry via core pipeline and dlp-sanitizer@0.1 SPI pipeline (fail-closed on external errors, built-in fallback). */
  async validateWithDlp(registry: RoadmapRegistry | RoadmapRegistryInput): Promise<RuntimeValidateResult> {
    const key = workspaceRepo();
    requireIsolation(typeof registry.repo === 'string');
    checkPayload(key, registry, { deferLocalPathHygiene: true });
    const coreRes = this.core.validate(registry);
    const dlpRes = await this.spi.dlp.scanPayloadMapAsync({
      'Roadmap-Registry.md': renderRegistryMarkdown(registry),
    });
    const hygiene: PayloadScanResult =
      dlpRes.provider === 'builtin-regex-fallback'
        ? { ...coreRes.hygiene, provider: dlpRes.provider }
        : dlpRes;
    return {
      ok: coreRes.validation.ok && coreRes.hygiene.ok && dlpRes.ok,
      validation: coreRes.validation,
      hygiene,
      analysis: coreRes.analysis,
    };
  }

  #buildStatus(
    options: {
      readonly projectNumber?: string | null | undefined;
      readonly repoPath?: string | undefined;
      readonly repo?: string | null | undefined;
      readonly wikiMode?: WikiProjectionMode | undefined;
    },
    environment: EnvironmentDetectionResult,
  ): RuntimeStatusResult {
    const repoPath = options.repoPath ?? process.cwd();
    const repo = detectRepo(repoPath, options.repo ?? null);
    environment = { ...environment, messaging: { ...environment.messaging,
      rooms: repo.ok ? environment.messaging.rooms.filter(room => room.id === repositoryRoom(repo.repo)) : [],
    } };
    if (!repo.ok) {
      return {
        ok: false,
        error: repo.error,
        version: CORE_VERSION,
        defaultAutonomyMode: DEFAULT_AUTONOMY_MODE,
        environment,
        repo,
      };
    }
    const loaded = this.storage.probeStatus(repo, { wikiMode: options.wikiMode ?? 'auto' });
    const preflight = preflightFor(repo, options, loaded);
    const ruleset = probeRoadmapRuleset(repo, (args) => runExec('gh', args, { cwd: repoPath, allowFail: true }));
    let scorecard: unknown[] = [];
    let counts: unknown = null;
    if (loaded.registry) {
      const analysis = analyzeGraph(loaded.registry);
      scorecard = analysis.scorecard;
      counts = analysis.counts;
    }
    return {
      ok: loaded.ok,
      preflight,
      version: CORE_VERSION,
      defaultAutonomyMode: DEFAULT_AUTONOMY_MODE,
      environment,
      repo,
      ruleset,
      storage: loaded.storage,
      wiki: {
        initialized: loaded.storage.wikiState === 'ready',
        state: loaded.storage.wikiState,
        projectionState: loaded.storage.projectionState,
        hasTrajectory: Boolean(loaded.trajectory),
        hasRegistry: Boolean(loaded.pages[STANDARD_WIKI_FILES.registry]),
        hasRoadmap: Boolean(loaded.pages[STANDARD_WIKI_FILES.roadmap]),
        message: loaded.storage.message,
      },
      scorecard,
      counts,
      error: loaded.error,
    };
  }

  /** Shared canonical registry loader used by both CLI and MCP (auto-imports unilateral Wiki Trajectory edits). */
  loadCanonicalRegistry(options: {
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly dryRun?: boolean | undefined;
  } = {}) {
    const repoPath = options.repoPath ?? process.cwd();
    const info = detectRepo(repoPath, options.repo ?? null);
    if (!info.ok) throw new Error(info.error);
    const loaded = this.storage.loadCanonical(info, {
      wikiMode: options.wikiMode ?? 'auto',
      dryRun: options.dryRun,
    });
    if (!loaded.ok) throw new Error(loaded.error ?? 'Failed loading canonical roadmap storage');
    if (!loaded.registry) {
      throw new Error(
        loaded.registryParseError
          ? `Canonical Roadmap-Registry.md failed to parse: ${loaded.registryParseError}`
          : `No Roadmap-Registry.md found in ${info.repo} (${loaded.storage.canonicalRef}). Run northstar init first.`,
      );
    }
    return { info, registry: loaded.registry, revision: loaded.revision, storage: loaded.storage };
  }

  harvest(options: {
    readonly projectNumber?: string | null | undefined;
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly commitLimit?: number | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
  } = {}) {
    const repoPath = options.repoPath ?? process.cwd();
    const info = detectRepo(repoPath, options.repo ?? null);
    if (!info.ok) return info;

    const loaded = this.storage.loadCanonical(info, { wikiMode: options.wikiMode ?? 'auto', importWikiEdits: false });
    const preflight = preflightFor(info, options, loaded);
    const registry: RoadmapRegistry = loaded.registry ?? createEmptyRegistry(info.repo);
    if (loaded.trajectory) {
      const parsedNs = parseTrajectoryNorthStars(loaded.trajectory);
      if (parsedNs.length > 0) registry.north_stars = parsedNs;
    }

    const headSha = runExec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: repoPath, allowFail: true }).stdout || null;
    const commitLimit = options.commitLimit ?? 40;
    const sinceRange = registry.last_analyzed_sha ? `${registry.last_analyzed_sha}..HEAD` : null;
    let commitsRes = runExec('git', sinceRange ? ['log', '--oneline', `-${commitLimit}`, sinceRange] : ['log', '--oneline', `-${commitLimit}`], {
      cwd: repoPath,
      allowFail: true,
    });
    if (!commitsRes.ok && sinceRange) {
      commitsRes = runExec('git', ['log', '--oneline', `-${commitLimit}`], { cwd: repoPath, allowFail: true });
    }
    const commits = commitsRes.ok && commitsRes.stdout ? commitsRes.stdout.split('\n').filter(Boolean) : [];

    const prsRes = runExec(
      'gh',
      ['pr', 'list', '--repo', info.repo, '--state', 'all', '--limit', '40', '--json', 'number,title,state,mergedAt,labels,url'],
      { cwd: repoPath, allowFail: true },
    );
    const prs = prsRes.ok && prsRes.stdout ? (JSON.parse(prsRes.stdout) as unknown[]) : [];

    const releaseIndex = readReleases(info, args => runExec('gh', args, { cwd: repoPath, allowFail: true }));
    const releases = releaseIndex?.releases ?? [];

    const snapshot = readIssues(info.repo, repoPath);
    const issues = snapshot ?? [];
    const linked = new Map<number, string>();
    for (const issue of issues) {
      const id = extractRoadmapIdFromBody(issue.body ?? '');
      if (id) linked.set(issue.number, id);
    }
    const issueFacts = readIssueFacts(info, linked, args => runExec('gh', args, { cwd: repoPath, allowFail: true }))
      .map((issue): HarvestedIssue => {
        const stepID = linked.get(issue.number);
        if (!stepID) throw new Error(ISOLATION_ERROR);
        return { ...issue, stepID, evidence: evidenceFor(issue, releaseIndex) };
      });

    const milestonesRes = runExec('gh', ['api', `repos/${info.repo}/milestones?state=all`], { allowFail: true });
    const milestones = milestonesRes.ok && milestonesRes.stdout ? (JSON.parse(milestonesRes.stdout) as Record<string, unknown>[]) : [];

    const discussionsData = info.hasDiscussionsEnabled
      ? fetchDiscussionsGraphql(info.owner, info.name)
      : { ok: true, categories: [], discussions: [] as DiscussionNode[] };

    const reconciled = reconcileHumanPins(
      registry,
      issues,
      discussionsData.discussions as readonly ReconcileDiscussionInput[],
      this.core.bus,
    );
    let board: ProjectSync | undefined;
    let boardError: string | undefined;
    if (preflight.selectedBoard) {
      const probe = (args: readonly string[]): ExecResult => runExec('gh', args, { cwd: repoPath, allowFail: true });
      try {
        const graph = new ProjectGraph(preflight.selectedBoard, this.projectProbe ?? probe);
        board = new ProjectSync(graph, info.repo, reconciled.registry.steps, []);
        for (const step of reconciled.registry.steps) {
          if (!step.github.issue || step.status === 'superseded') continue;
          const membership = readMembership(info, step.github.issue, preflight.selectedBoard, probe);
          if (!membership.ok) throw new Error(membership.error);
          if (membership.itemId) board.harvest(step, membership.itemId);
        }
      } catch (error) {
        boardError = error instanceof Error ? error.message : 'Project read failed.';
      }
    } else if (options.projectNumber && options.projectNumber !== 'none') boardError = 'Project unavailable.';
    const analysis = analyzeGraph(reconciled.registry);

    const keyDocs: Record<string, string> = {};
    for (const rel of ['README.md', 'AGENTS.md', 'CHANGELOG.md']) {
      const p = path.join(repoPath, rel);
      if (!fs.existsSync(p)) continue;
      const document = fs.readFileSync(workspacePath(p), 'utf8');
      // Optional documents are indivisible. Never send fragments of a rejected document.
      try { checkPayload(info.repo, document); } catch { continue; }
      keyDocs[rel] = document.slice(0, 6000);
    }

    checkPayload(info.repo, { commits, prs, issues, issueFacts, releases, discussions: discussionsData.discussions, keyDocs });
    return {
      ok: loaded.ok,
      pendingImport: loaded.pendingImport === true,
      evidenceAvailable: !boardError && commitsRes.ok && prsRes.ok && releaseIndex !== undefined &&
        issueFacts.every(issue => issue.pullRequests !== undefined) && snapshot !== null && milestonesRes.ok && discussionsData.ok &&
        registry.steps.every(step => (step.github.issue === null || issues.some(issue =>
          issue.number === step.github.issue && extractRoadmapIdFromBody(issue.body ?? '') === step.id)) &&
          (step.github.discussion === null || discussionsData.discussions.some(disc =>
            disc.number === step.github.discussion && extractRoadmapIdFromBody(disc.body) === step.id))),
      preflight,
      repo: info,
      headSha,
      storage: loaded.storage,
      storageRevision: loaded.revision,
      wiki: {
        initialized: loaded.storage.wikiState === 'ready',
        state: loaded.storage.wikiState,
        projectionState: loaded.storage.projectionState,
        hasTrajectory: Boolean(loaded.trajectory),
        hasRegistry: Boolean(loaded.pages[STANDARD_WIKI_FILES.registry]),
        trajectory: loaded.trajectory,
        registryParseError: loaded.registryParseError,
        importedTrajectory: loaded.importedTrajectory,
        message: loaded.storage.message,
      },
      registry: reconciled.registry,
      analysis,
      humanPinEvents: reconciled.pinEvents,
      git: { commits },
      github: {
        prs,
        releases,
        issueFacts,
        issuesCount: issues.length,
        roadmapIssues: issues.filter(
          (i) => (i.labels ?? []).some((l) => (typeof l === 'string' ? l : l.name) === 'roadmap:step') || Boolean(extractRoadmapIdFromBody(i.body ?? '')),
        ),
        milestones: Array.isArray(milestones)
          ? milestones.map((m) => ({
              number: m.number,
              title: m.title,
              state: m.state,
              open_issues: m.open_issues,
              closed_issues: m.closed_issues,
            }))
          : [],
        discussionsEnabled: info.hasDiscussionsEnabled,
        discussionCategories: discussionsData.categories,
        discussions: discussionsData.discussions,
        projects: preflight.projects.linked,
        projectFields: board?.fields,
        projectWorkflows: board?.schema.workflows,
        projectError: boardError,
      },
      keyDocs,
      error: loaded.error,
    };
  }

  initRepository(options: {
    readonly projectNumber?: string | null | undefined;
    readonly allowPartial?: boolean | undefined;
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly vision?: string | undefined;
    readonly trajectory?: string | undefined;
    readonly northStars?: readonly NorthStarObjective[] | undefined;
    readonly nonGoals?: readonly string[] | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly enableWiki?: boolean | undefined;
    readonly enableDiscussions?: boolean | undefined;
    readonly protectRoadmapBranch?: boolean | undefined;
    readonly openWiki?: boolean | undefined;
    readonly dryRun?: boolean | undefined;
    readonly push?: boolean | undefined;
    readonly pushWiki?: boolean | undefined;
  } = {}) {
    const repoPath = options.repoPath ?? process.cwd();
    const info = detectRepo(repoPath, options.repo ?? null);
    if (!info.ok) return info;

    try {
      const { repoPath: _path, ...payload } = options;
      checkPayload(info.repo, payload);
    } catch { return { ok: false as const, error: ISOLATION_ERROR }; }
    const dryRun = Boolean(options.dryRun);
    const shouldPush = !dryRun && options.push !== false && options.pushWiki !== false;
    const wikiMode = resolveWikiMode(info, options.wikiMode);
    const enableDiscussionsRequested = options.enableDiscussions !== false;
    const protectRoadmapBranchRequested = options.protectRoadmapBranch !== false;

    if (options.wikiMode === 'off' && options.enableWiki) {
      return { ok: false as const, repo: info.repo, error: 'Cannot combine --wiki off with --enable-wiki' };
    }

    const wikiCheck = info.hasWikiEnabled && wikiMode !== 'off' ? this.storage.probeStatus(info, { wikiMode }) : undefined;
    const preflight = preflightFor(info, { ...options, enableDiscussions: enableDiscussionsRequested }, wikiCheck);
    const blocked = setupRequired(info.repo, preflight, shouldPush);
    if (blocked) return blocked;
    const bootstrapRes = this.storage.bootstrap(info, {
      ref: DEFAULT_ROADMAP_REF,
      wikiMode,
      enableWiki: !info.wikiPlanLimited && Boolean(options.enableWiki),
      vision: options.vision,
      trajectory: options.trajectory,
      northStars: options.northStars,
      nonGoals: options.nonGoals,
      dryRun,
      push: shouldPush,
      renderInitialBundle: ({ registry, trajectory, existingSidebar, existingLog }) => {
        const reg = registry ?? createEmptyRegistry(info.repo);
        const parsedNs = parseTrajectoryNorthStars(trajectory);
        if (parsedNs.length > 0 && reg.north_stars.length === 0) {
          reg.north_stars = parsedNs;
        }
        const rendered = this.core.renderWikiBundle(reg, {
          links: wikiMode === 'off' ? 'file' : 'wiki',
          existingSidebar,
          existingLog,
          transport: 'northstar init',
          notes: 'Initialized canonical Northstar roadmap storage (refs/heads/northstar-roadmap) and standard label taxonomy.',
        });
        return {
          ok: rendered.ok,
          files: rendered.files,
          error: rendered.ok ? undefined : rendered.validation.errors.join('; ') || 'Bundle hygiene/validation failed',
        };
      },
    });

    if (!bootstrapRes.ok) {
      return {
        ok: false as const,
        repo: info.repo,
        storage: bootstrapRes.storage,
        preflight: preflightFor(info, { ...options, enableWiki: false }),
        enableWiki: bootstrapRes.enableWikiResult,
        error: bootstrapRes.error,
      };
    }

    const labelsResult = bootstrapLabels({ repo: info.repo, dryRun: dryRun || !shouldPush });
    const warnings: string[] = [];

    let enableDiscussionsResult: EnableDiscussionsResult;
    if (!enableDiscussionsRequested) {
      enableDiscussionsResult = info.hasDiscussionsEnabled
        ? { ok: true, enabled: true, alreadyEnabled: true, skipped: true }
        : { ok: true, enabled: false, skipped: true };
    } else if (info.hasDiscussionsEnabled) {
      enableDiscussionsResult = { ok: true, enabled: true, alreadyEnabled: true };
    } else if (dryRun || !shouldPush) {
      enableDiscussionsResult = { ok: true, enabled: false, wouldEnable: true };
    } else {
      enableDiscussionsResult = ensureDiscussionsEnabled(info, repoPath);
      if (enableDiscussionsResult.warning) warnings.push(enableDiscussionsResult.warning);
    }

    let rulesetResult: RoadmapRulesetResult;
    if (!protectRoadmapBranchRequested) {
      rulesetResult = {
        ok: true,
        action: 'skipped',
        state: 'skipped',
        name: ROADMAP_RULESET_NAME,
        ref: DEFAULT_ROADMAP_REF,
        id: null,
        enforcement: null,
        rules: [],
        requiresPullRequest: false,
      };
    } else if (dryRun || !shouldPush) {
      const probed = probeRoadmapRuleset(info, (args) => runExec('gh', args, { cwd: repoPath, allowFail: true }));
      if (probed.state === 'protected') {
        rulesetResult = { ...probed, ok: true, action: 'present' };
      } else if (probed.state === 'missing') {
        rulesetResult = { ...probed, ok: true, action: 'would-create' };
      } else {
        const warning = probed.message ?? `Could not inspect ${ROADMAP_RULESET_NAME} branch ruleset.`;
        warnings.push(warning);
        rulesetResult = { ...probed, ok: false, action: 'warning', warning };
      }
    } else {
      rulesetResult = ensureRoadmapBranchProtection(info, repoPath);
      if (rulesetResult.warning) warnings.push(rulesetResult.warning);
    }

    const browserOpened =
      options.openWiki && !dryRun && bootstrapRes.storage.nextAction === 'create-first-page'
        ? openWikiInBrowser(info.repo)
        : undefined;

    return {
      ok: labelsResult.ok && bootstrapRes.ok,
      preflight,
      repo: info.repo,
      labels: labelsResult,
      storage: bootstrapRes.storage,
      enableWiki: bootstrapRes.enableWikiResult,
      enableDiscussions: enableDiscussionsResult,
      ruleset: rulesetResult,
      warnings,
      browserOpened,
      wikiInitialized: bootstrapRes.storage.wikiState === 'ready',
      files: bootstrapRes.files,
      nextAction: bootstrapRes.storage.nextAction,
      nextStep: bootstrapRes.storage.message,
      discussionsEnabled: enableDiscussionsResult.enabled,
    };
  }

  /** Reconcile canonical branch <-> GitHub Wiki without rerunning swarm or appending a new log entry. */
  reconcileWiki(options: {
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly dryRun?: boolean | undefined;
    readonly push?: boolean | undefined;
  } = {}) {
    const repoPath = options.repoPath ?? process.cwd();
    const info = detectRepo(repoPath, options.repo ?? null);
    if (!info.ok) return info;

    const dryRun = Boolean(options.dryRun);
    const shouldPush = !dryRun && options.push !== false;
    const rec = this.storage.reconcile(info, {
      ref: DEFAULT_ROADMAP_REF,
      wikiMode: options.wikiMode ?? 'auto',
      dryRun,
      push: shouldPush,
    });
    return {
      ok: rec.ok,
      repo: info.repo,
      dryRun,
      importedTrajectory: rec.importedTrajectory,
      storage: rec.storage,
      error: rec.error,
    };
  }

  syncAllSurfaces(options: {
    readonly issueEdits?: readonly IssueEdit[] | undefined;
    readonly projectSchedule?: readonly Schedule[] | undefined;
    readonly projectStatus?: string | undefined;
    readonly reviewId?: string | undefined;
    readonly humanStepId?: string | undefined;
    readonly allowPartial?: boolean | undefined;
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly registry: RoadmapRegistry | RoadmapRegistryInput;
    readonly baseRevision?: string | null | undefined;
    readonly trajectory?: string | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly autonomyMode?: AutonomyMode | undefined;
    readonly promoteTiers?: readonly StepTier[] | undefined;
    readonly useDiscussions?: boolean | undefined;
    readonly projectNumber?: string | null | undefined;
    readonly delta?: Partial<MergeDelta> | undefined;
    readonly driftNotes?: readonly string[] | undefined;
    readonly trajectoryProposals?: readonly string[] | undefined;
    readonly questions?: readonly string[] | undefined;
    readonly transport?: string | undefined;
    readonly focus?: string | undefined;
    readonly notes?: string | undefined;
    readonly dryRun?: boolean | undefined;
    readonly push?: boolean | undefined;
  }) {
    const autonomyMode = options.autonomyMode ?? DEFAULT_AUTONOMY_MODE;
    const policy = resolveAutonomyPolicy(autonomyMode);
    const effectiveDryRun = Boolean(options.dryRun) || !policy.allowsWikiPush;
    const shouldPush = !effectiveDryRun && options.push !== false;
    const info = detectRepo(options.repoPath ?? process.cwd(), options.repo ?? options.registry.repo ?? null);
    if (!info.ok) return info;
    try {
      requireIsolation(typeof options.registry.repo === 'string' && repositoryKey(options.registry.repo) === repositoryKey(info.repo));
      const { repoPath: _path, registry: registryPayload, ...payload } = options;
      checkPayload(info.repo, payload);
      checkPayload(info.repo, registryPayload, { deferLocalPathHygiene: true });
    } catch { return { ok: false as const, error: ISOLATION_ERROR }; }
    const val = this.core.validate(options.registry);
    if (!val.ok) {
      const hygieneSummary = formatHygieneFindingsSummary(val.hygiene.findings);
      const error = hygieneSummary
        ? `Registry failed hygiene check: ${hygieneSummary}`
        : 'Registry failed validation or hygiene check; aborting sync';
      return { ...val, ok: false as const, error };
    }

    const wikiMode = resolveWikiMode(info, options.wikiMode);
    const wikiCheck = info.hasWikiEnabled && wikiMode !== 'off' ? this.storage.probeStatus(info, { wikiMode }) : undefined;
    const preflight = preflightFor(info, { ...options, requireIssues: shouldPush }, wikiCheck);
    const blocked = setupRequired(info.repo, preflight, shouldPush);
    if (blocked) return blocked;

    const registry: RoadmapRegistry = {
      ...createEmptyRegistry(info.repo),
      ...options.registry,
      repo: info.repo,
      autonomy_mode: autonomyMode,
      last_run_at: options.registry.last_run_at ?? new Date().toISOString(),
      north_stars: [...(options.registry.north_stars ?? [])],
      steps: (options.registry.steps ?? []).map((s) => normalizeStep(s)),
    };

    // Load current canonical snapshot first (reads existing sidebar/log & enforces optimistic concurrency)
    const existingSnap = wikiCheck ?? this.storage.loadCanonical(info, {
      wikiMode,
      importWikiEdits: false,
      dryRun: effectiveDryRun,
    });
    if (!existingSnap.ok) {
      return { ok: false as const, repo: info.repo, storage: existingSnap.storage, error: existingSnap.error };
    }
    const verifiedShipments = new Set<string>();
    if (shouldPush) {
      const reviewed = options.reviewId !== undefined && this.reviews.matches(options.reviewId, registry, options.baseRevision);
      if ((options.reviewId !== undefined || options.transport) && !reviewed) {
        return { ok: false as const, error: 'Swarm publication requires a verified review in this session.' };
      }
      if (existingSnap.registryParseError || (existingSnap.revision && options.baseRevision !== existingSnap.revision)) {
        return { ok: false as const, error: 'Read the current canonical registry and supply its full base revision before publishing.' };
      }
      const previous = new Map(existingSnap.registry?.steps.map(step => [step.id, step]));
      const proposed = new Map(registry.steps.map(step => [step.id, step]));
      for (const [id, before] of previous) {
        if (!proposed.has(id) && before.consensus.verdict !== 'unreviewed') {
          return { ok: false as const, error: 'Reviewed steps cannot be removed by replacing the registry.' };
        }
        if (id !== options.humanStepId && (before.human_pin || before.status === 'blocked' || before.status === 'parked') &&
            !isDeepStrictEqual(before, proposed.get(id))) {
          return { ok: false as const, error: 'Protected roadmap step changed. Resolve human steering before publication.' };
        }
      }
      for (const step of registry.steps) {
        const before = previous.get(step.id);
        if (isDeepStrictEqual(before, step)) continue;
        if (!reviewed && step.id !== options.humanStepId &&
            (step.consensus.verdict !== 'unreviewed' || step.consensus.claude || step.consensus.codex ||
             step.consensus.antigravity || before && before.consensus.verdict !== 'unreviewed')) {
          return { ok: false as const, error: 'Changed reviewed steps require a verified session review.' };
        }
        if (step.status === 'shipped' && (!before || before.status !== 'shipped' ||
            !isDeepStrictEqual(before.shipped_evidence, step.shipped_evidence) ||
            !isDeepStrictEqual(before.exit_criteria, step.exit_criteria))) {
          if ((!reviewed && step.id !== options.humanStepId) || !before || !isDeepStrictEqual(before.exit_criteria, step.exit_criteria) ||
              !verifiedCompletion(info.repo, step, options.repoPath ?? process.cwd())) {
            return { ok: false as const, error: 'Cannot verify completion against existing criteria and repository evidence.' };
          }
          verifiedShipments.add(step.id);
        }
      }
    }

    registry.last_run_at = new Date().toISOString();
    const existingIssues = readIssues(info.repo, options.repoPath);
    if (!existingIssues) {
      return { ok: false as const, repo: info.repo, preflight, error: 'Unable to verify existing issues and labels. Issue sync stopped to avoid duplicates.' };
    }
    const labelChanges = new Map<string, LabelComparison>();
    const issueByNumber = new Map(existingIssues.map(issue => [issue.number, issue]));
    const closedIssues = new Set(existingIssues.filter(issue => issue.state === 'CLOSED').map(issue => issue.number));
    const existingIssueByStep = new Map<string, number>();
    for (const iss of existingIssues) {
      const rid = extractRoadmapIdFromBody(iss.body ?? '');
      if (rid) {
        if (existingIssueByStep.has(rid) || !Number.isSafeInteger(iss.number) || iss.number < 1) {
          return { ok: false as const, error: ISOLATION_ERROR };
        }
        existingIssueByStep.set(rid, iss.number);
        const step = registry.steps.find((s) => s.id === rid);
        if (step) {
          if (options.reviewId && step.github.issue !== iss.number) {
            return { ok: false as const, error: 'Issue linkage changed after review. Harvest again.' };
          }
          if (step.github.issue != null && step.github.issue !== iss.number) return { ok: false as const, error: ISOLATION_ERROR };
          const approvedBase = options.humanStepId === rid
            ? existingSnap.registry?.steps.find(before => before.id === rid) : undefined;
          const changes = compareIssueLabels(step, iss.labels.map(label => label.name), approvedBase);
          if (changes.conflict) {
            return { ok: false as const, error: `Review ${rid} before sync. Roadmap has ${changes.conflict.from}, issue #${iss.number} has ${changes.conflict.to}.` };
          }
          labelChanges.set(rid, changes);
          step.github.issue = iss.number;
        }
      }
    }

    if (registry.steps.some(step => step.github.issue != null && existingIssueByStep.get(step.id) !== step.github.issue)) {
      return { ok: false as const, error: ISOLATION_ERROR };
    }
    const selected = preflight.selectedBoard;
    const probe = (args: readonly string[]): ExecResult => runExec('gh', args, { cwd: options.repoPath, allowFail: true });
    if (options.issueEdits !== undefined) {
      if (!existingSnap.registry || !existingSnap.revision || existingSnap.revision !== options.baseRevision ||
          existingSnap.registryParseError || options.projectSchedule || options.projectStatus !== undefined ||
          options.delta || options.driftNotes || options.trajectoryProposals || options.questions || options.notes || options.focus ||
          options.reviewId || options.transport || options.trajectory !== undefined || (shouldPush && !policy.allowsExistingIssueUpdate)) {
        return { ok: false as const, error: 'Issue-only edits require the current canonical revision and no other changes.' };
      }
      const steps = existingSnap.registry.steps;
      if (steps.some(step => step.github.issue !== null && existingIssueByStep.get(step.id) !== step.github.issue)) {
        return { ok: false as const, error: ISOLATION_ERROR };
      }
      try {
        const edits = parseIssueEdits(options.issueEdits);
        if (!this.spi.dlp.scanPayloadMap({ issueEdits: JSON.stringify(edits) }).ok) {
          return { ok: false as const, error: 'Issue edits failed payload checks.' };
        }
        return reconcileIssues({ info, probe, steps, edits, apply: shouldPush,
          patch: (number, body) => runExec('gh', ['api', '--method', 'PATCH', `repos/${info.repo}/issues/${number}`, '--input', '-'],
            { cwd: options.repoPath, allowFail: true, input: JSON.stringify(body) }).ok });
      } catch { return { ok: false as const, error: 'Invalid issue edits.' }; }
    }
    const memberships = new Map<number, string | null>();
    let board: ProjectSync | undefined;
    if ((!selected || !policy.allowsProjectSync) && (options.projectSchedule || options.projectStatus !== undefined)) {
      return { ok: false as const, error: 'Choose a writable project and full sync for project changes.' };
    }
    if (selected && policy.allowsProjectSync) {
      try {
        const graph = new ProjectGraph(selected, this.projectProbe ?? probe);
        board = new ProjectSync(graph, info.repo, registry.steps, parseSchedule(options.projectSchedule), options.projectStatus);
        const base = new Map(existingSnap.registry?.steps.map(step => [step.id, step]));
        for (const step of registry.steps) {
          const number = step.github.issue;
          if (step.status === 'superseded') continue;
          if (number === null) {
            if (step.status === 'ready' || step.status === 'in-progress' || (options.promoteTiers ?? DEFAULT_PROMOTE_TIERS).includes(step.tier)) {
              board.preview(step, null);
            } else if (board.schedule.has(step.id)) throw new Error('Scheduled step needs a linked issue.');
            continue;
          }
          const membership = readMembership(info, number, selected, probe);
          if (!membership.ok) return membership;
          memberships.set(number, membership.itemId);
          board.preview(step, membership.itemId, base.get(step.id));
        }
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : 'Project verification failed.' };
      }
    }
    if (shouldPush) {
      for (const step of registry.steps) {
        if (step.status !== 'shipped' || verifiedShipments.has(step.id) ||
            (step.github.issue !== null && closedIssues.has(step.github.issue)) ||
            !hasCompletionInputs(info.repo, step)) continue;
        if (!verifiedCompletion(info.repo, step, options.repoPath ?? process.cwd())) {
          return { ok: false as const, error: 'Historical completion evidence could not be verified for ' + step.id };
        }
      }
    }

    const discData =
      options.useDiscussions !== false && info.hasDiscussionsEnabled
        ? fetchDiscussionsGraphql(info.owner, info.name)
        : { ok: true, categories: [] as { id: string; name: string; slug: string }[], discussions: [] as DiscussionNode[] };
    const existingDiscussionByStep = new Set<string>();
    if (options.reviewId && !discData.ok) return { ok: false as const, error: 'Cannot recheck reviewed discussions.' };
    for (const d of discData.discussions) {
      const rid = extractRoadmapIdFromBody(d.body);
      if (rid) {
        existingDiscussionByStep.add(rid);
        const step = registry.steps.find((s) => s.id === rid);
        if (options.reviewId && step && step.github.discussion !== d.number) {
          return { ok: false as const, error: 'Discussion linkage changed after review. Harvest again.' };
        }
        if (step) step.github.discussion = d.number;
      }
    }

    // Render and validate the complete bundle before applying approved changes.
    const initialRendered = this.core.renderWikiBundle(registry, {
      links: wikiMode === 'off' ? 'file' : 'wiki',
      existingSidebar: existingSnap.pages[STANDARD_WIKI_FILES.sidebar],
      existingLog: existingSnap.pages[STANDARD_WIKI_FILES.log],
      delta: options.delta,
      driftNotes: options.driftNotes,
      trajectoryProposals: options.trajectoryProposals,
      questions: options.questions,
      transport: options.transport,
      focus: options.focus,
      notes: options.notes,
    });
    if (!initialRendered.ok) {
      const hygieneSummary = formatHygieneFindingsSummary(initialRendered.hygiene.findings);
      return {
        ok: false as const,
        repo: info.repo,
        validation: initialRendered.validation,
        hygiene: initialRendered.hygiene,
        error: hygieneSummary
          ? `Rendered bundle failed secret/path hygiene check: ${hygieneSummary}`
          : 'Rendered bundle failed validation or secret hygiene check',
      };
    }

    const filesToSave: Record<string, string> = { ...initialRendered.files };
    if (options.trajectory && !existingSnap.pages[STANDARD_WIKI_FILES.trajectory]) {
      filesToSave[STANDARD_WIKI_FILES.trajectory] = options.trajectory;
    }

    if (options.reviewId && (existingSnap.pendingImport || existingSnap.storage.conflicts.length ||
        runExec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: options.repoPath, allowFail: true }).stdout !== registry.last_analyzed_sha)) {
      return { ok: false as const, error: 'The reviewed snapshot is stale. Review again.' };
    }
    // A failed replacement must leave the old canonical value available for the next comparison.
    // Empty fields and new attachments do not need a previous value and can wait for issue creation.
    if (board && shouldPush && registry.steps.some(step => board.replacing(step))) {
      if (existingSnap.pendingImport || existingSnap.storage.conflicts.length) {
        return { ok: false as const, error: 'Resolve pending roadmap changes before updating project fields.' };
      }
      for (const step of registry.steps) {
        const number = step.github.issue;
        if (!number || !board.replacing(step)) continue;
        const item = memberships.get(number);
        if (!item || !board.apply(step, number, item)) {
          return { ok: false as const, error: `Check failed fields for ${step.id} before retrying.`, projectFields: board.fields };
        }
      }
    }
    const saveRes = this.storage.saveCanonical(info, {
      ref: DEFAULT_ROADMAP_REF,
      baseRevision: options.baseRevision,
      files: filesToSave,
      preserveCanonicalTrajectory: true,
      commitMessage: `northstar: evolve roadmap @ ${registry.last_analyzed_sha ?? 'HEAD'}`,
      wikiMode,
      dryRun: effectiveDryRun,
      push: shouldPush,
    });

    if (!saveRes.ok) {
      return {
        ok: false as const,
        repo: info.repo,
        conflict: saveRes.conflict,
        currentRevision: saveRes.currentRevision,
        storage: saveRes.storage,
        error: saveRes.error,
      };
    }

    // 2. Plan downstream SyncCommand[] using resolved pageUrls (Wiki URLs if confirmed current, branch blob URLs otherwise)
    const commands = this.core.planSyncCommands({
      registry,
      autonomyMode,
      promoteTiers: options.promoteTiers ?? DEFAULT_PROMOTE_TIERS,
      useDiscussions: options.useDiscussions !== false,
      discussionsEnabled: info.hasDiscussionsEnabled,
      projectNumber: preflight.selectedProject?.toString() ?? null,
      existingIssueByStep,
      existingDiscussionByStep,
      pageUrls: saveRes.storage.pageUrls,
    });

    checkPayload(info.repo, commands);
    const labelResult = bootstrapLabels({ repo: info.repo, dryRun: effectiveDryRun || !shouldPush });
    const milestonesRes = runExec('gh', ['api', `repos/${info.repo}/milestones?state=all`], { allowFail: true });
    const existingMilestones = milestonesRes.ok && milestonesRes.stdout ? (JSON.parse(milestonesRes.stdout) as Array<{ title: string }>) : [];

    const issueActions: Record<string, unknown>[] = [];
    const discussionActions: Record<string, unknown>[] = [];
    const projectActions: ProjectSyncAction[] = [];

    const category = findDiscussionCategory(discData.categories);
    const repoId =
      options.useDiscussions !== false && info.hasDiscussionsEnabled
        ? runExec('gh', ['api', `repos/${info.repo}`, '-q', '.node_id'], { allowFail: true }).stdout || null
        : null;

    let backlinksChanged = false;

    for (const cmd of commands) {
      if (cmd.kind === 'EnsureMilestone') {
        if (!effectiveDryRun && shouldPush && !existingMilestones.some((m) => m.title === cmd.title)) {
          const res = runExec('gh', ['api', `repos/${info.repo}/milestones`, '-f', `title=${cmd.title}`], { allowFail: true });
          if (res.ok) existingMilestones.push({ title: cmd.title });
        }
      } else if (cmd.kind === 'UpsertIssue') {
        const step = registry.steps.find(s => s.id === cmd.stepId);
        const original = cmd.issueNumber === null ? undefined : issueByNumber.get(cmd.issueNumber);
        const previous = original?.body ?? '';
        const body = refreshIssueBody(previous, cmd.body, step?.exit_criteria ?? []);
        checkPayload(info.repo, body);
        const bodyScan = this.spi.dlp.scanPayloadMap({ [`issue:${cmd.stepId}`]: body });
        if (!bodyScan.ok) {
          return { ok: false as const, error: `Secret/path leak in issue body for ${cmd.stepId}`, findings: bodyScan.findings };
        }
        if (cmd.issueNumber !== null) {
          const changes = labelChanges.get(cmd.stepId);
          if (!changes) return { ok: false as const, error: ISOLATION_ERROR };
          const unchanged = original?.title === cmd.title && previous === body &&
            !changes.add.length && !changes.remove.length;
          if (unchanged && (!cmd.closeAsCompleted || closedIssues.has(cmd.issueNumber))) {
            issueActions.push({ action: 'unchanged-issue', id: cmd.stepId, issue: cmd.issueNumber });
          } else if (effectiveDryRun || !shouldPush) {
            issueActions.push({ action: 'would-update-issue', id: cmd.stepId, issue: cmd.issueNumber });
          } else {
            if (!unchangedBody(info.repo, cmd.issueNumber, previous, probe)) {
              return { ok: false as const, error: 'Issue body changed or unavailable. Harvest again before syncing ' + cmd.stepId };
            }
            const editArgs = ['issue', 'edit', String(cmd.issueNumber), '--repo', info.repo, '--title', cmd.title, '--body', body];
            for (const label of changes.add) editArgs.push('--add-label', label);
            for (const label of changes.remove) editArgs.push('--remove-label', label);
            const res = runExec('gh', editArgs, { allowFail: true });
            if (res.ok && cmd.closeAsCompleted && !closedIssues.has(cmd.issueNumber)) {
              const close = runExec('gh', ['issue', 'close', String(cmd.issueNumber), '--repo', info.repo, '--reason', 'completed'], { allowFail: true });
              if (!close.ok) issueActions.push({ action: 'issue-close-error', id: cmd.stepId, issue: cmd.issueNumber });
            }
            if (step) step.github.issue = cmd.issueNumber;
            issueActions.push({ action: res.ok ? 'updated-issue' : 'issue-edit-error', id: cmd.stepId, issue: cmd.issueNumber });
          }
        } else if (cmd.requiresApproval || effectiveDryRun || !shouldPush) {
          issueActions.push({ action: 'preview-new-issue', id: cmd.stepId, title: cmd.title, labels: cmd.labels });
        } else {
          const createArgs = ['issue', 'create', '--repo', info.repo, '--title', cmd.title, '--body', cmd.body];
          for (const l of cmd.labels) createArgs.push('--label', l);
          if (cmd.milestone) createArgs.push('--milestone', cmd.milestone);
          const created = runExec('gh', createArgs, { allowFail: true });
          const numMatch = /\/issues\/(\d+)$/.exec(created.stdout);
          if (created.ok && numMatch) {
            requireIsolation(created.stdout.toLowerCase() === 'https://github.com/' + repositoryKey(info.repo) + numMatch[0]);
          }
          if (created.ok && numMatch && numMatch[1]) {
            const num = Number.parseInt(numMatch[1], 10);
            if (step) {
              step.github.issue = num;
              backlinksChanged = true;
            }
            const closed = cmd.closeAsCompleted &&
              runExec('gh', ['issue', 'close', String(num), '--repo', info.repo, '--reason', 'completed'], { allowFail: true }).ok;
            issueActions.push({ action: 'created-issue', id: cmd.stepId, issue: num, url: created.stdout, closed });
            if (cmd.closeAsCompleted && !closed) issueActions.push({ action: 'issue-close-error', id: cmd.stepId, issue: num });
          } else {
            issueActions.push({ action: 'issue-create-error', id: cmd.stepId, error: created.stderr || created.stdout });
          }
        }
      } else if (cmd.kind === 'CreateDiscussion') {
        if (effectiveDryRun || !shouldPush || !repoId || !category) {
          discussionActions.push({ action: 'would-create-discussion', id: cmd.stepId, title: cmd.title });
        } else {
          const created = createDiscussionGraphql({ repoId, categoryId: category.id, title: cmd.title, body: cmd.body });
          if (created.ok && created.discussion) {
            const step = registry.steps.find((s) => s.id === cmd.stepId);
            if (step) {
              step.github.discussion = created.discussion.number;
              backlinksChanged = true;
            }
            discussionActions.push({ action: 'created-discussion', id: cmd.stepId, discussion: created.discussion.number, url: created.discussion.url });
          } else {
            discussionActions.push({ action: 'discussion-error', id: cmd.stepId, error: created.error });
          }
        }
      } else if (cmd.kind === 'SyncProjectItem') {
        const target = { id: cmd.stepId, project: cmd.projectNumber };
        const step = registry.steps.find((s) => s.id === cmd.stepId);
        const issueNumber = cmd.issueNumber ?? step?.github.issue ?? null;
        if (step && issueNumber === null && !shouldPush) {
          projectActions.push({ ...target, action: 'would-sync-project-item', issueUrl: null, pendingIssue: true });
          continue;
        }
        if (!step || issueNumber === null || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
          projectActions.push({
            ...target, action: 'project-sync-error', issueUrl: null,
            error: `No valid issue number for ${cmd.stepId}. Skipped project ${cmd.projectNumber}.`,
          });
          continue;
        }
        const issueUrl = `https://github.com/${info.repo}/issues/${issueNumber}`;
        if (effectiveDryRun || !shouldPush) {
          projectActions.push({ ...target, action: 'would-sync-project-item', issueUrl, pendingIssue: false });
          continue;
        }
        if (!selected || String(selected.number) !== cmd.projectNumber) {
          return { ok: false as const, error: ISOLATION_ERROR };
        }
        const attachment = ensureMembership(info, issueNumber, selected, memberships.get(issueNumber), probe);
        if (!attachment.ok) {
          projectActions.push({ ...target, action: 'project-sync-error', issueUrl, error: attachment.error });
          continue;
        }
        const { itemId } = attachment;
        if (step.github.project_item_id !== itemId) {
          step.github.project_item_id = itemId;
          backlinksChanged = true;
        }
        if (!board || !board.apply(step, issueNumber, itemId)) {
          projectActions.push({ ...target, action: 'project-sync-error', issueUrl, error: `Check failed fields for ${cmd.stepId} before retrying.` });
        } else projectActions.push({ ...target, action: 'synced-project-item', issueUrl, itemId });
      }
    }

    // 3. Persist newly created Issue/Discussion/Project backlinks cleanly without appending a duplicate log entry
    let finalStorage = saveRes.storage;
    let backlinkError: string | undefined;
    if (backlinksChanged && shouldPush) {
      const updatedBundle = this.core.renderWikiBundle(registry, {
        links: wikiMode === 'off' ? 'file' : 'wiki',
        existingSidebar: existingSnap.pages[STANDARD_WIKI_FILES.sidebar],
        existingLog: initialRendered.files[STANDARD_WIKI_FILES.log],
        delta: options.delta,
        driftNotes: options.driftNotes,
        trajectoryProposals: options.trajectoryProposals,
        questions: options.questions,
        transport: options.transport,
        focus: options.focus,
        notes: options.notes,
      });
      if (updatedBundle.ok) {
        const backlinkFiles: Record<string, string> = {
          [STANDARD_WIKI_FILES.registry]: updatedBundle.files[STANDARD_WIKI_FILES.registry]!,
          [STANDARD_WIKI_FILES.roadmap]: updatedBundle.files[STANDARD_WIKI_FILES.roadmap]!,
          [STANDARD_WIKI_FILES.ideas]: updatedBundle.files[STANDARD_WIKI_FILES.ideas]!,
        };
        const backlinkRes = this.storage.saveCanonical(info, {
          ref: DEFAULT_ROADMAP_REF,
          baseRevision: saveRes.storage.canonicalSha,
          files: backlinkFiles,
          preserveCanonicalTrajectory: true,
          commitMessage: `northstar: persist GitHub issue/discussion backlinks @ ${registry.last_analyzed_sha ?? 'HEAD'}`,
          wikiMode,
          dryRun: false,
          push: true,
        });
        finalStorage = backlinkRes.storage;
        if (!backlinkRes.ok) backlinkError = backlinkRes.error || 'Failed to save GitHub backlinks.';
      } else {
        backlinkError = 'Failed to render the updated roadmap with GitHub backlinks.';
      }
    }

    const projectError = projectActions.find((entry) => entry.action === 'project-sync-error');
    const issueFailed = issueActions.some((entry) => entry.action === 'issue-create-error' || entry.action === 'issue-edit-error' || entry.action === 'issue-close-error');
    const discussionFailed = discussionActions.some((entry) => entry.action === 'discussion-error');
    let error = backlinkError ?? projectError?.error
      ?? (issueFailed ? 'Failed to create, update or close a GitHub issue.' : undefined)
      ?? (discussionFailed ? 'Failed to create a GitHub discussion.' : undefined)
      ?? (!labelResult.ok ? 'Failed to sync GitHub labels.' : undefined);
    if (!error && shouldPush && board) {
      try { board.publish(); } catch { error = 'Project status could not be confirmed. Check the board before retrying.'; }
    }
    const ok = error === undefined;
    this.core.bus.emit('sync:completed', { repo: info.repo, autonomyMode, ok });

    return {
      ok,
      preflight,
      ...(error === undefined ? {} : { error }),
      repo: info.repo,
      autonomyMode,
      dryRun: effectiveDryRun,
      plannedCommandCount: commands.length,
      validation: initialRendered.validation,
      scorecard: initialRendered.analysis.scorecard,
      storage: finalStorage,
      wiki: {
        ok: true as const,
        wikiInitialized: finalStorage.wikiState === 'ready',
        state: finalStorage.wikiState,
        projectionState: finalStorage.projectionState,
        published: finalStorage.published,
        imported: finalStorage.imported,
        drift: finalStorage.drift,
        conflicts: finalStorage.conflicts,
        nextAction: finalStorage.nextAction,
        message: finalStorage.message,
      },
      labels: labelResult,
      issues: issueActions,
      discussions: discussionActions,
      projects: projectActions,
      projectFields: board?.fields,
      projectWorkflows: board?.schema.workflows,
      projectStatus: board?.statusAction,
    };
  }
}
