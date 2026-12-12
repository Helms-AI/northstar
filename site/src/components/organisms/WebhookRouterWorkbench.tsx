import type { ReactElement } from 'react';
import { Button } from '@helms-ai/ui';
import type { WebhookRoutingDecision } from '../../../../lib/core/webhook-router.mts';
import { WEBHOOK_SAMPLE_PRESETS, type WebhookSamplePreset } from '../../state/roadmapExplorerFacade';
import { WebhookEventCard } from '../molecules/WebhookEventCard';

export interface WebhookRouterWorkbenchProps {
  readonly decision: WebhookRoutingDecision | null;
  readonly onSimulate: (preset: WebhookSamplePreset) => void;
}

/** Atomic Design — Organism: Live EIP Content-Based Webhook Router workbench. */
export function WebhookRouterWorkbench({ decision, onSimulate }: WebhookRouterWorkbenchProps): ReactElement {
  return (
    <div className="ns-webhook-grid" aria-label="Webhook Router Simulator">
      <div className="panel panel-b ns-webhook-panel">
        <div className="label">EVENT-DRIVEN EIP WEBHOOK PROCESSOR</div>
        <p className="ns-muted" style={{ margin: 0 }}>
          Simulate real GitHub Webhooks through Northstar’s browser/Cloudflare-Worker-native Content-Based Router to inspect agent wakeups, fast-path syncs, and anti-loop filtering.
        </p>
        <div className="ns-chip-group">
          {WEBHOOK_SAMPLE_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              variant="secondary"
              onClick={() => onSimulate(preset)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>

      <WebhookEventCard decision={decision} />
    </div>
  );
}
