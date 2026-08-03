import {
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "../capability.js";
import {
  assetBasedDraftInputSchema,
  assetBasedInputSchema,
  type AssetBasedDraftInputV1,
  type AssetBasedInputV1,
} from "./contracts.js";

export interface CreateAssetBasedInputOptions {
  readonly defaultAnalysis: CapabilitySelection;
  readonly defaultTemplate: TemplateBundleRef;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function normalizeSpeech(
  draft: AssetBasedDraftInputV1,
): AssetBasedInputV1["speech"] {
  const speech = draft.speech ?? { mode: "local" as const };
  const common = {
    reference_audio: speech.reference_audio ?? null,
    speed: speech.speed ?? 1.2,
    voice_id: speech.voice_id ?? "zh-CN-YunjianNeural",
  };
  return speech.mode === "workflow"
    ? { ...common, mode: "workflow", selection: speech.selection }
    : { ...common, mode: "local" };
}

export function createAssetBasedInput(
  draftValue: unknown,
  options: CreateAssetBasedInputOptions,
): AssetBasedInputV1 {
  const defaultAnalysis = capabilitySelectionSchema.parse(options.defaultAnalysis);
  const defaultTemplate = templateBundleRefSchema.parse(options.defaultTemplate);
  const draft = assetBasedDraftInputSchema.parse(draftValue);
  const music = draft.bgm?.music ?? null;
  const bgm = music === null
    ? { mode: "none" as const, music: null, volume: 0 }
    : {
      mode: draft.bgm?.mode ?? "loop" as const,
      music,
      volume: draft.bgm?.volume ?? 0.2,
    };
  const animation = draft.animation?.mode === "provider"
    ? {
      mode: "provider" as const,
      parameters: draft.animation.parameters ?? {},
      selection: draft.animation.selection,
    }
    : { mode: "none" as const };
  const title = draft.title ?? "";
  return deepFreeze(assetBasedInputSchema.parse({
    analysis: draft.analysis ?? defaultAnalysis,
    animation,
    assets: draft.assets,
    bgm,
    execution: {
      runninghub_concurrency: draft.execution?.runninghub_concurrency ?? 1,
    },
    intent: draft.intent ?? title,
    schema_version: 1,
    speech: normalizeSpeech(draft),
    target_duration_seconds: draft.target_duration_seconds ?? 30,
    template: draft.template ?? defaultTemplate,
    template_params: draft.template_params ?? null,
    title,
    video_fps: draft.video_fps ?? 30,
  }));
}
