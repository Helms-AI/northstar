#!/usr/bin/env node
// Builds the self-contained roadmap provider as one universal, ad hoc signed macOS binary.
// It embeds the engine's own modules, with only their types removed, and QuickJS to run them.
// Usage: node native/build.mts --identity <identity.json> --out <new directory>

import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import type { ProviderIdentity } from './roadmap-provider.mts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const QUICKJS = path.join(HERE, 'vendor', 'quickjs');
const SWIFT_VERSION = '6.4.2';
const SIGNING_ID = 'ai.helms.northstar.provider';
const run = promisify(execFile);

/**
 * QuickJS-ng 0.18.0, commit d7215b0ad3fc2c562e8317fd9bca058fd4863804.
 * The C files come from the release asset quickjs-amalgam.zip, SHA-256
 * 6c05066a6b62b483e2ba0f83d7a16688c6958182b214bfd693529434cef84a9e.
 */
export const QUICKJS_FILES: Readonly<Record<string, string>> = {
  'quickjs-amalgam.c': 'c58c7ee45ac100e89add606aa5a35ddd7648d8252835c5389b9439c9c9fcfc24',
  'quickjs.h': '6d3879c856551653a1c64fabe52d6d07dc84e97bac3df45848df626702fc30de',
  LICENSE: '96f73f9d2a16c21a36b418f06073be26e7d6d5e7c1bc99756b21a4f2c74ef171',
};

export type NativeArch = 'arm64' | 'x86_64';

export interface NativeBuildOptions {
  readonly identity: ProviderIdentity;
  /** Created by the build. It must not exist yet. */
  readonly outDir: string;
}

export interface EngineBinaryOptions {
  /** Repository path of the module that exports `answer(input, config)`. */
  readonly entry: string;
  readonly config: string;
  readonly archs: readonly NativeArch[];
  readonly output: string;
}

interface EngineModule {
  readonly name: string;
  readonly source: string;
}

/** Explains why this machine cannot make the pinned build, or returns null when it can. */
export function nativeToolchainProblem(): string | null {
  if (process.platform !== 'darwin') return 'The native provider builds only on macOS.';
  const { stdout } = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
  const found = /Apple Swift version (\S+)/.exec(stdout ?? '')?.[1];
  return found === SWIFT_VERSION ? null : `The native provider needs Apple Swift ${SWIFT_VERSION}. Found ${found ?? 'none'}.`;
}

export function verifyQuickJS(directory: string = QUICKJS): void {
  for (const [name, expected] of Object.entries(QUICKJS_FILES)) {
    const actual = createHash('sha256').update(fs.readFileSync(path.join(directory, name))).digest('hex');
    if (actual !== expected) throw new Error(`${name} does not match the pinned QuickJS release.`);
  }
}

/** Collects a module and everything it imports. Only the TypeScript types are removed. */
function collectModules(entry: string): readonly EngineModule[] {
  const modules = new Map<string, EngineModule>();
  const visit = (name: string): void => {
    if (modules.has(name)) return;
    const source = stripTypeScriptTypes(fs.readFileSync(path.join(ROOT, name), 'utf8'));
    modules.set(name, { name, source });
    for (const [, specifier = ''] of source.matchAll(/^(?:import |(?:import|export|\}).* from )'([^'\n]+)';/gm)) {
      if (!specifier.startsWith('.')) throw new Error(`${name} imports ${specifier}, which cannot be embedded.`);
      visit(path.posix.join(path.posix.dirname(name), specifier));
    }
  };
  visit(entry);
  return [...modules.values()];
}

function cBytes(text: string): string {
  return `{${[...Buffer.from(text), 0].map((byte) => (byte > 127 ? byte - 256 : byte)).join(',')}}`;
}

function embeddedHeader(entry: string, config: string): string {
  const modules = collectModules(entry);
  return [
    ...modules.map(({ source }, index) => `static const char module_${index}[] = ${cBytes(source)};`),
    'static const EmbeddedModule embedded_modules[] = {',
    ...modules.map(({ name }, index) => `  {${JSON.stringify(name)}, module_${index}, sizeof(module_${index}) - 1},`),
    '};',
    `static const char embedded_entry[] = ${JSON.stringify(entry)};`,
    `static const char embedded_config[] = ${cBytes(config)};`,
    'static const size_t embedded_config_length = sizeof(embedded_config) - 1;',
    '',
  ].join('\n');
}

async function compile(arch: NativeArch, cwd: string): Promise<void> {
  const target = `${arch}-apple-macosx14.0`;
  const clang = ['clang', '-c', '-Os', '-std=c11', '-funsigned-char', '-DNDEBUG', '-DQUICKJS_NG_BUILD', '-fvisibility=hidden',
    '-target', target, `-ffile-prefix-map=${cwd}=.`];
  await Promise.all([
    run('xcrun', [...clang, '-w', 'quickjs-amalgam.c', '-o', `${arch}-quickjs.o`], { cwd }),
    run('xcrun', [...clang, '-Wall', '-Wextra', '-Werror', '-isystem', '.', 'bridge.c', '-o', `${arch}-bridge.o`], { cwd }),
  ]);
  await run('swiftc', [
    '-swift-version', '6', '-strict-concurrency=complete', '-warnings-as-errors', '-Osize', '-whole-module-optimization',
    '-target', target, '-module-name', 'NorthstarProvider', '-file-prefix-map', `${cwd}=.`, '-import-objc-header', 'bridge.h',
    '-Xlinker', '-dead_strip', '-Xlinker', '-reproducible', '-Xlinker', '-no_adhoc_codesign',
    'main.swift', `${arch}-quickjs.o`, `${arch}-bridge.o`, '-o', arch,
  ], { cwd });
  await run('strip', ['-S', '-x', arch], { cwd });
}

/** Builds one signed binary around any engine module. Tests use it with their own entry. */
export async function buildEngineBinary({ entry, config, archs, output }: EngineBinaryOptions): Promise<string> {
  const problem = nativeToolchainProblem();
  if (problem) throw new Error(problem);
  verifyQuickJS();
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-provider-')));
  try {
    for (const file of ['bridge.c', 'bridge.h', 'main.swift']) fs.copyFileSync(path.join(HERE, file), path.join(work, file));
    for (const file of ['quickjs-amalgam.c', 'quickjs.h']) fs.copyFileSync(path.join(QUICKJS, file), path.join(work, file));
    fs.writeFileSync(path.join(work, 'embedded.h'), embeddedHeader(entry, config));
    await Promise.all(archs.map((arch) => compile(arch, work)));
    await run('lipo', ['-create', ...archs, '-output', 'Provider'], { cwd: work });
    await run('codesign', ['--force', '--sign', '-', '--timestamp=none', '--identifier', SIGNING_ID, 'Provider'], { cwd: work });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(path.join(work, 'Provider'), output);
    return output;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export async function buildNativeProvider({ identity, outDir }: NativeBuildOptions): Promise<string> {
  if (fs.existsSync(outDir)) throw new Error(`${outDir} already exists.`);
  return buildEngineBinary({
    entry: 'native/provider-entry.mts', config: JSON.stringify(identity), archs: ['arm64', 'x86_64'], output: path.join(outDir, 'Provider'),
  });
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

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { identity: { type: 'string' }, out: { type: 'string' } } });
  if (!values.identity || !values.out) throw new Error('Usage: node native/build.mts --identity <identity.json> --out <new directory>');
  const identity = parseIdentity(fs.readFileSync(values.identity, 'utf8'));
  console.log(await buildNativeProvider({ identity, outDir: path.resolve(values.out) }));
}
