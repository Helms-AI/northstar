import { blockerDelta, issueKey } from '../core/issue-links.mts';
import { STEP_ID_PATTERN, type RoadmapStep } from '../core/types.mts';
import type { GitHubProbe, RepositoryFeatures } from './github-readiness.mts';
import { verifiedTargets, type WriteTarget } from './issue-facts.mts';

interface Target { readonly stepID: string; readonly issue: number }
interface Change<F extends string, V> extends Target {
  readonly field: F;
  readonly expected: V;
  readonly next: V;
}
interface Edge extends Change<'parent' | 'blockedBy', boolean> { readonly relatedIssue: number }
export type IssueEdit = Edge | Change<'type' | 'milestone', string> | Change<'assignees', readonly string[]>;
type Patch = { type: string | null } | { milestone: number | null } | { assignees: readonly string[] };
type Action = 'planned' | 'unchanged' | 'updated' | 'failed';
interface Outcome { readonly edit: IssueEdit; action: Action }
export interface EditResult { readonly ok: boolean; readonly issueEdits: readonly Outcome[]; readonly error?: string }
interface Request {
  readonly info: RepositoryFeatures;
  readonly probe: GitHubProbe;
  readonly patch: (number: number, body: Patch) => boolean;
  readonly steps: readonly RoadmapStep[];
  readonly edits: readonly IssueEdit[];
  readonly apply: boolean;
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function logins(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((login: unknown) => typeof login === 'string' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(login)) &&
    new Set(value.map((login: string) => login.toLowerCase())).size === value.length;
}

function parse(value: unknown): IssueEdit {
  if (value && typeof value === 'object' && 'stepID' in value && typeof value.stepID === 'string' && STEP_ID_PATTERN.test(value.stepID) &&
      'issue' in value && positive(value.issue) && 'field' in value && 'expected' in value && 'next' in value) {
    const { issue, stepID, field, expected, next } = value;
    if ((field === 'parent' || field === 'blockedBy') && 'relatedIssue' in value && positive(value.relatedIssue) &&
        issue !== value.relatedIssue && typeof expected === 'boolean' && typeof next === 'boolean' && expected !== next) {
      return { issue, stepID, field, relatedIssue: value.relatedIssue, expected, next };
    }
    if ((field === 'type' || field === 'milestone') && typeof expected === 'string' && typeof next === 'string' &&
        (!next || (next.trim() === next && (field !== 'type' || ['Epic', 'Feature', 'Task', 'Bug'].includes(next))))) {
      return { issue, stepID, field, expected, next };
    }
    if (field === 'assignees' && logins(expected) && logins(next)) return { issue, stepID, field, expected, next };
  }
  throw new Error('Invalid issue edit.');
}

export function parseIssueEdits(input: unknown): readonly IssueEdit[] {
  const rows: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected a non-empty issue edit array.');
  const seen = new Set<string>();
  return rows.map((row: unknown) => {
    const edit = parse(row);
    const key = [edit.issue, edit.field, edit.field === 'blockedBy' ? edit.relatedIssue : ''].join('/');
    if (seen.has(key) || Object.keys(edit).length !== Object.keys(Object(row)).length) throw new Error('Unexpected or duplicate issue edit.');
    seen.add(key);
    return edit;
  });
}

function milestone(title: string, { info, probe }: Request): number | null {
  if (!title) return null;
  const result = probe(['api', `repos/${info.repo}/milestones?state=all&per_page=100`, '--paginate', '--jq', '.[] | [.number,.title] | @json']);
  if (result.ok && result.stdout) {
    const found: number[] = [];
    for (const line of result.stdout.split('\n')) {
      const pair: unknown = JSON.parse(line);
      if (!Array.isArray(pair) || !positive(pair[0]) || typeof pair[1] !== 'string') throw new Error('Unreadable milestone.');
      if (pair[1] === title) found.push(pair[0]);
    }
    if (found.length === 1 && found[0]) return found[0];
  }
  throw new Error('Select one existing milestone.');
}

function mutate(edge: Edge, subject: WriteTarget, related: WriteTarget, probe: GitHubProbe): boolean {
  const parent = edge.field === 'parent';
  const field = parent ? 'subIssueId' : 'blockingIssueId';
  const mutation = (edge.next ? 'add' : 'remove') + (parent ? 'SubIssue' : 'BlockedBy');
  const query = `mutation($issueId:ID!, $${field}:ID!) { ${mutation}(input:{issueId:$issueId,${field}:$${field}}) { clientMutationId } }`;
  return probe(['api', 'graphql', '-f', 'query=' + query, '-f', 'issueId=' + (parent ? related.id : subject.id),
    '-f', field + '=' + (parent ? subject.id : related.id)]).ok;
}

function unlocked(steps: readonly RoadmapStep[], number: number): RoadmapStep {
  const step = steps.find(s => s.github.issue === number);
  if (!step || step.human_pin || ['shipped', 'blocked', 'parked', 'superseded'].includes(step.status)) {
    throw new Error('Review the protected or unlinked step before editing issues.');
  }
  return step;
}

type Write = () => boolean;

function prepare(request: Request, edit: IssueEdit): Write | undefined {
  const { info, probe, patch, steps } = request;
  const step = unlocked(steps, edit.issue);
  if (step.id !== edit.stepID) throw new Error('Issue linkage changed.');
  const links = new Map([[edit.issue, step.id]]);
  const other = 'relatedIssue' in edit ? unlocked(steps, edit.relatedIssue) : undefined;
  if (other && 'relatedIssue' in edit) links.set(edit.relatedIssue, other.id);
  const targets = verifiedTargets(info, links, probe);
  const current = targets.get(edit.issue);
  if (!current) throw new Error('Issue unavailable.');
  const conflict = new Error(`Review ${step.id} ${edit.field} on GitHub before retrying.`);
  if ('relatedIssue' in edit) {
    const related = targets.get(edit.relatedIssue);
    if (!related || !other) throw conflict;
    if (edit.field === 'parent') {
      if (!current.parent || !related.subIssues || current.parent.some(ref => ref.number !== edit.relatedIssue)) throw conflict;
      const present = current.parent.length === 1;
      if (present !== related.subIssues.some(ref => ref.number === edit.issue)) throw conflict;
      if (present === edit.next) return;
    } else {
      if (!current.blockedBy || edit.next !== step.depends_on.includes(other.id)) throw conflict;
      const ref = { repo: info.repo, number: edit.relatedIssue };
      const delta = blockerDelta(current.blockedBy, edit.next ? [ref] : [], new Map([[issueKey(ref), other.id]]));
      if (!delta.add.length && !delta.remove.length) return;
    }
    return () => mutate(edit, current, related, probe);
  }
  if (edit.field === 'assignees') {
    const key = (names: readonly string[]): string => names.map(name => name.toLowerCase()).sort().join(',');
    if (!current.assignees) throw conflict;
    if (key(current.assignees) === key(edit.next)) return;
    if (key(current.assignees) !== key(edit.expected)) throw conflict;
    return () => patch(edit.issue, { assignees: edit.next });
  }
  if (current[edit.field] === edit.next) return;
  if (current[edit.field] !== edit.expected) throw conflict;
  const body: Patch = edit.field === 'type' ? { type: edit.next || null } : { milestone: milestone(edit.next, request) };
  return () => patch(edit.issue, body);
}

export function reconcileIssues(request: Request): EditResult {
  const issueEdits: Outcome[] = [];
  try {
    for (const edit of request.edits) issueEdits.push({ edit, action: prepare(request, edit) ? 'planned' : 'unchanged' });
    if (request.apply) for (const item of issueEdits) {
      if (item.action === 'unchanged') continue;
      item.action = 'failed';
      const write = prepare(request, item.edit);
      if (!write) { item.action = 'unchanged'; continue; }
      if (!write() || prepare(request, item.edit)) throw new Error('Issue write not confirmed. Harvest again before retrying.');
      item.action = 'updated';
    }
    return { ok: true, issueEdits };
  } catch (error) {
    return { ok: false, issueEdits, error: error instanceof Error ? error.message : 'Issue sync failed.' };
  }
}
