// Decode the agent-invocation@0.1 operation bodies before they can count as participation.
import type {
  AgentInvocationFanoutParams, AgentInvocationFanoutResult,
  AgentInvocationListSessionsParams, AgentInvocationListSessionsResult,
  AgentInvocationListTargetsParams, AgentInvocationListTargetsResult,
  AgentInvocationSessionRecord, AgentInvocationTarget,
  AgentInvocationTurnParams, AgentInvocationTurnResult, SpiInvokeResult,
} from './spi-port.mts';

type Response = SpiInvokeResult<unknown>;

function object(value: unknown): value is { readonly [key: string]: unknown } {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

function elapsed(value: unknown): value is number | null | undefined {
  return value == null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function failure(res: Response): string {
  // External error messages may echo the prompt. Only expose recognized categories.
  switch (res.error?.code) {
    case 'NO_PROVIDER': return 'No invocation provider installed';
    case 'TIMEOUT': return 'Invocation timed out';
    case 'PROVIDER_CHANGED': return 'Invocation provider changed';
    case 'UNSUPPORTED_OP': return 'Unsupported invocation operation';
    case 'SCHEMA_MISMATCH': return 'Invalid invocation response';
    default: return res.ok ? 'Invalid invocation response' : 'Invocation provider failed';
  }
}

export function decodeTargets(res: Response, filter: AgentInvocationListTargetsParams): AgentInvocationListTargetsResult {
  const identity = { provider: res.provider, tier: res.tier };
  const invalid: AgentInvocationListTargetsResult = { ...identity, ok: false, defaultTarget: null, targets: [], error: failure(res) };
  const body = res.result;
  if (!res.ok || !object(body) || !Array.isArray(body.targets) ||
      (body.defaultTarget != null && !identifier(body.defaultTarget))) return invalid;
  const targets: AgentInvocationTarget[] = [];
  const seen = new Set<string>();
  for (const t of body.targets as readonly unknown[]) {
    if (!object(t) || !identifier(t.id) || !identifier(t.harness) || seen.has(t.id) ||
        (t.model != null && !identifier(t.model)) ||
        (t.status !== 'ready' && t.status !== 'unavailable' && t.status !== 'degraded' && t.status !== 'unknown')) return invalid;
    seen.add(t.id);
    if (filter.harness && filter.harness !== t.harness) continue;
    targets.push({
      id: t.id, harness: t.harness, status: t.status, available: t.status === 'ready',
      name: typeof t.name === 'string' ? t.name : null, model: t.model ?? null,
      version: typeof t.version === 'string' ? t.version : null, transport: res.transport ?? 'spi',
    });
  }
  const defaultTarget = targets.find(t => t.available && t.id === body.defaultTarget)?.id ?? null;
  return { ...identity, ok: true, defaultTarget, targets };
}

function incomplete(res: Response, target: string, error: string): AgentInvocationTurnResult {
  return {
    ok: false, target, provider: res.provider, tier: res.tier, output: '', sessionId: null,
    fallback: res.error?.code === 'NO_PROVIDER' && res.provider === null, error,
  };
}

function turn(res: Response, raw: unknown, request: AgentInvocationTurnParams): AgentInvocationTurnResult {
  const reject = (error: string): AgentInvocationTurnResult => incomplete(res, request.target, error);
  if (!res.ok || !object(raw) || raw.target !== request.target || typeof raw.ok !== 'boolean') return reject(failure(res));
  if (!raw.ok) return reject('Turn failed');
  if ((raw.sessionId != null && !identifier(raw.sessionId)) || (request.sessionId != null && request.sessionId !== raw.sessionId)) {
    return reject('Session continuation unverified');
  }
  if ((raw.model != null && !identifier(raw.model)) || (request.model != null && request.model !== raw.model)) {
    return reject('Requested model unverified');
  }
  if (!elapsed(raw.durationMs) || (raw.exitCode != null && raw.exitCode !== 0) ||
      (raw.truncated !== undefined && typeof raw.truncated !== 'boolean')) return reject(failure(res));
  if (raw.truncated) return { ...reject('Truncated output'), truncated: true };
  if (typeof raw.output !== 'string' || !raw.output.trim() ||
      /^\s*\[(?:read[- ]only )?(?:dry[- ]run|health[- ]check|probe)\]/i.test(raw.output) ||
      raw.dryRun === true || raw.probe === true || request.prompt.trim() === 'TCK health ping') {
    return reject('No completed review');
  }
  return {
    ok: true, target: raw.target, provider: res.provider, tier: res.tier, output: raw.output,
    sessionId: raw.sessionId ?? null, model: raw.model ?? null, exitCode: raw.exitCode ?? null,
    durationMs: raw.durationMs ?? null, truncated: false, fallback: false,
  };
}

export function decodeTurn(res: Response, request: AgentInvocationTurnParams): AgentInvocationTurnResult {
  return turn(res, res.result, request);
}

export function decodeFanout(res: Response, request: AgentInvocationFanoutParams): AgentInvocationFanoutResult {
  const body = res.result;
  const identity = { provider: res.provider, tier: res.tier, fallback: res.error?.code === 'NO_PROVIDER' && res.provider === null };
  const invalid: AgentInvocationFanoutResult = { ...identity, ok: false, results: [], error: failure(res) };
  if (!res.ok || !object(body) || !Array.isArray(body.results) || !elapsed(body.durationMs)) return invalid;
  const indexed = new Map<string, AgentInvocationTurnResult>();
  const expected = new Set(request.targets);
  let succeeded = 0;
  for (const child of body.results as readonly unknown[]) {
    if (!object(child) || !identifier(child.target) || !expected.has(child.target) || indexed.has(child.target)) return invalid;
    if (child.ok === true) succeeded++;
    indexed.set(child.target, turn(res, child, { target: child.target, prompt: request.prompt }));
  }
  if (body.succeeded !== succeeded || body.failed !== indexed.size - succeeded) return invalid;
  const results = request.targets.map(target => indexed.get(target) ?? incomplete(res, target, 'Missing participant'));
  return { ...identity, results, ok: results.every(result => result.ok), durationMs: body.durationMs ?? null };
}

export function decodeSessions(res: Response, filter: AgentInvocationListSessionsParams): AgentInvocationListSessionsResult {
  const identity = { provider: res.provider, tier: res.tier };
  const invalid: AgentInvocationListSessionsResult = { ...identity, ok: false, sessions: [], error: failure(res) };
  if (!res.ok || !object(res.result) || !Array.isArray(res.result.sessions)) return invalid;
  const sessions: AgentInvocationSessionRecord[] = [];
  const seen = new Set<string>();
  for (const s of res.result.sessions as readonly unknown[]) {
    if (!object(s) || !identifier(s.sessionId) || !identifier(s.target) || !identifier(s.harness) || seen.has(s.sessionId) ||
        (s.status !== 'active' && s.status !== 'idle' && s.status !== 'completed' && s.status !== 'failed' && s.status !== 'unknown')) {
      return invalid;
    }
    seen.add(s.sessionId);
    if ((filter.target && s.target !== filter.target) || (filter.status && s.status !== filter.status)) continue;
    sessions.push({ id: s.sessionId, sessionId: s.sessionId, target: s.target, harness: s.harness, status: s.status,
      updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : null });
  }
  return { ...identity, ok: true, sessions: sessions.slice(0, filter.limit ?? 20) };
}
