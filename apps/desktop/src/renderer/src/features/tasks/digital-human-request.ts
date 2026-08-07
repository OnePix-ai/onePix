import { createDigitalHumanInput } from "@onepix/application";
import {
  pipelineRequestSchema,
  type PipelineRequestV1,
  type ResourceRef,
} from "@onepix/domain";

export interface DigitalHumanPipelineRequestDraft {
  readonly character: ResourceRef;
  readonly mode: "custom" | "product";
  readonly product?: ResourceRef | undefined;
  readonly productName: string;
  readonly referenceAudio?: ResourceRef | undefined;
  readonly script: string;
  readonly speechSpeed: number;
  readonly userDirection?: string | undefined;
  readonly voiceId: string;
}

const defaultPresenter = Object.freeze({
  model_id: "wan2.7-image",
  provider_id: "dashscope",
});
const defaultVideo = Object.freeze({
  model_id: "wan2.7-r2v-2026-06-12",
  provider_id: "dashscope",
});

export function createDigitalHumanPipelineRequest(
  draft: DigitalHumanPipelineRequestDraft,
): PipelineRequestV1 {
  const shared = {
    character: draft.character,
    schema_version: 1 as const,
    speech: {
      mode: "local" as const,
      reference_audio: draft.referenceAudio ?? null,
      speed: draft.speechSpeed,
      voice_id: draft.voiceId,
    },
    user_direction: draft.userDirection ?? "",
  };
  const input = createDigitalHumanInput(
    draft.mode === "product"
      ? {
          ...shared,
          mode: "product",
          product: draft.product,
          product_name: draft.productName,
          script: draft.script,
        }
      : {
          ...shared,
          mode: "custom",
          script: draft.script,
        },
    { defaultPresenter, defaultVideo },
  );
  return pipelineRequestSchema.parse({
    input,
    pipeline_id: "digital-human",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
