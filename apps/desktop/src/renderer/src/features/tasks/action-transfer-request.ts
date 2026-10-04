import {
  createActionTransferInput,
  type ActionTransferInputV2,
  type CapabilitySelection,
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

export interface ActionTransferPipelineRequestDraft {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly characterImage: ResourceRef;
  readonly parameters?: ActionTransferInputV2["parameters"];
  readonly prompt: string;
  readonly referenceVideo: ResourceRef;
  readonly selection: CapabilitySelection;
}

export function createActionTransferPipelineRequest(
  draft: ActionTransferPipelineRequestDraft,
): PipelineRequestV1 {
  const selection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.selection,
    ["video"],
  );
  return pipelineRequestSchema.parse({
    input: createActionTransferInput({
      character_image: draft.characterImage,
      parameters: draft.parameters ?? {},
      prompt: draft.prompt,
      reference_video: draft.referenceVideo,
      schema_version: 2,
      selection,
    }),
    pipeline_id: "action-transfer",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
