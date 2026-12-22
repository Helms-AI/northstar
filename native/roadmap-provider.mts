// Answers one roadmap request with one reply. It is pure: it opens no file and has no network.
// native/build.mts embeds this file and the lib/core modules it uses in the binary.

import {
  isObject, isOperation, OPERATION_INPUTS, parseInput, Refusal, ROADMAP_CONTRACT, ROADMAP_CONTRACT_VERSION, type JsonObject, type OperationName,
  type RoadmapOperations,
} from './roadmap-contract.mts';
import { OPERATIONS, ROADMAP_PROVIDER_ID } from './roadmap-operations.mts';

/** One megabyte. native/main.swift stops reading at the same size. */
export const MAX_PROVIDER_INPUT_BYTES = 1_048_576;
export const MAX_PROVIDER_OUTPUT_BYTES = 1_048_576;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
/** Used when the request has no ID that a reply can repeat. */
const UNKNOWN_ID = 'invalid';

export interface ProviderOffer {
  readonly id: string;
  readonly contract: string;
  readonly contractVersion: string;
  readonly operations: readonly string[];
}

/** Supplied when the provider is built, so the engine never hard-codes a consumer's identity. */
export interface ProviderIdentity {
  readonly pluginID: string;
  readonly version: string;
  readonly offers: readonly ProviderOffer[];
}

export interface ProviderReply {
  readonly exitCode: 0 | 64;
  readonly output: string;
}

const REJECTED: ProviderReply = { exitCode: 64, output: '' };

function parseObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function hasExactKeys(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Counts bytes from code points, because QuickJS has no TextEncoder. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function accept(value: object): ProviderReply {
  return { exitCode: 0, output: JSON.stringify(value) };
}

const headerFor = (id: string): object => ({ spi: '0.2', id, provider: ROADMAP_PROVIDER_ID, contractVersion: ROADMAP_CONTRACT_VERSION });
const requestID = ({ id }: JsonObject): string => (typeof id === 'string' && id !== '' ? id : UNKNOWN_ID);

function refuse(id: string, { code, message }: Refusal): ProviderReply {
  return accept({ ...headerFor(id), ok: false, error: { code, message, retryable: false } });
}

const tooLarge = (): Refusal => new Refusal('ROADMAP_TOO_LARGE', `A message can hold at most ${MAX_PROVIDER_INPUT_BYTES} bytes.`);

/** True when a dependency chain is too long to follow. QuickJS and Node use different names for this. */
const ranOut = (error: unknown): boolean => error instanceof Error && (error instanceof RangeError || error.name === 'InternalError');

/** Replaces a reply that is too large. A long request ID can also be the cause, so the last resort leaves it out. */
function fit(reply: ProviderReply, id: string, wrap: (reply: ProviderReply) => ProviderReply): ProviderReply {
  for (const candidate of [() => reply, () => refuse(id, tooLarge())]) {
    const wrapped = wrap(candidate());
    if (utf8Length(wrapped.output) <= MAX_PROVIDER_OUTPUT_BYTES) return wrapped;
  }
  return wrap(refuse(UNKNOWN_ID, tooLarge()));
}

function perform<K extends OperationName>(op: K, params: unknown): RoadmapOperations[K]['result'] {
  return OPERATIONS[op](parseInput(OPERATION_INPUTS[op], params));
}

function answerDirect(request: JsonObject): ProviderReply {
  const { spi, contract, op, params } = request;
  const id = requestID(request);
  try {
    if (spi !== '0.2' || request['id'] !== id || contract !== ROADMAP_CONTRACT || typeof op !== 'string') {
      throw new Refusal('INVALID_PARAMS', 'The protocol, contract, operation or request ID is wrong.');
    }
    if (!isOperation(op)) throw new Refusal('UNSUPPORTED_OP', 'The roadmap contract has no such operation.');
    return accept({ ...headerFor(id), ok: true, result: perform(op, params) });
  } catch (error) {
    if (error instanceof Refusal) return refuse(id, error);
    if (ranOut(error)) return refuse(id, new Refusal('ROADMAP_TOO_LARGE', 'The roadmap links too many steps in one chain.'));
    throw error;
  }
}

function answerWorker(request: JsonObject): ProviderReply {
  const { schema, id, operation, text } = request;
  if (!hasExactKeys(request, ['schema', 'id', 'operation', 'text']) || typeof id !== 'string' || !UUID.test(id) ||
    !isObject(operation) || !hasExactKeys(operation, ['contract', 'version', 'name']) || operation['contract'] !== ROADMAP_CONTRACT ||
    operation['version'] !== ROADMAP_CONTRACT_VERSION || typeof operation['name'] !== 'string' || !isOperation(operation['name']) ||
    typeof text !== 'string') return REJECTED;
  const inner = parseObject(text);
  if (!inner || inner['op'] !== operation['name']) return REJECTED;
  // The envelope already names the contract, so the inner request can leave it out.
  const reply = answerDirect(Object.hasOwn(inner, 'contract') ? inner : { ...inner, contract: ROADMAP_CONTRACT });
  return fit(reply, requestID(inner), ({ output }) => accept({ schema, id, operation, text: output }));
}

function answerLifecycle(request: JsonObject, identity: ProviderIdentity): ProviderReply {
  const { phase, nonce, artifactDigest } = request;
  if (!hasExactKeys(request, ['schema', 'phase', 'nonce', 'artifactDigest']) || (phase !== 'handshake' && phase !== 'health') ||
    typeof nonce !== 'string' || !UUID.test(nonce) || typeof artifactDigest !== 'string' || !SHA256.test(artifactDigest)) return REJECTED;
  const { pluginID, version, offers } = identity;
  const operations = offers.flatMap((offer) => offer.operations.map((operation) => ({
    contractID: offer.contract, version: offer.contractVersion, operation,
  })));
  return accept({ ...request, pluginID, version, offers, operations, healthy: true });
}

export function handleProviderInput(input: string, identity: ProviderIdentity): ProviderReply {
  if (utf8Length(input) > MAX_PROVIDER_INPUT_BYTES) return refuse(UNKNOWN_ID, tooLarge());
  const request = parseObject(input);
  if (!request) return refuse(UNKNOWN_ID, new Refusal('INVALID_PARAMS', 'The request is not a JSON object.'));
  switch (request['schema']) {
    case 'workshop-worker@1': return answerWorker(request);
    case 'workshop-lifecycle-probe@1': return answerLifecycle(request, identity);
    case undefined: return fit(answerDirect(request), requestID(request), (reply) => reply);
    default: return REJECTED;
  }
}
