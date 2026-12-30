import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { parseRegistryMarkdown } from '../lib/core/registry-codec.mts';
import { DEFAULT_ROADMAP_REF, createEmptyRegistry, normalizeStep, type RoadmapRegistry } from '../lib/core/types.mts';
import { NorthstarRuntimeFacade } from '../lib/runtime/github-adapter.mts';
import type { IssueEdit } from '../lib/runtime/issue-edits.mts';
import { handleRpc } from '../lib/runtime/mcp-server.mts';
import { AGENT_INVOCATION_CONTRACT } from '../lib/runtime/spi-port.mts';
import { swarmProvider } from './swarm-fixtures.mts';
import { ProjectFixture } from './project-fixture.mts';
import { replaceEnv } from './test-env.mts';

const repo = 'acme/demo';
const issueUrl = 'https://github.com/acme/demo/issues/42';
type Scenario = 'free' | 'ok' | 'no-scope' | 'read-only' | 'read-scope' | 'public-project' | 'wrong-owner'
  | 'same-number' | 'unconfirmed-add' | 'list-failed' | 'add-failed' | 'missing-id' | 'missing-issue';

// Only this executable handles GitHub requests. Any unexpected call (including
// changing auth or enabling a repository feature) fails the test during cleanup.
const fakeGh = `#!/bin/sh
set -eu
case "$1 $2" in
  "api --method")
    case "$*" in *PATCH*repos/acme/demo/issues/42*--input*) cat >> "$FIXTURE/patches"; echo >> "$FIXTURE/patches"
      if [ -f "$FIXTURE/next" ]; then mv "$FIXTURE/next" "$FIXTURE/facts"; fi
      echo '{}' ; exit 0 ;;
    esac ;;
  "api -X")
    case "$*" in
      *PATCH*repos/acme/demo*has_discussions=true*)
        echo "patch discussions" >> "$FIXTURE/writes"
        if [ -f "$FIXTURE/discussions-denied" ]; then
          echo "HTTP 403: Resource not accessible by integration (requires Administration: write)" >&2
          exit 1
        fi
        touch "$FIXTURE/discussions-enabled"
        echo "true"
        exit 0 ;;
      *POST*repos/acme/demo/rulesets*--input*)
        echo "create ruleset" >> "$FIXTURE/writes"
        cat >> "$FIXTURE/ruleset-payloads"
        echo >> "$FIXTURE/ruleset-payloads"
        if [ -f "$FIXTURE/ruleset-denied" ]; then
          echo "HTTP 403: Upgrade to GitHub Pro or check Administration: write" >&2
          exit 1
        fi
        echo '{"id":321,"name":"northstar-roadmap-protection","target":"branch","enforcement":"active"}'
        exit 0 ;;
    esac ;;
  "api repos/acme/demo/rulesets?includes_parents=false")
    if [ -f "$FIXTURE/ruleset-denied" ]; then
      echo "HTTP 403: Upgrade to GitHub Pro" >&2
      exit 1
    fi
    if [ -f "$FIXTURE/rulesets-list" ]; then cat "$FIXTURE/rulesets-list"; exit 0; fi
    echo '[]'
    exit 0 ;;
  "api repos/acme/demo/rulesets/321")
    if [ -f "$FIXTURE/ruleset-detail" ]; then cat "$FIXTURE/ruleset-detail"; exit 0; fi
    echo '{"id":321,"name":"northstar-roadmap-protection","target":"branch","enforcement":"active","conditions":{"ref_name":{"include":["refs/heads/northstar-roadmap"],"exclude":[]}},"rules":[{"type":"deletion"},{"type":"non_fast_forward"}]}'
    exit 0 ;;
  "api user") echo fixture-user ;;
  "repo view")
    disc=false
    if [ -f "$FIXTURE/discussions-enabled" ]; then disc=true; fi
    printf '{"nameWithOwner":"acme/demo","url":"https://github.com/acme/demo","defaultBranchRef":{"name":"main"},"description":"Demo","hasIssuesEnabled":true,"hasProjectsEnabled":true,"hasWikiEnabled":false,"hasDiscussionsEnabled":%s,"isPrivate":true,"isArchived":false,"viewerPermission":"ADMIN"}\\n' "$disc" ;;
  "api orgs/acme")
    if [ "$SCENARIO" = free ]; then echo '["acme","free"]'; else echo '["acme","team"]'; fi ;;
  "api --include")
    scopes="repo, project"
    if [ "$SCENARIO" = read-scope ]; then scopes="repo, read:project"; fi
    printf 'HTTP/2 200\\r\\nx-oauth-scopes: %s\\r\\n\\r\\n{}\\n' "$scopes" ;;
  "api graphql")
    case "$*" in
      *mutation*addSubIssue*|*mutation*removeSubIssue*|*mutation*addBlockedBy*|*mutation*removeBlockedBy*)
        echo "$*" >> "$FIXTURE/mutations"
        if [ -f "$FIXTURE/next" ]; then mv "$FIXTURE/next" "$FIXTURE/facts"; fi
        echo '{}' ; exit 0 ;;
      *NorthstarReleases*)
        case "$*" in *--paginate*--slurp*) ;; *) exit 1 ;; esac
        if [ -f "$FIXTURE/releases" ]; then cat "$FIXTURE/releases"
        else echo '[{"data":{"repository":{"nameWithOwner":"acme/demo","releases":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}]'; fi
        exit 0 ;;
      *NorthstarIssueFacts*) cat "$FIXTURE/facts" || exit 1; exit 0 ;;
      *NorthstarMembership*)
        case "$*" in
          *owner=acme*name=demo*number=42*--paginate*--slurp*) ;;
          *) echo "$*" >> "$FIXTURE/unexpected"; exit 1 ;;
        esac
        if [ -f "$FIXTURE/membership" ]; then cat "$FIXTURE/membership"; exit 0; fi
        items='[]'
        if [ -f "$FIXTURE/attached" ]; then
          items='[{"id":"PVTI_example","isArchived":false,"project":{"id":"PVT_selected","url":"https://github.com/users/acme/projects/7"}}]'
        fi
        echo '[{"data":{"repository":{"nameWithOwner":"acme/demo","issue":{"number":42,"projectItems":{"nodes":'"$items"',"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}]'
        exit 0 ;;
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
    if [ "$SCENARIO" = same-number ]; then
      echo '{"data":{"repository":{"projectsV2":{"nodes":[{"id":"PVT_other","number":7,"title":"Other","url":"https://github.com/users/other/projects/7","closed":false,"public":false,"viewerCanUpdate":true},{"id":"PVT_selected","number":7,"title":"Roadmap","url":"https://github.com/users/acme/projects/7","closed":false,"public":false,"viewerCanUpdate":true}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}'
      exit 0
    fi
    printf '{"data":{"repository":{"projectsV2":{"nodes":[{"id":"PVT_selected","number":7,"title":"Roadmap","url":"https://github.com/users/%s/projects/7","closed":false,"public":%s,"viewerCanUpdate":%s}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}\\n' "$owner" "$public" "$canUpdate" ;;
  "api repos/acme/demo/milestones?state=all") echo '[]' ;;
  "pr list"|"release list") echo '[]' ;;
  "api repos/acme/demo/pulls/14") echo 'acme/demo' ;;
  "api repos/acme/demo/pulls/11") exit 1 ;;
  "api repos/acme/demo/issues?state=all&per_page=100")
    case "$*" in *--paginate*) if [ -f "$FIXTURE/pages" ]; then cat "$FIXTURE/pages"; exit 0; fi ;; esac
    if [ "$SCENARIO" = list-failed ]; then echo "Cannot list issues" >&2; exit 1; fi
    if [ -f "$FIXTURE/issues" ]; then cat "$FIXTURE/issues"
    elif [ -f "$FIXTURE/issue" ]; then
      echo '[{"number":42,"body":"<!-- roadmap-id: rm-001 -->","state":"OPEN","labels":[]}]'
    else
      echo '[]'
    fi ;;
  "label create") echo "label create" >> "$FIXTURE/writes" ;;
  "issue create")
    echo "issue create" >> "$FIXTURE/writes"
    if [ "$SCENARIO" = missing-issue ]; then echo "unconfirmed"; exit 0; fi
    echo 42 > "$FIXTURE/issue"
    echo "${issueUrl}" ;;
  "issue view")
    node -e '
      const fs = require("node:fs");
      const number = Number(process.argv[1]);
      const file = ["latest", "pages", "issues"].find(name => fs.existsSync(name));
      const rows = file ? fs.readFileSync(file,"utf8").trim().split("\\n").flatMap(line => JSON.parse(line)) : [];
      const body = rows.find(row => row.number === number)?.body ?? "<!-- roadmap-id: rm-001 -->";
      console.log(JSON.stringify({number, body, url:"https://github.com/acme/demo/issues/" + number}));
    ' "$3" ;;
  "issue edit") printf "%s\\n" "$@" > "$FIXTURE/edit"; echo "issue edit" >> "$FIXTURE/writes" ;;
  "issue close") echo "issue close" >> "$FIXTURE/writes" ;;
  "project item-add")
    echo "$*" >> "$FIXTURE/writes"
    case "$SCENARIO" in
      add-failed) echo "Cannot add item" >&2; exit 1 ;;
      missing-id) echo '{}' ;;
      unconfirmed-add) echo '{"id":"PVTI_example"}' ;;
      *) touch "$FIXTURE/attached"; echo '{"id":"PVTI_example"}' ;;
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

function fixture(t: TestContext, scenario: Scenario, board = new ProjectFixture()): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-preflight-'));
  const remote = path.join(dir, 'repo.git');
  const cwd = process.cwd();
  // Each test runs synchronously. Restrict Git to local file transport and give
  // the fixture no real credentials, user config, or registered SPI providers.
  replaceEnv(t, {
    PATH: dir + path.delimiter + process.env.PATH,
    HOME: dir, FIXTURE: dir, SCENARIO: scenario, HARNESS_SPI_HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  });
  t.after(() => {
    process.chdir(cwd);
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
    projectProbe: board.probe,
    storageDeps: {
      branchRemoteUrlForRepo: () => remote,
      wikiRemoteUrlForRepo: () => path.join(dir, 'unused.wiki.git'),
      cacheRoot: dir,
    },
    spiOptions: { env: { HARNESS_SPI_HOME: dir }, workspaceRoot: dir,
      injected: { [AGENT_INVOCATION_CONTRACT]: swarmProvider() } },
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
  const init = f.runtime.initRepository({ repo, repoPath: process.cwd(), enableDiscussions: false, protectRoadmapBranch: false });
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
  const result = f.runtime.initRepository({ repo, repoPath: process.cwd(), allowPartial: true, enableDiscussions: false, protectRoadmapBranch: false });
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

  fs.unlinkSync(path.join(hooks, 'pre-receive'));
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  const retry = f.runtime.syncAllSurfaces({ ...project, registry: saved, baseRevision });
  assert.ok(retry.ok);
  assert.equal(f.writes().filter(line => line.startsWith('project item-add')).length, 1);
  const recovered = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
  assert.equal(recovered.steps[0]?.github.project_item_id, 'PVTI_example');
});

test('private Free setup skips Wiki enablement and browser prompts across branch operations', (t) => {
  const f = fixture(t, 'free');
  const options = { repo, repoPath: process.cwd(), projectNumber: '7', allowPartial: true };
  const init = f.runtime.initRepository({ ...options, enableWiki: true, openWiki: true, enableDiscussions: false, protectRoadmapBranch: false });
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

test('two-round MCP review is read-only, bound to evidence, and usable only on this session', async t => {
  const f = fixture(t, 'free');
  git(process.cwd(), 'commit', '--allow-empty', '-qm', 'Initial');
  fs.writeFileSync('README.md', 'Reference to https://github.com/other/demo');
  const init = f.runtime.initRepository({ ...project, enableDiscussions: false, protectRoadmapBranch: false });
  assert.ok(init.ok && 'storage' in init && init.storage);
  const before = f.writes();
  const request = { repo, repoPath: process.cwd(), wikiMode: 'off', peerMode: 'hybrid', autonomyMode: 'full-auto' } as const;
  const harvested = f.runtime.harvest(request);
  assert.ok(harvested.ok && 'keyDocs' in harvested);
  assert.equal(harvested.keyDocs['README.md'], undefined);
  const result = await f.runtime.reviews.execute(f.runtime, request);
  assert.ok(result.ok && result.reviewId, JSON.stringify(result));
  const reviewId = result.reviewId;
  assert.equal(result.registry.steps[0]?.consensus.verdict, 'unanimous');
  const sync = (dryRun: boolean, override = false) => handleRpc({
    id: 2, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'northstar_sync', arguments: { review_id: reviewId, allow_partial: true,
      project_number: 'none', dry_run: dryRun, ...(override ? { registry: f.registry } : {}) } },
  }, { runtime: f.runtime });
  assert.match(JSON.stringify(await sync(false, true)), /replacement inputs/);
  assert.throws(() => new NorthstarRuntimeFacade().reviews.resolve(f.runtime, reviewId));
  result.registry.steps[0]!.title = 'Tampered';
  const preview = JSON.stringify(await sync(true));
  assert.match(preview, /preview-new-issue/);
  assert.doesNotMatch(preview, /Tampered/);
  assert.deepEqual(f.writes(), before);
  git(process.cwd(), 'commit', '--allow-empty', '-qm', 'Changes');
  assert.match(JSON.stringify(await sync(false)), /evidence changed/);
  assert.deepEqual(f.writes(), before);
  const next = await f.runtime.reviews.execute(f.runtime, request);
  assert.ok(next.ok && next.reviewId, JSON.stringify(next));
  const publication = await handleRpc({
    id: 3, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'northstar_sync', arguments: { review_id: next.reviewId, allow_partial: true, project_number: 'none' } },
  }, { runtime: f.runtime });
  assert.match(JSON.stringify(publication), /created-issue/);
  assert.equal(f.writes().filter(w => w === 'issue create').length, 1);
  assert.throws(() => f.runtime.reviews.resolve(f.runtime, next.reviewId!));
});

test('unattested consensus and fabricated shipment cannot publish directly', t => {
  const f = fixture(t, 'free');
  const step = f.registry.steps[0]!;
  step.consensus.verdict = 'unanimous';
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok, false);
  step.consensus.verdict = 'unreviewed';
  step.status = 'shipped';
  step.shipped_evidence = ['pending'];
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok, false);
  assertNoWrites(f);
});

test('a human decision needs the exact base, unchanged criteria and verified merged PR before issue closure', async t => {
  const f = fixture(t, 'free');
  const initial = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(initial.ok);
  const base = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  const saved = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
  const before = f.writes();
  const step = saved.steps[0]!;
  step.status = 'shipped';
  step.shipped_evidence = ['#14'];
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: saved, baseRevision: base }).ok, false);
  const sync = (citation: string, revision: string, supplyRegistry = false) => handleRpc({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'northstar_step_upsert', arguments: {
      step: { id: 'rm-001', status: 'shipped', shipped_evidence: [citation] },
      base_revision: revision, sync: true, project_number: 'none', allow_partial: true,
      ...(supplyRegistry ? { registry: saved } : {}),
    } },
  }, { runtime: f.runtime });
  assert.match(JSON.stringify(await sync('#14', base, true)), /replacement registry/);
  assert.match(JSON.stringify(await sync('#14', base.slice(0, 7))), /full base revision/);
  assert.match(JSON.stringify(await sync('#11', base)), /Cannot verify completion/);
  assert.deepEqual(f.writes(), before);
  assert.match(JSON.stringify(await sync('#14', base)), /updated-issue/);
  assert.deepEqual(f.writes().slice(-2), ['issue edit', 'issue close']);
});

function existingIssue(labels?: readonly string[]): void {
  fs.writeFileSync('issues', JSON.stringify([{
    number: 42, body: '<!-- roadmap-id: rm-001 -->', state: 'OPEN', labels: labels?.map(name => ({ name })),
  }]));
}

test('sync replaces only stale managed labels and a retry sends no label edits', t => {
  const f = fixture(t, 'free');
  const other = ['agent:codex', 'bug', 'tier:custom', 'status:review'];
  existingIssue([...other, 'tier:moonshot', 'horizon:later', 'roadmap:step', 'origin:swarm']);
  const sync = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(sync.ok);
  const edits = (flag: string): string[] => {
    const args = fs.readFileSync('edit', 'utf8').split('\n');
    return args.filter((_, i) => args[i - 1] === flag).sort();
  };
  assert.deepEqual(edits('--remove-label'), ['horizon:later', 'tier:moonshot']);
  assert.deepEqual(edits('--add-label'), ['horizon:next', 'tier:critical']);
  existingIssue([...other, 'tier:critical', 'horizon:next', 'roadmap:step', 'origin:swarm']);
  const registry = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry, baseRevision }).ok);
  assert.deepEqual([...edits('--remove-label'), ...edits('--add-label')], []);
});

test('a locked label difference stops sync before either side changes', t => {
  const f = fixture(t, 'free');
  f.registry.steps[0]!.human_pin = true;
  existingIssue(['tier:moonshot']);
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(!result.ok);
  assert.match(result.error ?? '', /rm-001.*tier:critical.*tier:moonshot/);
  assertNoWrites(f);
});

test('unavailable issue labels stop sync before writes', t => {
  const f = fixture(t, 'free');
  existingIssue();
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok, false);
  assertNoWrites(f);
});

test('harvest finds steering on issue 101 and sync reuses the same issue', t => {
  const f = fixture(t, 'free');
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  const first = Array.from({ length: 100 }, (_, i) => ({ number: 1000 + i, body: null, state: 'OPEN', labels: [] }));
  const last = [{ number: 42, body: '<!-- roadmap-id: rm-001 -->', state: 'OPEN', labels: [{ name: 'tier:moonshot' }] }];
  fs.writeFileSync('pages', [JSON.stringify(first), JSON.stringify(last)].join('\n'));
  const result = f.runtime.harvest(project);
  assert.ok(result.ok && 'registry' in result);
  assert.equal(result.registry.steps[0]?.tier, 'moonshot');
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: result.registry, baseRevision }).ok);
  assert.equal(f.writes().filter(line => line === 'issue create').length, 1);
});

test('an explicit tier decision replaces the prior tier but cannot resolve unrelated locked drift', async t => {
  const f = fixture(t, 'free');
  f.registry.steps[0]!.human_pin = true;
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  const base = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  const decide = () => handleRpc({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'northstar_step_upsert', arguments: {
      step: { id: 'rm-001', tier: 'very-important' },
      base_revision: base, sync: true, project_number: 'none', allow_partial: true,
    } },
  }, { runtime: f.runtime });
  const before = f.writes();
  existingIssue(['tier:critical', 'horizon:later']);
  assert.match(JSON.stringify(await decide()), /horizon:later/);
  assert.deepEqual(f.writes(), before);
  existingIssue(['tier:critical', 'horizon:next']);
  assert.match(JSON.stringify(await decide()), /updated-issue/);
  assert.match(fs.readFileSync('edit', 'utf8'), /--remove-label\ntier:critical/);
});

const selected = { id: 'PVTI_existing', isArchived: false, project: { id: 'PVT_selected', url: 'https://github.com/users/acme/projects/7' } };
type MembershipItem = typeof selected;
interface MembershipPage {
  readonly data: { readonly repository: {
    readonly nameWithOwner: string;
    readonly issue: { readonly number: number; readonly projectItems: {
      readonly nodes: readonly MembershipItem[];
      readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
    } };
  } };
}
function membershipPage(nodes: readonly MembershipItem[], nameWithOwner = repo, more = false): MembershipPage {
  return { data: { repository: { nameWithOwner, issue: { number: 42, projectItems: {
    nodes, pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null },
  } } } } };
}

test('sync reuses the selected board item on page two without a saved backlink', t => {
  const f = fixture(t, 'same-number');
  existingIssue([]);
  const other = { ...selected, id: 'other', project: { id: 'PVT_other', url: 'https://github.com/users/other/projects/7' } };
  fs.writeFileSync('membership', JSON.stringify([membershipPage([other], repo, true), membershipPage([selected])]));
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(result.ok && 'projects' in result);
  assert.deepEqual(result.projects, [{ action: 'synced-project-item', id: 'rm-001', project: '7', issueUrl, itemId: selected.id }]);
  assert.ok(!f.writes().some(line => line.startsWith('project item-add')));
});

for (const [name, pages] of [
  ['wrong repository', [membershipPage([], 'elsewhere/demo')]],
  ['incomplete', [membershipPage([], repo, true)]],
  ['archived', [membershipPage([{ ...selected, isArchived: true }])]],
  ['duplicate', [membershipPage([selected, { ...selected, id: 'duplicate' }])]],
  ['partial GraphQL', [{ ...membershipPage([]), errors: [{ message: 'denied' }] }]],
] as const) {
  test(`sync stops before writes on ${name} project membership`, t => {
    const f = fixture(t, 'ok');
    existingIssue([]);
    fs.writeFileSync('membership', JSON.stringify(pages));
    const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
    assert.equal(result.ok, false);
    assertNoWrites(f);
  });
}

test('sync does not store an item ID until readback confirms the attachment', t => {
  const f = fixture(t, 'unconfirmed-add');
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(!result.ok && 'error' in result);
  assert.match(result.error ?? '', /readback/i);
  const saved = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
  assert.equal(saved.steps[0]?.github.project_item_id, null);
});

test('project fields converge after one failed write and do not repeat the status post', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  const options = { ...project, projectStatus: 'ON_TRACK', projectSchedule: [
    { stepID: 'rm-001', priority: 'P1', startDate: '2099-01-02', targetDate: '2099-01-10', iteration: 'i1' },
  ] } as const;
  const preview = f.runtime.syncAllSurfaces({ ...options, registry: f.registry, dryRun: true });
  assert.ok(preview.ok);
  assert.deepEqual([board.writes, board.posts], [[], []]);
  board.fail = 'Effort';
  const first = f.runtime.syncAllSurfaces({ ...options, registry: f.registry });
  assert.equal(first.ok, false);
  assert.equal(board.values.get('Tier'), 'Tier-Critical');
  assert.equal(board.posts.length, 0);
  const retry = (): boolean => {
    const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
    const registry = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
    return f.runtime.syncAllSurfaces({ ...options, registry, baseRevision }).ok;
  };
  board.fail = '';
  board.writes = [];
  assert.ok(retry());
  assert.deepEqual(board.writes, ['Effort']);
  assert.equal(board.values.size, 9);
  assert.equal(board.values.get('Iteration'), 'i1');
  assert.equal(board.values.get('Priority'), 'Priority-P1');
  assert.equal(board.values.get('Step ID'), 'rm-001');
  assert.equal(board.posts.length, 1);
  board.writes = [];
  assert.ok(retry());
  assert.deepEqual(board.writes, []);
  assert.equal(board.posts.length, 1);
});

for (const mode of ['disabled', 'duplicate', 'incomplete', 'foreign', 'ended'] as const) {
  test(`project sync refuses ${mode} board data before writes`, t => {
    const board = new ProjectFixture();
    const f = fixture(t, 'ok', board);
    existingIssue([]);
    fs.writeFileSync('attached', '');
    const options = { ...project, registry: f.registry, projectSchedule: [{ stepID: 'rm-001', iteration: 'i1' }] };
    assert.ok(f.runtime.syncAllSurfaces({ ...options, dryRun: true }).ok);
    if (mode === 'ended') board.start = '2000-01-01';
    else if (mode === 'foreign') board.issueRepo = 'elsewhere/demo';
    else board[mode] = true;
    const result = f.runtime.syncAllSurfaces(options);
    assert.equal(result.ok, false);
    assertNoWrites(f);
    assert.deepEqual(board.writes, []);
  });
}

test('harvest takes board edits as pins and exposes dates without changing the registry format', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  board.values.set('Horizon', 'Horizon-Later');
  board.values.set('Target date', '2099-01-10');
  const harvest = f.runtime.harvest(project);
  assert.ok(harvest.ok && 'registry' in harvest);
  assert.equal(harvest.registry.steps[0]?.horizon, 'later');
  assert.equal(harvest.registry.steps[0]?.human_pin, true);
  assert.match(JSON.stringify(harvest.github), /2099-01-10/);
});

test('a new item with a workflow default keeps its board status while other fields sync', t => {
  const board = new ProjectFixture();
  board.values.set('Status', 'Status-Todo');
  const f = fixture(t, 'ok', board);
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.ok(result.ok);
  assert.equal(board.values.get('Status'), 'Status-Todo');
  assert.ok(!board.writes.includes('Status'));
  assert.equal(board.values.get('Tier'), 'Tier-Critical');
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  const registry = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
  board.writes = [];
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry, baseRevision }).ok);
  assert.deepEqual(board.writes, []);
});

test('a partial write on a changed field can be retried against the reviewed old value', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  const sync = (): boolean => {
    const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
    const registry = parseRegistryMarkdown(git(f.remote, 'show', DEFAULT_ROADMAP_REF + ':Roadmap-Registry.md'));
    registry.steps[0]!.effort = 'L';
    return f.runtime.syncAllSurfaces({ ...project, registry, baseRevision }).ok;
  };
  board.fail = 'Effort';
  assert.equal(sync(), false);
  board.fail = '';
  board.writes = [];
  assert.ok(sync());
  assert.deepEqual(board.writes, ['Effort']);
});

test('a pinned board edit waits for a person and keeps both sides intact', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  f.registry.steps[0]!.human_pin = true;
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  board.values.set('Tier', 'Tier-Moonshot');
  const harvest = f.runtime.harvest(project);
  assert.ok(harvest.ok && 'registry' in harvest);
  assert.equal(harvest.registry.steps[0]?.tier, 'critical');
  assert.ok(harvest.github.projectFields?.some(field => field.action === 'decision' && field.field === 'Tier'));
  board.writes = [];
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: harvest.registry, baseRevision }).ok, false);
  assert.deepEqual(board.writes, []);
  assert.equal(git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF), baseRevision);
});

test('a board iteration that ends during attachment is not written', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  board.expireOnRecheck = true;
  const options = { ...project, registry: f.registry, projectSchedule: [{ stepID: 'rm-001', iteration: 'i1' }] };
  const result = f.runtime.syncAllSurfaces(options);
  assert.equal(result.ok, false);
  assert.ok(!board.writes.includes('Iteration'));
});

test('a locked step with an unfamiliar status cannot write other fields', t => {
  const board = new ProjectFixture();
  const f = fixture(t, 'ok', board);
  existingIssue([]);
  fs.writeFileSync('attached', '');
  f.registry.steps[0]!.human_pin = true;
  board.values.set('Status', 'Status-Todo');
  const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry });
  assert.equal(result.ok, false);
  assertNoWrites(f);
  assert.deepEqual(board.writes, []);
});

for (const scenario of ['complete', 'inaccessible child', 'foreign blocker', 'partial', 'wrong repository', 'denied'] as const) {
  test(`issue harvest separates hierarchy and blockers with ${scenario} data`, t => {
    const f = fixture(t, 'free');
    const issues = [42, 43, 44].map((number, index) => ({
      number, state: 'OPEN', labels: [{ name: 'agent:codex' }], body: `<!-- roadmap-id: rm-00${index + 1} -->`,
    }));
    fs.writeFileSync('issues', JSON.stringify(issues));
    const node = (number: number, nameWithOwner = repo) => ({ number, repository: { nameWithOwner } });
    const connection = <T,>(...nodes: T[]) => ({ nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } });
    const issue = {
      number: 42, parent: node(43), subIssues: connection(scenario === 'inaccessible child' ? null : node(45)),
      blockedBy: scenario === 'foreign blocker' ? connection(node(43, 'other/demo')) :
        { ...connection(node(44, 'ACME/Demo')), pageInfo: { hasNextPage: scenario === 'partial' } },
      issueType: { name: 'Task' },
      assignees: connection({ login: 'alex' }), milestone: { title: 'Launch' },
      closedByPullRequestsReferences: connection({ ...node(52), state: 'MERGED', mergeCommit: { oid: 'a'.repeat(40) } }),
    };
    if (scenario !== 'denied') fs.writeFileSync('facts', JSON.stringify({ data: { repository: {
      nameWithOwner: scenario === 'wrong repository' ? 'other/demo' : repo, i42: issue,
    } } }));
    const result = f.runtime.harvest(project);
    assert.ok(result.ok && 'github' in result);
    const facts = result.github.issueFacts?.find(item => item.number === 42);
    assert.ok(facts);
    if (scenario === 'denied' || scenario === 'wrong repository') {
      assert.equal(facts.blockedBy, undefined);
      assert.equal(facts.blockerStepIDs, undefined);
      assert.ok(facts.unread.includes('blockedBy'));
    } else {
      assert.deepEqual(facts.parent, [{ repo, number: 43 }]);
      const unavailable = scenario === 'foreign blocker' || scenario === 'partial';
      assert.deepEqual(facts.blockerStepIDs, unavailable ? undefined : ['rm-003']);
      assert.equal(facts.unread.includes('blockedBy'), unavailable);
      assert.deepEqual(facts.assignees, ['alex']);
      assert.equal(facts.type, 'Task');
      assert.equal(facts.milestone, 'Launch');
      assert.deepEqual(facts.pullRequests, [{ repo, number: 52, state: 'merged', mergeCommit: 'a'.repeat(40) }]);
      assert.deepEqual(facts.subIssues, scenario === 'inaccessible child' ? undefined : [{ repo, number: 45 }]);
      assert.equal(facts.unread.includes('subIssues'), scenario === 'inaccessible child');
    }
    assertNoWrites(f);
  });
}

test('ordinary sync never restores a cached milestone on a linked issue', t => {
  const f = fixture(t, 'free');
  existingIssue([]);
  f.registry.steps[0]!.github.milestone = 'Old';
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  assert.doesNotMatch(fs.readFileSync('edit', 'utf8'), /--milestone/);
});

function writeFixture(t: TestContext, dependency = true): Fixture & { baseRevision: string } {
  const f = fixture(t, 'free');
  const step = f.registry.steps[0]!;
  f.registry.steps.push(normalizeStep({ ...step, id: 'rm-002', title: 'Build the index' }));
  if (dependency) step.depends_on = ['rm-002'];
  fs.writeFileSync('issues', JSON.stringify(f.registry.steps.map(({ id }, i) => ({
    number: 42 + i, body: `<!-- roadmap-id: ${id} -->`, state: 'OPEN', labels: [],
  }))));
  const initial = f.runtime.syncAllSurfaces({ ...project, projectNumber: 'none', registry: f.registry });
  assert.ok(initial.ok, JSON.stringify(initial).slice(0, 300));
  fs.writeFileSync('writes', '');
  fs.writeFileSync('mutations', '');
  fs.writeFileSync('patches', '');
  return { ...f, baseRevision: git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF) };
}

interface IssueState {
  parent?: boolean;
  blocker?: boolean;
  denied?: boolean;
  assignee?: string;
  type?: string;
  milestone?: string;
}
function issueState(state: IssueState): string {
  const ref = (number: number) => ({ number, repository: { nameWithOwner: repo } });
  const list = <T,>(nodes: T[]) => ({ nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } });
  return JSON.stringify({ data: { repository: { nameWithOwner: repo,
    i42: { id: 'I_42', number: 42, body: '<!-- roadmap-id: rm-001 -->',
      parent: state.parent ? ref(43) : null, blockedBy: list(state.blocker ? [ref(43)] : []),
      assignees: list(state.assignee ? [{ login: state.assignee }] : []),
      issueType: state.type ? { name: state.type } : null, milestone: state.milestone ? { title: state.milestone } : null },
    i43: { id: 'I_43', number: 43, body: '<!-- roadmap-id: rm-002 -->',
      subIssues: list(state.denied ? [null] : state.parent ? [ref(42)] : []) },
  } } });
}

const target = { stepID: 'rm-001', issue: 42 };
for (const field of ['parent', 'blockedBy'] as const) {
  for (const next of [true, false]) {
    test(`approved ${field} ${next ? 'addition' : 'removal'} verifies readback and repeats without writes`, t => {
      const { runtime, registry, baseRevision, writes } = writeFixture(t, next);
      const state = (present: boolean): string => issueState(field === 'parent' ? { parent: present } : { blocker: present });
      fs.writeFileSync('facts', state(!next));
      const issueEdits: IssueEdit[] = [{ ...target, field, relatedIssue: 43, expected: !next, next }];
      const options = { ...project, projectNumber: 'none', registry, baseRevision, issueEdits };
      const preview = runtime.syncAllSurfaces({ ...options, dryRun: true });
      assert.ok(preview.ok && 'issueEdits' in preview);
      assert.equal(fs.readFileSync('mutations', 'utf8'), '');
      fs.writeFileSync('next', state(next));
      assert.ok(runtime.syncAllSurfaces(options).ok);
      assert.ok(runtime.syncAllSurfaces(options).ok);
      const action = (next ? 'add' : 'remove') + (field === 'parent' ? 'SubIssue' : 'BlockedBy');
      const calls = fs.readFileSync('mutations', 'utf8').trim().split('\n');
      assert.equal(calls.length, 1);
      assert.ok(calls[0]?.includes(action));
      assert.match(calls[0]!, field === 'parent' ? /issueId=I_43.*subIssueId=I_42/ : /issueId=I_42.*blockingIssueId=I_43/);
      assert.deepEqual(writes(), []);
    });
  }
}

test('incomplete children or stale metadata stop the entire issue edit batch', t => {
  const { runtime, registry, baseRevision, writes } = writeFixture(t);
  const issueEdits: IssueEdit[] = [{ ...target, field: 'type', expected: 'Task', next: 'Bug' },
    { ...target, field: 'parent', relatedIssue: 43, expected: true, next: false }];
  for (const state of [{ parent: true, denied: true, type: 'Task' }, { parent: true, type: 'Feature' }]) {
    fs.writeFileSync('facts', issueState(state));
    assert.equal(runtime.syncAllSurfaces({ ...project, projectNumber: 'none', registry, baseRevision, issueEdits }).ok, false);
    assert.equal(fs.readFileSync('mutations', 'utf8') + fs.readFileSync('patches', 'utf8'), '');
    assert.deepEqual(writes(), []);
  }
});

test('metadata retry skips verified edits and stops on unconfirmed readback', t => {
  const { runtime, registry, baseRevision, writes } = writeFixture(t);
  const issueEdits: IssueEdit[] = [{ ...target, field: 'type', expected: '', next: 'Bug' },
    { ...target, field: 'assignees', expected: [], next: ['alex'] },
    { ...target, field: 'milestone', expected: 'Old', next: '' }];
  const options = { ...project, projectNumber: 'none', registry, baseRevision, issueEdits };
  fs.writeFileSync('facts', issueState({ milestone: 'Old' }));
  fs.writeFileSync('next', issueState({ type: 'Bug', milestone: 'Old' }));
  assert.equal(runtime.syncAllSurfaces(options).ok, false);
  fs.writeFileSync('next', issueState({ type: 'Bug', assignee: 'alex', milestone: 'Old' }));
  assert.equal(runtime.syncAllSurfaces(options).ok, false);
  fs.writeFileSync('next', issueState({ type: 'Bug', assignee: 'alex' }));
  assert.ok(runtime.syncAllSurfaces(options).ok);
  assert.ok(runtime.syncAllSurfaces(options).ok);
  const patches = fs.readFileSync('patches', 'utf8').trim().split('\n').map(line => JSON.parse(line) as unknown);
  assert.deepEqual(patches, [{ type: 'Bug' }, { assignees: ['alex'] }, { assignees: ['alex'] }, { milestone: null }, { milestone: null }]);
  assert.deepEqual(writes(), []);
});

test('MCP previews only canonical blockers and rejects unrelated publication inputs', async t => {
  const { runtime, registry, baseRevision, writes } = writeFixture(t);
  fs.writeFileSync('facts', issueState({}));
  const call = async (next: boolean, extra = false): Promise<string> => JSON.stringify(await handleRpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'northstar_sync', arguments: {
      registry, base_revision: baseRevision, project_number: 'none', wiki: 'off', allow_partial: true, dry_run: true,
      issue_edits: [{ ...target, field: 'blockedBy', relatedIssue: 43, expected: !next, next }],
      ...(extra ? { drift_notes: ['Unrelated edit'] } : {}),
    } },
  }, { runtime }));
  assert.match(await call(true), /planned/);
  assert.match(await call(false), /Review rm-001 blockedBy/);
  assert.doesNotMatch(await call(true, true), /planned/);
  assert.deepEqual(writes(), []);
});

test('harvest ties published releases to the issue and merged closing PRs without shipping the step', t => {
  const f = fixture(t, 'free');
  git(process.cwd(), 'commit', '--allow-empty', '-qm', 'Initial');
  assert.ok(f.runtime.syncAllSurfaces({ ...project, projectNumber: 'none', registry: f.registry }).ok);
  const pull = (number: number, state: string) => ({ number, state, repository: { nameWithOwner: repo } });
  const nodes = [pull(52, 'MERGED'), pull(53, 'OPEN'), pull(54, 'CLOSED')];
  const facts = JSON.stringify({ data: { repository: { nameWithOwner: repo, i42: {
    number: 42, closedByPullRequestsReferences: { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } },
  } } } });
  fs.writeFileSync('facts', facts);
  const release = (tagName: string, description: string, isDraft = false) => ({
    tagName, name: null, description, isDraft, isLatest: false, publishedAt: '2026-01-01T00:00:00Z',
  });
  const page = (entries: ReturnType<typeof release>[], more = false) => ({ data: { repository: {
    nameWithOwner: repo, releases: { nodes: entries, pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null } },
  } } });
  const first = page([release('v4.0.0', '#42', true),
    release('v3.0.0', 'other/demo#42 https://github.com/other/demo/pull/52 #420 #53 #54')], true);
  fs.writeFileSync('releases', JSON.stringify([first, page([
    release('v2.0.0', 'Merged https://github.com/acme/demo/pull/52 and #52'),
    release('v1.0.0', 'Fixed #42'),
  ])]));
  const result = f.runtime.harvest({ ...project, projectNumber: 'none' });
  assert.ok(result.ok && 'github' in result);
  assert.ok(result.evidenceAvailable);
  fs.writeFileSync('facts', JSON.stringify({ errors: [{ message: 'Denied' }] }));
  const denied = f.runtime.harvest({ ...project, projectNumber: 'none' });
  assert.ok(denied.ok && 'github' in denied);
  assert.equal(denied.evidenceAvailable, false);
  assert.equal(denied.github.issueFacts[0]?.evidence.mergedPullRequests, undefined);
  assert.equal(result.github.issueFacts[0]?.stepID, 'rm-001');
  assert.deepEqual(result.github.issueFacts[0]?.evidence, {
    mergedPullRequests: [52], releaseTags: ['v2.0.0', 'v1.0.0'],
  });
  assert.deepEqual(result.github.releases.map(item => item.tagName), ['v3.0.0', 'v2.0.0', 'v1.0.0']);
  assert.doesNotMatch(JSON.stringify(result.github), /other\/demo/);
  assert.equal(result.registry.steps[0]?.status, 'ready');
  assert.deepEqual(result.registry.steps[0]?.shipped_evidence, []);
  fs.writeFileSync('facts', facts);
  fs.writeFileSync('releases', JSON.stringify([first]));
  const partial = f.runtime.harvest({ ...project, projectNumber: 'none' });
  assert.ok(partial.ok && 'github' in partial);
  assert.equal(partial.evidenceAvailable, false);
  assert.equal(partial.github.issueFacts[0]?.evidence.releaseTags, undefined);
  assert.deepEqual(partial.github.issueFacts[0]?.evidence.mergedPullRequests, [52]);
});

test('repeated issue sync keeps freeform Wiki and Discussion links out of the registry', t => {
  const f = fixture(t, 'free');
  const wiki = '[Decision](https://github.com/acme/demo/wiki/Choices#scope)';
  const discussion = 'https://github.com/acme/demo/discussions/17';
  const note = '- [ ] Personal follow-up';
  let body = `<!-- roadmap-id: rm-001 -->\n${wiki}\n${note}\n${discussion}`;
  let baseRevision: string | undefined;
  for (let i = 0; i < 2; i++) {
    fs.writeFileSync('issues', JSON.stringify([{ number: 42, state: 'OPEN', labels: [], body }]));
    const result = f.runtime.syncAllSurfaces({ ...project, registry: f.registry, baseRevision });
    assert.ok(result.ok);
    baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
    const rendered = fs.readFileSync('edit', 'utf8').split('--body\n')[1]!.split(/\n--[a-z]/)[0]!;
    for (const value of [wiki, discussion, note, '<!-- roadmap-id:', '## Metadata']) assert.equal(rendered.split(value).length, 2, value);
    assert.doesNotMatch(git(f.remote, 'show', baseRevision + ':Roadmap-Registry.md'), /Personal follow-up|Choices|discussions\/17/);
    if (i > 0) assert.equal(rendered, body);
    body = rendered;
  }
});

test('issue sync refuses a stale body before overwriting a new Discussion link', t => {
  const f = fixture(t, 'free');
  existingIssue([]);
  fs.writeFileSync('latest', JSON.stringify([{ number: 42, body: '<!-- roadmap-id: rm-001 -->\nhttps://github.com/acme/demo/discussions/9' }]));
  assert.equal(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok, false);
  assert.ok(!f.writes().includes('issue edit'));
});

test('legacy managed issues retain inline links and trailing notes across refresh', t => {
  const f = fixture(t, 'free');
  const wiki = '[Design](https://github.com/acme/demo/wiki/Design)';
  const after = 'Notes from [discussion](https://github.com/acme/demo/discussions/9)';
  const body = ['<!-- roadmap-id: rm-001 -->', '<!-- northstar:managed -->', 'Old summary', wiki,
    '## Metadata', '---', '_Edit this issue’s `tier:*`, `horizon:*`, or `status:*` labels to pin priorities — Northstar honors human edits automatically (`human_pin: true`)._', after].join('\n');
  fs.writeFileSync('issues', JSON.stringify([{ number: 42, state: 'OPEN', labels: [], body }]));
  assert.ok(f.runtime.syncAllSurfaces({ ...project, registry: f.registry }).ok);
  const rendered = fs.readFileSync('edit', 'utf8');
  assert.ok(rendered.includes(wiki) && rendered.includes(after));
  assert.doesNotMatch(rendered, /Old summary/);
});

test('native criteria refresh preserves surrounding links and skips an identical issue edit', t => {
  const f = fixture(t, 'free');
  const prefix = '<!-- roadmap-id: rm-001 -->\n<!-- northstar:managed -->\n\n[Scope](../wiki/Scope)\n\n<!-- northstar:criteria -->\n';
  const suffix = '\n<!-- /northstar:criteria -->\n[Notes](../discussions/7)\n';
  const step = f.registry.steps[0]!;
  const labels = ['roadmap:step', 'tier:' + step.tier, 'horizon:' + step.horizon, 'origin:swarm'].map(name => ({ name }));
  const snapshot = (body: string): void => fs.writeFileSync('issues', JSON.stringify([{
    number: 42, state: 'OPEN', title: '[rm-001] ' + step.title, labels, body,
  }]));
  snapshot(prefix + 'Old criteria' + suffix);
  const options = { ...project, registry: f.registry, projectNumber: 'none' };
  assert.ok(f.runtime.syncAllSurfaces(options).ok);
  const next = prefix + '## Exit criteria\n\n- ' + step.exit_criteria[0] + suffix;
  assert.ok(fs.readFileSync('edit', 'utf8').includes(next));
  snapshot(next);
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  assert.ok(f.runtime.syncAllSurfaces({ ...options, baseRevision }).ok);
  assert.equal(f.writes().filter(line => line === 'issue edit').length, 1);
});

test('command-line exit criteria update keeps northstar:criteria markers and surrounding text after manual edits', t => {
  const f = fixture(t, 'free');
  const step = f.registry.steps[0]!;
  step.exit_criteria = ['First updated criterion', 'Second updated criterion'];
  const labels = ['roadmap:step', 'tier:' + step.tier, 'horizon:' + step.horizon, 'origin:swarm'].map(name => ({ name }));
  const prefix = [
    '<!-- roadmap-id: rm-001 -->',
    '',
    'Hand-edited summary without the managed header.',
    'Note quoting <!-- /northstar:managed --> literally.',
    '',
    '<!-- northstar:criteria -->',
    '',
  ].join('\r\n');
  const suffix = [
    '',
    '<!-- /northstar:criteria -->',
    '',
    'Keep this trailing section intact.',
    '',
  ].join('\r\n');
  const snapshot = (body: string): void => fs.writeFileSync('issues', JSON.stringify([{
    number: 42, state: 'OPEN', title: '[rm-001] ' + step.title, labels, body,
  }]));

  snapshot(prefix + '## Exit criteria\r\n\r\n- Old criterion' + suffix);
  const options = { ...project, registry: f.registry, projectNumber: 'none' };
  assert.ok(f.runtime.syncAllSurfaces(options).ok);
  const rendered = fs.readFileSync('edit', 'utf8').split('--body\n')[1]!.replace(/\n$/, '').split(/\n--[a-z]/)[0]!;
  const expected = prefix + '## Exit criteria\r\n\r\n- First updated criterion\r\n- Second updated criterion' + suffix;
  assert.equal(rendered, expected);
  assert.doesNotMatch(rendered, /## Metadata/);

  // Re-syncing the CRLF body with matching criteria performs no second edit.
  snapshot(expected);
  const baseRevision = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  assert.ok(f.runtime.syncAllSurfaces({ ...options, baseRevision }).ok);
  assert.equal(f.writes().filter(line => line === 'issue edit').length, 1);

  // Ambiguous duplicate criteria markers are left untouched rather than clobbering the body.
  const duplicated = prefix + 'Old A' + '\r\n<!-- /northstar:criteria -->\r\n<!-- northstar:criteria -->\r\nOld B' + suffix;
  snapshot(duplicated);
  const rev2 = git(f.remote, 'rev-parse', DEFAULT_ROADMAP_REF);
  assert.ok(f.runtime.syncAllSurfaces({ ...options, baseRevision: rev2 }).ok);
  assert.equal(f.writes().filter(line => line === 'issue edit').length, 1);
});

test('init auto-enables Discussions and creates lightweight northstar-roadmap ruleset by default', (t) => {
  const f = fixture(t, 'free');
  const dry = f.runtime.initRepository({ repo, repoPath: process.cwd(), projectNumber: 'none', dryRun: true });
  assert.equal(dry.ok, true);
  assert.ok('enableDiscussions' in dry && dry.enableDiscussions?.wouldEnable === true);
  assert.ok('ruleset' in dry && dry.ruleset?.action === 'would-create');
  assertNoWrites(f);

  const live = f.runtime.initRepository({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(live.ok, true);
  assert.ok('discussionsEnabled' in live && live.discussionsEnabled === true);
  assert.ok('enableDiscussions' in live && live.enableDiscussions?.enabled === true);
  assert.ok('ruleset' in live && live.ruleset?.action === 'created' && live.ruleset?.state === 'protected');
  assert.ok('warnings' in live && live.warnings?.length === 0);
  const writes = f.writes();
  assert.ok(writes.includes('patch discussions'));
  assert.ok(writes.includes('create ruleset'));

  const payload = JSON.parse(fs.readFileSync('ruleset-payloads', 'utf8').trim()) as {
    name: string;
    target: string;
    enforcement: string;
    conditions: { ref_name: { include: string[]; exclude: string[] } };
    rules: Array<{ type: string }>;
  };
  assert.equal(payload.name, 'northstar-roadmap-protection');
  assert.equal(payload.target, 'branch');
  assert.equal(payload.enforcement, 'active');
  assert.deepEqual(payload.conditions.ref_name.include, [DEFAULT_ROADMAP_REF]);
  assert.deepEqual(payload.rules.map((r) => r.type), ['deletion', 'non_fast_forward']);

  // Second run is idempotent: no second PATCH or POST.
  fs.writeFileSync('rulesets-list', JSON.stringify([{ id: 321, name: 'northstar-roadmap-protection', target: 'branch', enforcement: 'active' }]));
  const second = f.runtime.initRepository({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(second.ok, true);
  assert.ok('enableDiscussions' in second && second.enableDiscussions?.alreadyEnabled === true);
  assert.ok('ruleset' in second && second.ruleset?.action === 'present');
  assert.equal(f.writes().filter((w) => w === 'patch discussions').length, 1);
  assert.equal(f.writes().filter((w) => w === 'create ruleset').length, 1);

  const status = f.runtime.status({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(status.ruleset?.state, 'protected');
  assert.equal(status.ruleset?.name, 'northstar-roadmap-protection');
  assert.equal(status.ruleset?.requiresPullRequest, false);
});

test('init emits non-fatal warnings when Discussions or ruleset permissions are unavailable and respects opt-out', async (t) => {
  const f = fixture(t, 'free');
  fs.writeFileSync('discussions-denied', '1');
  fs.writeFileSync('ruleset-denied', '1');
  const res = f.runtime.initRepository({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(res.ok, true);
  assert.ok('discussionsEnabled' in res && res.discussionsEnabled === false);
  assert.ok('enableDiscussions' in res && res.enableDiscussions?.warning);
  assert.ok('ruleset' in res && res.ruleset?.action === 'warning' && res.ruleset?.warning);
  assert.ok('warnings' in res && (res.warnings?.length ?? 0) === 2);

  const status = f.runtime.status({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(status.ruleset?.state, 'unavailable');

  // Opting out via MCP skips both mutations.
  const writesBefore = f.writes().length;
  const mcpRes = await handleRpc({
    id: 7,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: {
      name: 'northstar_init',
      arguments: {
        repo,
        project_number: 'none',
        allow_partial: true,
        enable_discussions: false,
        protect_roadmap_branch: false,
      },
    },
  }, { runtime: f.runtime, defaultCwd: process.cwd(), sessionRepo: repo });
  assert.ok(mcpRes && 'result' in mcpRes);
  const parsed = JSON.parse((mcpRes.result as { content: Array<{ text: string }> }).content[0]!.text) as {
    ok: boolean;
    enableDiscussions?: { skipped?: boolean };
    ruleset?: { action?: string };
  };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.enableDiscussions?.skipped, true);
  assert.equal(parsed.ruleset?.action, 'skipped');
  assert.ok(!f.writes().slice(writesBefore).includes('patch discussions'));
  assert.ok(!f.writes().slice(writesBefore).includes('create ruleset'));

  // CLI help advertises boolean flags and rejects invalid values.
  const cliPath = path.resolve(new URL('../scripts/northstar.mts', import.meta.url).pathname);
  const helpOut = execFileSync(process.execPath, [cliPath, '--help'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.match(helpOut, /--enable-discussions\|--no-enable-discussions/);
  assert.match(helpOut, /--protect-roadmap-branch\|--no-protect-roadmap-branch/);
  assert.throws(
    () => execFileSync(process.execPath, [cliPath, 'init', '--repo', repo, '--enable-discussions=invalid'], { cwd: process.cwd(), stdio: 'pipe' }),
    /true\/false|--no-<flag>/,
  );
});

test('init warns without overwriting when northstar-roadmap-protection ruleset drifted', (t) => {
  const f = fixture(t, 'free');
  fs.writeFileSync('rulesets-list', JSON.stringify([{ id: 321, name: 'northstar-roadmap-protection', target: 'branch', enforcement: 'active' }]));
  fs.writeFileSync('ruleset-detail', JSON.stringify({
    id: 321,
    name: 'northstar-roadmap-protection',
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: ['refs/heads/northstar-roadmap'], exclude: [] } },
    rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'pull_request' }],
  }));
  const res = f.runtime.initRepository({ repo, repoPath: process.cwd(), projectNumber: 'none' });
  assert.equal(res.ok, true);
  assert.ok('ruleset' in res && res.ruleset?.state === 'drifted' && res.ruleset?.action === 'warning');
  assert.ok('warnings' in res && res.warnings?.some((w) => /pull request/i.test(w)));
  assert.ok(!f.writes().includes('create ruleset'));
});

test('syncAllSurfaces pinpoints stepId, field, and matched local path snippet on hygiene failure', (t) => {
  const f = fixture(t, 'ok');
  f.registry.steps[0]!.exit_criteria = ['Do not commit /Users/alice/dev/widget/notes.md'];
  const res = f.runtime.syncAllSurfaces({ ...project, repoPath: process.cwd(), registry: f.registry, dryRun: true });
  assert.equal(res.ok, false);
  assert.ok('error' in res && res.error);
  assert.match(res.error, /rm-001\.exit_criteria\[0\]/);
  assert.match(res.error, /\/Users\/alice\/dev\/widget\/notes\.md/);
});
