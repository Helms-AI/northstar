import { extractRoadmapIdFromBody } from '../core/eip-orchestration.mts';
import { blockerSteps, issueKey, type IssueLink } from '../core/issue-links.mts';
import type { GitHubProbe, RepositoryFeatures } from './github-readiness.mts';

interface LinkedPR extends IssueLink {
  readonly state: 'open' | 'closed' | 'merged';
  readonly mergeCommit?: string;
}

interface Fields {
  readonly parent: readonly IssueLink[] | undefined;
  readonly subIssues: readonly IssueLink[] | undefined;
  readonly blockedBy: readonly IssueLink[] | undefined;
  readonly type: string | undefined;
  readonly milestone: string | undefined;
  readonly assignees: readonly string[] | undefined;
  readonly pullRequests: readonly LinkedPR[] | undefined;
}

export interface IssueFacts extends Fields, IssueLink {
  readonly unread: readonly (keyof Fields)[];
  readonly blockerStepIDs: readonly string[] | undefined;
}

const ref = 'number repository { nameWithOwner }';
const page = 'totalCount pageInfo { hasNextPage }';
const selection = `number parent { ${ref} }
  subIssues(first:100) { ${page} nodes { ${ref} } }
  blockedBy(first:100) { ${page} nodes { ${ref} } }
  issueType { name } milestone { title }
  assignees(first:100) { ${page} nodes { login } }
  closedByPullRequestsReferences(first:100, includeClosedPrs:true) {
    ${page} nodes { ${ref} state mergeCommit { oid } }
  }`;

function property(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
  return Reflect.get(value, key);
}

function text(value: unknown, key: string): string | undefined {
  const word = property(value, key);
  return typeof word === 'string' && word.trim() ? word : undefined;
}

function link(value: unknown): IssueLink | undefined {
  const repo = text(property(value, 'repository'), 'nameWithOwner');
  const number = property(value, 'number');
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo) || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return;
  return { repo, number };
}

function pull(value: unknown): LinkedPR | undefined {
  const target = link(value);
  const state = text(value, 'state')?.toLowerCase();
  if (!target || (state !== 'merged' && state !== 'open' && state !== 'closed')) return;
  const mergeCommit = text(property(value, 'mergeCommit'), 'oid');
  return mergeCommit ? { ...target, state, mergeCommit } : { ...target, state };
}

// A partial connection is never evidence that a relationship was removed.
function complete<T>(value: unknown, decode: (node: unknown) => T | undefined): T[] | undefined {
  const nodes: unknown = property(value, 'nodes');
  if (!Array.isArray(nodes) || nodes.length !== property(value, 'totalCount') ||
      property(property(value, 'pageInfo'), 'hasNextPage') !== false) return;
  const result: T[] = [];
  for (const node of nodes) {
    const item = decode(node);
    if (item === undefined) return;
    result.push(item);
  }
  return result;
}

function fields(issue: unknown, repo: string): Fields {
  function local<T extends IssueLink>(value: T | undefined): T | undefined {
    return value?.repo.toLowerCase() === repo.toLowerCase() ? value : undefined;
  }
  const parent = property(issue, 'parent');
  const target = local(link(parent));
  const type = property(issue, 'issueType');
  const milestone = property(issue, 'milestone');
  return {
    parent: parent === null ? [] : target ? [target] : undefined,
    subIssues: complete(property(issue, 'subIssues'), node => local(link(node))),
    blockedBy: complete(property(issue, 'blockedBy'), node => local(link(node))),
    type: type === null ? '' : text(type, 'name'),
    milestone: milestone === null ? '' : text(milestone, 'title'),
    assignees: complete(property(issue, 'assignees'), node => text(node, 'login')),
    pullRequests: complete(property(issue, 'closedByPullRequestsReferences'), node => local(pull(node))),
  };
}

function batch(info: RepositoryFeatures, numbers: readonly number[], probe: GitHubProbe, verify = false): unknown {
  const aliases = numbers.map(n => `i${n}:issue(number:${n}) { ${verify ? "id body" : ""} ${selection} }`);
  const query = `query NorthstarIssueFacts($owner:String!, $name:String!) {
    repository(owner:$owner,name:$name) { nameWithOwner ${aliases.join('\n')} }
  }`;
  const result = probe(['api', 'graphql', '-f', 'query=' + query, '-f', 'owner=' + info.owner, '-f', 'name=' + info.name]);
  if (!result.ok) return;
  try {
    const response: unknown = JSON.parse(result.stdout);
    const repository = property(property(response, 'data'), 'repository');
    if (!property(response, 'errors') && text(repository, 'nameWithOwner')?.toLowerCase() === info.repo.toLowerCase()) return repository;
  } catch { return; }
}

export function readIssueFacts(info: RepositoryFeatures, steps: ReadonlyMap<number, string>, probe: GitHubProbe): IssueFacts[] {
  const numbers = [...steps.keys()];
  const stepByIssue = new Map([...steps].map(([number, id]) => [issueKey({ repo: info.repo, number }), id]));
  const facts: IssueFacts[] = [];
  for (let index = 0; index < numbers.length; index += 20) {
    const group = numbers.slice(index, index + 20);
    const repository = batch(info, group, probe);
    for (const number of group) {
      const node = property(repository, 'i' + number);
      const values = fields(property(node, 'number') === number ? node : undefined, info.repo);
      const keys = Object.keys(values) as (keyof Fields)[];
      facts.push({ repo: info.repo, number, ...values, unread: keys.filter(key => values[key] === undefined),
        blockerStepIDs: values.blockedBy && blockerSteps(values.blockedBy, stepByIssue) });
    }
  }
  return facts;
}

export interface WriteTarget extends Fields {
  readonly id: string;
}

export function verifiedTargets(info: RepositoryFeatures, steps: ReadonlyMap<number, string>, probe: GitHubProbe): Map<number, WriteTarget> {
  const repository = batch(info, [...steps.keys()], probe, true);
  const targets = new Map<number, WriteTarget>();
  for (const [number, stepID] of steps) {
    const node = property(repository, 'i' + number);
    const id = text(node, 'id');
    if (!id || property(node, 'number') !== number || extractRoadmapIdFromBody(text(node, 'body') ?? '') !== stepID) {
      throw new Error('Issue identity changed or unavailable. Harvest again.');
    }
    targets.set(number, { id, ...fields(node, info.repo) });
  }
  return targets;
}
