import {
  createStandardInput,
  standardDraftInputSchema,
  type StandardDraftInputV2,
} from "@onepix/application";
import {
  pipelineRequestSchema,
  type PipelineRequestV1,
  type TemplateBundleRef,
} from "@onepix/domain";

import {
  assertProviderSelectionAvailable,
  resolveSpeechSpeedForSelection,
  type RendererCapabilityCatalogEntry,
} from "../providers/provider-option.js";
import {
  assertSpeechVoiceAuthority,
  type SpeechVoiceAuthority,
} from "../providers/voice-authority.js";

export interface CreateQuickCreatePipelineRequestOptions {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly defaultTemplate: TemplateBundleRef;
  readonly voiceAuthority?: SpeechVoiceAuthority | undefined;
}

export function createQuickCreatePipelineRequest(
  draftValue: StandardDraftInputV2,
  options: CreateQuickCreatePipelineRequestOptions,
): PipelineRequestV1 {
  const parsedDraft = standardDraftInputSchema.parse(draftValue);
  let draft = parsedDraft;
  assertProviderSelectionAvailable(options.catalog, draft.text_selection, ["text"]);
  if (draft.authoring?.narration !== false) {
    if (!draft.speech) throw Error("Narration requires a speech selection");
    const speechSpeed = resolveSpeechSpeedForSelection(options.catalog, draft.speech.selection, draft.speech.speed);
    draft = { ...draft, speech: { ...draft.speech, ...(speechSpeed === undefined ? {} : { speed: speechSpeed }) } };
    assertProviderSelectionAvailable(options.catalog, draft.speech!.selection, ["speech"]);
    assertSpeechVoiceAuthority(options.catalog, draft.speech!, options.voiceAuthority);
  }
  if (!("mode" in draft.visual)) {
    assertProviderSelectionAvailable(options.catalog, draft.visual, ["image", "video"]);
  }
  return pipelineRequestSchema.parse({
    input: createStandardInput(draft, { defaultTemplate: options.defaultTemplate }),
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
