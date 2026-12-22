// Converts the files of a Northstar roadmap branch into the contract's roadmap.
// The caller reads the files, so it decides where they are. The binary does not include this module yet.

import { parseRegistryMarkdown, parseTrajectoryNorthStars } from '../lib/core/registry-codec.mts';
import { parseStoreMarker } from '../lib/core/storage.mts';
import { EFFORTS, STORE_MARKER_FILE, type RoadmapRegistry, type RoadmapStep, type StepImpact } from '../lib/core/types.mts';
import { OPERATION_INPUTS, parseInput, Refusal, type Idea, type Objective, type Roadmap, type Step } from './roadmap-contract.mts';
import { OPERATIONS } from './roadmap-operations.mts';

export interface RoadmapImport {
  readonly repoSlug: string;
  readonly repoPath: string;
  /** The revision number that the host gives the imported roadmap. */
  readonly revision: number;
  /** The ID of the provider that the host uses for this roadmap. */
  readonly providerID: string;
  /** Where the host found the files. */
  readonly branch: string;
  readonly sha: string;
  /** The text of .northstar/store.json, Roadmap-Registry.md and Trajectory.md. */
  readonly marker: string;
  readonly registry: string;
  readonly trajectory: string;
}

/** The provider reads both 2 and 3 as Medium. */
const IMPACT_NUMBERS: Readonly<Record<StepImpact, number>> = { Low: 1, Medium: 3, High: 4, Transformative: 5 };

/** Returns the text below the first second-level heading that starts with these words. */
function section(markdown: string, heading: string): string {
  const [, ...parts] = `\n${markdown}`.split(/\n## +/);
  const found = parts.find((part) => part.toLowerCase().startsWith(heading.toLowerCase())) ?? '';
  return found.split('\n').slice(1).join('\n').trim();
}

/** A bullet continues on the indented lines below it. */
function bullets(text: string): readonly string[] {
  return text.split(/^[-*] +/m).slice(1).map((item) => (item.split(/\n(?!\s+\S)/)[0] ?? '').replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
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

function readRegistry(markdown: string): RoadmapRegistry {
  try {
    return parseRegistryMarkdown(markdown);
  } catch {
    throw new Refusal('INVALID_PARAMS', 'Roadmap-Registry.md could not be read.');
  }
}

/** The host must also keep the original files. The contract has no place for some of their fields, such as rationale and risk. */
export function importRoadmap(source: RoadmapImport): Roadmap {
  const { repoSlug, repoPath, revision, providerID, branch, sha } = source;
  if (parseStoreMarker(source.marker)?.repo !== repoSlug) throw new Refusal('INVALID_PARAMS', `${STORE_MARKER_FILE} does not name ${repoSlug}.`);
  const registry = readRegistry(source.registry.replaceAll('\r\n', '\n'));
  if (registry.repo !== repoSlug) throw new Refusal('INVALID_PARAMS', 'The registry belongs to another repository.');

  const trajectory = source.trajectory.replaceAll('\r\n', '\n');
  // The trajectory belongs to people, so its objectives win.
  const written = parseTrajectoryNorthStars(trajectory);
  const objectives = (written.length > 0 ? written : registry.north_stars)
    .map(({ id, title }): Objective => ({ id, title, total: 0, shipped: 0, inProgress: 0, ready: 0, blocked: 0, percent: 0, health: '' }));
  const roadmap: Roadmap = {
    revision, repoSlug, repoPath, initialized: true,
    trajectory: {
      vision: section(trajectory, 'Ultimate Vision'), nonGoals: bullets(section(trajectory, 'Non-Goals')),
      decisionTriggers: bullets(section(trajectory, 'Decision Triggers')),
      // These files do not say whether a wiki copies them.
      canonicalBranch: branch, canonicalSha: sha, wikiProjectionState: 'unavailable',
    },
    objectives, steps: registry.steps.map(toStep), ideas: registry.steps.filter(({ status }) => status === 'idea').map(toIdea),
    providerId: providerID, usedFallback: false,
  };
  return OPERATIONS.load_workspace(parseInput(OPERATION_INPUTS.load_workspace, { repoPath, roadmap }), providerID);
}
