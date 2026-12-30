// Read-only GitHub adapter. Discovery must never grant access or turn a failed read into an empty project list.
import { DEFAULT_ROADMAP_REF, type WikiProbeState } from '../core/types.mts';

export const ROADMAP_RULESET_NAME = 'northstar-roadmap-protection' as const;
export const ROADMAP_RULESET_RULES = ['deletion', 'non_fast_forward'] as const;

export type RoadmapRulesetState = 'protected' | 'missing' | 'drifted' | 'unavailable';

export interface RoadmapRulesetStatus {
  readonly state: RoadmapRulesetState;
  readonly name: string;
  readonly ref: string;
  readonly id: number | null;
  readonly enforcement: string | null;
  readonly rules: readonly string[];
  readonly requiresPullRequest: boolean;
  readonly message: string | null;
}
export interface RepositoryFeatures {
  readonly repo: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string | null;
  readonly viewerPermission: string;
  readonly isArchived: boolean;
  readonly isPrivate: boolean;
  readonly wikiPlanLimited?: boolean;
  readonly hasIssuesEnabled: boolean;
  readonly hasProjectsEnabled: boolean;
  readonly hasWikiEnabled: boolean;
  readonly hasDiscussionsEnabled: boolean;
}

export interface LinkedProject {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly closed: boolean;
  readonly public: boolean;
  readonly viewerCanUpdate: boolean;
}

export interface ProbeResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}
export type GitHubProbe = (args: readonly string[]) => ProbeResult;

/** Only a plan returned for the actual repository owner can suppress Wiki checks. */
export function privateWikiPlanLimited(owner: string, probe: GitHubProbe): boolean {
  const fields = ['--jq', '[.login, .plan.name]'];
  const org = probe(['api', 'orgs/' + owner, ...fields]);
  // The authenticated user endpoint includes the personal plan for self-owned repos.
  const result = org.ok ? org : probe(['api', 'user', ...fields]);
  if (!result.ok) return false;
  let account: unknown;
  try { account = JSON.parse(result.stdout); } catch { return false; }
  return Array.isArray(account) && account.length === 2 &&
    typeof account[0] === 'string' && account[0].toLowerCase() === owner.toLowerCase() &&
    account[1] === 'free';
}

export type ProjectAccess = 'available' | 'read-only' | 'scope-required' | 'unavailable' | 'disabled';
export interface ProjectDiscovery {
  readonly api: 'ProjectsV2';
  readonly access: ProjectAccess;
  readonly linked: readonly LinkedProject[] | null;
}
interface ProjectPage {
  readonly nodes: readonly LinkedProject[];
  readonly next: string | null;
}
export interface CheckOptions {
  readonly wikiState?: WikiProbeState | undefined;
  readonly pendingImport?: boolean | undefined;
  readonly conflicts?: boolean | undefined;
  readonly projectNumber?: string | null | undefined;
  readonly wikiMode?: 'auto' | 'off' | undefined;
  readonly enableWiki?: boolean | undefined;
  readonly enableDiscussions?: boolean | undefined;
  readonly useDiscussions?: boolean | undefined;
  readonly allowPartial?: boolean | undefined;
  readonly requireIssues?: boolean | undefined;
}
export interface SetupFinding {
  readonly feature: 'repository' | 'issues' | 'wiki' | 'discussions' | 'projects' | 'access' | 'link';
  readonly action: string;
  readonly required: boolean;
}
export interface RepositoryPreflight {
  readonly ready: boolean;
  readonly canProceed: boolean;
  readonly findings: readonly SetupFinding[];
  readonly prompt: string | null;
  readonly projects: ProjectDiscovery;
  readonly selectedProject: number | null;
  readonly selectedBoard: LinkedProject | null;
}

const QUERY = `query NorthstarProjects($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    projectsV2(first: 100, after: $cursor) {
      nodes { id number title url closed public viewerCanUpdate }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function isProject(input: unknown): input is LinkedProject {
  return typeof input === 'object' && input !== null &&
    'id' in input && typeof input.id === 'string' && /^\S+$/.test(input.id) &&
    'number' in input && typeof input.number === 'number' && Number.isSafeInteger(input.number) && input.number > 0 &&
    'title' in input && typeof input.title === 'string' &&
    'url' in input && typeof input.url === 'string' &&
    'closed' in input && typeof input.closed === 'boolean' &&
    'public' in input && typeof input.public === 'boolean' &&
    'viewerCanUpdate' in input && typeof input.viewerCanUpdate === 'boolean';
}

function parsePage(raw: string): ProjectPage | null {
  let root: unknown;
  try { root = JSON.parse(raw); } catch { return null; }
  if (!root || typeof root !== 'object' || 'errors' in root || !('data' in root)) return null;
  const data = root.data;
  if (!data || typeof data !== 'object' || !('repository' in data)) return null;
  const repository = data.repository;
  if (!repository || typeof repository !== 'object' || !('projectsV2' in repository)) return null;
  const connection = repository.projectsV2;
  if (!connection || typeof connection !== 'object' || !('nodes' in connection) || !('pageInfo' in connection)) return null;
  const { nodes, pageInfo } = connection;
  if (!Array.isArray(nodes) || !nodes.every(isProject)) return null;
  if (!pageInfo || typeof pageInfo !== 'object' || !('hasNextPage' in pageInfo)) return null;
  if (pageInfo.hasNextPage === false) return { nodes, next: null };
  if (pageInfo.hasNextPage !== true || !('endCursor' in pageInfo) || typeof pageInfo.endCursor !== 'string' || !pageInfo.endCursor) return null;
  return { nodes, next: pageInfo.endCursor };
}

function discoverProjects(repo: RepositoryFeatures, probe: GitHubProbe): ProjectDiscovery {
  const api = 'ProjectsV2';
  if (!repo.hasProjectsEnabled) return { api, access: 'disabled', linked: null };
  const linked: LinkedProject[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const args = ['api', 'graphql', '-f', 'query=' + QUERY, '-f', 'owner=' + repo.owner, '-f', 'name=' + repo.name];
    if (cursor) args.push('-f', 'cursor=' + cursor);
    const response = probe(args);
    const page = response.ok ? parsePage(response.stdout) : null;
    if (!page) {
      const denied = /INSUFFICIENT_SCOPES|read:project|requires.+project.+scope/i.test(response.stdout + response.stderr);
      return { api, access: denied ? 'scope-required' : 'unavailable', linked: null };
    }
    linked.push(...page.nodes);
    cursor = page.next;
    if (cursor && seen.has(cursor)) return { api, access: 'unavailable', linked: null };
    if (cursor) seen.add(cursor);
  } while (cursor);
  // OAuth exposes scopes. GitHub App and fine-grained tokens may omit this header.
  const headers = probe(['api', '--include', 'rate_limit']);
  if (!headers.ok) return { api, access: 'unavailable', linked };
  const scopes = /^x-oauth-scopes:[ \t]*([^\r\n]*)/im.exec(headers.stdout)?.[1];
  const readOnly = scopes !== undefined && !scopes.split(',').some((scope) => scope.trim() === 'project');
  return { api, access: readOnly ? 'read-only' : 'available', linked };
}

/** Report all setup actions in one request. Only an explicit decision can permit a limited live run. */
export function checkRepository(repo: RepositoryFeatures, options: CheckOptions, probe: GitHubProbe): RepositoryPreflight {
  const findings: SetupFinding[] = [];
  const add = (feature: SetupFinding['feature'], action: string, required = false): void => {
    findings.push({ feature, action, required });
  };
  if (repo.isArchived) add('repository', 'Resolve the archived repository status with its owner', true);
  if (!repo.defaultBranch) add('repository', 'Create the initial commit on the default branch', true);
  if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)) add('repository', 'Confirm repository write access', true);
  if (!repo.hasIssuesEnabled) add('issues', 'Enable Issues for tasks, labels and milestones', options.requireIssues === true);
  const checkWiki = !repo.wikiPlanLimited && options.wikiMode !== 'off';
  if (!repo.hasWikiEnabled && checkWiki && !options.enableWiki) add('wiki', 'Enable Wiki and initialize its first page if supported');
  if (repo.hasWikiEnabled && checkWiki) {
    if (options.wikiState === 'uninitialized') add('wiki', 'Create the first Wiki page with the repository owner’s approval');
    if (options.wikiState === 'error') add('wiki', 'Check Wiki access or explicitly choose branch-only planning', true);
    if (options.pendingImport) add('wiki', 'Reconcile the pending Wiki trajectory edit and harvest the new revision before planning', true);
    if (options.conflicts) add('wiki', 'Resolve conflicting trajectory changes before planning', true);
  }
  if (!repo.hasDiscussionsEnabled && options.useDiscussions !== false && !options.enableDiscussions) {
    add('discussions', 'Enable Discussions for deferred ideas and review questions');
  }

  const projects = discoverProjects(repo, probe);
  const selector = options.projectNumber;
  const requested = selector != null && selector !== 'none';
  let selectedBoard: LinkedProject | null = null;
  if (selector !== 'none') {
    if (projects.access === 'disabled') add('projects', 'Enable Projects and link a GitHub project', requested);
    if (projects.access === 'unavailable') add('access', 'Resolve the GitHub Projects lookup failure and recheck repository links', requested);
    if (projects.access === 'scope-required' || projects.access === 'read-only') {
      add('access', 'Authorize GitHub Projects access for the CLI (project for sync) and recheck linked projects', requested);
    }
    if (requested && selector !== 'auto' && (!/^[1-9][0-9]*$/.test(selector) || !Number.isSafeInteger(Number(selector)))) {
      add('link', 'Choose auto, none or a positive project number', true);
    } else if (projects.linked !== null) {
      const open = projects.linked.filter((p) => !p.closed);
      const eligible = open.filter((p) => {
        const projectPath = /^https:\/\/github\.com\/(?:users|orgs)\/([^/]+)\/projects\/(\d+)\/?$/i.exec(p.url);
        return p.viewerCanUpdate && !(repo.isPrivate && p.public) &&
          projectPath?.[1]?.toLowerCase() === repo.owner.toLowerCase() && projectPath?.[2] === String(p.number);
      });
      const target = selector === 'auto' ? (eligible.length === 1 ? eligible[0] : undefined)
        : eligible.find((p) => p.number === Number(selector));
      if (open.length === 0) add('link', 'Link or create an open project with appropriate visibility', requested);
      else if (!eligible.length) add('link', 'Link a writable project with compatible visibility', requested);
      else if (selector === 'auto' && eligible.length > 1) add('link', 'Choose one linked project by number', true);
      else if (requested && !target) add('link', 'Select an open, writable linked project with compatible visibility', true);
      else if (target && projects.access === 'available') selectedBoard = target;
    }
  }
  const ready = findings.length === 0;
  const canProceed = ready || (options.allowPartial === true && !findings.some((item) => item.required));
  const prompt = ready ? null : 'May I complete the following GitHub setup for ' + repo.repo + '?\n' +
    findings.map((item) => '- ' + item.action).join('\n');
  return { ready, canProceed, findings, prompt, projects, selectedBoard, selectedProject: selectedBoard?.number ?? null };
}

function summarizeRulesetError(stderr: string): string {
  const clean = stderr.trim().slice(0, 220);
  if (/Upgrade to GitHub Pro|plan|public to enable/i.test(clean)) {
    return 'Repository rulesets are unavailable on the current GitHub plan or require a public repository.';
  }
  if (/403|404|not accessible|permission|Administration/i.test(clean)) {
    return 'Unable to read repository rulesets (requires Administration permission or a supported GitHub plan).';
  }
  return clean ? `Unable to inspect repository rulesets: ${clean}` : 'Unable to inspect repository rulesets.';
}

/** Read-only probe of the lightweight northstar-roadmap-protection branch ruleset. */
export function probeRoadmapRuleset(repo: Pick<RepositoryFeatures, 'repo'>, probe: GitHubProbe): RoadmapRulesetStatus {
  const base: Omit<RoadmapRulesetStatus, 'state' | 'message'> = {
    name: ROADMAP_RULESET_NAME,
    ref: DEFAULT_ROADMAP_REF,
    id: null,
    enforcement: null,
    rules: [],
    requiresPullRequest: false,
  };
  const listRes = probe(['api', `repos/${repo.repo}/rulesets?includes_parents=false`]);
  if (!listRes.ok) {
    return { ...base, state: 'unavailable', message: summarizeRulesetError(listRes.stderr) };
  }
  let entries: unknown;
  try { entries = JSON.parse(listRes.stdout); } catch {
    return { ...base, state: 'unavailable', message: 'Malformed rulesets response from GitHub API.' };
  }
  if (!Array.isArray(entries)) {
    return { ...base, state: 'unavailable', message: 'Unexpected rulesets response from GitHub API.' };
  }
  const match = entries.find((item): item is { readonly id: number; readonly name: string; readonly target?: string; readonly enforcement?: string } =>
    typeof item === 'object' && item !== null &&
    'name' in item && item.name === ROADMAP_RULESET_NAME &&
    'id' in item && typeof item.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0);
  if (!match) {
    return {
      ...base,
      state: 'missing',
      message: `No ${ROADMAP_RULESET_NAME} branch ruleset found for ${DEFAULT_ROADMAP_REF}.`,
    };
  }
  const detailRes = probe(['api', `repos/${repo.repo}/rulesets/${match.id}`]);
  if (!detailRes.ok) {
    return { ...base, id: match.id, state: 'unavailable', message: summarizeRulesetError(detailRes.stderr) };
  }
  let detail: unknown;
  try { detail = JSON.parse(detailRes.stdout); } catch {
    return { ...base, id: match.id, state: 'unavailable', message: 'Malformed ruleset detail response from GitHub API.' };
  }
  if (!detail || typeof detail !== 'object') {
    return { ...base, id: match.id, state: 'unavailable', message: 'Unexpected ruleset detail response from GitHub API.' };
  }
  const rec = detail as {
    readonly target?: unknown;
    readonly enforcement?: unknown;
    readonly conditions?: { readonly ref_name?: { readonly include?: unknown } };
    readonly rules?: unknown;
  };
  const enforcement = typeof rec.enforcement === 'string' ? rec.enforcement : null;
  const target = typeof rec.target === 'string' ? rec.target : null;
  const includes = Array.isArray(rec.conditions?.ref_name?.include)
    ? rec.conditions.ref_name.include.filter((v): v is string => typeof v === 'string')
    : [];
  const rules = Array.isArray(rec.rules)
    ? rec.rules
        .map((r) => (r && typeof r === 'object' && 'type' in r && typeof r.type === 'string' ? r.type : null))
        .filter((v): v is string => v !== null)
    : [];
  const requiresPullRequest = rules.includes('pull_request');
  const missingRules = ROADMAP_RULESET_RULES.filter((required) => !rules.includes(required));
  const drifts: string[] = [];
  if (target !== 'branch') drifts.push(`target is "${target ?? 'unknown'}" (expected "branch")`);
  if (enforcement !== 'active') drifts.push(`enforcement is "${enforcement ?? 'unknown'}" (expected "active")`);
  if (!includes.includes(DEFAULT_ROADMAP_REF)) drifts.push(`conditions.ref_name.include does not contain ${DEFAULT_ROADMAP_REF}`);
  if (missingRules.length > 0) drifts.push(`missing required rules: ${missingRules.join(', ')}`);
  if (requiresPullRequest) drifts.push('requires pull requests, which blocks direct fast-forward pushes');

  if (drifts.length > 0) {
    return {
      name: ROADMAP_RULESET_NAME,
      ref: DEFAULT_ROADMAP_REF,
      id: match.id,
      enforcement,
      rules,
      requiresPullRequest,
      state: 'drifted',
      message: `Ruleset ${ROADMAP_RULESET_NAME} drifted: ${drifts.join('; ')}.`,
    };
  }
  return {
    name: ROADMAP_RULESET_NAME,
    ref: DEFAULT_ROADMAP_REF,
    id: match.id,
    enforcement,
    rules,
    requiresPullRequest: false,
    state: 'protected',
    message: null,
  };
}
