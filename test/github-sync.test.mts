import assert from 'node:assert/strict';
import test from 'node:test';
import type { Board, BoardValue, GitHubChange, GitHubIssue, GitHubSyncInput, GitHubSyncPlan, IssueRef, PullRequest, RepositoryFacts, Roadmap, Step, SyncedStep, SyncValues } from '../native/roadmap-contract.mts';
import { compareIssueLabels } from '../lib/core/eip-orchestration.mts';
import { EFFORTS, normalizeStep, type RoadmapStep } from '../lib/core/types.mts';
import { planGitHubSync, type PlannerRoadmap, type PlannerStep, type PlannerSyncPlan } from '../native/github-sync.mts';
import { handleProviderInput } from '../native/roadmap-provider.mts';
import { BOARD, FACTS, IDENTITY, makeFacts, makeIssue, makeRoadmap, makeStep, PROJECT, REPO, request, VALID_PARAMS } from './roadmap-fixtures.mts';

type Extra = Omit<GitHubSyncInput, 'repoPath' | 'roadmap' | 'facts'>;
interface World {
  readonly roadmap: Roadmap;
  readonly facts: RepositoryFacts;
}

const send = (op: string, params: object): { readonly ok: boolean; readonly result?: unknown; readonly error?: { readonly code: string } } =>
  JSON.parse(handleProviderInput(JSON.stringify(request(op, params)), IDENTITY).output);

function plan({ roadmap, facts }: World, extra: Extra = {}): GitHubSyncPlan {
  const reply = send('plan_github_sync', { repoPath: PROJECT, roadmap, facts, ...extra });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.result as GitHubSyncPlan;
}

const world = (steps: readonly Step[], issues: readonly GitHubIssue[], more: Parameters<typeof makeFacts>[1] = {}): World =>
  ({ roadmap: makeRoadmap({ steps, ideas: [] }), facts: makeFacts(issues, more) });
const linked = (id: string, issueNumber: number, changes: Partial<Step> = {}): Step => makeStep(id, { issueNumber, ...changes });
const ref = (number: number, repo = REPO): IssueRef => ({ repo, number });
const synced = (stepID: string, number: number, values: SyncValues): SyncedStep => ({ stepID, issue: ref(number), ...values });

/** Changes the values that an issue has on the board. An empty value clears the field. */
function onBoard(issue: GitHubIssue, values: Readonly<Record<string, string>>): GitHubIssue {
  const item = issue.item?.[0] ?? { id: `item-${issue.number}`, values: [] };
  const changed: BoardValue[] = Object.entries(values).map(([field, value]) => ({ field, value }));
  const kept = item.values.filter(({ field }) => !changed.some((value) => value.field === field));
  return { ...issue, item: [{ ...item, values: [...kept, ...changed.filter(({ value }) => value !== '')] }] };
}

const kinds = ({ changes }: GitHubSyncPlan): readonly string[] => changes.map(({ id }) => id);
const quiet = (result: GitHubSyncPlan, note = ''): void =>
  assert.deepEqual([result.changes, result.updates, result.decisions], [[], [], []], note);

/** An invented GitHub and Workshop. They do what the plan says, and refuse a value that is not the expected one. This board sets a status for each new item. */
function apply({ roadmap, facts }: World, { changes, updates }: GitHubSyncPlan): World {
  const github = facts.github!;
  let issues = [...github.issues];
  let steps = roadmap.steps.map((step) => ({ ...step, ...updates.find(({ id }) => id === step.id) }));
  const edit = (target: IssueRef, change: (issue: GitHubIssue) => GitHubIssue): void => {
    assert.ok(issues.some(({ repo, number }) => repo === target.repo && number === target.number));
    issues = issues.map((issue) => (issue.repo === target.repo && issue.number === target.number ? change(issue) : issue));
  };
  const same = (a: IssueRef, b: IssueRef): boolean => a.repo === b.repo && a.number === b.number;
  for (const change of changes) {
    if ('create_issue' in change) {
      const number = 900 + issues.length;
      issues.push({ ...makeIssue(number, change.stepID), labels: change.create_issue.labels, item: [] });
      steps = steps.map((step) => (step.id === change.stepID ? { ...step, issueNumber: number } : step));
    } else if ('set_state' in change) edit(change.set_state.issue, (issue) => {
      assert.equal(issue.state, change.set_state.expected);
      return { ...issue, state: change.set_state.next };
    });
    else if ('set_criteria' in change) edit(change.set_criteria.issue, (issue) => {
      assert.deepEqual(issue.criteria, [change.set_criteria.expected]);
      return { ...issue, criteria: [change.set_criteria.next] };
    });
    else if ('add_item' in change) edit(change.add_item.issue, (issue) => ({ ...issue, item: [{ id: `item-${issue.number}`, values: [{ field: 'Status', value: 'Proposed' }] }] }));
    else if ('set_labels' in change) {
      const { issue: target, expected, add, remove } = change.set_labels;
      edit(target, (issue) => {
        assert.deepEqual((issue.labels ?? []).filter((label) => /^(tier|horizon|status):/.test(label)).sort(), [...expected].sort());
        return { ...issue, labels: [...(issue.labels ?? []).filter((label) => !remove.includes(label)), ...add] };
      });
    } else if ('set_blockers' in change) {
      const { issue: target, expected, add, remove } = change.set_blockers;
      edit(target, (issue) => {
        assert.deepEqual(issue.blockedBy, expected);
        return { ...issue, blockedBy: [...(issue.blockedBy ?? []).filter((blocker) => !remove.some((gone) => same(gone, blocker))), ...add] };
      });
    } else {
      const { issue: target, itemID, fieldID, name, expected, next, optionID } = change.set_field;
      const options = (github.board ?? BOARD).fields.find(({ id }) => id === fieldID)?.options;
      assert.equal(options?.find(({ id }) => id === optionID)?.name, options ? next : undefined);
      edit(target, (issue) => {
        const item = issue.item?.[0];
        assert.ok(item);
        assert.equal(itemID ?? item.id, item.id);
        assert.equal(expected === undefined, itemID === undefined);
        if (expected !== undefined) assert.equal(item.values.find(({ field }) => field === name)?.value ?? '', expected);
        return onBoard(issue, { [name]: next });
      });
    }
  }
  return { roadmap: { ...roadmap, steps, revision: roadmap.revision + 1 }, facts: { ...facts, github: { ...github, issues } } };
}

test('a step that agrees with GitHub needs nothing, and the plan says what both sides have', () => {
  const result = plan(world([linked('rm-101', 11)], [makeIssue(11, 'rm-101')]));
  quiet(result);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual([result.baseRevision, result.observedAt], [3, FACTS.observedAt]);
  assert.deepEqual(result.agreed, [synced('rm-101', 11, { status: 'ready', tier: 'critical', horizon: 'now', effort: 2, dependsOn: [] })]);
});

test('the side that changed since the last sync wins, and GitHub wins when both did', () => {
  const base = [synced('rm-101', 11, { status: 'ready', tier: 'critical', horizon: 'now', effort: 2 })];
  const issue = makeIssue(11, 'rm-101');

  const local = plan(world([linked('rm-101', 11, { status: 'in-progress', horizon: 'next', effort: 3 })], [issue]), { synced: base });
  assert.deepEqual(local.updates, []);
  assert.deepEqual(kinds(local), ['rm-101:set_labels', 'rm-101:set_field:Status', 'rm-101:set_field:Horizon', 'rm-101:set_field:Effort']);

  const moved = onBoard(issue, { Status: 'In progress', Horizon: 'Later', Effort: 'XL' });
  const remote = plan(world([linked('rm-101', 11)], [moved]), { synced: base });
  assert.deepEqual(remote.updates, [{ id: 'rm-101', status: 'in-progress', horizon: 'later', effort: 5, humanPin: true }]);
  // The label still has the old horizon, so it follows the board.
  assert.deepEqual(remote.changes, [{
    id: 'rm-101:set_labels', stepID: 'rm-101',
    set_labels: { issue: ref(11), expected: ['tier:critical', 'horizon:now'], add: ['horizon:later'], remove: ['horizon:now'] },
  }]);

  const both = plan(world([linked('rm-101', 11, { horizon: 'next' })], [onBoard(issue, { Horizon: 'Later' })]), { synced: base });
  assert.deepEqual(both.updates, [{ id: 'rm-101', horizon: 'later', humanPin: true }]);
  const first = plan(world([linked('rm-101', 11, { horizon: 'next' })], [issue]));
  assert.deepEqual(first.updates, [{ id: 'rm-101', horizon: 'now', humanPin: true }]);
});

test('a label that a person changes steers like the board does', () => {
  const issue = makeIssue(11, 'rm-101', { labels: ['roadmap:step', 'tier:moonshot', 'horizon:now', 'status:blocked'] });
  const base = [synced('rm-101', 11, { tier: 'critical', status: 'ready' })];
  const result = plan(world([linked('rm-101', 11)], [issue]), { synced: base });
  assert.deepEqual(result.updates, [{ id: 'rm-101', status: 'blocked', tier: 'moonshot', humanPin: true }]);
  assert.deepEqual(kinds(result), ['rm-101:set_field:Status', 'rm-101:set_field:Tier']);
});

test('two different new values on GitHub need a person', () => {
  const issue = onBoard(makeIssue(11, 'rm-101', { labels: ['roadmap:step', 'tier:moonshot', 'horizon:now', 'horizon:next'] }), { Tier: 'Maybe later' });
  const result = plan(world([linked('rm-101', 11)], [issue]), { synced: [synced('rm-101', 11, { tier: 'critical' })] });
  assert.deepEqual([result.changes, result.updates], [[], []]);
  assert.deepEqual(result.decisions, [
    { stepID: 'rm-101', issue: ref(11), field: 'tier', reason: 'conflict', options: [{ tier: 'critical' }, { tier: 'moonshot' }, { tier: 'maybe-later' }] },
    { stepID: 'rm-101', issue: ref(11), field: 'horizon', reason: 'conflict', options: [{ horizon: 'now' }, { horizon: 'next' }] },
  ]);
});

test('a GitHub edit on a locked step changes neither side until a person answers', () => {
  const issue = onBoard(makeIssue(11, 'rm-101'), { Horizon: 'Later' });
  const options = [{ horizon: 'now' }, { horizon: 'later' }] as const;
  const pinned = world([linked('rm-101', 11, { humanPin: true })], [issue]);
  const asked = plan(pinned);
  assert.deepEqual([asked.changes, asked.updates], [[], []]);
  assert.deepEqual(asked.decisions, [{ stepID: 'rm-101', issue: ref(11), field: 'horizon', reason: 'locked', options }]);
  assert.ok(!asked.agreed.some(({ horizon }) => horizon));

  const answer = { stepID: 'rm-101', issue: ref(11), field: 'horizon', options, choice: 1 } as const;
  const taken = plan(pinned, { actor: 'human', answers: [answer] });
  assert.deepEqual([taken.updates, kinds(taken), taken.decisions], [[{ id: 'rm-101', horizon: 'later' }], ['rm-101:set_labels'], []]);
  const kept = plan(pinned, { actor: 'human', answers: [{ ...answer, choice: 0 }] });
  assert.deepEqual([kept.updates, kinds(kept), kept.decisions], [[], ['rm-101:set_field:Horizon'], []]);

  // GitHub changed again after the person looked.
  const late = plan(world(pinned.roadmap.steps, [onBoard(issue, { Horizon: 'Someday' })]), { actor: 'human', answers: [answer] });
  assert.deepEqual([late.updates, late.changes, late.decisions.length], [[], [], 1]);
  for (const actor of ['agent', undefined] as const) {
    assert.equal(send('plan_github_sync', { repoPath: PROJECT, ...pinned, ...(actor ? { actor } : {}), answers: [answer] }).error?.code, 'DENIED');
  }
  assert.equal(send('plan_github_sync', { repoPath: PROJECT, ...pinned, actor: 'human', answers: [{ ...answer, choice: 2 }] }).error?.code, 'INVALID_PARAMS');

  for (const status of ['blocked', 'parked'] as const) {
    const result = plan(world([linked('rm-101', 11, { status })], [makeIssue(11, 'rm-101')]));
    assert.deepEqual(result.decisions.map(({ field, reason }) => [field, reason]), [['status', 'locked']], status);
  }
});

test('a GitHub edit that Workshop accepts pins the step, and nothing else does', () => {
  const later = onBoard(makeIssue(11, 'rm-101'), { Horizon: 'Later' });
  const answered = (step: Partial<Step>, issue: GitHubIssue, choice: number): GitHubSyncPlan => {
    const now = world([linked('rm-101', 11, step)], [issue]);
    const answers = plan(now).decisions.map(({ reason: _reason, ...decision }) => ({ ...decision, choice }));
    assert.equal(answers.length, 1);
    return plan(now, { actor: 'human', answers });
  };
  const conflict = { ...later, labels: ['roadmap:step', 'tier:critical', 'horizon:next'] };
  assert.deepEqual(answered({}, conflict, 2).updates, [{ id: 'rm-101', horizon: 'later', humanPin: true }]);
  assert.deepEqual(answered({}, conflict, 0).updates, []);
  const parked = { ...onBoard(makeIssue(11, 'rm-101'), { Status: 'Parked', Horizon: 'Later' }), labels: ['roadmap:step', 'tier:critical', 'horizon:now', 'status:parked'] };
  assert.deepEqual(answered({ status: 'parked' }, parked, 1).updates, [{ id: 'rm-101', horizon: 'later', humanPin: true }]);

  // A link, or a change that goes to GitHub, is not a GitHub edit.
  assert.deepEqual(plan(world([makeStep('rm-101')], [makeIssue(11, 'rm-101')])).updates, [{ id: 'rm-101', issueNumber: 11 }]);
  assert.deepEqual(plan(world([linked('rm-101', 11, { horizon: 'next' })], [makeIssue(11, 'rm-101')]), { synced: [synced('rm-101', 11, { horizon: 'now' })] }).updates, []);
});

test('an answer counts only for the issue that the question was about', () => {
  const later = (issue: GitHubIssue): GitHubIssue => onBoard(issue, { Horizon: 'Later' });
  const [decision] = plan(world([linked('rm-101', 11, { humanPin: true })], [later(makeIssue(11, 'rm-101'))])).decisions;
  assert.ok(decision);
  const { reason: _reason, ...question } = decision;
  const answers = [{ ...question, choice: 1 }];
  const relinked = world([linked('rm-101', 12, { humanPin: true })], [later(makeIssue(12, 'rm-101'))]);
  const result = plan(relinked, { actor: 'human', answers });
  assert.deepEqual([result.changes, result.updates], [[], []]);
  assert.deepEqual(result.decisions, [{ ...decision, issue: ref(12) }]);

  const elsewhere = plan(relinked, { actor: 'human', answers: [{ ...question, issue: ref(12, 'invented/cafe'), choice: 1 }] });
  assert.deepEqual([elsewhere.changes, elsewhere.updates, elsewhere.decisions.length], [[], [], 1]);
  const { issue: _issue, ...unbound } = question;
  assert.equal(send('plan_github_sync', { repoPath: PROJECT, ...relinked, actor: 'human', answers: [{ ...unbound, choice: 1 }] }).error?.code, 'INVALID_PARAMS');
});

test('a step with an open question changes nowhere until all its questions have answers', () => {
  const issue = onBoard(makeIssue(11, 'rm-101', { criteria: ['old'] }), { Horizon: 'Later', Effort: 'XL', 'Step ID': '' });
  const free = onBoard(makeIssue(12, 'rm-102'), { Horizon: 'Next' });
  const now = world([linked('rm-101', 11, { humanPin: true }), linked('rm-102', 12)], [issue, free]);
  const asked = plan(now);
  assert.deepEqual(asked.decisions.map(({ field }) => field), ['horizon', 'effort']);
  assert.deepEqual([asked.updates, kinds(asked)], [[{ id: 'rm-102', horizon: 'next', humanPin: true }], ['rm-102:set_labels']]);

  const answers = asked.decisions.map(({ reason: _reason, ...decision }) => ({ ...decision, choice: 1 }));
  const half = plan(now, { actor: 'human', answers: answers.slice(0, 1) });
  assert.deepEqual([half.updates, half.changes, half.decisions.map(({ field }) => field)], [asked.updates, asked.changes, ['effort']]);
  const done = plan(now, { actor: 'human', answers });
  assert.deepEqual([done.decisions, done.updates], [[], [{ id: 'rm-101', horizon: 'later', effort: 5 }, ...asked.updates]]);
  assert.deepEqual(kinds(done), ['rm-101:set_labels', 'rm-101:set_field:Step ID', 'rm-101:set_criteria', 'rm-102:set_labels']);

  // A new link waits too.
  const { decisions, updates } = plan(world([makeStep('rm-101', { humanPin: true })], [issue]));
  assert.deepEqual([decisions.length, updates], [2, []]);
});

test('two issues cannot claim one board item', () => {
  const first = makeIssue(11, 'rm-101');
  const steps = [linked('rm-101', 11, { tier: 'moonshot' }), linked('rm-102', 12, { tier: 'moonshot' })];
  const reported = (issues: readonly GitHubIssue[], some = steps): unknown => {
    const result = plan(world(some, issues));
    quiet(result);
    assert.deepEqual(result.agreed, []);
    return result.skipped;
  };
  const skip = (stepID: string): object => ({ stepID, field: 'item', reason: 'ambiguous' });
  assert.deepEqual(reported([first, makeIssue(12, 'rm-102', { item: first.item })]), [skip('rm-101'), skip('rm-102')]);
  // The other issue can be in another repository, belong to no step, or have an item that was only partly read.
  const stranger = { ...makeIssue(12, 'rm-999'), repo: 'invented/cafe', item: first.item };
  assert.deepEqual(reported([first, stranger], steps.slice(0, 1)), [skip('rm-101')]);
  assert.deepEqual(reported([first, { ...stranger, unread: [{ field: 'item', reason: 'incomplete' }] }], steps.slice(0, 1)), [skip('rm-101')]);
});

test('a person who edits a locked step in Workshop can still send it to GitHub', () => {
  const result = plan(world([linked('rm-101', 11, { humanPin: true, horizon: 'next' })], [makeIssue(11, 'rm-101')]), { synced: [synced('rm-101', 11, { horizon: 'now' })] });
  assert.deepEqual([result.decisions, result.updates, kinds(result)], [[], [], ['rm-101:set_labels', 'rm-101:set_field:Horizon']]);
});

test('GitHub never ships a step, and a shipped step closes its issue', () => {
  const issue = makeIssue(11, 'rm-101');
  for (const done of [onBoard(issue, { Status: 'Shipped' }), { ...issue, state: 'closed' as const }]) {
    const result = plan(world([linked('rm-101', 11)], [done]));
    quiet(result);
    assert.deepEqual(result.skipped, [{ stepID: 'rm-101', field: 'status', reason: 'needs-evidence' }]);
    assert.ok(!result.agreed.some(({ status }) => status));
  }
  const shipped = linked('rm-101', 11, { status: 'shipped' });
  const base = { synced: [synced('rm-101', 11, { status: 'ready' })] };
  assert.deepEqual(kinds(plan(world([shipped], [issue]), base)), ['rm-101:set_field:Status', 'rm-101:set_state']);
  // Without a last value, nobody knows whether GitHub is behind or a person reopened the work.
  assert.deepEqual(plan(world([shipped], [issue])).decisions.map(({ reason, options }) => [reason, options]), [['shipped', [{ status: 'shipped' }, { status: 'ready' }]]]);
});

test('only labels of a changed family change, and other labels stay', () => {
  const issue = makeIssue(11, 'rm-101', { labels: ['roadmap:step', 'tier:critical', 'horizon:now', 'agent:codex', 'tier:custom', 'status:in-progress', 'needs:human-decision', 'bug'] });
  const result = plan(world([linked('rm-101', 11, { tier: 'moonshot' })], [issue]), { synced: [synced('rm-101', 11, { tier: 'critical' })] });
  const change = result.changes.find((entry): entry is Extract<GitHubChange, { set_labels: unknown }> => 'set_labels' in entry);
  assert.deepEqual([change?.set_labels.add, change?.set_labels.remove], [['tier:moonshot'], ['tier:critical']]);
});

test('missing data never causes a change', () => {
  const step = linked('rm-101', 11, { tier: 'moonshot', horizon: 'later', status: 'in-progress', effort: 5, dependsOn: ['rm-102'] });
  const other = linked('rm-102', 12);
  const { labels: _labels, item: _item, blockedBy: _blockers, ...rest } = makeIssue(11, 'rm-101');
  const unread = ['labels', 'item', 'blockedBy'].map((field) => ({ field, reason: 'denied' as const }));
  const result = plan(world([step, other], [{ ...rest, unread }, makeIssue(12, 'rm-102')]));
  quiet(result);
  assert.deepEqual(result.skipped, (['status', 'tier', 'horizon', 'effort', 'dependsOn'] as const).map((field) => ({ stepID: 'rm-101', field, reason: 'denied' })));
  assert.ok(!result.agreed.some(({ stepID }) => stepID === 'rm-101'));

  // Without a reason, a missing field still counts as unread.
  quiet(plan(world([step, other], [rest, makeIssue(12, 'rm-102')])));
  const { github } = makeFacts([makeIssue(11, 'rm-101')]);
  const { board: _board, ...noBoard } = github!;
  const boardless = plan({ roadmap: makeRoadmap({ steps: [step, other], ideas: [] }), facts: { ...FACTS, github: { ...noBoard, unread: [{ field: 'board', reason: 'failed' }] } } });
  assert.deepEqual([boardless.updates, boardless.decisions], [[], []]);
  assert.deepEqual(boardless.changes.filter((change) => !('set_blockers' in change)), []);
  assert.ok(boardless.skipped.some(({ stepID, reason }) => stepID === 'rm-102' && reason === 'incomplete'));
});

test('a value that is both given and unread counts as unread', () => {
  const step = linked('rm-101', 11, { dependsOn: ['rm-102', 'rm-103'] });
  const steps = [step, linked('rm-102', 12), linked('rm-103', 13)];
  const others = [makeIssue(12, 'rm-102'), makeIssue(13, 'rm-103')];
  const base = { synced: [synced('rm-101', 11, { dependsOn: ['rm-102', 'rm-103'] })] };
  const agreed = (result: GitHubSyncPlan): SyncedStep | undefined => result.agreed.find(({ stepID }) => stepID === 'rm-101');
  for (const blockedBy of [[], [ref(12)]]) {
    const result = plan(world(steps, [makeIssue(11, 'rm-101', { blockedBy, unread: [{ field: 'blockedBy', reason: 'incomplete' }] }), ...others]), base);
    quiet(result);
    assert.deepEqual(result.skipped, [{ stepID: 'rm-101', field: 'dependsOn', reason: 'incomplete' }]);
    assert.equal(agreed(result)?.dependsOn, undefined);
  }

  const fields = ['labels', 'item', 'blockedBy', 'criteria'];
  const wrong = onBoard(makeIssue(11, 'rm-101', { labels: ['roadmap:step', 'tier:moonshot'], criteria: ['old'] }), { Horizon: 'Later' });
  const all = plan(world(steps, [{ ...wrong, unread: fields.map((field) => ({ field, reason: 'failed' })) }, ...others]), base);
  quiet(all);
  assert.equal(agreed(all), undefined);
  assert.deepEqual(all.skipped.map(({ field, reason }) => [field, reason]), ['status', 'tier', 'horizon', 'effort', 'dependsOn', 'exitCriteria'].map((field) => [field, 'failed']));

  const noBoard = plan(world([linked('rm-101', 11)], [onBoard(makeIssue(11, 'rm-101'), { Horizon: 'Later' })], { unread: [{ field: 'board', reason: 'failed' }] }));
  quiet(noBoard);
  assert.deepEqual(noBoard.skipped.map(({ reason }) => reason), Array(4).fill('failed'));
});

test('a project without a board still syncs its labels', () => {
  const facts = makeFacts([{ ...makeIssue(11, 'rm-101'), labels: ['roadmap:step', 'tier:critical', 'horizon:later'] }]);
  const { board: _board, ...github } = facts.github!;
  const result = plan({ roadmap: makeRoadmap({ steps: [linked('rm-101', 11)], ideas: [] }), facts: { ...facts, github } });
  assert.deepEqual([result.updates, result.changes, result.skipped], [[{ id: 'rm-101', horizon: 'later', humanPin: true }], [], []]);
});

test('an issue matches by its repository and number, never by its step ID alone', () => {
  const theirs = onBoard({ ...makeIssue(11, 'rm-101'), repo: 'invented/cafe' }, { Horizon: 'Someday' });
  const missing = plan(world([linked('rm-101', 11)], [theirs]));
  quiet(missing);
  assert.deepEqual(missing.skipped, [{ stepID: 'rm-101', field: 'issue', reason: 'incomplete' }]);
  quiet(plan(world([linked('rm-101', 11)], [theirs, makeIssue(11, 'rm-101')])));

  // An old value of another issue says nothing about this one.
  const other: SyncedStep = { stepID: 'rm-101', issue: ref(11, 'invented/cafe'), horizon: 'next' };
  const result = plan(world([linked('rm-101', 11, { horizon: 'next' })], [makeIssue(11, 'rm-101')]), { synced: [other] });
  assert.deepEqual(result.updates, [{ id: 'rm-101', horizon: 'now', humanPin: true }]);
});

test('wrong and shared issues are left alone', () => {
  const wrong = plan(world([linked('rm-101', 11, { tier: 'moonshot' })], [makeIssue(11, 'rm-999')]));
  quiet(wrong);
  assert.deepEqual(wrong.skipped, [{ stepID: 'rm-101', field: 'issue', reason: 'wrong-issue' }]);
  const { stepID: _stepID, ...unmarked } = makeIssue(11, 'rm-101');
  const shared = plan(world([linked('rm-101', 11), linked('rm-102', 11, { tier: 'moonshot' })], [unmarked]));
  quiet(shared);
  assert.deepEqual(shared.skipped.map(({ stepID, reason }) => [stepID, reason]), [['rm-101', 'ambiguous'], ['rm-102', 'ambiguous']]);
});

test('an unlinked step finds its issue, and otherwise gets one only when every issue was read', () => {
  const step = makeStep('rm-101');
  assert.deepEqual(plan(world([step], [makeIssue(11, 'rm-101')])).updates, [{ id: 'rm-101', issueNumber: 11 }]);
  const reasons = (issues: readonly GitHubIssue[], more = {}): unknown => {
    const result = plan(world([step], issues, more));
    quiet(result);
    return result.skipped.map(({ field, reason }) => [field, reason]);
  };
  assert.deepEqual(reasons([makeIssue(11, 'rm-101'), makeIssue(12, 'rm-101')]), [['issue', 'ambiguous']]);
  assert.deepEqual(reasons([makeIssue(11, 'rm-101', { labels: [] })]), [['issue', 'unverified']]);
  assert.deepEqual(reasons([], { issuesComplete: false }), [['issue', 'incomplete']]);

  const [change, ...others] = plan(world([step], [makeIssue(11, 'rm-101', { repo: 'invented/cafe' })])).changes;
  assert.deepEqual(others, []);
  assert.ok(change && 'create_issue' in change);
  const { body, ...issue } = change.create_issue;
  assert.deepEqual(issue, { repo: REPO, title: '[rm-101] Step rm-101', labels: ['roadmap:step', 'tier:critical', 'horizon:now', 'origin:swarm'] });
  assert.match(body, /^<!-- roadmap-id: rm-101 -->\n<!-- northstar:managed -->\n\nInvented\n\n<!-- northstar:criteria -->\n## Exit criteria\n\n- Baked\n- Tasted\n<!-- \/northstar:criteria -->\n$/);
  for (const quietStep of [makeStep('rm-101', { status: 'shipped' }), makeStep('rm-101', { status: 'idea' }), makeStep('rm-101', { tier: 'moonshot', status: 'proposed' }), makeStep('own-id')]) {
    quiet(plan(world([quietStep], [])), quietStep.id);
  }
});

test('dependencies follow the blockers of the linked issues', () => {
  const steps = (dependsOn: readonly string[]): readonly Step[] => [linked('rm-101', 11), linked('rm-102', 12), makeStep('rm-103', { tier: 'moonshot', status: 'proposed' }), linked('rm-104', 14, { dependsOn })];
  const issues = (...blockedBy: readonly IssueRef[]): readonly GitHubIssue[] => [makeIssue(11, 'rm-101'), makeIssue(12, 'rm-102'), makeIssue(14, 'rm-104', { blockedBy })];
  const base = { synced: [synced('rm-104', 14, { dependsOn: ['rm-101'] })] };

  // Without a last value, nothing is removed on either side.
  const first = plan(world(steps(['rm-101', 'rm-103']), issues(ref(12))));
  assert.deepEqual(first.updates, [{ id: 'rm-104', dependsOn: ['rm-101', 'rm-103', 'rm-102'], humanPin: true }]);
  assert.deepEqual(first.changes, [{ id: 'rm-104:set_blockers', stepID: 'rm-104', set_blockers: { issue: ref(14), expected: [ref(12)], add: [ref(11)], remove: [] } }]);

  assert.deepEqual(plan(world(steps(['rm-101', 'rm-103']), issues()), base).updates, [{ id: 'rm-104', dependsOn: ['rm-103'], humanPin: true }]);
  const outside = ref(5, 'invented/cafe');
  const removed = plan(world(steps([]), issues(ref(11), outside)), base);
  assert.deepEqual(removed.changes, [{ id: 'rm-104:set_blockers', stepID: 'rm-104', set_blockers: { issue: ref(14), expected: [ref(11), outside], add: [], remove: [ref(11)] } }]);

  const loop = [linked('rm-101', 11, { dependsOn: ['rm-102'] }), linked('rm-102', 12)];
  const cycle = plan(world(loop, [makeIssue(11, 'rm-101', { blockedBy: [ref(12)] }), makeIssue(12, 'rm-102', { blockedBy: [ref(11)] })]));
  quiet(cycle);
  assert.deepEqual(cycle.skipped, [{ stepID: 'rm-102', field: 'dependsOn', reason: 'cycle' }]);
  // Each new dependency is fine alone, but both together close a loop. Nobody can say which one is wrong.
  const pair = plan(world([linked('rm-101', 11), linked('rm-102', 12)], [makeIssue(11, 'rm-101', { blockedBy: [ref(12)] }), makeIssue(12, 'rm-102', { blockedBy: [ref(11)] })]));
  quiet(pair);
  assert.deepEqual(pair.skipped.map(({ stepID, reason }) => [stepID, reason]), [['rm-101', 'cycle'], ['rm-102', 'cycle']]);

  const locked = plan(world([linked('rm-101', 11), linked('rm-104', 14, { humanPin: true })], [makeIssue(11, 'rm-101'), makeIssue(14, 'rm-104', { blockedBy: [ref(11)] })]));
  assert.deepEqual([locked.updates, locked.changes, locked.decisions.map(({ options }) => options)], [[], [], [[{ dependsOn: [] }, { dependsOn: ['rm-101'] }]]]);
});

test('a dependency whose issue is missing for one round keeps its last value', () => {
  const steps = (dependsOn: readonly string[]): readonly Step[] => [linked('rm-101', 11), linked('rm-104', 14, { dependsOn })];
  const base = [synced('rm-104', 14, { dependsOn: ['rm-101'] })];
  const blocker = makeIssue(11, 'rm-101');
  const blocked = (...blockedBy: readonly IssueRef[]): GitHubIssue => makeIssue(14, 'rm-104', { blockedBy });
  const stranger = { ...makeIssue(12, 'rm-999'), repo: 'invented/cafe', item: blocker.item };
  for (const issues of [[blocked(ref(11))], [blocker, stranger, blocked(ref(11))]]) {
    const missed = plan(world(steps(['rm-101']), issues), { synced: base });
    quiet(missed);
    const saved = missed.agreed.filter(({ stepID }) => stepID === 'rm-104');
    assert.deepEqual(saved.map(({ dependsOn }) => dependsOn), [['rm-101']]);

    const onGitHub = plan(world(steps(['rm-101']), [blocker, blocked()]), { synced: saved });
    assert.deepEqual([onGitHub.updates, onGitHub.changes], [[{ id: 'rm-104', dependsOn: [], humanPin: true }], []]);
    const inWorkshop = plan(world(steps([]), [blocker, blocked(ref(11))]), { synced: saved });
    assert.deepEqual([inWorkshop.updates, inWorkshop.changes], [[], [{ id: 'rm-104:set_blockers', stepID: 'rm-104', set_blockers: { issue: ref(14), expected: [ref(11)], add: [], remove: [ref(11)] } }]]);
  }
});

test('a board without a field or an option is reported and not changed', () => {
  const step = linked('rm-101', 11, { status: 'superseded' });
  const fields = BOARD.fields.filter(({ name }) => name !== 'Effort');
  const result = plan(world([linked('rm-101', 11, { status: 'idea' })], [makeIssue(11, 'rm-101')], { board: { ...BOARD, fields } }), { synced: [synced('rm-101', 11, { status: 'ready' })] });
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.skipped, [{ field: 'Effort', reason: 'no-field' }, { stepID: 'rm-101', field: 'status', reason: 'no-option' }]);
  const unknown = plan(world([linked('rm-101', 11)], [onBoard(makeIssue(11, 'rm-101'), { Status: 'Simmering' })]));
  quiet(unknown);
  assert.deepEqual(unknown.skipped, [{ stepID: 'rm-101', field: 'status', reason: 'unknown-value' }]);
  quiet(plan(world([step], [onBoard(makeIssue(11, 'rm-101'), { Tier: 'Moonshot' })])), 'superseded');
});

/** A copy of the board whose Status field has these options. */
const withStatuses = (names: readonly string[]): Board => ({
  ...BOARD,
  fields: BOARD.fields.map((field) => (field.name === 'Status' ? { ...field, options: names.map((name) => ({ id: `Status-${name}`, name })) } : field)),
});
const DONE_BOARD = withStatuses(['Todo', 'Ready', 'In Progress', 'Blocked', 'In Review', 'Done']);

test('a board can call shipped work Done', () => {
  const issue = makeIssue(11, 'rm-101');
  const shipped = linked('rm-101', 11, { status: 'shipped' });
  const base = { synced: [synced('rm-101', 11, { status: 'ready' })] };
  const start = world([shipped], [issue], { board: DONE_BOARD });
  const first = plan(start, base);
  assert.deepEqual([kinds(first), first.skipped], [['rm-101:set_field:Status', 'rm-101:set_state'], []]);
  const [write] = first.changes;
  assert.ok(write && 'set_field' in write);
  assert.deepEqual([write.set_field.next, write.set_field.optionID], ['Done', 'Status-Done']);

  // Both sides agree afterwards, and nothing is left to do.
  const second = plan(apply(start, first), base);
  quiet(second);
  assert.deepEqual([second.skipped, second.agreed.map(({ status }) => status)], [[], ['shipped']]);

  // Someone else set Done first, so only the issue is still open.
  assert.deepEqual(kinds(plan(world([shipped], [onBoard(issue, { Status: 'Done' })], { board: DONE_BOARD }), base)), ['rm-101:set_state']);
});

test('Done on GitHub never ships a step, but a person can take a shipped step back', () => {
  const done = onBoard(makeIssue(11, 'rm-101'), { Status: 'Done' });
  const claimed = plan(world([linked('rm-101', 11)], [done], { board: DONE_BOARD }));
  quiet(claimed);
  assert.deepEqual(claimed.skipped, [{ stepID: 'rm-101', field: 'status', reason: 'needs-evidence' }]);
  assert.ok(!claimed.agreed.some(({ status }) => status));

  const back = plan(world([linked('rm-101', 11)], [{ ...done, state: 'closed' }], { board: DONE_BOARD }), { synced: [synced('rm-101', 11, { status: 'shipped' })] });
  assert.deepEqual([kinds(back), back.skipped], [['rm-101:set_field:Status', 'rm-101:set_state'], []]);
});

test('Shipped goes before Done, and Done means nothing in another field', () => {
  const shipped = linked('rm-101', 11, { status: 'shipped' });
  const both = plan(world([shipped], [makeIssue(11, 'rm-101')], { board: withStatuses(['Ready', 'Done', 'Shipped']) }), { synced: [synced('rm-101', 11, { status: 'ready' })] });
  const [write] = both.changes;
  assert.ok(write && 'set_field' in write);
  assert.equal(write.set_field.next, 'Shipped');
  const tier = plan(world([linked('rm-101', 11)], [onBoard(makeIssue(11, 'rm-101'), { Tier: 'Done' })]));
  assert.deepEqual(tier.skipped, [{ stepID: 'rm-101', field: 'tier', reason: 'unknown-value' }]);
});

test('after a plan is applied, the next ones settle and then stay empty', () => {
  let now = world([
    makeStep('rm-101'), linked('rm-102', 12, { dependsOn: ['rm-101'], horizon: 'next' }), linked('rm-103', 13, { status: 'shipped', dependsOn: ['rm-102'] }), linked('rm-104', 14, { tier: 'moonshot' }),
  ], [
    makeIssue(12, 'rm-102', { item: [], labels: ['roadmap:step'] }), onBoard(makeIssue(13, 'rm-103'), { Status: '' }), onBoard(makeIssue(14, 'rm-104'), { Effort: 'XL', 'Step ID': '' }),
  ]);
  let agreed: readonly SyncedStep[] = [];
  const sizes: number[] = [];
  for (let round = 0; round < 4; round += 1) {
    const result = plan(now, { synced: agreed });
    assert.equal(new Set(kinds(result)).size, result.changes.length);
    assert.deepEqual([result.decisions, result.skipped], [[], []]);
    sizes.push(result.changes.length + result.updates.length);
    // Workshop saves only what a fresh read confirms.
    agreed = [...agreed.filter(({ stepID }) => !result.agreed.some((entry) => entry.stepID === stepID)), ...result.agreed.map((entry) => ({ ...agreed.find(({ stepID }) => stepID === entry.stepID), ...entry }))];
    now = apply(now, result);
  }
  assert.ok(sizes[0]! > 0);
  assert.deepEqual(sizes.slice(2), [0, 0], `${sizes}`);
  const { github } = now.facts;
  assert.equal(github?.issues.find(({ number }) => number === 13)?.state, 'closed');
  assert.deepEqual(github?.issues.find(({ number }) => number === 12)?.blockedBy, [ref(903)]);
});

test('a retry after a partial failure plans only what is still missing', () => {
  const start = world([linked('rm-101', 11, { horizon: 'next', effort: 3 })], [makeIssue(11, 'rm-101', { item: [] })]);
  const base = { synced: [synced('rm-101', 11, { horizon: 'now' })] };
  const first = plan(start, base);
  assert.equal(kinds(first).includes('rm-101:add_item'), true);
  const partial = apply(start, { ...first, changes: first.changes.filter(({ id }) => id !== 'rm-101:set_field:Effort') });
  assert.deepEqual(kinds(plan(partial, base)), ['rm-101:set_field:Effort']);
});

test('a first sync that stops halfway keeps the edit on GitHub, as long as GitHub gets its changes first', () => {
  const start = world([linked('rm-101', 11)], [makeIssue(11, 'rm-101', { labels: ['roadmap:step', 'tier:moonshot', 'horizon:now'] })]);
  const first = plan(start);
  assert.deepEqual([first.updates, kinds(first)], [[{ id: 'rm-101', tier: 'moonshot', humanPin: true }], ['rm-101:set_field:Tier']]);

  // The host holds back the update of a step until all its writes are done.
  const written = plan(apply(start, { ...first, updates: [] }));
  assert.deepEqual([written.updates, written.changes], [first.updates, []]);

  // In the other order, the old value on the board looks like a new edit. The pin turns it into a question that nobody needed.
  const wrongOrder = plan(apply(start, { ...first, changes: [] }));
  assert.deepEqual([wrongOrder.updates, wrongOrder.decisions.map(({ field, reason }) => [field, reason])], [[], [['tier', 'locked']]]);
});

test('the first sync of a pinned step fills in an empty issue without a question', () => {
  const issue = makeIssue(11, 'rm-101', { labels: ['roadmap:step'], item: [] });
  const linkedStep = plan(world([linked('rm-101', 11, { humanPin: true })], [issue]));
  assert.deepEqual([linkedStep.decisions, linkedStep.updates, linkedStep.skipped], [[], [], []]);
  assert.deepEqual(kinds(linkedStep), ['rm-101:add_item', 'rm-101:set_labels', ...['Status', 'Tier', 'Horizon', 'Effort', 'Step ID'].map((name) => `rm-101:set_field:${name}`)]);
  // The link is not part of the plan that the pin protects.
  const unlinked = plan(world([makeStep('rm-101', { humanPin: true })], [issue]));
  assert.deepEqual([unlinked.decisions, unlinked.updates], [[], [{ id: 'rm-101', issueNumber: 11 }]]);
});

test('an issue that someone opened again stays open, and a step that a person took back opens its issue', () => {
  const shipped = onBoard(makeIssue(11, 'rm-101'), { Status: 'Shipped' });
  const base = { synced: [synced('rm-101', 11, { status: 'shipped' })] };
  const reopened = plan(world([linked('rm-101', 11, { status: 'shipped' })], [shipped]), base);
  quiet(reopened);
  assert.deepEqual(reopened.skipped, [{ stepID: 'rm-101', field: 'status', reason: 'reopened' }]);
  const back = plan(world([linked('rm-101', 11)], [{ ...shipped, state: 'closed' }]), base);
  assert.deepEqual([kinds(back), back.skipped], [['rm-101:set_field:Status', 'rm-101:set_state'], []]);
});

test('a removed blocked label is reported and does not come back by itself', () => {
  const step = linked('rm-101', 11, { status: 'blocked' });
  const issue = onBoard(makeIssue(11, 'rm-101'), { Status: 'Blocked' });
  const result = plan(world([step], [issue]), { synced: [synced('rm-101', 11, { status: 'blocked' })] });
  quiet(result);
  assert.deepEqual(result.skipped, [{ stepID: 'rm-101', field: 'status', reason: 'label-removed' }]);
  // Before the first sync, the label was never there.
  assert.deepEqual(kinds(plan(world([step], [issue]))), ['rm-101:set_labels']);
});

test("the roadmap's exit criteria replace only their own section", () => {
  const step = linked('rm-101', 11, { exitCriteria: ['Baked <!-- /northstar:criteria -->\nwell'] });
  const [change] = plan(world([step], [makeIssue(11, 'rm-101')])).changes;
  assert.deepEqual(change, { id: 'rm-101:set_criteria', stepID: 'rm-101', set_criteria: { issue: ref(11), expected: '## Exit criteria\n\n- Baked\n- Tasted', next: '## Exit criteria\n\n- Baked &lt;!-- /northstar:criteria --> well' } });
  const none = plan(world([step], [makeIssue(11, 'rm-101', { criteria: [] })]));
  quiet(none);
  assert.deepEqual(none.skipped, [{ stepID: 'rm-101', field: 'exitCriteria', reason: 'no-section' }]);
});

test('the command line and the provider treat the same labels in the same way', () => {
  const families = [[], ['tier:critical'], ['tier:moonshot'], ['tier:critical', 'tier:moonshot'], ['tier:custom'], ['horizon:later'], ['status:parked'], ['status:blocked', 'status:parked']];
  for (const humanPin of [false, true]) {
    for (const first of families) for (const second of families) {
      const labels = [...new Set(['roadmap:step', ...first, ...second])];
      const note = `${humanPin} ${labels}`;
      const step = linked('rm-101', 11, { humanPin });
      const { github } = makeFacts([makeIssue(11, 'rm-101', { labels })]);
      const { board: _board, ...boardless } = github!;
      const result = plan({ roadmap: makeRoadmap({ steps: [step], ideas: [] }), facts: { ...FACTS, github: boardless } });
      const engineStep = ({ tier = 'critical', horizon = 'now', status = 'ready' }: SyncValues): RoadmapStep => normalizeStep({ id: 'rm-101', title: 'Step', tier, horizon, status, human_pin: humanPin });
      const { conflict } = compareIssueLabels(engineStep({}), labels);
      assert.equal(result.decisions.length > 0, conflict !== null, note);
      if (conflict) continue;
      const { issueNumber: _issue, id: _id, ...update } = result.updates[0] ?? { id: '' };
      const wanted = compareIssueLabels(engineStep(update), labels);
      const written = result.changes.find((change) => 'set_labels' in change)?.set_labels ?? { add: [], remove: [] };
      assert.deepEqual([written.add, written.remove], [wanted.add.filter((name) => name !== 'origin:swarm'), wanted.remove], note);
    }
  }
});

test('facts about another repository, repeated issues and missing GitHub facts are refused', () => {
  const { roadmap } = world([linked('rm-101', 11)], []);
  const issue = makeIssue(11, 'rm-101');
  for (const facts of [FACTS, makeFacts([issue], { repo: 'invented/cafe' }), makeFacts([issue, { ...issue, repo: 'Invented/Bakery' }]), makeFacts([{ ...issue, parent: [ref(1), ref(2)] }])]) {
    assert.equal(send('plan_github_sync', { repoPath: PROJECT, roadmap, facts }).error?.code, 'INVALID_PARAMS');
  }
  quiet(plan({ roadmap, facts: makeFacts([{ ...issue, repo: 'Invented/Bakery' }], { repo: 'INVENTED/bakery' }) }), 'GitHub names ignore case');
  assert.equal(send('plan_github_sync', { repoPath: PROJECT, facts: makeFacts([]) }).error?.code, 'NOT_FOUND');
});

test('GitHub facts change no result of the earlier operations', () => {
  const facts = makeFacts([makeIssue(11, 'rm-101')]);
  for (const op of ['verify_ship', 'harvest_reality', 'generate_swarm_brief', 'validate_and_sync', 'render_panel'] as const) {
    const params = { ...VALID_PARAMS[op], facts: FACTS };
    assert.deepEqual(send(op, { ...params, facts }), send(op, params), op);
  }
  assert.deepEqual(send('render_panel', { ...VALID_PARAMS.render_panel, facts }), send('render_panel', VALID_PARAMS.render_panel));
});

test('a copied board with ambiguous option names cannot select an arbitrary option ID', () => {
  const fields = BOARD.fields.map(field => field.name !== 'Tier' ? field : {
    ...field, options: [...(field.options ?? []), { id: 'copy', name: 'CRITICAL' }],
  });
  const issue = onBoard(makeIssue(11, 'rm-101'), { Tier: '' });
  const result = plan(world([linked('rm-101', 11)], [issue], { board: { ...BOARD, fields } }));
  assert.deepEqual(result.changes, []);
  assert.ok(result.skipped.some(entry => entry.reason === 'ambiguous'));
});

const METADATA_BOARD: Board = {
  ...BOARD,
  fields: [
    ...BOARD.fields,
    { id: 'field-Priority', name: 'Priority', kind: 'single-select', options: ['P0', 'P1', 'P2', 'P3'].map((name) => ({ id: `Priority-${name}`, name })) },
    { id: 'field-Start date', name: 'Start date', kind: 'date' },
    { id: 'field-Target date', name: 'Target date', kind: 'date' },
  ],
};

function toEngineStep(step: Step): RoadmapStep {
  return normalizeStep({
    id: step.id, title: step.title, summary: step.summary, tier: step.tier, status: step.status, horizon: step.horizon,
    effort: EFFORTS[step.effort - 1] ?? 'M', human_pin: step.humanPin, exit_criteria: [...step.exitCriteria],
    github: { issue: step.issueNumber ?? null },
  });
}

function planInternal(steps: readonly PlannerStep[], issues: readonly GitHubIssue[], more: Parameters<typeof makeFacts>[1] = {}, extra: Extra = {}): PlannerSyncPlan {
  const roadmap: PlannerRoadmap = { ...makeRoadmap({ steps: [], ideas: [] }), steps };
  return planGitHubSync(roadmap, { repoPath: PROJECT, facts: makeFacts(issues, { board: METADATA_BOARD, ...more }), ...extra }, toEngineStep);
}

test('priority, dates, assignees, milestones and links sync from GitHub in the native planner', () => {
  const pr: PullRequest = { repo: REPO, number: 55, state: 'merged', mergeCommit: 'abc1234' };
  const issue = onBoard(makeIssue(11, 'rm-101', {
    assignees: ['alex', 'sam'],
    milestone: 'v1.0',
    parent: [ref(1)],
    subIssues: [ref(21), ref(22)],
    pullRequests: [pr],
  }), { Priority: 'P1', 'Start date': '2026-01-10', 'Target date': '2026-02-01' });

  // Older saved step with no optional metadata fields takes all values from GitHub without pinning.
  const first = planInternal([linked('rm-101', 11)], [issue]);
  assert.deepEqual([first.changes, first.decisions, first.skipped], [[], [], []]);
  assert.deepEqual(first.updates, [{
    id: 'rm-101',
    priority: 'P1',
    startDate: '2026-01-10',
    targetDate: '2026-02-01',
    assignees: ['alex', 'sam'],
    milestone: 'v1.0',
    parent: [ref(1)],
    subIssues: [ref(21), ref(22)],
    pullRequests: [pr],
  }]);

  // Applying the update settles to zero updates on the next sync.
  const saved: PlannerStep = { ...linked('rm-101', 11), ...first.updates[0] };
  const settled = planInternal([saved], [issue]);
  assert.deepEqual([settled.changes, settled.updates, settled.decisions, settled.skipped], [[], [], [], []]);

  // GitHub wins when fields change or are cleared, even on locked or shipped steps.
  const cleared = onBoard(makeIssue(11, 'rm-101', {
    assignees: [],
    milestone: '',
    parent: [],
    subIssues: [],
    pullRequests: [],
  }), { Priority: '', 'Start date': '', 'Target date': '2026-03-01' });
  const lockedSaved: PlannerStep = { ...saved, humanPin: true };
  const updated = planInternal([lockedSaved], [cleared]);
  assert.deepEqual([updated.changes, updated.decisions, updated.skipped], [[], [], []]);
  assert.deepEqual(updated.updates, [{
    id: 'rm-101',
    priority: '',
    startDate: '',
    targetDate: '2026-03-01',
    assignees: [],
    milestone: '',
    parent: [],
    subIssues: [],
    pullRequests: [],
  }]);

  // A step waiting on an open steering decision holds back metadata updates too.
  const waiting = planInternal([lockedSaved], [onBoard(cleared, { Horizon: 'Later' })]);
  assert.deepEqual([waiting.changes, waiting.updates, waiting.decisions.map(({ field }) => field)], [[], [], ['horizon']]);
});

test('older roadmaps stay quiet on empty metadata and 1.4.0 wire replies emit only 1.4.0 fields', () => {
  const step = linked('rm-101', 11);
  const loaded = send('load_workspace', { repoPath: PROJECT, roadmap: makeRoadmap({ steps: [step], ideas: [] }) });
  assert.equal(loaded.ok, true);
  assert.deepEqual((loaded.result as Roadmap).steps, [step]);

  const empty = onBoard(makeIssue(11, 'rm-101', {
    assignees: [], milestone: '', parent: [], subIssues: [], pullRequests: [],
  }), { Priority: '', 'Start date': '', 'Target date': '' });
  const quietResult = planInternal([step], [empty]);
  assert.deepEqual([quietResult.changes, quietResult.updates, quietResult.decisions, quietResult.skipped], [[], [], [], []]);

  // Over the pinned 1.4.0 wire, extra engine-internal metadata fields stay out of updates.
  const rich = onBoard(makeIssue(11, 'rm-101', {
    assignees: ['alex'], milestone: 'v1.0', parent: [ref(1)], subIssues: [ref(21)],
    pullRequests: [{ repo: REPO, number: 55, state: 'open' }],
  }), { Priority: 'P0', 'Start date': '2026-01-10', 'Target date': '2026-02-01' });
  const wire = plan(world([step], [rich], { board: METADATA_BOARD }));
  quiet(wire);
});

test('unread, missing or invalid metadata never clears saved step fields', () => {
  const pr: PullRequest = { repo: REPO, number: 55, state: 'open' };
  const saved: PlannerStep = {
    ...linked('rm-101', 11),
    priority: 'P1',
    startDate: '2026-01-10',
    targetDate: '2026-02-01',
    assignees: ['alex'],
    milestone: 'v1.0',
    parent: [ref(1)],
    subIssues: [ref(21)],
    pullRequests: [pr],
  };

  // Omitted fields never clear saved values.
  const omitted = planInternal([saved], [makeIssue(11, 'rm-101')], { board: BOARD });
  assert.deepEqual([omitted.changes, omitted.updates, omitted.decisions], [[], [], []]);

  // Fields marked unread count as unread even when empty values are supplied.
  const unreadFields = ['assignees', 'milestone', 'parent', 'subIssues', 'pullRequests'] as const;
  const partialIssue = makeIssue(11, 'rm-101', {
    assignees: [], milestone: '', parent: [], subIssues: [], pullRequests: [],
    unread: unreadFields.map((field) => ({ field, reason: 'denied' as const })),
  });
  const unreadPlan = planInternal([saved], [partialIssue], { board: BOARD });
  assert.deepEqual([unreadPlan.changes, unreadPlan.updates, unreadPlan.decisions], [[], [], []]);
  assert.deepEqual(unreadPlan.skipped, unreadFields.map((field) => ({ stepID: 'rm-101', field, reason: 'denied' })));

  // Invalid priority option or invalid calendar dates are skipped without clearing saved values.
  const badBoardValues = onBoard(makeIssue(11, 'rm-101'), { Priority: 'Urgent', 'Start date': '2026-02-30', 'Target date': 'next-week' });
  const badPlan = planInternal([saved], [badBoardValues]);
  assert.deepEqual([badPlan.changes, badPlan.updates, badPlan.decisions], [[], [], []]);
  assert.deepEqual(badPlan.skipped, [
    { stepID: 'rm-101', field: 'priority', reason: 'unknown-value' },
    { stepID: 'rm-101', field: 'startDate', reason: 'unknown-value' },
    { stepID: 'rm-101', field: 'targetDate', reason: 'unknown-value' },
  ]);
});
