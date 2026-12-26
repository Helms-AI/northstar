import assert from 'node:assert/strict';
import test from 'node:test';
import { RoadmapCoreFacade } from '../lib/core/facade.mts';
import { extractRoadmapIdFromBody, labelsForStep } from '../lib/core/eip-orchestration.mts';
import { createEmptyRegistry, normalizeStep, type RoadmapRegistry } from '../lib/core/types.mts';

test('full-auto plans project adds after eligible issue upserts, including the first sync', () => {
  const facade = new RoadmapCoreFacade();
  const registry: RoadmapRegistry = {
    ...createEmptyRegistry('example/demo'),
    steps: [
      normalizeStep({ id: 'rm-001', title: 'Promoted', tier: 'critical' }),
      normalizeStep({ id: 'rm-002', title: 'Existing', tier: 'maybe-later' }),
      normalizeStep({ id: 'rm-003', title: 'Deferred', tier: 'maybe-later' }),
      normalizeStep({ id: 'rm-004', title: 'Replaced', tier: 'critical', status: 'superseded' }),
      normalizeStep({ id: 'rm-005', title: 'Ready', tier: 'nice-to-have', status: 'ready' }),
    ],
  };
  const options = { registry, projectNumber: '7', existingIssueByStep: new Map([['rm-002', 42]]) };
  const commands = facade.planSyncCommands({ ...options, autonomyMode: 'full-auto' });
  const projects = commands.filter((cmd) => cmd.kind === 'SyncProjectItem');
  assert.deepEqual(projects, [
    { kind: 'SyncProjectItem', stepId: 'rm-001', projectNumber: '7', issueNumber: null },
    { kind: 'SyncProjectItem', stepId: 'rm-002', projectNumber: '7', issueNumber: 42 },
    { kind: 'SyncProjectItem', stepId: 'rm-005', projectNumber: '7', issueNumber: null },
  ]);
  for (const project of projects) {
    const preceding = commands.slice(0, commands.indexOf(project));
    assert.ok(preceding.some((cmd) => cmd.kind === 'UpsertIssue' && cmd.stepId === project.stepId
      && cmd.issueNumber === project.issueNumber && !cmd.requiresApproval));
  }
  for (const autonomyMode of ['wiki-auto', 'review'] as const) {
    assert.ok(!facade.planSyncCommands({ ...options, autonomyMode }).some((cmd) => cmd.kind === 'SyncProjectItem'));
  }
  for (const projectNumber of ['auto', 'none', null]) {
    assert.ok(!facade.planSyncCommands({ ...options, projectNumber }).some((cmd) => cmd.kind === 'SyncProjectItem'));
  }
});

test('manual planning preserves review provenance without inventing votes or peer transport', () => {
  const facade = new RoadmapCoreFacade();
  const { registry } = facade.merge({ repo: 'example/demo', steps: [{ id: 'rm-001', title: 'Imported' }] }, [
    { action: 'add', id: 'rm-002', title: 'Manual' },
    { action: 'add', id: 'rm-003', title: 'Reviewed', votes: { claude: 'ENDORSE', codex: 'ENDORSE', antigravity: 'ENDORSE' } },
  ]);
  const { files } = facade.renderWikiBundle(registry);
  const parsed = facade.parseRegistry(files['Roadmap-Registry.md'] ?? '');
  assert.deepEqual(parsed.steps.map((step) => step.consensus.verdict), ['unreviewed', 'unreviewed', 'unanimous']);
  assert.doesNotMatch(files['Roadmap.md'] ?? '', /\*\*Peers:/);
  assert.match(files['Roadmap-Log.md'] ?? '', /Transport:\*\* not recorded/);

  const updated = facade.merge(parsed, [
    { id: 'rm-003', consensus: { codex: 'Add an acceptance test' } },
    { id: 'rm-001', votes: { claude: 'ENDORSE', codex: 'ESCALATE_TO_HUMAN' } },
  ]);
  assert.deepEqual(updated.registry.steps.map((step) => step.consensus.verdict), ['split-needs-human', 'unreviewed', 'unanimous']);
  const reviewed = facade.renderWikiBundle(updated.registry, { transport: 'cli-only' });
  assert.match(reviewed.files['Roadmap.md'] ?? '', /cli-only/);
  assert.match(reviewed.files['Roadmap-Log.md'] ?? '', /cli-only/);
});

test('RoadmapCoreFacade reconciles human pins, runs ProposalAggregator + DLQ, emits WireTap events, and routes SyncCommands', () => {
  const facade = new RoadmapCoreFacade();
  const base: RoadmapRegistry = {
    schema_version: 1,
    repo: 'ryanhelms/demo',
    last_run_at: '2026-12-10T20:00:00Z',
    last_analyzed_sha: 'aaa1111',
    autonomy_mode: 'full-auto',
    north_stars: [{ id: 'NS-1', title: 'Core Compass' }],
    steps: [
      {
        id: 'rm-001',
        title: 'Deferred caching layer',
        summary: '',
        rationale: '',
        north_stars: ['NS-1'],
        tier: 'maybe-later',
        status: 'parked',
        horizon: 'later',
        effort: 'M',
        impact: 'High',
        confidence: 'Medium',
        risk: 'Low',
        risk_note: '',
        tags: [],
        depends_on: [],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: ['Cache works'],
        revisit_trigger: 'After v1',
        human_pin: false,
        shipped_evidence: [],
        github: { issue: 5, pr: null, milestone: null, discussion: null, project_item_id: null },
        consensus: { verdict: 'majority', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
      {
        id: 'rm-002',
        title: 'Moonshot simulator',
        summary: '',
        rationale: '',
        north_stars: ['NS-1'],
        tier: 'moonshot',
        status: 'idea',
        horizon: 'someday',
        effort: 'XL',
        impact: 'Transformative',
        confidence: 'Low',
        risk: 'High',
        risk_note: '',
        tags: [],
        depends_on: [],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: [],
        revisit_trigger: 'After 10 runs',
        human_pin: false,
        shipped_evidence: [],
        github: { issue: null, pr: null, milestone: null, discussion: 14, project_item_id: null },
        consensus: { verdict: 'majority', claude: '', codex: '', antigravity: '' },
        updated_at: '2026-12-10',
      },
    ],
  };

  // Two-way human steering reconciliation
  const reconciled = facade.reconcile(
    base,
    [{ number: 5, state: 'OPEN', body: '<!-- roadmap-id: rm-001 -->', labels: ['roadmap:step', 'tier:very-important', 'horizon:now'], milestone: { title: 'v1.0' } }],
    [{ number: 14, body: '<!-- roadmap-id: rm-002 -->', reactions: { ROCKET: 1 } }],
  );
  assert.equal(reconciled.registry.steps[0]?.tier, 'very-important');
  assert.equal(reconciled.registry.steps[0]?.human_pin, true);
  assert.equal(reconciled.registry.steps[1]?.tier, 'very-important');
  assert.equal(reconciled.registry.steps[1]?.human_pin, true);
  assert.equal(extractRoadmapIdFromBody('<!-- roadmap-id: rm-042 -->'), 'rm-042');
  assert.ok(!labelsForStep(reconciled.registry.steps[0]!).includes('origin:swarm'));

  // Aggregator honors human_pin, records majority Non-Goal rejections in DLQ, and surfaces splits
  const merged = facade.merge(reconciled.registry, [
    { action: 'update', id: 'rm-001', tier: 'maybe-later', horizon: 'someday' },
    {
      action: 'add',
      id: 'NEW',
      title: 'Out-of-scope ticket engine',
      tier: 'nice-to-have',
      status: 'idea',
      horizon: 'later',
      votes: { claude: 'REJECT_NON_GOAL', codex: 'REJECT_NON_GOAL', antigravity: 'DEFER_MAYBE_LATER' },
    },
    {
      action: 'add',
      id: 'NEW',
      title: 'Debated org webhook worker',
      tier: 'north-star',
      status: 'proposed',
      horizon: 'next',
      exit_criteria: ['Worker deploys'],
      votes: { claude: 'ENDORSE', codex: 'REJECT_NON_GOAL', antigravity: 'ESCALATE_TO_HUMAN' },
    },
  ]);

  assert.equal(merged.validation.ok, true);
  assert.equal(merged.registry.steps[0]?.tier, 'very-important'); // human_pin protected
  assert.deepEqual(merged.delta.skippedPinned, ['rm-001']);
  assert.equal(merged.deadLetters.length, 1);
  assert.equal(merged.registry.steps[2]?.id, 'rm-003');
  assert.equal(merged.registry.steps[2]?.consensus.verdict, 'split-needs-human');

  // Content-Based SyncCommandRouter plans different permissions under full-auto vs wiki-auto
  const fullAutoCmds = facade.planSyncCommands({
    registry: merged.registry,
    autonomyMode: 'full-auto',
    discussionsEnabled: true,
    projectNumber: '7',
  });
  const wikiAutoCmds = facade.planSyncCommands({
    registry: merged.registry,
    autonomyMode: 'wiki-auto',
    discussionsEnabled: true,
    projectNumber: '7',
  });

  assert.ok(fullAutoCmds.some((c) => c.kind === 'UpsertIssue' && c.stepId === 'rm-003' && !c.requiresApproval));
  assert.ok(fullAutoCmds.some((c) => c.kind === 'CreateDiscussion' && c.stepId === 'rm-003'));
  assert.ok(fullAutoCmds.some((c) => c.kind === 'SyncProjectItem' && c.stepId === 'rm-001'));
  assert.ok(wikiAutoCmds.some((c) => c.kind === 'UpsertIssue' && c.stepId === 'rm-003' && c.requiresApproval));
  assert.ok(!wikiAutoCmds.some((c) => c.kind === 'SyncProjectItem'));

  // EIP AuditWireTap observed pipeline, human pins, merge, DLQ, and sync planning
  assert.ok(facade.wireTap.records().some((r) => r.type === 'human-pin:detected'));
  assert.ok(facade.wireTap.records().some((r) => r.type === 'dead-letter:recorded'));
  assert.ok(facade.wireTap.records().some((r) => r.type === 'sync:planned'));
});

test('milestones distinguish a confirmed removal from an unread field and respect locks', () => {
  const facade = new RoadmapCoreFacade();
  const registry = createEmptyRegistry('example/demo');
  const step = normalizeStep({ id: 'rm-001', title: 'Review' });
  step.github.milestone = 'Old';
  registry.steps.push(step);
  const issue = { number: 5, state: 'OPEN', body: '<!-- roadmap-id: rm-001 -->', labels: [] };
  const read = (milestone?: { title: string } | null): string | null | undefined =>
    facade.reconcile(registry, [{ ...issue, milestone }], []).registry.steps[0]?.github.milestone;
  assert.equal(read(), 'Old');
  assert.equal(read(null), null);
  assert.equal(read({ title: 'New' }), 'New');
  step.human_pin = true;
  assert.equal(read({ title: 'New' }), 'Old');
});
