import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPayload, repositoryRoom } from '../lib/core/repository-isolation.mts';
import { defaultGitCacheDir } from '../lib/runtime/git-ref-store.mts';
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
