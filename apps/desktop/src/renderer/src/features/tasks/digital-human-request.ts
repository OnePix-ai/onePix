import {
  createDigitalHumanInput,
  type CapabilitySelection,
  type DraftSpeechInput,
} from "@onepix/application";
import {
  pipelineRequestSchema,
  type PipelineRequestV1,
  type ResourceRef,
} from "@onepix/domain";
import {
  assertProviderSelectionAvailable,
  type RendererCapabilityCatalogEntry,
} from "../providers/provider-option.js";
import {
  assertSpeechVoiceAuthority,
  type SpeechVoiceAuthority,
} from "../providers/voice-authority.js";

interface DigitalHumanPipelineRequestDraftCommon {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly character: ResourceRef;
  readonly product?: ResourceRef | undefined;
  readonly productName: string;
  readonly referenceAudio?: ResourceRef | undefined;
  readonly script: string;
  readonly speech: DraftSpeechInput;
  readonly textSelection: CapabilitySelection;
  readonly userDirection?: string | undefined;
  readonly videoSelection: CapabilitySelection;
  readonly voiceAuthority?: SpeechVoiceAuthority | undefined;
}

export type DigitalHumanPipelineRequestDraft = DigitalHumanPipelineRequestDraftCommon & (
  | {
      readonly mode: "custom";
      readonly presenterSelection?: undefined;
    }
  | {
      readonly mode: "product";
      readonly presenterSelection: CapabilitySelection;
    }
);

export function createDigitalHumanPipelineRequest(
  draft: DigitalHumanPipelineRequestDraft,
): PipelineRequestV1 {
  const textSelection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.textSelection,
    ["text"],
  );
  const speechSelection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.speech.selection,
    ["speech"],
  );
  assertSpeechVoiceAuthority(draft.catalog, draft.speech, draft.voiceAuthority);
  const videoSelection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.videoSelection,
    ["video"],
  );
  const shared = {
    character: draft.character,
    schema_version: 2 as const,
    speech: {
      ...draft.speech,
      reference_audio: draft.referenceAudio ?? null,
      selection: speechSelection,
    },
    text_selection: textSelection,
    user_direction: draft.userDirection ?? "",
    video: { parameters: {}, selection: videoSelection },
  };
  const input = createDigitalHumanInput(
    draft.mode === "product"
      ? {
          ...shared,
          mode: "product",
          product: draft.product,
          product_name: draft.productName,
          presenter: {
            parameters: {},
            selection: assertProviderSelectionAvailable(
              draft.catalog,
              draft.presenterSelection,
              ["image"],
            ),
          },
          script: draft.script,
        }
      : {
          ...shared,
          mode: "custom",
          script: draft.script,
        },
  );
  return pipelineRequestSchema.parse({
    input,
    pipeline_id: "digital-human",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
