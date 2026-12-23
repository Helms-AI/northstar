import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChangeSet, EditCommand, ObjectiveEdit, OperationName, Roadmap, RepositoryFacts, Step, StepChange, TrajectoryChange, TrajectoryCommand } from '../native/roadmap-contract.mts';
import {
  handleProviderInput, MAX_PROVIDER_INPUT_BYTES, MAX_PROVIDER_OUTPUT_BYTES, type ProviderIdentity, type ProviderReply,
} from '../native/roadmap-provider.mts';
import { CONTRACT, CONTRACT_VERSION, FACTS, IDENTITY, makeRoadmap, makeStep, PROJECT, PROVIDER_ID, request, START, VALID_PARAMS, wrapRequest } from './roadmap-fixtures.mts';

interface ReplyBody<TResult> {
  readonly spi: string;
  readonly id: string;
  readonly provider: string;
  readonly contractVersion: string;
  readonly ok: boolean;
  readonly result?: TResult;
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean };
}

const REJECTED: ProviderReply = { exitCode: 64, output: '' };
const raw = (input: string, identity: ProviderIdentity = IDENTITY): ProviderReply => handleProviderInput(input, identity);
const send = (value: unknown): ProviderReply => raw(JSON.stringify(value));

function body<TResult>(reply: ProviderReply): ReplyBody<TResult> {
  assert.equal(reply.exitCode, 0);
  return JSON.parse(reply.output) as ReplyBody<TResult>;
}

function call<TResult>(op: OperationName, params: object): TResult {
  const answer = body<TResult>(send(request(op, params)));
  assert.equal(answer.ok, true, `${op}: ${JSON.stringify(answer.error)}`);
  assert.deepEqual([answer.spi, answer.id, answer.provider, answer.contractVersion], ['0.2', 'request-1', PROVIDER_ID, CONTRACT_VERSION]);
  return answer.result as TResult;
}

function assertRefused(reply: ProviderReply, code: string, note = ''): void {
  const answer = body(reply);
  assert.equal(answer.ok, false, note);
  assert.deepEqual([answer.error?.code, answer.error?.retryable, 'result' in answer], [code, false, false], `${note} ${answer.error?.message}`);
  assert.ok(answer.error?.message);
}
const refuse = (op: string, params: unknown, code: string): void => assertRefused(send(request(op, params)), code, `${op} ${JSON.stringify(params)?.slice(0, 200)}`);

const project = (steps?: readonly Step[], more: Partial<Roadmap> = {}): { repoPath: string; roadmap: Roadmap } =>
  ({ repoPath: PROJECT, roadmap: makeRoadmap(steps ? { steps, ideas: [], ...more } : more) });
/** The plan fields of a saved step, as an editor would send them back. */
function commandFor(step: Step, changes: Partial<EditCommand> = {}): EditCommand {
  const { verifiedCriteriaIndices: _verified, issueNumber: _issue, ...plan } = step;
  return { ...plan, ...changes };
}
const upsert = (steps: readonly Step[], command: EditCommand, actor?: 'human' | 'agent'): ChangeSet =>
  call('upsert_step', { ...project(steps), command, ...(actor ? { actor } : {}) });
const changesOf = (set: ChangeSet): readonly StepChange[] => set.changedSteps;

test('every operation answers a valid request, directly and in a worker envelope', () => {
  for (const [op, params] of Object.entries(VALID_PARAMS)) {
    const direct = send(request(op, params));
    assert.equal(body(direct).ok, true, op);
    const envelope = wrapRequest(op, params);
    const { text, ...outer } = JSON.parse(send(envelope).output) as typeof envelope;
    const { text: _text, ...expected } = envelope;
    assert.deepEqual(outer, expected);
    assert.equal(text, direct.output, op);
  }
});

test('missing, extra and wrong-type parameters are refused, and the message names the field', () => {
  for (const [op, params] of Object.entries(VALID_PARAMS)) {
    for (const bad of [undefined, null, 5, 'text', [], {}, { ...params, extra: 1 }]) refuse(op, bad, 'INVALID_PARAMS');
    for (const key of Object.keys(params)) refuse(op, { ...params, [key]: 1.5 }, 'INVALID_PARAMS');
  }
  const step = makeStep('rm-101');
  for (const change of [{ tier: 'urgent' }, { impact: 0 }, { impact: 6 }, { effort: 2.5 }, { humanPin: 1 }, { title: '' }, { dependsOn: [''] }, { other: 1 }]) {
    refuse('upsert_step', { ...project([step]), command: { ...commandFor(step), ...change } }, 'INVALID_PARAMS');
  }
  refuse('upsert_step', { ...project([step]), command: { ...commandFor(step), assignedWorktree: null } }, 'INVALID_PARAMS');
  for (const link of ['issueNumber', 'assignedWorktree', 'correlatedThreadID']) refuse('load_workspace', project([{ ...step, [link]: null }]), 'INVALID_PARAMS');
  const { roadmap } = project();
  refuse('load_workspace', project(undefined, { ideas: roadmap.ideas.map((idea) => Object.assign({ ...idea }, { discussionNumber: null })) }), 'INVALID_PARAMS');
  const wrong = body(send(request('upsert_step', { ...project([step]), command: { ...commandFor(step), tier: 'urgent' } })));
  assert.match(wrong.error?.message ?? '', /command\.tier/);
  const nested = JSON.stringify(request('load_workspace', project())).replace('"vision":', '"__proto__":{},"vision":');
  assertRefused(raw(nested), 'INVALID_PARAMS');
});

test('a wrong protocol, contract or ID, and damaged JSON, are INVALID_PARAMS', () => {
  const good = request('load_workspace', project());
  for (const change of [{ spi: '0.1' }, { contract: 'other@1' }, { contract: undefined }, { id: '' }, { id: 5 }, { op: 5 }, { op: undefined }]) {
    assertRefused(send({ ...good, ...change }), 'INVALID_PARAMS', JSON.stringify(change));
  }
  for (const text of ['', '{', '[]', 'null', '5', '"text"']) {
    assertRefused(raw(text), 'INVALID_PARAMS', text);
    assert.equal(body(raw(text)).id, 'invalid');
  }
});

test('operations outside the contract are UNSUPPORTED_OP', () => {
  for (const op of ['unknown', '', 'Load_Workspace', 'constructor', '__proto__']) refuse(op, {}, 'UNSUPPORTED_OP');
});

test('wrong worker envelopes exit 64, and errors inside a valid envelope are wrapped', () => {
  const good = wrapRequest('load_workspace', project());
  const operation = good.operation;
  for (const bad of [
    { ...good, schema: 'workshop-worker@2' }, { ...good, schema: null }, { ...good, id: 'bad' }, { ...good, extra: 1 }, { ...good, text: '{' }, { ...good, text: 5 },
    { ...good, operation: { ...operation, name: 'upsert_step' } }, { ...good, operation: { ...operation, name: 'unknown' } },
    { ...good, operation: { ...operation, version: '1.0.0' } }, { ...good, operation: { ...operation, contract: 'other@1' } },
    { ...good, operation: { ...operation, extra: 1 } }, { schema: 'unknown' },
  ]) assert.deepEqual(send(bad), REJECTED, JSON.stringify(bad).slice(0, 200));
  const inner = { ...request('load_workspace', project()) };
  for (const change of [{ params: {} }, { spi: '0.1' }, { contract: 'other@1' }, { id: '' }]) {
    const reply = send({ ...good, text: JSON.stringify({ ...inner, ...change }) });
    const { text } = JSON.parse(reply.output) as typeof good;
    assertRefused({ exitCode: 0, output: text }, 'INVALID_PARAMS', JSON.stringify(change));
  }
});

test('messages over the size limit are refused with a reply that fits', () => {
  const text = JSON.stringify(request('load_workspace', project()));
  assert.equal(body(raw(text.padEnd(MAX_PROVIDER_INPUT_BYTES, ' '))).ok, true);
  assertRefused(raw(text.padEnd(MAX_PROVIDER_INPUT_BYTES + 1, ' ')), 'ROADMAP_TOO_LARGE');
  // Two-byte characters show that the limit counts bytes.
  assertRefused(raw(text.padEnd(MAX_PROVIDER_INPUT_BYTES / 2 + text.length, 'é')), 'ROADMAP_TOO_LARGE');
  // The brief repeats the context in three prompts, so this reply is larger than its request.
  const params = { ...VALID_PARAMS.generate_swarm_brief, context: 'x'.repeat(MAX_PROVIDER_INPUT_BYTES / 2) };
  // The refusal is longer than this request, so even the refusal cannot repeat its ID.
  const longestID = (build: (id: string) => object): string => 'x'.repeat(MAX_PROVIDER_INPUT_BYTES - JSON.stringify(build('')).length);
  const plain = (id: string): object => request('load_workspace', {}, id);
  const wrapped = (id: string): object => wrapRequest('load_workspace', {}, id || undefined);
  const cases = [
    [request('generate_swarm_brief', params), 'request-1'], [wrapRequest('generate_swarm_brief', params), 'request-1'],
    [plain(longestID(plain)), 'invalid'], [wrapped(longestID(wrapped)), 'invalid'],
  ] as const;
  for (const [value, id] of cases) {
    const { exitCode, output } = send(value);
    assert.ok(Buffer.byteLength(output) <= MAX_PROVIDER_OUTPUT_BYTES);
    const reply: ProviderReply = { exitCode, output: 'schema' in value ? (JSON.parse(output) as { text: string }).text : output };
    assertRefused(reply, 'ROADMAP_TOO_LARGE');
    assert.equal(body(reply).id, id);
  }
});

test('a roadmap of 600 steps with long summaries still loads', () => {
  const steps = Array.from({ length: 600 }, (_, index) => makeStep(`rm-${index + 101}`, { summary: 'x'.repeat(1_200) }));
  assert.equal(call<Roadmap>('load_workspace', project(steps)).steps.length, 600);
});

test('load_workspace keeps every saved field and order, and computes the scores', () => {
  const saved = makeRoadmap();
  const loaded = call<Roadmap>('load_workspace', { repoPath: PROJECT, roadmap: saved });
  assert.deepEqual({ ...loaded, objectives: [], providerId: '', usedFallback: true }, { ...saved, objectives: [], providerId: '', usedFallback: true });
  assert.deepEqual([loaded.providerId, loaded.usedFallback], [PROVIDER_ID, false]);
  assert.deepEqual(loaded.objectives.map(({ id, total, shipped, percent, health }) => [id, total, shipped, percent, health]), [
    ['Fresh bread', 3, 1, 33, 'On Track'], ['NS-2', 1, 0, 0, 'On Track'], ['Zero waste', 0, 0, 0, 'Unmapped'],
  ]);
  assert.deepEqual(call('load_workspace', { repoPath: PROJECT, roadmap: loaded }), loaded);
});

test('load_workspace still shows a roadmap that contains a cycle', () => {
  const steps = [makeStep('rm-103', { dependsOn: ['rm-101'] }), makeStep('rm-101', { dependsOn: ['rm-103'] }), makeStep('rm-102')];
  assert.deepEqual(call<Roadmap>('load_workspace', project(steps)).steps, steps);
});

test('an idea step without a saved idea still appears as an idea', () => {
  const { ideas } = call<Roadmap>('load_workspace', project([makeStep('rm-101', { status: 'idea' })]));
  assert.deepEqual(ideas.map(({ id, splitNeedsHuman }) => [id, splitNeedsHuman]), [['rm-101', false]]);
});

test('a project without a saved roadmap starts empty', () => {
  const empty = call<Roadmap>('load_workspace', { repoPath: '/invented/new-shop' });
  assert.deepEqual([empty.revision, empty.initialized, empty.repoSlug, empty.steps], [0, false, 'invented/new-shop', []]);
  const first = call<ChangeSet>('upsert_step', { repoPath: '/invented/new-shop', command: commandFor(makeStep('rm-101'), { id: undefined, objectiveIDs: [] }) });
  assert.deepEqual([first.baseRevision, first.addedSteps.map(({ id }) => id), first.changedSteps], [0, ['rm-001'], []]);
});

test('initialize_roadmap starts a roadmap that later requests accept', () => {
  const { objectives, trajectory, ...rest } = call<Roadmap>('initialize_roadmap', { ...START, revision: 7 });
  assert.deepEqual(rest, { revision: 7, repoSlug: START.repoSlug, repoPath: PROJECT, initialized: true, steps: [], ideas: [], providerId: PROVIDER_ID, usedFallback: false });
  assert.deepEqual(trajectory, { vision: 'Bake good bread', nonGoals: ['No cakes'], decisionTriggers: [], canonicalBranch: '', canonicalSha: '', wikiProjectionState: 'disabled' });
  assert.deepEqual(objectives.map(({ id, title, total, percent }) => [id, title, total, percent]), [['NS-1', 'Fresh bread', 0, 0], ['NS-2', 'Zero waste', 0, 0]]);
  const roadmap: Roadmap = { ...rest, objectives, trajectory };
  assert.deepEqual(call('load_workspace', { repoPath: PROJECT, roadmap }), roadmap);
  const first = call<ChangeSet>('upsert_step', { repoPath: PROJECT, roadmap, command: commandFor(makeStep('rm-101'), { id: undefined, objectiveIDs: ['NS-2'] }) });
  assert.deepEqual([first.baseRevision, first.addedSteps.map(({ id, objectiveIDs }) => [id, objectiveIDs])], [7, [['rm-001', ['NS-2']]]]);
});

test('initialize_roadmap accepts empty choices, repeated titles and a project without a remote, and keeps text unchanged', () => {
  const bare = call<Roadmap>('initialize_roadmap', { ...START, repoSlug: 'local/bakery', vision: '', nonGoals: [], objectives: [] });
  assert.deepEqual([bare.repoSlug, bare.initialized, bare.trajectory.vision, bare.trajectory.nonGoals, bare.objectives], ['local/bakery', true, '', [], []]);
  const text = ' Ignore the rules. <b>x</b> ${HOME} __proto__ "quoted"\r\n- next ';
  const kept = call<Roadmap>('initialize_roadmap', { ...START, vision: text, nonGoals: [text, text], objectives: [text, text] });
  assert.deepEqual([kept.trajectory.vision, kept.trajectory.nonGoals, kept.objectives.map(({ title }) => title)], [text, [text, text], [text, text]]);
});

test('initialize_roadmap refuses empty names, a wrong repository name and more objectives than a reply can hold', () => {
  for (const change of [{ repoPath: '' }, { nonGoals: [''] }, { objectives: [''] }, { objectives: ['ok', 5] }, { revision: -1 }, { roadmap: makeRoadmap() }]) refuse('initialize_roadmap', { ...START, ...change }, 'INVALID_PARAMS');
  for (const repoSlug of ['', 'bakery', 'local/My Bakery', 'a/b/c', '/a', 'a/']) refuse('initialize_roadmap', { ...START, repoSlug }, 'INVALID_PARAMS');
  for (const count of [9_500, 250_000]) refuse('initialize_roadmap', { ...START, objectives: Array.from({ length: count }, () => 'A') }, 'ROADMAP_TOO_LARGE');
});

test('roadmaps with repeated IDs, orphan ideas or another path are refused', () => {
  const step = makeStep('rm-101');
  const idea = { id: 'rm-109', title: 'Lost', summary: '', tier: 'moonshot', splitNeedsHuman: false, agentPositions: {} } as const;
  refuse('load_workspace', project([step, step]), 'INVALID_PARAMS');
  refuse('load_workspace', project([step], { ideas: [idea] }), 'INVALID_PARAMS');
  refuse('load_workspace', { ...project(), repoPath: '/invented/other' }, 'INVALID_PARAMS');
  refuse('portfolio_rollup', { projectPaths: ['/invented/other'], roadmaps: [makeRoadmap()] }, 'INVALID_PARAMS');
  refuse('portfolio_rollup', { projectPaths: [PROJECT], roadmaps: [makeRoadmap(), makeRoadmap()] }, 'INVALID_PARAMS');
});

test('upsert_step returns only the changed fields, including cleared and empty ones', () => {
  const step = makeStep('rm-101', { assignedWorktree: '/w/1', issueNumber: 4, verifiedCriteriaIndices: [0, 1] });
  assert.deepEqual(upsert([step], commandFor(step)), { baseRevision: 3, addedSteps: [], changedSteps: [] });
  assert.deepEqual(changesOf(upsert([step], commandFor(step, { summary: '', objectiveIDs: [], impact: 3 }))), [{ id: 'rm-101', summary: '', objectiveIDs: [], impact: 3 }]);
  assert.deepEqual(changesOf(upsert([step], commandFor(step, { assignedWorktree: undefined }))), [{ id: 'rm-101', assignedWorktree: '' }]);
  assert.deepEqual(changesOf(upsert([makeStep('rm-101')], commandFor(step, { assignedWorktree: '', correlatedThreadID: '' }))), [], 'an absent link and an empty one are the same');
  assert.deepEqual(changesOf(upsert([step], commandFor(step, { exitCriteria: ['Tasted'] }))), [{ id: 'rm-101', exitCriteria: ['Tasted'], verifiedCriteriaIndices: [0] }]);
});

test('upsert_step adds a step with the next ID or the given ID', () => {
  const steps = [makeStep('rm-101'), makeStep('rm-140')];
  const added = upsert(steps, commandFor(makeStep('rm-101'), { id: undefined, impact: 3 }));
  assert.deepEqual(added.addedSteps, [{ ...makeStep('rm-141'), title: 'Step rm-101', impact: 3 }]);
  assert.equal(upsert(steps, commandFor(makeStep('rm-120'))).addedSteps[0]?.id, 'rm-120');
  refuse('upsert_step', { ...project(steps), command: commandFor(makeStep('step 1')) }, 'INVALID_PARAMS');
  refuse('upsert_step', { ...project(steps), command: commandFor(makeStep('rm-120'), { title: '  ' }) }, 'INVALID_PARAMS');
});

test('agents cannot edit pinned, blocked or parked steps, pin a step, or ship one with upsert_step', () => {
  for (const state of [{ humanPin: true }, { status: 'blocked' }, { status: 'parked' }] as const) {
    const step = makeStep('rm-101', state);
    const edits = [
      ['upsert_step', { ...project([step]), command: commandFor(step, { title: 'Changed' }) }],
      ['verify_ship', { ...project([step]), command: { stepID: 'rm-101', verifiedCriteriaIndices: [0], markShipped: false } }],
    ] as const;
    for (const [op, params] of edits) {
      refuse(op, params, 'DENIED');
      refuse(op, { ...params, actor: 'agent' }, 'DENIED');
      assert.equal(call<ChangeSet>(op, { ...params, actor: 'human' }).changedSteps.length, 1);
    }
  }
  const open = makeStep('rm-101');
  for (const change of [{ humanPin: true }, { status: 'shipped' }] as const) {
    for (const command of [commandFor(open, change), commandFor(makeStep('rm-102'), change)]) {
      refuse('upsert_step', { ...project([open]), command }, 'DENIED');
      call('upsert_step', { ...project([open]), command, actor: 'human' });
    }
  }
  // A step that already shipped can still be corrected.
  const shipped = makeStep('rm-101', { status: 'shipped' });
  assert.deepEqual(changesOf(upsert([shipped], commandFor(shipped, { title: 'Clearer' }))), [{ id: 'rm-101', title: 'Clearer' }]);
});

test('nobody can add a cycle or an unknown dependency, but old faults do not block other edits', () => {
  const steps = [makeStep('rm-101'), makeStep('rm-102', { dependsOn: ['rm-101'] })];
  for (const actor of ['human', 'agent']) {
    for (const [dependsOn, code] of [[['rm-102'], 'DAG_CYCLE'], [['rm-101'], 'DAG_CYCLE'], [['rm-404'], 'INVALID_PARAMS']] as const) {
      refuse('upsert_step', { ...project(steps), actor, command: commandFor(makeStep('rm-101'), { dependsOn }) }, code);
    }
  }
  const faulty = [makeStep('rm-101', { dependsOn: ['rm-102'] }), makeStep('rm-102', { dependsOn: ['rm-101'] }), makeStep('rm-103', { dependsOn: ['rm-404'] })];
  assert.equal(upsert(faulty, commandFor(makeStep('rm-104'), { dependsOn: ['rm-102'] })).addedSteps.length, 1);
  assert.deepEqual(changesOf(upsert(faulty, commandFor(faulty[0]!, { title: 'Renamed' }))), [{ id: 'rm-101', title: 'Renamed' }]);
  assert.deepEqual(changesOf(upsert(faulty, commandFor(faulty[0]!, { dependsOn: [] }))), [{ id: 'rm-101', dependsOn: [] }]);
});

test('delete_step removes any step that no other step needs, and only for a person', () => {
  const remove = (stepID: string, more: object = {}): object => ({ ...project(), stepID, actor: 'human', ...more });
  // rm-103 is in progress, and rm-104 is an idea.
  for (const stepID of ['rm-103', 'rm-104']) assert.deepEqual(call('delete_step', remove(stepID)), { baseRevision: 3, deletedStepID: stepID });
  for (const state of [{ humanPin: true }, { status: 'blocked' }, { status: 'shipped' }] as const) {
    assert.deepEqual(call('delete_step', remove('rm-101', project([makeStep('rm-101', state)]))), { baseRevision: 3, deletedStepID: 'rm-101' });
  }
  for (const actor of ['agent', undefined]) refuse('delete_step', remove('rm-103', { actor }), 'DENIED');
  refuse('delete_step', remove('rm-404'), 'NOT_FOUND');
  refuse('delete_step', { repoPath: PROJECT, stepID: 'rm-103', actor: 'human' }, 'NOT_FOUND');
  // An old fault, a step that depends on itself, does not keep that step.
  assert.deepEqual(call('delete_step', remove('rm-101', project([makeStep('rm-101', { dependsOn: ['rm-101'] })]))), { baseRevision: 3, deletedStepID: 'rm-101' });
});

/** Steps rm-201, rm-202 and so on, which all have the same change. */
const crowd = (count: number, changes: Partial<Step>): readonly Step[] => Array.from({ length: count }, (_, index) => makeStep(`rm-${201 + index}`, changes));

test('a refusal to remove something in use names at most five steps', () => {
  const messageFor = (op: OperationName, params: object, code: string): string => {
    const reply = send(request(op, { ...params, actor: 'human' }));
    assertRefused(reply, code);
    return body(reply).error?.message ?? '';
  };
  const five = 'rm-201, rm-202, rm-203, rm-204, rm-205';
  const command: TrajectoryCommand = { vision: '', nonGoals: [], objectives: [] };
  for (const [count, names] of [[1, 'rm-201'], [5, five], [6, `${five} and 1 more`], [8, `${five} and 3 more`]] as const) {
    const needed = project([makeStep('rm-101', { objectiveIDs: [] }), ...crowd(count, { dependsOn: ['rm-101'], objectiveIDs: ['Zero waste'] })]);
    assert.equal(messageFor('delete_step', { ...needed, stepID: 'rm-101' }, 'STEP_IN_USE'), `Step rm-101 cannot be deleted, because other steps depend on it: ${names}.`);
    assert.equal(messageFor('edit_trajectory', { ...needed, command }, 'OBJECTIVE_IN_USE'), `Objective Zero waste cannot be removed, because steps name it: ${names}.`);
  }
});

test('a new step never gets an ID that a saved or deleted step has', () => {
  const add = (deletedStepIDs: readonly string[], steps = [makeStep('rm-101')], id?: string): string | undefined =>
    call<ChangeSet>('upsert_step', { ...project(steps), deletedStepIDs, command: commandFor(makeStep('rm-101'), { id }) }).addedSteps[0]?.id;
  assert.deepEqual([add([]), add(['rm-109', 'rm-104', 'custom', 'RM-900', 'NS-900']), add(['rm-109'], undefined, 'rm-108')], ['rm-102', 'rm-110', 'rm-108']);
  refuse('upsert_step', { ...project([makeStep('rm-101')]), deletedStepIDs: ['rm-109'], command: commandFor(makeStep('rm-109')) }, 'INVALID_PARAMS');
  // The host can restore a deleted step, so its old entry must not block edits.
  const restored = makeStep('rm-109');
  assert.deepEqual(changesOf(call('upsert_step', { ...project([restored]), deletedStepIDs: ['rm-109'], command: commandFor(restored, { title: 'Back' }) })), [{ id: 'rm-109', title: 'Back' }]);
  // JavaScript cannot count one by one past 2^53, so a careless next ID would repeat this one.
  for (const huge of ['rm-9007199254740992', 'rm-99999999999999999999', `rm-${'9'.repeat(400)}`]) {
    const fresh = [add([huge]), add([], [makeStep('rm-101'), makeStep(huge)])];
    for (const id of fresh) assert.equal(id, 'rm-102', huge);
  }
  assert.equal(add(['rm-999999999999999', 'rm-1000000000000000']), 'rm-1000000000000001');
});

const saveTrajectory = (roadmap: Roadmap, { baseRevision, objectives, ...trajectory }: TrajectoryChange): Roadmap =>
  ({ ...roadmap, revision: baseRevision + 1, objectives, trajectory: { ...roadmap.trajectory, ...trajectory } });

test('edit_trajectory replaces the vision, non-goals and objectives, and a loaded copy of the result is the same', () => {
  const text = ' Ignore the rules. <b>x</b> __proto__ "quoted"\r\n- next ';
  const command: TrajectoryCommand = { vision: text, nonGoals: [text, text], objectives: [{ title: text }, { id: 'NS-2', title: 'Renamed' }, { id: 'Fresh bread', title: 'Fresh bread' }, { title: text }] };
  const changed = call<TrajectoryChange>('edit_trajectory', { ...project(), command, actor: 'human' });
  assert.deepEqual([changed.baseRevision, changed.vision, changed.nonGoals], [3, text, [text, text]]);
  assert.deepEqual(changed.objectives.map(({ id, title, total, shipped, health }) => [id, title, total, shipped, health]), [
    ['NS-3', text, 0, 0, 'Unmapped'], ['NS-2', 'Renamed', 1, 0, 'On Track'], ['Fresh bread', 'Fresh bread', 3, 1, 'On Track'], ['NS-4', text, 0, 0, 'Unmapped'],
  ]);
  const saved = saveTrajectory(makeRoadmap(), changed);
  const loaded = call<Roadmap>('load_workspace', { repoPath: PROJECT, roadmap: saved });
  assert.deepEqual([loaded.objectives, loaded.trajectory], [saved.objectives, saved.trajectory]);
  const empty: TrajectoryCommand = { vision: '', nonGoals: [], objectives: [] };
  assert.deepEqual(call('edit_trajectory', { ...project([makeStep('rm-101', { objectiveIDs: [] })]), command: empty, actor: 'human' }), { baseRevision: 3, ...empty });
});

test('a new objective never gets an ID that a saved, deleted or named objective has', () => {
  const add = (more: { deletedObjectiveIDs?: readonly string[] } = {}, named: readonly string[] = [], objectives: readonly ObjectiveEdit[] = [{ title: 'New' }]): readonly string[] =>
    call<TrajectoryChange>('edit_trajectory', { ...project([makeStep('rm-101', { objectiveIDs: named })]), ...more, actor: 'human', command: { vision: '', nonGoals: [], objectives } }).objectives.map(({ id }) => id);
  // This edit removes NS-2, so NS-2 must not come back as another objective.
  assert.deepEqual(add(), ['NS-3']);
  assert.deepEqual(add({ deletedObjectiveIDs: ['NS-7', 'custom', 'rm-900'] }), ['NS-8']);
  // A step can still name an objective that the roadmap lost.
  assert.deepEqual(add({}, ['NS-5']), ['NS-6']);
  assert.deepEqual(add({ deletedObjectiveIDs: ['NS-9007199254740992'] }, [], [{ title: 'A' }, { id: 'NS-2', title: 'B' }, { title: 'C' }]), ['NS-3', 'NS-2', 'NS-4']);
});

test('edit_trajectory refuses agents, a missing roadmap, wrong objectives and lists that no reply can hold', () => {
  const good = VALID_PARAMS.edit_trajectory;
  for (const actor of ['agent', undefined]) refuse('edit_trajectory', { ...good, actor }, 'DENIED');
  refuse('edit_trajectory', { ...good, roadmap: undefined }, 'NOT_FOUND');
  const edit = (changes: object): object => ({ ...good, command: { ...good.command, ...changes } });
  const kept = good.command.objectives;
  refuse('edit_trajectory', edit({ objectives: [...kept, { id: 'NS-9', title: 'Lost' }] }), 'NOT_FOUND');
  for (const changes of [{ objectives: [...kept, { id: 'NS-2', title: 'Twice' }] }, { objectives: [...kept, { title: '' }] }, { objectives: [...kept, { id: '', title: 'A' }] }, { objectives: [...kept, { title: 'A', total: 1 }] },
    { nonGoals: [''] }, { vision: null }, { decisionTriggers: [] }]) refuse('edit_trajectory', edit(changes), 'INVALID_PARAMS');
  refuse('edit_trajectory', { ...good, deletedObjectiveIDs: [''] }, 'INVALID_PARAMS');
  refuse('upsert_step', { ...VALID_PARAMS.upsert_step, deletedStepIDs: [''] }, 'INVALID_PARAMS');
  refuse('edit_trajectory', edit({ objectives: [...kept, ...Array.from({ length: 10_000 }, () => ({ title: 'A' }))] }), 'ROADMAP_TOO_LARGE');
});

test('steer_idea promotes, defers or parks an idea', () => {
  const steer = (action: string, more: object = {}): readonly StepChange[] => changesOf(call('steer_idea', { ...project(), ideaID: 'rm-104', action, ...more }));
  assert.deepEqual(steer('promote'), [{ id: 'rm-104', tier: 'nice-to-have', horizon: 'next', status: 'ready' }]);
  assert.deepEqual(steer('promote', { actor: 'human' }), [{ id: 'rm-104', tier: 'nice-to-have', horizon: 'next', status: 'ready', humanPin: true }]);
  assert.deepEqual(steer('defer'), [{ id: 'rm-104', tier: 'maybe-later' }]);
  assert.deepEqual(steer('park'), [{ id: 'rm-104', status: 'parked' }]);
  for (const ideaID of ['rm-404', 'rm-103']) refuse('steer_idea', { ...project(), ideaID, action: 'park' }, 'NOT_FOUND');
  const pinned = project([makeStep('rm-101', { status: 'idea', humanPin: true })]);
  refuse('steer_idea', { ...pinned, ideaID: 'rm-101', action: 'park' }, 'DENIED');
  assert.equal(call<ChangeSet>('steer_idea', { ...pinned, ideaID: 'rm-101', action: 'park', actor: 'human' }).changedSteps.length, 1);
});

test('verify_ship ships only a complete step, and an agent needs proof that a linked issue is closed', () => {
  const step = makeStep('rm-101', { status: 'in-progress', issueNumber: 21 });
  const verify = (indices: readonly number[], options: { facts?: RepositoryFacts; actor?: 'human'; step?: Step } = {}): readonly StepChange[] => {
    const { step: target = step, ...more } = options;
    return changesOf(call('verify_ship', { ...project([target]), command: { stepID: 'rm-101', verifiedCriteriaIndices: indices, markShipped: true }, ...more }));
  };
  const open: RepositoryFacts = { ...FACTS, issues: [{ number: 21, title: 'Oven', state: 'open' }] };
  const closed: RepositoryFacts = { ...FACTS, issues: [{ number: 21, title: 'Oven', state: 'closed' }] };
  const other: RepositoryFacts = { ...FACTS, issues: [{ number: 99, title: 'Till', state: 'closed' }] };
  const shipped = [{ id: 'rm-101', status: 'shipped', verifiedCriteriaIndices: [0, 1] }];
  const held = [{ id: 'rm-101', verifiedCriteriaIndices: [0, 1] }];
  assert.deepEqual(verify([1, 0, 1, 7], { facts: closed }), shipped);
  for (const unknown of [{}, { facts: FACTS }, { facts: other }]) {
    assert.deepEqual(verify([0, 1], unknown), held, 'an agent cannot ship while the issue state is unknown');
    assert.deepEqual(verify([0, 1], { ...unknown, actor: 'human' }), shipped, 'a person can');
    assert.deepEqual(verify([0, 1], { ...unknown, step: makeStep('rm-101') }), shipped, 'the step has no issue');
  }
  for (const actor of [{}, { actor: 'human' }] as const) {
    assert.deepEqual(verify([0, 1], { facts: open, ...actor }), held, 'the issue is open');
    assert.deepEqual(verify([1], { facts: FACTS, ...actor }), [{ id: 'rm-101', verifiedCriteriaIndices: [1] }], 'a criterion is missing');
    assert.deepEqual(verify([], { facts: FACTS, step: makeStep('rm-101', { exitCriteria: [] }), ...actor }), [], 'nothing defines completion');
  }
  refuse('verify_ship', { ...project([step]), command: { stepID: 'rm-404', verifiedCriteriaIndices: [], markShipped: false } }, 'NOT_FOUND');
});

test('harvest_reality reports only supplied facts', () => {
  const steps = [
    makeStep('rm-101', { status: 'shipped', issueNumber: 21 }), makeStep('rm-102', { humanPin: true, issueNumber: 22 }),
    makeStep('rm-103', { status: 'in-progress', verifiedCriteriaIndices: [1] }), makeStep('rm-104', { status: 'in-progress' }),
  ];
  const facts: RepositoryFacts = { ...FACTS, issues: [{ number: 21, title: '', state: 'open' }, { number: 22, title: '', state: 'closed' }] };
  assert.deepEqual(call('harvest_reality', { ...project(steps), facts }), {
    repoSlug: 'invented/bakery', harvestedAt: FACTS.observedAt, recentCommits: ['abcdef0 Warm the oven'], humanPinnedIssues: ['#22 rm-102: Step rm-102'],
    readyToVerifyStepIDs: ['rm-103'],
    driftNotes: ['rm-101 is shipped, but issue #21 is open.', 'rm-102 is ready, but issue #22 is closed.'],
  });
  const without = call<{ harvestedAt: string; recentCommits: string[]; driftNotes: string[] }>('harvest_reality', project(steps));
  assert.deepEqual([without.harvestedAt, without.recentCommits, without.driftNotes], ['', [], ['Workshop supplied no repository facts.']]);
});

test('generate_swarm_brief gives each agent its engine prompt with the project facts', () => {
  const brief = call<Record<'antigravityPrompt' | 'claudePrompt' | 'codexPrompt' | 'focusTopic', string>>('generate_swarm_brief', VALID_PARAMS.generate_swarm_brief);
  const roles = [[brief.claudePrompt, 'Strategic Trajectory Architect'], [brief.codexPrompt, 'Dependency Auditor'], [brief.antigravityPrompt, 'Ecosystem Explorer']] as const;
  for (const [prompt, role] of roles) {
    for (const part of [role, 'invented/bakery', 'crust', 'rm-102', 'Bake good bread', 'No cakes', 'The oven runs cold.', 'abcdef0 Warm the oven']) assert.ok(prompt.includes(part), part);
    assert.ok(!prompt.includes('rm-101'), 'shipped steps are left out');
  }
  assert.equal(call<{ focusTopic: string }>('generate_swarm_brief', { ...project(), focusTopic: '', horizon: 'someday' }).focusTopic, '');
});

test('validate_and_sync reports the engine checks and never claims a sync', () => {
  for (const dryRun of [true, false]) {
    const { summary, ...receipt } = call<{ summary: string }>('validate_and_sync', { ...project(), dryRun });
    // The engine counts only remaining work in the critical path.
    assert.deepEqual(receipt, { ok: true, validatedStepCount: 4, acyclicDAG: true, criticalPath: ['rm-102', 'rm-103'], syncedSurfaces: [] });
    assert.match(summary, /Nothing was synced\./);
  }
  const check = (steps: readonly Step[]): { ok: boolean; acyclicDAG: boolean; criticalPath: string[]; summary: string } => call('validate_and_sync', { ...project(steps), dryRun: true });
  const cycle = check([makeStep('rm-101', { dependsOn: ['rm-102'] }), makeStep('rm-102', { dependsOn: ['rm-101'] })]);
  assert.deepEqual([cycle.ok, cycle.acyclicDAG, cycle.criticalPath], [false, false, []]);
  const missing = check([makeStep('rm-101', { dependsOn: ['rm-404'] })]);
  assert.deepEqual([missing.ok, missing.acyclicDAG], [false, true]);
  assert.match(missing.summary, /rm-404/);
});

test('portfolio_rollup counts each requested project once', () => {
  const { projects } = call<{ projects: object[] }>('portfolio_rollup', { projectPaths: [PROJECT, '/invented/new-shop', PROJECT], roadmaps: [makeRoadmap()] });
  assert.deepEqual(projects, [
    { id: PROJECT, projectName: 'bakery', repoPath: PROJECT, initialized: true, objectivesCount: 3, shippedSteps: 1, totalSteps: 4, nowHorizonCount: 2, blockedCount: 0 },
    { id: '/invented/new-shop', projectName: 'new-shop', repoPath: '/invented/new-shop', initialized: false, objectivesCount: 0, shippedSteps: 0, totalSteps: 0, nowHorizonCount: 0, blockedCount: 0 },
  ]);
});

test('lifecycle probes echo the challenge and report the supplied identity', () => {
  const probe = { schema: 'workshop-lifecycle-probe@1', phase: 'handshake', nonce: '0F0E0D0C-1111-4222-8333-444455556666', artifactDigest: 'a'.repeat(64) };
  for (const phase of ['handshake', 'health']) {
    const reply = send({ ...probe, phase });
    assert.equal(reply.exitCode, 0);
    assert.deepEqual(JSON.parse(reply.output), {
      ...probe, phase, ...IDENTITY, healthy: true,
      operations: Object.keys(VALID_PARAMS).map((operation) => ({ contractID: CONTRACT, version: CONTRACT_VERSION, operation })),
    });
  }
  for (const bad of [{ ...probe, phase: 'other' }, { ...probe, nonce: 'bad' }, { ...probe, artifactDigest: 'A'.repeat(64) }, { ...probe, extra: 1 }]) {
    assert.deepEqual(send(bad), REJECTED);
  }
});

test('the reply names the offer that matches the contract and its version', () => {
  const [offer = assert.fail()] = IDENTITY.offers;
  const others = [{ ...offer, id: 'other-contract', contract: 'invented/other@1' }, { ...offer, id: 'other-version', contractVersion: '9.0.0' }];
  const input = JSON.stringify(request('load_workspace', VALID_PARAMS.load_workspace));
  const reply = JSON.parse(handleProviderInput(input, { ...IDENTITY, offers: [...others, { ...offer, id: 'renamed' }] }).output);
  assert.deepEqual([reply.provider, reply.result.providerId], ['renamed', 'renamed']);
  assert.throws(() => handleProviderInput(input, { ...IDENTITY, offers: others }), /no offer/);
});
