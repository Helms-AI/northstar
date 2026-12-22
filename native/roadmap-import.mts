// Converts the files of a Northstar roadmap branch into the contract's roadmap.
// The host reads the files, so it decides where they are.

import { parseRegistryMarkdown, parseTrajectoryNorthStars } from '../lib/core/registry-codec.mts';
import { parseStoreMarker } from '../lib/core/storage.mts';
import { EFFORTS, STORE_MARKER_FILE, type NorthStarObjective, type RoadmapRegistry, type RoadmapStep, type StepImpact } from '../lib/core/types.mts';
import { Refusal, type Idea, type ImportInput, type Objective, type Roadmap, type Step } from './roadmap-contract.mts';

/** The provider reads both 2 and 3 as Medium. */
const IMPACT_NUMBERS: Readonly<Record<StepImpact, number>> = { Low: 1, Medium: 3, High: 4, Transformative: 5 };

/** Returns the text below the first second-level heading that starts with these words. */
function section(markdown: string, heading: string): string {
  const [, ...parts] = `\n${markdown}`.split(/\n## +/);
  const found = parts.find((part) => part.toLowerCase().startsWith(heading.toLowerCase())) ?? '';
  return found.split('\n').slice(1).join('\n').trim();
}

/** A bullet continues on the indented lines below it. This reads one line at a time, which stays fast for very long lists. */
function bullets(text: string): readonly string[] {
  const items: string[][] = [];
  let open: string[] | undefined;
  for (const line of text.split('\n')) {
    if (/^[-*] /.test(line)) {
      open = [line.slice(2).trim()];
      items.push(open);
    } else if (/^[ \t]/.test(line) && line.trim() !== '') open?.push(line.trim());
    else open = undefined;
  }
  return items.map((lines) => lines.join(' ').trim()).filter(Boolean);
}

function toStep(step: RoadmapStep): Step {
  const { id, title, summary, tier, horizon, status, github } = step;
  return {
    id, title, summary, tier, horizon, status, objectiveIDs: step.north_stars, dependsOn: step.depends_on, exitCriteria: step.exit_criteria,
    // The files do not record which criteria are verified.
    verifiedCriteriaIndices: [], humanPin: step.human_pin, impact: IMPACT_NUMBERS[step.impact], effort: EFFORTS.indexOf(step.effort) + 1,
    ...(github.issue === null ? {} : { issueNumber: github.issue }),
  };
}

function toIdea({ id, title, summary, tier, github, consensus }: RoadmapStep): Idea {
  const { verdict, claude, codex, antigravity } = consensus;
  return {
    id, title, summary, tier, splitNeedsHuman: verdict === 'split-needs-human',
    agentPositions: Object.fromEntries(Object.entries({ claude, codex, antigravity }).filter(([, position]) => position !== '')),
    ...(github.discussion === null ? {} : { discussionNumber: github.discussion }),
  };
}

/** The three parts of the roadmap that come from the registry. */
type RegistryParts = Pick<Roadmap, 'objectives' | 'steps' | 'ideas'>;

function readRegistry(markdown: string, repoSlug: string, written: readonly NorthStarObjective[]): RegistryParts {
  let registry: RoadmapRegistry;
  let parts: RegistryParts;
  try {
    registry = parseRegistryMarkdown(markdown);
    // The trajectory belongs to people, so its objectives win.
    const objectives = (written.length > 0 ? written : registry.north_stars)
      .map(({ id, title }): Objective => ({ id, title, total: 0, shipped: 0, inProgress: 0, ready: 0, blocked: 0, percent: 0, health: '' }));
    parts = { objectives, steps: registry.steps.map(toStep), ideas: registry.steps.filter(({ status }) => status === 'idea').map(toIdea) };
  } catch {
    // A JSON registry can hold any value, so the conversion can fail too.
    throw new Refusal('INVALID_PARAMS', 'Roadmap-Registry.md could not be read.');
  }
  if (registry.repo !== repoSlug) throw new Refusal('INVALID_PARAMS', 'The registry belongs to another repository.');
  return parts;
}

/** The result still needs the contract's checks, because the files can hold any text. The host must also keep the original files. */
export function readRoadmapFiles(source: ImportInput): Roadmap {
  const { repoSlug, repoPath, revision, branch, sha } = source;
  if (parseStoreMarker(source.marker)?.repo !== repoSlug) throw new Refusal('INVALID_PARAMS', `${STORE_MARKER_FILE} does not name ${repoSlug}.`);
  const trajectory = source.trajectory.replaceAll('\r\n', '\n');
  return {
    revision, repoSlug, repoPath, initialized: true,
    trajectory: {
      vision: section(trajectory, 'Ultimate Vision'), nonGoals: bullets(section(trajectory, 'Non-Goals')),
      decisionTriggers: bullets(section(trajectory, 'Decision Triggers')),
      // These files do not say whether a wiki copies them.
      canonicalBranch: branch, canonicalSha: sha, wikiProjectionState: 'unavailable',
    },
    ...readRegistry(source.registry.replaceAll('\r\n', '\n'), repoSlug, parseTrajectoryNorthStars(trajectory)),
    providerId: '', usedFallback: false,
  };
}
