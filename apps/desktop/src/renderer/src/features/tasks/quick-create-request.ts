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
  type RendererCapabilityCatalogEntry,
} from "../providers/provider-option.js";

export interface CreateQuickCreatePipelineRequestOptions {
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly defaultTemplate: TemplateBundleRef;
}

export function createQuickCreatePipelineRequest(
  draftValue: StandardDraftInputV2,
  options: CreateQuickCreatePipelineRequestOptions,
): PipelineRequestV1 {
  const draft = standardDraftInputSchema.parse(draftValue);
  assertProviderSelectionAvailable(options.catalog, draft.text_selection, ["text"]);
  assertProviderSelectionAvailable(options.catalog, draft.speech.selection, ["speech"]);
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
