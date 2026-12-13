import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RoadmapCoreFacade } from '../lib/core/facade.mts';
import {
  checkBaseRevision,
  planReconcile,
  resolveAllPageUrls,
  resolvePageUrl,
} from '../lib/core/storage.mts';
import {
  DEFAULT_ROADMAP_REF,
  STANDARD_WIKI_FILES,
  STORE_MARKER_FILE,
  createEmptyRegistry,
} from '../lib/core/types.mts';
import { GitRefStore } from '../lib/runtime/git-ref-store.mts';
import { handleRpc } from '../lib/runtime/mcp-server.mts';
import { RoadmapStorageService, type StorageRepoTarget } from '../lib/runtime/roadmap-storage.mts';
import { DLP_SANITIZER_CONTRACT, SpiDlpSanitizerPipeline, type SpiInjectedProvider } from '../lib/runtime/spi-port.mts';

test('status exits unsuccessfully and surfaces the repository error when gh is unavailable', () => {
  const cli = path.resolve(import.meta.dirname, '../scripts/northstar.mts');
  const result = spawnSync(process.execPath, [cli, 'status', '--repo', 'acme/demo', '--wiki', 'off'], {
    encoding: 'utf8',
    env: { PATH: import.meta.dirname, HARNESS_SPI_HOME: import.meta.dirname },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  const response: unknown = JSON.parse(result.stdout);
  assert.ok(response && typeof response === 'object' && 'ok' in response && 'repo' in response && 'error' in response);
  const repo = response.repo;
  assert.ok(repo && typeof repo === 'object' && 'ok' in repo && 'error' in repo);
  assert.equal(response.ok, false);
  assert.equal(repo.ok, false);
  assert.ok(typeof repo.error === 'string' && repo.error.length > 0);
  assert.equal(response.error, repo.error);
});

interface BareFixture {
  readonly dir: string;
  readonly mainRemote: string;
  readonly wikiRemote: string;
  readonly cacheRoot: string;
  readonly repoTarget: StorageRepoTarget;
  readonly core: RoadmapCoreFacade;
  readonly service: RoadmapStorageService;
  readonly withDlpProvider: (provider: SpiInjectedProvider) => RoadmapStorageService;
  readonly cleanup: () => void;
}

function git(args: readonly string[], cwd?: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Northstar Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Northstar Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function createFixture(options: {
  readonly initMainBranch?: boolean;
  readonly initWikiRemote?: boolean;
  readonly hasWikiEnabled?: boolean;
  readonly enableWikiFn?: () => { ok: boolean; enabled: boolean; error?: string };
} = {}): BareFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-storage-test-'));
  const mainRemote = path.join(dir, 'repo.git');
  const wikiRemote = path.join(dir, 'repo.wiki.git');
  const cacheRoot = path.join(dir, 'cache');
  fs.mkdirSync(cacheRoot, { recursive: true });

  git(['init', '--bare', '--quiet', mainRemote]);

  if (options.initMainBranch !== false) {
    const work = path.join(dir, 'seed-main');
    fs.mkdirSync(work, { recursive: true });
    git(['init', '--quiet', '-b', 'main'], work);
    fs.writeFileSync(path.join(work, 'README.md'), '# Demo Repo\n', 'utf8');
    git(['add', 'README.md'], work);
    git(['commit', '-m', 'init main'], work);
    git(['remote', 'add', 'origin', mainRemote], work);
    git(['push', '--quiet', 'origin', 'main'], work);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], mainRemote);
  }

  if (options.initWikiRemote) {
    git(['init', '--bare', '--quiet', wikiRemote]);
    const wwork = path.join(dir, 'seed-wiki');
    fs.mkdirSync(wwork, { recursive: true });
    git(['init', '--quiet', '-b', 'master'], wwork);
    fs.writeFileSync(path.join(wwork, 'Home.md'), '# Welcome Home\n\nHuman managed page.\n', 'utf8');
    git(['add', 'Home.md'], wwork);
    git(['commit', '-m', 'Create Home page'], wwork);
    git(['remote', 'add', 'origin', wikiRemote], wwork);
    git(['push', '--quiet', 'origin', 'master'], wwork);
    git(['symbolic-ref', 'HEAD', 'refs/heads/master'], wikiRemote);
  }

  const core = new RoadmapCoreFacade();
  const createService = (provider?: SpiInjectedProvider): RoadmapStorageService => new RoadmapStorageService({
    branchRemoteUrlForRepo: () => mainRemote,
    wikiRemoteUrlForRepo: () => wikiRemote,
    cacheRoot,
    enableWikiFn: options.enableWikiFn,
    bus: core.bus,
    // Keep the built-in scanner, isolated from any providers registered on the host.
    dlpSanitizer: new SpiDlpSanitizerPipeline({
      env: { HARNESS_SPI_HOME: dir },
      injected: provider ? { [DLP_SANITIZER_CONTRACT]: provider } : {},
    }),
  });

  const repoTarget: StorageRepoTarget = {
    repo: 'acme/demo',
    hasWikiEnabled: options.hasWikiEnabled ?? true,
    defaultBranch: options.initMainBranch === false ? null : 'main',
    description: 'Demo repository',
  };

  return {
    dir,
    mainRemote,
    wikiRemote,
    cacheRoot,
    repoTarget,
    core,
    service: createService(),
    withDlpProvider: createService,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function pushFileToRemote(remotePath: string, ref: string, filename: string, content: string, message: string): string {
  const store = new GitRefStore({
    remoteUrl: remotePath,
    cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-helper-git-')),
  });
  try {
    const snap = store.readSnapshot(ref, { onlyManagedPaths: false });
    const res = store.commitPages({
      ref,
      expectedSha: snap.exists ? snap.revision : null,
      createOnly: !snap.exists,
      pages: { [filename]: content },
      preserveExistingUnmanaged: true,
      message,
      push: true,
    });
    assert.equal(res.ok, true, res.error);
    return res.revision!;
  } finally {
    fs.rmSync(store.cacheDir, { recursive: true, force: true });
  }
}

test('pure core planReconcile, resolvePageUrl, and checkBaseRevision cover full matrix', () => {
  // 1. Fresh wiki (no baseline) -> publishes Trajectory & managed pages
  const fresh = planReconcile({
    branchPages: {
      'Trajectory.md': '# Trajectory v1\n',
      'Roadmap.md': '# Roadmap v1\n',
      '_Sidebar.md': '<!-- northstar:begin -->\n- [Roadmap](Roadmap)\n<!-- northstar:end -->\n',
    },
    branchRevision: 'aaa1111',
    wikiPages: {},
    wikiRevision: 'www1111',
    baselinePages: null,
  });
  assert.equal(fresh.importTrajectory, null);
  assert.equal(fresh.publishFiles['Trajectory.md'], '# Trajectory v1\n');
  assert.equal(fresh.publishFiles['Roadmap.md'], '# Roadmap v1\n');
  assert.equal(fresh.conflicts.length, 0);
  assert.equal(fresh.drift.length, 0);

  // 2. Wiki-only Trajectory edit -> imports byte-for-byte
  const wikiEdit = planReconcile({
    branchPages: { 'Trajectory.md': '# T1\n', 'Roadmap.md': '# R1\n' },
    branchRevision: 'aaa1111',
    wikiPages: { 'Trajectory.md': '# T2 human edit\n', 'Roadmap.md': '# R1\n' },
    wikiRevision: 'www2222',
    baselinePages: { 'Trajectory.md': '# T1\n', 'Roadmap.md': '# R1\n' },
  });
  assert.equal(wikiEdit.importTrajectory, '# T2 human edit\n');
  assert.equal(wikiEdit.publishFiles['Trajectory.md'], undefined);
  assert.equal(wikiEdit.conflicts.length, 0);

  // 3. Divergent Trajectory edits -> conflict, neither overwritten
  const divergent = planReconcile({
    branchPages: { 'Trajectory.md': '# T-branch\n' },
    branchRevision: 'aaa2222',
    wikiPages: { 'Trajectory.md': '# T-wiki\n' },
    wikiRevision: 'www2222',
    baselinePages: { 'Trajectory.md': '# T-base\n' },
  });
  assert.equal(divergent.importTrajectory, null);
  assert.equal(divergent.publishFiles['Trajectory.md'], undefined);
  assert.equal(divergent.conflicts[0]?.reason, 'divergent-trajectory-edits');
  assert.equal(divergent.projectionState, 'conflict');

  // 4. Unexpected Wiki Trajectory deletion -> conflict
  const deleted = planReconcile({
    branchPages: { 'Trajectory.md': '# T1\n' },
    branchRevision: 'aaa1111',
    wikiPages: {},
    wikiRevision: 'www3333',
    baselinePages: { 'Trajectory.md': '# T1\n' },
  });
  assert.equal(deleted.conflicts[0]?.reason, 'wiki-trajectory-deleted');
  assert.equal(deleted.publishFiles['Trajectory.md'], undefined);

  // 5. Machine-owned manual edit on Wiki -> drift reported, not silently overwritten
  const drifted = planReconcile({
    branchPages: { 'Roadmap.md': '# R2\n' },
    branchRevision: 'aaa2222',
    wikiPages: { 'Roadmap.md': '# R1 manual hack\n' },
    wikiRevision: 'www2222',
    baselinePages: { 'Roadmap.md': '# R1\n' },
  });
  assert.equal(drifted.drift.length, 1);
  assert.equal(drifted.drift[0]?.page, 'Roadmap.md');
  assert.equal(drifted.publishFiles['Roadmap.md'], undefined);
  assert.equal(drifted.projectionState, 'degraded');

  // 6. resolvePageUrl switches between branch blob and wiki URLs
  assert.equal(
    resolvePageUrl('acme/demo', 'Roadmap.md', { wikiReadyAndCurrent: false }),
    'https://github.com/acme/demo/blob/northstar-roadmap/Roadmap.md',
  );
  assert.equal(
    resolvePageUrl('acme/demo', 'Roadmap.md', { wikiReadyAndCurrent: true }),
    'https://github.com/acme/demo/wiki/Roadmap',
  );
  const urls = resolveAllPageUrls('acme/demo', {
    wikiReadyAndCurrent: true,
    conflictedOrDriftedPages: new Set(['Trajectory.md']),
  });
  assert.equal(urls['Roadmap.md'], 'https://github.com/acme/demo/wiki/Roadmap');
  assert.equal(urls['Trajectory.md'], 'https://github.com/acme/demo/blob/northstar-roadmap/Trajectory.md');

  // 7. Optimistic concurrency checkBaseRevision
  assert.equal(checkBaseRevision('abc1234', 'abc1234567890').ok, true);
  const stale = checkBaseRevision('deadbeef', 'abc1234567890');
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.conflict, 'stale-base');
});

test('failed Wiki enablement stops before creating the roadmap and dry runs never change settings', () => {
  let attempts = 0;
  const fx = createFixture({
    initMainBranch: true,
    hasWikiEnabled: false,
    enableWikiFn: () => {
      attempts += 1;
      return { ok: false, enabled: false, error: 'Wiki unavailable on the current plan' };
    },
  });
  try {
    for (const dryRun of [true, false]) {
      const result = fx.service.bootstrap(fx.repoTarget, {
        enableWiki: true, dryRun,
        renderInitialBundle: () => fx.core.renderWikiBundle(createEmptyRegistry(fx.repoTarget.repo)),
      });
      assert.equal(attempts, dryRun ? 0 : 1);
      assert.equal(result.ok, dryRun);
      if (!dryRun) assert.match(result.error ?? '', /current plan/);
      assert.equal(git(['for-each-ref', '--format=%(refname)'], fx.mainRemote), 'refs/heads/main');
    }
  } finally {
    fx.cleanup();
  }
});

test('day-0 orphan branch bootstrap works with zero UI clicks, leaves main untouched, and refuses empty/colliding repos', () => {
  // 1. Fresh repo with uninitialized Wiki -> creates northstar-roadmap, leaves main unchanged
  const fx = createFixture({ initMainBranch: true, initWikiRemote: false, hasWikiEnabled: true });
  try {
    const mainBefore = git(['rev-parse', 'refs/heads/main'], fx.mainRemote);
    const boot = fx.service.bootstrap(fx.repoTarget, {
      renderInitialBundle: ({ registry }) => fx.core.renderWikiBundle(registry ?? createEmptyRegistry(fx.repoTarget.repo)),
    });
    assert.equal(boot.ok, true, boot.error);
    assert.equal(boot.storage.initialized, true);
    assert.equal(boot.storage.created, true);
    assert.equal(boot.storage.wikiState, 'uninitialized');
    assert.equal(boot.storage.nextAction, 'create-first-page');
    assert.match(boot.storage.pageUrls['Roadmap.md'] ?? '', /\/blob\/northstar-roadmap\/Roadmap\.md$/);

    const mainAfter = git(['rev-parse', 'refs/heads/main'], fx.mainRemote);
    assert.equal(mainAfter, mainBefore, 'default branch main must never be mutated');

    // Second concurrent/repeat bootstrap is idempotent no-op
    const boot2 = fx.service.bootstrap(fx.repoTarget, {
      renderInitialBundle: ({ registry }) => fx.core.renderWikiBundle(registry ?? createEmptyRegistry(fx.repoTarget.repo)),
    });
    assert.equal(boot2.ok, true);
    assert.equal(boot2.storage.created, false);
  } finally {
    fx.cleanup();
  }

  // 2. Empty repo (no default branch) -> refused safely
  const emptyFx = createFixture({ initMainBranch: false, initWikiRemote: false });
  try {
    const res = emptyFx.service.bootstrap(emptyFx.repoTarget, {
      renderInitialBundle: ({ registry }) => emptyFx.core.renderWikiBundle(registry ?? createEmptyRegistry(emptyFx.repoTarget.repo)),
    });
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /empty/i);
  } finally {
    emptyFx.cleanup();
  }

  // 3. Unrelated pre-existing northstar-roadmap branch without ownership marker -> refused
  const collideFx = createFixture({ initMainBranch: true, initWikiRemote: false });
  try {
    pushFileToRemote(collideFx.mainRemote, DEFAULT_ROADMAP_REF, 'notes.txt', 'unrelated data\n', 'unrelated branch');
    const res = collideFx.service.bootstrap(collideFx.repoTarget, {
      renderInitialBundle: ({ registry }) => collideFx.core.renderWikiBundle(registry ?? createEmptyRegistry(collideFx.repoTarget.repo)),
    });
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /ownership marker|unrelated branch/i);
  } finally {
    collideFx.cleanup();
  }
});

test('first-page appearance triggers projection preserving Home.md, consecutive human Wiki Trajectory edits import cleanly, and conflicts preserve both', () => {
  const fx = createFixture({ initMainBranch: true, initWikiRemote: false, hasWikiEnabled: true });
  try {
    // Day-0 branch bootstrap before Wiki exists
    const boot = fx.service.bootstrap(fx.repoTarget, {
      trajectory: '# Trajectory\n\n## Ultimate Vision\nShip v1.\n',
      renderInitialBundle: ({ registry }) => fx.core.renderWikiBundle(registry ?? createEmptyRegistry(fx.repoTarget.repo), { links: 'file' }),
    });
    assert.equal(boot.ok, true);
    assert.equal(boot.storage.wikiState, 'uninitialized');

    // Simulate human clicking "Create the first page" -> Home.md appears on Wiki
    git(['init', '--bare', '--quiet', fx.wikiRemote]);
    const homeContent = '# Welcome Home\n\nDo not overwrite me!\n';
    pushFileToRemote(fx.wikiRemote, 'refs/heads/master', 'Home.md', homeContent, 'Create Home page');
    git(['symbolic-ref', 'HEAD', 'refs/heads/master'], fx.wikiRemote);

    // Reconcile projects all 6 pages to Wiki while preserving Home.md byte-for-byte
    const rec1 = fx.service.reconcile(fx.repoTarget);
    assert.equal(rec1.ok, true);
    assert.equal(rec1.storage.wikiState, 'ready');
    assert.equal(rec1.storage.projectionState, 'current');
    assert.ok(rec1.storage.published.includes(STANDARD_WIKI_FILES.trajectory));
    assert.ok(rec1.storage.published.includes(STANDARD_WIKI_FILES.roadmap));
    assert.equal(rec1.storage.pageUrls['Roadmap.md'], 'https://github.com/acme/demo/wiki/Roadmap');

    const wikiCheckStore = new GitRefStore({ remoteUrl: fx.wikiRemote, cacheDir: path.join(fx.cacheRoot, 'verify-wiki.git') });
    const wikiAll = wikiCheckStore.readSnapshot('refs/heads/master', { onlyManagedPaths: false });
    assert.equal(wikiAll.pages['Home.md'], homeContent, 'Home.md must remain byte-identical');
    assert.equal(wikiAll.pages['Trajectory.md'], '# Trajectory\n\n## Ultimate Vision\nShip v1.\n');

    const branch = fx.service.probeStatus(fx.repoTarget);
    assert.equal(branch.revision, boot.storage.canonicalSha);
    assert.ok(branch.pages['Roadmap.md']?.includes('[Trajectory](Trajectory.md)'));
    assert.ok(wikiAll.pages['Roadmap.md']?.includes('[Trajectory](Trajectory)'));
    assert.ok(wikiAll.pages['Roadmap.md']?.includes('[Roadmap-Registry](Roadmap-Registry)'));
    for (const page of ['Roadmap-Ideas.md', 'Roadmap-Registry.md']) {
      assert.ok(wikiAll.pages[page]?.includes('[Roadmap](Roadmap)'));
    }

    // Second reconcile is a strict zero-diff no-op
    const rec2 = fx.service.reconcile(fx.repoTarget);
    assert.equal(rec2.ok, true);
    assert.equal(rec2.storage.published.length, 0);
    assert.equal(rec2.storage.imported.length, 0);

    // Human edits /wiki/Trajectory once -> auto-imported on loadCanonical
    const humanEdit1 = '# Trajectory\n\n## Ultimate Vision\nShip v2 (edited on Wiki).\n';
    pushFileToRemote(fx.wikiRemote, 'refs/heads/master', 'Trajectory.md', humanEdit1, 'Human edit 1');
    const loaded1 = fx.service.loadCanonical(fx.repoTarget);
    assert.equal(loaded1.ok, true);
    assert.equal(loaded1.importedTrajectory, true);
    assert.equal(loaded1.trajectory, humanEdit1);

    // Human edits /wiki/Trajectory a SECOND time consecutively -> MUST import cleanly without false conflict!
    const humanEdit2 = '# Trajectory\n\n## Ultimate Vision\nShip v3 (second consecutive Wiki edit).\n';
    pushFileToRemote(fx.wikiRemote, 'refs/heads/master', 'Trajectory.md', humanEdit2, 'Human edit 2');
    const loaded2 = fx.service.loadCanonical(fx.repoTarget);
    assert.equal(loaded2.ok, true);
    assert.equal(loaded2.importedTrajectory, true);
    assert.equal(loaded2.trajectory, humanEdit2);
    assert.equal(loaded2.storage.conflicts.length, 0);

    // Divergent edit: edit BOTH branch and Wiki Trajectory -> conflict detected, neither overwritten
    const branchEdit = '# Trajectory\n\n## Ultimate Vision\nBranch divergent edit.\n';
    const wikiDivergent = '# Trajectory\n\n## Ultimate Vision\nWiki divergent edit.\n';
    pushFileToRemote(fx.mainRemote, DEFAULT_ROADMAP_REF, 'Trajectory.md', branchEdit, 'Branch edit');
    pushFileToRemote(fx.wikiRemote, 'refs/heads/master', 'Trajectory.md', wikiDivergent, 'Wiki edit');
    const recConflict = fx.service.reconcile(fx.repoTarget);
    assert.equal(recConflict.ok, true);
    assert.equal(recConflict.storage.projectionState, 'conflict');
    assert.equal(recConflict.storage.nextAction, 'resolve-conflict');
    assert.equal(recConflict.storage.conflicts[0]?.reason, 'divergent-trajectory-edits');
    // Both copies remain intact!
    const afterBranch = fx.service.probeStatus(fx.repoTarget);
    assert.equal(afterBranch.trajectory, branchEdit);
    const afterWiki = wikiCheckStore.readSnapshot('refs/heads/master', { onlyManagedPaths: false });
    assert.equal(afterWiki.pages['Trajectory.md'], wikiDivergent);
  } finally {
    fx.cleanup();
  }
});

test('a DLP outage blocks branch creation, canonical saves and Wiki projection without disclosing provider output', () => {
  const fx = createFixture({ initWikiRemote: true });
  try {
    const unavailable: SpiInjectedProvider = {
      id: 'offline-dlp',
      contractVersion: '0.1.0',
      invoke(): never {
        throw new Error('Private provider stderr and payload excerpt');
      },
    };
    const blocked = fx.withDlpProvider(unavailable);
    const message = 'DLP scan unavailable (provider offline-dlp). Write blocked.';
    const initialRefs = git(['show-ref'], fx.mainRemote);
    const initialWikiRefs = git(['show-ref'], fx.wikiRemote);
    const renderInitialBundle = () => fx.core.renderWikiBundle(createEmptyRegistry(fx.repoTarget.repo));
    const create = blocked.bootstrap(fx.repoTarget, { wikiMode: 'off', renderInitialBundle });
    assert.equal(create.ok, false);
    assert.equal(create.error, message);
    assert.equal(create.storage.message, message);
    assert.equal(git(['show-ref'], fx.mainRemote), initialRefs);

    const boot = fx.service.bootstrap(fx.repoTarget, { wikiMode: 'off', renderInitialBundle });
    assert.ok(boot.ok, boot.error);
    const canonicalRefs = git(['show-ref'], fx.mainRemote);
    const update = { files: { 'Roadmap.md': '# Safe fixture content\n' }, commitMessage: 'update roadmap' };
    const save = blocked.saveCanonical(fx.repoTarget, update);
    assert.equal(save.ok, false);
    assert.equal(save.changed, false);
    assert.equal(save.error, message);
    assert.equal(save.storage.message, message);

    const unsafe = fx.withDlpProvider({ ...unavailable, id: 'bad\nprivate detail' });
    const redacted = unsafe.saveCanonical(fx.repoTarget, update);
    assert.equal(redacted.ok, false);
    assert.equal(redacted.error, 'DLP scan unavailable. Write blocked.');
    assert.equal(redacted.storage.message, redacted.error);

    const publish = blocked.reconcile(fx.repoTarget);
    assert.equal(publish.ok, false);
    assert.equal(publish.error, message);
    assert.equal(publish.storage.message, message);
    assert.deepEqual(publish.storage.published, []);
    assert.equal(git(['show-ref'], fx.mainRemote), canonicalRefs);
    assert.equal(git(['show-ref'], fx.wikiRemote), initialWikiRefs);
  } finally {
    fx.cleanup();
  }
});

test('legacy Wiki adoption imports valid Trajectory byte-for-byte, rejects malformed legacy registry, and enforces stale-base + secret scan + dry-run', () => {
  // 1. Valid legacy Wiki adoption
  const fx = createFixture({ initMainBranch: true, initWikiRemote: true, hasWikiEnabled: true });
  try {
    const legacyTraj = '# Legacy Trajectory\n\n- **NS-1 — Keep Legacy**: Never lose human prose.\n';
    pushFileToRemote(fx.wikiRemote, 'refs/heads/master', 'Trajectory.md', legacyTraj, 'Legacy trajectory');
    const boot = fx.service.bootstrap(fx.repoTarget, {
      renderInitialBundle: ({ registry }) => fx.core.renderWikiBundle(registry ?? createEmptyRegistry(fx.repoTarget.repo)),
    });
    assert.equal(boot.ok, true, boot.error);
    const loaded = fx.service.probeStatus(fx.repoTarget);
    assert.equal(loaded.trajectory, legacyTraj);
    assert.ok(loaded.pages[STORE_MARKER_FILE]);

    // 2. Stale base_revision blocks write before any mutation
    const staleSave = fx.service.saveCanonical(fx.repoTarget, {
      baseRevision: '0000000000000000000000000000000000000000',
      files: { 'Roadmap.md': '# Should not write\n' },
      commitMessage: 'stale write',
    });
    assert.equal(staleSave.ok, false);
    assert.equal(staleSave.conflict, 'stale-base');

    // 3. Secret scan blocks both branch and Wiki commits
    const secretSave = fx.service.saveCanonical(fx.repoTarget, {
      files: { 'Roadmap.md': 'Leaked token ghp_1234567890abcdef1234567890abcdef1234\n' },
      commitMessage: 'secret leak',
    });
    assert.equal(secretSave.ok, false);
    assert.match(secretSave.error ?? '', /secret|leak/i);

    // 4. Dry run performs zero remote mutations
    const beforeSha = fx.service.probeStatus(fx.repoTarget).revision;
    const drySave = fx.service.saveCanonical(fx.repoTarget, {
      files: { 'Roadmap.md': '# Dry run content\n' },
      commitMessage: 'dry run',
      dryRun: true,
    });
    assert.equal(drySave.ok, true);
    assert.equal(fx.service.probeStatus(fx.repoTarget).revision, beforeSha);
  } finally {
    fx.cleanup();
  }

  // 5. Malformed legacy Wiki registry blocks adoption
  const badFx = createFixture({ initMainBranch: true, initWikiRemote: true, hasWikiEnabled: true });
  try {
    pushFileToRemote(badFx.wikiRemote, 'refs/heads/master', 'Roadmap-Registry.md', '# Broken\n\n```yaml\nsteps:\n  - id: INVALID-ID\n```\n', 'Broken legacy');
    const boot = badFx.service.bootstrap(badFx.repoTarget, {
      renderInitialBundle: ({ registry }) => badFx.core.renderWikiBundle(registry ?? createEmptyRegistry(badFx.repoTarget.repo)),
    });
    assert.equal(boot.ok, false);
    assert.match(boot.error ?? '', /Legacy Wiki Roadmap-Registry\.md/);
  } finally {
    badFx.cleanup();
  }
});

test('webhook router routes first-page gollum Home save to reconcile-wiki and MCP exposes northstar_reconcile', async () => {
  const core = new RoadmapCoreFacade();
  const homeDecision = await core.routeWebhook({
    event: 'gollum',
    deliveryId: 'del-gollum-home-1',
    rawBody: '{}',
    payload: {
      repository: { full_name: 'acme/demo' },
      sender: { login: 'alice', type: 'User' },
      pages: [{ page_name: 'Home', title: 'Home', action: 'created' }],
    },
  });
  assert.equal(homeDecision.ok, true);
  assert.equal(homeDecision.ruleMatched, 'wiki-page-reconcile');
  assert.equal(homeDecision.dispatches[0]?.target, 'github-fast-path-sync');
  assert.deepEqual(homeDecision.dispatches[0]?.githubActions, ['reconcile-wiki']);

  // Bot gollum echo is suppressed
  const botEcho = await core.routeWebhook({
    event: 'gollum',
    deliveryId: 'del-gollum-bot-1',
    rawBody: '{}',
    payload: {
      repository: { full_name: 'acme/demo' },
      sender: { login: 'northstar[bot]', type: 'Bot' },
      pages: [{ page_name: 'Roadmap', title: 'Roadmap', action: 'edited' }],
    },
  });
  assert.equal(botEcho.filteredBotLoop, true);
  assert.equal(botEcho.dispatches.length, 0);

  // MCP tools/list exposes northstar_reconcile (11 tools total)
  const listRes = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const tools = ((listRes as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name);
  assert.ok(tools.includes('northstar_reconcile'));
  assert.equal(tools.length, 11);
});

test('foreign Wiki edits and outgoing branch metadata stop before either remote changes', () => {
  const fx = createFixture({ initWikiRemote: true });
  try {
    const boot = fx.service.bootstrap(fx.repoTarget, {
      renderInitialBundle: () => fx.core.renderWikiBundle(createEmptyRegistry(fx.repoTarget.repo)),
    });
    assert.ok(boot.ok && boot.storage.canonicalSha);
    const wikiRef = 'refs/heads/master';
    const edited = pushFileToRemote(fx.wikiRemote, wikiRef, 'Trajectory.md',
      '[private](https://github.com/other/demo/wiki/Plan)', 'Test edit');
    assert.throws(() => fx.service.reconcile(fx.repoTarget), /Repository isolation/);
    assert.throws(() => fx.service.saveCanonical(fx.repoTarget, {
      files: { 'Roadmap.md': 'clean' }, commitMessage: 'see other/demo#42', wikiMode: 'off',
    }), /Repository isolation/);
    assert.equal(git(['rev-parse', DEFAULT_ROADMAP_REF], fx.mainRemote), boot.storage.canonicalSha);
    assert.equal(git(['rev-parse', wikiRef], fx.wikiRemote), edited);
  } finally { fx.cleanup(); }
});
