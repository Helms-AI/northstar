import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateProposalVotes, reconcileHumanPins, SyncCommandRouter } from '../lib/core/eip-orchestration.mts';
import { RoadmapCoreFacade } from '../lib/core/facade.mts';
import { completionEvidence, validateRegistry } from '../lib/core/pipeline.mts';
import {
  createEmptyRegistry, normalizeStep, type ProposalInput, type RoadmapRegistry, type RoadmapStepInput,
} from '../lib/core/types.mts';

const repo = 'example/atlas';
const id = 'rm-001';
const body = '<!-- roadmap-id: rm-001 -->';
const votes = { claude: 'ENDORSE', codex: 'REFINE', antigravity: 'ENDORSE' } as const;

function fixture(overrides: RoadmapStepInput = {}): RoadmapRegistry {
  return {
    ...createEmptyRegistry(repo),
    steps: [normalizeStep({ id, title: 'Index documents', status: 'ready', exit_criteria: ['All documents indexed'], ...overrides })],
  };
}

test('three distinct named reviewers must support the proposal', () => {
  assert.equal(evaluateProposalVotes(votes), 'unanimous');
  assert.equal(evaluateProposalVotes({ codex: 'ENDORSE' }), 'unreviewed');
  assert.equal(evaluateProposalVotes({ codex: 'ENDORSE', claude: 'ENDORSE' }), 'unreviewed');
  const unexpected = { ...votes, another: 'ENDORSE' };
  assert.equal(evaluateProposalVotes(unexpected), 'unreviewed');
  const duplicate = { codex: 'ENDORSE', claude: 'ENDORSE', Claude: 'ENDORSE' } as const;
  assert.equal(evaluateProposalVotes(duplicate), 'unreviewed');
  assert.equal(evaluateProposalVotes({ ...votes, codex: 'ESCALATE_TO_HUMAN' }), 'split-needs-human');
  assert.equal(evaluateProposalVotes({ ...votes, codex: 'DEFER_MAYBE_LATER' }), 'split-needs-human');
  assert.equal(evaluateProposalVotes({ ...votes, claude: 'REJECT_NON_GOAL' }), 'split-needs-human');
  assert.equal(evaluateProposalVotes({ ...votes, claude: 'REJECT_NON_GOAL', codex: 'REJECT_NON_GOAL' }), 'rejected');
});

test('incomplete votes and asserted verdicts cannot authorize changes or inflate consensus', () => {
  const core = new RoadmapCoreFacade();
  const base = fixture({ consensus: { verdict: 'unanimous' } });
  const result = core.merge(base, [
    { id, tier: 'critical', votes: { codex: 'ENDORSE' } },
    { id: 'NEW', title: 'Proposed', consensus: { verdict: 'unanimous' } },
  ]);
  assert.deepEqual(result.registry.steps.map(s => s.consensus.verdict), ['unreviewed', 'unreviewed']);
  assert.equal(result.registry.steps[0]?.tier, base.steps[0]?.tier);
  assert.equal(base.steps[0]?.consensus.verdict, 'unanimous');
});

test('a completion cannot bypass pins, holds, or parked work through any proposal form', () => {
  const core = new RoadmapCoreFacade();
  for (const base of [fixture({ human_pin: true }), fixture({ status: 'parked' }), fixture({ status: 'blocked' })]) {
    for (const update of [{ action: 'mark-shipped' }, { action: 'update', status: 'shipped' }, { action: 'resurface', status: 'ready' }] as const) {
      const result = core.merge(base, [{ ...update, id, votes, shipped_evidence: ['PR #12'] }]);
      assert.deepEqual(result.registry, base);
      assert.deepEqual(result.delta.skippedPinned, [id]);
      assert.deepEqual(result.delta.shipped, []);
    }
    assert.deepEqual(core.merge(base, [{ id, action: 'add', status: 'shipped', title: 'Duplicate' }]).registry, base);
  }
});

test('completion references resolve only to repository-local commits, pull requests or release tags', () => {
  assert.deepEqual(completionEvidence(repo, 'commit 0123abc'), { kind: 'commit', value: '0123abc' });
  assert.deepEqual(completionEvidence(repo, 'PR #12'), { kind: 'pull', value: 12 });
  assert.deepEqual(completionEvidence(repo, 'Example/ATLAS#12'), { kind: 'pull', value: 12 });
  assert.deepEqual(completionEvidence(repo, 'https://github.com/example/atlas/pull/12'), { kind: 'pull', value: 12 });
  assert.deepEqual(completionEvidence(repo, 'https://github.com/example/atlas/releases/tag/v1.2.3'), { kind: 'release', value: 'v1.2.3' });
  for (const invalid of ['', 'pending', 'PR #0', '0000000', 'commit pending', 'PR #12 unmerged', 'example/other#12',
    'https://github.com/example/other/pull/12', 'https://github.com/example/atlas/issues/12']) {
    assert.equal(completionEvidence(repo, invalid), null);
  }
});

test('completion requires an existing step with unchanged exit criteria and credible references', () => {
  const core = new RoadmapCoreFacade();
  const base = fixture();
  const proposal: ProposalInput = { id, action: 'mark-shipped', votes, shipped_evidence: ['#12'] };
  const invalid: ProposalInput[] = [
    { ...proposal, shipped_evidence: ['pending'] },
    { ...proposal, shipped_evidence: ['#12', 'pending'] },
    { ...proposal, id: 'NEW' },
    { ...proposal, exit_criteria: ['Different criterion'] },
    { ...proposal, votes: { codex: 'ENDORSE' } },
    { id, status: 'shipped', votes },
  ];
  for (const candidate of invalid) {
    const rejected = core.merge(base, [candidate]);
    assert.deepEqual(rejected.registry, base);
    assert.deepEqual(rejected.deadLetters.map(entry => entry.reason), ['unverified-completion']);
  }
  assert.deepEqual(core.merge(fixture({ exit_criteria: [] }), [proposal]).delta.shipped, []);
  const accepted = core.merge(base, [proposal]);
  assert.deepEqual(accepted.deadLetters, []);
  assert.deepEqual(accepted.delta.shipped, [id]);
  assert.equal(accepted.registry.steps[0]?.status, 'shipped');
});

test('manual historical records remain readable while invalid evidence prevents automatic issue closure', () => {
  const router = new SyncCommandRouter();
  for (const [citation, close] of [['pending', false], ['PR #12', true]] as const) {
    const registry = fixture({ status: 'shipped', shipped_evidence: [citation], github: { issue: 7 } });
    const result = validateRegistry(registry);
    assert.equal(result.ok, true);
    assert.equal(result.warnings.some(warning => warning.includes('shipped_evidence')), !close);
    const upsert = router.plan({ registry }).find(command => command.kind === 'UpsertIssue');
    assert.equal(upsert?.closeAsCompleted, close);
  }
});

test('ambiguous issue labels and discussion reactions preserve steering across repeated harvests', () => {
  const base = fixture({ tier: 'moonshot', status: 'idea' });
  for (const labels of [['tier:critical', 'tier:nice-to-have'], ['horizon:now', 'horizon:later'], ['status:parked', 'status:blocked']]) {
    const result = reconcileHumanPins(base, [{ body, number: 2, state: 'OPEN', labels }], []);
    assert.equal(result.registry.steps[0]?.tier, 'moonshot');
    assert.equal(result.registry.steps[0]?.status, 'idea');
    assert.equal(result.registry.steps[0]?.horizon, 'next');
    assert.equal(result.pinEvents[0]?.field, 'steering_conflict');
  }
  const discussions = [{ number: 3, body, reactions: { ROCKET: 1, THUMBS_DOWN: 1 } }];
  const first = reconcileHumanPins(base, [], discussions);
  assert.equal(first.pinEvents[0]?.field, 'steering_conflict');
  assert.equal(first.registry.steps[0]?.tier, 'moonshot');
  assert.equal(first.registry.steps[0]?.status, 'idea');
  assert.deepEqual(reconcileHumanPins(first.registry, [], discussions), first);
  const held = fixture({ status: 'parked', human_pin: true, tier: 'moonshot' });
  const result = reconcileHumanPins(held, [{ number: 4, body, state: 'OPEN', labels: ['tier:critical'] }],
    [{ number: 3, body, reactions: { ROCKET: 1 } }]);
  assert.equal(result.registry.steps[0]?.tier, 'moonshot');
  assert.equal(result.registry.steps[0]?.status, 'parked');
});

test('locked steering reports one concrete difference and leaves every step field intact', () => {
  const base = fixture({ human_pin: true, tier: 'moonshot' });
  const result = reconcileHumanPins(base, [{
    number: 4, body, state: 'OPEN', labels: ['tier:critical'], milestone: { title: 'Spring' },
  }], [{ number: 3, body, reactions: { ROCKET: 1 } }]);
  assert.deepEqual(result.pinEvents, [{
    id, source: 'issue#4', field: 'steering_conflict', from: 'tier:moonshot', to: 'tier:critical',
  }]);
  assert.deepEqual(result.registry.steps, base.steps);
});

test('custom labels in managed namespaces do not create false conflicts', () => {
  const base = fixture({ tier: 'moonshot' });
  const result = reconcileHumanPins(base, [{ number: 4, body, state: 'OPEN', labels: ['tier:custom', 'tier:critical'] }]);
  assert.equal(result.registry.steps[0]?.tier, 'critical');
});
