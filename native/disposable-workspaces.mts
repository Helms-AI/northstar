// Invented data for the self-contained roadmap provider. It describes no real repository.
// Steps are deliberately out of order, and each batch tries to downgrade a pinned step.

import type { ProposalInput, RoadmapRegistry } from '../lib/core/types.mts';
import { normalizeStep, SCHEMA_VERSION } from '../lib/core/types.mts';

export type DisposablePath = '/fixture/alpha' | '/fixture/beta';

export interface DisposableWorkspace {
  readonly vision: string;
  readonly nonGoals: readonly string[];
  readonly decisionTriggers: readonly string[];
  readonly registry: RoadmapRegistry;
  readonly proposals: readonly ProposalInput[];
}

/** Fixed so that every load gives the same reply. */
export const DISPOSABLE_DATE = '2026-01-15';

const ENDORSED = { claude: 'ENDORSE', codex: 'ENDORSE', antigravity: 'REFINE' } as const;

const REGISTRY_DEFAULTS = {
  schema_version: SCHEMA_VERSION,
  last_run_at: `${DISPOSABLE_DATE}T00:00:00Z`,
  last_analyzed_sha: null,
  autonomy_mode: 'review',
} as const;

export const DISPOSABLE_WORKSPACES: Readonly<Record<DisposablePath, DisposableWorkspace>> = {
  '/fixture/alpha': {
    vision: 'Give a small lending library one clear plan for its catalogue.',
    nonGoals: ['Sell books'],
    decisionTriggers: ['Revisit reminders when loans run late twice in a month.'],
    registry: {
      ...REGISTRY_DEFAULTS,
      repo: 'example/alpha-library',
      north_stars: [
        { id: 'NS-1', title: 'Every book can be found' },
        { id: 'NS-2', title: 'Every loan comes back' },
      ],
      steps: [
        normalizeStep({
          id: 'rm-103', title: 'Send return reminders', summary: 'Remind readers before a loan ends.', tier: 'very-important',
          status: 'proposed', horizon: 'next', effort: 'M', impact: 'High', north_stars: ['NS-2'], depends_on: ['rm-102'],
          exit_criteria: ['A reminder arrives two days before the due date'], updated_at: DISPOSABLE_DATE,
        }),
        normalizeStep({
          id: 'rm-102', title: 'Record loans', summary: 'Track who holds each book.', tier: 'critical',
          status: 'ready', horizon: 'now', effort: 'S', impact: 'High', north_stars: ['NS-2'], depends_on: ['rm-101'],
          exit_criteria: ['Each loan has a reader and a due date'], updated_at: DISPOSABLE_DATE,
        }),
        normalizeStep({
          id: 'rm-101', title: 'Label every shelf', summary: 'Give each shelf a short code.', tier: 'north-star',
          status: 'in-progress', horizon: 'now', effort: 'S', impact: 'Transformative', north_stars: ['NS-1'], human_pin: true,
          exit_criteria: ['Each shelf has one code', 'The codes appear in the catalogue'], updated_at: DISPOSABLE_DATE,
        }),
        normalizeStep({
          id: 'rm-104', title: 'Suggest the next book', summary: 'Recommend a book from past loans.', tier: 'maybe-later',
          status: 'idea', horizon: 'someday', effort: 'L', impact: 'Medium', north_stars: ['NS-1'],
          revisit_trigger: 'Readers ask for suggestions', updated_at: DISPOSABLE_DATE,
          consensus: { verdict: 'split-needs-human', claude: 'Wait for demand', codex: 'Try a small version', antigravity: 'Wait for demand' },
        }),
      ],
    },
    proposals: [
      { id: 'rm-101', action: 'defer', tier: 'maybe-later', horizon: 'someday', votes: ENDORSED },
      { id: 'rm-102', action: 'update', title: 'Record loans and returns', votes: ENDORSED },
    ],
  },
  '/fixture/beta': {
    vision: 'Help a community garden share its water fairly.',
    nonGoals: ['Forecast the weather'],
    decisionTriggers: ['Revisit the rota when two plots miss a turn.'],
    registry: {
      ...REGISTRY_DEFAULTS,
      repo: 'example/beta-garden',
      north_stars: [{ id: 'NS-1', title: 'Every plot gets water' }],
      steps: [
        normalizeStep({
          id: 'rm-203', title: 'Publish the watering rota', summary: 'Show each plot its turn.', tier: 'critical',
          status: 'blocked', horizon: 'next', effort: 'M', impact: 'High', north_stars: ['NS-1'], depends_on: ['rm-201', 'rm-202'],
          exit_criteria: ['Each plot has one turn a week'], updated_at: DISPOSABLE_DATE,
        }),
        normalizeStep({
          id: 'rm-202', title: 'Measure the tank', summary: 'Read the water level each day.', tier: 'very-important',
          status: 'ready', horizon: 'now', effort: 'XS', impact: 'Medium', north_stars: ['NS-1'], depends_on: ['rm-201'],
          exit_criteria: ['One reading is stored each day'], updated_at: DISPOSABLE_DATE,
        }),
        normalizeStep({
          id: 'rm-201', title: 'Map the plots', summary: 'Number each plot and its nearest tap.', tier: 'critical',
          status: 'ready', horizon: 'now', effort: 'S', impact: 'High', north_stars: ['NS-1'], human_pin: true,
          exit_criteria: ['Each plot has a number and a tap'], updated_at: DISPOSABLE_DATE,
        }),
      ],
    },
    proposals: [
      { id: 'rm-201', action: 'defer', tier: 'nice-to-have', horizon: 'later', votes: ENDORSED },
      { id: 'rm-202', action: 'update', title: 'Measure the tank twice a day', votes: ENDORSED },
    ],
  },
};
