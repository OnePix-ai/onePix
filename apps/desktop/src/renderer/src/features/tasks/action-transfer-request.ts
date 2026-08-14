import {
  createActionTransferInput,
  type CapabilitySelection,
} from "@onepix/application";
import {
  pipelineRequestSchema,
  type PipelineRequestV1,
  type ResourceRef,
} from "@onepix/domain";

export interface ActionTransferPipelineRequestDraft {
  readonly characterImage: ResourceRef;
  readonly prompt: string;
  readonly referenceVideo: ResourceRef;
  readonly selection: CapabilitySelection;
}

export function createActionTransferPipelineRequest(
  draft: ActionTransferPipelineRequestDraft,
): PipelineRequestV1 {
  return pipelineRequestSchema.parse({
    input: createActionTransferInput({
      character_image: draft.characterImage,
      parameters: {},
      prompt: draft.prompt,
      reference_video: draft.referenceVideo,
      schema_version: 1,
      selection: legacySelection(draft.selection),
    }),
    pipeline_id: "action-transfer",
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
