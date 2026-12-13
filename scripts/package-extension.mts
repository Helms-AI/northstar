#!/usr/bin/env node
// Zero-dependency strict TypeScript packager for the installable `northstar-bridge`
// agent-bus SubprocessExtension GitHub Release artifact.
// Produces:
//   - <outDir>/northstar-bridge-v<version>.tar.gz
//   - <outDir>/extension.json (schema_version: 1, protocol_version: 1, full SHA-256 digests)
//   - <outDir>/checksums.txt (standard sha256sum format)

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export interface ExtensionReleaseManifest {
  readonly schema_version: 1;
  readonly name: string;
  readonly version: string;
  readonly protocol_version: 1;
  readonly repository: string;
  readonly release_tag: string;
  readonly type: 'subprocess';
  readonly default_mode: 'bridge';
  readonly runtime: {
    readonly command: 'node';
    readonly min_version: string;
    readonly entrypoint: string;
    readonly args: readonly string[];
  };
  readonly capabilities: {
    readonly replicate: boolean;
    readonly ingest: boolean;
    readonly rooms: boolean;
    readonly tap: boolean;
    readonly ui_enhance: boolean;
  };
  readonly default_filters: {
    readonly rooms: readonly string[];
    readonly markers: readonly string[];
  };
  readonly env_vars: readonly string[];
  readonly artifact: {
    readonly filename: string;
    readonly sha256: string;
    readonly entrypoint_sha256: string;
    readonly files_sha256: Readonly<Record<string, string>>;
  };
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function collectRelativeFiles(rootDir: string, relDir: string, extFilter?: string): string[] {
  const full = path.join(rootDir, relDir);
  if (!fs.existsSync(full)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const childRel = path.posix.join(relDir.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRelativeFiles(rootDir, childRel, extFilter));
    } else if (!extFilter || entry.name.endsWith(extFilter)) {
      results.push(childRel);
    }
  }
  return results.sort();
}

export function buildExtensionPackage(options: {
  readonly repoRoot?: string | undefined;
  readonly outDir?: string | undefined;
  readonly version?: string | undefined;
} = {}): {
  readonly ok: true;
  readonly outDir: string;
  readonly archivePath: string;
  readonly manifestPath: string;
  readonly checksumsPath: string;
  readonly manifest: ExtensionReleaseManifest;
} {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : ROOT;
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
  const version = options.version ?? pkg.version;
  const outDir = options.outDir ? path.resolve(options.outDir) : path.join(repoRoot, 'dist', 'extension');
  fs.mkdirSync(outDir, { recursive: true });

  const relFiles = [
    'package.json',
    'LICENSE',
    'scripts/northstar.mts',
    ...collectRelativeFiles(repoRoot, 'lib/core', '.mts'),
    ...collectRelativeFiles(repoRoot, 'lib/runtime', '.mts'),
  ];

  const filesSha256: Record<string, string> = {};
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-ext-pkg-'));

  try {
    for (const rel of relFiles) {
      const src = path.join(repoRoot, rel);
      const dest = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      filesSha256[rel] = sha256File(src);
    }

    const archiveFilename = `northstar-bridge-v${version}.tar.gz`;
    const entrypoint = 'scripts/northstar.mts';
    const entrypointSha = filesSha256[entrypoint];
    if (!entrypointSha) {
      throw new Error(`Missing extension entrypoint ${entrypoint}`);
    }

    // Write embedded extension.json (without self-referential tarball hash) inside the tarball
    const baseManifest = {
      schema_version: 1 as const,
      name: 'northstar-bridge',
      version,
      protocol_version: 1 as const,
      repository: 'Helms-AI/northstar',
      release_tag: `v${version}`,
      type: 'subprocess' as const,
      default_mode: 'bridge' as const,
      runtime: {
        command: 'node' as const,
        min_version: '22.18.0',
        entrypoint,
        args: ['extension', '--spool', 'auto'],
      },
      capabilities: {
        replicate: true,
        ingest: true,
        rooms: true,
        tap: true,
        ui_enhance: false,
      },
      default_filters: {
        rooms: ['roadmap-*'],
        markers: ['NORTHSTAR-EVENT', 'NORTHSTAR-SWARM', 'DECISION'],
      },
      env_vars: ['GH_TOKEN', 'NORTHSTAR_EXTENSION_SPOOL'],
    };

    fs.writeFileSync(
      path.join(stageDir, 'extension.json'),
      `${JSON.stringify({ ...baseManifest, files_sha256: filesSha256 }, null, 2)}\n`,
      'utf8',
    );

    const archivePath = path.join(outDir, archiveFilename);
    execFileSync('tar', ['-czf', archivePath, '-C', stageDir, 'extension.json', 'package.json', 'LICENSE', 'scripts', 'lib'], {
      stdio: 'pipe',
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const archiveSha = sha256File(archivePath);

    const manifest: ExtensionReleaseManifest = {
      ...baseManifest,
      artifact: {
        filename: archiveFilename,
        sha256: archiveSha,
        entrypoint_sha256: entrypointSha,
        files_sha256: filesSha256,
      },
    };

    const manifestPath = path.join(outDir, 'extension.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const manifestSha = sha256File(manifestPath);

    const checksumsPath = path.join(outDir, 'checksums.txt');
    fs.writeFileSync(
      checksumsPath,
      `${archiveSha}  ${archiveFilename}\n${manifestSha}  extension.json\n`,
      'utf8',
    );

    return { ok: true, outDir, archivePath, manifestPath, checksumsPath, manifest };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function parseArgs(argv: readonly string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i] ?? '';
    if (!t.startsWith('--')) continue;
    const key = t.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flags = parseArgs(process.argv.slice(2));
  const result = buildExtensionPackage({
    outDir: typeof flags['out-dir'] === 'string' ? flags['out-dir'] : undefined,
    version: typeof flags.version === 'string' ? flags.version : undefined,
  });
  console.log(
    JSON.stringify(
      {
        ok: result.ok,
        outDir: result.outDir,
        archive: path.basename(result.archivePath),
        sha256: result.manifest.artifact.sha256,
        entrypointSha256: result.manifest.artifact.entrypoint_sha256,
        fileCount: Object.keys(result.manifest.artifact.files_sha256).length,
      },
      null,
      2,
    ),
  );
}
