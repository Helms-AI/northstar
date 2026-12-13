// GoF Strategy + Fixed Factory Registry for deterministic Markdown, Mermaid,
// GitHub Issue/Discussion, and Antigravity /swarm statement rendering.
// 100% browser-native strict TypeScript — zero Node.js imports.

import { analyzeGraph } from './dag.mts';
import {
  CORE_VERSION,
  DEFAULT_AUTONOMY_MODE,
  DEFAULT_PEER_MODE,
  DEFAULT_PROMOTE_TIERS,
  HORIZONS,
  normalizeStep,
  pageLink,
  type PageLinkStyle,
  type AutonomyMode,
  type GraphAnalysis,
  type MergeDelta,
  type NorthStarObjective,
  type PeerMode,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
  type RoadmapStep,
  type RoadmapStepInput,
  type StepHorizon,
  type StepStatus,
  type StepTier,
} from './types.mts';

const SIDEBAR_BEGIN = '<!-- northstar:begin -->';
const SIDEBAR_END = '<!-- northstar:end -->';

function escapeMermaidLabel(text: string, maxLen = 46): string {
  const clean = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .replace(/[[\]{}()<>]/g, '')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function mermaidNodeId(stepId: string): string {
  return stepId.replace(/[^A-Za-z0-9_]/g, '_');
}

function tierBadge(tier: StepTier): string {
  const labels: Record<StepTier, string> = {
    'north-star': '`★ north-star`',
    critical: '`! critical`',
    'very-important': '`▲ very-important`',
    'nice-to-have': '`● nice-to-have`',
    'maybe-later': '`◌ maybe-later`',
    moonshot: '`✦ moonshot`',
  };
  return labels[tier];
}

function statusBadge(status: StepStatus): string {
  const labels: Record<StepStatus, string> = {
    shipped: '`✓ shipped`',
    'in-progress': '`▶ in-progress`',
    ready: '`◎ ready`',
    proposed: '`◇ proposed`',
    blocked: '`✕ blocked`',
    parked: '`⏸ parked`',
    idea: '`💡 idea`',
    superseded: '`↷ superseded`',
  };
  return labels[status];
}

function nodeCssClass(step: RoadmapStep): string {
  if (step.status === 'shipped') return 'shipped';
  if (step.tier === 'north-star') return 'northStar';
  if (step.status === 'in-progress') return 'inProgress';
  if (step.status === 'blocked') return 'blocked';
  if (step.status === 'ready') return 'ready';
  if (step.tier === 'maybe-later' || step.status === 'parked') return 'maybeLater';
  if (step.tier === 'moonshot' || step.status === 'idea') return 'moonshot';
  return 'proposed';
}

/** GoF Strategy interface for all deterministic artifact renderers. */
export interface ArtifactRendererStrategy<TInput> {
  readonly kind: string;
  render(input: TInput): string;
}

export interface RoadmapRenderInput {
  readonly links?: PageLinkStyle | undefined;
  readonly registry: RoadmapRegistry | RoadmapRegistryInput;
  readonly analysis?: GraphAnalysis | undefined;
  readonly delta?: Partial<MergeDelta> | undefined;
  readonly driftNotes?: readonly string[] | undefined;
  readonly runMeta?: { readonly transport?: string | undefined; readonly focus?: string | undefined; readonly notes?: string | undefined } | undefined;
}

export interface IdeasRenderInput {
  readonly links?: PageLinkStyle | undefined;
  readonly registry: RoadmapRegistry | RoadmapRegistryInput;
  readonly debates?: readonly { readonly topic: string; readonly summary: string }[] | undefined;
  readonly trajectoryProposals?: readonly string[] | undefined;
  readonly questions?: readonly string[] | undefined;
}

export interface TrajectoryTemplateInput {
  readonly links?: PageLinkStyle | undefined;
  readonly repo?: string | undefined;
  readonly vision?: string | undefined;
  readonly northStars?: readonly NorthStarObjective[] | undefined;
  readonly nonGoals?: readonly string[] | undefined;
  readonly horizons?: Partial<Record<'now' | 'next' | 'later', string>> | undefined;
  readonly triggers?: readonly string[] | undefined;
  readonly appetite?: 'conservative' | 'balanced' | 'ambitious' | undefined;
}

export interface SwarmStatementInput {
  readonly repo?: string | undefined;
  readonly autonomyMode?: AutonomyMode | undefined;
  readonly peerMode?: PeerMode | undefined;
  readonly focusPrompt?: string | undefined;
  readonly promoteTiers?: readonly StepTier[] | undefined;
  readonly useDiscussions?: boolean | undefined;
  readonly projectNumber?: string | undefined;
}

export class SidebarRendererStrategy implements ArtifactRendererStrategy<string | undefined> {
  readonly kind = 'sidebar' as const;

  render(existingContent = '', links?: PageLinkStyle): string {
    const managed = [
      SIDEBAR_BEGIN,
      '### Northstar Compass',
      `- [Trajectory (North Star)](${pageLink('trajectory', links)})`,
      `- [Living Roadmap](${pageLink('roadmap', links)})`,
      `- [Idea Bank & Debates](${pageLink('ideas', links)})`,
      `- [Roadmap Registry (SSOT)](${pageLink('registry', links)})`,
      `- [Swarm Run Log](${pageLink('log', links)})`,
      SIDEBAR_END,
    ].join('\n');

    const trimmed = existingContent.trim();
    if (!trimmed) return `${managed}\n`;

    const startIdx = trimmed.indexOf(SIDEBAR_BEGIN);
    const endIdx = trimmed.indexOf(SIDEBAR_END);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = trimmed.slice(0, startIdx).trimEnd();
      const after = trimmed.slice(endIdx + SIDEBAR_END.length).trimStart();
      return `${[before, managed, after].filter(Boolean).join('\n\n')}\n`;
    }
    return `${trimmed}\n\n${managed}\n`;
  }
}

export class TrajectoryTemplateRendererStrategy implements ArtifactRendererStrategy<TrajectoryTemplateInput | undefined> {
  readonly kind = 'trajectory' as const;

  render(input: TrajectoryTemplateInput = {}): string {
    const repo = input.repo ?? 'owner/repo';
    const ns = input.northStars ?? [];
    const nsLines =
      ns.length > 0
        ? ns.map((item, i) => `- **${item.id || `NS-${i + 1}`} — ${item.title}:** ${item.outcome ?? 'Define observable success criteria.'}`)
        : [
            '- **NS-1 — Core Reliability & Excellence:** Define the primary observable outcome that makes this repository indispensable.',
            '- **NS-2 — Seamless Developer Experience:** Define how users adopt, operate, and extend this repository with minimal friction.',
            '- **NS-3 — Sustainable Ecosystem Leverage:** Define the compounding architectural or integration milestone for the next phase.',
          ];

    const ngLines =
      (input.nonGoals?.length ?? 0) > 0
        ? input.nonGoals!.map((ng) => `- ${ng}`)
        : [
            '- Do NOT drift into unrelated problem domains outside this repository’s core boundary.',
            '- Preserve existing architectural invariants, security guarantees, and backwards compatibility.',
          ];

    const trigLines =
      (input.triggers?.length ?? 0) > 0
        ? input.triggers!.map((t) => `- ${t}`)
        : [
            '- When foundational `horizon:now` milestones ship -> unlock `horizon:next` automation and ecosystem bets.',
            '- When user feedback repeats a deferred `maybe-later` theme twice -> promote it to `very-important`.',
          ];

    return [
      `# Repository Trajectory — \`${repo}\``,
      '',
      `> **Human-owned North Star document.** Swarms may propose edits via [Idea Bank & Debates](${pageLink('ideas', input.links)}) or GitHub Discussions.`,
      '',
      '## Ultimate Vision',
      '',
      input.vision || `Describe the ultimate end state \`${repo}\` is working toward and why it matters.`,
      '',
      '## North Star Objectives (Prime Directives)',
      '',
      ...nsLines,
      '',
      '## Non-Goals & Guardrails (Explicitly Out of Scope)',
      '',
      ...ngLines,
      '',
      '## Target Horizons',
      '',
      `- **Now (0–4 weeks):** ${input.horizons?.now ?? 'Ship foundational capabilities and close highest-leverage gaps.'}`,
      `- **Next (1–3 months):** ${input.horizons?.next ?? 'Expand workflows, ergonomics, and deeper integrations.'}`,
      `- **Later (3–12 months):** ${input.horizons?.later ?? 'Unlock ecosystem-scale capabilities and bold North Star bets.'}`,
      '',
      '## Decision Triggers (When to Pivot or Resurface Deferred Bets)',
      '',
      ...trigLines,
      '',
      '## Steering Notes for the Swarm',
      '',
      `- **Brainstorming appetite:** \`${input.appetite ?? 'balanced'}\` (\`conservative\` | \`balanced\` | \`ambitious\`)`,
      '- **Areas where bold brainstorming is welcome:** developer ergonomics, automation, observability, ecosystem integrations',
      '- **Areas currently frozen:** breaking public API changes without an approved RFC',
      '',
    ].join('\n');
  }
}

export class MermaidDagRendererStrategy implements ArtifactRendererStrategy<{ readonly registry: RoadmapRegistry | RoadmapRegistryInput; readonly analysis: GraphAnalysis }> {
  readonly kind = 'mermaid-dag' as const;

  render({ registry, analysis }: { readonly registry: RoadmapRegistry | RoadmapRegistryInput; readonly analysis: GraphAnalysis }): string {
    const steps = (registry.steps ?? []).map((s) => normalizeStep(s)).filter((s) => s.status !== 'superseded');
    const activeSteps = steps.filter((s) => s.status !== 'idea' || s.tier === 'north-star');
    const byId = new Map(activeSteps.map((s) => [s.id, s]));
    const criticalEdges = new Set(analysis.criticalEdges);

    const lines: string[] = [
      '```mermaid',
      'flowchart LR',
      '    classDef northStar fill:#FEF3C7,stroke:#D97706,stroke-width:3px,color:#78350F',
      '    classDef shipped fill:#DCFCE7,stroke:#16A34A,stroke-width:2px,color:#14532D',
      '    classDef inProgress fill:#DBEAFE,stroke:#2563EB,stroke-width:2px,color:#1E3A8A',
      '    classDef ready fill:#E0F2FE,stroke:#0284C7,stroke-width:2px,color:#0C4A6E',
      '    classDef blocked fill:#FEE2E2,stroke:#DC2626,stroke-width:2px,color:#7F1D1D',
      '    classDef proposed fill:#F1F5F9,stroke:#64748B,stroke-width:1.5px,color:#1E293B',
      '    classDef maybeLater fill:#F3E8FF,stroke:#9333EA,stroke-dasharray: 5 5,color:#581C87',
      '    classDef moonshot fill:#FFEDD5,stroke:#EA580C,stroke-dasharray: 4 4,color:#7C2D12',
      '',
    ];

    const horizonTitles: Record<StepHorizon, string> = {
      now: 'Horizon: Now',
      next: 'Horizon: Next',
      later: 'Horizon: Later',
      someday: 'Horizon: Someday / Incubator',
    };

    for (const h of HORIZONS) {
      const group = activeSteps.filter((s) => s.horizon === h);
      if (group.length === 0) continue;
      lines.push(`    subgraph H_${h.toUpperCase()}["${horizonTitles[h]}"]`);
      for (const step of group) {
        const nid = mermaidNodeId(step.id);
        const label = `${step.id}: ${escapeMermaidLabel(step.title)} (${step.status})`;
        const css = nodeCssClass(step);
        if (step.tier === 'north-star') {
          lines.push(`        ${nid}(["${label}"]):::${css}`);
        } else {
          lines.push(`        ${nid}["${label}"]:::${css}`);
        }
      }
      lines.push('    end', '');
    }

    if (analysis.scorecard.length > 0) {
      lines.push('    subgraph NORTH_STARS["North Star Objectives"]');
      for (const ns of analysis.scorecard) {
        const nid = mermaidNodeId(ns.id);
        const label = `${ns.id}: ${escapeMermaidLabel(ns.title, 40)} (${ns.percent}%)`;
        lines.push(`        ${nid}(["${label}"]):::northStar`);
      }
      lines.push('    end', '');
    }

    for (const step of activeSteps) {
      const to = mermaidNodeId(step.id);
      for (const dep of step.depends_on) {
        if (!byId.has(dep)) continue;
        const from = mermaidNodeId(dep);
        const arrow = criticalEdges.has(`${dep}->${step.id}`) ? '==>' : '-->';
        lines.push(`    ${from} ${arrow} ${to}`);
      }
      for (const syn of step.synergizes_with) {
        if (!byId.has(syn)) continue;
        if (step.id < syn) {
          lines.push(`    ${mermaidNodeId(step.id)} -.-> ${mermaidNodeId(syn)}`);
        }
      }
    }

    const hasDownstream = new Set<string>();
    for (const step of activeSteps) {
      for (const dep of step.depends_on) {
        if (byId.has(dep)) hasDownstream.add(dep);
      }
    }
    const nsIds = new Set(analysis.scorecard.map((n) => n.id));
    for (const step of activeSteps) {
      if (step.tier === 'maybe-later' || step.tier === 'moonshot') continue;
      if (!hasDownstream.has(step.id) || step.tier === 'north-star') {
        for (const nsId of step.north_stars) {
          if (!nsIds.has(nsId)) continue;
          const arrow = analysis.criticalPath.includes(step.id) ? '==>' : '-.->';
          lines.push(`    ${mermaidNodeId(step.id)} ${arrow} ${mermaidNodeId(nsId)}`);
        }
      }
    }

    const repo = registry.repo ?? 'owner/repo';
    if (repo !== 'owner/repo') {
      for (const step of activeSteps) {
        if (step.github.issue) {
          lines.push(`    click ${mermaidNodeId(step.id)} "https://github.com/${repo}/issues/${step.github.issue}" "Open Issue #${step.github.issue}"`);
        }
      }
    }

    lines.push('```');
    return lines.join('\n');
  }
}

export class QuadrantMatrixRendererStrategy implements ArtifactRendererStrategy<GraphAnalysis> {
  readonly kind = 'quadrant-matrix' as const;

  render(analysis: GraphAnalysis): string {
    const points = analysis.quadrantPoints.slice(0, 20);
    if (points.length === 0) return '_No active unshipped steps to plot yet._';
    const lines: string[] = [
      '```mermaid',
      'quadrantChart',
      '    title Impact vs Effort Matrix (Active & Deferred Steps)',
      '    x-axis Low Effort --> High Effort',
      '    y-axis Low Impact --> High Impact',
      '    quadrant-1 North Star Bets',
      '    quadrant-2 Quick Wins',
      '    quadrant-3 Fill-Ins / Maybe Later',
      '    quadrant-4 Reconsider / Break Down',
    ];
    for (const pt of points) {
      const label = escapeMermaidLabel(`${pt.id} ${pt.title}`, 28).replace(/:/g, ' ');
      lines.push(`    "${label}": [${pt.x}, ${pt.y}]`);
    }
    lines.push('```');
    return lines.join('\n');
  }
}

function renderGitHubLinks(step: RoadmapStep, repo: string): string {
  const parts: string[] = [];
  if (step.github.issue) parts.push(`[#${step.github.issue}](https://github.com/${repo}/issues/${step.github.issue})`);
  if (step.github.pr) parts.push(`[PR #${step.github.pr}](https://github.com/${repo}/pull/${step.github.pr})`);
  if (step.github.discussion) parts.push(`[Disc #${step.github.discussion}](https://github.com/${repo}/discussions/${step.github.discussion})`);
  if (step.github.milestone) parts.push(`Milestone: \`${step.github.milestone}\``);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

export class RoadmapMarkdownRendererStrategy implements ArtifactRendererStrategy<RoadmapRenderInput> {
  readonly kind = 'roadmap-markdown' as const;
  readonly #dagRenderer = new MermaidDagRendererStrategy();
  readonly #quadrantRenderer = new QuadrantMatrixRendererStrategy();

  render(input: RoadmapRenderInput): string {
    const registry = input.registry;
    const analysis = input.analysis ?? analyzeGraph(registry);
    const steps = (registry.steps ?? []).map((s) => normalizeStep(s));
    const repo = registry.repo ?? 'owner/repo';
    const delta = input.delta ?? {};
    const driftNotes = input.driftNotes ?? [];
    const runMeta = input.runMeta ?? {};

    const lines: string[] = [
      `# Living Roadmap — \`${repo}\``,
      '',
      `> Generated deterministically by **Northstar v${CORE_VERSION}** from [Trajectory](${pageLink('trajectory', input.links)}) and [Roadmap-Registry](${pageLink('registry', input.links)}).`,
      `> **Last run:** \`${registry.last_run_at ?? new Date().toISOString()}\` · **Analyzed SHA:** \`${registry.last_analyzed_sha ?? 'uninitialized'}\` · **Autonomy:** \`${registry.autonomy_mode ?? DEFAULT_AUTONOMY_MODE}\`${runMeta.transport ? ` · **Peers:** \`${runMeta.transport}\`` : ''}`,
      '',
      '## North Star Scorecard',
      '',
    ];

    if (analysis.scorecard.length === 0) {
      lines.push(`_Define North Star objectives in [Trajectory](${pageLink('trajectory', input.links)}) to populate the scorecard._`, '');
    } else {
      lines.push('| North Star | Objective | Progress | Shipped / Total | Active | Blocked | Health |');
      lines.push('| :--- | :--- | :---: | :---: | :---: | :---: | :---: |');
      for (const ns of analysis.scorecard) {
        lines.push(`| **${ns.id}** | ${ns.title} | **${ns.percent}%** | ${ns.shipped}/${ns.total} | ${ns.in_progress + ns.ready} | ${ns.blocked} | \`${ns.health}\` |`);
      }
      lines.push('');
    }

    lines.push('## Summary & Delta Since Last Run', '');
    lines.push(
      `- **Totals:** ${analysis.counts.total} steps — ${analysis.counts.shipped} shipped, ${analysis.counts.in_progress} in-progress, ${analysis.counts.ready} ready, ${analysis.counts.blocked} blocked, ${analysis.counts.proposed} proposed, ${analysis.counts.ideas} incubator/deferred, ${analysis.counts.human_pinned} human-pinned.`,
    );
    if (analysis.criticalPath.length > 0) {
      lines.push(`- **Critical Path:** ${analysis.criticalPath.map((id) => `\`${id}\``).join(' → ')}`);
    }
    if (analysis.unblocked.length > 0) {
      lines.push(`- **Ready / Unblocked Now:** ${analysis.unblocked.map((id) => `\`${id}\``).join(', ')}`);
    }
    if (delta.shipped && delta.shipped.length > 0) {
      lines.push(`- **Newly Verified Shipped:** ${delta.shipped.map((id) => `\`${id}\``).join(', ')}`);
    }
    if (delta.added && delta.added.length > 0) {
      lines.push(`- **Newly Added Steps:** ${delta.added.map((id) => `\`${id}\``).join(', ')}`);
    }
    if (delta.resurfaced && delta.resurfaced.length > 0) {
      lines.push(`- **Resurfaced from \`maybe-later\`:** ${delta.resurfaced.map((id) => `\`${id}\``).join(', ')}`);
    }
    if (driftNotes.length > 0) {
      lines.push('', '### Trajectory Drift Check', '');
      for (const note of driftNotes) lines.push(`- ${note}`);
    }
    if (analysis.splits.length > 0) {
      lines.push('', '### Decisions Needed From Human (Tri-Agent Splits)', '');
      for (const s of analysis.splits) {
        lines.push(`- **\`${s.id}\` ${s.title}** — Claude: _${s.consensus.claude || 'n/a'}_ | Codex: _${s.consensus.codex || 'n/a'}_ | Antigravity: _${s.consensus.antigravity || 'n/a'}_`);
      }
    }
    lines.push('');

    lines.push('## Master Dependency Graph', '');
    lines.push('Thick arrows (`==>`) trace the active **Critical Path**; solid arrows (`-->`) are hard prerequisites; dashed arrows (`-.->`) mark synergies. Click linked nodes to open their GitHub Issue.', '');
    lines.push(this.#dagRenderer.render({ registry, analysis }), '');

    lines.push('## Impact vs. Effort Matrix', '');
    lines.push(this.#quadrantRenderer.render(analysis), '');

    lines.push('## Roadmap Catalog by Horizon', '');
    const horizonLabels: Record<StepHorizon, string> = {
      now: 'Horizon: Now (Active Focus)',
      next: 'Horizon: Next',
      later: 'Horizon: Later',
      someday: 'Horizon: Someday / Incubator',
    };

    for (const h of HORIZONS) {
      const group = steps.filter((s) => s.horizon === h && s.status !== 'superseded');
      if (group.length === 0) continue;
      lines.push(`### ${horizonLabels[h]}`, '');
      lines.push('| ID | Step | Tier | Status | Effort / Impact | Risk | Depends On | GitHub | Pin |');
      lines.push('| :--- | :--- | :--- | :--- | :---: | :---: | :--- | :--- | :---: |');
      for (const s of group) {
        const deps = s.depends_on.length > 0 ? s.depends_on.map((d) => `\`${d}\``).join(', ') : '—';
        lines.push(
          `| \`${s.id}\` | **${s.title}** | ${tierBadge(s.tier)} | ${statusBadge(s.status)} | \`${s.effort}\` / \`${s.impact}\` | \`${s.risk}\` | ${deps} | ${renderGitHubLinks(s, repo)} | ${s.human_pin ? '📌' : '—'} |`,
        );
      }
      lines.push('');

      for (const s of group) {
        lines.push('<details>');
        lines.push(`<summary><strong><code>${s.id}</code> — ${s.title}</strong> (${s.tier} · ${s.status} · consensus: <code>${s.consensus.verdict}</code>)</summary>`, '');
        if (s.summary) lines.push(s.summary, '');
        if (s.rationale) lines.push(`- **North Star Alignment (${s.north_stars.join(', ') || 'unmapped'}):** ${s.rationale}`);
        lines.push(`- **Confidence:** \`${s.confidence}\` · **Risk:** \`${s.risk}\`${s.risk_note ? ` — ${s.risk_note}` : ''}`);
        if (s.tags.length > 0) lines.push(`- **Tags:** ${s.tags.map((t) => `\`${t}\``).join(', ')}`);
        if (s.synergizes_with.length > 0) lines.push(`- **Synergizes With:** ${s.synergizes_with.map((x) => `\`${x}\``).join(', ')}`);
        if (s.revisit_trigger) lines.push(`- **Revisit Trigger:** ${s.revisit_trigger}`);
        if (s.exit_criteria.length > 0) {
          lines.push('- **Exit Criteria:**');
          for (const c of s.exit_criteria) {
            lines.push(`  - [${s.status === 'shipped' ? 'x' : ' '}] ${c}`);
          }
        }
        if (s.shipped_evidence.length > 0) lines.push(`- **Shipped Evidence:** ${s.shipped_evidence.join('; ')}`);
        lines.push('- **Tri-Agent Consensus:**');
        lines.push(`  - **Claude (Strategist):** ${s.consensus.claude || '_No comment_'}`);
        lines.push(`  - **Codex (Auditor):** ${s.consensus.codex || '_No comment_'}`);
        lines.push(`  - **Antigravity (Explorer):** ${s.consensus.antigravity || '_No comment_'}`);
        lines.push('', '</details>', '');
      }
    }

    lines.push('## Risk & Blocker Radar', '');
    const highRisk = steps.filter((s) => s.risk === 'High' && s.status !== 'shipped' && s.status !== 'superseded');
    if (analysis.blockedDetails.length === 0 && highRisk.length === 0) {
      lines.push('_No active blockers or high-risk steps flagged._', '');
    } else {
      if (analysis.blockedDetails.length > 0) {
        lines.push('### Blocked Steps', '');
        for (const b of analysis.blockedDetails) {
          const waitStr = b.waiting_on.length > 0 ? `waiting on ${b.waiting_on.map((d) => `\`${d}\``).join(', ')}` : 'external / human decision';
          lines.push(`- \`${b.id}\` **${b.title}** — ${waitStr}`);
        }
        lines.push('');
      }
      if (highRisk.length > 0) {
        lines.push('### High-Risk Steps', '');
        for (const r of highRisk) {
          lines.push(`- \`${r.id}\` **${r.title}** — ${r.risk_note || 'Review architecture & spike unknowns early.'}`);
        }
        lines.push('');
      }
    }

    return `${lines.join('\n').trimEnd()}\n`;
  }
}

export class IdeasMarkdownRendererStrategy implements ArtifactRendererStrategy<IdeasRenderInput> {
  readonly kind = 'ideas-markdown' as const;

  render(input: IdeasRenderInput): string {
    const steps = (input.registry.steps ?? []).map((s) => normalizeStep(s));
    const incubator = steps.filter(
      (s) =>
        (s.status === 'idea' || s.tier === 'maybe-later' || s.tier === 'moonshot' || s.status === 'parked') &&
        s.status !== 'shipped' &&
        s.status !== 'superseded',
    );
    const debates = input.debates ?? [];
    const trajectoryProposals = input.trajectoryProposals ?? [];
    const questions = input.questions ?? [];

    const lines: string[] = [
      `# Idea Bank, Brainstorms & Debates — \`${input.registry.repo ?? 'owner/repo'}\``,
      '',
      `> Deferred ideas live here until promoted to [Roadmap](${pageLink('roadmap', input.links)}).`,
      '> **Steer with zero YAML edits:** react `🚀` on a linked GitHub Discussion to promote, `🤔` to keep deferred, or `👎` to reject into Non-Goals.',
      '',
      '## Trigger-Gated Parking Lot (`maybe-later` / `moonshot` / `parked`)',
      '',
    ];

    if (incubator.length === 0) {
      lines.push('_No deferred or moonshot ideas tracked yet. Run a Northstar swarm to brainstorm fresh possibilities!_', '');
    } else {
      lines.push('| ID | Idea | Tier | Status | Revisit Trigger | Consensus |');
      lines.push('| :--- | :--- | :--- | :--- | :--- | :---: |');
      for (const s of incubator) {
        lines.push(
          `| \`${s.id}\` | **${s.title}** | ${tierBadge(s.tier)} | ${statusBadge(s.status)} | ${s.revisit_trigger || '_Needs trigger_'} | \`${s.consensus.verdict}\` |`,
        );
      }
      lines.push('');
    }

    lines.push('## Tri-Agent Debate Highlights', '');
    if (debates.length === 0) {
      const splitSteps = steps.filter((s) => s.consensus.verdict === 'split-needs-human');
      if (splitSteps.length === 0) {
        lines.push('_No unresolved tri-agent splits from the latest run._', '');
      } else {
        for (const s of splitSteps) {
          lines.push(`### \`${s.id}\` — ${s.title}`, '');
          lines.push(`- **Claude:** ${s.consensus.claude || 'n/a'}`);
          lines.push(`- **Codex:** ${s.consensus.codex || 'n/a'}`);
          lines.push(`- **Antigravity:** ${s.consensus.antigravity || 'n/a'}`, '');
        }
      }
    } else {
      for (const d of debates) {
        lines.push(`### ${d.topic}`, '', d.summary, '');
      }
    }

    lines.push('## Proposed Trajectory Updates & Questions for Human', '');
    if (trajectoryProposals.length === 0 && questions.length === 0) {
      lines.push('_No proposed edits to `Trajectory.md` on the latest run._', '');
    } else {
      for (const p of trajectoryProposals) lines.push(`- **Trajectory Proposal:** ${p}`);
      for (const q of questions) lines.push(`- **Question for Human:** ${q}`);
      lines.push('');
    }

    return `${lines.join('\n').trimEnd()}\n`;
  }
}

export class IssueBodyRendererStrategy implements ArtifactRendererStrategy<{
  readonly step: RoadmapStepInput;
  readonly repo?: string | undefined;
  readonly stepToIssue?: Readonly<Record<string, number>> | undefined;
  readonly pageUrls?: Readonly<Record<string, string>> | undefined;
}> {
  readonly kind = 'issue-body' as const;

  render({
    step,
    repo = 'owner/repo',
    stepToIssue = {},
    pageUrls,
  }: {
    readonly step: RoadmapStepInput;
    readonly repo?: string | undefined;
    readonly stepToIssue?: Readonly<Record<string, number>> | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  }): string {
    const s = normalizeStep(step);
    const roadmapUrl = pageUrls?.['Roadmap.md'] ?? `https://github.com/${repo}/wiki/Roadmap`;
    const trajectoryUrl = pageUrls?.['Trajectory.md'] ?? `https://github.com/${repo}/wiki/Trajectory`;
    const roadmapLabel = roadmapUrl.includes('/wiki/') ? '/wiki/Roadmap' : 'Roadmap.md';
    const trajectoryLabel = trajectoryUrl.includes('/wiki/') ? '/wiki/Trajectory' : 'Trajectory.md';
    const blockedLines = s.depends_on.map((depId) => {
      const issueNum = stepToIssue[depId];
      return issueNum ? `- Blocked by #${issueNum} (\`${depId}\`)` : `- Blocked by \`${depId}\``;
    });

    const lines: string[] = [
      `<!-- roadmap-id: ${s.id} -->`,
      '<!-- northstar:managed -->',
      '',
      `> Synced by **Northstar** with [\`${roadmapLabel}\`](${roadmapUrl}) · [\`${trajectoryLabel}\`](${trajectoryUrl})`,
      '',
      s.summary || s.rationale || '_Roadmap step synthesized from repository Trajectory._',
      '',
      '## Metadata',
      '',
      '| Field | Value |',
      '| :--- | :--- |',
      `| **Step ID** | \`${s.id}\` |`,
      `| **North Stars** | ${s.north_stars.length ? s.north_stars.join(', ') : 'Unmapped'} |`,
      `| **Tier** | \`${s.tier}\` |`,
      `| **Horizon** | \`${s.horizon}\` |`,
      `| **Status** | \`${s.status}\` |`,
      `| **Effort / Impact** | \`${s.effort}\` / \`${s.impact}\` |`,
      `| **Confidence / Risk** | \`${s.confidence}\` / \`${s.risk}\` |`,
      `| **Consensus** | \`${s.consensus.verdict}\` |`,
      '',
    ];

    if (s.rationale) lines.push('## North Star Alignment', '', s.rationale, '');
    if (blockedLines.length > 0) lines.push('## Dependencies', '', ...blockedLines, '');
    if (s.exit_criteria.length > 0) {
      lines.push('## Exit Criteria (Definition of Done)', '');
      for (const c of s.exit_criteria) lines.push(`- [${s.status === 'shipped' ? 'x' : ' '}] ${c}`);
      lines.push('');
    }
    if (s.risk_note) lines.push('## Key Risks & Unknowns', '', s.risk_note, '');
    if (s.revisit_trigger) lines.push('## Revisit Trigger', '', s.revisit_trigger, '');

    lines.push(
      '## Tri-Agent Consensus Notes',
      '',
      `- **Claude (Strategist):** ${s.consensus.claude || '_n/a_'}`,
      `- **Codex (Auditor):** ${s.consensus.codex || '_n/a_'}`,
      `- **Antigravity (Explorer):** ${s.consensus.antigravity || '_n/a_'}`,
      '',
      '---',
      '_Edit this issue’s `tier:*`, `horizon:*`, or `status:*` labels to pin priorities — Northstar honors human edits automatically (`human_pin: true`)._',
      '',
    );
    return lines.join('\n');
  }
}

export class DiscussionBodyRendererStrategy implements ArtifactRendererStrategy<{
  readonly step: RoadmapStepInput;
  readonly repo?: string | undefined;
  readonly kind?: 'brainstorm' | 'debate' | undefined;
  readonly pageUrls?: Readonly<Record<string, string>> | undefined;
}> {
  readonly kind = 'discussion-body' as const;

  render({
    step,
    repo = 'owner/repo',
    kind = 'brainstorm',
    pageUrls,
  }: {
    readonly step: RoadmapStepInput;
    readonly repo?: string | undefined;
    readonly kind?: 'brainstorm' | 'debate' | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  }): string {
    const s = normalizeStep(step);
    const ideasUrl = pageUrls?.['Roadmap-Ideas.md'] ?? `https://github.com/${repo}/wiki/Roadmap-Ideas`;
    const trajectoryUrl = pageUrls?.['Trajectory.md'] ?? `https://github.com/${repo}/wiki/Trajectory`;
    const ideasLabel = ideasUrl.includes('/wiki/') ? '/wiki/Roadmap-Ideas' : 'Roadmap-Ideas.md';
    const trajectoryLabel = trajectoryUrl.includes('/wiki/') ? '/wiki/Trajectory' : 'Trajectory.md';
    return [
      `<!-- roadmap-id: ${s.id} -->`,
      `<!-- northstar-discussion-kind: ${kind} -->`,
      '',
      `> Posted by **Northstar** from [\`${ideasLabel}\`](${ideasUrl}) · Guided by [\`${trajectoryLabel}\`](${trajectoryUrl})`,
      '',
      `### ${s.title} (\`${s.id}\` · \`${s.tier}\`)`,
      '',
      s.summary || s.rationale || '_Proposed during autonomous tri-agent brainstorming._',
      '',
      `- **North Stars:** ${s.north_stars.join(', ') || 'Exploratory'}`,
      `- **Estimated Effort / Impact:** \`${s.effort}\` / \`${s.impact}\``,
      `- **Revisit Trigger:** ${s.revisit_trigger || 'Manual promotion or next milestone review'}`,
      `- **Consensus Verdict:** \`${s.consensus.verdict}\``,
      '',
      '#### Tri-Agent Perspectives',
      `- **Claude (Strategist):** ${s.consensus.claude || '_n/a_'}`,
      `- **Codex (Auditor):** ${s.consensus.codex || '_n/a_'}`,
      `- **Antigravity (Explorer):** ${s.consensus.antigravity || '_n/a_'}`,
      '',
      '#### How to Steer (Read Automatically on Next Swarm Run)',
      '- React 🚀 to **promote** this idea to the active Roadmap & create a tracked Issue.',
      '- React 🤔 to **keep deferred** with its revisit trigger.',
      '- React 👎 (or comment) to **reject** and record why so future swarms avoid re-suggesting it.',
      '',
    ].join('\n');
  }
}

export class SwarmStatementRendererStrategy implements ArtifactRendererStrategy<SwarmStatementInput | undefined> {
  readonly kind = 'swarm-statement' as const;

  render(input: SwarmStatementInput = {}): string {
    const repo = input.repo ?? 'auto-detect';
    const autonomyMode = input.autonomyMode ?? DEFAULT_AUTONOMY_MODE;
    const peerMode = input.peerMode ?? DEFAULT_PEER_MODE;
    const focusPrompt = input.focusPrompt ?? 'General roadmap evolution, shipped verification, dependency audit, and fresh North Star brainstorming.';
    const promoteTiers = input.promoteTiers ?? DEFAULT_PROMOTE_TIERS;
    const useDiscussions = input.useDiscussions !== false;
    const projectNumber = input.projectNumber ?? 'auto';

    return [
      '/swarm',
      '# Mission: Northstar Tri-Agent Continuously Evolving Roadmap Swarm',
      '',
      '## Run Configuration',
      `- REPO: ${repo}`,
      `- AUTONOMY_MODE: ${autonomyMode}`,
      `- PEER_MODE: ${peerMode}`,
      `- FOCUS_PROMPT: "${focusPrompt}"`,
      `- PROMOTE_TO_ISSUES_TIERS: ${JSON.stringify(promoteTiers)}`,
      `- USE_DISCUSSIONS: ${useDiscussions ? 'auto' : 'off'}`,
      `- GITHUB_PROJECT_NUMBER: ${projectNumber}`,
      '',
      '## Non-Negotiable Invariants',
      '1. **Trajectory Is Human-Owned:** Never silently overwrite `Trajectory.md`; surface trajectory edit suggestions in `Roadmap-Ideas.md` and GitHub Discussions.',
      '2. **Honor Human Pins:** Preserve `human_pin: true` and respect manual GitHub Issue label changes or Discussion reactions (`🚀` promote, `👎` reject).',
      '3. **Evidence Over Wishful Thinking:** Only mark a step `shipped` when commits/PRs/releases provably satisfy its `exit_criteria`.',
      '4. **Strict Acyclic DAG + DLP Sanitize:** Validate via `northstar_validate` (which routes through `dlp-sanitizer@0.1` SPI with built-in fallback) before any publish; fail closed if cycles or secret/path leaks exist.',
      '5. **Idempotent GitHub Sync:** Always match Roadmap Issues & Discussions by `<!-- roadmap-id: rm-NNN -->` so zero duplicates are ever created.',
      '',
      '## Swarm Roster & 4-Round EIP Scatter-Gather Protocol',
      'When agent usage is authorized and hybrid invocation is ready, call `northstar_swarm_statement` with `execute: true` and the intended focus and autonomy mode. This performs recon, independent turns, critique and merge. Inspect the result instead of repeating the rounds.',
      '1. **Round 0 (`recon` worker):** Call `northstar_harvest` to collect Wiki (`Trajectory.md`, `Roadmap-Registry.md`, `Roadmap-Log.md`), git commits since `last_analyzed_sha`, merged/open PRs, releases, issues (reconciling human label pins), milestones, Discussions + emoji reactions, and GitHub Projects v2 state. Probe installed harnesses via `harness-discovery@1` SPI (`detect`) and live peers/rooms via `agent-messaging@1` SPI (`peers`, `rooms`) when `PEER_MODE != cli-only`.',
      '2. **Round 1 (Scatter-Gather Independent Generation — Zero Groupthink):**',
      '   - `claude-strategist`: Live `agent-messaging@1` peer (`send`) OR `agent-invocation@0.1` SPI (`invoke-turn` / `fanout`, falling back to read-only `claude -p --session-id <UUID>` when no SPI invocation provider is registered).',
      '   - `codex-auditor`: Live `agent-messaging@1` peer (`send`) OR `agent-invocation@0.1` SPI (`invoke-turn` / `fanout`, falling back to read-only `codex exec -s read-only` when no SPI invocation provider is registered).',
      '   - `antigravity-explorer`: Independent Antigravity worker exploring divergent `moonshot`/`maybe-later` bets, synergies, and "Challenge the Trajectory" questions.',
      '3. **Round 2 (Cross-Critique Debate):** Resume the exact same sessions via `agent-invocation@0.1` (`invoke-turn` with `sessionId` or `list-sessions`) or continue via `agent-messaging@1` (`send`/`rooms`), falling back to CLI resume (`claude -p --resume <UUID>` / `codex exec resume`) only when zero invocation providers exist. Each agent votes `ENDORSE | REFINE | DEFER_MAYBE_LATER | REJECT_NON_GOAL | ESCALATE_TO_HUMAN`. Genuine splits surface as `split-needs-human`.',
      '4. **Round 3 (Aggregator, Memento & Validation):** Run `northstar_merge`, verify via `northstar_validate`, and render deterministic Markdown/Mermaid artifacts via `northstar_render`.',
      '5. **Round 4:** Without a verified reviewId keep the report in preview. Otherwise call `northstar_sync` in the same session with `review_id`, `dry_run: true` and the agreed project selector. Publish only under the authorized policy. Never substitute a registry for a missing review.',
      '',
    ].join('\n');
  }
}

export function prependLogEntry(
  existingLog = '',
  entry: {
    readonly date?: string | undefined;
    readonly sha?: string | undefined;
    readonly autonomyMode?: AutonomyMode | undefined;
    readonly transport?: string | undefined;
    readonly focus?: string | undefined;
    readonly shipped?: readonly string[] | undefined;
    readonly added?: readonly string[] | undefined;
    readonly promoted?: readonly string[] | undefined;
    readonly resurfaced?: readonly string[] | undefined;
    readonly decisionsNeeded?: readonly string[] | undefined;
    readonly notes?: string | undefined;
  } = {},
): string {
  const date = entry.date ?? new Date().toISOString().slice(0, 10);
  const block = [
    `## ${date} — \`${entry.sha ?? 'manual'}\` (${entry.autonomyMode ?? DEFAULT_AUTONOMY_MODE})`,
    '',
    `- **Transport:** ${entry.transport ?? 'not recorded'}`,
    entry.focus ? `- **Focus:** ${entry.focus}` : null,
    entry.shipped?.length ? `- **Verified Shipped:** ${entry.shipped.join(', ')}` : null,
    entry.added?.length ? `- **Added:** ${entry.added.join(', ')}` : null,
    entry.promoted?.length ? `- **Promoted:** ${entry.promoted.join(', ')}` : null,
    entry.resurfaced?.length ? `- **Resurfaced:** ${entry.resurfaced.join(', ')}` : null,
    entry.decisionsNeeded?.length ? `- **Needs Human Decision:** ${entry.decisionsNeeded.join(', ')}` : null,
    entry.notes ? `- **Notes:** ${entry.notes}` : null,
    '',
  ]
    .filter((l): l is string => l !== null)
    .join('\n');

  const header = '# Northstar Swarm Run Log\n\n> Immutable chronological ledger of autonomous roadmap runs.\n';
  const trimmed = existingLog.trim();
  if (!trimmed) return `${header}\n${block}`;
  const firstRunIdx = trimmed.indexOf('\n## ');
  if (firstRunIdx !== -1) {
    const preamble = trimmed.slice(0, firstRunIdx).trimEnd();
    const rest = trimmed.slice(firstRunIdx + 1).trimStart();
    return `${preamble}\n\n${block}${rest}\n`;
  }
  return `${trimmed}\n\n${block}`;
}

/** GoF Fixed Factory Registry exposing all concrete renderer strategies. */
export const RENDERER_REGISTRY = Object.freeze({
  sidebar: new SidebarRendererStrategy(),
  trajectory: new TrajectoryTemplateRendererStrategy(),
  mermaidDag: new MermaidDagRendererStrategy(),
  quadrant: new QuadrantMatrixRendererStrategy(),
  roadmap: new RoadmapMarkdownRendererStrategy(),
  ideas: new IdeasMarkdownRendererStrategy(),
  issueBody: new IssueBodyRendererStrategy(),
  discussionBody: new DiscussionBodyRendererStrategy(),
  swarmStatement: new SwarmStatementRendererStrategy(),
});

// Ergonomic facade helper functions backed by RENDERER_REGISTRY
export const renderSidebar = (existing?: string, links?: PageLinkStyle): string => RENDERER_REGISTRY.sidebar.render(existing, links);
export const renderTrajectoryTemplate = (input?: TrajectoryTemplateInput): string => RENDERER_REGISTRY.trajectory.render(input);
export const renderMasterDagMermaid = (registry: RoadmapRegistry | RoadmapRegistryInput, analysis: GraphAnalysis): string =>
  RENDERER_REGISTRY.mermaidDag.render({ registry, analysis });
export const renderQuadrantMermaid = (analysis: GraphAnalysis): string => RENDERER_REGISTRY.quadrant.render(analysis);
export const renderRoadmapMarkdown = (
  registry: RoadmapRegistry | RoadmapRegistryInput,
  analysis?: GraphAnalysis,
  options?: Omit<RoadmapRenderInput, 'registry' | 'analysis'>,
): string => RENDERER_REGISTRY.roadmap.render({ registry, analysis, ...options });
export const renderIdeasMarkdown = (
  registry: RoadmapRegistry | RoadmapRegistryInput,
  options?: Omit<IdeasRenderInput, 'registry'>,
): string => RENDERER_REGISTRY.ideas.render({ registry, ...options });
export const renderIssueBody = (
  step: RoadmapStepInput,
  options?: {
    readonly repo?: string | undefined;
    readonly stepToIssue?: Readonly<Record<string, number>> | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  },
): string => RENDERER_REGISTRY.issueBody.render({ step, ...options });
export const renderDiscussionBody = (
  step: RoadmapStepInput,
  options?: {
    readonly repo?: string | undefined;
    readonly kind?: 'brainstorm' | 'debate' | undefined;
    readonly pageUrls?: Readonly<Record<string, string>> | undefined;
  },
): string => RENDERER_REGISTRY.discussionBody.render({ step, ...options });
export const renderSwarmStatement = (input?: SwarmStatementInput): string => RENDERER_REGISTRY.swarmStatement.render(input);
