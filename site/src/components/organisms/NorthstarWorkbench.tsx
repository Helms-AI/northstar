import { Chip } from '@helms-ai/ui';
import { TIERS, type RoadmapStep, type StepHorizon, type StepTier } from '../../../../lib/core/types.mts';
import type { ExplorerState, WebhookSamplePreset } from '../../state/roadmapExplorerFacade';
import { ScorecardCard } from '../molecules/ScorecardCard';
import { StepInspectorCard } from '../molecules/StepInspectorCard';
import { InteractiveDagSvg } from './InteractiveDagSvg';
import { WebhookRouterWorkbench } from './WebhookRouterWorkbench';

export interface NorthstarWorkbenchProps {
  readonly state: ExplorerState;
  readonly selectedStep: RoadmapStep | null;
  readonly onSelectStep: (stepId: string) => void;
  readonly onFilterTier: (tier: StepTier | 'all') => void;
  readonly onFilterHorizon: (horizon: StepHorizon | 'all') => void;
  readonly onTogglePin: (stepId: string) => void;
  readonly onPromote: (stepId: string) => void;
  readonly onUndo: () => void;
  readonly onSimulateWebhook: (preset: WebhookSamplePreset) => void;
}

/** Atomic Design — Organism: Interactive Northstar Roadmap DAG + Webhook Router Workbench. */
export function NorthstarWorkbench({
  state,
  selectedStep,
  onSelectStep,
  onFilterTier,
  onTogglePin,
  onPromote,
  onUndo,
  onSimulateWebhook,
}: NorthstarWorkbenchProps) {
  const filteredSteps = state.registry.steps.filter((step) => {
    if (state.tierFilter !== 'all' && step.tier !== state.tierFilter) return false;
    if (state.horizonFilter !== 'all' && step.horizon !== state.horizonFilter) return false;
    return true;
  });

  return (
    <div className="ns-workbench-wrap">
      <div className="ns-grid-scorecard">
        {state.analysis.scorecard.map((row) => (
          <ScorecardCard key={row.id} row={row} />
        ))}
      </div>

      <div className="ns-filter-row" role="group" aria-label="Filter roadmap steps by tier">
        <div className="ns-chip-group">
          <Chip
            as="button"
            tone={state.tierFilter === 'all' ? 'brand' : 'neutral'}
            onClick={() => onFilterTier('all')}
          >
            all ({state.registry.steps.length})
          </Chip>
          {TIERS.map((tier) => (
            <Chip
              key={tier}
              as="button"
              tone={state.tierFilter === tier ? 'brand' : 'neutral'}
              onClick={() => onFilterTier(tier)}
            >
              {tier}
            </Chip>
          ))}
        </div>
        <div className="ns-mono ns-muted">
          critical path: {state.analysis.criticalPath.join(' → ') || 'none'}
        </div>
      </div>

      <div className="ns-split-layout">
        <InteractiveDagSvg
          steps={filteredSteps}
          analysis={state.analysis}
          selectedStepId={state.selectedStepId}
          onSelectStep={onSelectStep}
        />
        <StepInspectorCard
          step={selectedStep}
          onTogglePin={onTogglePin}
          onPromote={onPromote}
          canUndo={state.historyDepth > 1}
          onUndo={onUndo}
        />
      </div>

      <WebhookRouterWorkbench
        decision={state.lastWebhookDecision}
        onSimulate={onSimulateWebhook}
      />
    </div>
  );
}
