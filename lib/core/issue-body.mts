const marker = /<!--\s*roadmap-id:\s*rm-\d{3,}\s*-->/i;
const start = '<!-- northstar:managed -->';
export const ISSUE_END = '<!-- /northstar:managed -->';
export const ISSUE_FOOTER = '_Edit this issue’s `tier:*`, `horizon:*`, or `status:*` labels to pin priorities — Northstar honors human edits automatically (`human_pin: true`)._';
const CRITERIA_START = '<!-- northstar:criteria -->';
const CRITERIA_END = '<!-- /northstar:criteria -->';

export function criteriaText(criteria: readonly string[]): string {
  const items = criteria.map(text => `- ${text.replaceAll('<!--', '&lt;!--').replace(/\s+/g, ' ').trim()}`);
  return ['## Exit criteria', '', ...(items.length ? items : ['None yet.'])].join('\n');
}

function markerIndices(text: string, token: string): number[] {
  const indices: number[] = [];
  for (let index = text.indexOf(token); index !== -1; index = text.indexOf(token, index + token.length)) {
    indices.push(index);
  }
  return indices;
}

/** Replace only the text between northstar:criteria markers, keeping markers and surrounding text intact. */
export function refreshCriteriaSection(previous: string, criteria: readonly string[]): string | null {
  const starts = markerIndices(previous, CRITERIA_START);
  const ends = markerIndices(previous, CRITERIA_END);
  if (starts.length === 0 && ends.length === 0) return null;
  if (starts.length !== 1 || ends.length !== 1) return previous;
  const open = starts[0]!;
  const close = ends[0]!;
  const contentStart = open + CRITERIA_START.length;
  if (contentStart > close) return previous;

  const rawSection = previous.slice(contentStart, close);
  const eol = rawSection.includes('\r\n') || previous.includes('\r\n') ? '\r\n' : '\n';
  const current = rawSection.replace(/^\r?\n/, '').replace(/\r?\n$/, '').replaceAll('\r\n', '\n');
  const next = criteriaText(criteria);
  if (current === next) return previous;
  const replacement = [CRITERIA_START, next.replaceAll('\n', eol), CRITERIA_END].join(eol);
  return previous.slice(0, open) + replacement + previous.slice(close + CRITERIA_END.length);
}

/** Replace the generated section, retaining surrounding prose and links added inside it. */
export function refreshIssueBody(previous: string, generated: string, criteria: readonly string[]): string {
  const criteriaUpdated = refreshCriteriaSection(previous, criteria);
  if (criteriaUpdated !== null) return criteriaUpdated;

  const match = marker.exec(previous);
  if (!match) return generated;
  const before = previous.slice(0, match.index);
  const rest = previous.slice(match.index + match[0].length);
  if (!rest.trimStart().startsWith(start)) return before + generated + rest;

  // Earlier issues ended at the steering footer.
  const end = [ISSUE_END, ISSUE_FOOTER].find(token => rest.includes(token));
  if (!end) return before + generated + rest.replace(start, '');
  const split = rest.indexOf(end) + end.length;
  const managed = rest.slice(0, split);
  const after = rest.slice(split).replace(/^\r?\n/, '');
  const body = before + generated + after;
  const retained = new Set<string>();
  const links = /(?:\[[^\]\n]*\]\()?(?:https:\/\/github\.com\/[^/\s]+\/[^/\s]+|\.\.|\/[^/\s]+\/[^/\s]+)\/(?:wiki|discussions)\/[^\s<>)]+\)?/gi;
  for (const [link] of managed.matchAll(links)) {
    if (!body.includes(link)) retained.add(link);
  }
  return retained.size ? body.trimEnd() + '\n\n' + [...retained].join('\n') + '\n' : body;
}
