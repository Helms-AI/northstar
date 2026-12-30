// Shared by Node adapters and the edge router. Never include rejected input in errors.
export const ISOLATION_ERROR = 'Repository isolation blocked this operation. Check the workspace, origin, repository identity and references.';

export function requireIsolation(condition: boolean): asserts condition {
  if (!condition) throw new Error(ISOLATION_ERROR);
}

export function repositoryKey(repo: string): string {
  requireIsolation(typeof repo === 'string' && /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repo) &&
    !/\/(?:\.|\.\.)$|\.git$/i.test(repo));
  return repo.toLowerCase();
}

export function repositoryRoom(repo: string): string {
  const key = repositoryKey(repo);
  return 'roadmap-' + key.replace('/', '_');
}

export interface CheckPayloadOptions {
  /** Allow callers that immediately enforce detailed path hygiene (e.g. registry validate/sync) to report exact stepId/field/snippet while still blocking foreign repos, file://, and encoded separators. */
  readonly deferLocalPathHygiene?: boolean | undefined;
}

const DEFERRED_LOCAL_PATH_RE = /(?:^|[\s("'\x60])(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)/g;

function checkText(key: string, input: string, options: CheckPayloadOptions = {}): void {
  // Resolve escaped link separators, including links inside JSON and redirect parameters.
  let text = input.normalize('NFKC').replaceAll('\\/', '/').replace(/&#(?:47|x2f);/gi, '/');
  for (let i = 0; i < 4; i++) {
    const decoded = text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (decoded === text) break;
    text = decoded;
  }
  const hasForbiddenProtocolOrEncoding = /(?:file:\/\/|%2f|%25)/i.test(text);
  requireIsolation(!hasForbiddenProtocolOrEncoding);
  const pathCheckText = options.deferLocalPathHygiene
    ? text.replace(DEFERRED_LOCAL_PATH_RE, (match) => match[0] === '/' || /^[A-Za-z]:/.test(match) ? ' ' : match[0]!)
    : text;
  requireIsolation(!/(?:^|[\s("'\x60])(?:\/Users\/|\/home\/|[a-z]:[\\/]Users[\\/])/i.test(pathCheckText));
  const references = [
    /\b(?:(?<![\w.-])github\.com[/:]+|api\.github\.com\/repos\/|raw\.githubusercontent\.com\/|codeload\.github\.com\/)([\w-]+\/[\w.-]+)/gi,
    /(?:^|[\s("'\x60])([\w-]+\/[\w.-]+)(?=[#@](?:\d+|[a-f0-9]{7,}))/gi,
    /(?:^|[\s{,])["']?(?:repo|repository|full_name|nameWithOwner|sourceRepo|targetRepo)["']?\s*[:=]\s*["'\x60]?([\w-]+\/[\w.-]+)/gi,
    /^([\w-]+\/[\w.-]+)$/g,
    /# Repository Trajectory\s*[-—:]\s*\x60?([\w-]+\/[\w.-]+)/gi,
  ];
  for (const pattern of references) {
    for (const match of text.matchAll(pattern)) {
      const candidate = (match[1] ?? '').toLowerCase().replace(/\.$/, '').replace(/(?:\.wiki)?\.git$/, '');
      requireIsolation(candidate === key);
    }
  }
  // A same-repository URL with parent segments can resolve to a different repository.
  requireIsolation(!/(?:github\.com|githubusercontent\.com)[^\s)]*\/\.\.(?:\/|$)/i.test(text));
}

export function checkPayload(repo: string, payload: unknown, options: CheckPayloadOptions = {}): void {
  const key = repositoryKey(repo);
  function visit(value: unknown): void {
    if (typeof value === 'string') checkText(key, value, options);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      for (const [field, child] of Object.entries(value)) {
        checkText(key, field, options);
        if (/^(?:repo|repository|full_name|nameWithOwner|sourceRepo|targetRepo)$/i.test(field) && typeof child === 'string') {
          requireIsolation(repositoryKey(child) === key);
        }
        if (field === 'agentBusRoom' || field === 'room') requireIsolation(child === repositoryRoom(key));
        visit(child);
      }
    }
  }
  visit(payload);
}
