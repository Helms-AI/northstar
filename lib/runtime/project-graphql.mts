import type { GitHubProbe, LinkedProject } from './github-readiness.mts';
import { projectOptions, projectWord } from '../core/project-fields.mts';

const BOARD = `query NorthstarBoard($board:ID!) {
  node(id:$board) { ... on ProjectV2 {
    id closed viewerCanUpdate public
    fields(first:100) { pageInfo { hasNextPage } nodes {
      ... on ProjectV2FieldCommon { id name dataType }
      ... on ProjectV2SingleSelectField { options { id name } }
      ... on ProjectV2IterationField { configuration { iterations { id startDate duration } } }
    } }
    workflows(first:100) { pageInfo { hasNextPage } nodes { id name enabled } }
  } }
}`;

const ITEM = `query NorthstarItem($item:ID!) {
  node(id:$item) { ... on ProjectV2Item {
    id isArchived project { id }
    content { ... on Issue { number repository { nameWithOwner } } }
    fieldValues(first:100) { pageInfo { hasNextPage } nodes {
      ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id } } }
      ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id } } }
      ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id } } }
      ... on ProjectV2ItemFieldIterationValue { iterationId field { ... on ProjectV2FieldCommon { id } } }
    } }
  } }
}`;

const UPDATES = `query NorthstarUpdates($board:ID!, $cursor:String) {
  node(id:$board) { ... on ProjectV2 { id statusUpdates(first:100,after:$cursor) {
    pageInfo {hasNextPage endCursor} nodes {body}
  } } }
}`;
const POST = `mutation NorthstarPost($board:ID!, $body:String!, $status:ProjectV2StatusUpdateStatus!) {
  createProjectV2StatusUpdate(input:{projectId:$board,body:$body,status:$status}) { statusUpdate { id } }
}`;

type Wire = { readonly [key: string]: unknown };
function object(value: unknown): Wire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Incomplete project response.');
  return value as Wire;
}
function list(value: unknown): Wire[] {
  if (!Array.isArray(value)) throw new Error('Incomplete project list.');
  return value.map(object);
}
function nodes(value: unknown): Wire[] {
  const connection = object(value);
  if (object(connection.pageInfo).hasNextPage !== false) throw new Error('Incomplete project connection.');
  return list(connection.nodes);
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing project value.');
  return value;
}

const TYPES = {
  Tier: 'SINGLE_SELECT', Horizon: 'SINGLE_SELECT', Effort: 'SINGLE_SELECT', Status: 'SINGLE_SELECT',
  'Step ID': 'TEXT', Priority: 'SINGLE_SELECT', 'Start date': 'DATE', 'Target date': 'DATE', Iteration: 'ITERATION',
} as const;
export type FieldName = keyof typeof TYPES;
type FieldKind = typeof TYPES[FieldName];
const INPUT = { SINGLE_SELECT: 'singleSelectOptionId', TEXT: 'text', DATE: 'date', ITERATION: 'iterationId' } as const;
export interface Field {
  readonly name: FieldName;
  readonly id: string;
  readonly kind: FieldKind;
  readonly options: ReadonlyMap<string, Option>;
  readonly iterations: ReadonlyMap<string, number>;
}
interface Option { readonly id: string; readonly name: string }
export interface Schema {
  readonly fields: readonly Field[];
  readonly workflows: readonly string[];
}
export type Values = ReadonlyMap<FieldName, string>;

export function validDate(value: string): boolean {
  const time = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

function fieldOf(name: FieldName, source: readonly Wire[]): Field {
  const matches = source.filter(entry => projectWord(text(entry.name)) === projectWord(name));
  const [field] = matches;
  const kind = TYPES[name];
  if (matches.length !== 1 || !field || field.dataType !== kind) throw new Error(`Check project field ${name}.`);
  const options = projectOptions(kind === 'SINGLE_SELECT'
    ? list(field.options).map(option => ({ id: text(option.id), name: text(option.name) })) : []);
  if (!options || (kind === 'SINGLE_SELECT' && !options.size)) throw new Error(`Check project options for ${name}.`);
  const iterations = new Map<string, number>();
  if (kind === 'ITERATION') {
    for (const entry of list(object(field.configuration).iterations)) {
      const id = text(entry.id);
      const start = text(entry.startDate);
      if (iterations.has(id) || !validDate(start) || entry.duration !== 14) throw new Error('Check two-week iterations.');
      iterations.set(id, Date.parse(start) + 14 * 86400000);
    }
  }
  return { name, id: text(field.id), kind, options, iterations };
}

export class ProjectGraph {
  readonly target: LinkedProject;
  readonly run: GitHubProbe;

  constructor(target: LinkedProject, run: GitHubProbe) {
    this.target = target;
    this.run = run;
  }

  private query(query: string, ...variables: string[]): Wire {
    const result = this.run(['api', 'graphql', '-f', 'query=' + query, ...variables.flatMap(value => ['-f', value])]);
    if (!result.ok) throw new Error('GitHub project request failed.');
    let response: unknown;
    try { response = JSON.parse(result.stdout); } catch { throw new Error('Invalid project response.'); }
    const root = object(response);
    if ('errors' in root) throw new Error('GitHub returned partial project data.');
    return object(root.data);
  }

  schema(): Schema {
    const board = object(this.query(BOARD, 'board=' + this.target.id).node);
    if (board.id !== this.target.id || board.closed !== false || board.public !== this.target.public || board.viewerCanUpdate !== true) {
      throw new Error('Project identity, visibility or access changed.');
    }
    const source = nodes(board.fields);
    const fields = (Object.keys(TYPES) as FieldName[]).map(name => fieldOf(name, source));
    if (new Set(fields.map(field => field.id)).size !== fields.length) throw new Error('Ambiguous project field IDs.');
    const workflows = nodes(board.workflows).filter(entry => entry.enabled === true).map(entry => text(entry.name));
    if (!workflows.length) throw new Error('No enabled project workflows. Verify the copied board.');
    return { fields, workflows };
  }

  read(schema: Schema, repo: string, issue: number, item: string): Values {
    const node = object(this.query(ITEM, 'item=' + item).node);
    const content = object(node.content);
    if (node.id !== item || node.isArchived !== false || object(node.project).id !== this.target.id ||
        content.number !== issue || text(object(content.repository).nameWithOwner).toLowerCase() !== repo.toLowerCase()) {
      throw new Error('Project item does not match the selected board and issue.');
    }
    const values = new Map<FieldName, string>();
    for (const row of nodes(node.fieldValues)) {
      if (!Object.keys(row).length) continue;
      const id = text(object(row.field).id);
      const field = schema.fields.find(entry => entry.id === id);
      if (!field) continue;
      if (values.has(field.name)) throw new Error('Ambiguous project item values.');
      const raw = row[field.kind === 'SINGLE_SELECT' ? 'optionId' : INPUT[field.kind]];
      values.set(field.name, text(raw));
    }
    return values;
  }

  set(item: string, field: Field, next: string): void {
    const type = field.kind === 'DATE' ? 'Date' : 'String';
    const mutation = `mutation NorthstarSetField($board:ID!, $item:ID!, $field:ID!, $next:${type}!) {
      updateProjectV2ItemFieldValue(input:{projectId:$board,itemId:$item,fieldId:$field,value:{${INPUT[field.kind]}:$next}}) {
        projectV2Item { id }
      }
    }`;
    const result = this.query(mutation, 'board=' + this.target.id, 'item=' + item, 'field=' + field.id, 'next=' + next);
    if (object(object(result.updateProjectV2ItemFieldValue).projectV2Item).id !== item) throw new Error('Unconfirmed field update.');
  }

  hasPost(body: string): boolean {
    const seen = new Set<string>();
    let cursor = '';
    do {
      const node = object(this.query(UPDATES, 'board=' + this.target.id, ...(cursor ? ['cursor=' + cursor] : [])).node);
      if (node.id !== this.target.id) throw new Error('Unexpected project for status updates.');
      const updates = object(node.statusUpdates);
      if (list(updates.nodes).some(entry => entry.body === body)) return true;
      const page = object(updates.pageInfo);
      if (page.hasNextPage === false) return false;
      cursor = text(page.endCursor);
      if (page.hasNextPage !== true || seen.has(cursor)) throw new Error('Incomplete status updates.');
      seen.add(cursor);
    } while (cursor);
    return false;
  }

  post(status: string, body: string): void {
    this.query(POST, 'board=' + this.target.id, 'body=' + body, 'status=' + status);
    if (!this.hasPost(body)) throw new Error('Project status readback failed.');
  }
}
