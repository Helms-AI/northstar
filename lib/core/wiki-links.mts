// Translate branch-relative Markdown destinations only in the outgoing Wiki copy.
import { STANDARD_WIKI_FILES } from './types.mts';

const pages = new Set<string>(['Home.md', ...Object.values(STANDARD_WIKI_FILES)]);

// Keep escapes and inline code intact. Only the local filename is consumed, so
// titles, query strings, fragments, angle brackets and spacing stay verbatim.
const inline = /\\.|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|(?<!!)\[(?:\\.|[^\[\]\\])*\]\([ \t]*<?(?:\.\/)?([\w-]+\.md)(?=[?#>\s)])/g;

function renderLine(line: string): string {
  return line.replace(inline, (match: string, _code: string | undefined, file: string | undefined): string =>
    file && pages.has(file) ? match.slice(0, -3) : match);
}

/** Preserve literal Markdown examples and fenced registry/diagram payloads byte-for-byte. */
export function renderWikiLinks(markdown: string): string {
  let fence: string | undefined;
  return markdown.split('\n').map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    const run = marker?.[1];
    if (fence) {
      if (run?.startsWith(fence) && !marker?.[2]?.trim()) fence = undefined;
      return line;
    }
    if (run) {
      fence = run;
      return line;
    }
    return /^(?: {4}|\t)/.test(line) ? line : renderLine(line);
  }).join('\n');
}
