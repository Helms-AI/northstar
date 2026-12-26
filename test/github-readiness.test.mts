import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRepository, privateWikiPlanLimited, type RepositoryFeatures, type LinkedProject, type ProbeResult, type GitHubProbe } from '../lib/runtime/github-readiness.mts';

const repo: RepositoryFeatures = {
  repo: 'acme/demo', owner: 'acme', name: 'demo', defaultBranch: 'main',
  viewerPermission: 'ADMIN', isPrivate: true, isArchived: false, hasIssuesEnabled: true,
  hasProjectsEnabled: true, hasWikiEnabled: true, hasDiscussionsEnabled: true,
};
const ok: ProbeResult = { ok: true, stderr: '', stdout: 'HTTP/2 200\r\nX-OAuth-Scopes: repo, project\r\n' };
const unavailable: ProbeResult = { ok: false, stdout: '', stderr: 'unavailable' };
function project(number: number): LinkedProject {
  return { id: 'PVT_' + number, number, title: 'Planning', closed: false, public: false, viewerCanUpdate: true,
    url: 'https://github.com/orgs/acme/projects/' + number };
}
function page(nodes: readonly LinkedProject[], endCursor: string | null = null): ProbeResult {
  const pageInfo = { endCursor, hasNextPage: endCursor !== null };
  return { ...ok, stdout: JSON.stringify({ data: { repository: { projectsV2: { nodes, pageInfo } } } }) };
}
const single: GitHubProbe = (args) => args.includes('graphql') ? page([project(1)]) : ok;

test('one question covers all missing features and distinguishes an unreadable project list', () => {
  const result = checkRepository({ ...repo, hasIssuesEnabled: false, hasProjectsEnabled: false,
    hasWikiEnabled: false, hasDiscussionsEnabled: false }, {}, () => assert.fail('no project access probe if disabled'));
  assert.deepEqual(result.findings.map((finding) => finding.feature).sort(), ['discussions', 'issues', 'projects', 'wiki']);
  assert.match(result.prompt ?? '', /acme\/demo/);
  assert.equal(result.projects.linked, null);
  assert.equal(result.canProceed, false);
  assert.equal(checkRepository({ ...repo, defaultBranch: '' }, { allowPartial: true }, single).canProceed, false);
});

test('a later page can make auto selection ambiguous and an explicit project resolves it', () => {
  const probe: GitHubProbe = (args) => {
    if (args.includes('--include')) return ok;
    return args.includes('cursor=more') ? page([project(2)]) : page([project(1)], 'more');
  };
  const ambiguous = checkRepository(repo, { projectNumber: 'auto', allowPartial: true }, probe);
  assert.equal(ambiguous.canProceed, false);
  assert.equal(ambiguous.selectedProject, null);
  assert.equal(checkRepository(repo, { projectNumber: '2' }, probe).selectedProject, 2);
  assert.equal(checkRepository(repo, {}, probe).selectedProject, null);
});

test('malformed responses, repeated cursors and scope lookup failure cannot authorize project writes', () => {
  for (const reply of [{ ...ok, stdout: '{}' }, page([project(1)], 'same'), page([project(1)])]) {
    const result = checkRepository(repo, { projectNumber: 'auto', allowPartial: true },
      (args) => args.includes('--include') ? unavailable : reply);
    assert.equal(result.projects.access, 'unavailable');
    assert.equal(result.canProceed, false);
    assert.equal(result.selectedProject, null);
  }
});

test('an enabled wiki still needs a first page and pending human changes need reconciliation', () => {
  assert.equal(checkRepository(repo, { wikiState: 'ready' }, single).ready, true);
  const initial = checkRepository(repo, { wikiState: 'uninitialized' }, single);
  assert.match(initial.prompt ?? '', /first Wiki page/);
  assert.equal(initial.canProceed, false);
  for (const problem of [{ pendingImport: true }, { conflicts: true }, { wikiState: 'error' }] as const) {
    assert.equal(checkRepository(repo, { ...problem, allowPartial: true }, single).canProceed, false);
  }
});

test('only a confirmed Free plan belonging to the private repository owner skips Wiki setup', () => {
  for (const stdout of ['["other","free"]', '["acme","team"]', '["acme",null]', '{}', 'invalid']) {
    assert.equal(privateWikiPlanLimited('acme', () => ({ ...ok, stdout })), false);
  }
  assert.equal(privateWikiPlanLimited('acme', () => unavailable), false);
  assert.equal(privateWikiPlanLimited('acme', (args) =>
    args[1] === 'user' ? { ...ok, stdout: '["ACME","free"]' } : unavailable), true);
  for (const hasWikiEnabled of [false, true]) {
    const target = { ...repo, hasWikiEnabled, wikiPlanLimited: true };
    const result = checkRepository(target, { wikiState: 'uninitialized' }, single);
    assert.equal(result.ready, true);
    assert.equal(result.prompt, null);
    assert.equal(checkRepository({ ...target, wikiPlanLimited: false }, { wikiState: 'uninitialized' }, single).ready, false);
  }
});
