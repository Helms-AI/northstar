// Zero-dependency Harness SPI v0.2 IoC / DI Port & Container Client for Northstar.
// Consumes `harness-discovery@1`, `agent-messaging@1`, `agent-invocation@0.1`, and `dlp-sanitizer@0.1`
// via 6-tier DI precedence (injected -> env -> workspace -> user-binding -> auto-priority -> fallback)
// without hardcoding any concrete provider plugin.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BuiltinPayloadSanitizerStrategy } from '../core/pipeline.mts';
import {
  CORE_VERSION,
  type AsyncPayloadSanitizerPort,
  type HygieneFinding,
  type MessagingWebhookVerifierStrategy,
  type MessagingWebhookVerifyInput,
  type MessagingWebhookVerifyResult,
  type PayloadSanitizerPort,
  type PayloadScanResult,
} from '../core/types.mts';
import { WebCryptoMessagingWebhookVerifier } from '../core/webhook-router.mts';
import { decodeFanout, decodeSessions, decodeTargets, decodeTurn } from './invocation-codec.mts';

export const SPI_VERSION = '0.2' as const;
export const HARNESS_DISCOVERY_CONTRACT = 'harness-discovery@1' as const;
export const HARNESS_DISCOVERY_RANGE = '^1.0.0' as const;
export const AGENT_MESSAGING_CONTRACT = 'agent-messaging@1' as const;
export const AGENT_MESSAGING_RANGE = '^1.0.0' as const;
export const AGENT_INVOCATION_CONTRACT = 'agent-invocation@0.1' as const;
export const AGENT_INVOCATION_RANGE = '^0.1.0' as const;
export const DLP_SANITIZER_CONTRACT = 'dlp-sanitizer@0.1' as const;
export const DLP_SANITIZER_RANGE = '^0.1.0' as const;
export const CONTEXT_PROVIDER_CONTRACT = 'context-provider@1' as const;
export const CONTEXT_PROVIDER_VERSION = '1.0.0' as const;

const CONTRACT_ID_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export type ResolutionTier = 'injected' | 'env' | 'workspace' | 'user-binding' | 'auto-priority' | 'fallback';
export type SpiTransportKind = 'static' | 'state' | 'exec' | 'ipc' | 'hybrid';

export interface SpiSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly pre: readonly string[];
}

export interface SpiError {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean | undefined;
}

export interface SpiStateConfig {
  readonly registryFile?: string | undefined;
  readonly workspacesDir?: string | undefined;
  readonly harnessesDir?: string | undefined;
  readonly maxStalenessMs?: number | undefined;
  readonly [key: string]: unknown;
}

export interface SpiExecConfig {
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

export interface SpiIpcConfig {
  readonly protocol: 'unix' | 'pipe' | 'http' | 'https' | string;
  readonly socketPath?: string | undefined;
  readonly pipeName?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly tokenFile?: string | undefined;
  readonly tokenEnv?: string | undefined;
  readonly allowRemoteHttps?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface SpiProviderDescriptor {
  readonly spiVersion?: string | undefined;
  readonly contract: string;
  readonly contractVersion?: string | undefined;
  readonly id: string;
  readonly name?: string | undefined;
  readonly version?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly priority?: number | undefined;
  readonly stage?: string | undefined;
  readonly features?: readonly string[] | undefined;
  readonly transport: SpiTransportKind | (string & {});
  readonly static?: Readonly<Record<string, unknown>> | undefined;
  readonly state?: SpiStateConfig | undefined;
  readonly exec?: SpiExecConfig | undefined;
  readonly ipc?: SpiIpcConfig | undefined;
  readonly transports?: {
    readonly static?: Readonly<Record<string, unknown>> | undefined;
    readonly state?: SpiStateConfig | undefined;
    readonly exec?: SpiExecConfig | undefined;
    readonly ipc?: SpiIpcConfig | undefined;
  } | undefined;
  readonly opRouting?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly health?: { readonly mode?: string | undefined; readonly path?: string | undefined } | undefined;
}

export interface SpiProviderEntry {
  readonly contract: string;
  readonly id: string;
  readonly file: string;
  readonly contractVersion: string;
  readonly descriptor: SpiProviderDescriptor;
  readonly permissionsOk: boolean;
  readonly permissionReason?: string | undefined;
}

export interface SpiInjectedProvider {
  readonly id: string;
  readonly contractVersion?: string | undefined;
  readonly features?: readonly string[] | undefined;
  readonly priority?: number | undefined;
  readonly stage?: string | undefined;
  invoke(op: string, params: Readonly<Record<string, unknown>>): Promise<unknown> | unknown;
}

export interface SpiInjectedProviders {
  readonly [contractId: string]: SpiInjectedProvider | readonly SpiInjectedProvider[] | undefined;
}

export interface SpiWireRequest {
  readonly spi: typeof SPI_VERSION;
  readonly id: string;
  readonly contract: string;
  readonly contractVersion?: string | undefined;
  readonly op: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly context: {
    readonly caller: string;
    readonly workspace: string | null;
    readonly traceId: string;
    readonly deadlineMs?: number | undefined;
  };
}

export interface SpiInvokeResult<TResult> {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly contractVersion?: string | undefined;
  readonly tier: ResolutionTier;
  readonly transport?: string | undefined;
  readonly result?: TResult | undefined;
  readonly error?: SpiError | undefined;
}

export interface SpiResolutionOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly contractRange?: string | null | undefined;
  readonly requiredFeatures?: readonly string[] | undefined;
  readonly optionalFeature?: string | undefined;
  readonly injected?: SpiInjectedProviders | undefined;
}

interface UserContractBinding {
  readonly provider?: string | undefined;
  readonly contractRange?: string | undefined;
  readonly order?: readonly string[] | undefined;
  readonly disabled?: readonly string[] | undefined;
}

interface WorkspaceContractBinding {
  readonly preferred?: readonly string[] | undefined;
  readonly provider?: string | undefined;
  readonly contractRange?: string | undefined;
  readonly order?: readonly string[] | undefined;
  readonly disabled?: readonly string[] | undefined;
}

interface ResolvedPlan {
  readonly contract: string;
  readonly tier: ResolutionTier;
  readonly directive: string;
  readonly disabled: boolean;
  readonly absent?: boolean;
  readonly candidates: readonly ResolvedCandidate[];
}

type ResolvedCandidate =
  | { readonly kind: 'injected'; readonly id: string; readonly contractVersion: string; readonly features: readonly string[]; readonly priority: number; readonly provider: SpiInjectedProvider }
  | { readonly kind: 'registry'; readonly id: string; readonly contractVersion: string; readonly features: readonly string[]; readonly priority: number; readonly entry: SpiProviderEntry };

// --- Contract Domain Contracts (Strict Named Types) ---

export interface DiscoveredHarnessRecord {
  readonly id: string;
  readonly detected: boolean;
  readonly configDir: string | null;
  readonly adapter: string | null;
  readonly version: string | null;
  readonly binaryVersion: string | null;
  readonly metadata: Readonly<Record<string, unknown>> | null;
}

export interface HarnessDiscoveryDetectResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly transport: string;
  readonly detectedIds: readonly string[];
  readonly harnesses: Readonly<Record<string, DiscoveredHarnessRecord>>;
  readonly updatedAt: string | null;
}

export interface HarnessDiscoveryHomesResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly homes: Readonly<Record<string, string>>;
}

export interface HarnessDiscoveryPort {
  detectFast(options?: { readonly scope?: 'global' | 'project' | undefined; readonly repoRoot?: string | null | undefined }): HarnessDiscoveryDetectResult;
  detect(options?: { readonly scope?: 'global' | 'project' | undefined; readonly repoRoot?: string | null | undefined }): Promise<HarnessDiscoveryDetectResult>;
  resolveHomes(): Promise<HarnessDiscoveryHomesResult>;
}

export interface AgentMessagingStatusResult {
  readonly ok: boolean;
  readonly available: boolean;
  readonly connected: boolean;
  readonly identity: string | null;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly transport: string;
}

export interface AgentMessagingSendParams {
  readonly to: string;
  readonly room?: string | null | undefined;
  readonly body: string;
  readonly correlationId?: string | null | undefined;
}

export interface AgentMessagingSendResult {
  readonly ok: boolean;
  readonly delivered: boolean;
  readonly messageId: string | null;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly fallback: boolean;
  readonly error?: string | undefined;
}

export interface AgentMessagingRoomRecord {
  readonly id: string;
  readonly name: string | null;
  readonly topic: string | null;
  readonly memberCount: number | null;
  readonly members: readonly string[];
  readonly createdAt: string | null;
}

export interface AgentMessagingRoomsResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly rooms: readonly AgentMessagingRoomRecord[];
}

export interface AgentMessagingPeerRecord {
  readonly id: string;
  readonly name: string | null;
  readonly harness: string | null;
  readonly status: 'online' | 'idle' | 'offline' | 'unknown';
  readonly rooms: readonly string[];
  readonly lastSeenAt: string | null;
}

export interface AgentMessagingPeersResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly peers: readonly AgentMessagingPeerRecord[];
}

export interface AgentMessagingPort {
  status(): Promise<AgentMessagingStatusResult>;
  send(params: AgentMessagingSendParams): Promise<AgentMessagingSendResult>;
  rooms(options?: { readonly includeArchived?: boolean | undefined; readonly limit?: number | undefined }): Promise<AgentMessagingRoomsResult>;
  peers(options?: { readonly room?: string | null | undefined; readonly status?: 'online' | 'idle' | 'offline' | 'all' | undefined; readonly limit?: number | undefined }): Promise<AgentMessagingPeersResult>;
  verifyWebhook(input: MessagingWebhookVerifyInput): Promise<MessagingWebhookVerifyResult>;
}

export interface AgentInvocationTarget {
  readonly id: string;
  readonly harness: string | null;
  readonly status: 'ready' | 'unavailable' | 'degraded' | 'unknown';
  readonly available: boolean;
  readonly name: string | null;
  readonly model: string | null;
  readonly version: string | null;
  readonly transport: string | null;
}

export interface AgentInvocationListTargetsParams {
  readonly harness?: string | null | undefined;
  readonly includeUnavailable?: boolean | undefined;
}

export interface AgentInvocationListTargetsResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly defaultTarget: string | null;
  readonly targets: readonly AgentInvocationTarget[];
  readonly error?: string;
}

export interface AgentInvocationTurnParams {
  readonly target: string;
  /** Local binding check, never sent to the provider. */
  readonly expectedProvider?: string | undefined;
  readonly model?: string | null | undefined;
  readonly prompt: string;
  readonly sessionId?: string | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly readOnly?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AgentInvocationTurnResult {
  readonly ok: boolean;
  readonly target: string;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly sessionId: string | null;
  readonly output: string;
  readonly model?: string | null;
  readonly durationMs?: number | null;
  readonly exitCode?: number | null;
  readonly truncated?: boolean;
  readonly fallback: boolean;
  readonly error?: string | undefined;
}

export interface AgentInvocationFanoutParams {
  readonly targets: readonly string[];
  readonly maxConcurrency?: number | undefined;
  readonly prompt: string;
  readonly cwd?: string | null | undefined;
  readonly readOnly?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AgentInvocationFanoutResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly results: readonly AgentInvocationTurnResult[];
  readonly fallback: boolean;
  readonly error?: string;
  readonly durationMs?: number | null;
}

export interface AgentInvocationSessionRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly target: string;
  readonly harness: string | null;
  readonly status: string;
  readonly updatedAt: string | null;
}

export interface AgentInvocationListSessionsParams {
  readonly target?: string | null | undefined;
  readonly status?: 'active' | 'idle' | 'completed' | 'failed' | 'unknown' | undefined;
  readonly limit?: number | undefined;
}

export interface AgentInvocationListSessionsResult {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly tier: ResolutionTier;
  readonly sessions: readonly AgentInvocationSessionRecord[];
  readonly error?: string;
}

export interface AgentInvocationPort {
  listTargets(options?: AgentInvocationListTargetsParams): Promise<AgentInvocationListTargetsResult>;
  invokeTurn(params: AgentInvocationTurnParams): Promise<AgentInvocationTurnResult>;
  fanout(params: AgentInvocationFanoutParams): Promise<AgentInvocationFanoutResult>;
  listSessions(options?: AgentInvocationListSessionsParams): Promise<AgentInvocationListSessionsResult>;
}

export interface DlpRedactResult {
  readonly ok: boolean;
  readonly redacted: boolean;
  readonly payload: Readonly<Record<string, string>>;
  readonly findings: readonly HygieneFinding[];
  readonly provider: string | null;
  readonly failClosed: boolean;
}

// --- Low-Level SPI Helpers ---

export function resolveSpiHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HARNESS_SPI_HOME && String(env.HARNESS_SPI_HOME).trim()) {
    return path.resolve(String(env.HARNESS_SPI_HOME).trim());
  }
  if (env.XDG_CONFIG_HOME && String(env.XDG_CONFIG_HOME).trim()) {
    return path.resolve(String(env.XDG_CONFIG_HOME).trim(), 'harness-spi');
  }
  const home = path.resolve(env.HOME || env.USERPROFILE || os.homedir());
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.resolve(env.LOCALAPPDATA, 'harness-spi');
  }
  return path.join(home, '.config', 'harness-spi');
}

export function contractSlug(contractId: string): string {
  if (!CONTRACT_ID_RE.test(contractId)) {
    throw new Error(`Invalid SPI contract ID: "${contractId}"`);
  }
  return contractId.replace(/\//g, '__');
}

export function contractToEnvVar(contractId: string): string {
  const at = contractId.lastIndexOf('@');
  const base = at === -1 ? contractId : contractId.slice(0, at);
  const epoch = at === -1 ? '1' : contractId.slice(at + 1).replace(/\./g, '_');
  const norm = base.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HARNESS_SPI_BIND_${norm}_V${epoch}`;
}

export function expandTilde(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = path.resolve(env.HOME || env.USERPROFILE || os.homedir());
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(home, value.slice(2));
  return value;
}

export function deepExpandTilde<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === 'string') return expandTilde(value, env) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => deepExpandTilde(item, env)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepExpandTilde(v, env);
    }
    return out as T;
  }
  return value;
}

function parseSemver(v: unknown): SpiSemver | null {
  const m = String(v ?? '').trim().match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

function compareSemver(a: SpiSemver, b: SpiSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const ai = a.pre[i];
    const bi = b.pre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const an = /^\d+$/.test(ai);
    const bn = /^\d+$/.test(bi);
    if (an && bn) return Number(ai) - Number(bi);
    if (an) return -1;
    if (bn) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

function defaultVersionForContract(contractId: string): string {
  const at = contractId.lastIndexOf('@');
  const epoch = at === -1 ? '1' : contractId.slice(at + 1);
  return epoch.startsWith('0.') ? `${epoch}.0` : `${epoch}.0.0`;
}

function matchesEpoch(contractId: string, sv: SpiSemver): boolean {
  const at = contractId.lastIndexOf('@');
  const epoch = at === -1 ? '1' : contractId.slice(at + 1);
  if (epoch.startsWith('0.')) {
    return sv.major === 0 && sv.minor === Number(epoch.slice(2));
  }
  return sv.major === Number(epoch);
}

export function satisfiesSemver(version: string | SpiSemver, range?: string | null): boolean {
  if (!range || range === '*') return true;
  const sv = typeof version === 'string' ? parseSemver(version) : version;
  if (!sv) return false;
  for (const branch of String(range).split('||')) {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let ok = true;
    let preMatch = false;
    for (const tok of tokens) {
      if (tok === '*' || tok === 'x' || tok === 'X') continue;
      const m = tok.match(/^(<=|>=|<|>|=|\^|~)?(.+)$/);
      if (!m) {
        ok = false;
        break;
      }
      const op = m[1] || '=';
      const tv = parseSemver(m[2]);
      if (!tv) {
        ok = false;
        break;
      }
      if (tv.pre.length > 0 && tv.major === sv.major && tv.minor === sv.minor && tv.patch === sv.patch) {
        preMatch = true;
      }
      if (op === '^') {
        const upper: SpiSemver =
          tv.major > 0
            ? { major: tv.major + 1, minor: 0, patch: 0, pre: [] }
            : tv.minor > 0
              ? { major: 0, minor: tv.minor + 1, patch: 0, pre: [] }
              : { major: 0, minor: 0, patch: tv.patch + 1, pre: [] };
        if (compareSemver(sv, tv) < 0 || compareSemver(sv, upper) >= 0) ok = false;
      } else if (op === '~') {
        const upper: SpiSemver = { major: tv.major, minor: tv.minor + 1, patch: 0, pre: [] };
        if (compareSemver(sv, tv) < 0 || compareSemver(sv, upper) >= 0) ok = false;
      } else {
        const cmp = compareSemver(sv, tv);
        if (
          (op === '=' && cmp !== 0) ||
          (op === '>' && cmp <= 0) ||
          (op === '>=' && cmp < 0) ||
          (op === '<' && cmp >= 0) ||
          (op === '<=' && cmp > 0)
        ) {
          ok = false;
        }
      }
      if (!ok) break;
    }
    if (ok && (sv.pre.length === 0 || preMatch)) return true;
  }
  return false;
}

function readJsonSafe<T>(filePath: string | null | undefined): T | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function checkDescriptorPermissions(filePath: string): { readonly ok: boolean; readonly reason?: string | undefined } {
  if (process.platform === 'win32') return { ok: true };
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) return { ok: false, reason: 'invalid-permissions: symlink rejected' };
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      return { ok: false, reason: 'invalid-permissions: uid mismatch' };
    }
    if ((st.mode & 0o022) !== 0) return { ok: false, reason: 'invalid-permissions: group/world writable' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function listSpiProviders(contractId: string, env: NodeJS.ProcessEnv = process.env): SpiProviderEntry[] {
  const dir = path.join(resolveSpiHome(env), 'contracts', contractSlug(contractId), 'providers');
  if (!fs.existsSync(dir)) return [];
  const entries: SpiProviderEntry[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const file = path.join(dir, ent.name);
    const descriptor = readJsonSafe<SpiProviderDescriptor>(file);
    if (!descriptor || typeof descriptor !== 'object' || typeof descriptor.id !== 'string' || !descriptor.id.trim() ||
        descriptor.contract !== contractId || (descriptor.features !== undefined && !Array.isArray(descriptor.features))) continue;
    const contractVersion = descriptor.contractVersion
      ? String(descriptor.contractVersion).trim()
      : defaultVersionForContract(contractId);
    const perm = checkDescriptorPermissions(file);
    entries.push({
      contract: contractId,
      id: descriptor.id,
      file,
      contractVersion,
      descriptor,
      permissionsOk: perm.ok,
      permissionReason: perm.reason,
    });
  }
  return entries;
}

function asRecord(val: unknown): Readonly<Record<string, unknown>> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Readonly<Record<string, unknown>>) : {};
}

function getTransportConfig<TConfig>(desc: SpiProviderDescriptor, kind: 'static' | 'state' | 'exec' | 'ipc'): TConfig | null {
  const direct = (desc as unknown as Readonly<Record<string, unknown>>)[kind];
  if (desc.transport === kind && direct !== undefined) {
    return direct as TConfig;
  }
  const hybrid = desc.transports?.[kind];
  return hybrid !== undefined ? (hybrid as TConfig) : null;
}

function resolveCandidates(
  contractId: string,
  cardinality: 'singleton' | 'pipeline',
  options: SpiResolutionOptions = {},
): ResolvedPlan {
  const env = options.env ?? process.env;
  const injectedRaw = options.injected?.[contractId];
  const userBindingsFile = readJsonSafe<{ readonly contracts?: Readonly<Record<string, UserContractBinding>> }>(
    path.join(resolveSpiHome(env), 'bindings.json'),
  );
  const wsBindingsFile = options.workspaceRoot
    ? readJsonSafe<{ readonly bindings?: Readonly<Record<string, WorkspaceContractBinding>> }>(
        path.join(path.resolve(options.workspaceRoot), '.harness-spi.json'),
      )
    : null;
  const userBind = userBindingsFile?.contracts?.[contractId] ?? null;
  const wsBind = wsBindingsFile?.bindings?.[contractId] ?? null;
  const activeRanges = [options.contractRange, wsBind?.contractRange, userBind?.contractRange].filter(
    (r): r is string => Boolean(r),
  );

  // Tier 1: Programmatic constructor / DI injection
  if (injectedRaw) {
    const list = Array.isArray(injectedRaw) ? injectedRaw : [injectedRaw];
    const selected: ResolvedCandidate[] = [];
    for (const provider of list) {
      const ver = provider.contractVersion ?? defaultVersionForContract(contractId);
      const parsed = parseSemver(ver);
      if (!parsed || !matchesEpoch(contractId, parsed)) continue;
      if (activeRanges.some((r) => !satisfiesSemver(parsed, r))) continue;
      if (options.requiredFeatures?.some((f) => provider.features && !provider.features.includes(f))) continue;
      if (options.optionalFeature && provider.features && !provider.features.includes(options.optionalFeature)) continue;
      selected.push({
        kind: 'injected',
        id: provider.id,
        contractVersion: ver,
        features: provider.features ?? [],
        priority: provider.priority ?? 1000,
        provider,
      });
    }
    return {
      contract: contractId,
      tier: 'injected',
      directive: selected.map((c) => c.id).join(',') || 'none',
      disabled: false,
      candidates: cardinality === 'singleton' ? selected.slice(0, 1) : selected,
    };
  }

  const envVar = contractToEnvVar(contractId);
  const envVal = env[envVar] ? String(env[envVar]).trim() : null;
  if (envVal === 'disabled' || wsBind?.provider === 'disabled' || userBind?.provider === 'disabled') {
    const tier: ResolutionTier = envVal === 'disabled' ? 'env' : wsBind?.provider === 'disabled' ? 'workspace' : 'user-binding';
    return { contract: contractId, tier, directive: 'disabled', disabled: true, candidates: [] };
  }
  if (envVal === 'builtin' || wsBind?.provider === 'builtin' || userBind?.provider === 'builtin') {
    const tier: ResolutionTier = envVal === 'builtin' ? 'env' : wsBind?.provider === 'builtin' ? 'workspace' : 'user-binding';
    return { contract: contractId, tier, directive: 'builtin', disabled: false, candidates: [] };
  }

  const disabledSet = new Set<string>([...(userBind?.disabled ?? []), ...(wsBind?.disabled ?? [])]);
  const entries = listSpiProviders(contractId, env);
  const eligible: ResolvedCandidate[] = [];

  for (const entry of entries) {
    const desc = entry.descriptor;
    const parsed = parseSemver(entry.contractVersion);
    if (!parsed || !matchesEpoch(contractId, parsed)) continue;
    if (desc.enabled === false || disabledSet.has(entry.id)) continue;
    if (activeRanges.some((r) => !satisfiesSemver(parsed, r))) continue;

    const needsStrictPerms = desc.transport === 'exec' || desc.transport === 'ipc' || desc.transport === 'hybrid';
    if (needsStrictPerms && !entry.permissionsOk) continue;

    const features = desc.features ?? [];
    if (options.requiredFeatures?.some((f) => !features.includes(f))) continue;
    if (options.optionalFeature && !features.includes(options.optionalFeature)) continue;

    if (desc.health?.mode === 'file-exists' && desc.health.path) {
      if (!fs.existsSync(expandTilde(desc.health.path, env))) continue;
    }

    eligible.push({
      kind: 'registry',
      id: entry.id,
      contractVersion: entry.contractVersion,
      features,
      priority: Number(desc.priority ?? 0),
      entry,
    });
  }

  eligible.sort((a, b) => {
    const p = b.priority - a.priority;
    if (p !== 0) return p;
    const av = parseSemver(a.contractVersion);
    const bv = parseSemver(b.contractVersion);
    if (av && bv) {
      const vc = compareSemver(bv, av);
      if (vc !== 0) return vc;
    }
    return a.id.localeCompare(b.id);
  });

  if (cardinality === 'singleton') {
    if (envVal) {
      const hit = eligible.find((c) => c.id === envVal);
      if (hit) return { contract: contractId, tier: 'env', directive: envVal, disabled: false, candidates: [hit] };
      if (contractId === AGENT_INVOCATION_CONTRACT) {
        return { contract: contractId, tier: 'env', directive: envVal, disabled: false, candidates: [] };
      }
    }
    if (wsBind) {
      const pref = wsBind.preferred ?? (wsBind.provider ? [wsBind.provider] : []);
      for (const id of pref) {
        const hit = eligible.find((c) => c.id === id);
        if (hit) return { contract: contractId, tier: 'workspace', directive: id, disabled: false, candidates: [hit] };
      }
      if (contractId === AGENT_INVOCATION_CONTRACT && wsBind.provider) {
        return { contract: contractId, tier: 'workspace', directive: wsBind.provider, disabled: false, candidates: [] };
      }
    }
    if (userBind?.provider) {
      const hit = eligible.find((c) => c.id === userBind.provider);
      if (hit) return { contract: contractId, tier: 'user-binding', directive: userBind.provider, disabled: false, candidates: [hit] };
      if (contractId === AGENT_INVOCATION_CONTRACT) {
        return { contract: contractId, tier: 'user-binding', directive: userBind.provider, disabled: false, candidates: [] };
      }
    }
    const selected = contractId === AGENT_INVOCATION_CONTRACT
      ? eligible.find(candidate => candidate.id === 'harness-router') ?? eligible[0] : eligible[0];
    if (selected) {
      return { contract: contractId, tier: 'auto-priority', directive: selected.id, disabled: false, candidates: [selected] };
    }
    // A disabled, malformed or incompatible descriptor is not an absent provider.
    const directory = path.join(resolveSpiHome(env), 'contracts', contractSlug(contractId), 'providers');
    const absent = contractId === AGENT_INVOCATION_CONTRACT && !wsBind?.preferred?.length &&
      !entries.length && (!fs.existsSync(directory) || !fs.readdirSync(directory).some(file => file.endsWith('.json')));
    return { contract: contractId, tier: 'fallback', directive: 'builtin', disabled: false, candidates: [], absent };
  }

  const explicitOrder = envVal
    ? envVal.split(',').map((s) => s.trim()).filter(Boolean)
    : wsBind?.order && wsBind.order.length > 0
      ? wsBind.order
      : userBind?.order && userBind.order.length > 0
        ? userBind.order
        : null;

  if (explicitOrder) {
    const tier: ResolutionTier = envVal ? 'env' : wsBind?.order?.length ? 'workspace' : 'user-binding';
    const byId = new Map(eligible.map((c) => [c.id, c]));
    const pinned = explicitOrder.map((id) => byId.get(id)).filter((c): c is ResolvedCandidate => Boolean(c));
    const pinnedIds = new Set(pinned.map((c) => c.id));
    const rest = eligible.filter((c) => !pinnedIds.has(c.id));
    const ordered = [...pinned, ...rest];
    return {
      contract: contractId,
      tier: ordered.length > 0 ? tier : 'fallback',
      directive: ordered.map((c) => c.id).join(',') || 'builtin',
      disabled: false,
      candidates: ordered,
    };
  }

  return {
    contract: contractId,
    tier: eligible.length > 0 ? 'auto-priority' : 'fallback',
    directive: eligible.map((c) => c.id).join(',') || 'builtin',
    disabled: false,
    candidates: eligible,
  };
}

function buildWireRequest(
  contractId: string,
  contractVersion: string,
  op: string,
  params: Readonly<Record<string, unknown>>,
  workspaceRoot: string | null,
  deadlineMs: number,
): SpiWireRequest {
  return {
    spi: SPI_VERSION,
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    contract: contractId,
    contractVersion,
    op,
    params,
    context: {
      caller: `northstar@${CORE_VERSION}`,
      workspace: workspaceRoot ? path.resolve(workspaceRoot) : null,
      traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
      deadlineMs,
    },
  };
}

function invokeStateSync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
): { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined } {
  const cfg = getTransportConfig<SpiStateConfig>(entry.descriptor, 'state');
  if (!cfg?.registryFile) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: 'State transport missing registryFile' } };
  }
  const regPath = expandTilde(cfg.registryFile, env);
  const reg = readJsonSafe<Readonly<Record<string, unknown>>>(regPath);
  if (!reg) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: `State file missing: ${regPath}` } };
  }
  if (entry.contract === HARNESS_DISCOVERY_CONTRACT) {
    const harnesses = deepExpandTilde(asRecord(reg.harnesses), env);
    if (op === 'detect') {
      const detected = new Set<string>(Array.isArray(reg.detectedIds) ? reg.detectedIds.map(String) : []);
      const repoRoot = typeof params.repoRoot === 'string' ? params.repoRoot : null;
      if (params.scope === 'project' && repoRoot && cfg.workspacesDir) {
        const hash = crypto.createHash('sha256').update(path.resolve(repoRoot), 'utf8').digest('hex').slice(0, 12);
        const ws = readJsonSafe<{ readonly detectedIds?: readonly string[]; readonly harnesses?: Readonly<Record<string, unknown>> }>(
          path.join(expandTilde(cfg.workspacesDir, env), `${hash}.json`),
        );
        if (ws && Array.isArray(ws.detectedIds)) {
          for (const id of ws.detectedIds) detected.add(String(id));
          if (ws.harnesses) {
            const merged = { ...harnesses } as Record<string, unknown>;
            for (const [k, v] of Object.entries(ws.harnesses)) {
              merged[k] = { ...asRecord(merged[k]), ...deepExpandTilde(asRecord(v), env) };
            }
            return {
              ok: true,
              result: {
                detectedIds: [...detected],
                harnesses: merged,
                updatedAt: typeof reg.updatedAt === 'string' ? reg.updatedAt : null,
              } as TResult,
            };
          }
        }
      }
      return {
        ok: true,
        result: {
          detectedIds: [...detected],
          harnesses,
          updatedAt: typeof reg.updatedAt === 'string' ? reg.updatedAt : null,
        } as TResult,
      };
    }
    if (op === 'resolve-homes') {
      const homes: Record<string, string> = {};
      for (const [id, rec] of Object.entries(harnesses)) {
        const dir = asRecord(rec).configDir;
        if (typeof dir === 'string') homes[id] = dir;
      }
      return {
        ok: true,
        result: { homes, updatedAt: typeof reg.updatedAt === 'string' ? reg.updatedAt : null } as TResult,
      };
    }
  }
  if (Object.prototype.hasOwnProperty.call(reg, op)) {
    return { ok: true, result: deepExpandTilde(reg[op], env) as TResult };
  }
  return { ok: false, error: { code: 'UNSUPPORTED_OP', message: `State transport has no op "${op}"` } };
}

function invokeStaticSync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  env: NodeJS.ProcessEnv,
): { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined } {
  const cfg = getTransportConfig<Readonly<Record<string, unknown>>>(entry.descriptor, 'static');
  if (!cfg) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: 'Static transport not configured' } };
  }
  const expanded = deepExpandTilde(cfg, env);
  if (Object.prototype.hasOwnProperty.call(expanded, op)) {
    return { ok: true, result: expanded[op] as TResult };
  }
  if (entry.contract === HARNESS_DISCOVERY_CONTRACT && op === 'resolve-homes') {
    const detectBlock = asRecord(expanded.detect);
    const harnesses = asRecord(detectBlock.harnesses);
    const homes: Record<string, string> = {};
    for (const [k, v] of Object.entries(harnesses)) {
      const dir = asRecord(v).configDir;
      if (typeof dir === 'string') homes[k] = dir;
    }
    return { ok: true, result: { homes, updatedAt: typeof detectBlock.updatedAt === 'string' ? detectBlock.updatedAt : null } as TResult };
  }
  return { ok: false, error: { code: 'UNSUPPORTED_OP', message: `Static provider "${entry.id}" has no entry for op "${op}"` } };
}

function parseWireResponse<TResult>(
  stdout: string,
  providerId: string,
  code: number | null,
  stderr: string,
  request?: SpiWireRequest,
): { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined } {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'INTERNAL',
        message: `Provider "${providerId}" exited (${String(code)}) with empty stdout${stderr ? `: ${stderr.trim()}` : ''}`,
      },
    };
  }
  let parsed: Readonly<Record<string, unknown>>;
  try {
    const lines = trimmed.split('\n').filter(Boolean);
    parsed = asRecord(JSON.parse(lines[lines.length - 1] ?? ''));
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_MISMATCH',
        message: `Invalid JSON response from "${providerId}": ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
  if (request?.contract === AGENT_INVOCATION_CONTRACT &&
      (parsed.spi !== SPI_VERSION || parsed.id !== request.id || parsed.provider !== providerId ||
      (parsed.ok === true && (parsed.error != null || !('result' in parsed))))) {
    return { ok: false, error: { code: 'SCHEMA_MISMATCH', message: 'Uncorrelated invocation response' } };
  }
  if (parsed.ok === false) {
    const e = asRecord(parsed.error);
    return {
      ok: false,
      error: {
        code: typeof e.code === 'string' ? e.code : 'INTERNAL',
        message: typeof e.message === 'string' ? e.message : 'Provider returned ok:false',
      },
    };
  }
  if (parsed.ok !== true) {
    return { ok: false, error: { code: 'SCHEMA_MISMATCH', message: 'Response envelope missing boolean "ok"' } };
  }
  return { ok: true, result: parsed.result as TResult };
}

function invokeExecSync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
  workspaceRoot: string | null,
): { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined } {
  const cfg = getTransportConfig<SpiExecConfig>(entry.descriptor, 'exec');
  if (!cfg?.command) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: 'Exec transport not configured' } };
  }
  const timeoutMs = Math.max(100, Number(cfg.timeoutMs) || 3000);
  const req = buildWireRequest(entry.contract, entry.contractVersion, op, params, workspaceRoot, timeoutMs);
  const res = spawnSync(cfg.command, cfg.args ? [...cfg.args] : [], {
    input: `${JSON.stringify(req)}\n`,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...env, ...(cfg.env ?? {}), HARNESS_SPI_VERSION: SPI_VERSION },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (res.error) {
    return { ok: false, error: { code: 'TIMEOUT', message: res.error.message, retryable: true } };
  }
  return parseWireResponse<TResult>(res.stdout ?? '', entry.id, res.status, res.stderr ?? '');
}

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** A turn uses its own budget in place of the short discovery default. Respect explicit transport caps. */
function transportRequest(entry: SpiProviderEntry, op: string, params: SpiWireRequest['params'],
  workspaceRoot: string | null, configured: number | undefined, defaultMs: number): SpiWireRequest {
  const turn = entry.contract === AGENT_INVOCATION_CONTRACT && typeof params.timeoutMs === 'number' ? params.timeoutMs : null;
  const cap = configured && Number.isSafeInteger(configured) && configured > 0 ? configured : (turn ?? defaultMs);
  const timeout = Math.min(cap, turn ?? cap, 2_147_483_647);
  return buildWireRequest(entry.contract, entry.contractVersion, op, turn ? { ...params, timeoutMs: timeout } : params, workspaceRoot, timeout);
}

async function invokeExecAsync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
  workspaceRoot: string | null,
): Promise<{ readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined }> {
  const cfg = getTransportConfig<SpiExecConfig>(entry.descriptor, 'exec');
  if (!cfg?.command) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: 'Exec transport not configured' } };
  }
  const req = transportRequest(entry, op, params, workspaceRoot, cfg.timeoutMs, 3000);
  const timeoutMs = req.context.deadlineMs ?? 3000;

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (val: { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const child = spawn(cfg.command, cfg.args ? [...cfg.args] : [], {
      env: { ...env, ...(cfg.env ?? {}), HARNESS_SPI_VERSION: SPI_VERSION },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({ ok: false, error: { code: 'TIMEOUT', message: `Provider "${entry.id}" timed out after ${timeoutMs}ms`, retryable: true } });
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (settled) return;
      stdout += chunk;
      if (entry.contract === AGENT_INVOCATION_CONTRACT && Buffer.byteLength(stdout) > MAX_RESPONSE_BYTES) {
        child.kill('SIGKILL');
        finish({ ok: false, error: { code: 'SCHEMA_MISMATCH', message: 'Invocation response too large' } });
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8', 0, 4096);
    });
    child.on('error', (err) => {
      finish({ ok: false, error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
    });
    child.on('close', (code) => {
      if (entry.contract === AGENT_INVOCATION_CONTRACT && code !== 0) {
        finish({ ok: false, error: { code: 'UNAVAILABLE', message: 'Invocation provider exited unsuccessfully' } });
        return;
      }
      finish(parseWireResponse<TResult>(stdout, entry.id, code, stderr, req));
    });
    child.stdin.on('error', () => {
      child.kill('SIGKILL');
      finish({ ok: false, error: { code: 'UNAVAILABLE', message: 'Provider stopped reading requests' } });
    });
    child.stdin.end(`${JSON.stringify(req)}\n`);
  });
}

async function invokeIpcAsync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
  workspaceRoot: string | null,
): Promise<{ readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined }> {
  const cfg = getTransportConfig<SpiIpcConfig>(entry.descriptor, 'ipc');
  if (!cfg) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: 'IPC transport not configured' } };
  }
  const req = transportRequest(entry, op, params, workspaceRoot, cfg.timeoutMs, 1500);
  const timeoutMs = req.context.deadlineMs ?? 1500;

  if (cfg.protocol === 'unix' && cfg.socketPath) {
    const target = expandTilde(cfg.socketPath, env);
    return new Promise((resolve) => {
      let buf = '';
      let settled = false;
      const sock = net.createConnection(target);
      const finish = (val: { readonly ok: boolean; readonly result?: TResult | undefined; readonly error?: SpiError | undefined }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          sock.destroy();
        } catch {
          // ignore
        }
        resolve(val);
      };
      const timer = setTimeout(() => {
        finish({ ok: false, error: { code: 'TIMEOUT', message: `IPC socket timed out after ${timeoutMs}ms`, retryable: true } });
      }, timeoutMs);
      sock.on('connect', () => {
        sock.write(`${JSON.stringify(req)}\n`);
      });
      sock.setEncoding('utf8').on('data', (chunk: string) => {
        buf += chunk;
        if (entry.contract === AGENT_INVOCATION_CONTRACT && Buffer.byteLength(buf) > MAX_RESPONSE_BYTES) {
          finish({ ok: false, error: { code: 'SCHEMA_MISMATCH', message: 'Invocation response too large' } });
          return;
        }
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          finish(parseWireResponse<TResult>(buf.slice(0, nl), entry.id, 0, '', req));
        }
      });
      sock.on('error', (err) => {
        finish({ ok: false, error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
      });
    });
  }

  if ((cfg.protocol === 'http' || cfg.protocol === 'https') && cfg.endpoint) {
    let url: URL;
    try {
      url = new URL(cfg.endpoint);
    } catch {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: 'Invalid IPC URL' } };
    }
    const isLoopback = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
    if (url.protocol === 'http:' && !isLoopback) {
      return { ok: false, error: { code: 'PERMISSION_DENIED', message: 'Non-loopback HTTP IPC disallowed' } };
    }
    const mod = url.protocol === 'https:' ? https : http;
    const body = JSON.stringify(req);
    return new Promise((resolve) => {
      const request = mod.request(
        url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
          timeout: timeoutMs,
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8').on('data', (d: string) => {
            raw += d;
            if (entry.contract === AGENT_INVOCATION_CONTRACT && Buffer.byteLength(raw) > MAX_RESPONSE_BYTES) {
              resolve({ ok: false, error: { code: 'SCHEMA_MISMATCH', message: 'Invocation response too large' } });
              res.destroy();
            }
          });
          res.on('error', () => resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'IPC response interrupted' } }));
          res.on('end', () => {
            if (entry.contract === AGENT_INVOCATION_CONTRACT && (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300)) {
              resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'Invocation IPC request failed' } });
              return;
            }
            resolve(parseWireResponse<TResult>(raw, entry.id, res.statusCode ?? 0, '', req));
          });
        },
      );
      const deadline = setTimeout(() => {
        request.destroy();
        resolve({ ok: false, error: { code: 'TIMEOUT', message: `HTTP IPC timed out after ${timeoutMs}ms`, retryable: true } });
      }, timeoutMs);
      request.on('close', () => clearTimeout(deadline));
      request.on('error', (err) => {
        resolve({ ok: false, error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
      });
      request.end(body);
    });
  }

  return { ok: false, error: { code: 'UNAVAILABLE', message: `Unsupported IPC protocol: ${cfg.protocol}` } };
}

async function invokeEntryAsync<TResult>(
  entry: SpiProviderEntry,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
  workspaceRoot: string | null,
): Promise<{ readonly ok: boolean; readonly transport: string; readonly result?: TResult | undefined; readonly error?: SpiError | undefined }> {
  const desc = entry.descriptor;
  const route =
    desc.transport === 'hybrid'
      ? [...(desc.opRouting?.[op] ?? Object.keys(desc.transports ?? {}))]
      : [desc.transport];

  let lastErr: SpiError = { code: 'UNAVAILABLE', message: `No usable transport for "${op}"` };
  const executesTurn = entry.contract === AGENT_INVOCATION_CONTRACT && (op === 'invoke-turn' || op === 'fanout');
  for (const kind of route) {
    // A static snapshot cannot execute a turn. Avoid replaying a failed dispatch over another transport.
    if (executesTurn && kind !== 'exec' && kind !== 'ipc') continue;
    if (kind === 'state') {
      const out = invokeStateSync<TResult>(entry, op, params, env);
      if (out.ok) return { ok: true, transport: 'state', result: out.result };
      lastErr = out.error ?? lastErr;
    } else if (kind === 'static') {
      const out = invokeStaticSync<TResult>(entry, op, env);
      if (out.ok) return { ok: true, transport: 'static', result: out.result };
      lastErr = out.error ?? lastErr;
    } else if (kind === 'exec') {
      const out = await invokeExecAsync<TResult>(entry, op, params, env, workspaceRoot);
      if (out.ok) return { ok: true, transport: 'exec', result: out.result };
      lastErr = out.error ?? lastErr;
    } else if (kind === 'ipc') {
      const out = await invokeIpcAsync<TResult>(entry, op, params, env, workspaceRoot);
      if (out.ok) return { ok: true, transport: 'ipc', result: out.result };
      lastErr = out.error ?? lastErr;
    }
    if (executesTurn || lastErr.code === 'INVALID_PARAMS') break;
  }
  return { ok: false, transport: desc.transport, error: lastErr };
}

async function invokeSingleton<TResult>(
  contractId: string,
  op: string,
  params: Readonly<Record<string, unknown>>,
  options: SpiResolutionOptions,
  expectedProvider?: string,
): Promise<SpiInvokeResult<TResult>> {
  const env = options.env ?? process.env;
  const workspaceRoot = options.workspaceRoot ?? null;
  const plan = resolveCandidates(contractId, 'singleton', options);
  if (plan.disabled) {
    return { ok: false, provider: null, tier: plan.tier, error: { code: 'UNAVAILABLE', message: 'Disabled by binding' } };
  }
  const winner = plan.candidates[0];
  if (!winner) {
    const code = plan.absent && expectedProvider === undefined ? 'NO_PROVIDER' : 'UNAVAILABLE';
    return { ok: false, provider: null, tier: plan.tier, error: { code, message: `No provider for ${contractId}` } };
  }
  if (expectedProvider !== undefined && expectedProvider !== winner.id) {
    return { ok: false, provider: winner.id, tier: plan.tier, error: { code: 'PROVIDER_CHANGED', message: 'Invocation binding changed' } };
  }
  if (contractId === AGENT_INVOCATION_CONTRACT && (winner.kind === 'registry' || winner.provider.features) &&
      !winner.features.includes(op)) {
    return { ok: false, provider: winner.id, tier: plan.tier, error: { code: 'UNSUPPORTED_OP', message: 'Unsupported invocation operation' } };
  }
  if (winner.kind === 'injected') {
    let timer: NodeJS.Timeout | undefined;
    try {
      const pending = winner.provider.invoke(op, params);
      const res = contractId === AGENT_INVOCATION_CONTRACT
        ? await Promise.race([pending, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('TIMEOUT')), typeof params.timeoutMs === 'number' ? params.timeoutMs : 3000);
          })])
        : await pending;
      return {
        ok: true,
        provider: winner.id,
        contractVersion: winner.contractVersion,
        tier: plan.tier,
        transport: 'injected',
        result: res as TResult,
      };
    } catch (err) {
      return {
        ok: false,
        provider: winner.id,
        contractVersion: winner.contractVersion,
        tier: plan.tier,
        transport: 'injected',
        error: { code: err instanceof Error && err.message === 'TIMEOUT' ? 'TIMEOUT' : 'INTERNAL', message: err instanceof Error ? err.message : String(err) },
      };
    } finally {
      clearTimeout(timer);
    }
  }
  const out = await invokeEntryAsync<TResult>(winner.entry, op, params, env, workspaceRoot);
  return {
    ok: out.ok,
    provider: winner.id,
    contractVersion: winner.contractVersion,
    tier: plan.tier,
    transport: out.transport,
    result: out.result,
    error: out.error,
  };
}

// --- Local Binary Fallback Helper (Used ONLY when zero SPI providers exist) ---

function probeBinaryFallback(bin: string): { readonly available: boolean; readonly version: string | null } {
  try {
    const out = spawnSync(bin, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 4000 });
    if (out.status !== 0 || out.error) return { available: false, version: null };
    const first = (out.stdout ?? '').trim().split('\n')[0] ?? '';
    return { available: true, version: first || null };
  } catch {
    return { available: false, version: null };
  }
}

// --- 1. Harness Discovery Port & Adapter (`harness-discovery@1`) ---

function normalizeHarnessesMap(rawHarnesses: unknown, rawDetectedIds: unknown): {
  readonly detectedIds: readonly string[];
  readonly harnesses: Readonly<Record<string, DiscoveredHarnessRecord>>;
} {
  const rec = asRecord(rawHarnesses);
  const out: Record<string, DiscoveredHarnessRecord> = {};
  const ids = new Set<string>(Array.isArray(rawDetectedIds) ? rawDetectedIds.map(String) : []);
  for (const [key, val] of Object.entries(rec)) {
    const item = asRecord(val);
    const id = typeof item.id === 'string' && item.id ? item.id : key;
    const detected = typeof item.detected === 'boolean' ? item.detected : true;
    if (detected) ids.add(id);
    out[id] = {
      id,
      detected,
      configDir: typeof item.configDir === 'string' ? item.configDir : null,
      adapter: typeof item.adapter === 'string' ? item.adapter : typeof item.rulebookAdapter === 'string' ? item.rulebookAdapter : null,
      version: typeof item.version === 'string' ? item.version : null,
      binaryVersion: typeof item.binaryVersion === 'string' ? item.binaryVersion : null,
      metadata: item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
        ? (item.metadata as Readonly<Record<string, unknown>>)
        : null,
    };
  }
  return { detectedIds: [...ids], harnesses: out };
}

function buildBuiltinHarnessFallback(
  binaryProber: (bin: string) => { readonly available: boolean; readonly version: string | null },
  tier: ResolutionTier,
): HarnessDiscoveryDetectResult {
  const harnesses: Record<string, DiscoveredHarnessRecord> = {};
  const detectedIds: string[] = [];
  for (const bin of ['claude', 'codex']) {
    const probe = binaryProber(bin);
    if (probe.available) {
      detectedIds.push(bin);
    }
    harnesses[bin] = {
      id: bin,
      detected: probe.available,
      configDir: null,
      adapter: null,
      version: probe.version,
      binaryVersion: probe.version,
      metadata: { source: 'builtin-binary-fallback' },
    };
  }
  return {
    ok: true,
    provider: 'builtin-binary-fallback',
    tier,
    transport: 'builtin',
    detectedIds,
    harnesses,
    updatedAt: null,
  };
}

export class SpiHarnessDiscoveryAdapter implements HarnessDiscoveryPort {
  readonly #options: SpiResolutionOptions;
  readonly #binaryProber: (bin: string) => { readonly available: boolean; readonly version: string | null };

  constructor(
    options: SpiResolutionOptions & {
      readonly binaryProber?: ((bin: string) => { readonly available: boolean; readonly version: string | null }) | undefined;
    } = {},
  ) {
    this.#options = options;
    this.#binaryProber = options.binaryProber ?? probeBinaryFallback;
  }

  detectFast(
    params: { readonly scope?: 'global' | 'project' | undefined; readonly repoRoot?: string | null | undefined } = {},
  ): HarnessDiscoveryDetectResult {
    const env = this.#options.env ?? process.env;
    const plan = resolveCandidates(HARNESS_DISCOVERY_CONTRACT, 'singleton', {
      ...this.#options,
      contractRange: HARNESS_DISCOVERY_RANGE,
      requiredFeatures: ['detect'],
    });
    if (plan.disabled) {
      return { ok: false, provider: null, tier: plan.tier, transport: 'disabled', detectedIds: [], harnesses: {}, updatedAt: null };
    }
    const winner = plan.candidates[0];
    if (winner?.kind === 'registry') {
      const desc = winner.entry.descriptor;
      const opParams = { scope: params.scope ?? 'global', repoRoot: params.repoRoot ?? this.#options.workspaceRoot ?? null };
      const out =
        desc.transport === 'state' || (desc.transport === 'hybrid' && getTransportConfig<SpiStateConfig>(desc, 'state'))
          ? invokeStateSync<Readonly<Record<string, unknown>>>(winner.entry, 'detect', opParams, env)
          : desc.transport === 'static' || (desc.transport === 'hybrid' && getTransportConfig<Readonly<Record<string, unknown>>>(desc, 'static'))
            ? invokeStaticSync<Readonly<Record<string, unknown>>>(winner.entry, 'detect', env)
            : desc.transport === 'exec'
              ? invokeExecSync<Readonly<Record<string, unknown>>>(winner.entry, 'detect', opParams, env, this.#options.workspaceRoot ?? null)
              : { ok: false, result: undefined };
      if (out.ok && out.result) {
        const normalized = normalizeHarnessesMap(out.result.harnesses, out.result.detectedIds);
        return {
          ok: true,
          provider: winner.id,
          tier: plan.tier,
          transport: desc.transport,
          detectedIds: normalized.detectedIds,
          harnesses: normalized.harnesses,
          updatedAt: typeof out.result.updatedAt === 'string' ? out.result.updatedAt : null,
        };
      }
    }
    return buildBuiltinHarnessFallback(this.#binaryProber, plan.tier);
  }

  async detect(
    params: { readonly scope?: 'global' | 'project' | undefined; readonly repoRoot?: string | null | undefined } = {},
  ): Promise<HarnessDiscoveryDetectResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      HARNESS_DISCOVERY_CONTRACT,
      'detect',
      { scope: params.scope ?? 'global', repoRoot: params.repoRoot ?? this.#options.workspaceRoot ?? null },
      { ...this.#options, contractRange: HARNESS_DISCOVERY_RANGE, requiredFeatures: ['detect'] },
    );
    if (res.ok && res.result) {
      const normalized = normalizeHarnessesMap(res.result.harnesses, res.result.detectedIds);
      return {
        ok: true,
        provider: res.provider,
        tier: res.tier,
        transport: res.transport ?? 'spi',
        detectedIds: normalized.detectedIds,
        harnesses: normalized.harnesses,
        updatedAt: typeof res.result.updatedAt === 'string' ? res.result.updatedAt : null,
      };
    }
    return buildBuiltinHarnessFallback(this.#binaryProber, res.tier);
  }

  async resolveHomes(): Promise<HarnessDiscoveryHomesResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      HARNESS_DISCOVERY_CONTRACT,
      'resolve-homes',
      {},
      { ...this.#options, contractRange: HARNESS_DISCOVERY_RANGE, requiredFeatures: ['resolve-homes'] },
    );
    if (res.ok && res.result) {
      const rawHomes = asRecord(res.result.homes);
      const homes: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawHomes)) {
        if (typeof v === 'string') homes[k] = v;
      }
      return { ok: true, provider: res.provider, tier: res.tier, homes };
    }
    return { ok: true, provider: 'builtin-binary-fallback', tier: res.tier, homes: {} };
  }
}

// --- 2. Agent Messaging Port & Adapter (`agent-messaging@1`) ---

export class SpiAgentMessagingAdapter implements AgentMessagingPort {
  readonly #options: SpiResolutionOptions;
  readonly #webhookFallback = new WebCryptoMessagingWebhookVerifier();

  constructor(options: SpiResolutionOptions = {}) {
    this.#options = options;
  }

  async status(): Promise<AgentMessagingStatusResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      AGENT_MESSAGING_CONTRACT,
      'status',
      {},
      { ...this.#options, contractRange: AGENT_MESSAGING_RANGE, requiredFeatures: ['status'] },
    );
    if (res.ok && res.result) {
      return {
        ok: true,
        available: true,
        connected: Boolean(res.result.connected),
        identity: typeof res.result.identity === 'string' ? res.result.identity : null,
        provider: res.provider,
        tier: res.tier,
        transport: typeof res.result.transport === 'string' ? res.result.transport : (res.transport ?? 'spi'),
      };
    }
    return {
      ok: true,
      available: false,
      connected: false,
      identity: null,
      provider: null,
      tier: res.tier,
      transport: 'fallback',
    };
  }

  async send(params: AgentMessagingSendParams): Promise<AgentMessagingSendResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      AGENT_MESSAGING_CONTRACT,
      'send',
      {
        to: params.to,
        room: params.room ?? null,
        body: params.body,
        correlationId: params.correlationId ?? null,
      },
      { ...this.#options, contractRange: AGENT_MESSAGING_RANGE, requiredFeatures: ['send'] },
    );
    if (res.ok && res.result) {
      return {
        ok: true,
        delivered: Boolean(res.result.delivered),
        messageId: typeof res.result.messageId === 'string' ? res.result.messageId : null,
        provider: res.provider,
        tier: res.tier,
        fallback: false,
      };
    }
    return {
      ok: false,
      delivered: false,
      messageId: null,
      provider: res.provider,
      tier: res.tier,
      fallback: true,
      error: res.error?.message ?? 'No agent-messaging@1 provider available',
    };
  }

  async rooms(
    options: { readonly includeArchived?: boolean | undefined; readonly limit?: number | undefined } = {},
  ): Promise<AgentMessagingRoomsResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      AGENT_MESSAGING_CONTRACT,
      'rooms',
      { includeArchived: Boolean(options.includeArchived), limit: options.limit ?? 50 },
      { ...this.#options, contractRange: AGENT_MESSAGING_RANGE, optionalFeature: 'rooms' },
    );
    if (res.ok && res.result && Array.isArray(res.result.rooms)) {
      const rooms: AgentMessagingRoomRecord[] = res.result.rooms.map((raw) => {
        const r = asRecord(raw);
        return {
          id: String(r.id ?? ''),
          name: typeof r.name === 'string' ? r.name : null,
          topic: typeof r.topic === 'string' ? r.topic : null,
          memberCount: typeof r.memberCount === 'number' ? r.memberCount : null,
          members: Array.isArray(r.members) ? r.members.map(String) : [],
          createdAt: typeof r.createdAt === 'string' ? r.createdAt : null,
        };
      });
      return { ok: true, provider: res.provider, tier: res.tier, rooms };
    }
    return { ok: true, provider: null, tier: res.tier, rooms: [] };
  }

  async peers(
    options: {
      readonly room?: string | null | undefined;
      readonly status?: 'online' | 'idle' | 'offline' | 'all' | undefined;
      readonly limit?: number | undefined;
    } = {},
  ): Promise<AgentMessagingPeersResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      AGENT_MESSAGING_CONTRACT,
      'peers',
      { room: options.room ?? null, status: options.status ?? 'online', limit: options.limit ?? 100 },
      { ...this.#options, contractRange: AGENT_MESSAGING_RANGE, optionalFeature: 'peers' },
    );
    if (res.ok && res.result && Array.isArray(res.result.peers)) {
      const peers: AgentMessagingPeerRecord[] = res.result.peers.map((raw) => {
        const p = asRecord(raw);
        const st = String(p.status ?? 'unknown');
        const status: AgentMessagingPeerRecord['status'] =
          st === 'online' || st === 'idle' || st === 'offline' ? st : 'unknown';
        return {
          id: String(p.id ?? ''),
          name: typeof p.name === 'string' ? p.name : null,
          harness: typeof p.harness === 'string' ? p.harness : null,
          status,
          rooms: Array.isArray(p.rooms) ? p.rooms.map(String) : [],
          lastSeenAt: typeof p.lastSeenAt === 'string' ? p.lastSeenAt : null,
        };
      });
      return { ok: true, provider: res.provider, tier: res.tier, peers };
    }
    return { ok: true, provider: null, tier: res.tier, peers: [] };
  }

  async verifyWebhook(input: MessagingWebhookVerifyInput): Promise<MessagingWebhookVerifyResult> {
    const res = await invokeSingleton<Readonly<Record<string, unknown>>>(
      AGENT_MESSAGING_CONTRACT,
      'webhook-verify',
      {
        payload: input.rawBody,
        signature: input.signatureHeader ?? '',
        timestamp: input.timestampHeader ?? null,
        headers: input.headers ?? {},
        secretRef: input.secretRef ?? null,
        maxSkewSeconds: input.maxSkewSeconds ?? 300,
      },
      { ...this.#options, contractRange: AGENT_MESSAGING_RANGE, optionalFeature: 'webhook-verify' },
    );
    if (res.ok && res.result && typeof res.result.valid === 'boolean') {
      return {
        valid: res.result.valid,
        reason: typeof res.result.reason === 'string' ? res.result.reason : null,
        provider: res.provider ?? 'agent-messaging@1',
        verifiedAt: typeof res.result.verifiedAt === 'string' ? res.result.verifiedAt : null,
        keyId: typeof res.result.keyId === 'string' ? res.result.keyId : null,
      };
    }
    return this.#webhookFallback.verify(input);
  }
}

/** GoF Strategy adapter bridging MessagingWebhookVerifierStrategy onto `agent-messaging@1` SPI. */
export class SpiMessagingWebhookVerifier implements MessagingWebhookVerifierStrategy {
  readonly name = 'spi-agent-messaging-webhook-verify';
  readonly #messaging: AgentMessagingPort;

  constructor(messaging: AgentMessagingPort) {
    this.#messaging = messaging;
  }

  verify(input: MessagingWebhookVerifyInput): Promise<MessagingWebhookVerifyResult> {
    return this.#messaging.verifyWebhook(input);
  }
}

// --- 3. Agent Invocation Port & Adapter (`agent-invocation@0.1`) ---

export class SpiAgentInvocationAdapter implements AgentInvocationPort {
  readonly #options: SpiResolutionOptions;
  readonly #discovery: HarnessDiscoveryPort;

  constructor(options: SpiResolutionOptions & { readonly discovery?: HarnessDiscoveryPort | undefined } = {}) {
    this.#options = options;
    this.#discovery = options.discovery ?? new SpiHarnessDiscoveryAdapter(options);
  }

  async #invoke(op: 'list-targets' | 'invoke-turn' | 'fanout' | 'list-sessions', params: SpiWireRequest['params'],
    expectedProvider?: string): Promise<SpiInvokeResult<unknown>> {
    const invalid: SpiInvokeResult<unknown> = {
      ok: false, provider: null, tier: 'fallback', error: { code: 'INVALID_PARAMS', message: 'Invalid invocation request' },
    };
    if (op === 'invoke-turn' || op === 'fanout') {
      if (typeof params.prompt !== 'string' || !params.prompt.trim() ||
          typeof params.timeoutMs !== 'number' || !Number.isSafeInteger(params.timeoutMs) ||
          params.timeoutMs <= 0 || params.timeoutMs > 2_147_483_647) return invalid;
      if (op === 'invoke-turn' && (typeof params.target !== 'string' || !params.target.trim() ||
          (params.sessionId != null && (typeof params.sessionId !== 'string' || !params.sessionId.trim())) ||
          (params.model != null && (typeof params.model !== 'string' || !params.model.trim())))) return invalid;
      if (op === 'fanout' && (!Array.isArray(params.targets) || !params.targets.length ||
          params.targets.some((t: unknown) => typeof t !== 'string' || !t.trim()) ||
          new Set(params.targets).size !== params.targets.length || (params.maxConcurrency !== undefined &&
          (typeof params.maxConcurrency !== 'number' || !Number.isSafeInteger(params.maxConcurrency) || params.maxConcurrency < 1)))) return invalid;
    }
    try {
      return await invokeSingleton<unknown>(AGENT_INVOCATION_CONTRACT, op, params, {
        ...this.#options, contractRange: AGENT_INVOCATION_RANGE, requiredFeatures: ['list-targets', 'invoke-turn'],
      }, expectedProvider);
    } catch {
      return { ok: false, provider: null, tier: 'fallback', error: { code: 'UNAVAILABLE', message: 'Provider resolution failed' } };
    }
  }

  async listTargets(options: AgentInvocationListTargetsParams = {}): Promise<AgentInvocationListTargetsResult> {
    const res = await this.#invoke('list-targets', {
      harness: options.harness ?? null, includeUnavailable: options.includeUnavailable ?? false,
    });
    if (res.provider !== null || res.error?.code !== 'NO_PROVIDER') return decodeTargets(res, options);

    // Binary discovery is only a CLI hint when zero invocation providers exist.
    const discovered = await this.#discovery.detect();
    const targets: AgentInvocationTarget[] = discovered.detectedIds
      .filter(id => !options.harness || id === options.harness)
      .map(id => ({
        id, harness: id, status: 'unknown', available: false, name: id, model: null,
        version: discovered.harnesses[id]?.binaryVersion ?? discovered.harnesses[id]?.version ?? null,
        transport: discovered.transport,
      }));
    return { ok: true, provider: 'builtin-discovery-fallback', tier: 'fallback', defaultTarget: null, targets };
  }

  async invokeTurn(params: AgentInvocationTurnParams): Promise<AgentInvocationTurnResult> {
    const res = await this.#invoke('invoke-turn', {
      target: params.target, prompt: params.prompt, sessionId: params.sessionId ?? null,
      ...(params.model != null ? { model: params.model } : {}),
      cwd: params.cwd ?? this.#options.workspaceRoot ?? null,
      readOnly: params.readOnly ?? true, timeoutMs: params.timeoutMs ?? 60_000,
    }, params.expectedProvider);
    return decodeTurn(res, params);
  }

  async fanout(params: AgentInvocationFanoutParams): Promise<AgentInvocationFanoutResult> {
    const res = await this.#invoke('fanout', {
      targets: [...params.targets], prompt: params.prompt, cwd: params.cwd ?? this.#options.workspaceRoot ?? null,
      ...(params.maxConcurrency !== undefined ? { maxConcurrency: params.maxConcurrency } : {}),
      readOnly: params.readOnly ?? true, timeoutMs: params.timeoutMs ?? 60_000,
    });
    return decodeFanout(res, params);
  }

  async listSessions(options: AgentInvocationListSessionsParams = {}): Promise<AgentInvocationListSessionsResult> {
    return decodeSessions(await this.#invoke('list-sessions', {
      ...(options.target ? { target: options.target } : {}),
      ...(options.status ? { status: options.status } : {}),
      limit: options.limit ?? 20,
    }), options);
  }
}

// --- 4. DLP Sanitizer Pipeline (`dlp-sanitizer@0.1`) ---

function parseDlpFindings(rawResult: Readonly<Record<string, unknown>>, providerId: string): {
  readonly blocked: boolean;
  readonly findings: HygieneFinding[];
} {
  const decision = typeof rawResult.decision === 'string' ? rawResult.decision.toLowerCase() : null;
  const rawFindings = Array.isArray(rawResult.findings) ? rawResult.findings : [];
  const findings: HygieneFinding[] = rawFindings.map((item) => {
    const f = asRecord(item);
    return {
      rule: typeof f.ruleId === 'string' ? f.ruleId : typeof f.rule === 'string' ? f.rule : 'dlp-violation',
      source: typeof f.path === 'string' ? f.path : typeof f.source === 'string' ? f.source : typeof f.category === 'string' ? f.category : providerId,
      excerpt: typeof f.matchPreview === 'string' ? f.matchPreview : typeof f.excerpt === 'string' ? f.excerpt : typeof f.message === 'string' ? f.message : 'redacted',
    };
  });
  const explicitUnsafe = rawResult.ok === false || rawResult.clean === false || rawResult.safe === false || decision === 'deny' || decision === 'ask';
  if (explicitUnsafe && findings.length === 0) {
    findings.push({
      rule: 'dlp-policy-deny',
      source: providerId,
      excerpt: typeof rawResult.reason === 'string' ? rawResult.reason : 'Blocked by dlp-sanitizer@0.1 stage',
    });
  }
  return { blocked: explicitUnsafe || findings.length > 0, findings };
}

/**
 * GoF Chain of Responsibility / EIP Pipes-and-Filters DLP pipeline for `dlp-sanitizer@0.1`.
 * Fails closed when any registered external stage crashes, times out, or returns invalid JSON;
 * falls back cleanly to `BuiltinPayloadSanitizerStrategy` when zero external providers exist.
 */
export class SpiDlpSanitizerPipeline implements PayloadSanitizerPort, AsyncPayloadSanitizerPort {
  readonly id = 'spi-dlp-sanitizer-pipeline';
  readonly #options: SpiResolutionOptions;
  readonly #fallback = new BuiltinPayloadSanitizerStrategy();

  constructor(options: SpiResolutionOptions = {}) {
    this.#options = options;
  }

  scanPayloadMap(filesMap: Readonly<Record<string, string>>): PayloadScanResult {
    const env = this.#options.env ?? process.env;
    const plan = resolveCandidates(DLP_SANITIZER_CONTRACT, 'pipeline', {
      ...this.#options,
      contractRange: DLP_SANITIZER_RANGE,
    });
    if (plan.disabled) {
      return { ok: true, findings: [], provider: 'disabled' };
    }
    if (plan.candidates.length === 0) {
      return this.#fallback.scanPayloadMap(filesMap);
    }

    const allFindings: HygieneFinding[] = [];
    let lastProvider = this.id;
    for (const candidate of plan.candidates) {
      lastProvider = candidate.id;
      const params = { payload: filesMap, direction: 'egress', channel: 'northstar' };
      if (candidate.kind === 'injected') {
        try {
          const raw = candidate.provider.invoke('scan-payload', params);
          if (raw && typeof (raw as Promise<unknown>).then === 'function') {
            return {
              ok: false,
              failClosed: true,
              provider: candidate.id,
              findings: [{ rule: 'dlp-async-provider-in-sync-gate', source: candidate.id, excerpt: 'Use async DLP gate for async provider' }],
            };
          }
          const parsed = parseDlpFindings(asRecord(raw), candidate.id);
          allFindings.push(...parsed.findings);
          if (parsed.blocked) {
            return { ok: false, findings: allFindings, provider: candidate.id };
          }
        } catch (err) {
          return {
            ok: false,
            failClosed: true,
            provider: candidate.id,
            findings: [{ rule: 'dlp-provider-error', source: candidate.id, excerpt: err instanceof Error ? err.message : String(err) }],
          };
        }
        continue;
      }

      const desc = candidate.entry.descriptor;
      const out =
        desc.transport === 'static' || (desc.transport === 'hybrid' && getTransportConfig(desc, 'static'))
          ? invokeStaticSync<Readonly<Record<string, unknown>>>(candidate.entry, 'scan-payload', env)
          : desc.transport === 'exec' || (desc.transport === 'hybrid' && getTransportConfig(desc, 'exec'))
            ? invokeExecSync<Readonly<Record<string, unknown>>>(candidate.entry, 'scan-payload', params, env, this.#options.workspaceRoot ?? null)
            : { ok: false, error: { code: 'UNAVAILABLE', message: `Unsupported sync DLP transport "${desc.transport}"` } };

      if (!out.ok || !out.result) {
        return {
          ok: false,
          failClosed: true,
          provider: candidate.id,
          findings: [{ rule: 'dlp-provider-error', source: candidate.id, excerpt: out.error?.message ?? 'DLP stage failed' }],
        };
      }
      const parsed = parseDlpFindings(asRecord(out.result), candidate.id);
      allFindings.push(...parsed.findings);
      if (parsed.blocked) {
        return { ok: false, findings: allFindings, provider: candidate.id };
      }
    }

    return { ok: allFindings.length === 0, findings: allFindings, provider: lastProvider };
  }

  async scanPayloadMapAsync(filesMap: Readonly<Record<string, string>>): Promise<PayloadScanResult> {
    const env = this.#options.env ?? process.env;
    const plan = resolveCandidates(DLP_SANITIZER_CONTRACT, 'pipeline', {
      ...this.#options,
      contractRange: DLP_SANITIZER_RANGE,
    });
    if (plan.disabled) {
      return { ok: true, findings: [], provider: 'disabled' };
    }
    if (plan.candidates.length === 0) {
      return this.#fallback.scanPayloadMap(filesMap);
    }

    const allFindings: HygieneFinding[] = [];
    let lastProvider = this.id;
    for (const candidate of plan.candidates) {
      lastProvider = candidate.id;
      const params = { payload: filesMap, direction: 'egress', channel: 'northstar' };
      let out: { readonly ok: boolean; readonly result?: Readonly<Record<string, unknown>> | undefined; readonly error?: SpiError | undefined };
      if (candidate.kind === 'injected') {
        try {
          const res = await candidate.provider.invoke('scan-payload', params);
          out = { ok: true, result: asRecord(res) };
        } catch (err) {
          out = { ok: false, error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } };
        }
      } else {
        out = await invokeEntryAsync<Readonly<Record<string, unknown>>>(
          candidate.entry,
          'scan-payload',
          params,
          env,
          this.#options.workspaceRoot ?? null,
        );
      }

      if (!out.ok || !out.result) {
        return {
          ok: false,
          failClosed: true,
          provider: candidate.id,
          findings: [{ rule: 'dlp-provider-error', source: candidate.id, excerpt: out.error?.message ?? 'DLP stage failed' }],
        };
      }
      const parsed = parseDlpFindings(asRecord(out.result), candidate.id);
      allFindings.push(...parsed.findings);
      if (parsed.blocked) {
        return { ok: false, findings: allFindings, provider: candidate.id };
      }
    }

    return { ok: allFindings.length === 0, findings: allFindings, provider: lastProvider };
  }

  async redactPayload(filesMap: Readonly<Record<string, string>>): Promise<DlpRedactResult> {
    const env = this.#options.env ?? process.env;
    const plan = resolveCandidates(DLP_SANITIZER_CONTRACT, 'pipeline', {
      ...this.#options,
      contractRange: DLP_SANITIZER_RANGE,
    });
    if (plan.disabled) {
      return { ok: true, redacted: false, payload: filesMap, findings: [], provider: 'disabled', failClosed: false };
    }
    if (plan.candidates.length === 0) {
      const scan = this.#fallback.scanPayloadMap(filesMap);
      return {
        ok: scan.ok,
        redacted: false,
        payload: filesMap,
        findings: scan.findings,
        provider: scan.provider ?? this.#fallback.id,
        failClosed: false,
      };
    }

    let current: Record<string, string> = { ...filesMap };
    const findings: HygieneFinding[] = [];
    let anyRedacted = false;
    let lastProvider: string | null = null;

    for (const candidate of plan.candidates) {
      lastProvider = candidate.id;
      const params = { payload: current, direction: 'egress', channel: 'northstar' };
      let out: { readonly ok: boolean; readonly result?: Readonly<Record<string, unknown>> | undefined; readonly error?: SpiError | undefined };
      if (candidate.kind === 'injected') {
        try {
          out = { ok: true, result: asRecord(await candidate.provider.invoke('redact-payload', params)) };
        } catch (err) {
          out = { ok: false, error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } };
        }
      } else {
        out = await invokeEntryAsync<Readonly<Record<string, unknown>>>(
          candidate.entry,
          'redact-payload',
          params,
          env,
          this.#options.workspaceRoot ?? null,
        );
      }
      if (!out.ok || !out.result) {
        return {
          ok: false,
          redacted: anyRedacted,
          payload: current,
          findings: [{ rule: 'dlp-provider-error', source: candidate.id, excerpt: out.error?.message ?? 'DLP redact failed' }],
          provider: candidate.id,
          failClosed: true,
        };
      }
      const resPayload = out.result.redactedPayload ?? out.result.payload ?? out.result.files;
      if (resPayload && typeof resPayload === 'object' && !Array.isArray(resPayload)) {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(resPayload as Record<string, unknown>)) {
          next[k] = String(v);
        }
        current = next;
      }
      if (out.result.changed === true || out.result.redacted === true) anyRedacted = true;
      const parsed = parseDlpFindings(out.result, candidate.id);
      findings.push(...parsed.findings);
    }

    return { ok: true, redacted: anyRedacted, payload: current, findings, provider: lastProvider, failClosed: false };
  }
}

// --- GoF Facade: Unified Northstar SPI Client ---

export class NorthstarSpiClient {
  readonly env: NodeJS.ProcessEnv;
  readonly workspaceRoot: string | null;
  readonly discovery: HarnessDiscoveryPort;
  readonly messaging: AgentMessagingPort;
  readonly invocation: AgentInvocationPort;
  readonly dlp: SpiDlpSanitizerPipeline;
  readonly webhookVerifier: MessagingWebhookVerifierStrategy;

  constructor(
    options: SpiResolutionOptions & {
      readonly binaryProber?: ((bin: string) => { readonly available: boolean; readonly version: string | null }) | undefined;
      readonly discovery?: HarnessDiscoveryPort | undefined;
      readonly messaging?: AgentMessagingPort | undefined;
      readonly invocation?: AgentInvocationPort | undefined;
      readonly dlp?: SpiDlpSanitizerPipeline | undefined;
    } = {},
  ) {
    this.env = options.env ?? process.env;
    this.workspaceRoot = options.workspaceRoot ?? null;
    this.discovery = options.discovery ?? new SpiHarnessDiscoveryAdapter(options);
    this.messaging = options.messaging ?? new SpiAgentMessagingAdapter(options);
    this.invocation = options.invocation ?? new SpiAgentInvocationAdapter({ ...options, discovery: this.discovery });
    this.dlp = options.dlp ?? new SpiDlpSanitizerPipeline(options);
    this.webhookVerifier = new SpiMessagingWebhookVerifier(this.messaging);
  }
}
