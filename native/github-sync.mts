// Compares the saved roadmap with what the host read from GitHub, and plans what each side takes from the other.
// It decides one field of one step at a time. A value that was not read never causes a change.

import { projectWord as wordKey, projectOptions, fieldDelta } from '../lib/core/project-fields.mts';
import { compareIssueLabels } from '../lib/core/eip-orchestration.mts';
import { DEFAULT_PROMOTE_TIERS, EFFORTS, HORIZONS, STANDARD_LABELS, STATUSES, STEP_ID_PATTERN, TIERS, type RoadmapStep } from '../lib/core/types.mts';
import {
  Refusal, type Board, type BoardField, type BoardItem, type BoardOption, type GitHubChange, type GitHubFacts, type GitHubIssue, type GitHubSyncInput, type GitHubSyncPlan, type GitHubWrite, type IssueRef,
  type Roadmap, type SkippedField, type SkipReason, type Step, type StepChange, type SyncAnswer, type SyncDecision, type SyncedStep, type SyncField, type SyncValues, type Unread, type UnreadReason,
} from './roadmap-contract.mts';

/** Makes the engine's copy of a step, which its label rules need. */
type ToEngineStep = (step: Step) => RoadmapStep;

const CHOICES = {
  status: { board: 'Status', words: STATUSES }, tier: { board: 'Tier', words: TIERS }, horizon: { board: 'Horizon', words: HORIZONS }, effort: { board: 'Effort', words: EFFORTS },
} as const satisfies Partial<Record<SyncField, { readonly board: string; readonly words: readonly string[] }>>;
type ChoiceField = keyof typeof CHOICES;
const CHOICE_FIELDS = Object.keys(CHOICES) as readonly ChoiceField[];
const STEP_ID_FIELD = 'Step ID';
const STEP_LABEL = 'roadmap:step';
const STANDARD = new Set(STANDARD_LABELS.map(({ name }) => name));

const refKey = ({ repo, number }: IssueRef): string => `${repo.toLowerCase()}#${number}`;
const refOf = ({ repo, number }: IssueRef): IssueRef => ({ repo, number });
const isLocked = ({ humanPin, status }: Step): boolean => humanPin || status === 'blocked' || status === 'parked';

function wordOf(values: SyncValues, field: ChoiceField): string | undefined {
  return field === 'effort' ? (values.effort === undefined ? undefined : EFFORTS[values.effort - 1]) : values[field];
}

/** Gives a word its type again. An unknown word gives undefined. */
function valueOf(field: ChoiceField, word: string): SyncValues | undefined {
  const find = <T extends string>(words: readonly T[]): T | undefined => words.find((item) => wordKey(item) === wordKey(word));
  switch (field) {
    case 'status': { const status = find(STATUSES); return status && { status }; }
    case 'tier': { const tier = find(TIERS); return tier && { tier }; }
    case 'horizon': { const horizon = find(HORIZONS); return horizon && { horizon }; }
    case 'effort': { const effort = find(EFFORTS); return effort && { effort: EFFORTS.indexOf(effort) + 1 }; }
  }
}

/** The standard labels of one family, such as tier. A custom label can share the prefix, but it means nothing here. */
const familyWords = (labels: readonly string[], field: ChoiceField): readonly string[] =>
  labels.filter((label) => STANDARD.has(label) && label.startsWith(`${field}:`)).map((label) => label.slice(field.length + 1));

/** The issue fields that the plan compares. The host leaves out what it could not read. If it sends a value anyway, the value can be partial. */
const COMPARED = ['labels', 'item', 'blockedBy', 'criteria'] as const satisfies readonly (keyof GitHubIssue)[];

function withoutUnread(facts: GitHubFacts): GitHubFacts {
  const issues = facts.issues.map((issue) => {
    const kept = { ...issue };
    for (const field of COMPARED) if (issue.unread.some((entry) => entry.field === field)) delete kept[field];
    return kept;
  });
  const { board, ...rest } = facts;
  return { ...rest, issues, ...(board && !facts.unread.some(({ field }) => field === 'board') ? { board } : {}) };
}

/** An item belongs to one issue. When two issues name the same one, a write could change the wrong issue. */
function sharedItems(issues: readonly GitHubIssue[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { id } of issues.flatMap(({ item }) => item ?? [])) (seen.has(id) ? shared : seen).add(id);
  return shared;
}

interface BoardView {
  readonly board: Board | undefined;
  /** Set when the project has a board that could not be read. */
  readonly unread: UnreadReason | undefined;
  readonly fields: ReadonlyMap<string, FieldView>;
}

interface FieldView {
  readonly field: BoardField;
  /** Each option by its word. */
  readonly options: ReadonlyMap<string, BoardOption>;
}

const reasonFor = (unread: readonly Unread[], field: string): UnreadReason => unread.find((entry) => entry.field === field)?.reason ?? 'incomplete';

/** Reports each field that the board lacks once, not once for each step. */
function openBoard({ board, unread }: GitHubFacts, skipped: SkippedField[]): BoardView {
  const fields = new Map<string, FieldView>();
  for (const name of [...CHOICE_FIELDS.map((field) => CHOICES[field].board), STEP_ID_FIELD]) {
    const kind = name === STEP_ID_FIELD ? 'text' : 'single-select';
    const matches = board?.fields.filter(entry => wordKey(entry.name) === wordKey(name)) ?? [];
    const [field] = matches;
    const options = projectOptions(field?.options ?? []);
    if (matches.length > 1 || !options) {
      skipped.push({ field: name, reason: 'ambiguous' });
      continue;
    }
    if (field?.kind === kind) fields.set(name, { field, options });
    else if (board) skipped.push({ field: name, reason: 'no-field' });
  }
  return { board, unread: board ? undefined : unread.find(({ field }) => field === 'board')?.reason, fields };
}

const boardValue = (item: BoardItem | undefined, { name }: BoardField): string => item?.values.find(({ field }) => field === name)?.value ?? '';

type Outcome =
  /** Workshop's value stays, or it becomes this one. GitHub gets the same value. */
  | { readonly kind: 'use'; readonly values: SyncValues }
  | { readonly kind: 'ask'; readonly reason: SyncDecision['reason']; readonly options: readonly SyncValues[] }
  | { readonly kind: 'skip'; readonly reason: SkipReason };

/** Everything known about a step and its issue. */
interface Pair {
  readonly step: Step;
  readonly issue: GitHubIssue;
  readonly base: SyncedStep | undefined;
}

function choose({ step, issue, base }: Pair, field: ChoiceField, view: BoardView): Outcome | undefined {
  const boardField = view.fields.get(CHOICES[field].board)?.field;
  const usesLabels = field !== 'effort';
  if (view.unread) return { kind: 'skip', reason: view.unread };
  if (!usesLabels && !boardField) return undefined;
  if (usesLabels && !issue.labels) return { kind: 'skip', reason: reasonFor(issue.unread, 'labels') };
  if (boardField && !issue.item) return { kind: 'skip', reason: reasonFor(issue.unread, 'item') };

  const mine = wordOf(step, field) ?? '';
  const last = (base && wordOf(base, field)) ?? mine;
  const words = usesLabels ? familyWords(issue.labels ?? [], field) : [];
  const shown = boardField ? boardValue(issue.item?.[0], boardField) : '';
  const onBoard = shown && valueOf(field, shown);
  if (onBoard === undefined) return { kind: 'skip', reason: 'unknown-value' };
  const boardWord = onBoard && wordOf(onBoard, field);

  if (field === 'status' && mine !== 'shipped' && last !== 'shipped' && (issue.state === 'closed' || boardWord === 'shipped')) return { kind: 'skip', reason: 'needs-evidence' };
  const ask = (reason: SyncDecision['reason'], found: readonly string[]): Outcome =>
    ({ kind: 'ask', reason, options: [...new Set([mine, ...found])].flatMap((word) => valueOf(field, word) ?? []) });
  const seen = [...words, ...(boardWord ? [boardWord] : [])];
  const fresh = [...new Set(seen)].filter((word) => word !== mine && word !== last);
  // An issue can have one label of a family, so nobody can tell which of two is right.
  if (words.length > 1) return ask('conflict', seen);
  if (fresh.length > 1) return ask('conflict', fresh);
  const [found] = fresh;
  if (found !== undefined) {
    if (mine === 'shipped' || step.status === 'shipped') return ask('shipped', fresh);
    if (isLocked(step)) return ask('locked', fresh);
    return { kind: 'use', values: valueOf(field, found) ?? {} };
  }
  if (field === 'status' && base?.status === mine) {
    if (mine === 'shipped' && issue.state === 'open') return { kind: 'skip', reason: 'reopened' };
    if ((mine === 'blocked' || mine === 'parked') && words.length === 0) return { kind: 'skip', reason: 'label-removed' };
  }
  return { kind: 'use', values: valueOf(field, mine) ?? {} };
}

interface Links {
  readonly issueByStep: ReadonlyMap<string, IssueRef>;
  readonly stepByIssue: ReadonlyMap<string, string>;
}

/** A dependency is compared only when both steps have a known issue. Every other one stays where it is. */
function mergeDependencies({ step, issue, base }: Pair, { issueByStep, stepByIssue }: Links): Outcome {
  if (!issue.blockedBy) return { kind: 'skip', reason: reasonFor(issue.unread, 'blockedBy') };
  const mine = new Set(step.dependsOn);
  const theirs = new Set(issue.blockedBy.flatMap((ref) => stepByIssue.get(refKey(ref)) ?? []));
  const last = new Set(base?.dependsOn);
  // Whatever one side added or removed since the last sync happens on the other side too.
  const kept = step.dependsOn.filter((id) => !issueByStep.has(id) || theirs.has(id) || !last.has(id));
  const added = [...theirs].filter((id) => !mine.has(id) && !last.has(id));
  const dependsOn = [...new Set([...kept, ...added])];
  if (added.length === 0 && dependsOn.length === mine.size) return { kind: 'use', values: { dependsOn: step.dependsOn } };
  if (step.status !== 'shipped' && !isLocked(step)) return { kind: 'use', values: { dependsOn } };
  return { kind: 'ask', reason: step.status === 'shipped' ? 'shipped' : 'locked', options: [{ dependsOn: step.dependsOn }, { dependsOn }] };
}

/** Finds the steps on a loop, or on a path between two loops, by removing steps that no loop can hold. */
function stepsInLoops(edges: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
  const left = new Set(edges.keys());
  const reversed = new Map<string, string[]>([...left].map((id) => [id, []]));
  for (const [id, targets] of edges) for (const target of targets) reversed.get(target)?.push(id);
  const peel = (next: ReadonlyMap<string, readonly string[]>, back: ReadonlyMap<string, readonly string[]>): void => {
    const waiting = new Map([...left].map((id) => [id, (next.get(id) ?? []).filter((target) => left.has(target)).length]));
    const free = [...left].filter((id) => waiting.get(id) === 0);
    for (let id = free.pop(); id !== undefined; id = free.pop()) {
      left.delete(id);
      for (const before of back.get(id) ?? []) {
        const count = (waiting.get(before) ?? 0) - 1;
        waiting.set(before, count);
        if (count === 0 && left.has(before)) free.push(before);
      }
    }
  };
  peel(edges, reversed);
  peel(reversed, edges);
  return left;
}

const questionKey = ({ field, stepID, issue }: Pick<SyncDecision, 'field' | 'stepID' | 'issue'>): string => `${field} ${refKey(issue)} ${stepID}`;

/** The answers of a person, each checked against the decision that this request leads to. */
function answerTo(answers: ReadonlyMap<string, SyncAnswer>, { step, issue }: Pair, field: SyncField, outcome: Outcome): Outcome {
  const answer = outcome.kind === 'ask' ? answers.get(questionKey({ field, stepID: step.id, issue })) : undefined;
  if (outcome.kind !== 'ask' || !answer) return outcome;
  const same = answer.options.length === outcome.options.length && answer.options.every((option, index) => JSON.stringify(option) === JSON.stringify(outcome.options[index]));
  const values = same ? outcome.options[answer.choice] : undefined;
  return values ? { kind: 'use', values } : outcome;
}

interface Matches {
  readonly pairs: readonly Pair[];
  readonly links: Links;
  /** Steps that need a new issue. */
  readonly missing: readonly Step[];
}

function matchIssues({ steps }: Roadmap, { repo, issues, issuesComplete }: GitHubFacts, shared: ReadonlySet<string>, synced: readonly SyncedStep[], skipped: SkippedField[]): Matches {
  const byKey = new Map(issues.map((issue) => [refKey(issue), issue]));
  if (byKey.size !== issues.length) throw new Refusal('INVALID_PARAMS', 'The facts repeat an issue.');
  const own = repo.toLowerCase();
  const claims = new Map<string, number>();
  for (const { issueNumber: number } of steps) if (number !== undefined) claims.set(refKey({ repo, number }), (claims.get(refKey({ repo, number })) ?? 0) + 1);
  const marked = new Map<string, GitHubIssue[]>();
  for (const issue of issues) {
    if (issue.stepID === undefined || issue.repo.toLowerCase() !== own) continue;
    const found = marked.get(issue.stepID);
    if (found) found.push(issue);
    else marked.set(issue.stepID, [issue]);
  }

  const find = (step: Step): GitHubIssue | SkipReason | undefined => {
    if (step.issueNumber !== undefined) {
      const key = refKey({ repo, number: step.issueNumber });
      const issue = byKey.get(key);
      if (!issue) return 'incomplete';
      if (issue.stepID !== undefined && issue.stepID !== step.id) return 'wrong-issue';
      return claims.get(key) === 1 ? issue : 'ambiguous';
    }
    const [issue, second] = marked.get(step.id) ?? [];
    if (!issue) return undefined;
    if (second || claims.has(refKey(issue))) return 'ambiguous';
    // Anyone can write a marker in an issue, but only a collaborator can add a label.
    if (!issue.labels) return reasonFor(issue.unread, 'labels');
    return issue.labels.includes(STEP_LABEL) ? issue : 'unverified';
  };

  const bases = new Map(synced.map((entry) => [`${refKey(entry.issue)} ${entry.stepID}`, entry]));
  const pairs: Pair[] = [];
  const missing: Step[] = [];
  for (const step of steps) {
    if (step.status === 'superseded') continue;
    const found = find(step);
    if (typeof found === 'object' && found.item?.some(({ id }) => shared.has(id))) skipped.push({ stepID: step.id, field: 'item', reason: 'ambiguous' });
    else if (typeof found === 'object') pairs.push({ step, issue: found, base: bases.get(`${refKey(found)} ${step.id}`) });
    else if (found) skipped.push({ stepID: step.id, field: 'issue', reason: found });
    else if (needsIssue(step)) {
      if (issuesComplete) missing.push(step);
      else skipped.push({ stepID: step.id, field: 'issue', reason: 'incomplete' });
    }
  }
  const links: Links = { issueByStep: new Map(pairs.map(({ step, issue }) => [step.id, refOf(issue)])), stepByIssue: new Map(pairs.map(({ step, issue }) => [refKey(issue), step.id])) };
  return { pairs, links, missing };
}

/** The same steps that the command line gives an issue, without ideas and finished work. A marker needs an ID like rm-101. */
function needsIssue({ id, status, tier }: Step): boolean {
  if (status === 'shipped' || status === 'idea' || !STEP_ID_PATTERN.test(id)) return false;
  return status === 'ready' || status === 'in-progress' || DEFAULT_PROMOTE_TIERS.includes(tier);
}

/** Text from a step cannot start or end one of Northstar's markers. */
const plainText = (text: string): string => text.replaceAll('<!--', '&lt;!--');
const criteriaText = ({ exitCriteria }: Step): string =>
  ['## Exit criteria', '', ...(exitCriteria.length > 0 ? exitCriteria.map((text) => `- ${plainText(text).replace(/\s+/g, ' ').trim()}`) : ['None yet.'])].join('\n');

function issueBody(step: Step): string {
  return [
    `<!-- roadmap-id: ${step.id} -->`, '<!-- northstar:managed -->', '', ...(step.summary ? [plainText(step.summary), ''] : []),
    '<!-- northstar:criteria -->', criteriaText(step), '<!-- /northstar:criteria -->', '',
  ].join('\n');
}

interface Decided {
  readonly pair: Pair;
  /** The fields that both sides will share. */
  readonly values: SyncValues;
}

/** Everything that GitHub needs before the issue shows the decided values. */
function writesFor({ pair: { step, issue }, values }: Decided, view: BoardView, links: Links, toEngineStep: ToEngineStep): readonly GitHubWrite[] {
  const target = refOf(issue);
  const writes: GitHubWrite[] = [];
  const item = issue.item?.[0];
  const { board } = view;
  if (board && issue.item && !item) writes.push({ add_item: { boardID: board.id, issue: target } });

  if (issue.labels) {
    const wanted = compareIssueLabels(toEngineStep({ ...step, ...values }), issue.labels);
    const decided = (label: string): boolean => label === STEP_LABEL || CHOICE_FIELDS.some((field) => field !== 'effort' && values[field] !== undefined && label.startsWith(`${field}:`));
    const add = wanted.add.filter(decided);
    const remove = wanted.remove.filter(decided);
    if (add.length + remove.length > 0) writes.push({ set_labels: { issue: target, expected: issue.labels.filter((label) => /^(tier|horizon|status):/.test(label)), add, remove } });
  }

  const setField = (field: BoardField, next: string, optionID?: string): void => {
    const expected = boardValue(item, field);
    if (!board || !issue.item || !fieldDelta(expected, next)) return;
    writes.push({
      set_field: { boardID: board.id, issue: target, fieldID: field.id, name: field.name, next, ...(item ? { itemID: item.id, expected } : {}), ...(optionID === undefined ? {} : { optionID }) },
    });
  };
  for (const field of CHOICE_FIELDS) {
    const word = wordOf(values, field);
    const boardField = view.fields.get(CHOICES[field].board);
    const option = word === undefined ? undefined : boardField?.options.get(wordKey(word));
    if (boardField && option) setField(boardField.field, option.name, option.id);
  }
  const stepField = view.fields.get(STEP_ID_FIELD);
  if (stepField) setField(stepField.field, step.id);

  if (values.status !== undefined) {
    const next = values.status === 'shipped' ? 'closed' : 'open';
    if (issue.state !== next) writes.push({ set_state: { issue: target, expected: issue.state, next } });
  }
  if (values.dependsOn && issue.blockedBy) {
    const wanted = new Map(values.dependsOn.flatMap((id) => links.issueByStep.get(id) ?? []).map((ref) => [refKey(ref), ref]));
    const current = new Set(issue.blockedBy.map(refKey));
    const add = [...wanted].filter(([key]) => !current.has(key)).map(([, ref]) => ref);
    // A blocker that is not a step belongs to the people who added it.
    const remove = issue.blockedBy.filter((ref) => links.stepByIssue.has(refKey(ref)) && !wanted.has(refKey(ref)));
    if (add.length + remove.length > 0) writes.push({ set_blockers: { issue: target, expected: issue.blockedBy, add, remove } });
  }
  const [criteria] = issue.criteria ?? [];
  const next = criteriaText(step);
  if (criteria !== undefined && criteria.replaceAll('\r\n', '\n') !== next) writes.push({ set_criteria: { issue: target, expected: criteria, next } });
  return writes;
}

/** Names a change by its step and target, so that the same change has the same ID in the next plan. */
function named(stepID: string, write: GitHubWrite): GitHubChange {
  const [kind] = Object.keys(write);
  return { id: 'set_field' in write ? `${stepID}:set_field:${write.set_field.name}` : `${stepID}:${kind}`, stepID, ...write };
}

/** The fields that GitHub already shows with the decided value. */
function agreedValues({ pair: { step, base }, values }: Decided, writes: readonly GitHubWrite[], { issueByStep }: Links): SyncValues {
  const agreed: { -readonly [K in SyncField]?: SyncValues[K] } = {};
  const labels = writes.flatMap((write) => ('set_labels' in write ? [...write.set_labels.add, ...write.set_labels.remove] : []));
  const fields = writes.flatMap((write) => ('set_field' in write ? [wordKey(write.set_field.name)] : []));
  const has = (kind: string): boolean => writes.some((write) => kind in write);
  for (const field of CHOICE_FIELDS) {
    const word = wordOf(values, field);
    if (word === undefined || word !== wordOf(step, field) || fields.includes(field) || labels.some((label) => label.startsWith(`${field}:`))) continue;
    if (field === 'status' && has('set_state')) continue;
    Object.assign(agreed, valueOf(field, word));
  }
  // GitHub cannot show a dependency on a step without an issue. Counting it would make the next sync remove it.
  // An earlier value that this plan could not compare stays, because its issue can be back in the next plan.
  if (values.dependsOn && !has('set_blockers') && JSON.stringify(values.dependsOn) === JSON.stringify(step.dependsOn)) {
    agreed.dependsOn = [...values.dependsOn.filter((id) => issueByStep.has(id)), ...(base?.dependsOn ?? []).filter((id) => !issueByStep.has(id))];
  }
  return agreed;
}

export function planGitHubSync(roadmap: Roadmap, { facts, synced = [], answers: given = [], actor }: Omit<GitHubSyncInput, 'roadmap'>, toEngineStep: ToEngineStep): GitHubSyncPlan {
  if (!facts.github) throw new Refusal('INVALID_PARAMS', 'params.facts.github is missing.');
  const github = withoutUnread(facts.github);
  if (github.repo.toLowerCase() !== roadmap.repoSlug.toLowerCase()) throw new Refusal('INVALID_PARAMS', 'The GitHub facts belong to another repository.');
  if (given.length > 0 && actor !== 'human') throw new Refusal('DENIED', 'Only a person can answer a decision.');
  if (given.some(({ choice, options }) => choice >= options.length)) throw new Refusal('INVALID_PARAMS', 'An answer chooses an option that does not exist.');
  const answers = new Map(given.map((answer) => [questionKey(answer), answer]));

  const skipped: SkippedField[] = [];
  const view = openBoard(github, skipped);
  const { pairs, links, missing } = matchIssues(roadmap, github, sharedItems(facts.github.issues), synced, skipped);
  const merged = new Map(pairs.map((pair) => [pair.step.id, answerTo(answers, pair, 'dependsOn', mergeDependencies(pair, links))]));
  const edges = new Map(roadmap.steps.map(({ id, dependsOn }) => {
    const outcome = merged.get(id);
    return [id, [...new Set([...dependsOn, ...((outcome?.kind === 'use' && outcome.values.dependsOn) || [])])]];
  }));
  const loops = stepsInLoops(edges);
  const closesLoop = ({ id, dependsOn }: Step, { dependsOn: next = [] }: SyncValues): boolean => {
    if (!loops.has(id)) return false;
    const old = new Set(dependsOn);
    return next.some((added) => !old.has(added) && loops.has(added));
  };

  const changes: GitHubChange[] = missing.map((step) => named(step.id, {
    create_issue: { repo: github.repo, title: `[${step.id}] ${step.title}`, body: issueBody(step), labels: compareIssueLabels(toEngineStep(step), []).add },
  }));
  const updates: StepChange[] = [];
  const decisions: SyncDecision[] = [];
  const agreed: SyncedStep[] = [];
  for (const pair of pairs) {
    const { step, issue } = pair;
    let values: SyncValues = {};
    let update: SyncValues = {};
    let waiting = false;
    const settle = (field: SyncField, outcome: Outcome | undefined): void => {
      if (!outcome) return;
      if (outcome.kind === 'skip') skipped.push({ stepID: step.id, field, reason: outcome.reason });
      else if (outcome.kind === 'ask') {
        waiting = true;
        decisions.push({ stepID: step.id, issue: refOf(issue), field, reason: outcome.reason, options: outcome.options });
      } else {
        values = { ...values, ...outcome.values };
        if (JSON.stringify(outcome.values[field]) !== JSON.stringify(step[field])) update = { ...update, ...outcome.values };
      }
    };
    for (const field of CHOICE_FIELDS) {
      const outcome = choose(pair, field, view);
      const settled = outcome && answerTo(answers, pair, field, outcome);
      const boardField = view.fields.get(CHOICES[field].board);
      const word = settled?.kind === 'use' ? wordOf(settled.values, field) : undefined;
      settle(field, boardField && word !== undefined && !boardField.options.has(wordKey(word)) ? { kind: 'skip', reason: 'no-option' } : settled);
    }
    const dependencies = merged.get(step.id);
    settle('dependsOn', dependencies?.kind === 'use' && closesLoop(step, dependencies.values) ? { kind: 'skip', reason: 'cycle' } : dependencies);
    if (!issue.criteria) skipped.push({ stepID: step.id, field: 'exitCriteria', reason: reasonFor(issue.unread, 'criteria') });
    else if (issue.criteria.length === 0) skipped.push({ stepID: step.id, field: 'exitCriteria', reason: 'no-section' });

    const decided: Decided = { pair, values };
    const writes = writesFor(decided, view, links, toEngineStep);
    if (!waiting) {
      changes.push(...writes.map((write) => named(step.id, write)));
      const link = step.issueNumber === undefined ? { issueNumber: issue.number } : {};
      // Every value in an update comes from GitHub, where a person set it. The pin keeps agents from changing it.
      const pin = Object.keys(update).length > 0 && !step.humanPin ? { humanPin: true } : {};
      if (Object.keys(update).length + Object.keys(link).length > 0) updates.push({ id: step.id, ...link, ...update, ...pin });
    }
    const same = agreedValues(decided, writes, links);
    if (Object.keys(same).length > 0) agreed.push({ stepID: step.id, issue: refOf(issue), ...same });
  }
  return { baseRevision: roadmap.revision, observedAt: facts.observedAt, changes, updates, decisions, agreed, skipped };
}
