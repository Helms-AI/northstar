// GoF Strategy / Command registry wiring every WebhookGitHubAction emitted by
// DEFAULT_WEBHOOK_RULES and northstar-webhook-event repository_dispatch payloads
// to real NorthstarRuntimeFacade operations.

import { checkPayload, repositoryKey, requireIsolation } from '../core/repository-isolation.mts';
import { isAutonomyMode, type AutonomyMode, type RoadmapRegistry, type WikiProjectionMode } from '../core/types.mts';
import {
  isSupportedWebhookGitHubAction,
  type WebhookDispatchAction,
  type WebhookGitHubAction,
  type WebhookRouteTarget,
  type WebhookRoutingDecision,
} from '../core/webhook-router.mts';

export interface WebhookRuntimeResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

export interface WebhookHarvestResult extends WebhookRuntimeResult {
  readonly pendingImport?: boolean | undefined;
  readonly storageRevision?: string | null | undefined;
  readonly registry?: RoadmapRegistry | undefined;
}

export interface WebhookActionRuntimePort {
  reconcileWiki(options: {
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly dryRun?: boolean | undefined;
    readonly push?: boolean | undefined;
  }): WebhookRuntimeResult;
  harvest(options: {
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly projectNumber?: string | null | undefined;
  }): WebhookHarvestResult;
  syncAllSurfaces(options: {
    readonly repoPath?: string | undefined;
    readonly repo?: string | null | undefined;
    readonly registry: RoadmapRegistry;
    readonly baseRevision?: string | null | undefined;
    readonly humanStepId?: string | undefined;
    readonly wikiMode?: WikiProjectionMode | undefined;
    readonly autonomyMode?: AutonomyMode | undefined;
    readonly projectNumber?: string | null | undefined;
    readonly dryRun?: boolean | undefined;
    readonly push?: boolean | undefined;
  }): WebhookRuntimeResult;
}

export interface WebhookActionContext {
  readonly repo: string;
  readonly repoPath?: string | undefined;
  readonly dispatch: WebhookDispatchAction;
  readonly wikiMode?: WikiProjectionMode | undefined;
  readonly projectNumber?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly push?: boolean | undefined;
}

export interface WebhookActionOutcome {
  readonly action: WebhookGitHubAction | string;
  readonly stepId: string | null;
  readonly ok: boolean;
  readonly detail: string;
}

export interface WebhookSkippedDispatch {
  readonly target: WebhookDispatchAction['target'];
  readonly reason: string;
}

export interface WebhookExecutionReport {
  readonly ok: boolean;
  readonly repo: string;
  readonly deliveryId: string;
  readonly ruleMatched: string;
  readonly executed: readonly WebhookActionOutcome[];
  readonly skipped: readonly WebhookSkippedDispatch[];
}

export type WebhookActionHandler = (
  ctx: WebhookActionContext,
  runtime: WebhookActionRuntimePort,
) => WebhookActionOutcome;

function runReconcileWiki(ctx: WebhookActionContext, runtime: WebhookActionRuntimePort): WebhookActionOutcome {
  const result = runtime.reconcileWiki({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    wikiMode: ctx.wikiMode ?? 'auto',
    dryRun: ctx.dryRun,
    push: ctx.push,
  });
  return {
    action: 'reconcile-wiki',
    stepId: ctx.dispatch.stepId ?? null,
    ok: result.ok,
    detail: result.ok ? 'Reconciled canonical branch and GitHub Wiki.' : (result.error ?? 'Wiki reconcile failed.'),
  };
}

function runHarvestRoadmap(ctx: WebhookActionContext, runtime: WebhookActionRuntimePort): WebhookActionOutcome {
  const result = runtime.harvest({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    wikiMode: ctx.wikiMode ?? 'auto',
    projectNumber: ctx.projectNumber ?? null,
  });
  return {
    action: 'harvest-roadmap',
    stepId: ctx.dispatch.stepId ?? null,
    ok: result.ok,
    detail: result.ok ? 'Harvested GitHub issue facts, hierarchy, and evidence.' : (result.error ?? 'Harvest failed.'),
  };
}

function runSyncProjectV2(ctx: WebhookActionContext, runtime: WebhookActionRuntimePort): WebhookActionOutcome {
  const projectNumber = ctx.projectNumber ?? 'auto';
  const harvested = runtime.harvest({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    wikiMode: ctx.wikiMode ?? 'auto',
    projectNumber,
  });
  if (!harvested.ok || !harvested.registry) {
    return {
      action: 'sync-project-v2',
      stepId: ctx.dispatch.stepId ?? null,
      ok: false,
      detail: harvested.error ?? 'Harvest failed before Projects v2 sync.',
    };
  }
  if (harvested.pendingImport) {
    return {
      action: 'sync-project-v2',
      stepId: ctx.dispatch.stepId ?? null,
      ok: false,
      detail: 'Pending Wiki trajectory import detected; reconcile Wiki before syncing Projects v2.',
    };
  }
  const synced = runtime.syncAllSurfaces({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    registry: harvested.registry,
    baseRevision: harvested.storageRevision ?? null,
    wikiMode: ctx.wikiMode ?? 'auto',
    autonomyMode: ctx.dispatch.autonomyMode,
    projectNumber,
    dryRun: ctx.dryRun,
    push: ctx.push,
  });
  return {
    action: 'sync-project-v2',
    stepId: ctx.dispatch.stepId ?? null,
    ok: synced.ok,
    detail: synced.ok ? 'Reconciled roadmap human pins and Projects v2 fields.' : (synced.error ?? 'Projects v2 sync failed.'),
  };
}

function runPromoteStep(ctx: WebhookActionContext, runtime: WebhookActionRuntimePort): WebhookActionOutcome {
  const stepId = ctx.dispatch.stepId ?? null;
  if (!stepId) {
    return {
      action: 'promote-step',
      stepId: null,
      ok: false,
      detail: 'Missing stepId for promote-step action.',
    };
  }
  const harvested = runtime.harvest({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    wikiMode: ctx.wikiMode ?? 'auto',
    projectNumber: ctx.projectNumber ?? null,
  });
  if (!harvested.ok || !harvested.registry) {
    return {
      action: 'promote-step',
      stepId,
      ok: false,
      detail: harvested.error ?? 'Harvest failed before promoting step.',
    };
  }
  if (harvested.pendingImport) {
    return {
      action: 'promote-step',
      stepId,
      ok: false,
      detail: 'Pending Wiki trajectory import detected; reconcile Wiki before promoting step.',
    };
  }
  const idx = harvested.registry.steps.findIndex((step) => step.id === stepId);
  if (idx < 0) {
    return {
      action: 'promote-step',
      stepId,
      ok: false,
      detail: `Step ${stepId} was not found in the canonical registry.`,
    };
  }
  const updatedSteps = harvested.registry.steps.map((step, i) =>
    i === idx ? { ...step, tier: 'very-important' as const, human_pin: true } : step,
  );
  const synced = runtime.syncAllSurfaces({
    repoPath: ctx.repoPath,
    repo: ctx.repo,
    registry: { ...harvested.registry, steps: updatedSteps },
    baseRevision: harvested.storageRevision ?? null,
    humanStepId: stepId,
    wikiMode: ctx.wikiMode ?? 'auto',
    autonomyMode: ctx.dispatch.autonomyMode,
    projectNumber: ctx.projectNumber ?? null,
    dryRun: ctx.dryRun,
    push: ctx.push,
  });
  return {
    action: 'promote-step',
    stepId,
    ok: synced.ok,
    detail: synced.ok ? `Promoted ${stepId} to very-important with human_pin.` : (synced.error ?? 'Step promotion failed.'),
  };
}

/** Exhaustive compile-time handler map for every WebhookGitHubAction. */
export const WEBHOOK_ACTION_HANDLERS: Readonly<Record<WebhookGitHubAction, WebhookActionHandler>> = Object.freeze({
  'reconcile-wiki': runReconcileWiki,
  'harvest-roadmap': runHarvestRoadmap,
  'sync-project-v2': runSyncProjectV2,
  'promote-step': runPromoteStep,
});

export interface RepositoryDispatchClientPayload {
  readonly repo?: string | undefined;
  readonly delivery_id: string;
  readonly rule_matched: string;
  readonly coalesced_count?: number | undefined;
  readonly dispatches: readonly WebhookDispatchAction[];
}

export type WebhookDispatchEnvelopeInput = WebhookRoutingDecision | RepositoryDispatchClientPayload;

function isRoutingDecision(input: WebhookDispatchEnvelopeInput): input is WebhookRoutingDecision {
  return 'envelope' in input;
}

/** A payload validation error whose message is safe to show to the caller. */
export class WebhookPayloadError extends Error {
  override readonly name = 'WebhookPayloadError';
}

const VALID_ROUTE_TARGETS = new Set<WebhookRouteTarget>([
  'tri-agent-swarm',
  'codex-reality-auditor',
  'claude-strategist',
  'github-fast-path-sync',
  'agent-bus-room',
  'antigravity-wakeup',
  'github-repository-dispatch',
  'debounce-aggregator',
  'dead-letter',
  'noop',
]);

const VALID_PRIORITIES = new Set<WebhookDispatchAction['priority']>(['immediate', 'normal', 'batched']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new WebhookPayloadError(`Invalid webhook dispatch payload: expected non-empty string for ${label}.`);
  }
  return value;
}

function parseDispatchAction(raw: unknown, index: number): WebhookDispatchAction {
  if (!isPlainObject(raw)) {
    throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}] must be an object.`);
  }
  const target = raw.target;
  if (typeof target !== 'string' || !VALID_ROUTE_TARGETS.has(target as WebhookRouteTarget)) {
    throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].target is invalid.`);
  }
  const priority = raw.priority;
  if (typeof priority !== 'string' || !VALID_PRIORITIES.has(priority as WebhookDispatchAction['priority'])) {
    throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].priority is invalid.`);
  }
  const autonomyMode = raw.autonomyMode;
  if (typeof autonomyMode !== 'string' || !isAutonomyMode(autonomyMode)) {
    throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].autonomyMode is invalid.`);
  }
  const repo = nonEmptyString(raw.repo, `dispatches[${index}].repo`);
  const reason = nonEmptyString(raw.reason, `dispatches[${index}].reason`);

  let stepId: string | null | undefined;
  if (raw.stepId !== undefined && raw.stepId !== null) {
    if (typeof raw.stepId !== 'string') {
      throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].stepId must be a string or null.`);
    }
    stepId = raw.stepId;
  } else {
    stepId = raw.stepId;
  }

  let focusPrompt: string | undefined;
  if (raw.focusPrompt !== undefined) {
    if (typeof raw.focusPrompt !== 'string') {
      throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].focusPrompt must be a string.`);
    }
    focusPrompt = raw.focusPrompt;
  }

  let agentBusRoom: string | undefined;
  if (raw.agentBusRoom !== undefined) {
    if (typeof raw.agentBusRoom !== 'string') {
      throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].agentBusRoom must be a string.`);
    }
    agentBusRoom = raw.agentBusRoom;
  }

  let githubActions: readonly WebhookGitHubAction[] | undefined;
  if (raw.githubActions !== undefined) {
    if (!Array.isArray(raw.githubActions)) {
      throw new WebhookPayloadError(`Invalid webhook dispatch payload: dispatches[${index}].githubActions must be an array.`);
    }
    const parsedActions: WebhookGitHubAction[] = [];
    for (let j = 0; j < raw.githubActions.length; j += 1) {
      const entry = raw.githubActions[j];
      if (!isSupportedWebhookGitHubAction(entry)) {
        throw new Error(
          `Invalid webhook dispatch payload: dispatches[${index}].githubActions[${j}] is not a supported action.`,
        );
      }
      parsedActions.push(entry);
    }
    githubActions = parsedActions;
  }

  return {
    target: target as WebhookRouteTarget,
    priority: priority as WebhookDispatchAction['priority'],
    autonomyMode,
    repo,
    reason,
    stepId,
    focusPrompt,
    agentBusRoom,
    githubActions,
  };
}

/**
 * Runtime validator for CLI and repository_dispatch webhook execution inputs.
 * Accepts either a WebhookRoutingDecision or a `northstar-webhook-event` client_payload.
 */
export function parseWebhookDispatchEnvelope(input: unknown): WebhookDispatchEnvelopeInput {
  if (!isPlainObject(input)) {
    throw new WebhookPayloadError('Invalid webhook dispatch payload: expected a JSON object.');
  }
  if (!Array.isArray(input.dispatches)) {
    throw new WebhookPayloadError('Invalid webhook dispatch payload: missing dispatches array.');
  }
  const dispatches = input.dispatches.map((entry, idx) => parseDispatchAction(entry, idx));

  if ('envelope' in input) {
    if (!isPlainObject(input.envelope)) {
      throw new WebhookPayloadError('Invalid webhook dispatch payload: envelope must be an object.');
    }
    const correlationId = nonEmptyString(input.envelope.correlationId, 'envelope.correlationId');
    const ruleMatched = nonEmptyString(input.ruleMatched, 'ruleMatched');
    return {
      delivery_id: correlationId,
      rule_matched: ruleMatched,
      dispatches,
    };
  }

  const deliveryId = nonEmptyString(input.delivery_id, 'delivery_id');
  const ruleMatched = nonEmptyString(input.rule_matched, 'rule_matched');
  if (input.repo !== undefined && typeof input.repo !== 'string') {
    throw new WebhookPayloadError('Invalid webhook dispatch payload: repo must be a string when provided.');
  }
  if (input.coalesced_count !== undefined && (typeof input.coalesced_count !== 'number' || !Number.isInteger(input.coalesced_count) || input.coalesced_count < 1)) {
    throw new WebhookPayloadError('Invalid webhook dispatch payload: coalesced_count must be a positive integer.');
  }
  return {
    repo: input.repo,
    delivery_id: deliveryId,
    rule_matched: ruleMatched,
    coalesced_count: input.coalesced_count,
    dispatches,
  };
}

export interface ExecuteWebhookOptions {
  readonly repo: string;
  readonly repoPath?: string | undefined;
  readonly wikiMode?: WikiProjectionMode | undefined;
  readonly projectNumber?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly push?: boolean | undefined;
}

/**
 * Execute all wired GitHub actions from either a WebhookRoutingDecision or a
 * `northstar-webhook-event` repository_dispatch client_payload.
 */
export function executeWebhookDispatches(
  input: WebhookDispatchEnvelopeInput,
  runtime: WebhookActionRuntimePort,
  options: ExecuteWebhookOptions,
): WebhookExecutionReport {
  checkPayload(options.repo, input);
  const deliveryId = isRoutingDecision(input) ? input.envelope.correlationId : input.delivery_id;
  const ruleMatched = isRoutingDecision(input) ? input.ruleMatched : input.rule_matched;
  const dispatches = input.dispatches;

  const executed: WebhookActionOutcome[] = [];
  const skipped: WebhookSkippedDispatch[] = [];
  const seen = new Set<string>();

  for (const dispatch of dispatches) {
    requireIsolation(repositoryKey(dispatch.repo) === repositoryKey(options.repo));
    const actions = dispatch.githubActions ?? [];
    if (actions.length === 0) {
      skipped.push({
        target: dispatch.target,
        reason: 'No GitHub runtime actions declared on this dispatch target.',
      });
      continue;
    }
    for (const action of actions) {
      const dedupeKey = `${action}:${dispatch.stepId ?? ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      if (!isSupportedWebhookGitHubAction(action)) {
        executed.push({
          action: String(action),
          stepId: dispatch.stepId ?? null,
          ok: false,
          detail: `Unsupported webhook action: ${String(action)}`,
        });
        continue;
      }
      const handler = WEBHOOK_ACTION_HANDLERS[action];
      executed.push(
        handler(
          {
            repo: options.repo,
            repoPath: options.repoPath,
            dispatch,
            wikiMode: options.wikiMode,
            projectNumber: options.projectNumber,
            dryRun: options.dryRun,
            push: options.push,
          },
          runtime,
        ),
      );
    }
  }

  return {
    ok: executed.every((entry) => entry.ok),
    repo: options.repo,
    deliveryId,
    ruleMatched,
    executed,
    skipped,
  };
}
