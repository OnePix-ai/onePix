import type { CapabilitySelection, DraftSpeechInput } from "@onepix/application";
import type {
  RendererCapabilityCatalogEntry,
} from "@onepix/contracts";
import {
  providerVoiceCatalogResultSchema,
  type ProviderVoiceCatalogResult,
} from "@onepix/contracts/provider-voice-catalog";
import { voiceIdSchema, type VoiceId } from "@onepix/model-ports";

import { isProfileScopedVoiceSelection } from "./provider-option.js";

export interface SpeechVoiceAuthority {
  readonly result: ProviderVoiceCatalogResult;
  readonly selection: CapabilitySelection;
  readonly voice_id: VoiceId;
}

export function assertSpeechVoiceAuthority(
  entries: readonly RendererCapabilityCatalogEntry[],
  speech: DraftSpeechInput,
  authority: SpeechVoiceAuthority | undefined,
): void {
  const managed = isProfileScopedVoiceSelection(entries, speech.selection);
  if (!managed) {
    if (authority !== undefined) throw invalidVoice();
    return;
  }
  if (authority === undefined || speech.voice_id === undefined) {
    throw invalidVoice();
  }
  const voiceId = voiceIdSchema.parse(speech.voice_id);
  if (voiceId !== voiceIdSchema.parse(authority.voice_id)) throw invalidVoice();
  if (selectionKey(speech.selection) !== selectionKey(authority.selection)) {
    throw invalidVoice();
  }
  const result = providerVoiceCatalogResultSchema.parse(authority.result);
  const catalog = result.catalog;
  if (
    catalog !== null && (
      catalog.profile_id !== speech.selection.profile_id ||
      catalog.provider_id !== speech.selection.provider_id ||
      catalog.model_id !== speech.selection.model_id
    )
  ) {
    throw invalidVoice();
  }
  if (
    !result.custom_voice_id_allowed &&
    catalog?.voices.some((voice) => voice.voice_id === voiceId) !== true
  ) {
    throw invalidVoice();
  }
}

function selectionKey(selection: CapabilitySelection): string {
  return JSON.stringify([
    selection.profile_id,
    selection.provider_id,
    selection.model_id,
    selection.workflow_id ?? null,
  ]);
}

function invalidVoice(): TypeError {
  return new TypeError("Speech voice selection is unavailable");
}
