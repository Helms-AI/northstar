import { StatePill, type Tone } from '@helms-ai/ui';
import type { StepStatus } from '../../../../lib/core/types.mts';

export interface StatusIndicatorProps {
  readonly status: StepStatus;
}

const STATUS_TONE: Record<StepStatus, Tone> = {
  shipped: 'ok',
  'in-progress': 'ok',
  ready: 'ok',
  proposed: 'neutral',
  blocked: 'crit',
  parked: 'warn',
  idea: 'neutral',
  superseded: 'neutral',
};

/** Atomic Design — Atom: Pure presentational Lifecycle Status indicator. */
export function StatusIndicator({ status }: StatusIndicatorProps) {
  return <StatePill tone={STATUS_TONE[status]}>{status}</StatePill>;
}
