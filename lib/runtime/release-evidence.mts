import type { GitHubProbe, RepositoryFeatures } from './github-readiness.mts';
import type { IssueFacts } from './issue-facts.mts';

interface PublishedRelease {
  readonly tagName: string;
  readonly name: string | null;
  readonly publishedAt: string;
  readonly isLatest: boolean;
}

export interface ReleaseIndex {
  readonly releases: PublishedRelease[];
  readonly byNumber: Map<number, Set<string>>;
}

export interface HarvestedIssue extends IssueFacts {
  readonly stepID: string;
  readonly evidence: IssueEvidence;
}

interface IssueEvidence {
  readonly mergedPullRequests: readonly number[] | undefined;
  readonly releaseTags: readonly string[] | undefined;
}

const query = `query NorthstarReleases($owner:String!, $name:String!, $endCursor:String) {
  repository(owner:$owner,name:$name) {
    nameWithOwner
    releases(first:100,after:$endCursor,orderBy:{field:CREATED_AT,direction:DESC}) {
      nodes { tagName name description isLatest isDraft publishedAt }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

// Index local references only. Neither release prose nor foreign identities enter the dossier.
function references(repo: string, notes: string): Set<number> {
  const result = new Set<number>();
  const pattern = /(?:^|[\s([,])(?:(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/)|(?:([\w.-]+\/[\w.-]+)?#))([1-9]\d*)(?![\w/-])/gi;
  for (const match of notes.matchAll(pattern)) {
    const owner = match[1] ?? match[2] ?? repo;
    const number = Number(match[3]);
    if (owner.toLowerCase() === repo.toLowerCase() && Number.isSafeInteger(number)) result.add(number);
  }
  return result;
}

function record(value: unknown): value is { [key: string]: unknown } {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readReleases(info: RepositoryFeatures, probe: GitHubProbe): ReleaseIndex | undefined {
  const response = probe(['api', 'graphql', '-f', 'query=' + query, '-f', 'owner=' + info.owner, '-f', 'name=' + info.name,
    '--paginate', '--slurp']);
  if (!response.ok) return;
  const index: ReleaseIndex = { releases: [], byNumber: new Map() };
  const cursors = new Set<string>();
  const tags = new Set<string>();
  try {
    const pages: unknown = JSON.parse(response.stdout);
    if (!Array.isArray(pages) || !pages.length) return;
    for (const [i, page] of pages.entries()) {
      if (!record(page) || page.errors || !record(page.data) || !record(page.data.repository)) return;
      const { nameWithOwner, releases } = page.data.repository;
      if (typeof nameWithOwner !== 'string' || nameWithOwner.toLowerCase() !== info.repo.toLowerCase() ||
          !record(releases) || !Array.isArray(releases.nodes) || !record(releases.pageInfo)) return;
      const { hasNextPage, endCursor } = releases.pageInfo;
      if (hasNextPage !== (i < pages.length - 1)) return;
      if (hasNextPage) {
        if (typeof endCursor !== 'string' || !endCursor || cursors.has(endCursor)) return;
        cursors.add(endCursor);
      }
      for (const node of releases.nodes) {
        if (!record(node) || typeof node.isDraft !== 'boolean') return;
        if (node.isDraft || node.publishedAt === null) continue;
        const { tagName, name, publishedAt, isLatest, description } = node;
        if (typeof tagName !== 'string' || !tagName || tags.has(tagName) ||
            typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt)) ||
            typeof isLatest !== 'boolean' || !(name === null || typeof name === 'string') ||
            !(description === null || typeof description === 'string')) return;
        tags.add(tagName);
        index.releases.push({ tagName, name, publishedAt, isLatest });
        for (const number of references(info.repo, description ?? '')) {
          const related = index.byNumber.get(number) ?? new Set<string>();
          related.add(tagName);
          index.byNumber.set(number, related);
        }
      }
    }
    return index;
  } catch { return; }
}

export function evidenceFor(issue: IssueFacts, index: ReleaseIndex | undefined): IssueEvidence {
  const mergedPullRequests = issue.pullRequests?.filter(pr => pr.state === 'merged').map(pr => pr.number);
  const tags = new Set<string>();
  if (index) for (const number of [issue.number, ...(mergedPullRequests ?? [])]) {
    for (const tag of index.byNumber.get(number) ?? []) tags.add(tag);
  }
  return { mergedPullRequests, releaseTags: index?.releases.filter(release => tags.has(release.tagName)).map(release => release.tagName) };
}
