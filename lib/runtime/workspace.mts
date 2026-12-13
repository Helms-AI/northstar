import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ISOLATION_ERROR, repositoryKey, requireIsolation } from '../core/repository-isolation.mts';

function git(directory: string, ...args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error(ISOLATION_ERROR);
  }
}

function root(directory: string): string {
  return fs.realpathSync(git(directory, 'rev-parse', '--show-toplevel'));
}

function remoteKey(url: string): string {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/\s]+\/[^/\s]+)\/?$/i.exec(url);
  return repositoryKey((match?.[1] ?? '').replace(/\.git$/i, ''));
}

/** The process launch checkout is the trust anchor. A request cannot switch it. */
export function workspaceRepo(directory = process.cwd(), requested?: string | null): string {
  requireIsolation(!Object.keys(process.env).some(k => /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_PARAMETERS|NAMESPACE)$/.test(k)));
  const workspace = root(process.cwd());
  requireIsolation(root(directory) === workspace);
  const repo = remoteKey(git(workspace, 'remote', 'get-url', '--all', 'origin'));
  requireIsolation(remoteKey(git(workspace, 'remote', 'get-url', '--push', '--all', 'origin')) === repo);
  for (const value of [requested, process.env.GH_REPO]) {
    if (value != null) requireIsolation(repositoryKey(value) === repo);
  }
  requireIsolation(!process.env.GH_HOST || process.env.GH_HOST.toLowerCase() === 'github.com');
  return repo;
}

/** Validate existing ancestors too, including nested repositories and dangling links. */
export function workspacePath(input: string, directory = process.cwd()): string {
  workspaceRepo(directory);
  const workspace = root(process.cwd());
  const target = path.resolve(fs.realpathSync(directory), input);
  const relative = path.relative(workspace, target);
  requireIsolation(!relative.split(path.sep).some(part => part === '..' || part.toLowerCase() === '.git'));
  let current = workspace;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    requireIsolation(stat.isDirectory() ? root(current) === workspace : stat.isFile() && stat.nlink === 1);
  }
  return target;
}

/** Keep the packaged queue outside the worktree's tracked files, including in linked worktrees. */
export function workspaceSpool(input: string): string {
  if (input !== 'auto') return workspacePath(input);
  const repo = workspaceRepo();
  const directory = git(process.cwd(), 'rev-parse', '--absolute-git-dir');
  const file = path.join(directory, 'northstar-' + repo.replace('/', '_') + '.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  requireIsolation(!stat || (stat.isFile() && stat.nlink === 1));
  return file;
}
