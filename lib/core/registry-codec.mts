// Browser-native canonical YAML & JSON-in-Markdown codec for Roadmap-Registry.md
// and Trajectory.md North Star parser. Zero Node.js host imports.

import {
  SCHEMA_VERSION,
  createEmptyRegistry,
  isAutonomyMode,
  normalizeStep,
  pageLink,
  type PageLinkStyle,
  type NorthStarObjective,
  type RoadmapRegistry,
  type RoadmapRegistryInput,
} from './types.mts';

function formatScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  const s = String(val);
  if (
    s === '' ||
    s === 'null' ||
    s === 'true' ||
    s === 'false' ||
    /^-?\d+(\.\d+)?$/.test(s) ||
    /[:#[\]{},&*?|>!'"%@`\n\r\t]/.test(s) ||
    /^\s|\s$/.test(s)
  ) {
    return JSON.stringify(s);
  }
  return s;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return parseInlineArray(s.slice(1, -1));
  }
  return s;
}

/** No registry field holds a list inside a list. Reading each level would copy the rest of the text again. */
function parseListItem(raw: string): unknown {
  const item = raw.trim();
  if (item.startsWith('[') && item.endsWith(']')) throw new Error('Roadmap-Registry.md has a list inside a list');
  return parseScalar(item);
}

function parseInlineArray(inner: string): unknown[] {
  const items: unknown[] = [];
  let current = '';
  let inQuote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? '';
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuote === '"') {
      current += ch;
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && !inQuote) {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === inQuote) {
      inQuote = null;
      current += ch;
      continue;
    }
    if (ch === ',' && !inQuote) {
      if (current.trim() !== '') items.push(parseListItem(current));
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') items.push(parseListItem(current));
  return items;
}

function formatInlineStringList(arr: readonly string[]): string {
  if (arr.length === 0) return '[]';
  return `[${arr.map((item) => formatScalar(item)).join(', ')}]`;
}

export function serializeRegistryYaml(registry: RoadmapRegistry | RoadmapRegistryInput): string {
  const lines: string[] = [];
  lines.push(`schema_version: ${registry.schema_version ?? SCHEMA_VERSION}`);
  lines.push(`repo: ${formatScalar(registry.repo ?? 'owner/repo')}`);
  lines.push(`last_run_at: ${formatScalar(registry.last_run_at ?? new Date().toISOString())}`);
  lines.push(`last_analyzed_sha: ${formatScalar(registry.last_analyzed_sha ?? null)}`);
  lines.push(`autonomy_mode: ${formatScalar(registry.autonomy_mode ?? 'full-auto')}`);

  const northStars = registry.north_stars ?? [];
  if (northStars.length === 0) {
    lines.push('north_stars: []');
  } else {
    lines.push('north_stars:');
    for (const ns of northStars) {
      lines.push(`  - id: ${formatScalar(ns.id)}`);
      lines.push(`    title: ${formatScalar(ns.title || ns.id)}`);
      if (ns.outcome) lines.push(`    outcome: ${formatScalar(ns.outcome)}`);
    }
  }

  const steps = (registry.steps ?? []).map((s) => normalizeStep(s));
  if (steps.length === 0) {
    lines.push('steps: []');
  } else {
    lines.push('steps:');
    for (const s of steps) {
      lines.push(`  - id: ${formatScalar(s.id)}`);
      lines.push(`    title: ${formatScalar(s.title)}`);
      if (s.summary) lines.push(`    summary: ${formatScalar(s.summary)}`);
      if (s.rationale) lines.push(`    rationale: ${formatScalar(s.rationale)}`);
      lines.push(`    north_stars: ${formatInlineStringList(s.north_stars)}`);
      lines.push(`    tier: ${formatScalar(s.tier)}`);
      lines.push(`    status: ${formatScalar(s.status)}`);
      lines.push(`    horizon: ${formatScalar(s.horizon)}`);
      lines.push(`    effort: ${formatScalar(s.effort)}`);
      lines.push(`    impact: ${formatScalar(s.impact)}`);
      lines.push(`    confidence: ${formatScalar(s.confidence)}`);
      lines.push(`    risk: ${formatScalar(s.risk)}`);
      if (s.risk_note) lines.push(`    risk_note: ${formatScalar(s.risk_note)}`);
      lines.push(`    tags: ${formatInlineStringList(s.tags)}`);
      lines.push(`    depends_on: ${formatInlineStringList(s.depends_on)}`);
      lines.push(`    synergizes_with: ${formatInlineStringList(s.synergizes_with)}`);
      lines.push(`    superseded_by: ${formatScalar(s.superseded_by)}`);
      if (s.exit_criteria.length === 0) {
        lines.push('    exit_criteria: []');
      } else {
        lines.push('    exit_criteria:');
        for (const criterion of s.exit_criteria) {
          lines.push(`      - ${formatScalar(criterion)}`);
        }
      }
      lines.push(`    revisit_trigger: ${formatScalar(s.revisit_trigger)}`);
      lines.push(`    human_pin: ${s.human_pin ? 'true' : 'false'}`);
      if (s.shipped_evidence.length === 0) {
        lines.push('    shipped_evidence: []');
      } else {
        lines.push('    shipped_evidence:');
        for (const ev of s.shipped_evidence) {
          lines.push(`      - ${formatScalar(ev)}`);
        }
      }
      lines.push('    github:');
      lines.push(`      issue: ${formatScalar(s.github.issue)}`);
      lines.push(`      pr: ${formatScalar(s.github.pr)}`);
      lines.push(`      milestone: ${formatScalar(s.github.milestone)}`);
      lines.push(`      discussion: ${formatScalar(s.github.discussion)}`);
      lines.push(`      project_item_id: ${formatScalar(s.github.project_item_id)}`);
      lines.push('    consensus:');
      lines.push(`      verdict: ${formatScalar(s.consensus.verdict)}`);
      lines.push(`      claude: ${formatScalar(s.consensus.claude)}`);
      lines.push(`      codex: ${formatScalar(s.consensus.codex)}`);
      lines.push(`      antigravity: ${formatScalar(s.consensus.antigravity)}`);
      lines.push(`    updated_at: ${formatScalar(s.updated_at)}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function renderRegistryMarkdown(registry: RoadmapRegistry | RoadmapRegistryInput, links?: PageLinkStyle): string {
  const yaml = serializeRegistryYaml(registry);
  return [
    '# Roadmap Registry',
    '',
    '> Machine-parseable Single Source of Truth (SSOT) managed by **Northstar**.',
    `> Visual diagrams and step cards in [Roadmap](${pageLink('roadmap', links)}) are generated deterministically from this registry.`,
    '> Steps with `human_pin: true` are never downgraded or overwritten by autonomous swarm runs.',
    '',
    '```yaml',
    yaml.trimEnd(),
    '```',
    '',
  ].join('\n');
}

function splitKeyValue(line: string): [string, string] | null {
  let inQuote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuote === '"') {
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && !inQuote) {
      inQuote = ch;
      continue;
    }
    if (ch === inQuote) {
      inQuote = null;
      continue;
    }
    if (ch === ':' && !inQuote && (i === line.length - 1 || line[i + 1] === ' ')) {
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }
  }
  return null;
}

export function parseRegistryYaml(yamlText: string): RoadmapRegistry {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const rawRoot: Record<string, unknown> = {
    schema_version: SCHEMA_VERSION,
    repo: 'owner/repo',
    last_run_at: new Date().toISOString(),
    last_analyzed_sha: null,
    autonomy_mode: 'full-auto',
    north_stars: [] as Record<string, unknown>[],
    steps: [] as Record<string, unknown>[],
  };

  let topSection: 'north_stars' | 'steps' | null = null;
  let currentItem: Record<string, unknown> | null = null;
  let subSection: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      currentItem = null;
      subSection = null;
      const kv = splitKeyValue(trimmed);
      if (!kv) continue;
      const [key, val] = kv;
      if (key === 'north_stars' || key === 'steps') {
        topSection = key;
        rawRoot[key] = [];
      } else {
        topSection = null;
        rawRoot[key] = parseScalar(val);
      }
      continue;
    }

    if (indent === 2 && trimmed.startsWith('- ')) {
      subSection = null;
      const body = trimmed.slice(2).trim();
      const obj: Record<string, unknown> = {};
      const kv = splitKeyValue(body);
      if (kv) obj[kv[0]] = parseScalar(kv[1]);
      if (topSection === 'north_stars') {
        (rawRoot.north_stars as Record<string, unknown>[]).push(obj);
      } else if (topSection === 'steps') {
        (rawRoot.steps as Record<string, unknown>[]).push(obj);
      }
      currentItem = obj;
      continue;
    }

    if (indent === 4 && currentItem) {
      const kv = splitKeyValue(trimmed);
      if (!kv) continue;
      const [key, val] = kv;
      if (val === '') {
        if (key === 'github' || key === 'consensus') {
          currentItem[key] = {};
          subSection = key;
        } else {
          currentItem[key] = [];
          subSection = key;
        }
      } else {
        subSection = null;
        currentItem[key] = parseScalar(val);
      }
      continue;
    }

    if (indent >= 6 && currentItem && subSection) {
      if (trimmed.startsWith('- ')) {
        if (!Array.isArray(currentItem[subSection])) currentItem[subSection] = [];
        (currentItem[subSection] as unknown[]).push(parseScalar(trimmed.slice(2)));
      } else {
        const kv = splitKeyValue(trimmed);
        const container = currentItem[subSection];
        if (kv && container && typeof container === 'object' && !Array.isArray(container)) {
          (container as Record<string, unknown>)[kv[0]] = parseScalar(kv[1]);
        }
      }
    }
  }

  const rawNs = Array.isArray(rawRoot.north_stars) ? (rawRoot.north_stars as Record<string, unknown>[]) : [];
  const north_stars: NorthStarObjective[] = rawNs.map((n) => {
    const base: NorthStarObjective = {
      id: String(n.id ?? ''),
      title: String(n.title ?? n.id ?? ''),
    };
    return n.outcome ? { ...base, outcome: String(n.outcome) } : base;
  });

  const rawSteps = Array.isArray(rawRoot.steps) ? (rawRoot.steps as Record<string, unknown>[]) : [];
  return {
    schema_version: typeof rawRoot.schema_version === 'number' ? rawRoot.schema_version : SCHEMA_VERSION,
    repo: typeof rawRoot.repo === 'string' ? rawRoot.repo : 'owner/repo',
    last_run_at: typeof rawRoot.last_run_at === 'string' ? rawRoot.last_run_at : new Date().toISOString(),
    last_analyzed_sha: typeof rawRoot.last_analyzed_sha === 'string' ? rawRoot.last_analyzed_sha : null,
    autonomy_mode: isAutonomyMode(rawRoot.autonomy_mode) ? rawRoot.autonomy_mode : 'full-auto',
    north_stars,
    steps: rawSteps.map((s) => normalizeStep(s)),
  };
}

export function parseRegistryMarkdown(markdown: string): RoadmapRegistry {
  if (!markdown || typeof markdown !== 'string') {
    throw new Error('Roadmap-Registry.md content is empty');
  }
  // Only the rest of the fence line can be blank. Matching blank lines too is very slow on long runs of them.
  const jsonMatch = /```json[^\S\n]*\n([\s\S]*?)```/i.exec(markdown);
  if (jsonMatch && jsonMatch[1]) {
    const parsed = JSON.parse(jsonMatch[1]) as RoadmapRegistryInput;
    const base = createEmptyRegistry(parsed.repo ?? 'owner/repo');
    return {
      ...base,
      ...parsed,
      north_stars: parsed.north_stars ?? [],
      steps: (parsed.steps ?? []).map((s) => normalizeStep(s)),
    };
  }
  const yamlMatch = /```ya?ml[^\S\n]*\n([\s\S]*?)```/i.exec(markdown);
  if (yamlMatch && yamlMatch[1]) {
    return parseRegistryYaml(yamlMatch[1]);
  }
  throw new Error('Roadmap-Registry.md does not contain a fenced ```yaml or ```json block');
}

export function parseTrajectoryNorthStars(trajectoryMarkdown = ''): NorthStarObjective[] {
  const results: NorthStarObjective[] = [];
  // Each objective occupies one line. Only a colon adjacent to the closing bold marker is a separator.
  const regex = /^[ \t]*-[ \t]+\*\*(NS-\d+)[ \t]*[—–-]([^*\r\n]+?):?\*\*:?(.*)$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(trajectoryMarkdown)) !== null) {
    const id = (match[1] ?? '').trim();
    const title = (match[2] ?? '').trim();
    if (!title) continue;
    const outcome = (match[3] ?? '').trim();
    results.push(outcome ? { id, title, outcome } : { id, title });
  }
  return results;
}
