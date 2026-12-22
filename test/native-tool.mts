// Runs inside the embedded engine, for tests only. It checks the engine rules and the memory limit.
import '../native/quickjs-host.mts';
import { projectRoadmap, type ProviderReply } from '../native/roadmap-provider.mts';
import type { ProposalInput, RoadmapRegistry } from '../lib/core/types.mts';

interface GeneratedCase {
  readonly registry: RoadmapRegistry;
  readonly proposals: readonly ProposalInput[];
}

export function answer(input: string): ProviderReply {
  const request = JSON.parse(input) as readonly GeneratedCase[] | 'fill-memory';
  if (request === 'fill-memory') {
    const blocks: number[][] = [];
    for (;;) blocks.push(new Array<number>(100_000).fill(1.5));
  }
  return { exitCode: 0, output: JSON.stringify(request.map(({ registry, proposals }) => projectRoadmap(registry, proposals))) };
}
