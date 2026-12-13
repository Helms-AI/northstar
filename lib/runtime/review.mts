import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { evaluateProposalVotes } from '../core/eip-orchestration.mts';
import { checkPayload } from '../core/repository-isolation.mts';
import type { AutonomyMode, MergeDelta, PeerMode, RoadmapRegistry, WikiProjectionMode } from '../core/types.mts';
import type { NorthstarRuntimeFacade } from './github-adapter.mts';
import { runSwarm, type SwarmResult } from './swarm.mts';

export interface ReviewRequest {
  readonly repoPath: string;
  readonly repo: string;
  readonly peerMode: PeerMode;
  readonly autonomyMode: AutonomyMode;
  readonly wikiMode: WikiProjectionMode;
  readonly focusPrompt?: string | undefined;
}

export interface ReviewPreview {
  readonly ok: boolean;
  readonly reviewId: string | null;
  readonly review: SwarmResult;
  readonly registry: RoadmapRegistry;
  readonly delta: MergeDelta;
  readonly error?: string;
}

export interface ReviewBlocked {
  readonly ok: false;
  readonly reviewId: null;
  readonly error: string;
}

interface ReviewSnapshot {
  readonly repo: string;
  readonly headSha: string;
  readonly baseRevision: string;
  readonly registry: RoadmapRegistry;
  readonly dossier: string;
}

interface ReviewedPlan {
  readonly id: string;
  readonly request: ReviewRequest;
  readonly evidenceHash: string;
  readonly baseRevision: string;
  readonly registry: RoadmapRegistry;
  readonly delta: MergeDelta;
}

function digest(data: string): string {
  return createHash('sha256').update(data).digest('hex');
}

function snapshot(runtime: NorthstarRuntimeFacade, request: ReviewRequest): ReviewSnapshot | ReviewBlocked {
  const data = runtime.harvest(request);
  if (!data.ok || !('registry' in data) || !data.storageRevision || !data.headSha || !data.wiki.trajectory ||
      data.wiki.registryParseError || !data.wiki.hasRegistry || data.storage.conflicts.length ||
      data.pendingImport || !data.evidenceAvailable || data.humanPinEvents.some(event => event.field === 'steering_conflict')) {
    return { ok: false, reviewId: null, error: 'Review requires a readable canonical registry, trajectory, HEAD and repository evidence. Resolve pending edits first.' };
  }
  const repo = data.repo.repo;
  // Exclude local paths, timestamps of the operation, access probes and linked project URLs.
  const { projects: _projects, ...github } = data.github;
  const evidence = {
    repo, baseRevision: data.storageRevision, headSha: data.headSha, trajectory: data.wiki.trajectory,
    registry: data.registry, github, git: data.git, keyDocs: data.keyDocs, autonomyMode: request.autonomyMode,
  };
  checkPayload(repo, evidence);
  return { repo, headSha: data.headSha, baseRevision: data.storageRevision,
    registry: data.registry, dossier: JSON.stringify(evidence) };
}

/** Keep one review per runtime. Never accept serialized votes or caller credentials as execution proof. */
export class ReviewSession {
  #plan: ReviewedPlan | undefined;
  #generation = 0;

  async execute(runtime: NorthstarRuntimeFacade, request: ReviewRequest): Promise<ReviewPreview | ReviewBlocked> {
    this.#plan = undefined;
    const generation = ++this.#generation;
    if (request.peerMode !== 'hybrid') {
      return { ok: false, reviewId: null, error: 'Provider execution requires hybrid mode. Use the statement workflow for other modes.' };
    }
    const captured = snapshot(runtime, request);
    if ('error' in captured) return captured;
    const review = await runSwarm({
      repo: captured.repo, cwd: request.repoPath, headSha: captured.headSha, baseRevision: captured.baseRevision,
      dossier: captured.dossier, invocation: runtime.spi.invocation, dlp: runtime.spi.dlp,
      ...(request.focusPrompt === undefined ? {} : { focusPrompt: request.focusPrompt }),
    });
    const eligible = review.ok && review.complete && review.conflicts.length === 0 &&
      review.proposals.length > 0 && review.proposals.every(p => evaluateProposalVotes(p.votes) === 'unanimous');
    const merged = runtime.core.merge(captured.registry, eligible ? review.proposals : []);
    merged.registry.last_analyzed_sha = captured.headSha;
    merged.registry.autonomy_mode = request.autonomyMode;
    checkPayload(captured.repo, merged.registry);
    const valid = await runtime.validateWithDlp(merged.registry);
    if (!valid.ok) return { ok: false, reviewId: null, error: 'Merged registry failed validation or hygiene checks.' };
    const verified = eligible && generation === this.#generation &&
      merged.delta.skippedPinned.length === 0 && merged.deadLetters.length === 0 && merged.validation.ok;
    const preview = { review, registry: merged.registry, delta: merged.delta };
    if (!verified) return { review, registry: captured.registry, delta: runtime.core.merge(captured.registry, []).delta,
      ok: false, reviewId: null, error: review.error ?? 'Preview only. No publishable unanimous review.' };
    const id = randomUUID();
    this.#plan = { id, request: { ...request }, evidenceHash: digest(captured.dossier), baseRevision: captured.baseRevision,
      registry: structuredClone(merged.registry), delta: structuredClone(merged.delta) };
    return { ...preview, ok: true, reviewId: id };
  }

  resolve(runtime: NorthstarRuntimeFacade, id: string): ReviewedPlan {
    const plan = this.#plan;
    if (!plan || plan.id !== id) throw new Error('No matching verified review in this session.');
    const current = snapshot(runtime, plan.request);
    if ('error' in current || digest(current.dossier) !== plan.evidenceHash) {
      this.#plan = undefined;
      throw new Error('Review evidence changed. Review again.');
    }
    return structuredClone(plan);
  }

  matches(id: string, registry: RoadmapRegistry, baseRevision: string | null | undefined): boolean {
    return !!this.#plan && id === this.#plan.id && baseRevision === this.#plan.baseRevision &&
      isDeepStrictEqual(registry, this.#plan.registry);
  }
}
