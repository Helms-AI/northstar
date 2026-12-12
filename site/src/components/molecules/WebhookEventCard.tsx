import type { ReactElement } from 'react';
import { StatePill, Tag, type Tone } from '@helms-ai/ui';
import type { WebhookRoutingDecision } from '../../../../lib/core/webhook-router.mts';

export interface WebhookEventCardProps {
  readonly decision: WebhookRoutingDecision | null;
}

/** Atomic Design — Molecule: Displays an EIP Content-Based Webhook Router decision. */
export function WebhookEventCard({ decision }: WebhookEventCardProps): ReactElement {
  if (!decision) {
    return (
      <div className="panel panel-b ns-webhook-panel" aria-live="polite">
        <div className="label">WEBHOOK ROUTER OUTPUT</div>
        <p className="ns-muted" style={{ margin: 0 }}>
          Trigger any GitHub Webhook event preset to execute the browser-native EIP Content-Based Router and inspect Recipient List dispatches.
        </p>
      </div>
    );
  }

  const tone: Tone = !decision.ok ? 'crit' : decision.accepted ? 'ok' : decision.filteredBotLoop ? 'warn' : 'neutral';
  const statusLabel = !decision.ok
    ? 'rejected'
    : decision.accepted
      ? 'routed'
      : decision.filteredBotLoop
        ? 'filtered (anti-loop)'
        : decision.duplicate
          ? 'duplicate'
          : 'noop';

  return (
    <div className="panel panel-b ns-webhook-panel" aria-live="polite">
      <div className="ns-scorecard-head">
        <span className="ns-mono">
          <strong>{decision.ruleMatched}</strong>
        </span>
        <StatePill tone={tone}>{statusLabel}</StatePill>
      </div>
      <div className="ns-muted ns-mono">
        event={decision.envelope.payload.event} · actor={decision.envelope.payload.actor} · correlationId={decision.envelope.correlationId}
      </div>

      {decision.dispatches.length === 0 ? (
        <p className="ns-muted" style={{ margin: 0 }}>
          No downstream dispatches emitted (safely intercepted before invoking agents).
        </p>
      ) : (
        <ul className="ns-dispatch-list">
          {decision.dispatches.map((d, idx) => (
            <li key={`${d.target}-${idx}`} className="ns-dispatch-item">
              <div className="ns-inspector-badges">
                <Tag>{d.target}</Tag>
                <Tag>{d.priority}</Tag>
                <Tag>{d.autonomyMode}</Tag>
                {d.agentBusRoom && <Tag>room:{d.agentBusRoom}</Tag>}
                {d.stepId && <Tag>{d.stepId}</Tag>}
              </div>
              <div>{d.reason}</div>
              {d.githubActions && d.githubActions.length > 0 && (
                <div className="ns-muted ns-mono">actions: {d.githubActions.join(' → ')}</div>
              )}
              {d.focusPrompt && <div className="ns-muted">focus: “{d.focusPrompt}”</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
