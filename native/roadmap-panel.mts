// Draws one screen of the saved roadmap as a panel for the host. It is pure, and it changes nothing.
// Each control names the exact request to send, so the host needs no rules of its own.

import { blockerSteps, issueKey } from '../lib/core/issue-links.mts';
import { projectWord, showsValue } from '../lib/core/project-fields.mts';
import { EFFORTS, STANDARD_LABELS, type StepHorizon, type StepStatus } from '../lib/core/types.mts';
import {
  Refusal, utf8Length, type Board, type BoardItem, type EditCommand, type EmptyObject, type GitHubFacts, type GitHubIssue, type Idea, type IssueRef,
  type Panel, type PanelAction, type PanelContent, type PanelLight, type PanelNode, type PanelScreen, type PanelTone, type PanelView, type PullRequest,
  type Release, type RepositoryFacts, type Roadmap, type SteerAction, type Step, type StepPlan, type Unread, type UnreadReason,
} from './roadmap-contract.mts';

const LABEL_BYTES = 240;
/** Reads this much of a long label, because spaces and hidden marks do not count. */
const LABEL_START = 2 * LABEL_BYTES;
const TEXT_LENGTH = 4_000;
const CUT = '… (shortened)';
/** Cleaning a whole long text at once could use up the memory limit. */
const PIECE_LENGTH = 4_096;
/** The edits of one step can use this much of a reply. The rest is for the panel itself. */
const EDIT_BYTES = 850_000;
const MAX_PANEL_NODES = 96;
const MAX_STEP_LINKS = 4;
const MAX_URL_LENGTH = 2_048;

const GITHUB_ORIGIN = 'https://github.com/';
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;
const GRAPHQL_ID = /^(?:PVT|PVTI|PVTF|PVTSSF|PVTIF|I|PR|M|D|R)_[A-Za-z0-9_=-]+$/;
const STEP_LABEL = 'roadmap:step';
const STANDARD = new Set(STANDARD_LABELS.map(({ name }) => name));
const INACTIVE_WIKI_STATES = new Set(['', 'disabled', 'unavailable', 'skipped']);

const FIELD_NAMES: Readonly<Record<string, string>> = {
  board: 'project board',
  issues: 'issues',
  releases: 'releases',
  labels: 'labels',
  item: 'board fields',
  blockedBy: 'blockers',
  subIssues: 'sub-issues',
  pullRequests: 'pull requests',
  criteria: 'criteria',
};

type Light = readonly [PanelLight, string];
const STATUS: Readonly<Record<StepStatus, Light>> = {
  idea: ['neutral', 'Idea'], proposed: ['neutral', 'Proposed'], ready: ['live', 'Ready'], 'in-progress': ['busy', 'In progress'],
  blocked: ['fail', 'Blocked'], shipped: ['ok', 'Shipped'], parked: ['neutral', 'Parked'], superseded: ['neutral', 'Superseded'],
};
const HORIZON: Readonly<Record<StepHorizon, string>> = { now: 'Now', next: 'Next', later: 'Later', someday: 'Someday' };
const HORIZON_CHOICES: readonly StepHorizon[] = ['now', 'next', 'later', 'someday'];
/** Shipping has its own control, because it needs verified criteria. */
const STATUS_CHOICES: readonly StepStatus[] = ['proposed', 'ready', 'in-progress', 'blocked', 'parked'];
const LINKS: readonly (readonly [PanelScreen, string])[] = [['roadmap', 'Steps'], ['objectives', 'Objectives'], ['ideas', 'Ideas']];

/** Removes what the host refuses to draw: control characters, invisible marks and halves of characters. */
const clean = (text: string): string =>
  text.replace(/\p{Cf}/gu, '').replace(/\p{Cs}/gu, '\ufffd').replace(/\p{Cc}/gu, (mark) => (mark === '\n' ? mark : ' '));

/** Never ends inside a character. */
const start = (text: string, length: number): string => (text.length <= length ? text : text.slice(0, length).replace(/[\ud800-\udbff]$/, ''));

/** One line that fits in a label. */
function line(text: string): string {
  const words = clean(start(text, LABEL_START)).replace(/\s+/g, ' ').trim() || 'Untitled';
  if (utf8Length(words) <= LABEL_BYTES && text.length <= LABEL_START) return words;
  let short = '';
  let size = utf8Length('…');
  for (const mark of words) {
    size += utf8Length(mark);
    if (size > LABEL_BYTES) break;
    short += mark;
  }
  return `${short}…`;
}

/** The start of a text, with its line breaks. It stops reading when it has enough to show. */
function paragraph(source: string): string {
  const text = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  let shown = '';
  let at = 0;
  while (at < text.length && shown.length <= 2 * TEXT_LENGTH) {
    const piece = text.slice(at, at + PIECE_LENGTH + 1);
    const whole = start(piece, PIECE_LENGTH);
    at += whole.length;
    shown = (shown + clean(whole)).trimStart();
  }
  const marks = [...shown.trimEnd()];
  return at >= text.length && marks.length <= TEXT_LENGTH ? marks.join('') : marks.slice(0, TEXT_LENGTH - CUT.length).join('') + CUT;
}

const EMPTY: EmptyObject = {};
const leaf = (id: string, content: PanelContent): PanelNode => ({ id, content, children: [] });
const label = (id: string, text: string, tone: PanelTone = 'primary'): PanelNode => leaf(id, { label: { _0: line(text), _1: tone } });
const note = (id: string, text: string): PanelNode => label(id, text, 'secondary');
const light = (id: string, [kind, word]: Light): PanelNode => leaf(id, { light: { _0: kind, _1: word } });
const button = (id: string, title: string): PanelNode => leaf(id, { button: { _0: line(title) } });
const row = (id: string, children: readonly PanelNode[]): PanelNode => ({ id, content: { row: EMPTY }, children });
const section = (id: string, title: string, children: readonly PanelNode[]): PanelNode => ({ id, content: { section: { _0: line(title) } }, children });
function prose(id: string, text: string): readonly PanelNode[] {
  const shown = paragraph(text);
  return shown ? [leaf(id, { text: { _0: shown } })] : [];
}

/** Parses a https://github.com/ URL that follows the host's strict open_url rules. */
function safeGitHubPath(url: string, allowFragment: boolean): readonly string[] | null {
  if (url.length > MAX_URL_LENGTH || !url.startsWith(GITHUB_ORIGIN)) return null;
  const rest = url.slice(GITHUB_ORIGIN.length);
  if (rest === '' || rest.includes('?') || rest.includes('%')) return null;
  const hash = rest.indexOf('#');
  let rawPath = rest;
  if (hash !== -1) {
    if (!allowFragment) return null;
    const fragment = rest.slice(hash + 1);
    if (!PATH_SEGMENT.test(fragment)) return null;
    rawPath = rest.slice(0, hash);
  }
  if (rawPath === '' || rawPath.startsWith('/') || rawPath.endsWith('/')) return null;
  const parts = rawPath.split('/');
  if (parts.some((part) => !PATH_SEGMENT.test(part) || part === '.' || part === '..')) return null;
  return parts;
}

function safeRepoParts(repo: string): readonly [string, string] | null {
  const parts = repo.split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  if (!owner || !name || !PATH_SEGMENT.test(owner) || !PATH_SEGMENT.test(name)) return null;
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  return [owner, name];
}

function samePrefix(parts: readonly string[], prefix: readonly string[], caseInsensitive: boolean): boolean {
  if (parts.length < prefix.length) return false;
  return prefix.every((segment, index) => {
    const actual = parts[index];
    if (actual === undefined) return false;
    return caseInsensitive ? actual.toLowerCase() === segment.toLowerCase() : actual === segment;
  });
}

function safeGitHubUrl(url: string, github: GitHubFacts, boardReadable: boolean): string | null {
  const parts = safeGitHubPath(url, true);
  if (!parts) return null;
  const repoParts = safeRepoParts(github.repo);
  if (repoParts && samePrefix(parts, repoParts, true)) return url;
  if (boardReadable && github.board) {
    const boardParts = safeGitHubPath(github.board.url, false);
    if (boardParts && samePrefix(parts, boardParts, false)) return url;
    if (!boardParts && url === github.board.url && safeGitHubPath(github.board.url, true)) return url;
  }
  return null;
}

function repoUrl(github: GitHubFacts, boardReadable: boolean, suffix: string): string | null {
  if (!safeRepoParts(github.repo)) return null;
  return safeGitHubUrl(`${GITHUB_ORIGIN}${github.repo}/${suffix}`, github, boardReadable);
}

const isUnread = (entries: readonly Unread[], field: string): boolean => entries.some((entry) => entry.field === field);
const displayValue = (raw: string | undefined): string | undefined => {
  const trimmed = raw?.trim() ?? '';
  return trimmed === '' || GRAPHQL_ID.test(trimmed) ? undefined : trimmed;
};

interface StepLink {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}

interface StepGitHubSummary {
  readonly issue: GitHubIssue | undefined;
  readonly issueUrl: string | null;
  readonly factsParts: readonly string[];
  readonly driftNotes: readonly string[];
  readonly detailLinks: readonly StepLink[];
}

interface GitHubContext {
  readonly github: GitHubFacts | undefined;
  readonly boardReadable: boolean;
  readonly boardUrl: string | null;
  readonly wikiUrl: string | null;
  readonly latestRelease: Release | undefined;
  readonly notice: string | undefined;
  readonly steps: ReadonlyMap<string, StepGitHubSummary>;
}

function humanField(field: string): string {
  const known = FIELD_NAMES[field];
  if (known) return known;
  return GRAPHQL_ID.test(field) ? 'GitHub data' : field;
}

function formatDegradedNotice(github: GitHubFacts, issues: readonly GitHubIssue[]): string | undefined {
  const seen = new Map<string, UnreadReason>();
  for (const entry of github.unread) if (!seen.has(entry.field)) seen.set(entry.field, entry.reason);
  for (const issue of issues) {
    for (const entry of issue.unread) if (!seen.has(entry.field)) seen.set(entry.field, entry.reason);
  }
  if (seen.size > 0) {
    const boardReason = seen.get('board');
    if (seen.size === 1 && boardReason === 'denied') {
      return 'GitHub project board could not be read (project scope denied). Showing available issue facts.';
    }
    if (seen.size === 2 && boardReason === 'denied' && seen.get('item') === 'denied') {
      return 'GitHub project board could not be read (project scope denied). Showing available issue facts.';
    }
    const parts = [...seen.entries()].slice(0, 4).map(([field, reason]) => `${humanField(field)} (${reason})`);
    const more = seen.size > 4 ? ` and ${seen.size - 4} more` : '';
    return `Some GitHub facts could not be read: ${parts.join(', ')}${more}. Showing available facts.`;
  }
  if (!github.issuesComplete) return 'GitHub issue scan is incomplete. Showing available facts.';
  return undefined;
}

function findSharedBoardItems(issues: readonly GitHubIssue[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const issue of issues) {
    if (isUnread(issue.unread, 'item')) continue;
    for (const item of issue.item ?? []) (seen.has(item.id) ? shared : seen).add(item.id);
  }
  return shared;
}

function boardFieldValue(item: BoardItem | undefined, fieldName: string): string | undefined {
  if (!item) return undefined;
  const target = projectWord(fieldName);
  return displayValue(item.values.find(({ field }) => projectWord(field) === target)?.value);
}

function boardIterationValue(item: BoardItem | undefined, board: Board | undefined): string | undefined {
  if (!item) return undefined;
  const iterationFields = board?.fields.filter(({ kind }) => kind === 'iteration').map(({ name }) => projectWord(name)) ?? [];
  for (const key of iterationFields) {
    const value = displayValue(item.values.find(({ field }) => projectWord(field) === key)?.value);
    if (value) return value;
  }
  return boardFieldValue(item, 'Iteration');
}

function familyWords(labels: readonly string[], family: 'status' | 'tier' | 'horizon'): readonly string[] {
  const prefix = `${family}:`;
  return [...new Set(labels.filter((name) => STANDARD.has(name) && name.startsWith(prefix)).map((name) => name.slice(prefix.length)))];
}

function formatPrRef(pr: PullRequest, repo: string): string {
  return pr.repo.toLowerCase() === repo.toLowerCase() ? `#${pr.number}` : `${pr.repo}#${pr.number}`;
}

function formatPullRequests(prs: readonly PullRequest[], repo: string): string | undefined {
  if (prs.length === 0) return undefined;
  const ordered = [
    ...prs.filter(({ state }) => state === 'merged'),
    ...prs.filter(({ state }) => state === 'open'),
    ...prs.filter(({ state }) => state === 'closed'),
  ];
  const shown = ordered.slice(0, 2).map((pr) => `PR ${formatPrRef(pr, repo)} ${pr.state}`);
  return ordered.length > 2 ? `${shown.join(', ')} (+${ordered.length - 2} more)` : shown.join(', ');
}

function formatSubIssues(
  subIssues: readonly IssueRef[],
  byKey: ReadonlyMap<string, GitHubIssue>,
  fallbackStates: ReadonlyMap<number, 'open' | 'closed'>,
  ownRepo: string,
): string | undefined {
  if (subIssues.length === 0) return undefined;
  const seen = new Set<string>();
  let total = 0;
  let known = 0;
  let closed = 0;
  for (const ref of subIssues) {
    const key = issueKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    total += 1;
    const state = byKey.get(key)?.state ?? (ref.repo.toLowerCase() === ownRepo ? fallbackStates.get(ref.number) : undefined);
    if (state !== undefined) {
      known += 1;
      if (state === 'closed') closed += 1;
    }
  }
  if (known === total) return `${closed}/${total} sub-issues closed`;
  if (known > 0) return `${closed}/${known} of ${total} sub-issues closed`;
  return `${total} ${total === 1 ? 'sub-issue' : 'sub-issues'}`;
}

function pickLatestRelease(releases: readonly Release[] | undefined): Release | undefined {
  if (!releases || releases.length === 0) return undefined;
  let latest = releases[0];
  for (const release of releases.slice(1)) {
    if (latest && release.publishedAt > latest.publishedAt) latest = release;
  }
  return latest;
}

function findMatchingRelease(milestone: string | undefined, releases: readonly Release[] | undefined): Release | undefined {
  if (!milestone || !releases || releases.length === 0) return undefined;
  const target = milestone.trim().toLowerCase();
  if (target === '') return undefined;
  const stripped = target.startsWith('v') ? target.slice(1) : target;
  return releases.find(({ tag }) => {
    const lower = tag.trim().toLowerCase();
    return lower === target || (lower.startsWith('v') ? lower.slice(1) : lower) === stripped;
  });
}

function buildGitHubContext(roadmap: Roadmap, facts: RepositoryFacts | undefined): GitHubContext {
  if (!roadmap.initialized) {
    return { github: undefined, boardReadable: false, boardUrl: null, wikiUrl: null, latestRelease: undefined, notice: undefined, steps: new Map() };
  }
  if (!facts) {
    return {
      github: undefined, boardReadable: false, boardUrl: null, wikiUrl: null, latestRelease: undefined,
      notice: 'GitHub facts are unavailable. Showing the saved roadmap offline.', steps: new Map(),
    };
  }
  const { github } = facts;
  if (!github) {
    return {
      github: undefined, boardReadable: false, boardUrl: null, wikiUrl: null, latestRelease: undefined,
      notice: 'GitHub is unavailable. Showing the saved roadmap offline.', steps: new Map(),
    };
  }
  if (roadmap.repoSlug !== '' && github.repo.toLowerCase() !== roadmap.repoSlug.toLowerCase()) {
    return {
      github: undefined, boardReadable: false, boardUrl: null, wikiUrl: null, latestRelease: undefined,
      notice: 'GitHub facts belong to another repository. Showing the saved roadmap offline.', steps: new Map(),
    };
  }

  const ownRepo = github.repo.toLowerCase();
  const boardReadable = !isUnread(github.unread, 'board');
  const board = boardReadable ? github.board : undefined;
  const releasesReadable = !isUnread(github.unread, 'releases');
  const releases = releasesReadable ? github.releases : undefined;
  const latestRelease = pickLatestRelease(releases);
  const boardUrl = board ? safeGitHubUrl(board.url, github, true) : null;
  const wikiUrl = !INACTIVE_WIKI_STATES.has(roadmap.trajectory.wikiProjectionState) ? repoUrl(github, boardReadable, 'wiki') : null;

  const byKey = new Map<string, GitHubIssue>();
  for (const issue of github.issues) {
    const key = issueKey(issue);
    if (!byKey.has(key)) byKey.set(key, issue);
  }
  const fallbackStates = new Map<number, 'open' | 'closed'>(facts.issues.map(({ number, state }) => [number, state]));
  const sharedItems = findSharedBoardItems(github.issues);

  const claims = new Map<string, number>();
  for (const { issueNumber } of roadmap.steps) {
    if (issueNumber !== undefined) {
      const key = issueKey({ repo: github.repo, number: issueNumber });
      claims.set(key, (claims.get(key) ?? 0) + 1);
    }
  }
  const marked = new Map<string, GitHubIssue[]>();
  for (const issue of github.issues) {
    if (issue.stepID === undefined || issue.repo.toLowerCase() !== ownRepo) continue;
    const list = marked.get(issue.stepID);
    if (list) list.push(issue);
    else marked.set(issue.stepID, [issue]);
  }

  const matchedByStep = new Map<string, GitHubIssue>();
  const issueByStep = new Map<string, IssueRef>();
  const stepByIssue = new Map<string, string>();
  const claimConflicts = new Set<string>();

  for (const step of roadmap.steps) {
    if (step.issueNumber !== undefined) {
      const key = issueKey({ repo: github.repo, number: step.issueNumber });
      if ((claims.get(key) ?? 0) > 1) {
        claimConflicts.add(step.id);
        continue;
      }
      const issue = byKey.get(key);
      if (issue) {
        matchedByStep.set(step.id, issue);
        issueByStep.set(step.id, { repo: issue.repo, number: issue.number });
        stepByIssue.set(key, step.id);
      }
    } else {
      const candidates = marked.get(step.id) ?? [];
      const [first, second] = candidates;
      if (first && !second && !claims.has(issueKey(first)) && !isUnread(first.unread, 'labels') && first.labels?.includes(STEP_LABEL)) {
        matchedByStep.set(step.id, first);
        issueByStep.set(step.id, { repo: first.repo, number: first.number });
        stepByIssue.set(issueKey(first), step.id);
      }
    }
  }

  const ideaByStep = new Map<string, Idea>(roadmap.ideas.map((idea) => [idea.id, idea]));
  const stepSummaries = new Map<string, StepGitHubSummary>();

  for (const step of roadmap.steps) {
    const issue = matchedByStep.get(step.id);
    const factsParts: string[] = [];
    const driftNotes: string[] = [];
    const detailLinks: StepLink[] = [];
    const pushLink = (id: string, title: string, url: string | null): void => {
      if (url && detailLinks.length < MAX_STEP_LINKS) detailLinks.push({ id, label: title, url });
    };

    if (claimConflicts.has(step.id) && step.issueNumber !== undefined) {
      driftNotes.push(`issue #${step.issueNumber} shared by multiple steps`);
    } else if (!issue) {
      if (step.issueNumber !== undefined) {
        factsParts.push(github.issuesComplete ? `#${step.issueNumber} missing` : `#${step.issueNumber} unread`);
        if (github.issuesComplete) driftNotes.push(`issue #${step.issueNumber} missing`);
      }
    } else {
      const sameRepo = issue.repo.toLowerCase() === ownRepo;
      const issueUrl = sameRepo && issue.number > 0 ? repoUrl(github, boardReadable, `issues/${issue.number}`) : null;
      factsParts.push(sameRepo ? `#${issue.number} ${issue.state}` : `${issue.repo}#${issue.number} ${issue.state}`);
      pushLink('open-issue', `Open #${issue.number}`, issueUrl);

      if (step.issueNumber !== undefined && issue.stepID !== undefined && issue.stepID !== step.id) {
        driftNotes.push(`issue marks ${issue.stepID}`);
      } else if (step.issueNumber === undefined) {
        driftNotes.push(`issue #${issue.number} not linked`);
      }

      if (step.status === 'shipped' && issue.state === 'open') driftNotes.push('issue open');
      else if (step.status !== 'shipped' && step.status !== 'superseded' && issue.state === 'closed') driftNotes.push('issue closed');

      const itemReadable = boardReadable && !isUnread(issue.unread, 'item');
      const rawItem = itemReadable ? issue.item?.[0] : undefined;
      const itemShared = rawItem !== undefined && sharedItems.has(rawItem.id);
      if (itemShared) driftNotes.push('shared board item');
      const item = itemShared ? undefined : rawItem;

      const boardStatus = boardFieldValue(item, 'Status');
      const boardIteration = boardIterationValue(item, board);
      const boardTier = boardFieldValue(item, 'Tier');
      const boardHorizon = boardFieldValue(item, 'Horizon');
      const boardEffort = boardFieldValue(item, 'Effort');
      if (boardStatus) factsParts.push(`Board: ${boardStatus}`);
      if (boardIteration) factsParts.push(`Iteration: ${boardIteration}`);

      const notedFields = new Set<string>();
      if (boardStatus && !showsValue('Status', step.status, boardStatus)) {
        driftNotes.push(`board Status ${boardStatus}`);
        notedFields.add('status');
      }
      if (boardTier && !showsValue('Tier', step.tier, boardTier)) {
        driftNotes.push(`board Tier ${boardTier}`);
        notedFields.add('tier');
      }
      if (boardHorizon && !showsValue('Horizon', step.horizon, boardHorizon)) {
        driftNotes.push(`board Horizon ${boardHorizon}`);
        notedFields.add('horizon');
      }
      const stepEffort = EFFORTS[step.effort - 1];
      if (boardEffort && stepEffort && !showsValue('Effort', stepEffort, boardEffort)) {
        driftNotes.push(`board Effort ${boardEffort}`);
        notedFields.add('effort');
      }

      if (!isUnread(issue.unread, 'labels') && issue.labels) {
        const statusWords = familyWords(issue.labels, 'status');
        if (statusWords.length > 1) driftNotes.push('conflicting status labels');
        else if (statusWords[0] && statusWords[0] !== step.status && !notedFields.has('status')) driftNotes.push(`label status:${statusWords[0]}`);
        else if ((step.status === 'blocked' || step.status === 'parked') && statusWords.length === 0 && !notedFields.has('status')) {
          driftNotes.push(`missing label status:${step.status}`);
        }

        const tierWords = familyWords(issue.labels, 'tier');
        if (tierWords.length > 1) driftNotes.push('conflicting tier labels');
        else if (tierWords[0] && tierWords[0] !== step.tier && !notedFields.has('tier')) driftNotes.push(`label tier:${tierWords[0]}`);

        const horizonWords = familyWords(issue.labels, 'horizon');
        if (horizonWords.length > 1) driftNotes.push('conflicting horizon labels');
        else if (horizonWords[0] && horizonWords[0] !== step.horizon && !notedFields.has('horizon')) driftNotes.push(`label horizon:${horizonWords[0]}`);
      }

      if (!isUnread(issue.unread, 'blockedBy') && issue.blockedBy) {
        const localLinked = new Set(step.dependsOn.filter((id) => issueByStep.has(id)));
        const remoteLinked = new Set(blockerSteps(issue.blockedBy, stepByIssue));
        if (localLinked.size !== remoteLinked.size || [...localLinked].some((id) => !remoteLinked.has(id))) {
          driftNotes.push('blockers differ');
        }
      }

      if (!isUnread(issue.unread, 'subIssues') && issue.subIssues) {
        const progress = formatSubIssues(issue.subIssues, byKey, fallbackStates, ownRepo);
        if (progress) factsParts.push(progress);
      }

      if (!isUnread(issue.unread, 'pullRequests') && issue.pullRequests) {
        const orderedPrs = [
          ...issue.pullRequests.filter(({ state }) => state === 'merged'),
          ...issue.pullRequests.filter(({ state }) => state === 'open'),
          ...issue.pullRequests.filter(({ state }) => state === 'closed'),
        ];
        const prSummary = formatPullRequests(orderedPrs, github.repo);
        if (prSummary) factsParts.push(prSummary);
        const seenPrUrls = new Set<string>();
        let prLinkIndex = 0;
        for (const pr of orderedPrs) {
          if (prLinkIndex >= 2) break;
          if (pr.repo.toLowerCase() === ownRepo && pr.number > 0) {
            const prUrl = repoUrl(github, boardReadable, `pull/${pr.number}`);
            if (prUrl && !seenPrUrls.has(prUrl)) {
              seenPrUrls.add(prUrl);
              pushLink(`open-pr-${prLinkIndex}`, `Open PR #${pr.number}`, prUrl);
              prLinkIndex += 1;
            }
          }
        }
      }

      const matchedRelease = findMatchingRelease(issue.milestone, releases);
      if (matchedRelease) {
        factsParts.push(`Release ${matchedRelease.tag}`);
        pushLink('open-release', `Release ${matchedRelease.tag}`, repoUrl(github, boardReadable, `releases/tag/${matchedRelease.tag}`));
      }

      const idea = ideaByStep.get(step.id);
      if (idea?.discussionNumber && idea.discussionNumber > 0) {
        pushLink('open-discussion', `Discussion #${idea.discussionNumber}`, repoUrl(github, boardReadable, `discussions/${idea.discussionNumber}`));
      }

      stepSummaries.set(step.id, { issue, issueUrl, factsParts, driftNotes, detailLinks });
      continue;
    }

    const idea = ideaByStep.get(step.id);
    if (idea?.discussionNumber && idea.discussionNumber > 0) {
      pushLink('open-discussion', `Discussion #${idea.discussionNumber}`, repoUrl(github, boardReadable, `discussions/${idea.discussionNumber}`));
    }
    stepSummaries.set(step.id, { issue: undefined, issueUrl: null, factsParts, driftNotes, detailLinks });
  }

  return {
    github,
    boardReadable,
    boardUrl,
    wikiUrl,
    latestRelease,
    notice: formatDegradedNotice(github, [...matchedByStep.values()]),
    steps: stepSummaries,
  };
}

interface Page<T> {
  readonly page: number;
  readonly pageCount: number;
  /** Each item with its position in the whole list. */
  readonly rows: readonly (readonly [T, number])[];
}

function paged<T>(items: readonly T[], { page: wanted, pageSize }: PanelView): Page<T> {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(wanted, pageCount - 1);
  const first = page * pageSize;
  return { page, pageCount, rows: items.slice(first, first + pageSize).map((item, index) => [item, first + index] as const) };
}

interface Screen {
  readonly page: number;
  readonly pageCount: number;
  readonly nodes: readonly PanelNode[];
  readonly actions: readonly PanelAction[];
}

const open = (index: number, stepID: string, { pageSize }: PanelView): PanelAction =>
  ({ control: `open-${index}`, render_panel: { view: { screen: 'step', page: 0, pageSize, stepID } } });

function stepsScreen({ steps }: Roadmap, view: PanelView, context: GitHubContext, fixedNodes: number): Screen {
  const { page, pageCount, rows } = paged(steps, view);
  if (steps.length === 0) return { page, pageCount, nodes: [note('empty', 'The roadmap has no steps yet. Ask the Assistant to add some.')], actions: [] };
  const shipped = steps.filter(({ status }) => status === 'shipped').length;
  const heading = context.latestRelease
    ? `Steps: ${shipped} of ${steps.length} shipped · Latest release ${context.latestRelease.tag}`
    : `Steps: ${shipped} of ${steps.length} shipped`;
  const linkableCount = rows.filter(([step]) => context.steps.get(step.id)?.issueUrl).length;
  const includeRowLinks = fixedNodes + 1 + rows.length * 5 + linkableCount <= MAX_PANEL_NODES;

  const actions: PanelAction[] = [];
  const rowNodes = rows.map(([step, index]) => {
    const { id, title, horizon, humanPin, status } = step;
    const summary = context.steps.get(id);
    const detailParts = [
      id,
      HORIZON[horizon],
      ...(humanPin ? ['Pinned'] : []),
      ...(summary ? summary.factsParts : []),
      ...(summary && summary.driftNotes.length > 0 ? [`Drift: ${summary.driftNotes.join(', ')}`] : []),
    ];
    const issueButton: readonly PanelNode[] = includeRowLinks && summary?.issue && summary.issueUrl
      ? [button(`open-issue-${index}`, `Issue #${summary.issue.number}`)]
      : [];
    if (includeRowLinks && summary?.issueUrl) {
      actions.push({ control: `open-issue-${index}`, open_url: { url: summary.issueUrl } });
    }
    actions.push(open(index, id, view));
    return row(`row-${index}`, [
      label(`title-${index}`, title),
      note(`detail-${index}`, detailParts.join(' · ')),
      light(`status-${index}`, STATUS[status]),
      ...issueButton,
      button(`open-${index}`, 'Open'),
    ]);
  });

  return { page, pageCount, nodes: [section('steps', heading, rowNodes)], actions };
}

function objectivesScreen({ trajectory, objectives }: Roadmap, view: PanelView): Screen {
  const { page, pageCount, rows } = paged(objectives, view);
  const vision = prose('vision', trajectory.vision);
  const nonGoals = prose('non-goals', trajectory.nonGoals.slice(0, TEXT_LENGTH).map((goal) => `• ${goal}`).join('\n'));
  return {
    page, pageCount, actions: [],
    nodes: [
      section('vision-section', 'Vision', vision.length > 0 ? vision : [note('no-vision', 'No vision is set.')]),
      ...(nonGoals.length > 0 ? [section('non-goals-section', 'Non-goals', nonGoals)] : []),
      section('objectives', 'Objectives', rows.length > 0 ? rows.map(([{ id, title, shipped, total }, index]) => row(`row-${index}`, [
        label(`title-${index}`, title), note(`detail-${index}`, `${id} · ${shipped} of ${total} steps shipped`),
      ])) : [note('no-objectives', 'No objectives are set.')]),
    ],
  };
}

function ideasScreen({ ideas, steps }: Roadmap, view: PanelView, context: GitHubContext): Screen {
  // The host can keep an idea after its step moves on.
  const waiting = new Set(steps.filter(({ status }) => status === 'idea').map(({ id }) => id));
  const { page, pageCount, rows } = paged(ideas.filter(({ id }) => waiting.has(id)), view);
  if (rows.length === 0) return { page, pageCount, nodes: [note('empty', 'There are no open ideas.')], actions: [] };
  const actions: PanelAction[] = [];
  const rowNodes = rows.map(([{ id, title, splitNeedsHuman, discussionNumber }, index]) => {
    const discussionUrl = context.github && discussionNumber && discussionNumber > 0
      ? repoUrl(context.github, context.boardReadable, `discussions/${discussionNumber}`)
      : null;
    if (discussionUrl) actions.push({ control: `open-discussion-${index}`, open_url: { url: discussionUrl } });
    actions.push(open(index, id, view));
    return row(`row-${index}`, [
      label(`title-${index}`, title),
      note(`detail-${index}`, splitNeedsHuman ? `${id} · Needs your decision` : id),
      ...(discussionUrl && discussionNumber ? [button(`open-discussion-${index}`, `Discussion #${discussionNumber}`)] : []),
      button(`open-${index}`, 'Open'),
    ]);
  });
  return { page, pageCount, nodes: [section('ideas', 'Ideas', rowNodes)], actions };
}

interface Controls {
  readonly nodes: readonly PanelNode[];
  readonly actions: readonly PanelAction[];
}

function ideaControls({ id, tier }: Step): Controls {
  const choices: readonly (readonly [SteerAction, string])[] = [['promote', 'Promote'], ...(tier === 'maybe-later' ? [] : [['defer', 'Defer'] as const]), ['park', 'Park']];
  return {
    nodes: choices.map(([action, title]) => button(action, title)),
    actions: choices.map(([action]) => ({ control: action, steer_idea: { ideaID: id, action } })),
  };
}

function verify({ id }: Step, control: string, verifiedCriteriaIndices: readonly number[], markShipped: boolean): PanelAction {
  return { control, verify_ship: { command: { stepID: id, verifiedCriteriaIndices, markShipped } } };
}

/** upsert_step replaces the whole step, so each edit repeats the fields that stay the same. */
function editControls(step: Step, verified: readonly number[]): Controls {
  const { verifiedCriteriaIndices: _verified, issueNumber: _issue, ...same } = step;
  const change = (fields: Partial<StepPlan>): { readonly upsert_step: { readonly command: EditCommand } } => ({ upsert_step: { command: { ...same, ...fields } } });
  const statuses = STATUS_CHOICES.filter((status) => status !== step.status);
  const horizons = HORIZON_CHOICES.filter((horizon) => horizon !== step.horizon);
  const complete = step.exitCriteria.length > 0 && verified.length === step.exitCriteria.length;
  return {
    nodes: [
      leaf('status-choice', { choice: { prompt: 'Status', options: statuses.map((id) => ({ id, label: STATUS[id][1] })), action: 'Change status' } }),
      leaf('horizon-choice', { choice: { prompt: 'Horizon', options: horizons.map((id) => ({ id, label: HORIZON[id] })), action: 'Change horizon' } }),
      button('pin', step.humanPin ? 'Unpin' : 'Pin'), ...(complete ? [button('ship', 'Mark shipped')] : []),
    ],
    actions: [
      ...statuses.map((status) => ({ control: 'status-choice', option: status, ...change({ status }) })),
      ...horizons.map((horizon) => ({ control: 'horizon-choice', option: horizon, ...change({ horizon }) })),
      { control: 'pin', ...change({ humanPin: !step.humanPin }) }, ...(complete ? [verify(step, 'ship', verified, true)] : []),
    ],
  };
}

/** Up to 9 edits repeat the whole step, and up to 17 repeat the verified criteria. A worker envelope escapes them twice. */
function tooLongToEdit(step: Step, verified: readonly number[]): boolean {
  const size = (value: object): number => utf8Length(JSON.stringify(JSON.stringify(value)));
  return 9 * size({ ...step, verifiedCriteriaIndices: [] }) + 17 * size(verified) > EDIT_BYTES;
}

const TOO_LONG: Controls = { nodes: [note('too-long', 'This step is too long to edit here.')], actions: [] };

function stepScreen(step: Step, view: PanelView, context: GitHubContext): Screen {
  const { id, title, summary, status, horizon, humanPin, issueNumber, dependsOn, exitCriteria } = step;
  const { page, pageCount, rows } = paged(exitCriteria, view);
  const met = new Set(step.verifiedCriteriaIndices);
  const verified = exitCriteria.map((_, index) => index).filter((index) => met.has(index));
  const finished = status === 'shipped' || status === 'superseded';
  const locked = finished || status === 'idea' || tooLongToEdit(step, verified);
  const controls: Controls = finished ? { nodes: [], actions: [] } : status === 'idea' ? ideaControls(step) : locked ? TOO_LONG : editControls(step, verified);
  const unmet = locked ? [] : rows.map(([, index]) => index).filter((index) => !met.has(index));
  const gh = context.steps.get(id);
  const facts = [id, HORIZON[horizon], ...(humanPin ? ['Pinned'] : []), ...(issueNumber === undefined ? [] : [`Issue #${issueNumber}`])];
  const githubNodes: PanelNode[] = [];
  const githubActions: PanelAction[] = [];
  if (gh) {
    if (gh.factsParts.length > 0) githubNodes.push(note('step-github', `GitHub: ${gh.factsParts.join(' · ')}`));
    if (gh.driftNotes.length > 0) githubNodes.push(note('step-drift', `Disagrees with GitHub: ${gh.driftNotes.join(', ')}`));
    if (gh.detailLinks.length > 0) {
      githubNodes.push(row('step-links', gh.detailLinks.map((link) => button(link.id, link.label))));
      for (const link of gh.detailLinks) githubActions.push({ control: link.id, open_url: { url: link.url } });
    }
  }
  return {
    page, pageCount,
    nodes: [
      section('step', 'Step', [
        row('step-head', [label('step-title', title), light('step-status', STATUS[status])]),
        note('step-facts', facts.join(' · ')),
        ...githubNodes,
        ...prose('step-summary', summary),
        ...(dependsOn.length > 0 ? [note('step-depends', `Depends on ${dependsOn.slice(0, LABEL_START).join(', ')}`)] : []),
      ]),
      section('criteria', 'Exit criteria', rows.length > 0 ? rows.map(([text, index]) => row(`criterion-${index}`, [
        label(`criterion-text-${index}`, text), light(`criterion-state-${index}`, met.has(index) ? ['ok', 'Verified'] : ['neutral', 'Not verified']),
        ...(unmet.includes(index) ? [button(`verify-${index}`, 'Mark verified')] : []),
      ])) : [note('no-criteria', 'This step has no exit criteria, so it cannot be shipped.')]),
      ...(controls.nodes.length > 0 ? [section('changes', 'Changes', controls.nodes)] : []),
    ],
    // The operation replaces the whole list, so each action repeats what is already verified.
    actions: [...githubActions, ...unmet.map((index) => verify(step, `verify-${index}`, [...verified, index].sort((a, b) => a - b), false)), ...controls.actions],
  };
}

function drawScreen(roadmap: Roadmap, view: PanelView, context: GitHubContext, fixedNodes: number): Screen {
  if (!roadmap.initialized) return { page: 0, pageCount: 1, nodes: [note('empty', 'This project has no roadmap yet. Ask the Assistant to set up Northstar.')], actions: [] };
  switch (view.screen) {
    case 'roadmap': return stepsScreen(roadmap, view, context, fixedNodes);
    case 'objectives': return objectivesScreen(roadmap, view);
    case 'ideas': return ideasScreen(roadmap, view, context);
    case 'step': {
      const step = roadmap.steps.find(({ id }) => id === view.stepID);
      if (!step) throw new Refusal('NOT_FOUND', `The roadmap has no step ${view.stepID}.`);
      return stepScreen(step, view, context);
    }
  }
}

const uses = (node: PanelNode, kind: string): boolean => Object.hasOwn(node.content, kind) || node.children.some((child) => uses(child, kind));

/** Names the oldest panel version that has every kind of node in use. */
function panelContract(root: PanelNode): Panel['panel']['contract'] {
  if (uses(root, 'text')) return 'ade/panel@0.4';
  return uses(root, 'light') || uses(root, 'choice') ? 'ade/panel@0.2' : 'ade/panel@0.1';
}

function countNodes(nodes: readonly PanelNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countNodes(node.children), 0);
}

export function drawPanel(roadmap: Roadmap, view: PanelView, facts?: RepositoryFacts): Panel {
  const context = buildGitHubContext(roadmap, facts);
  const links = roadmap.initialized ? LINKS.filter(([screen]) => screen !== view.screen) : [];
  const menu = links.length > 0 ? [row('screens', links.map(([screen, title]) => button(`show-${screen}`, title)))] : [];
  const githubBarButtons: PanelNode[] = [];
  const githubBarActions: PanelAction[] = [];
  if (roadmap.initialized && context.github) {
    githubBarButtons.push(button('sync-github', 'Sync GitHub'));
    githubBarActions.push({ control: 'sync-github', sync_github: EMPTY });
    if (context.boardUrl) {
      githubBarButtons.push(button('open-board', 'Open board'));
      githubBarActions.push({ control: 'open-board', open_url: { url: context.boardUrl } });
    }
    if (context.wikiUrl) {
      githubBarButtons.push(button('open-wiki', 'Open wiki'));
      githubBarActions.push({ control: 'open-wiki', open_url: { url: context.wikiUrl } });
    }
  }
  const githubBar = githubBarButtons.length > 0 ? [row('github-bar', githubBarButtons)] : [];
  const notice = context.notice ? [note('github-notice', context.notice)] : [];
  const fixedNodes = 1 + countNodes(menu) + countNodes(githubBar) + countNodes(notice);
  const { page, pageCount, nodes, actions } = drawScreen(roadmap, view, context, fixedNodes);
  const root: PanelNode = { id: 'northstar', content: { column: EMPTY }, children: [...menu, ...githubBar, ...notice, ...nodes] };
  return {
    baseRevision: roadmap.revision, page, pageCount, panel: { contract: panelContract(root), revision: roadmap.revision, root },
    actions: [
      ...links.map(([screen]): PanelAction => ({ control: `show-${screen}`, render_panel: { view: { screen, page: 0, pageSize: view.pageSize } } })),
      ...githubBarActions,
      ...actions,
    ],
  };
}
