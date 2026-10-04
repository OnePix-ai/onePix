import {
  createAssetBasedInput,
  type AssetBasedAssetInputV2,
  type AssetBasedInputV2,
  type CapabilitySelection,
  type DraftSpeechInput,
} from "@onepix/application";
import type { TemplateSummary } from "@onepix/contracts";
import {
  pipelineRequestSchema,
  templateBundleRefSchema,
  type PipelineRequestV1,
} from "@onepix/domain";
import {
  assertProviderSelectionAvailable,
  type RendererCapabilityCatalogEntry,
} from "../providers/provider-option.js";
import {
  assertSpeechVoiceAuthority,
  type SpeechVoiceAuthority,
} from "../providers/voice-authority.js";

export const assetCreateTemplateId = "onepix.1080x1920.asset-default";

export interface AssetPipelineRequestDraft {
  readonly analysisSelection: CapabilitySelection;
  readonly animation?: AssetBasedInputV2["animation"];
  readonly assets: readonly AssetBasedAssetInputV2[];
  readonly catalog: readonly RendererCapabilityCatalogEntry[];
  readonly concurrency: number;
  readonly intent: string;
  readonly speech?: DraftSpeechInput | null | undefined;
  readonly narrationEnabled?: boolean | undefined;
  readonly targetDurationSeconds: number;
  readonly template: TemplateSummary;
  readonly templateParams?: NonNullable<AssetBasedInputV2["template_params"]>;
  readonly textSelection: CapabilitySelection;
  readonly title: string;
  readonly voiceAuthority?: SpeechVoiceAuthority | undefined;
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
  const analysisSelection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.analysisSelection,
    ["vision"],
  );
  const textSelection = assertProviderSelectionAvailable(
    draft.catalog,
    draft.textSelection,
    ["text"],
  );
  const narration = draft.narrationEnabled ?? true;
  if (narration) {
    if (!draft.speech) throw Error("Narration requires an exact speech selection");
    assertProviderSelectionAvailable(draft.catalog, draft.speech.selection, ["speech"]);
    assertSpeechVoiceAuthority(draft.catalog, draft.speech, draft.voiceAuthority);
  }
  const input = createAssetBasedInput({
    analysis_selection: analysisSelection,
    ...(draft.animation === undefined ? {} : { animation: draft.animation }),
    assets: draft.assets,
    execution: { runninghub_concurrency: draft.concurrency },
    intent: draft.intent,
    schema_version: 2,
    authoring: { schema_version: 1, narration, visual_kind: "image" },
    speech: narration ? draft.speech : null,
    target_duration_seconds: draft.targetDurationSeconds,
    ...(draft.templateParams === undefined
      ? {}
      : { template_params: draft.templateParams }),
    text_selection: textSelection,
    title: draft.title,
  }, {
    defaultTemplate: template,
  });
  return pipelineRequestSchema.parse({
    input,
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
}
