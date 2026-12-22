// Draws one screen of the saved roadmap as a panel for the host. It is pure, and it changes nothing.
// Each control names the exact request to send, so the host needs no rules of its own.

import {
  Refusal, utf8Length, type EditCommand, type EmptyObject, type Panel, type PanelAction, type PanelContent, type PanelLight, type PanelNode, type PanelScreen,
  type PanelTone, type PanelView, type Roadmap, type SteerAction, type Step, type StepPlan,
} from './roadmap-contract.mts';
import type { StepHorizon, StepStatus } from '../lib/core/types.mts';

const LABEL_BYTES = 240;
/** Reads this much of a long label, because spaces and hidden marks do not count. */
const LABEL_START = 2 * LABEL_BYTES;
const TEXT_LENGTH = 4_000;
const CUT = '… (shortened)';
/** Cleaning a whole long text at once could use up the memory limit. */
const PIECE_LENGTH = 4_096;
/** The edits of one step can use this much of a reply. The rest is for the panel itself. */
const EDIT_BYTES = 850_000;

type Light = readonly [PanelLight, string];
const STATUS: Readonly<Record<StepStatus, Light>> = {
  idea: ['neutral', 'Idea'], proposed: ['neutral', 'Proposed'], ready: ['live', 'Ready'], 'in-progress': ['busy', 'In progress'],
  blocked: ['fail', 'Blocked'], shipped: ['ok', 'Shipped'], parked: ['neutral', 'Parked'], superseded: ['neutral', 'Superseded'],
};
const HORIZON: Readonly<Record<StepHorizon, string>> = { now: 'Now', next: 'Next', later: 'Later', someday: 'Someday' };
const HORIZON_CHOICES: readonly StepHorizon[] = ['now', 'next', 'later', 'someday'];
/** Shipping has its own control, because it needs verified criteria. */
const STATUS_CHOICES: readonly StepStatus[] = ['proposed', 'ready', 'in-progress', 'blocked', 'parked'];
const LINKS: readonly (readonly [PanelScreen, string])[] = [['roadmap', 'Steps'], ['objectives', 'Objectives'], ['ideas', 'Ideas']];

/** Removes what the host refuses to draw: control characters, invisible marks and halves of characters. */
const clean = (text: string): string =>
  text.replace(/\p{Cf}/gu, '').replace(/\p{Cs}/gu, '\ufffd').replace(/\p{Cc}/gu, (mark) => (mark === '\n' ? mark : ' '));

/** Never ends inside a character. */
const start = (text: string, length: number): string => (text.length <= length ? text : text.slice(0, length).replace(/[\ud800-\udbff]$/, ''));

/** One line that fits in a label. */
function line(text: string): string {
  const words = clean(start(text, LABEL_START)).replace(/\s+/g, ' ').trim() || 'Untitled';
  if (utf8Length(words) <= LABEL_BYTES && text.length <= LABEL_START) return words;
  let short = '';
  let size = utf8Length('…');
  for (const mark of words) {
    size += utf8Length(mark);
    if (size > LABEL_BYTES) break;
    short += mark;
  }
  return `${short}…`;
}

/** The start of a text, with its line breaks. It stops reading when it has enough to show. */
function paragraph(source: string): string {
  const text = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  let shown = '';
  let at = 0;
  while (at < text.length && shown.length <= 2 * TEXT_LENGTH) {
    const piece = text.slice(at, at + PIECE_LENGTH + 1);
    const whole = start(piece, PIECE_LENGTH);
    at += whole.length;
    shown = (shown + clean(whole)).trimStart();
  }
  const marks = [...shown.trimEnd()];
  return at >= text.length && marks.length <= TEXT_LENGTH ? marks.join('') : marks.slice(0, TEXT_LENGTH - CUT.length).join('') + CUT;
}

const EMPTY: EmptyObject = {};
const leaf = (id: string, content: PanelContent): PanelNode => ({ id, content, children: [] });
const label = (id: string, text: string, tone: PanelTone = 'primary'): PanelNode => leaf(id, { label: { _0: line(text), _1: tone } });
const note = (id: string, text: string): PanelNode => label(id, text, 'secondary');
const light = (id: string, [kind, word]: Light): PanelNode => leaf(id, { light: { _0: kind, _1: word } });
const button = (id: string, title: string): PanelNode => leaf(id, { button: { _0: title } });
const row = (id: string, children: readonly PanelNode[]): PanelNode => ({ id, content: { row: EMPTY }, children });
const section = (id: string, title: string, children: readonly PanelNode[]): PanelNode => ({ id, content: { section: { _0: title } }, children });
function prose(id: string, text: string): readonly PanelNode[] {
  const shown = paragraph(text);
  return shown ? [leaf(id, { text: { _0: shown } })] : [];
}

interface Page<T> {
  readonly page: number;
  readonly pageCount: number;
  /** Each item with its position in the whole list. */
  readonly rows: readonly (readonly [T, number])[];
}

function paged<T>(items: readonly T[], { page: wanted, pageSize }: PanelView): Page<T> {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(wanted, pageCount - 1);
  const first = page * pageSize;
  return { page, pageCount, rows: items.slice(first, first + pageSize).map((item, index) => [item, first + index] as const) };
}

interface Screen {
  readonly page: number;
  readonly pageCount: number;
  readonly nodes: readonly PanelNode[];
  readonly actions: readonly PanelAction[];
}

const open = (index: number, stepID: string, { pageSize }: PanelView): PanelAction =>
  ({ control: `open-${index}`, render_panel: { view: { screen: 'step', page: 0, pageSize, stepID } } });

function stepsScreen({ steps }: Roadmap, view: PanelView): Screen {
  const { page, pageCount, rows } = paged(steps, view);
  if (steps.length === 0) return { page, pageCount, nodes: [note('empty', 'The roadmap has no steps yet. Ask the Assistant to add some.')], actions: [] };
  const shipped = steps.filter(({ status }) => status === 'shipped').length;
  return {
    page, pageCount,
    nodes: [section('steps', `Steps: ${shipped} of ${steps.length} shipped`, rows.map(([{ id, title, horizon, humanPin, status }, index]) => row(`row-${index}`, [
      label(`title-${index}`, title), note(`detail-${index}`, `${id} · ${HORIZON[horizon]}${humanPin ? ' · Pinned' : ''}`),
      light(`status-${index}`, STATUS[status]), button(`open-${index}`, 'Open'),
    ])))],
    actions: rows.map(([{ id }, index]) => open(index, id, view)),
  };
}

function objectivesScreen({ trajectory, objectives }: Roadmap, view: PanelView): Screen {
  const { page, pageCount, rows } = paged(objectives, view);
  const vision = prose('vision', trajectory.vision);
  const nonGoals = prose('non-goals', trajectory.nonGoals.slice(0, TEXT_LENGTH).map((goal) => `• ${goal}`).join('\n'));
  return {
    page, pageCount, actions: [],
    nodes: [
      section('vision-section', 'Vision', vision.length > 0 ? vision : [note('no-vision', 'No vision is set.')]),
      ...(nonGoals.length > 0 ? [section('non-goals-section', 'Non-goals', nonGoals)] : []),
      section('objectives', 'Objectives', rows.length > 0 ? rows.map(([{ id, title, shipped, total }, index]) => row(`row-${index}`, [
        label(`title-${index}`, title), note(`detail-${index}`, `${id} · ${shipped} of ${total} steps shipped`),
      ])) : [note('no-objectives', 'No objectives are set.')]),
    ],
  };
}

function ideasScreen({ ideas, steps }: Roadmap, view: PanelView): Screen {
  // The host can keep an idea after its step moves on.
  const waiting = new Set(steps.filter(({ status }) => status === 'idea').map(({ id }) => id));
  const { page, pageCount, rows } = paged(ideas.filter(({ id }) => waiting.has(id)), view);
  if (rows.length === 0) return { page, pageCount, nodes: [note('empty', 'There are no open ideas.')], actions: [] };
  return {
    page, pageCount,
    nodes: [section('ideas', 'Ideas', rows.map(([{ id, title, splitNeedsHuman }, index]) => row(`row-${index}`, [
      label(`title-${index}`, title), note(`detail-${index}`, splitNeedsHuman ? `${id} · Needs your decision` : id), button(`open-${index}`, 'Open'),
    ])))],
    actions: rows.map(([{ id }, index]) => open(index, id, view)),
  };
}

interface Controls {
  readonly nodes: readonly PanelNode[];
  readonly actions: readonly PanelAction[];
}

function ideaControls({ id, tier }: Step): Controls {
  const choices: readonly (readonly [SteerAction, string])[] = [['promote', 'Promote'], ...(tier === 'maybe-later' ? [] : [['defer', 'Defer'] as const]), ['park', 'Park']];
  return {
    nodes: choices.map(([action, title]) => button(action, title)),
    actions: choices.map(([action]) => ({ control: action, steer_idea: { ideaID: id, action } })),
  };
}

function verify({ id }: Step, control: string, verifiedCriteriaIndices: readonly number[], markShipped: boolean): PanelAction {
  return { control, verify_ship: { command: { stepID: id, verifiedCriteriaIndices, markShipped } } };
}

/** upsert_step replaces the whole step, so each edit repeats the fields that stay the same. */
function editControls(step: Step, verified: readonly number[]): Controls {
  const { verifiedCriteriaIndices: _verified, issueNumber: _issue, ...same } = step;
  const change = (fields: Partial<StepPlan>): { readonly upsert_step: { readonly command: EditCommand } } => ({ upsert_step: { command: { ...same, ...fields } } });
  const statuses = STATUS_CHOICES.filter((status) => status !== step.status);
  const horizons = HORIZON_CHOICES.filter((horizon) => horizon !== step.horizon);
  const complete = step.exitCriteria.length > 0 && verified.length === step.exitCriteria.length;
  return {
    nodes: [
      leaf('status-choice', { choice: { prompt: 'Status', options: statuses.map((id) => ({ id, label: STATUS[id][1] })), action: 'Change status' } }),
      leaf('horizon-choice', { choice: { prompt: 'Horizon', options: horizons.map((id) => ({ id, label: HORIZON[id] })), action: 'Change horizon' } }),
      button('pin', step.humanPin ? 'Unpin' : 'Pin'), ...(complete ? [button('ship', 'Mark shipped')] : []),
    ],
    actions: [
      ...statuses.map((status) => ({ control: 'status-choice', option: status, ...change({ status }) })),
      ...horizons.map((horizon) => ({ control: 'horizon-choice', option: horizon, ...change({ horizon }) })),
      { control: 'pin', ...change({ humanPin: !step.humanPin }) }, ...(complete ? [verify(step, 'ship', verified, true)] : []),
    ],
  };
}

/** Up to 9 edits repeat the whole step, and up to 17 repeat the verified criteria. A worker envelope escapes them twice. */
function tooLongToEdit(step: Step, verified: readonly number[]): boolean {
  const size = (value: object): number => utf8Length(JSON.stringify(JSON.stringify(value)));
  return 9 * size({ ...step, verifiedCriteriaIndices: [] }) + 17 * size(verified) > EDIT_BYTES;
}

const TOO_LONG: Controls = { nodes: [note('too-long', 'This step is too long to edit here.')], actions: [] };

function stepScreen(step: Step, view: PanelView): Screen {
  const { id, title, summary, status, horizon, humanPin, issueNumber, dependsOn, exitCriteria } = step;
  const { page, pageCount, rows } = paged(exitCriteria, view);
  const met = new Set(step.verifiedCriteriaIndices);
  const verified = exitCriteria.map((_, index) => index).filter((index) => met.has(index));
  const finished = status === 'shipped' || status === 'superseded';
  const locked = finished || status === 'idea' || tooLongToEdit(step, verified);
  const controls: Controls = finished ? { nodes: [], actions: [] } : status === 'idea' ? ideaControls(step) : locked ? TOO_LONG : editControls(step, verified);
  const unmet = locked ? [] : rows.map(([, index]) => index).filter((index) => !met.has(index));
  const facts = [id, HORIZON[horizon], ...(humanPin ? ['Pinned'] : []), ...(issueNumber === undefined ? [] : [`Issue #${issueNumber}`])];
  return {
    page, pageCount,
    nodes: [
      section('step', 'Step', [
        row('step-head', [label('step-title', title), light('step-status', STATUS[status])]), note('step-facts', facts.join(' · ')), ...prose('step-summary', summary),
        ...(dependsOn.length > 0 ? [note('step-depends', `Depends on ${dependsOn.slice(0, LABEL_START).join(', ')}`)] : []),
      ]),
      section('criteria', 'Exit criteria', rows.length > 0 ? rows.map(([text, index]) => row(`criterion-${index}`, [
        label(`criterion-text-${index}`, text), light(`criterion-state-${index}`, met.has(index) ? ['ok', 'Verified'] : ['neutral', 'Not verified']),
        ...(unmet.includes(index) ? [button(`verify-${index}`, 'Mark verified')] : []),
      ])) : [note('no-criteria', 'This step has no exit criteria, so it cannot be shipped.')]),
      ...(controls.nodes.length > 0 ? [section('changes', 'Changes', controls.nodes)] : []),
    ],
    // The operation replaces the whole list, so each action repeats what is already verified.
    actions: [...unmet.map((index) => verify(step, `verify-${index}`, [...verified, index].sort((a, b) => a - b), false)), ...controls.actions],
  };
}

function drawScreen(roadmap: Roadmap, view: PanelView): Screen {
  if (!roadmap.initialized) return { page: 0, pageCount: 1, nodes: [note('empty', 'This project has no roadmap yet. Ask the Assistant to set up Northstar.')], actions: [] };
  switch (view.screen) {
    case 'roadmap': return stepsScreen(roadmap, view);
    case 'objectives': return objectivesScreen(roadmap, view);
    case 'ideas': return ideasScreen(roadmap, view);
    case 'step': {
      const step = roadmap.steps.find(({ id }) => id === view.stepID);
      if (!step) throw new Refusal('NOT_FOUND', `The roadmap has no step ${view.stepID}.`);
      return stepScreen(step, view);
    }
  }
}

const uses = (node: PanelNode, kind: string): boolean => Object.hasOwn(node.content, kind) || node.children.some((child) => uses(child, kind));

/** Names the oldest panel version that has every kind of node in use. */
function panelContract(root: PanelNode): Panel['panel']['contract'] {
  if (uses(root, 'text')) return 'ade/panel@0.4';
  return uses(root, 'light') || uses(root, 'choice') ? 'ade/panel@0.2' : 'ade/panel@0.1';
}

export function drawPanel(roadmap: Roadmap, view: PanelView): Panel {
  const { page, pageCount, nodes, actions } = drawScreen(roadmap, view);
  const links = roadmap.initialized ? LINKS.filter(([screen]) => screen !== view.screen) : [];
  const menu = links.length > 0 ? [row('screens', links.map(([screen, title]) => button(`show-${screen}`, title)))] : [];
  const root: PanelNode = { id: 'northstar', content: { column: EMPTY }, children: [...menu, ...nodes] };
  return {
    baseRevision: roadmap.revision, page, pageCount, panel: { contract: panelContract(root), revision: roadmap.revision, root },
    actions: [...links.map(([screen]): PanelAction => ({ control: `show-${screen}`, render_panel: { view: { screen, page: 0, pageSize: view.pageSize } } })), ...actions],
  };
}
