// Runs inside the embedded engine, for tests only. It answers many requests at once and checks the memory limit.
import '../native/quickjs-host.mts';
import { handleProviderInput, type ProviderIdentity, type ProviderReply } from '../native/roadmap-provider.mts';

export function answer(input: string, config: string): ProviderReply {
  const request = JSON.parse(input) as readonly string[] | 'fill-memory';
  if (request === 'fill-memory') {
    const blocks: number[][] = [];
    for (;;) blocks.push(new Array<number>(100_000).fill(1.5));
  }
  const identity = JSON.parse(config) as ProviderIdentity;
  return { exitCode: 0, output: JSON.stringify(request.map((text) => handleProviderInput(text, identity).output)) };
}
