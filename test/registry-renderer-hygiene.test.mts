import assert from 'node:assert/strict';
import test from 'node:test';
import { RoadmapCoreFacade } from '../lib/core/facade.mts';
import { formatHygieneFindingsSummary, scanPayloadMap, scanRegistryForLeaks, scanTextForLeaks } from '../lib/core/pipeline.mts';
import { parseRegistryMarkdown, parseTrajectoryNorthStars, renderRegistryMarkdown } from '../lib/core/registry-codec.mts';
import {
  prependLogEntry,
  renderDiscussionBody,
  renderIdeasMarkdown,
  renderIssueBody,
  renderRoadmapMarkdown,
  renderSidebar,
  renderTrajectoryTemplate,
} from '../lib/core/renderers.mts';

test('file navigation targets real Markdown pages without rewriting user links or Wiki navigation', () => {
  const facade = new RoadmapCoreFacade();
  const existingSidebar = '[Custom](Roadmap)';
  const { files } = facade.renderWikiBundle({}, { links: 'file', existingSidebar });
  const pages = { ...files, 'Trajectory.md': renderTrajectoryTemplate({ links: 'file' }) };
  const links = Object.values(pages).flatMap((page) =>
    Array.from(page.replace(existingSidebar, '').matchAll(/\]\(([^)]+)\)/g), (match) => match[1]),
  );
  assert.ok(links.length >= 10);
  for (const href of links) assert.ok(href && Object.hasOwn(pages, href), href);
  assert.ok(files['_Sidebar.md']?.includes(existingSidebar));
  assert.match(facade.renderWikiBundle({}).files['Roadmap.md'] ?? '', /\]\(Trajectory\)/);
});

test('Roadmap-Registry.md YAML codec and Trajectory North Star parser round-trip faithfully', () => {
  const original = {
    schema_version: 1,
    repo: 'Helms-AI/northstar',
    last_run_at: '2026-12-10T20:30:00Z',
    last_analyzed_sha: 'f00ba77',
    autonomy_mode: 'full-auto' as const,
    north_stars: [{ id: 'NS-1', title: 'Living Roadmap: Zero Drift', outcome: 'Wiki, Issues, and Discussions in lockstep' }],
    steps: [
      {
        id: 'rm-001',
        title: 'Bootstrap Wiki & Labels: Phase 1',
        summary: 'Ensures all 15 labels and canonical wiki pages exist.',
        rationale: 'Unblocks every downstream swarm run.',
        north_stars: ['NS-1'],
        tier: 'critical' as const,
        status: 'ready' as const,
        horizon: 'now' as const,
        effort: 'S' as const,
        impact: 'High' as const,
        confidence: 'High' as const,
        risk: 'Low' as const,
        risk_note: "GitHub's wiki requires 1-time UI init",
        tags: ['dx', 'github-wiki'],
        depends_on: [],
        synergizes_with: [],
        superseded_by: null,
        exit_criteria: ['Labels created via gh --force', 'Trajectory.md never overwritten'],
        revisit_trigger: null,
        human_pin: true,
        shipped_evidence: [],
        github: { issue: 42, pr: null, milestone: 'H1: Foundation', discussion: 7, project_item_id: 'PVTI_abc' },
        consensus: {
          verdict: 'unanimous' as const,
          claude: 'Essential first-run anchor for NS-1.',
          codex: 'Verified clean; handle empty .wiki.git gracefully.',
          antigravity: 'Pairs well with Projects v2 sync.',
        },
        updated_at: '2026-12-10',
      },
    ],
  };

  const md = renderRegistryMarkdown(original);
  const parsed = parseRegistryMarkdown(md);
  assert.equal(parsed.repo, original.repo);
  assert.equal(parsed.steps[0]?.title, 'Bootstrap Wiki & Labels: Phase 1');
  assert.equal(parsed.steps[0]?.github.issue, 42);
  assert.equal(parsed.steps[0]?.human_pin, true);

  const traj = renderTrajectoryTemplate({
    repo: 'Helms-AI/northstar',
    northStars: [{ id: 'NS-1', title: 'Universal Wiki Compass', outcome: 'Same layout in every repo' }],
  });
  const parsedNs = parseTrajectoryNorthStars(traj);
  assert.equal(parsedNs[0]?.id, 'NS-1');
  assert.equal(parsedNs[0]?.title, 'Universal Wiki Compass');
});

test('Trajectory objectives preserve internal colons and stop at an empty outcome', () => {
  const trajectory = renderTrajectoryTemplate({
    northStars: [
      { id: 'NS-1', title: 'Launch: automate publishing', outcome: 'First channel: live.' },
      { id: 'NS-2', title: 'Retain control', outcome: '' },
      { id: 'NS-3', title: 'Approval', outcome: 'No late posts.' },
    ],
  });
  assert.deepEqual(parseTrajectoryNorthStars(trajectory), [
    { id: 'NS-1', title: 'Launch: automate publishing', outcome: 'First channel: live.' },
    { id: 'NS-2', title: 'Retain control' },
    { id: 'NS-3', title: 'Approval', outcome: 'No late posts.' },
  ]);
});

test('Trajectory accepts a colon after the bold title without joining adjacent lines', () => {
  const trajectory = '  - **NS-1 – Timing: UTC**:\r\n- **NS-2 - Review**: Ready for sign-off.\r\n';
  assert.deepEqual(parseTrajectoryNorthStars(trajectory), [
    { id: 'NS-1', title: 'Timing: UTC' },
    { id: 'NS-2', title: 'Review', outcome: 'Ready for sign-off.' },
  ]);
});

test('RENDERER_REGISTRY generates Roadmap DAG, Quadrant, Ideas, Issues, Discussions, Sidebar, Log, and Hygiene checks', () => {
  const reg = {
    schema_version: 1,
    repo: 'Helms-AI/northstar',
    last_run_at: '2026-12-10T20:00:00Z',
    last_analyzed_sha: 'deadbee',
    autonomy_mode: 'full-auto' as const,
    north_stars: [{ id: 'NS-1', title: 'Self-Evolving Roadmap', outcome: 'Automated DAG & GitHub sync' }],
    steps: [
      {
        id: 'rm-001',
        title: 'Core Registry & DAG Engine',
        north_stars: ['NS-1'],
        tier: 'critical' as const,
        status: 'shipped' as const,
        horizon: 'now' as const,
        effort: 'S' as const,
        impact: 'High' as const,
        depends_on: [],
        exit_criteria: ['Zero-dep parser passes'],
        shipped_evidence: ['commit deadbee'],
        github: { issue: 10 },
      },
      {
        id: 'rm-002',
        title: 'Autonomous Discussions & Projects Sync',
        north_stars: ['NS-1'],
        tier: 'north-star' as const,
        status: 'ready' as const,
        horizon: 'now' as const,
        effort: 'M' as const,
        impact: 'Transformative' as const,
        depends_on: ['rm-001'],
        exit_criteria: ['Syncs Issues, Discussions, and Projects v2'],
        github: { issue: 11, milestone: 'v0.2' },
        consensus: { verdict: 'split-needs-human' as const, claude: 'Ship now', codex: 'Gate behind flag', antigravity: 'Support both' },
      },
    ],
  };

  const md = renderRoadmapMarkdown(reg, undefined, { delta: { shipped: ['rm-001'] }, driftNotes: ['100% aligned'] });
  assert.match(md, /```mermaid\nflowchart LR/);
  assert.match(md, /click rm_001 "https:\/\/github\.com\/Helms-AI\/northstar\/issues\/10"/);
  assert.match(md, /```mermaid\nquadrantChart/);
  assert.match(md, /Decisions Needed From Human/);

  const ideas = renderIdeasMarkdown(reg, { trajectoryProposals: ['Add NS-2'] });
  assert.match(ideas, /Add NS-2/);

  const issueBody = renderIssueBody(reg.steps[1]!, { repo: 'Helms-AI/northstar', stepToIssue: { 'rm-001': 10 } });
  assert.match(issueBody, /<!-- roadmap-id: rm-002 -->/);
  assert.match(issueBody, /Blocked by #10/);

  const discBody = renderDiscussionBody(reg.steps[1]!, { repo: 'Helms-AI/northstar', kind: 'debate' });
  assert.match(discBody, /React 🚀/);

  const sidebar = renderSidebar('### Custom Links\n- [Home](Home)\n');
  assert.equal(renderSidebar(sidebar).split('<!-- northstar:begin -->').length - 1, 1);

  const log1 = prependLogEntry('', { date: '2026-12-10', sha: 'aaa' });
  const log2 = prependLogEntry(log1, { date: '2026-12-11', sha: 'bbb' });
  assert.ok(log2.indexOf('2026-12-11') < log2.indexOf('2026-12-10'));

  assert.equal(scanPayloadMap({ 'Roadmap.md': md }).ok, true);
  assert.ok(scanTextForLeaks('ghp_1234567890abcdefghij123456', 't').some((f) => f.rule === 'github-token'));
  assert.ok(scanTextForLeaks('/Users/alice/code/secret', 't').some((f) => f.rule === 'personal-macos-path'));
});

test('hygiene diagnostics pinpoint stepId, field, and matched path snippet while redacting secrets', () => {
  const pathFinding = scanTextForLeaks('See `/Users/alice/projects/widget/config.json` now', 'Roadmap.md');
  assert.equal(pathFinding[0]?.rule, 'personal-macos-path');
  assert.equal(pathFinding[0]?.excerpt, '/Users/alice/projects/widget/config.json');

  const secretFinding = scanTextForLeaks('token ghp_1234567890abcdefghij123456', 'Roadmap.md');
  assert.equal(secretFinding[0]?.rule, 'github-token');
  assert.equal(secretFinding[0]?.excerpt, 'ghp_12345678...');

  const reg = {
    schema_version: 1,
    repo: 'acme/widget',
    last_run_at: '2026-12-30T00:00:00Z',
    last_analyzed_sha: 'abc1234',
    autonomy_mode: 'full-auto' as const,
    north_stars: [{ id: 'NS-1', title: 'Clean docs', outcome: 'No local paths under /home/builder/work/out' }],
    steps: [
      {
        id: 'rm-007',
        title: 'Audit paths',
        summary: 'Found leak in /Users/alice/dev/acme-widget/README.md',
        north_stars: ['NS-1'],
        tier: 'critical' as const,
        status: 'ready' as const,
        horizon: 'now' as const,
        exit_criteria: ['No leaks remain', 'Replace C:\\Users\\bob\\notes\\plan.md with repo path'],
        consensus: {
          verdict: 'unreviewed' as const,
          claude: 'Clean up token ghp_1234567890abcdefghij123456 immediately',
          codex: '',
          antigravity: '',
        },
      },
    ],
  };

  const findings = scanRegistryForLeaks(reg, 'Roadmap-Registry.md');
  assert.ok(findings.some((f) => f.stepId === undefined && f.field === 'north_stars[0].outcome' && f.excerpt === '/home/builder/work/out'));
  assert.ok(findings.some((f) => f.stepId === 'rm-007' && f.field === 'summary' && f.excerpt === '/Users/alice/dev/acme-widget/README.md'));
  assert.ok(findings.some((f) => f.stepId === 'rm-007' && f.field === 'exit_criteria[1]' && f.excerpt === 'C:\\Users\\bob\\notes\\plan.md'));
  assert.ok(findings.some((f) => f.stepId === 'rm-007' && f.field === 'consensus.claude' && f.excerpt === 'ghp_12345678...'));

  const facade = new RoadmapCoreFacade();
  const validated = facade.validate(reg);
  assert.equal(validated.ok, false);
  assert.ok(validated.hygiene.findings.some((f) => f.stepId === 'rm-007' && f.field === 'summary' && f.excerpt === '/Users/alice/dev/acme-widget/README.md'));

  const rendered = facade.renderWikiBundle(reg);
  assert.equal(rendered.ok, false);
  assert.equal(rendered.hygiene.findings.filter((f) => f.excerpt === '/Users/alice/dev/acme-widget/README.md').length, 1);

  const summary = formatHygieneFindingsSummary(validated.hygiene.findings);
  assert.match(summary, /rm-007\.summary/);
  assert.match(summary, /\/Users\/alice\/dev\/acme-widget\/README\.md/);
});
