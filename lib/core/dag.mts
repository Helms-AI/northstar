// Browser-native DAG Analyzer & GoF Composite Tree (Portfolio -> Horizon -> Step).
// Computes topological sort, cycle detection, critical path, North Star scorecard,
// and Impact vs Effort quadrant points.

import {
  HORIZONS,
  normalizeStep,
  type BlockedStepDetail,
  type GraphAnalysis,
  type NorthStarScorecardRow,
  type QuadrantPoint,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type RoadmapStep,
  type StepEffort,
  type StepHorizon,
  type StepImpact,
  type StepTier,
} from './types.mts';

const TIER_WEIGHT: Record<StepTier, number> = {
  'north-star': 100,
  critical: 80,
  'very-important': 60,
  'nice-to-have': 40,
  moonshot: 25,
  'maybe-later': 15,
};

const EFFORT_SCORE: Record<StepEffort, number> = { XS: 1, S: 2, M: 3, L: 4, XL: 5 };
const IMPACT_SCORE: Record<StepImpact, number> = { Low: 1, Medium: 2, High: 3, Transformative: 4 };

/** GoF Composite component interface unifying Steps, Horizons, and Portfolios. */
export interface RoadmapComponent {
  readonly kind: 'step' | 'horizon' | 'portfolio';
  readonly id: string;
  readonly label: string;
  collectSteps(): readonly RoadmapStep[];
  shippedCount(): number;
  totalActiveCount(): number;
  progressPercent(): number;
}

/** GoF Composite Leaf representing a single RoadmapStep. */
export class StepLeaf implements RoadmapComponent {
  readonly kind = 'step' as const;
  readonly id: string;
  readonly label: string;
  readonly step: RoadmapStep;

  constructor(step: RoadmapStep) {
    this.step = step;
    this.id = step.id;
    this.label = step.title;
  }

  collectSteps(): readonly RoadmapStep[] {
    return [this.step];
  }

  shippedCount(): number {
    return this.step.status === 'shipped' ? 1 : 0;
  }

  totalActiveCount(): number {
    return this.step.status === 'superseded' ? 0 : 1;
  }

  progressPercent(): number {
    return this.step.status === 'shipped' ? 100 : 0;
  }
}

/** GoF Composite container grouping steps belonging to a single Horizon. */
export class HorizonComposite implements RoadmapComponent {
  readonly kind = 'horizon' as const;
  readonly id: StepHorizon;
  readonly label: string;
  readonly children: readonly StepLeaf[];

  constructor(horizon: StepHorizon, label: string, steps: readonly RoadmapStep[]) {
    this.id = horizon;
    this.label = label;
    this.children = steps.map((s) => new StepLeaf(s));
  }

  collectSteps(): readonly RoadmapStep[] {
    return this.children.flatMap((c) => c.collectSteps());
  }

  shippedCount(): number {
    return this.children.reduce((acc, c) => acc + c.shippedCount(), 0);
  }

  totalActiveCount(): number {
    return this.children.reduce((acc, c) => acc + c.totalActiveCount(), 0);
  }

  progressPercent(): number {
    const total = this.totalActiveCount();
    return total === 0 ? 0 : Math.round((this.shippedCount() / total) * 100);
  }
}

/** GoF Composite root aggregating Horizons across one or more repositories. */
export class PortfolioComposite implements RoadmapComponent {
  readonly kind = 'portfolio' as const;
  readonly id: string;
  readonly label: string;
  readonly horizons: readonly HorizonComposite[];

  constructor(repo: string, steps: readonly RoadmapStep[]) {
    this.id = repo;
    this.label = repo;
    const labels: Record<StepHorizon, string> = {
      now: 'Horizon: Now',
      next: 'Horizon: Next',
      later: 'Horizon: Later',
      someday: 'Horizon: Someday / Incubator',
    };
    this.horizons = HORIZONS.map(
      (h) => new HorizonComposite(h, labels[h], steps.filter((s) => s.horizon === h && s.status !== 'superseded')),
    );
  }

  collectSteps(): readonly RoadmapStep[] {
    return this.horizons.flatMap((h) => h.collectSteps());
  }

  shippedCount(): number {
    return this.horizons.reduce((acc, h) => acc + h.shippedCount(), 0);
  }

  totalActiveCount(): number {
    return this.horizons.reduce((acc, h) => acc + h.totalActiveCount(), 0);
  }

  progressPercent(): number {
    const total = this.totalActiveCount();
    return total === 0 ? 0 : Math.round((this.shippedCount() / total) * 100);
  }
}

export function buildRoadmapComposite(registry: RoadmapRegistry | RoadmapRegistryInput): PortfolioComposite {
  const steps = (registry.steps ?? []).map((s) => normalizeStep(s));
  return new PortfolioComposite(registry.repo ?? 'owner/repo', steps);
}

export function findCycles(
  steps: readonly { readonly id?: string; readonly depends_on?: readonly string[] }[],
  byId: ReadonlyMap<string, { readonly id?: string; readonly depends_on?: readonly string[] }>,
): string[][] {
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenSig = new Set<string>();

  function dfs(id: string): void {
    color.set(id, 1);
    stack.push(id);
    const step = byId.get(id);
    for (const dep of step?.depends_on ?? []) {
      if (!byId.has(dep)) continue;
      const state = color.get(dep) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(dep);
        const path = [...stack.slice(idx), dep];
        const sig = [...path].sort().join('|');
        if (!seenSig.has(sig)) {
          seenSig.add(sig);
          cycles.push(path);
        }
      } else if (state === 0) {
        dfs(dep);
      }
    }
    stack.pop();
    color.set(id, 2);
  }

  for (const step of steps) {
    if (step.id && byId.has(step.id) && (color.get(step.id) ?? 0) === 0) {
      dfs(step.id);
    }
  }
  return cycles;
}

export function analyzeGraph(registry: RoadmapRegistry | RoadmapRegistryInput | null | undefined): GraphAnalysis {
  const steps = (registry?.steps ?? []).map((s) => normalizeStep(s));
  const byId = new Map<string, RoadmapStep>(steps.map((s) => [s.id, s]));
  const dependents = new Map<string, string[]>(steps.map((s) => [s.id, []]));

  for (const step of steps) {
    for (const dep of step.depends_on) {
      const list = dependents.get(dep);
      if (list) list.push(step.id);
    }
  }

  const inDegree = new Map<string, number>(
    steps.map((s) => [s.id, s.depends_on.filter((d) => byId.has(d)).length]),
  );
  const queue: string[] = [];
  for (const step of steps) {
    if (inDegree.get(step.id) === 0) queue.push(step.id);
  }
  queue.sort();

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id) break;
    topoOrder.push(id);
    for (const child of dependents.get(id) ?? []) {
      const next = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, next);
      if (next === 0) {
        queue.push(child);
        queue.sort();
      }
    }
  }

  const unblocked: string[] = [];
  const blockedDetails: BlockedStepDetail[] = [];
  for (const step of steps) {
    if (step.status === 'shipped' || step.status === 'superseded') continue;
    const unmet = step.depends_on.filter((depId) => {
      const dep = byId.get(depId);
      return Boolean(dep && dep.status !== 'shipped');
    });
    if (unmet.length === 0 && (step.status === 'ready' || step.status === 'proposed')) {
      unblocked.push(step.id);
    }
    if (unmet.length > 0 || step.status === 'blocked') {
      blockedDetails.push({ id: step.id, title: step.title, waiting_on: unmet, status: step.status });
    }
  }

  interface ChainResult {
    readonly weight: number;
    readonly path: string[];
  }
  const memo = new Map<string, ChainResult>();
  function bestChainTo(id: string, visiting = new Set<string>()): ChainResult {
    const cached = memo.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return { weight: 0, path: [] };
    const step = byId.get(id);
    if (!step || step.status === 'shipped' || step.status === 'superseded') {
      const zero: ChainResult = { weight: 0, path: [] };
      memo.set(id, zero);
      return zero;
    }
    visiting.add(id);
    const selfWeight = EFFORT_SCORE[step.effort] * 10 + TIER_WEIGHT[step.tier];
    let bestUpstream: ChainResult = { weight: 0, path: [] };
    for (const dep of step.depends_on) {
      const candidate = bestChainTo(dep, visiting);
      if (candidate.weight > bestUpstream.weight) {
        bestUpstream = candidate;
      }
    }
    visiting.delete(id);
    const res: ChainResult = {
      weight: bestUpstream.weight + selfWeight,
      path: [...bestUpstream.path, id],
    };
    memo.set(id, res);
    return res;
  }

  let criticalPath: string[] = [];
  let maxWeight = 0;
  for (const step of steps) {
    if (step.status === 'shipped' || step.status === 'superseded') continue;
    if (step.tier === 'maybe-later' || step.tier === 'moonshot') continue;
    const chain = bestChainTo(step.id);
    if (chain.weight > maxWeight) {
      maxWeight = chain.weight;
      criticalPath = chain.path;
    }
  }

  const criticalEdges: string[] = [];
  for (let i = 0; i < criticalPath.length - 1; i += 1) {
    const from = criticalPath[i];
    const to = criticalPath[i + 1];
    if (from && to) criticalEdges.push(`${from}->${to}`);
  }

  interface MutableScoreRow {
    id: string;
    title: string;
    total: number;
    shipped: number;
    in_progress: number;
    ready: number;
    blocked: number;
    steps: string[];
  }
  const nsMap = new Map<string, MutableScoreRow>();
  for (const ns of registry?.north_stars ?? []) {
    if (ns?.id) {
      nsMap.set(ns.id, {
        id: ns.id,
        title: ns.title || ns.id,
        total: 0,
        shipped: 0,
        in_progress: 0,
        ready: 0,
        blocked: 0,
        steps: [],
      });
    }
  }

  for (const step of steps) {
    if (step.status === 'superseded') continue;
    for (const nsId of step.north_stars) {
      let entry = nsMap.get(nsId);
      if (!entry) {
        entry = {
          id: nsId,
          title: nsId,
          total: 0,
          shipped: 0,
          in_progress: 0,
          ready: 0,
          blocked: 0,
          steps: [],
        };
        nsMap.set(nsId, entry);
      }
      entry.total += 1;
      entry.steps.push(step.id);
      if (step.status === 'shipped') entry.shipped += 1;
      else if (step.status === 'in-progress') entry.in_progress += 1;
      else if (step.status === 'ready') entry.ready += 1;
      else if (step.status === 'blocked') entry.blocked += 1;
    }
  }

  const scorecard: NorthStarScorecardRow[] = [...nsMap.values()]
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
    .map((entry) => {
      const percent = entry.total === 0 ? 0 : Math.round((entry.shipped / entry.total) * 100);
      let health: NorthStarScorecardRow['health'] = 'On Track';
      if (entry.total === 0) health = 'Unmapped';
      else if (entry.shipped === entry.total) health = 'Achieved';
      else if (entry.blocked > 0 && entry.in_progress === 0 && entry.ready === 0) health = 'Blocked';
      else if (entry.blocked > entry.ready + entry.in_progress) health = 'At Risk';
      return { ...entry, percent, health };
    });

  const quadrantPoints: QuadrantPoint[] = steps
    .filter((s) => s.status !== 'shipped' && s.status !== 'superseded')
    .map((s) => {
      const eff = EFFORT_SCORE[s.effort];
      const imp = IMPACT_SCORE[s.impact];
      const x = Number(((eff - 0.5) / 5).toFixed(2));
      const y = Number(((imp - 0.5) / 4).toFixed(2));
      return { id: s.id, title: s.title, tier: s.tier, x, y };
    });

  const splits = steps
    .filter((s) => s.consensus.verdict === 'split-needs-human' && s.status !== 'shipped' && s.status !== 'superseded')
    .map((s) => ({ id: s.id, title: s.title, consensus: s.consensus }));

  const deferredWithTriggers = steps
    .filter(
      (s) =>
        (s.tier === 'maybe-later' || s.tier === 'moonshot' || s.status === 'parked') &&
        s.status !== 'shipped' &&
        s.status !== 'superseded',
    )
    .map((s) => ({
      id: s.id,
      title: s.title,
      tier: s.tier,
      status: s.status,
      revisit_trigger: s.revisit_trigger,
    }));

  return {
    topoOrder,
    dependents: Object.fromEntries([...dependents.entries()]),
    unblocked,
    blockedDetails,
    criticalPath,
    criticalEdges,
    scorecard,
    quadrantPoints,
    splits,
    deferredWithTriggers,
    counts: {
      total: steps.length,
      shipped: steps.filter((s) => s.status === 'shipped').length,
      in_progress: steps.filter((s) => s.status === 'in-progress').length,
      ready: steps.filter((s) => s.status === 'ready').length,
      blocked: steps.filter((s) => s.status === 'blocked').length,
      proposed: steps.filter((s) => s.status === 'proposed').length,
      ideas: steps.filter((s) => s.status === 'idea' || s.tier === 'maybe-later' || s.tier === 'moonshot').length,
      human_pinned: steps.filter((s) => s.human_pin).length,
    },
  };
}
