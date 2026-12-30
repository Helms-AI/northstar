import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROADMAP_RULESET_NAME,
  checkRepository,
  privateWikiPlanLimited,
  probeRoadmapRuleset,
  type GitHubProbe,
  type LinkedProject,
  type ProbeResult,
  type RepositoryFeatures,
} from '../lib/runtime/github-readiness.mts';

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

test('enableDiscussions suppresses the missing discussions preflight finding while opt-out keeps it', () => {
  const withoutDiscussions = { ...repo, hasDiscussionsEnabled: false };
  assert.deepEqual(
    checkRepository(withoutDiscussions, { enableDiscussions: true }, single).findings.map((f) => f.feature),
    [],
  );
  assert.deepEqual(
    checkRepository(withoutDiscussions, { enableDiscussions: false }, single).findings.map((f) => f.feature),
    ['discussions'],
  );
});

test('probeRoadmapRuleset reports protected, missing, drifted, and unavailable states', () => {
  const missing = probeRoadmapRuleset(repo, (args) =>
    args[1] === 'repos/acme/demo/rulesets?includes_parents=false' ? { ...ok, stdout: '[]' } : unavailable);
  assert.equal(missing.state, 'missing');
  assert.equal(missing.name, ROADMAP_RULESET_NAME);

  const denied = probeRoadmapRuleset(repo, () => ({ ok: false, stdout: '', stderr: 'HTTP 403: Upgrade to GitHub Pro' }));
  assert.equal(denied.state, 'unavailable');
  assert.match(denied.message ?? '', /Pro|permission|ruleset/i);

  const detail = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    id: 99,
    name: ROADMAP_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: ['refs/heads/northstar-roadmap'], exclude: [] } },
    rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }],
    ...overrides,
  });
  const list = JSON.stringify([{ id: 99, name: ROADMAP_RULESET_NAME, target: 'branch', enforcement: 'active' }]);

  const protectedStatus = probeRoadmapRuleset(repo, (args) => ({
    ...ok,
    stdout: args[1] === 'repos/acme/demo/rulesets?includes_parents=false' ? list : detail(),
  }));
  assert.equal(protectedStatus.state, 'protected');
  assert.equal(protectedStatus.id, 99);
  assert.equal(protectedStatus.requiresPullRequest, false);
  assert.deepEqual(protectedStatus.rules, ['deletion', 'non_fast_forward']);

  const withPrRule = probeRoadmapRuleset(repo, (args) => ({
    ...ok,
    stdout: args[1] === 'repos/acme/demo/rulesets?includes_parents=false'
      ? list
      : detail({ rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'pull_request' }] }),
  }));
  assert.equal(withPrRule.state, 'drifted');
  assert.equal(withPrRule.requiresPullRequest, true);
  assert.match(withPrRule.message ?? '', /pull request/i);

  const disabled = probeRoadmapRuleset(repo, (args) => ({
    ...ok,
    stdout: args[1] === 'repos/acme/demo/rulesets?includes_parents=false'
      ? list
      : detail({ enforcement: 'disabled' }),
  }));
  assert.equal(disabled.state, 'drifted');
  assert.match(disabled.message ?? '', /disabled/i);
});
