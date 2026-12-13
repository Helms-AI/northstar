// Frontend GoF Facade + Observer state controller backed directly by the
// browser-native strict TypeScript core (lib/core/facade.mts).
// Zero duplicated DAG, validation, Memento, or Webhook Router logic.

import { RoadmapCoreFacade } from '../../../lib/core/facade.mts';
import {
  type GraphAnalysis,
  type RoadmapRegistry,
  type RoadmapStep,
  type StepHorizon,
  type StepTier,
} from '../../../lib/core/types.mts';
import type { IncomingWebhookRequest, WebhookRoutingDecision } from '../../../lib/core/webhook-router.mts';

export const REFERENCE_NORTHSTAR_REGISTRY: RoadmapRegistry = {
  schema_version: 1,
  repo: 'Helms-AI/northstar',
  last_run_at: '2026-12-11T01:30:00Z',
  last_analyzed_sha: '0.1.0',
  autonomy_mode: 'full-auto',
  north_stars: [
    {
      id: 'NS-1',
      title: 'Universal Wiki Trajectory & DAG Compass',
      outcome: 'Every repository shares identical /wiki/Trajectory and /wiki/Roadmap structures.',
    },
    {
      id: 'NS-2',
      title: 'Tri-Agent Autonomous Evolution',
      outcome: 'Antigravity, Claude Code, and Codex verify shipped work and debate future bets.',
    },
    {
      id: 'NS-3',
      title: 'Event-Driven Reactive Routing',
      outcome: 'GitHub Webhooks wake agents or run sub-second fast-path sync automatically.',
    },
  ],
  steps: [
    {
      id: 'rm-001',
      title: 'Browser-Native Core & DAG Engine',
      summary: 'Isomorphic strict TypeScript registry codec, DAG cycle detector, critical-path analyzer, and GoF/EIP orchestration.',
      rationale: 'Guarantees zero drift between CLI, MCP server, Cloudflare Worker webhook router, and browser UI.',
      north_stars: ['NS-1'],
      tier: 'critical',
      status: 'shipped',
      horizon: 'now',
      effort: 'M',
      impact: 'High',
      confidence: 'High',
      risk: 'Low',
      risk_note: '',
      tags: ['typescript', 'dag', 'eip'],
      depends_on: [],
      synergizes_with: ['rm-003'],
      superseded_by: null,
      exit_criteria: [
        'Zero Node.js host imports inside lib/core/*.mts',
        'Strict tsc --noEmit and Node 24 native test suite pass',
      ],
      revisit_trigger: null,
      human_pin: true,
      shipped_evidence: ['v0.1.0 initial core release'],
      github: { issue: null, pr: null, milestone: 'v0.1', discussion: null, project_item_id: null },
      consensus: {
        verdict: 'unanimous',
        claude: 'Isomorphic core eliminates duplicate logic across harnesses and browser.',
        codex: 'Verified strict erasableSyntaxOnly compatibility on Node 24.',
        antigravity: 'Enables direct live DAG inspection on northstar.helms.ai.',
      },
      updated_at: '2026-12-11',
    },
    {
      id: 'rm-002',
      title: 'Hybrid Tri-Agent Swarm Protocol',
      summary: '4-round Scatter-Gather & Cross-Critique across Antigravity, Claude Code, and Codex with agent-bus + CLI fallback.',
      rationale: 'Combines strategic architecture, code-grounded skepticism, and divergent brainstorming.',
      north_stars: ['NS-2'],
      tier: 'north-star',
      status: 'in-progress',
      horizon: 'now',
      effort: 'M',
      impact: 'Transformative',
      confidence: 'High',
      risk: 'Low',
      risk_note: '',
      tags: ['swarm', 'agent-bus', 'claude', 'codex'],
      depends_on: ['rm-001'],
      synergizes_with: ['rm-004'],
      superseded_by: null,
      exit_criteria: [
        'Round 1 independent generation + Round 2 resumed-session cross-critique',
        'Split disagreements surfaced cleanly as split-needs-human',
      ],
      revisit_trigger: null,
      human_pin: false,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: 'v0.1', discussion: null, project_item_id: null },
      consensus: {
        verdict: 'unanimous',
        claude: 'Session-resumed Round 2 prevents groupthink while preserving context.',
        codex: 'Read-only sandbox bounds Round 1/2 code auditing safely.',
        antigravity: 'Hybrid bus + CLI fallback works both interactively and in cron automations.',
      },
      updated_at: '2026-12-11',
    },
    {
      id: 'rm-003',
      title: 'Full-Auto Multi-Surface GitHub Sync',
      summary: 'Idempotent sync across Wiki, Labels, Milestones, Issues, Discussions (GraphQL), and Projects v2.',
      rationale: 'Turns human GitHub edits and Discussion reactions into zero-friction two-way steering.',
      north_stars: ['NS-1', 'NS-2'],
      tier: 'very-important',
      status: 'ready',
      horizon: 'next',
      effort: 'M',
      impact: 'High',
      confidence: 'High',
      risk: 'Medium',
      risk_note: 'GitHub Wikis require one initial page created in Web UI before git clone works.',
      tags: ['github', 'wiki', 'discussions', 'projects-v2'],
      depends_on: ['rm-001'],
      synergizes_with: ['rm-002'],
      superseded_by: null,
      exit_criteria: [
        'Human label edits automatically reconcile as human_pin: true',
        'Discussions 🚀 reactions promote maybe-later items idempotently',
      ],
      revisit_trigger: null,
      human_pin: false,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: 'v0.2', discussion: null, project_item_id: null },
      consensus: {
        verdict: 'unanimous',
        claude: 'Two-way steering via native GitHub surfaces eliminates manual YAML editing.',
        codex: 'Marker-based <!-- roadmap-id --> matching prevents duplicate issues.',
        antigravity: 'Supports full-auto, wiki-auto, and review autonomy modes.',
      },
      updated_at: '2026-12-11',
    },
    {
      id: 'rm-004',
      title: 'Cloudflare Worker Webhook Processor',
      summary: 'Web-Crypto HMAC-SHA256 webhook router dispatching GitHub events to agent-bus, Antigravity, or fast-path sync.',
      rationale: 'Eliminates polling latency and reacts instantly to Trajectory edits, human pins, and releases.',
      north_stars: ['NS-3'],
      tier: 'north-star',
      status: 'ready',
      horizon: 'next',
      effort: 'M',
      impact: 'Transformative',
      confidence: 'High',
      risk: 'Medium',
      risk_note: 'Ensure strict bot-actor filtering to prevent self-triggered webhook loops.',
      tags: ['webhooks', 'cloudflare-workers', 'eip'],
      depends_on: ['rm-002', 'rm-003'],
      synergizes_with: ['rm-005'],
      superseded_by: null,
      exit_criteria: [
        'Fail-closed HMAC-SHA256 verification via Web Crypto crypto.subtle',
        'Burst aggregator coalesces noisy PR merges cleanly',
      ],
      revisit_trigger: null,
      human_pin: false,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: 'v0.2', discussion: null, project_item_id: null },
      consensus: {
        verdict: 'split-needs-human',
        claude: 'Deploy one shared org-level Worker handling every ryanhelms repository.',
        codex: 'Keep per-repo secret isolation and strict repository allowlist.',
        antigravity: 'Use shared Worker with per-repo signing secret lookup in KV/Secrets.',
      },
      updated_at: '2026-12-11',
    },
    {
      id: 'rm-005',
      title: 'Portfolio Multi-Repo Meta-Roadmap',
      summary: 'Aggregate /wiki/Roadmap-Registry across all org repositories to surface cross-repo dependencies and shared triggers.',
      rationale: 'Compounds the standard wiki layout into an org-wide strategic radar.',
      north_stars: ['NS-1', 'NS-3'],
      tier: 'maybe-later',
      status: 'parked',
      horizon: 'later',
      effort: 'L',
      impact: 'High',
      confidence: 'Medium',
      risk: 'Medium',
      risk_note: 'Needs cross-repo read token scoping and caching.',
      tags: ['portfolio', 'meta-roadmap'],
      depends_on: ['rm-003'],
      synergizes_with: ['rm-004'],
      superseded_by: null,
      exit_criteria: [
        'Crawls >= 3 repositories sharing the Northstar wiki contract',
        'Renders cross-repo dependency edges and shared blockers',
      ],
      revisit_trigger: 'When >= 3 repositories adopt Northstar /wiki/Trajectory',
      human_pin: false,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: null, discussion: null, project_item_id: null },
      consensus: {
        verdict: 'majority',
        claude: 'Huge payoff once multiple plugins share Northstar wikis.',
        codex: 'Wait until single-repo sync has battle-tested edge cases.',
        antigravity: 'Ideal trigger-gated maybe-later bet.',
      },
      updated_at: '2026-12-11',
    },
    {
      id: 'rm-006',
      title: 'Autonomous Strategy Simulation Sandbox',
      summary: 'Counterfactual roadmap branching where Claude, Codex, and Antigravity simulate competing Horizon 3 bets.',
      rationale: 'Lets maintainers compare strategic trade-offs before committing engineering cycles.',
      north_stars: ['NS-2'],
      tier: 'moonshot',
      status: 'idea',
      horizon: 'someday',
      effort: 'XL',
      impact: 'Transformative',
      confidence: 'Low',
      risk: 'High',
      risk_note: 'Requires clear scoring rubric to avoid speculative fluff.',
      tags: ['moonshot', 'simulation'],
      depends_on: ['rm-004'],
      synergizes_with: ['rm-005'],
      superseded_by: null,
      exit_criteria: ['Generates side-by-side branching DAG comparisons with explicit risk/effort deltas'],
      revisit_trigger: 'After v0.3 webhook-driven swarms complete 10+ autonomous runs',
      human_pin: false,
      shipped_evidence: [],
      github: { issue: null, pr: null, milestone: null, discussion: null, project_item_id: null },
      consensus: {
        verdict: 'majority',
        claude: 'Compelling long-term differentiator for multi-agent planning.',
        codex: 'Keep strictly in moonshot incubator until core loops stabilize.',
        antigravity: 'Natural evolution of our GoF Memento snapshot tree.',
      },
      updated_at: '2026-12-11',
    },
  ],
};

export interface WebhookSamplePreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly request: IncomingWebhookRequest;
}

export const WEBHOOK_SAMPLE_PRESETS: readonly WebhookSamplePreset[] = [
  {
    id: 'trajectory-edited',
    label: 'Wiki Trajectory Edited',
    description: 'Human edits /wiki/Trajectory → wakes live agent-bus peers + full tri-agent swarm.',
    request: {
      event: 'gollum',
      deliveryId: 'sim-gollum-001',
      rawBody: '{}',
      payload: {
        repository: { full_name: 'Helms-AI/northstar' },
        sender: { login: 'ryanhelms', type: 'User' },
        pages: [{ page_name: 'Trajectory', title: 'Trajectory', action: 'edited' }],
      },
    },
  },
  {
    id: 'human-pin-label',
    label: 'Human Pins Issue Label',
    description: 'Human changes tier:maybe-later → tier:very-important → sub-second fast-path Wiki/DAG sync (zero LLM wait).',
    request: {
      event: 'issues',
      deliveryId: 'sim-label-002',
      rawBody: '{}',
      payload: {
        action: 'labeled',
        repository: { full_name: 'Helms-AI/northstar' },
        sender: { login: 'ryanhelms', type: 'User' },
        label: { name: 'tier:very-important' },
        issue: {
          number: 18,
          body: '<!-- roadmap-id: rm-005 -->\nPortfolio meta-roadmap',
          labels: [{ name: 'roadmap:step' }, { name: 'tier:very-important' }],
        },
      },
    },
  },
  {
    id: 'release-published',
    label: 'Release Published',
    description: 'New v0.2.0 tag published → post-release tri-agent horizon swarm + agent-bus broadcast.',
    request: {
      event: 'release',
      deliveryId: 'sim-release-003',
      rawBody: '{}',
      payload: {
        action: 'published',
        repository: { full_name: 'Helms-AI/northstar' },
        sender: { login: 'ryanhelms', type: 'User' },
        release: { tag_name: 'v0.2.0' },
      },
    },
  },
  {
    id: 'mention-command',
    label: '@northstar Mention',
    description: 'Comment "@northstar audit dependencies" → routes straight to Codex Reality Auditor.',
    request: {
      event: 'issue_comment',
      deliveryId: 'sim-mention-004',
      rawBody: '{}',
      payload: {
        action: 'created',
        repository: { full_name: 'Helms-AI/northstar' },
        sender: { login: 'ryanhelms', type: 'User' },
        issue: { number: 12, body: '<!-- roadmap-id: rm-004 -->' },
        comment: { body: '@northstar audit dependencies for Cloudflare Worker rollout' },
      },
    },
  },
  {
    id: 'bot-loop-blocked',
    label: 'Bot Echo (Anti-Loop Filter)',
    description: 'Bot-authored event → intercepted by EIP Message Filter to prevent infinite loops.',
    request: {
      event: 'issues',
      deliveryId: 'sim-bot-005',
      rawBody: '{}',
      payload: {
        action: 'labeled',
        repository: { full_name: 'Helms-AI/northstar' },
        sender: { login: 'github-actions[bot]', type: 'Bot' },
        label: { name: 'tier:critical' },
        issue: { number: 12, body: '<!-- roadmap-id: rm-004 -->' },
      },
    },
  },
];

export interface ExplorerState {
  readonly registry: RoadmapRegistry;
  readonly analysis: GraphAnalysis;
  readonly selectedStepId: string | null;
  readonly tierFilter: StepTier | 'all';
  readonly horizonFilter: StepHorizon | 'all';
  readonly historyDepth: number;
  readonly lastWebhookDecision: WebhookRoutingDecision | null;
}

/** Frontend GoF Facade over RoadmapCoreFacade with Memento undo & Observer events. */
export class RoadmapExplorerFacade {
  readonly core: RoadmapCoreFacade;
  #registry: RoadmapRegistry;
  #selectedStepId: string | null;
  #tierFilter: StepTier | 'all' = 'all';
  #horizonFilter: StepHorizon | 'all' = 'all';
  #lastWebhookDecision: WebhookRoutingDecision | null = null;
  #simCounter = 0;

  constructor(initial: RoadmapRegistry = REFERENCE_NORTHSTAR_REGISTRY) {
    this.core = new RoadmapCoreFacade();
    this.#registry = structuredClone(initial);
    this.core.history.capture(this.#registry, 'initial');
    this.#selectedStepId = this.#registry.steps[1]?.id ?? this.#registry.steps[0]?.id ?? null;
  }

  snapshot(): ExplorerState {
    return {
      registry: this.#registry,
      analysis: this.core.validate(this.#registry).analysis,
      selectedStepId: this.#selectedStepId,
      tierFilter: this.#tierFilter,
      horizonFilter: this.#horizonFilter,
      historyDepth: this.core.history.all().length,
      lastWebhookDecision: this.#lastWebhookDecision,
    };
  }

  selectStep(stepId: string | null): ExplorerState {
    this.#selectedStepId = stepId;
    this.core.bus.emit('explorer:step-selected', { stepId });
    return this.snapshot();
  }

  setFilters(tier: StepTier | 'all', horizon: StepHorizon | 'all'): ExplorerState {
    this.#tierFilter = tier;
    this.#horizonFilter = horizon;
    this.core.bus.emit('explorer:filter-changed', { tier, horizon });
    return this.snapshot();
  }

  toggleHumanPin(stepId: string): ExplorerState {
    const next = structuredClone(this.#registry);
    const step = next.steps.find((s) => s.id === stepId);
    if (step) {
      step.human_pin = !step.human_pin;
      this.#registry = next;
      this.core.history.capture(this.#registry, `pin:${stepId}`);
    }
    return this.snapshot();
  }

  promoteStep(stepId: string): ExplorerState {
    const next = structuredClone(this.#registry);
    const step = next.steps.find((s) => s.id === stepId);
    if (step) {
      step.tier = 'very-important';
      step.status = step.status === 'idea' || step.status === 'parked' ? 'proposed' : step.status;
      step.horizon = step.horizon === 'someday' || step.horizon === 'later' ? 'next' : step.horizon;
      step.human_pin = true;
      this.#registry = next;
      this.core.history.capture(this.#registry, `promote:${stepId}`);
    }
    return this.snapshot();
  }

  undo(): ExplorerState {
    const all = this.core.history.all();
    if (all.length > 1) {
      const target = all[all.length - 2];
      if (target) {
        const restored = this.core.history.restore(target.id);
        if (restored) this.#registry = restored;
      }
    }
    return this.snapshot();
  }

  async simulateWebhook(preset: WebhookSamplePreset): Promise<ExplorerState> {
    this.#simCounter += 1;
    const decision = await this.core.routeWebhook({
      ...preset.request,
      deliveryId: `${preset.request.deliveryId}-${this.#simCounter}`,
    });
    this.#lastWebhookDecision = decision;
    return this.snapshot();
  }

  selectedStep(): RoadmapStep | null {
    if (!this.#selectedStepId) return null;
    return this.#registry.steps.find((s) => s.id === this.#selectedStepId) ?? null;
  }
}
