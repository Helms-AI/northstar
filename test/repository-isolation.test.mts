import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPayload, repositoryRoom } from '../lib/core/repository-isolation.mts';
import { defaultGitCacheDir, GitRefStore } from '../lib/runtime/git-ref-store.mts';
import { handleRpc } from '../lib/runtime/mcp-server.mts';
import { collectNorthstarContext } from '../lib/runtime/spi-provider.mts';
import { workspacePath, workspaceRepo } from '../lib/runtime/workspace.mts';
import { useSyntheticWorkspace } from './synthetic-workspace.mts';

useSyntheticWorkspace();

const cli = fileURLToPath(new URL('../scripts/northstar.mts', import.meta.url));
const blocked = /Repository isolation/;

for (const [source, target] of [['acme/widget', 'beta/widget'], ['beta/widget', 'acme/widget']] as const) {
  test('CLI and MCP reject transfers from ' + source + ' to ' + target + ', including previews', async () => {
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com:' + target + '.git']);
    assert.equal(workspaceRepo(), target);
    const registry = { repo: source, steps: [], north_stars: [] };
    fs.writeFileSync('input.json', JSON.stringify(registry));
    const run = spawnSync(process.execPath, [cli, 'render', '--file', 'input.json', '--out-dir', 'output'], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, blocked);
    assert.ok(!run.stderr.includes(source));
    assert.equal(fs.existsSync('output'), false);
    for (const name of ['northstar_render', 'northstar_validate', 'northstar_sync']) {
      const result = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: { repo: target, registry } } });
      assert.match(JSON.stringify(result), blocked);
      assert.ok(!JSON.stringify(result).includes(source));
    }
    fs.writeFileSync('Trajectory.md', '# Repository Trajectory — `' + source + '`');
    assert.deepEqual(collectNorthstarContext().items, []);
    checkPayload(target, { repo: target.toUpperCase(), title: 'Northstar', url: 'https://github.com/' + target + '/wiki/Page' });
    for (const reference of ['https://raw.githubusercontent.com/' + source + '/main/file',
      'https%3A%2F%2Fgithub.com%2F' + source, 'https://api.github.com/repos/' + source, source + '#123']) {
      assert.throws(() => checkPayload(target, { meta: [{ details: reference }] }), blocked);
    }
  });
}

test('path traversal, symlinks and nested repositories fail closed', () => {
  fs.symlinkSync('input.json', 'alias');
  execFileSync('git', ['init', '-q', 'nested']);
  for (const file of ['../file', 'alias', '.git/config', 'nested/input.json']) {
    assert.throws(() => workspacePath(file), blocked);
  }
  assert.throws(() => workspaceRepo(path.resolve('nested')), blocked);
  assert.notEqual(repositoryRoom('acme/demo'), repositoryRoom('beta/demo'));
  assert.notEqual(defaultGitCacheDir('acme/demo', 'branch'), defaultGitCacheDir('beta/demo', 'branch'));
});

test('literal branch and Wiki URLs pass preflight without creating remotes and reject fetch or push rewrites', (t) => {
  const previous = process.env;
  process.env = {
    PATH: previous.PATH, HOME: process.cwd(), GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file', LC_ALL: 'C',
  };
  t.after(() => { process.env = previous; });
  const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
  // SSH origin keeps the checkout check independent of rewrites targeting HTTPS storage.
  git('remote', 'set-url', 'origin', 'git@github.com:acme/widget.git');
  const repo = 'acme/widget';
  const branch = new GitRefStore({ repo, remoteUrl: 'https://github.com/acme/widget.git', cacheDir: 'branch-cache' });
  const wiki = new GitRefStore({ repo, remoteUrl: 'https://github.com/acme/widget.wiki.git', cacheDir: 'wiki-cache' });
  const original = git('config', '--local', '--list');
  for (const store of [branch, wiki]) {
    // A transport denial proves preflight passed, while keeping all network access disabled.
    assert.match(store.probe().stderr, /transport 'https' not allowed/);
  }
  assert.equal(git('config', '--local', '--list'), original);
  for (const kind of ['insteadOf', 'pushInsteadOf']) {
    const key = 'url.https://github.com/beta/.' + kind;
    git('config', '--local', key, wiki.remoteUrl);
    assert.match(branch.probe().stderr, /transport 'https' not allowed/);
    assert.throws(() => wiki.probe(), blocked);
    git('config', '--local', key, 'https://github.com/acme/');
    assert.throws(() => branch.probe(), blocked);
    assert.throws(() => wiki.probe(), blocked);
    git('config', '--local', '--unset-all', key);
  }
  assert.equal(git('remote'), 'origin\n');

  // Git operations in the bare cache have a separate local config and include chain.
  const save = (): boolean => branch.commitPages({
    ref: 'refs/heads/northstar-roadmap', expectedSha: null, pages: { 'Roadmap.md': '# Example' },
    message: 'Synthetic preview', push: false,
  }).ok;
  assert.equal(save(), true);
  const include = path.resolve('push-rules');
  fs.writeFileSync(include, '[url "https://github.com/beta/"]\n  pushInsteadOf = https://github.com/acme/\n');
  git('-C', 'branch-cache', 'config', '--local', 'include.path', include);
  assert.throws(save, blocked);
  assert.equal(git('-C', 'branch-cache', 'remote'), '');
  assert.equal(git('config', '--local', '--list'), original);
});
