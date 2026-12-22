#!/usr/bin/env node
// Builds the self-contained roadmap provider as one universal, ad hoc signed macOS binary.
// Usage: node native/build.mts --identity <identity.json> --out <new directory>

import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { DISPOSABLE_WORKSPACES, type DisposableWorkspace } from './disposable-workspaces.mts';
import { projectRoadmap, type ProviderIdentity } from './reference-provider.mts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SWIFT_VERSION = '6.4.2';
const SIGNING_ID = 'ai.helms.northstar.provider';
const PROPOSAL_FIELDS: readonly string[] = ['id', 'action', 'title', 'tier', 'status', 'horizon', 'depends_on', 'votes'];
const PROPOSAL_ACTIONS: readonly unknown[] = ['update', 'defer', 'promote'];
const run = promisify(execFile);

export interface NativeBuildOptions {
  readonly identity: ProviderIdentity;
  /** Created by the build. It must not exist yet. */
  readonly outDir: string;
}

/** Explains why this machine cannot make the pinned build, or returns null when it can. */
export function nativeToolchainProblem(): string | null {
  if (process.platform !== 'darwin') return 'The native provider builds only on macOS.';
  const { stdout } = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
  const found = /Apple Swift version (\S+)/.exec(stdout ?? '')?.[1];
  return found === SWIFT_VERSION ? null : `The native provider needs Apple Swift ${SWIFT_VERSION}. Found ${found ?? 'none'}.`;
}

function requireToolchain(): void {
  const problem = nativeToolchainProblem();
  if (problem) throw new Error(problem);
}

/** The Swift rules cover only these proposals, so stop before shipping data they would treat differently. */
function checkWorkspace(name: string, { registry, proposals }: DisposableWorkspace): void {
  for (const proposal of proposals) {
    const unsupported = Object.keys(proposal).find((field) => !PROPOSAL_FIELDS.includes(field));
    if (unsupported || !PROPOSAL_ACTIONS.includes(proposal.action) || proposal.status === 'shipped' ||
      !registry.steps.some((step) => step.id === proposal.id)) {
      throw new Error(`${name}: the Swift rules do not support the proposal for ${proposal.id ?? 'a new step'}.`);
    }
  }
  if (!projectRoadmap(registry, proposals).ok) throw new Error(`${name}: the disposable roadmap is invalid.`);
}

function parseIdentity(text: string): ProviderIdentity {
  const value = JSON.parse(text) as Partial<ProviderIdentity> | null;
  const offers = value?.offers;
  if (typeof value?.pluginID !== 'string' || typeof value.version !== 'string' || !Array.isArray(offers) || offers.length === 0 ||
    !offers.every((offer) => typeof offer?.id === 'string' && typeof offer.contract === 'string' &&
      typeof offer.contractVersion === 'string' && Array.isArray(offer.operations))) {
    throw new Error('The identity file needs pluginID, version and at least one complete offer.');
  }
  return { pluginID: value.pluginID, version: value.version, offers };
}

function swiftString(name: string, value: object): string {
  const json = JSON.stringify(value);
  if (json.includes('"##') || json.includes('\\##')) throw new Error(`${name} cannot be embedded safely.`);
  return `let ${name} = ##"${json}"##\n`;
}

async function compile(arch: string, sources: readonly string[], cwd: string, output: string): Promise<void> {
  await run('swiftc', [
    '-swift-version', '6', '-strict-concurrency=complete', '-warnings-as-errors', '-Osize', '-whole-module-optimization',
    '-target', `${arch}-apple-macosx14.0`, '-module-name', 'NorthstarProvider', '-file-prefix-map', `${cwd}=.`,
    '-Xlinker', '-dead_strip', '-Xlinker', '-reproducible', '-Xlinker', '-no_adhoc_codesign', ...sources, '-o', output,
  ], { cwd });
}

export async function buildNativeProvider({ identity, outDir }: NativeBuildOptions): Promise<string> {
  requireToolchain();
  for (const [name, workspace] of Object.entries(DISPOSABLE_WORKSPACES)) checkWorkspace(name, workspace);
  if (fs.existsSync(outDir)) throw new Error(`${outDir} already exists.`);
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-provider-')));
  try {
    const sources = ['Engine.swift', 'Provider.swift', 'main.swift'];
    for (const file of sources) fs.copyFileSync(path.join(HERE, file), path.join(work, file));
    fs.writeFileSync(path.join(work, 'Embedded.swift'),
      swiftString('embeddedIdentity', identity) + swiftString('embeddedWorkspaces', DISPOSABLE_WORKSPACES));
    await Promise.all(['arm64', 'x86_64'].map(async (arch) => {
      fs.mkdirSync(path.join(work, arch));
      await compile(arch, [...sources, 'Embedded.swift'], work, `${arch}/Provider`);
      await run('strip', ['-S', '-x', `${arch}/Provider`], { cwd: work });
    }));
    await run('lipo', ['-create', 'arm64/Provider', 'x86_64/Provider', '-output', 'Provider'], { cwd: work });
    await run('codesign', ['--force', '--sign', '-', '--timestamp=none', '--identifier', SIGNING_ID, 'Provider'], { cwd: work });
    fs.mkdirSync(outDir, { recursive: true });
    fs.copyFileSync(path.join(work, 'Provider'), path.join(outDir, 'Provider'));
    return path.join(outDir, 'Provider');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Builds the test tool that applies the Swift rules to any roadmap. It is never shipped. */
export async function buildParityTool(outDir: string): Promise<string> {
  requireToolchain();
  fs.mkdirSync(outDir, { recursive: true });
  const output = path.join(outDir, 'parity');
  await compile('arm64', [path.join(HERE, 'Engine.swift'), path.join(HERE, 'parity', 'main.swift')], outDir, output);
  await run('codesign', ['--force', '--sign', '-', output]);
  return output;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { identity: { type: 'string' }, out: { type: 'string' } } });
  if (!values.identity || !values.out) throw new Error('Usage: node native/build.mts --identity <identity.json> --out <new directory>');
  const identity = parseIdentity(fs.readFileSync(values.identity, 'utf8'));
  console.log(await buildNativeProvider({ identity, outDir: path.resolve(values.out) }));
}
