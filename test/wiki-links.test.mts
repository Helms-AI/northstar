import assert from 'node:assert/strict';
import test from 'node:test';
import { renderWikiLinks } from '../lib/core/wiki-links.mts';
import { MACHINE_OWNED_PAGES, planReconcile, type ReconcileInput } from '../lib/core/storage.mts';
import { STANDARD_WIKI_FILES } from '../lib/core/types.mts';

test('Wiki destinations retain the label, anchor, query, title, spacing and line endings', () => {
  const source = '[A](Trajectory.md) [B](./Roadmap-Registry.md#steps "Index")\r\n[C](<Roadmap-Ideas.md?x=1#new>)';
  const rendered = '[A](Trajectory) [B](./Roadmap-Registry#steps "Index")\r\n[C](<Roadmap-Ideas?x=1#new>)';
  assert.equal(renderWikiLinks(source), rendered);
  assert.equal(renderWikiLinks(rendered), rendered);
  for (const file of [...Object.values(STANDARD_WIKI_FILES), 'Home.md']) {
    assert.equal(renderWikiLinks('[x](' + file + ')'), '[x](' + file.slice(0, -3) + ')');
  }
});

test('Wiki rendering leaves external files, images, examples, YAML and diagrams untouched', () => {
  const literals = [
    '[pilot](https://github.com/acme/demo/blob/main/docs/pilot.md)',
    '[other](docs/Roadmap.md) [notes](Notes.md) ![image](Roadmap.md)',
    '\\[example](Roadmap.md) `[inline](Trajectory.md)`',
    '    [indented](Roadmap.md)',
    '```yaml', 'title: "[data](Roadmap.md)"', '```',
    '~~~~mermaid', '~~~', '[diagram](Trajectory.md)', '~~~~',
  ].join('\r\n');
  assert.equal(renderWikiLinks(literals + '\n[Live](Roadmap.md)'), literals + '\n[Live](Roadmap)');
});

test('previous branch-style projections migrate once without importing the generated differences', () => {
  const raw = '[go](Roadmap.md)';
  const rendered = '[go](Roadmap)';
  const files = [...MACHINE_OWNED_PAGES, 'Trajectory.md', 'Home.md'];
  const source = Object.fromEntries(files.map((page) => [page, raw]));
  const input: ReconcileInput = {
    branchPages: source, wikiPages: source, baselinePages: source, branchRevision: 'branch', wikiRevision: 'wiki',
  };
  const first = planReconcile(input);
  assert.equal(first.importTrajectory, null);
  assert.deepEqual(first.publishFiles, Object.fromEntries(files.slice(0, -1).map((page) => [page, rendered])));
  assert.equal(source['Trajectory.md'], raw);
  const synced: ReconcileInput = { ...input, wikiPages: first.publishFiles, baselinePages: first.publishFiles };
  assert.equal(planReconcile(synced).converged, true);
  const edited = { ...first.publishFiles, 'Trajectory.md': 'human change', 'Roadmap.md': 'manual edit' };
  const changes = planReconcile({ ...synced, wikiPages: edited });
  assert.equal(changes.importTrajectory, 'human change');
  assert.deepEqual(changes.drift.map((item) => item.page), ['Roadmap.md']);
  assert.deepEqual(changes.publishFiles, {});
  const divergent = planReconcile({ ...synced, wikiPages: edited, branchPages: { 'Trajectory.md': 'branch change' } });
  assert.equal(divergent.conflicts[0]?.reason, 'divergent-trajectory-edits');
});
