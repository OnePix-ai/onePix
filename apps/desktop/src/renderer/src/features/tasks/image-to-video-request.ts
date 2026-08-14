import {
  createImageToVideoInput,
  type CapabilitySelection,
} from "@onepix/application";
import {
  pipelineRequestSchema,
  type PipelineRequestV1,
  type ResourceRef,
} from "@onepix/domain";

export interface ImageToVideoPipelineRequestDraft {
  readonly images: readonly ResourceRef[];
  readonly prompt: string;
  readonly selection: CapabilitySelection;
}

export function createImageToVideoPipelineRequest(
  draft: ImageToVideoPipelineRequestDraft,
): PipelineRequestV1 {
  return pipelineRequestSchema.parse({
    input: createImageToVideoInput({
      images: draft.images,
      parameters: {},
      prompt: draft.prompt,
      schema_version: 1,
      selection: legacySelection(draft.selection),
    }),
    pipeline_id: "image-to-video",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}

function legacySelection(selection: CapabilitySelection) {
  return {
    model_id: selection.model_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  };
}
