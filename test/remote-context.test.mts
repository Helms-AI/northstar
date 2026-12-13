import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { useSyntheticWorkspace } from './synthetic-workspace.mts';
import { collectNorthstarContext } from '../lib/runtime/spi-provider.mts';

useSyntheticWorkspace();

test('SessionStart reads only a matching, owned remote-tracking snapshot without fetching', () => {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  const options = { env: { HOME: process.cwd(), HARNESS_SPI_HOME: process.cwd() } };
  git('config', 'user.email', 'fixture@example.org');
  git('config', 'user.name', 'Fixture');
  fs.mkdirSync('.northstar');
  fs.writeFileSync('Trajectory.md', '# Repository Trajectory — `acme/widget`\n\n- **NS-1 — Zero Drift:** Keep work aligned.');
  for (const repo of ['acme/widget', 'acme/other']) {
    fs.writeFileSync('.northstar/store.json', JSON.stringify({ schema: 1, repo }));
    git('add', 'Trajectory.md', '.northstar/store.json');
    git('commit', '-qm', 'Fixture');
    git('update-ref', 'refs/remotes/origin/northstar-roadmap', 'HEAD');
    fs.unlinkSync('Trajectory.md');
    assert.equal(collectNorthstarContext({}, options).items.length, repo === 'acme/widget' ? 1 : 0);
    git('restore', 'Trajectory.md');
  }
});
