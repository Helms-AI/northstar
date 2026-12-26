import { createHash } from 'node:crypto';
import { fieldDelta, projectWord } from '../core/project-fields.mts';
import { isStepEffort, isStepHorizon, isStepStatus, isStepTier, type RoadmapStep } from '../core/types.mts';
import { ProjectGraph, validDate, type Field, type FieldName, type Schema, type Values } from './project-graphql.mts';

export interface Schedule {
  readonly stepID: string;
  readonly priority?: string;
  readonly startDate?: string;
  readonly targetDate?: string;
  readonly iteration?: string;
}

export function parseSchedule(input: unknown): readonly Schedule[] {
  if (input === undefined) return [];
  const rows: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!Array.isArray(rows)) throw new Error('Expected a project schedule array.');
  const ids = new Set<string>();
  return rows.map((row: unknown): Schedule => {
    if (!row || typeof row !== 'object' || !('stepID' in row) || typeof row.stepID !== 'string' || ids.has(row.stepID) ||
        !/^rm-\d{3,}$/.test(row.stepID) || Object.entries(row).some(([key, value]) =>
          !['stepID','priority','startDate','targetDate','iteration'].includes(key) || typeof value !== 'string' || !value.trim() ||
          (key.endsWith('Date') && !validDate(value)))) throw new Error('Invalid or duplicate project schedule entry.');
    ids.add(row.stepID);
    return { ...row, stepID: row.stepID };
  });
}

export const PROJECT_STATUSES = ['ON_TRACK','AT_RISK','OFF_TRACK','INACTIVE','COMPLETE'] as const;
export interface FieldResult {
  readonly stepID: string;
  readonly field: FieldName;
  readonly current: string;
  readonly next: string;
  readonly action: 'unchanged' | 'planned' | 'updated' | 'failed' | 'read' | 'decision';
}
interface Write {
  readonly field: Field;
  readonly expected: string;
  readonly next: string;
}
interface Summary { readonly status: string; readonly body: string }

function optionName(field: Field, value: string): string {
  if (!value || field.kind !== 'SINGLE_SELECT') return value;
  const option = [...field.options.values()].find(entry => entry.id === value);
  if (!option) throw new Error(`Unknown option on ${field.name}.`);
  return option.name;
}

function desired(step: RoadmapStep, field: Field, schedule?: Schedule): string | undefined {
  switch (field.name) {
    case 'Step ID': return step.id;
    case 'Tier': return step.tier;
    case 'Horizon': return step.horizon;
    case 'Effort': return step.effort;
    case 'Status': return step.status;
    case 'Priority': return schedule?.priority;
    case 'Start date': return schedule?.startDate;
    case 'Target date': return schedule?.targetDate;
    case 'Iteration': return schedule?.iteration;
  }
}

function target(field: Field, value: string): string {
  if (field.kind === 'ITERATION' && (field.iterations.get(value) ?? 0) <= Date.now()) {
    throw new Error('The selected iteration ended or is unavailable. Review it again.');
  }
  if (field.kind !== 'SINGLE_SELECT') return value;
  const option = field.options.get(projectWord(value)) ??
    (field.name === 'Status' && value === 'shipped' ? field.options.get('done') : undefined);
  if (!option) throw new Error(`No matching option on ${field.name}.`);
  return option.id;
}

// Done can confirm a known shipment, but cannot establish one.
function matchesBoardValue(field: Field, roadmap: string | undefined, current: string): boolean {
  if (roadmap === undefined) return false;
  const word = projectWord(current);
  return projectWord(roadmap) === word || (field.name === 'Status' && roadmap === 'shipped' && word === 'done');
}

function locked(step: RoadmapStep): boolean {
  return step.human_pin || ['blocked', 'parked', 'shipped'].includes(step.status);
}

function take(step: RoadmapStep, field: Field, value: string): boolean {
  const word = projectWord(value);
  const effort = value.toUpperCase();
  if (field.name === 'Effort' && isStepEffort(effort)) step.effort = effort;
  else if (field.name === 'Tier' && isStepTier(word)) step.tier = word;
  else if (field.name === 'Horizon' && isStepHorizon(word)) step.horizon = word;
  else if (field.name === 'Status' && isStepStatus(word) && word !== 'shipped' && word !== 'superseded') step.status = word;
  else return false;
  return true;
}

export class ProjectSync {
  readonly graph: ProjectGraph;
  readonly schema: Schema;
  readonly repo: string;
  readonly fields: FieldResult[] = [];
  readonly schedule: ReadonlyMap<string, Schedule>;
  readonly summary: Summary | undefined;
  readonly pending = new Map<string, readonly Write[]>();
  statusAction: 'planned' | 'unchanged' | 'posted' | undefined;

  constructor(graph: ProjectGraph, repo: string, steps: readonly RoadmapStep[], schedule: readonly Schedule[], status?: string) {
    this.graph = graph;
    this.schema = graph.schema();
    this.repo = repo;
    this.schedule = new Map(schedule.map(row => [row.stepID, row]));
    for (const row of schedule) {
      if (!steps.some(step => step.id === row.stepID && step.status !== 'superseded')) throw new Error('Unknown scheduled step.');
    }
    if (status !== undefined) {
      if (!PROJECT_STATUSES.some(value => value === status)) throw new Error('Invalid project status.');
      const shipped = steps.filter(step => step.status === 'shipped').length;
      const blocked = steps.filter(step => step.status === 'blocked').length;
      const scope = createHash('sha256').update(repo.toLowerCase()).digest('hex').slice(0, 16);
      const body = `Roadmap: ${shipped} of ${steps.length} shipped, ${blocked} blocked.\n\n<!-- northstar:${scope}:${status} -->`;
      this.summary = { status, body };
      this.statusAction = graph.hasPost(body) ? 'unchanged' : 'planned';
    }
  }

  harvest(step: RoadmapStep, item: string): void {
    if (!step.github.issue) throw new Error('A project item needs a linked issue.');
    const values = this.graph.read(this.schema, this.repo, step.github.issue, item);
    const copy = { ...step };
    let changed = false;
    for (const field of this.schema.fields) {
      const current = optionName(field, values.get(field.name) ?? '');
      if (!current) continue;
      const mine = desired(step, field);
      const differs = mine !== undefined && !matchesBoardValue(field, mine, current);
      const decision = differs && (locked(step) || !take(copy, field, current));
      changed ||= differs && !decision;
      this.fields.push({ stepID: step.id, field: field.name, current, next: current, action: decision ? 'decision' : 'read' });
    }
    if (changed && !this.fields.some(entry => entry.stepID === step.id && entry.action === 'decision')) {
      Object.assign(step, copy, { human_pin: true });
    }
  }

  preview(step: RoadmapStep, item: string | null, base?: RoadmapStep): void {
    const number = step.github.issue;
    if (item && !number) throw new Error('A project item needs a linked issue.');
    const values: Values = item && number ? this.graph.read(this.schema, this.repo, number, item) : new Map();
    const schedule = this.schedule.get(step.id);
    const start = schedule?.startDate ?? values.get('Start date');
    const end = schedule?.targetDate ?? values.get('Target date');
    if (start && end && start > end) throw new Error('Target date precedes the start date.');
    const writes: Write[] = [];
    for (const field of this.schema.fields) {
      const expected = values.get(field.name) ?? '';
      const current = optionName(field, expected);
      const requested = desired(step, field, schedule);
      const prior = base && desired(base, field);
      const matchesPrior = matchesBoardValue(field, prior, current);
      if (field.name === 'Status' && current && !isStepStatus(projectWord(current)) &&
          !matchesBoardValue(field, requested, current) && !matchesPrior) {
        if (locked(step)) throw new Error(`Review the GitHub status for locked step ${step.id} before syncing.`);
        this.fields.push({ stepID: step.id, field: field.name, current, next: current, action: 'decision' });
        continue;
      }
      if (field.name === 'Status' && requested && !field.options.has(projectWord(requested)) &&
          !(requested === 'shipped' && field.options.has('done'))) {
        this.fields.push({ stepID: step.id, field: field.name, current, next: current, action: 'decision' });
        continue;
      }
      const next = requested === undefined ? expected : target(field, requested);
      const change = fieldDelta(expected, next);
      if (change && expected) {
        if (field.name === 'Step ID' || !matchesPrior) {
          throw new Error(`Review ${step.id} ${field.name} on GitHub before syncing. Harvest the current board first.`);
        }
      }
      if (change) writes.push({ field, ...change });
      this.fields.push({ stepID: step.id, field: field.name, current, next: optionName(field, next), action: change ? 'planned' : 'unchanged' });
    }
    this.pending.set(step.id, writes);
  }

  replacing(step: RoadmapStep): boolean {
    return this.pending.get(step.id)?.some(write => !!write.expected) ?? false;
  }

  apply(step: RoadmapStep, issue: number, item: string): boolean {
    const writes = this.pending.get(step.id) ?? [];
    const read = (): Values => this.graph.read(this.schema, this.repo, issue, item);
    let ok = true;
    for (const { field, expected, next } of writes) {
      const result = this.fields.find(entry => entry.stepID === step.id && entry.field === field.name);
      if (!result) throw new Error('Missing field preview.');
      let action: FieldResult['action'] = 'failed';
      let observed = result.current;
      try {
        const current = read().get(field.name) ?? '';
        if (current === next) action = 'unchanged';
        else if (field.name === 'Status' && current && !expected) {
          // A project workflow supplied a default during attachment. Never overwrite it.
          observed = optionName(field, current);
          action = 'read';
        } else if (current === expected) {
          if (field.kind === 'ITERATION') {
            const latest = this.graph.schema().fields.find(entry => entry.id === field.id);
            if (!latest || latest.kind !== 'ITERATION' || latest.iterations.get(next) !== field.iterations.get(next)) {
              throw new Error('Iteration changed since preview.');
            }
            target(latest, next);
          }
          this.graph.set(item, field, next);
          if (read().get(field.name) === next) action = 'updated';
        }
      } catch { /* The receipt identifies the field. A retry reads the board again. */ }
      this.fields[this.fields.indexOf(result)] = { ...result, current: observed, next: action === 'read' ? observed : result.next, action };
      if (action === 'failed') ok = false;
    }
    if (ok) this.pending.delete(step.id);
    return ok;
  }

  publish(): void {
    if (!this.summary || this.statusAction !== 'planned') return;
    const { status, body } = this.summary;
    if (this.graph.hasPost(body)) this.statusAction = 'unchanged';
    else {
      this.graph.post(status, body);
      this.statusAction = 'posted';
    }
  }
}
