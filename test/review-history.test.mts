import assert from 'node:assert/strict';
import test from 'node:test';
import { RoadmapCoreFacade } from '../lib/core/facade.mts';
import { createEmptyRegistry, normalizeStep, type ProposalInput } from '../lib/core/types.mts';

test('audit and dead letter snapshots preserve chronological order across multiple wraps', () => {
  const core = new RoadmapCoreFacade();
  const first = core.dlq.record('test', 'rejected', 'first');
  const audit = core.wireTap.records();
  const entries = core.dlq.entries();
  const recent = Array.from({ length: 2050 }, (_, i) => core.dlq.record('test', 'rejected', String(i)));
  assert.deepEqual(core.wireTap.records().map(event => event.detail), recent.slice(-1024));
  assert.deepEqual(core.dlq.entries(), recent.slice(-256));
  assert.deepEqual(audit.map(event => event.detail), [first]);
  assert.deepEqual(entries, [first]);
  assert.equal(recent.at(-1)?.id, 'dlq-2051');
});

test('a full channel preserves all current review rejections and never taints the next review', () => {
  const core = new RoadmapCoreFacade();
  const base = {
    ...createEmptyRegistry('example/demo'),
    steps: [normalizeStep({ id: 'rm-001', title: 'Existing' })],
  };
  const rejected: ProposalInput = {
    id: 'NEW', action: 'add', votes: { claude: 'REJECT_NON_GOAL', codex: 'REJECT_NON_GOAL' },
  };
  for (let i = 0; i < 1000; i++) core.merge(base, [rejected]);
  assert.equal(core.history.all().length, 25);
  assert.equal(core.dlq.entries().length, 256);
  assert.equal(core.wireTap.records().length, 1024);

  const counts: number[] = [];
  core.bus.on('proposal:merged', event => counts.push(event.deadLetterCount));
  const result = core.merge(base, [
    { id: 'rm-001', action: 'add' },
    ...Array.from({ length: 300 }, () => rejected),
    { id: 'rm-001', action: 'mark-shipped' },
  ]);
  assert.deepEqual(result.deadLetters.map(entry => entry.id), Array.from({ length: 302 }, (_, i) => `dlq-${1001 + i}`));
  assert.equal(result.deadLetters[0]?.reason, 'duplicate-step');
  assert.equal(result.deadLetters.at(-1)?.reason, 'unverified-completion');
  assert.deepEqual(core.dlq.entries(), result.deadLetters.slice(-256));
  assert.deepEqual(core.merge(base, []).deadLetters, []);
  assert.deepEqual(counts, [302, 0]);
});
