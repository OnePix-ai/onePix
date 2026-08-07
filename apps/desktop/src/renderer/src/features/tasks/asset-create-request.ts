import {
  createAssetBasedInput,
  type AssetBasedAssetInputV1,
} from "@onepix/application";
import type { TemplateSummary } from "@onepix/contracts";
import {
  pipelineRequestSchema,
  templateBundleRefSchema,
  type PipelineRequestV1,
} from "@onepix/domain";

export const assetCreateTemplateId = "onepix.1080x1920.asset-default";

export interface AssetPipelineRequestDraft {
  readonly assets: readonly AssetBasedAssetInputV1[];
  readonly intent: string;
  readonly targetDurationSeconds: number;
  readonly template: TemplateSummary;
  readonly title: string;
}

export function createAssetPipelineRequest(
  draft: AssetPipelineRequestDraft,
): PipelineRequestV1 {
  if (draft.template.id !== assetCreateTemplateId || !draft.template.hidden) {
    throw new TypeError("Asset Create requires the exact built-in asset template");
  }
  const template = templateBundleRefSchema.parse({
    digest: draft.template.digest,
    id: draft.template.id,
    version: draft.template.version,
  });
  const input = createAssetBasedInput({
    assets: draft.assets,
    intent: draft.intent,
    schema_version: 1,
    target_duration_seconds: draft.targetDurationSeconds,
    template,
    title: draft.title,
  }, {
    defaultAnalysis: {
      model_id: "qwen-vl-max",
      provider_id: "dashscope",
    },
    defaultTemplate: template,
  });
  return pipelineRequestSchema.parse({
    input,
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
