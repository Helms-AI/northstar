const marker = /<!--\s*roadmap-id:\s*rm-\d{3,}\s*-->/i;
const start = '<!-- northstar:managed -->';
export const ISSUE_END = '<!-- /northstar:managed -->';
export const ISSUE_FOOTER = '_Edit this issue’s `tier:*`, `horizon:*`, or `status:*` labels to pin priorities — Northstar honors human edits automatically (`human_pin: true`)._';

export function criteriaText(criteria: readonly string[]): string {
  const items = criteria.map(text => `- ${text.replaceAll('<!--', '&lt;!--').replace(/\s+/g, ' ').trim()}`);
  return ['## Exit criteria', '', ...(items.length ? items : ['None yet.'])].join('\n');
}

/** Replace the generated section, retaining surrounding prose and links added inside it. */
export function refreshIssueBody(previous: string, generated: string, criteria: readonly string[]): string {
  const match = marker.exec(previous);
  if (!match) return generated;
  const before = previous.slice(0, match.index);
  const rest = previous.slice(match.index + match[0].length);
  if (!rest.trimStart().startsWith(start)) return before + generated + rest;

  // Native issues own only the criteria block. Keep the editor's surrounding text.
  if (!rest.includes(ISSUE_END) && rest.includes('<!-- northstar:criteria -->')) {
    return previous.replace(/<!-- northstar:criteria -->[\s\S]*?<!-- \/northstar:criteria -->/,
      () => ['<!-- northstar:criteria -->', criteriaText(criteria), '<!-- /northstar:criteria -->'].join('\n'));
  }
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
