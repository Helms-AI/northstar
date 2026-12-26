// Resolve membership through the issue, never through step IDs or cached backlinks.
import type { GitHubProbe, LinkedProject, RepositoryFeatures } from './github-readiness.mts';

const QUERY = `query NorthstarMembership($owner:String!, $name:String!, $number:Int!, $endCursor:String) {
  repository(owner:$owner, name:$name) {
    nameWithOwner
    issue(number:$number) {
      number
      projectItems(first:100, includeArchived:true, after:$endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id isArchived project { id url } }
      }
    }
  }
}`;

export type Membership =
  | { readonly ok: true; readonly itemId: string | null }
  | { readonly ok: false; readonly error: string };

interface Item {
  readonly id: string;
  readonly isArchived: boolean;
  readonly project: Pick<LinkedProject, 'id' | 'url'>;
}

function isItem(node: unknown): node is Item {
  if (!node || typeof node !== 'object' || !('project' in node)) return false;
  const project = node.project;
  return 'id' in node && typeof node.id === 'string' && /^\S+$/.test(node.id) &&
    'isArchived' in node && typeof node.isArchived === 'boolean' &&
    !!project && typeof project === 'object' && 'id' in project && typeof project.id === 'string' && !!project.id &&
    'url' in project && typeof project.url === 'string' && !!project.url;
}

function pageItems(page: unknown, repo: string, number: number, more: boolean): readonly Item[] | null {
  if (!page || typeof page !== 'object' || 'errors' in page || !('data' in page)) return null;
  const data = page.data;
  if (!data || typeof data !== 'object' || !('repository' in data)) return null;
  const repository = data.repository;
  if (!repository || typeof repository !== 'object' || !('nameWithOwner' in repository) ||
      typeof repository.nameWithOwner !== 'string' || repository.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
      !('issue' in repository)) return null;
  const issue = repository.issue;
  if (!issue || typeof issue !== 'object' || !('number' in issue) || issue.number !== number || !('projectItems' in issue)) return null;
  const items = issue.projectItems;
  if (!items || typeof items !== 'object' || !('nodes' in items) || !('pageInfo' in items)) return null;
  const { nodes, pageInfo } = items;
  if (!pageInfo || typeof pageInfo !== 'object' || !('hasNextPage' in pageInfo) || pageInfo.hasNextPage !== more ||
      (more && (!('endCursor' in pageInfo) || typeof pageInfo.endCursor !== 'string' || !pageInfo.endCursor))) return null;
  return Array.isArray(nodes) && nodes.every(isItem) ? nodes : null;
}

export function readMembership(repo: RepositoryFeatures, number: number, target: LinkedProject, probe: GitHubProbe): Membership {
  const failure: Membership = { ok: false, error: `Cannot verify project ${target.number} membership for issue #${number}.` };
  const result = probe(['api', 'graphql', '-f', 'query=' + QUERY, '-f', 'owner=' + repo.owner,
    '-f', 'name=' + repo.name, '-F', 'number=' + number, '--paginate', '--slurp']);
  if (!result.ok) return failure;
  let pages: unknown;
  try { pages = JSON.parse(result.stdout); } catch { return failure; }
  if (!Array.isArray(pages) || !pages.length) return failure;
  let itemId: string | null = null;
  for (const [index, page] of pages.entries()) {
    const items = pageItems(page, repo.repo, number, index < pages.length - 1);
    if (!items) return failure;
    for (const item of items) {
      const sameURL = item.project.url.toLowerCase() === target.url.toLowerCase();
      if (sameURL !== (item.project.id === target.id)) return failure;
      if (!sameURL) continue;
      if (item.isArchived) return { ok: false, error: `Issue #${number} is archived in project ${target.number}.` };
      if (itemId !== null) return failure;
      itemId = item.id;
    }
  }
  return { ok: true, itemId };
}

export type Attachment = { readonly ok: true; readonly itemId: string } | Extract<Membership, { ok: false }>;

/** An issue creation or edit can trigger auto-add between the initial read and this command. */
export function ensureMembership(
  repo: RepositoryFeatures, number: number, target: LinkedProject, previous: string | null | undefined, run: GitHubProbe,
): Attachment {
  const current = readMembership(repo, number, target, run);
  if (!current.ok) return current;
  if (previous && previous !== current.itemId) {
    return { ok: false, error: `Project membership changed for issue #${number}. Review it again.` };
  }
  if (current.itemId) return { ok: true, itemId: current.itemId };

  const url = `https://github.com/${repo.repo}/issues/${number}`;
  const add = run(['project', 'item-add', String(target.number), '--owner', repo.owner, '--url', url, '--format', 'json']);
  if (!add.ok) return { ok: false, error: `gh project item-add failed for issue #${number} on project ${target.number}.` };
  let parsed: unknown;
  try { parsed = JSON.parse(add.stdout); } catch { parsed = null; }
  if (!parsed || typeof parsed !== 'object' || !('id' in parsed) || typeof parsed.id !== 'string' || !/^\S+$/.test(parsed.id)) {
    return { ok: false, error: `gh project item-add returned no valid project item ID for issue #${number}.` };
  }
  const confirmed = readMembership(repo, number, target, run);
  if (!confirmed.ok || confirmed.itemId !== parsed.id) {
    return { ok: false, error: `Project readback did not confirm the attachment for issue #${number}. Check membership before retrying.` };
  }
  return { ok: true, itemId: confirmed.itemId };
}
