import assert from 'node:assert/strict';
import type { GitHubProbe, ProbeResult } from '../lib/runtime/github-readiness.mts';

const choices = new Map([
  ['Tier', ['Critical', 'Moonshot', 'Very Important']],
  ['Horizon', ['Now', 'Next', 'Later']],
  ['Effort', ['M', 'L']],
  ['Priority', ['P0', 'P1']],
  ['Status', ['Todo', 'Ready', 'In Progress', 'Done']],
]);
const pageInfo = { hasNextPage: false };
const board = 'PVT_selected';
const reply = (node: object): ProbeResult => ({ ok: true, stderr: '', stdout: JSON.stringify({ data: { node } }) });

export class ProjectFixture {
  values = new Map<string, string>();
  writes: string[] = [];
  posts: string[] = [];
  fail = '';
  incomplete = false;
  disabled = false;
  duplicate = false;
  issueRepo = 'acme/demo';
  start = '2099-01-01';
  expireOnRecheck = false;
  private reads = 0;
  readonly probe: GitHubProbe = args => {
    const arg = (name: string): string => args.find(a => a.startsWith(name + '='))?.slice(name.length + 1) ?? '';
    const query = arg('query');
    if (query.includes('NorthstarBoard')) {
      if (this.expireOnRecheck && ++this.reads > 1) this.start = '2000-01-01';
      const fields = [...choices].map(([name, names]) => ({
        name, id: 'field-' + name, dataType: 'SINGLE_SELECT',
        options: [...names, ...(this.duplicate && name === 'Tier' ? ['CRITICAL'] : [])].map(option => ({ id: name + '-' + option, name: option })),
      }));
      return reply({ id: board, closed: false, viewerCanUpdate: true, public: false,
        fields: { pageInfo, nodes: [...fields,
          { name: 'Step ID', id: 'field-Step ID', dataType: 'TEXT' },
          ...['Start date', 'Target date'].map(name => ({ name, id: 'field-' + name, dataType: 'DATE' })),
          { name: 'Iteration', id: 'field-Iteration', dataType: 'ITERATION', configuration: {
            iterations: [{ id: 'i1', title: 'Cycle 1', duration: 14, startDate: this.start }],
          } },
        ] },
        workflows: { pageInfo, nodes: [{ id: 'auto', name: 'Item added to project', enabled: !this.disabled }] },
      });
    }
    if (query.includes('NorthstarItem')) {
      const nodes = [...this.values].map(([field, value]) => ({ field: { id: 'field-' + field }, [choices.has(field) ? 'optionId' : field === 'Iteration' ? 'iterationId' : field === 'Step ID' ? 'text' : 'date']: value }));
      return reply({ id: arg('item'), project: { id: board }, isArchived: false,
        content: { number: 42, repository: { nameWithOwner: this.issueRepo } },
        fieldValues: { nodes, pageInfo: { hasNextPage: this.incomplete } } });
    }
    if (query.includes('NorthstarSetField')) {
      const name = arg('field').slice(6);
      assert.equal(arg('board'), board);
      this.writes.push(name);
      if (this.fail === name) return { ok: false, stdout: '', stderr: 'failed' };
      this.values.set(name, arg('next'));
      return { ok: true, stderr: '', stdout: JSON.stringify({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: arg('item') } } } }) };
    }
    if (query.includes('NorthstarUpdates')) {
      return reply({ id: board, statusUpdates: { pageInfo, nodes: this.posts.map(body => ({ body })) } });
    }
    if (query.includes('NorthstarPost')) {
      this.posts.push(arg('body'));
      return { ok: true, stderr: '', stdout: JSON.stringify({ data: { createProjectV2StatusUpdate: { statusUpdate: { id: 'post' } } } }) };
    }
    return assert.fail('Unexpected project command ' + query);
  };
}
