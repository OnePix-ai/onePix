import {
  createImageToVideoInput,
  type CapabilitySelection,
  type ImageToVideoInputV2,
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

export interface ImageToVideoPipelineRequestDraft {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly images: readonly ResourceRef[];
  readonly parameters?: ImageToVideoInputV2["parameters"];
  readonly media?: ImageToVideoInputV2["media"];
  readonly prompt: string;
  readonly selection: CapabilitySelection;
}

export function createImageToVideoPipelineRequest(
  draft: ImageToVideoPipelineRequestDraft,
): PipelineRequestV1 {
  const selection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.selection,
    ["video"],
  );
  return pipelineRequestSchema.parse({
    input: createImageToVideoInput({
      images: draft.images,
      ...(draft.media === undefined ? {} : { media: draft.media }),
      parameters: draft.parameters ?? {},
      prompt: draft.prompt,
      schema_version: 2,
      selection,
    }),
    pipeline_id: "image-to-video",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
