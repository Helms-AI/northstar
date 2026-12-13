import { workspaceRepo } from './workspace.mts';
import { createHash } from 'node:crypto';
import { checkPayload, repositoryKey, requireIsolation } from '../core/repository-isolation.mts';
// Zero-working-tree Git plumbing EIP Channel Adapter (GoF Strategy).
// Operates on isolated bare cache directories using Git plumbing (ls-remote, fetch,
// ls-tree, cat-file, hash-object, update-index, write-tree, commit-tree, CAS push).
// Eliminates working-tree checkout loss and preserves unmanaged files byte-for-byte.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatCommitWithTrailers,
  isManagedStoragePath,
  parseProjectionTrailers,
} from '../core/storage.mts';
import type { PageMap } from '../core/types.mts';

interface GitExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

function runGit(
  args: readonly string[],
  options: {
    readonly cwd?: string | undefined;
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly input?: string | undefined;
    readonly trimStdout?: boolean | undefined;
    readonly allowFail?: boolean | undefined;
  } = {},
): GitExecResult {
  try {
    const out = execFileSync('git', ['-c', 'http.followRedirects=false', ...args], {
      cwd: options.cwd,
      env: options.env,
      input: options.input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      ok: true,
      stdout: options.trimStdout === false ? out : out.trim(),
      stderr: '',
      status: 0,
    };
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: string; status?: number };
    const stderr = String(e.stderr ?? e.message ?? '').trim();
    const stdout = String(e.stdout ?? '');
    if (options.allowFail) {
      return {
        ok: false,
        stdout: options.trimStdout === false ? stdout : stdout.trim(),
        stderr,
        status: typeof e.status === 'number' ? e.status : 1,
      };
    }
    throw new Error(`git ${args.slice(0, 3).join(' ')} failed: ${stderr}`);
  }
}

export interface GitProbeResult {
  readonly ok: boolean;
  readonly reachable: boolean;
  readonly notFound: boolean;
  readonly defaultRef: string | null;
  readonly headSha: string | null;
  readonly targetRef: string | null;
  readonly targetSha: string | null;
  readonly stderr: string;
}

export interface GitReadResult {
  readonly ok: boolean;
  readonly exists: boolean;
  readonly ref: string;
  readonly revision: string | null;
  readonly pages: PageMap;
  readonly error?: string | undefined;
}

export interface GitBaselineResult {
  readonly baselineCommitSha: string;
  readonly sourceSha: string;
  readonly pages: PageMap;
}

export interface GitCommitResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly pushed: boolean;
  readonly conflict: boolean;
  readonly ambiguous: boolean;
  readonly revision: string | null;
  readonly error?: string | undefined;
}

export function defaultGitCacheDir(repo: string, kind: 'branch' | 'wiki', cacheRoot = os.tmpdir()): string {
  const slug = createHash('sha256').update(repositoryKey(repo)).digest('hex');
  return path.join(cacheRoot, `northstar-git-${slug}-${kind}.git`);
}

function isRepoNotFoundError(stderr: string): boolean {
  return /repository not found|does not appear to be a git repository|not found/i.test(stderr);
}

function isAuthOrAccessError(stderr: string): boolean {
  return /authentication failed|could not read username|permission denied|403|401|terminal prompts disabled/i.test(stderr);
}

function isLeaseOrConflictError(stderr: string): boolean {
  return /stale info|non-fast-forward|fetch first|rejected|failed to push some refs/i.test(stderr);
}

export class GitRefStore {
  readonly remoteUrl: string;
  readonly cacheDir: string;

  readonly #repo: string | undefined;

  constructor(options: { readonly repo?: string; readonly remoteUrl: string; readonly cacheDir: string }) {
    this.#repo = options.repo;
    this.remoteUrl = options.remoteUrl;
    this.cacheDir = options.cacheDir;
  }

  private verifyRemote(env: NodeJS.ProcessEnv): void {
    if (!this.#repo || path.isAbsolute(this.remoteUrl)) return;
    const repo = workspaceRepo(process.cwd(), this.#repo);
    const base = 'https://github.com/' + repo;
    requireIsolation([base + '.git', base + '.wiki.git'].includes(this.remoteUrl.toLowerCase()));
    // Resolve the literal URL without contacting it or registering a temporary remote.
    const resolved = runGit(['ls-remote', '--get-url', this.remoteUrl], { env, allowFail: true, trimStdout: false });
    requireIsolation(resolved.ok && resolved.stdout === this.remoteUrl + '\n');

    // ls-remote applies insteadOf only. Deny any matching push-only prefix, including
    // rules in included files and the bare cache. Exit 1 means no matching keys.
    const rules = runGit(['config', '--includes', '--null', '--get-regexp', '^url\\..*\\.pushinsteadof$'],
      { env, allowFail: true, trimStdout: false });
    if (rules.status === 1 && !rules.stdout && !rules.stderr) return;
    requireIsolation(rules.ok && rules.stdout.endsWith('\0'));
    for (const entry of rules.stdout.slice(0, -1).split('\0')) {
      const separator = entry.indexOf('\n');
      requireIsolation(separator > 0 && !this.remoteUrl.startsWith(entry.slice(separator + 1)));
    }
  }

  private ensureBareCache(): void {
    fs.mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(this.cacheDir);
    requireIsolation(stat.isDirectory() && (!process.getuid || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)));
    if (!fs.existsSync(path.join(this.cacheDir, 'HEAD'))) {
      runGit(['init', '--bare', '--quiet', this.cacheDir]);
    }
  }

  private gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_DIR: this.cacheDir,
      ...extra,
    };
  }

  /** Cheap read-only ls-remote probe discovering default HEAD symref and optional target ref SHA. */
  probe(targetRef?: string | null): GitProbeResult {
    this.verifyRemote(process.env);
    const args = ['ls-remote', '--symref', this.remoteUrl, 'HEAD'];
    if (targetRef && targetRef !== 'HEAD') {
      args.push(targetRef);
    }
    const res = runGit(args, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      allowFail: true,
    });
    if (!res.ok) {
      const authErr = isAuthOrAccessError(res.stderr);
      const notFound = !authErr && isRepoNotFoundError(res.stderr);
      return {
        ok: false,
        reachable: false,
        notFound,
        defaultRef: null,
        headSha: null,
        targetRef: targetRef ?? null,
        targetSha: null,
        stderr: res.stderr,
      };
    }

    let defaultRef: string | null = null;
    let headSha: string | null = null;
    let targetSha: string | null = null;
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line.startsWith('ref: ')) {
        const match = /^ref:\s+(\S+)\s+HEAD$/.exec(line);
        if (match && match[1]) defaultRef = match[1];
        continue;
      }
      const [sha, refName] = line.split('\t');
      if (!sha || !refName) continue;
      if (refName === 'HEAD') headSha = sha;
      if (targetRef && refName === targetRef) targetSha = sha;
    }

    if (!targetRef || targetRef === 'HEAD') {
      targetSha = headSha;
    }

    return {
      ok: true,
      reachable: true,
      notFound: false,
      defaultRef,
      headSha,
      targetRef: targetRef ?? defaultRef ?? 'HEAD',
      targetSha,
      stderr: '',
    };
  }

  /** Fetch an exact ref into the isolated bare cache and read regular files without checking out a working tree. */
  readSnapshot(ref: string, options: { readonly onlyManagedPaths?: boolean | undefined } = {}): GitReadResult {
    const probeRes = this.probe(ref);
    if (!probeRes.reachable) {
      return {
        ok: false,
        exists: false,
        ref,
        revision: null,
        pages: {},
        error: probeRes.stderr || 'Remote repository unreachable',
      };
    }
    const resolvedRef = ref === 'HEAD' ? (probeRes.defaultRef ?? 'HEAD') : ref;
    if (!probeRes.targetSha && !(ref === 'HEAD' && probeRes.headSha)) {
      return { ok: true, exists: false, ref: resolvedRef, revision: null, pages: {} };
    }

    this.ensureBareCache();
    this.verifyRemote(this.gitEnv());
    const localTrackingRef = 'refs/northstar/fetched';
    const fetchRes = runGit(['fetch', '--no-tags', '--quiet', this.remoteUrl, `+${resolvedRef}:${localTrackingRef}`], {
      env: this.gitEnv(),
      allowFail: true,
    });
    if (!fetchRes.ok) {
      return {
        ok: false,
        exists: false,
        ref: resolvedRef,
        revision: null,
        pages: {},
        error: fetchRes.stderr || `Failed to fetch ${resolvedRef}`,
      };
    }

    const revRes = runGit(['rev-parse', localTrackingRef], { env: this.gitEnv(), allowFail: true });
    if (!revRes.ok || !revRes.stdout) {
      return { ok: false, exists: false, ref: resolvedRef, revision: null, pages: {}, error: revRes.stderr };
    }

    const revision = revRes.stdout;
    const pages = this.readTreePages(revision, options.onlyManagedPaths !== false);
    if (this.#repo) checkPayload(this.#repo, pages);
    return { ok: true, exists: true, ref: resolvedRef, revision, pages };
  }

  /** Read allowlisted regular blobs from any already-fetched commit OID, preserving exact bytes. */
  readTreePages(commitOid: string, onlyManagedPaths = true): Record<string, string> {
    const ls = runGit(['ls-tree', '-r', '-z', commitOid], {
      env: this.gitEnv(),
      trimStdout: false,
      allowFail: true,
    });
    if (!ls.ok || !ls.stdout) return {};
    const pages: Record<string, string> = {};
    for (const entry of ls.stdout.split('\0')) {
      if (!entry) continue;
      const tabIdx = entry.indexOf('\t');
      if (tabIdx === -1) continue;
      const meta = entry.slice(0, tabIdx);
      const filePath = entry.slice(tabIdx + 1);
      const parts = meta.split(' ');
      const mode = parts[0] ?? '';
      const type = parts[1] ?? '';
      const blobOid = parts[2] ?? '';
      // Strictly allow regular files (never symlinks 120000 or submodules 160000)
      if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue;
      if (onlyManagedPaths && !isManagedStoragePath(filePath)) continue;
      const cat = runGit(['cat-file', '-p', blobOid], {
        env: this.gitEnv(),
        trimStdout: false,
        allowFail: true,
      });
      if (cat.ok) {
        pages[filePath] = cat.stdout;
      }
    }
    return pages;
  }

  /** Read the raw commit message for an already-fetched commit OID. */
  readCommitMessage(commitOid: string): string {
    const res = runGit(['log', '-n', '1', '--format=%B', commitOid], {
      env: this.gitEnv(),
      trimStdout: false,
      allowFail: true,
    });
    return res.ok ? res.stdout : '';
  }

  /** Return true if `ancestorOid` is an ancestor of `descendantOid` in the local bare cache. */
  isAncestor(ancestorOid: string, descendantOid: string): boolean {
    const res = runGit(['merge-base', '--is-ancestor', ancestorOid, descendantOid], {
      env: this.gitEnv(),
      allowFail: true,
    });
    return res.ok;
  }

  /** Walk fetched branch history to locate the newest commit carrying a Northstar-Imported-Wiki trailer. */
  findLastImportedWikiSha(commitOid: string, maxCommits = 50): string | null {
    const logRes = runGit(['log', `-n`, String(maxCommits), '--format=%H%x1f%B%x1e', commitOid], {
      env: this.gitEnv(),
      trimStdout: false,
      allowFail: true,
    });
    if (!logRes.ok || !logRes.stdout) return null;
    for (const rec of logRes.stdout.split('\x1e')) {
      if (!rec.trim()) continue;
      const sep = rec.indexOf('\x1f');
      if (sep === -1) continue;
      const parsed = parseProjectionTrailers(rec.slice(sep + 1));
      if (parsed.importedWikiSha) return parsed.importedWikiSha;
    }
    return null;
  }

  /** Walk fetched commit history to locate the newest Wiki commit carrying a Northstar-Source trailer. */
  findLastProjectionBaseline(commitOid: string, maxCommits = 50): GitBaselineResult | null {
    const logRes = runGit(['log', `-n`, String(maxCommits), '--format=%H%x1f%B%x1e', commitOid], {
      env: this.gitEnv(),
      trimStdout: false,
      allowFail: true,
    });
    if (!logRes.ok || !logRes.stdout) return null;
    for (const rec of logRes.stdout.split('\x1e')) {
      if (!rec.trim()) continue;
      const sep = rec.indexOf('\x1f');
      if (sep === -1) continue;
      const sha = rec.slice(0, sep).trim();
      const body = rec.slice(sep + 1);
      const parsed = parseProjectionTrailers(body);
      if (parsed.sourceSha && sha) {
        return {
          baselineCommitSha: sha,
          sourceSha: parsed.sourceSha,
          pages: this.readTreePages(sha, true),
        };
      }
    }
    return null;
  }

  /**
   * Build a commit with pure Git plumbing and push with strict compare-and-swap lease semantics:
   * - `createOnly: true`: pushes `--force-with-lease=<ref>:` (fails if ref already exists).
   * - `expectedSha`: commit has `-p <expectedSha>` and pushes `--force-with-lease=<ref>:<expectedSha>`
   *   (strictly fast-forward AND rejects concurrent advance or remote deletion).
   */
  commitPages(options: {
    readonly ref: string;
    readonly expectedSha: string | null;
    readonly createOnly?: boolean | undefined;
    readonly pages: Readonly<Record<string, string>>;
    readonly preserveExistingUnmanaged?: boolean | undefined;
    readonly message: string;
    readonly trailers?: Readonly<Record<string, string | null | undefined>> | undefined;
    readonly push: boolean;
  }): GitCommitResult {
    if (this.#repo) {
      requireIsolation(Object.keys(options.pages).every(isManagedStoragePath));
      checkPayload(this.#repo, options);
    }
    this.ensureBareCache();

    this.verifyRemote(this.gitEnv());

    // Ensure expectedSha is locally present in our bare cache if provided
    if (options.expectedSha) {
      const checkObj = runGit(['cat-file', '-e', `${options.expectedSha}^{commit}`], {
        env: this.gitEnv(),
        allowFail: true,
      });
      if (!checkObj.ok) {
        const fetchRes = runGit(['fetch', '--no-tags', '--quiet', this.remoteUrl, `+${options.ref}:refs/northstar/fetched`], {
          env: this.gitEnv(),
          allowFail: true,
        });
        if (!fetchRes.ok) {
          return {
            ok: false,
            changed: false,
            pushed: false,
            conflict: false,
            ambiguous: false,
            revision: null,
            error: fetchRes.stderr,
          };
        }
      }
    }

    const tmpIndexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-idx-'));
    const tempIndex = path.join(tmpIndexDir, 'index');
    const authorName = process.env.GIT_AUTHOR_NAME || runGit(['config', 'user.name'], { allowFail: true }).stdout || 'Northstar Bot';
    const authorEmail =
      process.env.GIT_AUTHOR_EMAIL || runGit(['config', 'user.email'], { allowFail: true }).stdout || 'northstar@helms.ai';

    const plumbingEnv = this.gitEnv({
      GIT_INDEX_FILE: tempIndex,
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || authorName,
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || authorEmail,
    });

    try {
      if (this.#repo) checkPayload(this.#repo, [authorName, authorEmail, plumbingEnv.GIT_COMMITTER_NAME, plumbingEnv.GIT_COMMITTER_EMAIL]);
      if (options.expectedSha && options.preserveExistingUnmanaged !== false) {
        runGit(['read-tree', options.expectedSha], { env: plumbingEnv });
      }

      for (const [filePath, content] of Object.entries(options.pages)) {
        const cleanPath = filePath.replace(/^\/+/, '');
        if (!cleanPath || cleanPath.includes('..') || cleanPath.includes('\0')) {
          return {
            ok: false,
            changed: false,
            pushed: false,
            conflict: false,
            ambiguous: false,
            revision: null,
            error: `Refused unsafe storage path: ${filePath}`,
          };
        }
        const hashRes = runGit(['hash-object', '-w', '--stdin'], {
          env: plumbingEnv,
          input: content,
        });
        runGit(['update-index', '--add', '--cacheinfo', `100644,${hashRes.stdout},${cleanPath}`], {
          env: plumbingEnv,
        });
      }

      const treeOid = runGit(['write-tree'], { env: plumbingEnv }).stdout;

      if (options.expectedSha) {
        const parentTree = runGit(['rev-parse', `${options.expectedSha}^{tree}`], {
          env: plumbingEnv,
          allowFail: true,
        });
        if (parentTree.ok && parentTree.stdout === treeOid) {
          return {
            ok: true,
            changed: false,
            pushed: false,
            conflict: false,
            ambiguous: false,
            revision: options.expectedSha,
          };
        }
      }

      const fullMessage = formatCommitWithTrailers(options.message, options.trailers ?? {});
      const commitArgs = ['commit-tree', treeOid];
      if (options.expectedSha) {
        commitArgs.push('-p', options.expectedSha);
      }
      const commitOid = runGit(commitArgs, {
        env: plumbingEnv,
        input: fullMessage,
      }).stdout;

      if (!options.push) {
        return {
          ok: true,
          changed: true,
          pushed: false,
          conflict: false,
          ambiguous: false,
          revision: commitOid,
        };
      }

      const leaseArg = options.createOnly
        ? `--force-with-lease=${options.ref}:`
        : options.expectedSha
          ? `--force-with-lease=${options.ref}:${options.expectedSha}`
          : null;

      const pushArgs = ['push', '--quiet'];
      if (leaseArg) pushArgs.push(leaseArg);
      pushArgs.push(this.remoteUrl, `${commitOid}:${options.ref}`);

      this.verifyRemote(this.gitEnv());
      const pushRes = runGit(pushArgs, { env: this.gitEnv(), allowFail: true });
      if (pushRes.ok) {
        return {
          ok: true,
          changed: true,
          pushed: true,
          conflict: false,
          ambiguous: false,
          revision: commitOid,
        };
      }

      // Lost push response recovery: re-probe remote to see if our exact commit actually landed
      const verifyProbe = this.probe(options.ref);
      if (verifyProbe.reachable && verifyProbe.targetSha === commitOid) {
        return {
          ok: true,
          changed: true,
          pushed: true,
          conflict: false,
          ambiguous: false,
          revision: commitOid,
        };
      }

      const conflict = isLeaseOrConflictError(pushRes.stderr);
      return {
        ok: false,
        changed: false,
        pushed: false,
        conflict,
        ambiguous: !conflict && !isAuthOrAccessError(pushRes.stderr),
        revision: verifyProbe.targetSha,
        error: pushRes.stderr || 'Git push failed',
      };
    } finally {
      fs.rmSync(tmpIndexDir, { recursive: true, force: true });
    }
  }
}
