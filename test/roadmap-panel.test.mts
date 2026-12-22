import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChangeSet, OperationName, Panel, PanelAction, PanelNode, PanelView, Roadmap, Step } from '../native/roadmap-contract.mts';
import { handleProviderInput, MAX_PROVIDER_INPUT_BYTES } from '../native/roadmap-provider.mts';
import { IDENTITY, makeRoadmap, makeStep, PROJECT, request } from './roadmap-fixtures.mts';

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

function draw(roadmap: Roadmap, wanted: PanelView): Panel {
  const { ok, result, error } = send<Panel>('render_panel', { repoPath: PROJECT, roadmap, view: wanted });
  assert.equal(ok, true, error?.code);
  const nodes = flat(result.panel.root);
  assert.ok(nodes.length <= 96 && new Set(nodes.map(({ id }) => id)).size === nodes.length);
  for (const text of words(result)) assert.ok(text.trim() !== '' && !/[\p{Cf}\p{Cs}]/u.test(text), JSON.stringify(text.slice(0, 60)));
  const controls = nodes.flatMap(({ id, content }) => ('button' in content ? [id] : 'choice' in content ? content.choice.options.map((option) => `${id} ${option.id}`) : []));
  assert.deepEqual(result.actions.map(({ control, option }) => (option === undefined ? control : `${control} ${option}`)).sort(), [...controls].sort());
  return result;
}
const edits = ({ actions }: Panel): readonly PanelAction[] => actions.filter((action) => !('render_panel' in action));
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
