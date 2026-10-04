import type { CapabilitySelection } from "@onepix/application";
import type { ProviderVoiceCatalogResult } from "@onepix/contracts";
import type { ProviderProfileId } from "@onepix/domain";

export interface AgentSpeechVoiceCatalogHost {
  listVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult>;
}

export async function resolveAgentSpeechVoiceId(
  host: AgentSpeechVoiceCatalogHost,
  selection: CapabilitySelection,
  requestedVoiceId: string | undefined,
): Promise<string | undefined> {
  const result = await host.listVoices(
    selection.profile_id,
    selection.model_id,
  );
  if (requestedVoiceId !== undefined && result.custom_voice_id_allowed) {
    return requestedVoiceId;
  }
  const catalog = result.catalog;
  if (
    catalog === null ||
    catalog.profile_id !== selection.profile_id ||
    catalog.provider_id !== selection.provider_id ||
    catalog.model_id !== selection.model_id
  ) {
    return undefined;
  }
  if (requestedVoiceId === undefined) return catalog.voices[0]?.voice_id;
  return catalog.voices.some(({ voice_id: voiceId }) =>
      voiceId === requestedVoiceId
    )
    ? requestedVoiceId
    : undefined;
}
