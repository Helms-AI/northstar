// First module QuickJS runs in the shipped binary.
import './quickjs-host.mts';
import { handleProviderInput, type ProviderIdentity, type ProviderReply } from './roadmap-provider.mts';

/** native/build.mts checks and embeds the identity, so its type is already known here. */
export function answer(input: string, config: string): ProviderReply {
  return handleProviderInput(input, JSON.parse(config) as ProviderIdentity);
}
