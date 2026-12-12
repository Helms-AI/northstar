import { Tag } from '@helms-ai/ui';
import type { StepTier } from '../../../../lib/core/types.mts';

export interface TierChipProps {
  readonly tier: StepTier;
}

const TIER_LABELS: Record<StepTier, string> = {
  'north-star': '★ north-star',
  critical: '! critical',
  'very-important': '▲ very-important',
  'nice-to-have': '● nice-to-have',
  'maybe-later': '◌ maybe-later',
  moonshot: '✦ moonshot',
};

/** Atomic Design — Atom: Pure presentational Importance Tier indicator. */
export function TierChip({ tier }: TierChipProps) {
  return <Tag>{TIER_LABELS[tier]}</Tag>;
}
