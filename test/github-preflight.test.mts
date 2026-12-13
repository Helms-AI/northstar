import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { parseRegistryMarkdown } from '../lib/core/registry-codec.mts';
import { DEFAULT_ROADMAP_REF, createEmptyRegistry, normalizeStep, type RoadmapRegistry } from '../lib/core/types.mts';
import { NorthstarRuntimeFacade } from '../lib/runtime/github-adapter.mts';

const repo = 'acme/demo';
const issueUrl = 'https://github.com/acme/demo/issues/42';
type Scenario = 'free' | 'ok' | 'no-scope' | 'read-only' | 'read-scope' | 'public-project' | 'wrong-owner'
  | 'list-failed' | 'add-failed' | 'missing-id' | 'missing-issue';

// Only this executable handles GitHub requests. Any unexpected call (including
// changing auth or enabling a repository feature) fails the test during cleanup.
const fakeGh = `#!/bin/sh
set -eu
case "$1 $2" in
  "api user") echo fixture-user ;;
  "repo view")
    echo '{"nameWithOwner":"acme/demo","url":"https://github.com/acme/demo","defaultBranchRef":{"name":"main"},"description":"Demo","hasIssuesEnabled":true,"hasProjectsEnabled":true,"hasWikiEnabled":false,"hasDiscussionsEnabled":false,"isPrivate":true,"isArchived":false,"viewerPermission":"ADMIN"}' ;;
  "api orgs/acme")
    if [ "$SCENARIO" = free ]; then echo '["acme","free"]'; else echo '["acme","team"]'; fi ;;
  "api --include")
    scopes="repo, project"
    if [ "$SCENARIO" = read-scope ]; then scopes="repo, read:project"; fi
    printf 'HTTP/2 200\\r\\nx-oauth-scopes: %s\\r\\n\\r\\n{}\\n' "$scopes" ;;
  "api graphql")
    case "$*" in
      *mutation*) echo "$*" >> "$FIXTURE/unexpected"; exit 1 ;;
    esac
    if [ "$SCENARIO" = no-scope ]; then
      echo "GraphQL: The token requires the read:project scope" >&2
      exit 1
    fi
    canUpdate=true
    public=false
    owner=acme
    if [ "$SCENARIO" = read-only ]; then canUpdate=false; fi
    if [ "$SCENARIO" = public-project ]; then public=true; fi
    if [ "$SCENARIO" = wrong-owner ]; then owner=other; fi
    printf '{"data":{"repository":{"projectsV2":{"nodes":[{"number":7,"title":"Roadmap","url":"https://github.com/users/%s/projects/7","closed":false,"public":%s,"viewerCanUpdate":%s}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}\\n' "$owner" "$public" "$canUpdate" ;;
  "api repos/acme/demo/milestones?state=all") echo '[]' ;;
  "issue list")
    if [ "$SCENARIO" = list-failed ]; then echo "Cannot list issues" >&2; exit 1; fi
    if [ -f "$FIXTURE/issue" ]; then
      echo '[{"number":42,"body":"<!-- roadmap-id: rm-001 -->","state":"OPEN"}]'
    else
      echo '[]'
    fi ;;
  "label create") echo "label create" >> "$FIXTURE/writes" ;;
  "issue create")
    echo "issue create" >> "$FIXTURE/writes"
    if [ "$SCENARIO" = missing-issue ]; then echo "unconfirmed"; exit 0; fi
    echo 42 > "$FIXTURE/issue"
    echo "${issueUrl}" ;;
  "project item-add")
    echo "$*" >> "$FIXTURE/writes"
    case "$SCENARIO" in
      add-failed) echo "Cannot add item" >&2; exit 1 ;;
      missing-id) echo '{}' ;;
      *) echo '{"id":"PVTI_example"}' ;;
    esac ;;
  *) echo "$*" >> "$FIXTURE/unexpected"; exit 1 ;;
esac
`;

interface Fixture {
  readonly runtime: NorthstarRuntimeFacade;
  readonly registry: RoadmapRegistry;
  readonly remote: string;
  readonly writes: () => string[];
  readonly completed: boolean[];
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', input: '' }).trim();
}

function fixture(t: TestContext, scenario: Scenario): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-preflight-'));
  const remote = path.join(dir, 'repo.git');
  const previous = process.env;
  const cwd = process.cwd();
  // Each test runs synchronously. Restrict Git to local file transport and give
  // the fixture no real credentials, user config, or registered SPI providers.
  process.env = {
    PATH: dir + path.delimiter + previous.PATH,
    HOME: dir, FIXTURE: dir, SCENARIO: scenario, HARNESS_SPI_HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  t.after(() => {
    process.chdir(cwd);
    process.env = previous;
    try {
      assert.equal(fs.readFileSync(path.join(dir, 'unexpected'), 'utf8'), '');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  fs.writeFileSync(path.join(dir, 'unexpected'), '');
  fs.writeFileSync(path.join(dir, 'writes'), '');
  fs.writeFileSync(path.join(dir, 'gh'), fakeGh, { mode: 0o700 });
  git(dir, 'init', '--bare', '--quiet', '-b', 'main', remote);
  git(dir, 'init', '-q');
  git(dir, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  process.chdir(dir);
  const tree = git(remote, 'mktree');
  git(remote, 'update-ref', 'refs/heads/main', git(remote, 'commit-tree', tree, '-m', 'Initial commit'));

  const runtime = new NorthstarRuntimeFacade({
    storageDeps: {
      branchRemoteUrlForRepo: () => remote,
      wikiRemoteUrlForRepo: () => path.join(dir, 'unused.wiki.git'),
      cacheRoot: dir,
    },
    spiOptions: { env: { HARNESS_SPI_HOME: dir }, workspaceRoot: dir },
  });
  const registry = createEmptyRegistry(repo);
  registry.steps.push(normalizeStep({
    id: 'rm-001', title: 'Publish the roadmap', tier: 'critical', status: 'ready',
    exit_criteria: ['The first issue is linked to its project item'],
  }));
  const completed: boolean[] = [];
  runtime.core.bus.on('sync:completed', (event) => { completed.push(event.ok); });
  const writes = (): string[] => fs.readFileSync(path.join(dir, 'writes'), 'utf8').split('\n').filter(Boolean);
  return { runtime, registry, remote, writes, completed };
}

function assertNoWrites(f: Fixture): void {
  assert.deepEqual(f.writes(), []);
  assert.equal(git(f.remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
}

const project = { repo, allowPartial: true, projectNumber: '7', wikiMode: 'off', useDiscussions: false } as const;

test('startup asks how to proceed before init or sync writes when optional surfaces are unavailable', (t) => {
  const f = fixture(t, 'no-scope');
  const init = f.runtime.initRepository({ repo, repoPath: process.cwd() });
  const sync = f.runtime.syncAllSurfaces({ repo, repoPath: process.cwd(), registry: f.registry });
  for (const result of [init, sync]) {
    assert.equal(result.ok, false);
    assert.ok('preflight' in result && result.preflight?.prompt?.trim());
    assert.equal(result.preflight.projects.access, 'scope-required');
    assert.equal(result.preflight.projects.linked, null);
    for (const feature of ['wiki', 'discussions', 'access']) {
      assert.ok(result.preflight.findings.some((finding) => finding.feature === feature));
    }
  }
  assertNoWrites(f);
});

test('accepting optional omissions permits branch setup without changing repository settings', (t) => {
  const f = fixture(t, 'no-scope');
  const result = f.runtime.initRepository({ repo, repoPath: process.cwd(), allowPartial: true });
  assert.ok(result.ok && 'preflight' in result && result.preflight);
  assert.equal(result.preflight.ready, false);
  assert.equal(result.preflight.canProceed, true);
  assert.ok(git(f.remote, 'show', `${DEFAULT_ROADMAP_REF}:Trajectory.md`));
  assert.ok(f.writes().length > 0 && f.writes().every((line) => line === 'label create'));
});

for (const scenario of ['read-only', 'read-scope', 'public-project', 'wrong-owner', 'no-scope'] as const) {
  test(`partial setup still blocks an ineligible explicit project (${scenario})`, (t) => {
    const f = fixture(t, scenario);
    const result = f.runtime.syncAllSurfaces({ ...project, repoPath: process.cwd(), registry: f.registry });
    assert.equal(result.ok, false);
    assert.ok('preflight' in result && result.preflight?.prompt?.trim());
    assert.equal(result.preflight.canProceed, false);
    assert.equal(result.preflight.selectedProject, null);
    assertNoWrites(f);
  });
}

test('a different project with the same owner cannot substitute for an unlinked project number', (t) => {
  const f = fixture(t, 'ok');
  const result = f.runtime.syncAllSurfaces({ ...project, projectNumber: '8', repoPath: process.cwd(), registry: f.registry });
  assert.equal(result.ok, false);
  assert.ok('preflight' in result && result.preflight?.prompt?.trim());
  assert.equal(result.preflight.selectedProject, null);
  assertNoWrites(f);
});

test('a failed issue lookup stops sync before it can duplicate existing work', (t) => {
  const f = fixture(t, 'list-failed');
  const result = f.runtime.syncAllSurfaces({ ...project, repoPath: process.cwd(), registry: f.registry });
  assert.equal(result.ok, false);
  assert.ok('error' in result && result.error);
  assert.match(result.error, /existing issues/i);
  assertNoWrites(f);
});

test('preview stays read-only and first sync adds a newly created issue and stores both backlinks', (t) => {
  const f = fixture(t, 'ok');
  const options = { ...project, repoPath: process.cwd(), registry: f.registry };
  const preview = f.runtime.syncAllSurfaces({ ...options, projectNumber: 'auto', dryRun: true });
  assert.ok(preview.ok && 'projects' in preview);
  assert.deepEqual(preview.projects, [
    { action: 'would-sync-project-item', id: 'rm-001', project: '7', issueUrl: null, pendingIssue: true },
  ]);
  assertNoWrites(f);

  const result = f.runtime.syncAllSurfaces(options);
  assert.ok(result.ok && 'projects' in result);
  assert.deepEqual(result.projects, [
    { action: 'synced-project-item', id: 'rm-001', project: '7', issueUrl, itemId: 'PVTI_example' },
  ]);
  assert.deepEqual(f.writes().filter((line) => line !== 'label create'), [
    'issue create', `project item-add 7 --owner acme --url ${issueUrl} --format json`,
  ]);
  const saved = parseRegistryMarkdown(git(f.remote, 'show', `${DEFAULT_ROADMAP_REF}:Roadmap-Registry.md`));
  assert.equal(saved.steps[0]?.github.issue, 42);
  assert.equal(saved.steps[0]?.github.project_item_id, 'PVTI_example');
  assert.equal(f.completed.at(-1), true);

  const previousWrites = f.writes();
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  const next = f.runtime.syncAllSurfaces({ ...options, registry: saved, baseRevision, dryRun: true });
  assert.ok(next.ok && 'projects' in next);
  assert.deepEqual(next.projects, [
    { action: 'would-sync-project-item', id: 'rm-001', project: '7', issueUrl, pendingIssue: false },
  ]);
  assert.deepEqual(f.writes(), previousWrites);
  assert.equal(git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF), baseRevision);
});

for (const [scenario, reason] of [
  ['add-failed', /gh project item-add/i],
  ['missing-id', /project item ID/i],
  ['missing-issue', /issue number/i],
] as const) {
  test(`project sync reports ${scenario} instead of claiming success`, (t) => {
    const f = fixture(t, scenario);
    const result = f.runtime.syncAllSurfaces({ ...project, repoPath: process.cwd(), registry: f.registry });
    assert.equal(result.ok, false);
    assert.ok('projects' in result && result.projects);
    const failure = result.projects[0];
    assert.equal(failure?.action, 'project-sync-error');
    assert.equal(failure?.project, '7');
    assert.ok(failure && 'error' in failure && typeof failure.error === 'string');
    assert.match(failure.error, reason);
    assert.ok('error' in result && result.error === failure.error);
    assert.equal(f.writes().some((line) => line.startsWith('project item-add')), scenario !== 'missing-issue');
    assert.deepEqual(f.completed, [false]);
  });
}

test('a project item can be created while its backlink fails to persist', (t) => {
  const f = fixture(t, 'ok');
  // Accept the initial branch creation and reject the subsequent backlink update.
  const hooks = path.join(f.remote, 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, 'pre-receive'), `#!/bin/sh
if git show-ref --verify --quiet ${DEFAULT_ROADMAP_REF}; then
  echo 'Backlink update rejected' >&2
  exit 1
fi
`, { mode: 0o700 });
  const result = f.runtime.syncAllSurfaces({ ...project, repoPath: process.cwd(), registry: f.registry });
  assert.equal(result.ok, false);
  assert.ok('projects' in result && result.projects?.[0]?.action === 'synced-project-item');
  assert.ok('error' in result && result.error);
  assert.match(result.error, /backlink update rejected/i);
  const saved = parseRegistryMarkdown(git(f.remote, 'show', `${DEFAULT_ROADMAP_REF}:Roadmap-Registry.md`));
  assert.equal(saved.steps[0]?.github.project_item_id, null);
  assert.deepEqual(f.completed, [false]);
});

test('private Free setup skips Wiki enablement and browser prompts across branch operations', (t) => {
  const f = fixture(t, 'free');
  const options = { repo, repoPath: process.cwd(), projectNumber: '7', allowPartial: true };
  const init = f.runtime.initRepository({ ...options, enableWiki: true, openWiki: true });
  assert.ok(init.ok && 'storage' in init && init.storage);
  assert.equal(init.storage.wikiState, 'skipped');
  assert.equal(init.storage.nextAction, null);
  assert.match(init.storage.message ?? '', /GitHub Free/);
  assert.deepEqual(init.preflight?.findings.map((entry) => entry.feature), ['discussions']);
  const sync = f.runtime.syncAllSurfaces({ ...options, registry: f.registry, useDiscussions: false,
    baseRevision: init.storage.canonicalSha });
  assert.ok(sync.ok && 'storage' in sync && sync.storage);
  assert.equal(sync.storage.projectionState, 'skipped');
  assert.equal(sync.storage.nextAction, null);
  assert.match(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':_Sidebar.md'), /Roadmap\.md/);
  const rec = f.runtime.reconcileWiki(options);
  assert.ok(rec.ok && 'storage' in rec);
  assert.equal(rec.storage.nextAction, null);
  assert.equal(rec.storage.projectionState, 'skipped');
});

test('explicit targets, registry owners and embedded references cannot override the checkout', (t) => {
  const f = fixture(t, 'ok');
  const foreign = 'acme/second';
  for (const input of [
    { repo: foreign, registry: f.registry },
    { registry: createEmptyRegistry(foreign) },
    { registry: f.registry, notes: 'https://github.com/acme/second/wiki/X' },
    { registry: f.registry, trajectory: '# Repository Trajectory — `acme/second`' },
    { registry: f.registry, questions: ['acme/second#123'] },
  ]) {
    const result = f.runtime.syncAllSurfaces({ ...project, ...input });
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result), /Repository isolation/);
    assert.doesNotMatch(JSON.stringify(result), /second/);
  }
  assert.equal(f.runtime.initRepository({ ...project, vision: 'git@github.com:acme/second.git' }).ok, false);
  git(process.cwd(), 'remote', 'set-url', '--push', 'origin', 'https://github.com/acme/second.git');
  assert.equal(f.runtime.initRepository(project).ok, false);
  assertNoWrites(f);
});

test('sync refuses an issue number with no local roadmap marker', (t) => {
  const f = fixture(t, 'ok');
  f.registry.steps[0]!.github.issue = 999;
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.equal(result.ok, false);
  assertNoWrites(f);
});
