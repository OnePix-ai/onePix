import {
  desktopBatchCreateInputSchema,
  type DesktopBatchCreateInputV2,
} from "@onepix/contracts/batch";
import type { DraftSpeechInput, CapabilitySelection } from "@onepix/application";

import {
  assertProviderSelectionAvailable,
  resolveSpeechSpeedForSelection,
  type RendererCapabilityCatalogEntry,
} from "../providers/provider-option.js";
import {
  assertSpeechVoiceAuthority,
  type SpeechVoiceAuthority,
} from "../providers/voice-authority.js";

export interface BatchCreateDraft {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly narrationMaxWords: number;
  readonly narrationMinWords: number;
  readonly nScenes: number;
  readonly speech: DraftSpeechInput;
  readonly text: string;
  readonly textSelection: CapabilitySelection;
  readonly titlePrefix: string;
  readonly visual: DesktopBatchCreateInputV2["configuration"]["visual"];
  readonly voiceAuthority?: SpeechVoiceAuthority | undefined;
}

export function createBatchInput(
  draft: BatchCreateDraft,
): DesktopBatchCreateInputV2 {
  assertProviderSelectionAvailable(draft.catalog, draft.textSelection, ["text"]);
  assertProviderSelectionAvailable(draft.catalog, draft.speech.selection, ["speech"]);
  assertSpeechVoiceAuthority(draft.catalog, draft.speech, draft.voiceAuthority);
  assertProviderSelectionAvailable(draft.catalog, draft.visual, ["image", "video"]);
  const speed = resolveSpeechSpeedForSelection(draft.catalog, draft.speech.selection, draft.speech.speed);
  const speech = { ...draft.speech, ...(speed === undefined ? {} : { speed }) };
  const titlePrefix = draft.titlePrefix.trim();
  const input = desktopBatchCreateInputSchema.parse({
    configuration: {
      n_scenes: draft.nScenes,
      narration_max_words: draft.narrationMaxWords,
      narration_min_words: draft.narrationMinWords,
      speech,
      text_selection: draft.textSelection,
      visual: { ...draft.visual },
    },
    schema_version: 2,
    ...(titlePrefix.length === 0 ? {} : { title_prefix: titlePrefix }),
    topics: draft.text
      .split(/\r?\n/u)
      .map((topic) => topic.trim())
      .filter((topic) => topic.length > 0),
  });
  return deepFreeze(input);
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
