import type { ReactElement } from 'react';
import { Button, Tag } from '@helms-ai/ui';
import type { RoadmapStep } from '../../../../lib/core/types.mts';
import { StatusIndicator } from '../atoms/StatusIndicator';
import { TierChip } from '../atoms/TierChip';

export interface StepInspectorCardProps {
  readonly step: RoadmapStep | null;
  readonly onTogglePin: (stepId: string) => void;
  readonly onPromote: (stepId: string) => void;
  readonly canUndo: boolean;
  readonly onUndo: () => void;
}

/** Atomic Design — Molecule: Rich metadata & tri-agent consensus inspector card. */
export function StepInspectorCard({
  step,
  onTogglePin,
  onPromote,
  canUndo,
  onUndo,
}: StepInspectorCardProps): ReactElement {
  if (!step) {
    return (
      <aside className="panel panel-b ns-inspector" aria-label="Step inspector">
        <p className="ns-muted">Select any node in the Dependency DAG to inspect metadata, exit criteria, and tri-agent consensus.</p>
      </aside>
    );
  }

  const isDeferred = step.tier === 'maybe-later' || step.tier === 'moonshot' || step.status === 'parked';

  return (
    <aside className="panel panel-b ns-inspector" aria-label={`Inspecting ${step.id}`}>
      <div>
        <div className="ns-mono ns-muted">{step.id} · horizon:{step.horizon}</div>
        <h3>{step.title}</h3>
        <div className="ns-inspector-badges">
          <TierChip tier={step.tier} />
          <StatusIndicator status={step.status} />
          {step.human_pin && <Tag>pinned</Tag>}
          <Tag>{step.consensus.verdict}</Tag>
        </div>
      </div>

      {step.summary && <p style={{ margin: 0 }}>{step.summary}</p>}

      <dl className="ns-dl">
        <dt>North Stars</dt>
        <dd className="ns-mono">{step.north_stars.join(', ') || 'unmapped'}</dd>
        <dt>Effort / Impact</dt>
        <dd className="ns-mono">
          {step.effort} / {step.impact}
        </dd>
        <dt>Confidence / Risk</dt>
        <dd className="ns-mono">
          {step.confidence} / {step.risk}
        </dd>
        <dt>Depends On</dt>
        <dd className="ns-mono">{step.depends_on.join(', ') || 'none'}</dd>
        {step.revisit_trigger && (
          <>
            <dt>Revisit Trigger</dt>
            <dd>{step.revisit_trigger}</dd>
          </>
        )}
      </dl>

      <div>
        <div className="label">TRI-AGENT CONSENSUS</div>
        <ul className="ns-consensus-list">
          <li>
            <strong>Claude (Strategist):</strong> {step.consensus.claude || 'n/a'}
          </li>
          <li>
            <strong>Codex (Auditor):</strong> {step.consensus.codex || 'n/a'}
          </li>
          <li>
            <strong>Antigravity (Explorer):</strong> {step.consensus.antigravity || 'n/a'}
          </li>
        </ul>
      </div>

      <div className="ns-action-row">
        <Button type="button" variant="secondary" onClick={() => onTogglePin(step.id)}>
          {step.human_pin ? 'Unpin human_pin' : 'Pin human_pin'}
        </Button>
        {isDeferred && (
          <Button type="button" variant="primary" onClick={() => onPromote(step.id)}>
            Promote to Roadmap
          </Button>
        )}
        {canUndo && (
          <Button type="button" variant="ghost" onClick={onUndo}>
            Undo (Memento)
          </Button>
        )}
      </div>
    </aside>
  );
}
