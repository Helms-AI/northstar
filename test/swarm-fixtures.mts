import type { AgentRole, ProposalInput } from '../lib/core/types.mts';
import type { SpiInjectedProvider } from '../lib/runtime/spi-port.mts';

const fixtureRoles: readonly AgentRole[] = ['claude', 'codex', 'antigravity'];

export const fixtureProposal: ProposalInput = {
  id: 'NEW', action: 'add', title: 'Audit drift', summary: 'Verify status', rationale: 'Confirm the milestone.',
  agent_note: 'A milestone is missing.', status: 'proposed', tier: 'very-important', horizon: 'next',
  effort: 'S', impact: 'Medium', confidence: 'High', risk: 'Low', risk_note: '', tags: [], depends_on: [],
  synergizes_with: [], exit_criteria: ['Milestone verified'], shipped_evidence: [], revisit_trigger: null, north_stars: ['NS-1'],
};

export interface FixtureRequest {
  readonly prompt: string;
  readonly target: string;
  readonly sessionId?: string | null | undefined;
}

export interface FixtureReply {
  readonly target: string;
  readonly sessionId: string;
  readonly output: string;
  readonly model: string;
  readonly ok: true;
}

export function fixtureReply(request: FixtureRequest): FixtureReply {
  const { target, prompt, sessionId } = request;
  const match = /"run_id": "([^"]+)", "role": "([^"]+)"/.exec(prompt);
  if (!match?.[1] || !match[2]) throw new Error('Missing review correlation');
  const review = {
    run_id: match[1], role: match[2], analysis: 'Review the incomplete milestone.',
    ...(sessionId
      ? { votes: [{ id_or_title: 'p1', vote: 'ENDORSE', note: 'Supported by the log.', dependency_fixes: [] }] }
      : { proposals: [fixtureProposal], drift_notes: [], trajectory_proposals: [], questions_for_human: [] }),
  };
  return { ok: true, target, sessionId: 'session-' + target, model: 'model-' + target, output: JSON.stringify(review) };
}

export function swarmProvider(): SpiInjectedProvider {
  return {
    id: 'synthetic-agent', contractVersion: '0.1.0', features: ['list-targets', 'invoke-turn'],
    invoke(op, params) {
      if (op === 'list-targets') return { targets: fixtureRoles.map(id => ({ id, harness: id, status: 'ready' })) };
      if (op !== 'invoke-turn' || typeof params.prompt !== 'string' || typeof params.target !== 'string' ||
          params.readOnly !== true || (params.sessionId != null && typeof params.sessionId !== 'string')) {
        throw new Error('Invalid request');
      }
      return fixtureReply({ target: params.target, prompt: params.prompt, sessionId: params.sessionId });
    },
  };
}
