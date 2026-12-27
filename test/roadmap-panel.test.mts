import assert from 'node:assert/strict';
import test from 'node:test';
import type { Board, ChangeSet, GitHubIssue, OperationName, Panel, PanelAction, PanelNode, PanelView, RepositoryFacts, Roadmap, Step } from '../native/roadmap-contract.mts';
import { handleProviderInput, MAX_PROVIDER_INPUT_BYTES } from '../native/roadmap-provider.mts';
import { BOARD, FACTS, IDENTITY, makeFacts, makeIssue, makeRoadmap, makeStep, PROJECT, REPO, request } from './roadmap-fixtures.mts';

interface Answer<TResult> {
  readonly ok: boolean;
  readonly result: TResult;
  readonly error?: { readonly code: string };
}
const send = <TResult,>(op: OperationName, params: object): Answer<TResult> =>
  JSON.parse(handleProviderInput(JSON.stringify(request(op, params)), IDENTITY).output) as Answer<TResult>;

const view = (screen: PanelView['screen'], more: Partial<PanelView> = {}): PanelView => ({ screen, page: 0, pageSize: 8, ...more });
const flat = (node: PanelNode): readonly PanelNode[] => [node, ...node.children.flatMap(flat)];
const words = (panel: Panel): readonly string[] => flat(panel.panel.root).flatMap(({ content }) =>
  'label' in content ? [content.label._0] : 'text' in content ? [content.text._0] : 'section' in content ? [content.section._0] : 'light' in content ? [content.light._1] : 'button' in content ? [content.button._0] : []);

function draw(roadmap: Roadmap, wanted: PanelView, facts?: RepositoryFacts): Panel {
  const { ok, result, error } = send<Panel>('render_panel', { repoPath: PROJECT, roadmap, view: wanted, ...(facts ? { facts } : {}) });
  assert.equal(ok, true, error?.code);
  const nodes = flat(result.panel.root);
  assert.ok(nodes.length <= 96 && new Set(nodes.map(({ id }) => id)).size === nodes.length, `node count ${nodes.length}`);
  for (const text of words(result)) assert.ok(text.trim() !== '' && !/[\p{Cf}\p{Cs}]/u.test(text), JSON.stringify(text.slice(0, 60)));
  const controls = nodes.flatMap(({ id, content }) => ('button' in content ? [id] : 'choice' in content ? content.choice.options.map((option) => `${id} ${option.id}`) : []));
  assert.deepEqual(result.actions.map(({ control, option }) => (option === undefined ? control : `${control} ${option}`)).sort(), [...controls].sort());
  return result;
}
const edits = ({ actions }: Panel): readonly PanelAction[] => actions.filter((action) => !('render_panel' in action));
const openUrls = ({ actions }: Panel): readonly string[] =>
  actions.flatMap((action) => ('open_url' in action ? [action.open_url.url] : []));
const syncActions = ({ actions }: Panel): readonly PanelAction[] =>
  actions.filter((action) => 'sync_github' in action);
const only = (step: Step, more: Partial<Roadmap> = {}): Roadmap => makeRoadmap({ steps: [step], ideas: [], ...more });
const stepView = view('step', { stepID: 'rm-101' });

test('every edit that a panel offers changes the step when a person makes it', () => {
  const steps = (['proposed', 'ready', 'in-progress', 'blocked', 'parked', 'idea', 'shipped', 'superseded'] as const).flatMap((status) =>
    [{}, { humanPin: true }, { verifiedCriteriaIndices: [0, 1] }, { tier: 'maybe-later' }, { verifiedCriteriaIndices: [1, 7] }].map((change) => makeStep('rm-101', { status, ...change } as Partial<Step>)));
  for (const step of steps) {
    const roadmap = only(step);
    const offered = edits(draw(roadmap, stepView));
    assert.equal(offered.length === 0, ['shipped', 'superseded'].includes(step.status), step.status);
    for (const { control, option, ...operation } of offered) {
      const [[op, params] = assert.fail()] = Object.entries(operation);
      const answer = send<ChangeSet>(op as OperationName, { repoPath: PROJECT, roadmap, actor: 'human', ...params });
      assert.equal(answer.result?.changedSteps.length, 1, `${step.status} ${control} ${option} ${answer.error?.code}`);
    }
  }
});

test('an idea is a step with the idea status, whatever the saved ideas say', () => {
  const idea = { id: 'rm-101', title: 'Drone', summary: '', tier: 'moonshot', splitNeedsHuman: true, agentPositions: {} } as const;
  const promoted = only(makeStep('rm-101', { title: 'Drone', status: 'ready' }), { ideas: [idea] });
  assert.ok(words(draw(promoted, view('ideas'))).includes('There are no open ideas.'));
  assert.ok(!edits(draw(promoted, stepView)).some((action) => 'steer_idea' in action));
  const unsaved = only(makeStep('rm-101', { title: 'Drone', status: 'idea' }));
  assert.ok(words(draw(unsaved, view('ideas'))).includes('Drone'));
  assert.ok(edits(draw(unsaved, stepView)).every((action) => 'steer_idea' in action));
});

test('objectives show the same counts as load_workspace', () => {
  const roadmap = makeRoadmap();
  const { result } = send<Roadmap>('load_workspace', { repoPath: PROJECT, roadmap });
  const shown = words(draw(roadmap, view('objectives')));
  for (const { id, shipped, total } of result.objectives) assert.ok(shown.some((text) => text.startsWith(id) && text.endsWith(`${shipped} of ${total} steps shipped`)), id);
});

test('shortened and damaged text never holds half a character', () => {
  const gap = `a${' '.repeat(478)}😀 and more`;
  for (const text of [gap, 'x\ud800y', '😀'.repeat(5_000), `x${'😀'.repeat(5_000)}`, '\u2028', '\u200b']) {
    const roadmap = only(makeStep('rm-101', { title: text, summary: text, exitCriteria: [text], dependsOn: [] }), { trajectory: { ...makeRoadmap().trajectory, vision: text, nonGoals: [text] } });
    for (const wanted of [view('roadmap'), stepView, view('objectives')]) draw(roadmap, wanted);
  }
});

test('a wrong view is refused, and a step screen needs a step that exists', () => {
  const code = (wanted: object): string | undefined => send('render_panel', { repoPath: PROJECT, roadmap: makeRoadmap(), view: wanted }).error?.code;
  for (const wrong of [{}, view('step'), view('step', { stepID: '' }), view('roadmap', { pageSize: 17 }), view('roadmap', { pageSize: 0 }), view('roadmap', { page: -1 }), { ...view('roadmap'), extra: 1 }, { ...view('roadmap'), screen: 'other' }]) {
    assert.equal(code(wrong), 'INVALID_PARAMS', JSON.stringify(wrong));
  }
  assert.equal(code(view('step', { stepID: 'rm-404' })), 'NOT_FOUND');
  assert.equal(send('render_panel', { repoPath: PROJECT, view: view('step') }).error?.code, 'INVALID_PARAMS', 'also without a roadmap');
});

test('a step too long to repeat in every control still opens, without edits', () => {
  const long = [{ summary: 'x'.repeat(200_000) }, { summary: '"\\'.repeat(60_000) }, { exitCriteria: Array.from({ length: 30_000 }, () => 'a'), verifiedCriteriaIndices: Array.from({ length: 29_000 }, (_, index) => index + 1_000) }];
  for (const change of long) {
    const roadmap = only(makeStep('rm-101', change));
    assert.ok(JSON.stringify(roadmap).length < MAX_PROVIDER_INPUT_BYTES);
    const panel = draw(roadmap, stepView);
    assert.deepEqual(edits(panel), []);
    assert.ok(words(panel).includes('This step is too long to edit here.'));
    const reply = JSON.stringify(handleProviderInput(JSON.stringify(request('render_panel', { repoPath: PROJECT, roadmap, view: stepView })), IDENTITY).output);
    assert.ok(Buffer.byteLength(reply) < MAX_PROVIDER_INPUT_BYTES, 'it also fits in a worker envelope');
  }
  const editable = draw(only(makeStep('rm-101', { summary: 'x'.repeat(80_000) })), stepView);
  assert.ok(edits(editable).length > 5 && !words(editable).includes('This step is too long to edit here.'));
});

test('long text shows its start and says that it is shortened', () => {
  const vision = (text: string): string | undefined => words(draw(makeRoadmap({ trajectory: { ...makeRoadmap().trajectory, vision: text, nonGoals: [] } }), view('objectives')))
    .find((_, index, all) => all[index - 1] === 'Vision');
  assert.equal(vision('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(vision(`${'\u200b'.repeat(9_000)}${'\n'.repeat(9_000)}Bread  `), 'Bread');
  assert.equal(vision('x'.repeat(4_000)), 'x'.repeat(4_000));
  const cut = vision('😀'.repeat(4_001)) ?? '';
  assert.ok([...cut].length === 4_000 && cut.endsWith('😀… (shortened)'));
  assert.equal(vision('\r\n'.repeat(5_000)), 'No vision is set.');
});

const ITERATION_BOARD: Board = {
  id: 'PVT_kwDOBoard123',
  title: 'Bakery',
  url: 'https://github.com/orgs/invented/projects/1',
  fields: [
    ...BOARD.fields.map((field) => ({ ...field, id: `PVTSSF_lADO_${field.name}` })),
    {
      id: 'PVTIF_lADO_Iteration',
      name: 'Iteration',
      kind: 'iteration',
      iterations: [{ id: 'PVTI_iter_4', title: 'Sprint 4', startDate: '2026-01-01', days: 14 }],
    },
  ],
};

test('step rows show live GitHub facts in quiet text, keep one status light per row, and leak no GraphQL IDs', () => {
  const step = makeStep('rm-101', { status: 'in-progress', horizon: 'now', issueNumber: 11 });
  const sub1: GitHubIssue = { repo: REPO, number: 101, title: 'Sub 1', state: 'closed', unread: [] };
  const sub2: GitHubIssue = { repo: REPO, number: 102, title: 'Sub 2', state: 'closed', unread: [] };
  const sub3: GitHubIssue = { repo: REPO, number: 103, title: 'Sub 3', state: 'open', unread: [] };
  const issue = makeIssue(11, 'rm-101', {
    state: 'open',
    milestone: 'v1.2.0',
    subIssues: [{ repo: REPO, number: 101 }, { repo: REPO, number: 102 }, { repo: REPO, number: 103 }],
    pullRequests: [{ repo: REPO, number: 42, state: 'merged', mergeCommit: 'abc1234' }],
    item: [{
      id: 'PVTI_lADOHiddenItem999',
      values: [
        { field: 'Status', value: 'In progress' },
        { field: 'Tier', value: 'Critical' },
        { field: 'Horizon', value: 'Now' },
        { field: 'Effort', value: 'S' },
        { field: 'Iteration', value: 'Sprint 4' },
      ],
    }],
  });
  const facts = makeFacts([issue, sub1, sub2, sub3], {
    board: ITERATION_BOARD,
    releases: [{ tag: 'v1.2.0', publishedAt: '2026-01-02T00:00:00Z' }],
  });
  const roadmap = only(step);
  const panel = draw(roadmap, view('roadmap'), facts);
  const serialized = JSON.stringify(panel);

  // Zero GraphQL IDs leaked anywhere in the panel.
  assert.doesNotMatch(serialized, /PVT_|PVTI_|PVTF_|PVTSSF_|PVTIF_/);

  // Row rules: at most 1 status light per step row, quiet supporting text for live GitHub metadata.
  const stepRow = flat(panel.panel.root).find(({ id }) => id === 'row-0');
  assert.ok(stepRow);
  const lights = stepRow.children.filter(({ content }) => 'light' in content);
  assert.equal(lights.length, 1);
  const detailNode = stepRow.children.find(({ id }) => id === 'detail-0');
  assert.ok(detailNode && 'label' in detailNode.content && detailNode.content.label._1 === 'secondary');
  const detail = detailNode.content.label._0;
  assert.match(detail, /#11 open/);
  assert.match(detail, /Board: In progress/);
  assert.match(detail, /Sprint 4/);
  assert.match(detail, /2\/3 sub-issues closed/);
  assert.match(detail, /PR #42 merged/);
  assert.match(detail, /Release v1\.2\.0/);
  assert.doesNotMatch(detail, /Drift:/i);

  // Step detail screen shows the same live GitHub facts without leaking GraphQL IDs.
  const detailPanel = draw(roadmap, stepView, facts);
  assert.doesNotMatch(JSON.stringify(detailPanel), /PVT_|PVTI_|PVTF_|PVTSSF_|PVTIF_/);
  const detailText = words(detailPanel).join('\n');
  assert.match(detailText, /#11 open/);
  assert.match(detailText, /Board: In progress/);
  assert.match(detailText, /Sprint 4/);
  assert.match(detailText, /2\/3 sub-issues closed/);
  assert.match(detailText, /PR #42 merged/);
  assert.match(detailText, /Release v1\.2\.0/);

  // 16 linked steps on one page still stay within the 96-node limit.
  const manySteps = Array.from({ length: 16 }, (_, index) => makeStep(`rm-${101 + index}`, { issueNumber: index + 1 }));
  const manyIssues = manySteps.map(({ id, issueNumber }) => makeIssue(issueNumber!, id));
  draw(makeRoadmap({ steps: manySteps, ideas: [] }), view('roadmap', { pageSize: 16 }), makeFacts(manyIssues, { board: ITERATION_BOARD }));

  // Worst-case step screen (16 unverified criteria + full GitHub links + drift + wiki + board + notice) stays within 96 nodes.
  const crowdedStep = makeStep('rm-101', {
    status: 'ready',
    issueNumber: 11,
    dependsOn: ['rm-102'],
    exitCriteria: Array.from({ length: 16 }, (_, index) => `Check ${index + 1}`),
  });
  const crowdedRoadmap = makeRoadmap({
    steps: [crowdedStep, makeStep('rm-102')],
    ideas: [],
    trajectory: { ...makeRoadmap().trajectory, wikiProjectionState: 'current' },
  });
  const crowdedIssue = makeIssue(11, 'rm-101', {
    state: 'closed',
    milestone: 'v1.2.0',
    pullRequests: [{ repo: REPO, number: 42, state: 'merged' }, { repo: REPO, number: 43, state: 'open' }],
  });
  draw(
    crowdedRoadmap,
    view('step', { pageSize: 16, stepID: 'rm-101' }),
    makeFacts([crowdedIssue], { board: ITERATION_BOARD, issuesComplete: false, releases: [{ tag: 'v1.2.0', publishedAt: '2026-01-02T00:00:00Z' }] }),
  );
});

test('panel notes disagreements between Northstar and GitHub and ignores Done-as-shipped and custom labels', () => {
  const agreed = makeStep('rm-101', { status: 'shipped', issueNumber: 11 });
  const closedOpenDrift = makeStep('rm-102', { status: 'ready', horizon: 'now', issueNumber: 12 });
  const boardDrift = makeStep('rm-103', { status: 'ready', horizon: 'now', issueNumber: 13, dependsOn: ['rm-101'] });
  const wrongMarker = makeStep('rm-104', { status: 'ready', issueNumber: 14 });
  const roadmap = makeRoadmap({ steps: [agreed, closedOpenDrift, boardDrift, wrongMarker], ideas: [] });
  const facts = makeFacts([
    makeIssue(11, 'rm-101', {
      state: 'closed',
      labels: ['roadmap:step', 'tier:critical', 'horizon:now', 'agent:codex', 'custom:tag'],
      item: [{ id: 'PVTI_11', values: [{ field: 'Status', value: 'Done' }, { field: 'Tier', value: 'Critical' }, { field: 'Horizon', value: 'Now' }, { field: 'Effort', value: 'S' }] }],
    }),
    makeIssue(12, 'rm-102', { state: 'closed' }),
    makeIssue(13, 'rm-103', {
      state: 'open',
      labels: ['roadmap:step', 'tier:critical', 'horizon:later'],
      blockedBy: [],
      item: [{ id: 'PVTI_13', values: [{ field: 'Status', value: 'Blocked' }, { field: 'Tier', value: 'Critical' }, { field: 'Horizon', value: 'Later' }, { field: 'Effort', value: 'S' }] }],
    }),
    makeIssue(14, 'rm-999', { state: 'open' }),
  ]);

  const panel = draw(roadmap, view('roadmap'), facts);
  const detailOf = (index: number): string => {
    const node = flat(panel.panel.root).find(({ id }) => id === `detail-${index}`);
    assert.ok(node && 'label' in node.content);
    return node.content.label._0;
  };
  assert.doesNotMatch(detailOf(0), /Drift:/i, 'Done on board agrees with shipped and custom labels do not cause drift');
  assert.match(detailOf(1), /Drift:.*issue closed/);
  assert.match(detailOf(2), /Drift:.*board Status Blocked/);
  assert.match(detailOf(2), /Horizon Later|horizon:later/);
  assert.match(detailOf(2), /blockers differ/);
  assert.match(detailOf(3), /Drift:.*rm-999/);

  const stepPanel = draw(roadmap, view('step', { stepID: 'rm-103' }), facts);
  assert.ok(words(stepPanel).some((text) => /Disagrees with GitHub:/i.test(text) && /Blocked/.test(text)));
});

test('panel emits one sync_github action with {} and exact open_url actions for safe GitHub links', () => {
  const step = makeStep('rm-101', { status: 'in-progress', issueNumber: 11 });
  const ideaStep = makeStep('rm-104', { status: 'idea', tier: 'moonshot', horizon: 'someday', objectiveIDs: [] });
  const roadmap = makeRoadmap({
    steps: [step, ideaStep],
    ideas: [{ id: 'rm-104', title: 'Bread by drone', summary: 'Fly it', tier: 'moonshot', splitNeedsHuman: true, agentPositions: {}, discussionNumber: 9 }],
    trajectory: { ...makeRoadmap().trajectory, wikiProjectionState: 'current' },
  });
  const issue = makeIssue(11, 'rm-101', {
    milestone: 'v1.2.0',
    pullRequests: [
      { repo: REPO, number: 42, state: 'merged' },
      { repo: 'other/oven', number: 77, state: 'open' },
    ],
  });
  const facts = makeFacts([issue], {
    board: ITERATION_BOARD,
    releases: [{ tag: 'v1.2.0', publishedAt: '2026-01-02T00:00:00Z' }],
  });

  // Roadmap screen: exactly one sync_github with {}, board + wiki + step issue open_url actions.
  const main = draw(roadmap, view('roadmap'), facts);
  const syncs = syncActions(main);
  assert.equal(syncs.length, 1);
  assert.deepEqual(syncs[0] && 'sync_github' in syncs[0] ? syncs[0].sync_github : null, {});
  assert.deepEqual(Object.keys(syncs[0] && 'sync_github' in syncs[0] ? syncs[0].sync_github : {}), []);
  const mainUrls = openUrls(main);
  assert.ok(mainUrls.includes('https://github.com/orgs/invented/projects/1'));
  assert.ok(mainUrls.includes(`https://github.com/${REPO}/wiki`));
  assert.ok(mainUrls.includes(`https://github.com/${REPO}/issues/11`));
  for (const action of main.actions) {
    if ('open_url' in action) assert.deepEqual(Object.keys(action.open_url), ['url']);
  }

  // Step screen: issue, same-repo PR, and safe release tag are open_url; cross-repo PR stays plain text.
  const detail = draw(roadmap, stepView, facts);
  assert.equal(syncActions(detail).length, 1);
  const detailUrls = openUrls(detail);
  assert.ok(detailUrls.includes(`https://github.com/${REPO}/issues/11`));
  assert.ok(detailUrls.includes(`https://github.com/${REPO}/pull/42`));
  assert.ok(detailUrls.includes(`https://github.com/${REPO}/releases/tag/v1.2.0`));
  assert.ok(!detailUrls.some((url) => url.includes('other/oven')));
  assert.ok(words(detail).some((text) => text.includes('other/oven#77')));

  // Ideas screen: discussion link is open_url.
  const ideas = draw(roadmap, view('ideas'), facts);
  assert.equal(syncActions(ideas).length, 1);
  assert.ok(openUrls(ideas).includes(`https://github.com/${REPO}/discussions/9`));
});

test('panel rejects unsafe open_url targets and renders them only as plain text', () => {
  const step = makeStep('rm-101', { issueNumber: 11 });
  const roadmap = only(step);
  const badBoardUrls = [
    'https://evil.example/orgs/invented/projects/1',
    'http://github.com/orgs/invented/projects/1',
    'https://github.com/orgs/invented/projects/1?tab=2',
    'https://github.com/orgs/invented/projects/1%20',
    'https://github.com/orgs/invented/projects/1/',
    'https://github.com/orgs/invented/./projects/1',
    'https://github.com/orgs/invented/../other/projects/1',
    'https://github.com/orgs/invented/projects/1#bad/frag',
    'https://github.com/orgs/invented/projects/1#',
  ];
  for (const url of badBoardUrls) {
    const facts = makeFacts([makeIssue(11, 'rm-101')], { board: { ...ITERATION_BOARD, url } });
    const panel = draw(roadmap, view('roadmap'), facts);
    assert.ok(!openUrls(panel).includes(url), `must reject ${url}`);
  }

  // A simple #fragment on a valid GitHub board URL is allowed.
  const withFragment = 'https://github.com/orgs/invented/projects/1#view-2';
  const okFragmentPanel = draw(roadmap, view('roadmap'), makeFacts([makeIssue(11, 'rm-101')], { board: { ...ITERATION_BOARD, url: withFragment } }));
  assert.ok(openUrls(okFragmentPanel).includes(withFragment));

  // Unsafe release tag (+ or %) and cross-repo PR stay plain text.
  const unsafeReleaseFacts = makeFacts([makeIssue(11, 'rm-101', {
    milestone: 'v1.2.0+build.1',
    pullRequests: [{ repo: 'other/repo', number: 8, state: 'merged' }],
  })], {
    releases: [{ tag: 'v1.2.0+build.1', publishedAt: '2026-01-02T00:00:00Z' }],
  });
  const detail = draw(roadmap, stepView, unsafeReleaseFacts);
  assert.ok(!openUrls(detail).some((url) => url.includes('releases/tag')));
  assert.ok(!openUrls(detail).some((url) => url.includes('other/repo')));
  const allText = words(detail).join('\n');
  assert.match(allText, /v1\.2\.0\+build\.1/);
  assert.match(allText, /other\/repo#8/);

  // Hostile repo slug emits zero open_url actions.
  const hostileRepo = makeRoadmap({ repoSlug: 'invented/..', steps: [step], ideas: [] });
  const hostileFacts = makeFacts([makeIssue(11, 'rm-101', { repo: 'invented/..' })], { repo: 'invented/..', board: undefined });
  const hostilePanel = draw(hostileRepo, view('roadmap'), hostileFacts);
  assert.deepEqual(openUrls(hostilePanel), []);
});

test('degraded and offline states show one plain notice and keep the roadmap usable', () => {
  const step = makeStep('rm-101', { status: 'ready', issueNumber: 11 });
  const roadmap = only(step);

  // 1. No facts at all.
  const noFacts = draw(roadmap, view('roadmap'));
  assert.equal(openUrls(noFacts).length, 0);
  assert.equal(syncActions(noFacts).length, 0);
  assert.equal(flat(noFacts.panel.root).filter(({ id }) => id === 'github-notice').length, 1);
  assert.ok(words(noFacts).some((text) => /offline/i.test(text)));
  // Offline edits still work on step screen.
  assert.ok(edits(draw(roadmap, stepView)).length > 0);

  // 2. Facts without github (gh or network unavailable).
  const noGitHub = draw(roadmap, view('roadmap'), FACTS);
  assert.equal(openUrls(noGitHub).length, 0);
  assert.equal(syncActions(noGitHub).length, 0);
  assert.equal(flat(noGitHub.panel.root).filter(({ id }) => id === 'github-notice').length, 1);
  assert.ok(words(noGitHub).some((text) => /GitHub is unavailable/i.test(text)));

  // 3. Missing project scope (board unread = denied), even if stale board/item values were included.
  const noScopeFacts = makeFacts([makeIssue(11, 'rm-101', {
    unread: [{ field: 'item', reason: 'denied' }],
    item: [{ id: 'PVTI_stale', values: [{ field: 'Status', value: 'Blocked' }] }],
  })], {
    board: ITERATION_BOARD,
    unread: [{ field: 'board', reason: 'denied' }],
  });
  const noScope = draw(roadmap, view('roadmap'), noScopeFacts);
  assert.equal(flat(noScope.panel.root).filter(({ id }) => id === 'github-notice').length, 1);
  assert.ok(words(noScope).some((text) => /project board/i.test(text) && /denied|scope/i.test(text)));
  assert.ok(!openUrls(noScope).includes(ITERATION_BOARD.url), 'unread board must not emit open_url');
  assert.ok(!words(noScope).some((text) => /Board: Blocked/.test(text)), 'unread item must not be rendered');
  assert.ok(openUrls(noScope).includes(`https://github.com/${REPO}/issues/11`), 'issue links still work');
  assert.equal(syncActions(noScope).length, 1, 'sync preview still works without board scope');

  // 4. Incomplete issue scan shows one plain notice.
  const incomplete = draw(roadmap, view('roadmap'), makeFacts([makeIssue(11, 'rm-101')], { issuesComplete: false }));
  assert.equal(flat(incomplete.panel.root).filter(({ id }) => id === 'github-notice').length, 1);
  assert.ok(words(incomplete).some((text) => /incomplete/i.test(text)));

  // 5. Facts for another repository stay offline with one plain notice and zero GitHub actions.
  const wrongRepo = draw(roadmap, view('roadmap'), makeFacts([makeIssue(11, 'rm-101', { repo: 'other/shop' })], { repo: 'other/shop' }));
  assert.equal(openUrls(wrongRepo).length, 0);
  assert.equal(syncActions(wrongRepo).length, 0);
  assert.equal(flat(wrongRepo.panel.root).filter(({ id }) => id === 'github-notice').length, 1);
  assert.ok(words(wrongRepo).some((text) => /another repository/i.test(text)));
});
