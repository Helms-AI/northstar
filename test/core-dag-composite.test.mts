import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeGraph, buildRoadmapComposite } from '../lib/core/dag.mts';
import { RegistryHistoryCaretaker, diffMementos } from '../lib/core/memento.mts';
import { validateRegistry } from '../lib/core/pipeline.mts';
import { nextStepId, type RoadmapRegistry } from '../lib/core/types.mts';

function sampleRegistry(): RoadmapRegistry {
  return {
    schema_version: 1,
    repo: 'ryanhelms/demo',
    last_run_at: '2026-12-10T20:00:00Z',
    last_analyzed_sha: 'abc1234',
    autonomy_mode: 'full-auto',
    north_stars: [
      { id: 'NS-1', title: 'Autonomous Roadmap Compass', outcome: 'Every repo evolves its roadmap continuously' },
      { id: 'NS-2', title: 'Cross-Repo Portfolio Insights', outcome: 'Spot shared blockers across repos' },
    ],
    steps: [
      {
        id: 'rm-001',
        title: 'Wiki and label bootstrap',
        summary: '',
        rationale: '',
        north_stars: ['NS-1'],
        tier: 'critical',
        status: 'shipped',
        horizon: 'now',
        effort: 'S',
        impact: 'High',
        confidence: 'High',
        risk: 'Low',
        risk_note: '',
        tags: [],
        depends_on: [],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: ['Bootstrap runs cleanly'],
        revisit_trigger: null,
        human_pin: false,
        shipped_evidence: ['PR #12'],
        github: { issue: 1, pr: 12, milestone: null, discussion: null, project_item_id: null },
        consensus: { verdict: 'unanimous', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
      {
        id: 'rm-002',
        title: 'Tri-agent debate runner',
        summary: '',
        rationale: '',
        north_stars: ['NS-1'],
        tier: 'very-important',
        status: 'in-progress',
        horizon: 'now',
        effort: 'M',
        impact: 'High',
        confidence: 'High',
        risk: 'Medium',
        risk_note: '',
        tags: [],
        depends_on: ['rm-001'],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: ['Round 1 and Round 2 run cleanly'],
        revisit_trigger: null,
        human_pin: false,
        shipped_evidence: [],
        github: { issue: 2, pr: null, milestone: null, discussion: null, project_item_id: null },
        consensus: { verdict: 'unanimous', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
      {
        id: 'rm-003',
        title: 'Full GitHub multi-surface sync',
        summary: '',
        rationale: '',
        north_stars: ['NS-1'],
        tier: 'north-star',
        status: 'blocked',
        horizon: 'next',
        effort: 'L',
        impact: 'Transformative',
        confidence: 'Medium',
        risk: 'High',
        risk_note: 'GraphQL rate limits',
        tags: [],
        depends_on: ['rm-002'],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: ['Wiki, Issues, Discussions, and Projects v2 sync idempotently'],
        revisit_trigger: null,
        human_pin: false,
        shipped_evidence: [],
        github: { issue: 3, pr: null, milestone: null, discussion: null, project_item_id: null },
        consensus: { verdict: 'unanimous', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
      {
        id: 'rm-004',
        title: 'Portfolio cross-repo meta-roadmap',
        summary: '',
        rationale: '',
        north_stars: ['NS-2'],
        tier: 'maybe-later',
        status: 'parked',
        horizon: 'later',
        effort: 'L',
        impact: 'High',
        confidence: 'Low',
        risk: 'Medium',
        risk_note: '',
        tags: [],
        depends_on: ['rm-003'],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: [],
        revisit_trigger: 'When >= 5 repos use Northstar wikis',
        human_pin: false,
        shipped_evidence: [],
        github: { issue: null, pr: null, milestone: null, discussion: null, project_item_id: null },
        consensus: { verdict: 'majority', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
    ],
  };
}

test('ValidationPipeline, analyzeGraph, and GoF Composite tree compute critical path and rollups', () => {
  const reg = sampleRegistry();
  const val = validateRegistry(reg);
  assert.equal(val.ok, true, JSON.stringify(val.errors));

  const analysis = analyzeGraph(reg);
  assert.deepEqual(analysis.topoOrder, ['rm-001', 'rm-002', 'rm-003', 'rm-004']);
  assert.deepEqual(analysis.criticalPath, ['rm-002', 'rm-003']);
  assert.deepEqual(analysis.criticalEdges, ['rm-002->rm-003']);

  const ns1 = analysis.scorecard.find((s) => s.id === 'NS-1');
  assert.equal(ns1?.percent, 33);
  assert.equal(nextStepId(reg.steps), 'rm-005');

  const composite = buildRoadmapComposite(reg);
  assert.equal(composite.shippedCount(), 1);
  assert.equal(composite.totalActiveCount(), 4);
  assert.equal(composite.progressPercent(), 25);
});

test('a manual hold stays out of the ready list even when all prerequisites have shipped', () => {
  const graph = analyzeGraph({
    steps: [
      { id: 'rm-001', title: 'Approve access', status: 'blocked', human_pin: true },
      { id: 'rm-002', title: 'Connect account', status: 'ready', depends_on: ['rm-001'] },
      { id: 'rm-003', title: 'Prepare assets', status: 'ready' },
      { id: 'rm-004', title: 'Review completed', status: 'shipped' },
      { id: 'rm-005', title: 'Await consent', status: 'blocked', depends_on: ['rm-004'] },
    ],
  });
  assert.deepEqual(graph.unblocked, ['rm-003']);
  assert.deepEqual(graph.blockedDetails.map(step => [step.id, step.waiting_on]), [
    ['rm-001', []],
    ['rm-002', ['rm-001']],
    ['rm-005', []],
  ]);
});

test('ValidationPipeline detects cycles, unknown references, invalid IDs, and missing revisit triggers', () => {
  const reg = sampleRegistry();
  reg.steps[0]!.depends_on = ['rm-003'];
  reg.steps[3]!.revisit_trigger = null;
  reg.steps.push({
    ...reg.steps[0]!,
    id: 'BAD-1',
    depends_on: ['rm-999'],
  });
  const val = validateRegistry(reg);
  assert.equal(val.ok, false);
  assert.ok(val.errors.some((e) => e.includes('Dependency cycle')));
  assert.ok(val.errors.some((e) => e.includes('invalid id "BAD-1"')));
  assert.ok(val.errors.some((e) => e.includes('unknown step "rm-999"')));
  assert.ok(val.warnings.some((w) => w.includes('revisit_trigger')));
});

test('GoF Memento caretaker captures immutable snapshots, diffs changes, and restores cleanly', () => {
  const caretaker = new RegistryHistoryCaretaker();
  const reg = sampleRegistry();
  const m1 = caretaker.capture(reg, 'before');
  reg.steps[1]!.status = 'shipped';
  const m2 = caretaker.capture(reg, 'after');

  const diff = diffMementos(m1, m2);
  assert.deepEqual(diff.changedIds, ['rm-002']);
  const restored = caretaker.restore(m1.id);
  assert.equal(restored?.steps[1]?.status, 'in-progress');
});
