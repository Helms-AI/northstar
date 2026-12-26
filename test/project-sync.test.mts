import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeStep, type RoadmapStep } from '../lib/core/types.mts';
import { ProjectGraph } from '../lib/runtime/project-graphql.mts';
import { ProjectSync } from '../lib/runtime/project-sync.mts';
import { ProjectFixture } from './project-fixture.mts';

function sync(board: ProjectFixture, step: RoadmapStep): ProjectSync {
  const graph = new ProjectGraph({
    id: 'PVT_selected', number: 7, title: 'Roadmap', url: 'https://github.com/orgs/acme/projects/7',
    closed: false, public: false, viewerCanUpdate: true,
  }, board.probe);
  return new ProjectSync(graph, board.issueRepo, [step], []);
}

const shipped = normalizeStep({ id: 'rm-001', status: 'shipped', github: { issue: 42 } });

test('harvest reads the Done status written for a shipped step without asking for a decision', () => {
  const board = new ProjectFixture();
  const step = structuredClone(shipped);
  const writer = sync(board, step);
  writer.preview(step, 'item');
  assert.ok(writer.apply(step, 42, 'item'));
  assert.equal(board.values.get('Status'), 'Status-Done');
  const reader = sync(board, step);
  reader.harvest(step, 'item');
  assert.equal(reader.fields.find(field => field.field === 'Status')?.action, 'read');
  assert.deepEqual(step, shipped);
});

test('an explicit reopen recognizes Done as the previous shipped status', () => {
  const board = new ProjectFixture();
  board.values.set('Status', 'Status-Done');
  const reopened = normalizeStep({ ...shipped, status: 'ready' });
  const preview = sync(board, reopened);
  preview.preview(reopened, 'item', shipped);
  assert.deepEqual(preview.fields.find(field => field.field === 'Status'), {
    stepID: shipped.id, field: 'Status', current: 'Done', next: 'Ready', action: 'planned',
  });
});

test('Done cannot ship an unverified step or authorize a reopen without a shipped baseline', () => {
  const board = new ProjectFixture();
  board.values.set('Status', 'Status-Done');
  const step = normalizeStep({ ...shipped, status: 'ready' });
  const reader = sync(board, step);
  reader.harvest(step, 'item');
  assert.equal(reader.fields.find(field => field.field === 'Status')?.action, 'decision');
  assert.equal(step.status, 'ready');
  const preview = sync(board, step);
  preview.preview(step, 'item', step);
  assert.equal(preview.fields.find(field => field.field === 'Status')?.action, 'decision');
});
