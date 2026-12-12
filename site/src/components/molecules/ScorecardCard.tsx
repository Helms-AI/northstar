import type { ReactElement } from 'react';
import { Progress, StatePill, type Tone } from '@helms-ai/ui';
import type { NorthStarScorecardRow } from '../../../../lib/core/types.mts';

export interface ScorecardCardProps {
  readonly row: NorthStarScorecardRow;
}

const HEALTH_TONE: Record<NorthStarScorecardRow['health'], Tone> = {
  Achieved: 'ok',
  'On Track': 'ok',
  'At Risk': 'warn',
  Blocked: 'crit',
  Unmapped: 'neutral',
};

/** Atomic Design — Molecule: North Star progress summary card. */
export function ScorecardCard({ row }: ScorecardCardProps): ReactElement {
  return (
    <article className="panel panel-b ns-scorecard-card" aria-label={`${row.id} ${row.title}`}>
      <div className="ns-scorecard-head">
        <span className="ns-mono">
          <strong>{row.id}</strong>
        </span>
        <StatePill tone={HEALTH_TONE[row.health]}>{row.health}</StatePill>
      </div>
      <div>{row.title}</div>
      <Progress value={row.percent} max={100} label={`${row.id} completion`} />
      <div className="ns-muted ns-mono">
        {row.shipped}/{row.total} shipped · {row.percent}% · {row.in_progress + row.ready} active
      </div>
    </article>
  );
}
