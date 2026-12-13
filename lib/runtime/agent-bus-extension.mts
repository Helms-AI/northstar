import { checkPayload, repositoryRoom, requireIsolation } from '../core/repository-isolation.mts';
import { workspaceRepo, workspaceSpool } from './workspace.mts';
// Native Messaging Extension Bridge (`agent-messaging@1` SPI-first with SubprocessProtocolVersion = 1 fallback).
// Attaches Northstar to messaging backbones via `agent-messaging@1` SPI (`send`, `rooms`, `peers`)
// and preserves backward-compatible JSON-RPC 2.0 v1 SubprocessExtension framing with crash-safe
// disk-backed inbound spooling (ackInbound deletes, nackInbound requeues).

import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CORE_VERSION } from '../core/types.mts';
import type { WebhookRoutingDecision } from '../core/webhook-router.mts';
import { SpiAgentMessagingAdapter, type AgentMessagingPort } from './spi-port.mts';

export const AGENT_BUS_SUBPROCESS_PROTOCOL_VERSION = 1 as const;

export interface MessagingBackboneEvent {
  readonly seq?: number;
  readonly cursor?: string;
  readonly kind: string;
  readonly ts?: string;
  readonly source?: string;
  readonly envelope?: {
    readonly id?: string;
    readonly from?: string;
    readonly room?: string;
    readonly marker?: string;
    readonly subject?: string;
    readonly body?: string;
    readonly via?: readonly string[];
    readonly fields?: Record<string, unknown>;
  };
  readonly data?: Record<string, unknown>;
}

export type AgentBusBackboneEvent = MessagingBackboneEvent;

export interface MessagingInboundItem {
  readonly id: string;
  readonly kind: string;
  readonly sender_kind: string;
  readonly cursor_key?: string;
  readonly cursor?: string;
  readonly envelope: {
    readonly id: string;
    readonly from: string;
    readonly to: readonly string[];
    readonly room: string;
    readonly marker: string;
    readonly subject: string;
    readonly body: string;
    readonly via: readonly string[];
    readonly fields?: Record<string, unknown>;
  };
}

export type AgentBusInboundItem = MessagingInboundItem;

export interface ExtensionWorkerOptions {
  readonly extensionName?: string | undefined;
  readonly spoolPath?: string | undefined;
  readonly messagingPort?: AgentMessagingPort | undefined;
  readonly onBackboneEvent?: ((event: MessagingBackboneEvent) => Promise<void> | void) | undefined;
}

export interface SpiMessagingDispatchOutcome {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly fallback: boolean;
  readonly room: string;
  readonly target: string;
  readonly messageId: string | null;
  readonly error?: string | undefined;
}

/**
 * EIP Channel Adapter: routes WebhookRoutingDecision dispatches through the active
 * `agent-messaging@1` SPI provider (`rooms` + `send`), returning clean fallback outcomes
 * when zero messaging providers are installed.
 */
export async function dispatchWebhookDecisionViaSpi(
  decision: WebhookRoutingDecision,
  messagingPort: AgentMessagingPort = new SpiAgentMessagingAdapter(),
): Promise<readonly SpiMessagingDispatchOutcome[]> {
  if (!decision.accepted) return [];
  checkPayload(workspaceRepo(), decision);
  const status = await messagingPort.status();
  const knownRooms = status.available ? await messagingPort.rooms() : { rooms: [] };
  const roomIds = new Set(knownRooms.rooms.map((r) => r.id));
  const outcomes: SpiMessagingDispatchOutcome[] = [];

  for (const dispatch of decision.dispatches) {
    if (dispatch.target !== 'agent-bus-room' && dispatch.target !== 'tri-agent-swarm') continue;
    const room = repositoryRoom(dispatch.repo);
    const body = [
      `[Northstar] ${decision.ruleMatched} on ${dispatch.repo}`,
      `Target: ${dispatch.target} (priority=${dispatch.priority}, autonomy=${dispatch.autonomyMode})`,
      `Reason: ${dispatch.reason}`,
      dispatch.focusPrompt ? `Focus: ${dispatch.focusPrompt}` : null,
      roomIds.has(room) ? `RoomStatus: active` : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const sent = await messagingPort.send({
      to: `room:${room}`,
      room,
      body,
      correlationId: decision.envelope.correlationId,
    });
    outcomes.push({
      ok: sent.ok && sent.delivered,
      provider: sent.provider,
      fallback: sent.fallback,
      room,
      target: dispatch.target,
      messageId: sent.messageId,
      error: sent.error,
    });
  }
  return outcomes;
}

/**
 * GoF Adapter + EIP Channel Adapter implementing agent-bus's JSON-RPC 2.0 v1
 * SubprocessExtension protocol (`initialize`, `event`, `eventBatch`, `pollInbound`,
 * `ackInbound`, `nackInbound`, `health`, `shutdown`) with optional crash-safe spool file.
 */
export class AgentBusSubprocessWorker {
  readonly #sessionRepo = workspaceRepo();
  #extensionName: string;
  #mode = 'bridge';
  #backbone = 'nats';
  #initialized = false;
  #deliveredCount = 0;
  #ackedCount = 0;
  #nackedCount = 0;
  readonly #spoolPath: string | undefined;
  readonly #spoolInput: string | undefined;
  readonly #messagingPort: AgentMessagingPort | undefined;
  readonly #inboundQueue: AgentBusInboundItem[] = [];
  readonly #inFlight = new Map<string, AgentBusInboundItem>();
  readonly #onBackboneEvent: ((event: AgentBusBackboneEvent) => Promise<void> | void) | undefined;

  constructor(options: ExtensionWorkerOptions = {}) {
    this.#extensionName = options.extensionName ?? 'northstar-bridge';
    this.#spoolInput = options.spoolPath;
    this.#spoolPath = options.spoolPath ? workspaceSpool(options.spoolPath) : undefined;
    this.#messagingPort = options.messagingPort;
    this.#onBackboneEvent = options.onBackboneEvent;
    this.#loadSpool();
  }

  /** Dispatch accepted webhook actions directly through `agent-messaging@1` SPI with spool fallback. */
  async dispatchViaSpiOrSpool(decision: WebhookRoutingDecision): Promise<{
    readonly spiDispatched: readonly SpiMessagingDispatchOutcome[];
    readonly spooled: readonly MessagingInboundItem[];
  }> {
    workspaceRepo(process.cwd(), this.#sessionRepo);
    if (this.#messagingPort) {
      const spiDispatched = await dispatchWebhookDecisionViaSpi(decision, this.#messagingPort);
      if (spiDispatched.length > 0 && spiDispatched.every((item) => item.ok)) {
        return { spiDispatched, spooled: [] };
      }
      const spooled = this.enqueueWebhookDecision(decision);
      return { spiDispatched, spooled };
    }
    return { spiDispatched: [], spooled: this.enqueueWebhookDecision(decision) };
  }

  #loadSpool(): void {
    if (!this.#spoolPath || !fs.existsSync(this.#spoolPath)) return;
    const repo = workspaceRepo();
    const parsed: unknown = JSON.parse(fs.readFileSync(this.#spoolPath, 'utf8'));
    checkPayload(repo, parsed);
    if (!Array.isArray(parsed)) throw new Error('Invalid repository spool');
    for (const item of parsed as AgentBusInboundItem[]) {
      const room = repositoryRoom(repo);
      requireIsolation(item.envelope?.room === room && item.envelope.to.length === 1 &&
        item.envelope.to[0] === 'room:' + room && item.cursor_key?.toLowerCase() === 'github:' + repo);
      this.#inboundQueue.push(item);
    }
  }

  #persistSpool(): void {
    if (!this.#spoolPath) return;
    requireIsolation(!!this.#spoolInput && workspaceSpool(this.#spoolInput) === this.#spoolPath);
    fs.mkdirSync(path.dirname(this.#spoolPath), { recursive: true });
    const allPending = [...this.#inFlight.values(), ...this.#inboundQueue];
    checkPayload(workspaceRepo(), allPending);
    const tmp = this.#spoolPath + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, `${JSON.stringify(allPending, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, this.#spoolPath);
  }

  enqueueWebhookDecision(decision: WebhookRoutingDecision): AgentBusInboundItem[] {
    if (!decision.accepted) return [];
    checkPayload(workspaceRepo(process.cwd(), this.#sessionRepo), decision);
    const created: AgentBusInboundItem[] = [];
    for (const dispatch of decision.dispatches) {
      if (dispatch.target !== 'agent-bus-room' && dispatch.target !== 'tri-agent-swarm') continue;
      const room = repositoryRoom(dispatch.repo);
      const id = `ns-${decision.envelope.correlationId}-${dispatch.target}`;
      if (this.#inFlight.has(id) || this.#inboundQueue.some((i) => i.id === id)) continue;
      const item: AgentBusInboundItem = {
        id,
        kind: 'post',
        sender_kind: 'extension',
        cursor_key: `github:${dispatch.repo}`,
        cursor: decision.envelope.correlationId,
        envelope: {
          id,
          from: this.#extensionName,
          to: [`room:${room}`],
          room,
          marker: dispatch.target === 'tri-agent-swarm' ? 'NORTHSTAR-SWARM' : 'NORTHSTAR-EVENT',
          subject: `[Northstar] ${decision.ruleMatched} on ${dispatch.repo}`,
          body: [
            `Rule: ${decision.ruleMatched}`,
            `Target: ${dispatch.target} (priority=${dispatch.priority}, autonomy=${dispatch.autonomyMode})`,
            `Reason: ${dispatch.reason}`,
            dispatch.focusPrompt ? `Focus: ${dispatch.focusPrompt}` : null,
          ]
            .filter((l): l is string => l !== null)
            .join('\n'),
          via: [this.#extensionName],
          fields: {
            repo: dispatch.repo,
            rule: decision.ruleMatched,
            target: dispatch.target,
            priority: dispatch.priority,
            autonomy_mode: dispatch.autonomyMode,
            step_id: dispatch.stepId ?? null,
          },
        },
      };
      this.#inboundQueue.push(item);
      created.push(item);
    }
    if (created.length > 0) this.#persistSpool();
    return created;
  }

  async handleMessage(msg: {
    readonly jsonrpc?: string;
    readonly id?: number | string | null;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
  }): Promise<Record<string, unknown> | null> {
    workspaceRepo(process.cwd(), this.#sessionRepo);
    const { id, method, params = {} } = msg;

    if (id === undefined || id === null) {
      if (method === 'ackInbound') {
        const ids = Array.isArray(params.ids) ? params.ids.map(String) : [];
        for (const itemId of ids) {
          this.#inFlight.delete(itemId);
        }
        this.#ackedCount += ids.length;
        this.#persistSpool();
      } else if (method === 'nackInbound') {
        const itemId = typeof params.id === 'string' ? params.id : '';
        const item = itemId ? this.#inFlight.get(itemId) : undefined;
        if (item) {
          this.#inFlight.delete(itemId);
          this.#inboundQueue.push(item);
          this.#persistSpool();
        }
        this.#nackedCount += 1;
      }
      return null;
    }

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
    const err = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

    if (method === 'initialize') {
      const proto = params.protocol_version;
      if (proto !== undefined && proto !== AGENT_BUS_SUBPROCESS_PROTOCOL_VERSION) {
        return err(-32602, `Unsupported protocol_version: ${String(proto)}`);
      }
      if (typeof params.extension === 'string' && params.extension) this.#extensionName = params.extension;
      if (typeof params.mode === 'string' && params.mode) this.#mode = params.mode;
      if (typeof params.backbone === 'string' && params.backbone) this.#backbone = params.backbone;
      this.#initialized = true;
      return ok({
        protocol_version: AGENT_BUS_SUBPROCESS_PROTOCOL_VERSION,
        capabilities: {
          replicate: true,
          ingest: true,
          rooms: true,
          tap: true,
          ui_enhance: false,
        },
        batch: true,
        poll_inbound: true,
      });
    }

    if (method === 'event' || method === 'eventBatch') {
      const repo = workspaceRepo();
      const events = method === 'event' ? [params.event] : params.events;
      if (!Array.isArray(events) || !events.every((event: AgentBusBackboneEvent) =>
        event?.envelope?.room === repositoryRoom(repo))) return err(-32602, 'Repository room required');
      checkPayload(repo, events);
    }
    if (method === 'event') {
      const ev = params.event as AgentBusBackboneEvent | undefined;
      if (ev && this.#onBackboneEvent) await this.#onBackboneEvent(ev);
      this.#deliveredCount += 1;
      return ok({ delivered: true, extension: this.#extensionName });
    }

    if (method === 'eventBatch') {
      const events = Array.isArray(params.events) ? (params.events as AgentBusBackboneEvent[]) : [];
      for (const ev of events) {
        if (this.#onBackboneEvent) await this.#onBackboneEvent(ev);
        this.#deliveredCount += 1;
      }
      return ok({ delivered: events.length, extension: this.#extensionName });
    }

    if (method === 'pollInbound') {
      const items = this.#inboundQueue.splice(0, this.#inboundQueue.length);
      for (const item of items) {
        this.#inFlight.set(item.id, item);
      }
      this.#persistSpool();
      return ok({ items });
    }

    if (method === 'health') {
      return ok({
        ok: this.#initialized,
        version: CORE_VERSION,
        extension: this.#extensionName,
        mode: this.#mode,
        backbone: this.#backbone,
        delivered: this.#deliveredCount,
        queued_inbound: this.#inboundQueue.length,
        in_flight: this.#inFlight.size,
        acked: this.#ackedCount,
        nacked: this.#nackedCount,
        durable_spool: Boolean(this.#spoolPath),
      });
    }

    if (method === 'shutdown') {
      this.#persistSpool();
      this.#initialized = false;
      return ok({ ok: true });
    }

    return err(-32601, `Unknown extension RPC method: ${String(method)}`);
  }
}

export async function serveAgentBusExtension(
  stream: Readable = process.stdin,
  output: Writable = process.stdout,
  options: ExtensionWorkerOptions = {},
): Promise<AgentBusSubprocessWorker> {
  const worker = new AgentBusSubprocessWorker(options);
  let buffer = Buffer.alloc(0);

  for await (const chunk of stream) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    buffer = Buffer.concat([buffer, piece]);
    for (;;) {
      const nl = buffer.indexOf(0x0a);
      if (nl < 0) break;
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const reply = await worker.handleMessage(msg);
      if (reply) output.write(`${JSON.stringify(reply)}\n`);
      if (msg.method === 'shutdown') return worker;
    }
  }
  return worker;
}

export { AgentBusSubprocessWorker as MessagingSubprocessBridge, serveAgentBusExtension as serveMessagingExtension };
