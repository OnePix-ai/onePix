import { defaultProductionPhasePolicy } from "../creation/production-phase-policy.js";
import { pipelineRecipeAvailable } from "../creation/pipeline-authoring.js";
import {
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";

import { normalizeSpeechInput } from "../speech.js";
import {
  assetBasedDraftInputSchema,
  assetBasedInputSchema,
  type AssetBasedInputV2,
} from "./contracts.js";

export interface CreateAssetBasedInputOptions {
  readonly defaultTemplate: TemplateBundleRef;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function createAssetBasedInput(
  draftValue: unknown,
  options: CreateAssetBasedInputOptions,
): AssetBasedInputV2 {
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
    production_phase: draft.production_phase ?? defaultProductionPhasePolicy(),
    authoring: { ...(draft.authoring ?? { schema_version: 1 as const, narration: true, visual_kind: "image" as const }), ...(draft.authoring?.recipe || !draft.template || !pipelineRecipeAvailable(draft.template) ? {} : { recipe: { bundle: draft.template, parameters: draft.template_params ?? {} } }) },
    analysis_selection: draft.analysis_selection,
    animation,
    assets: draft.assets,
    bgm,
    execution: {
      runninghub_concurrency: draft.execution?.runninghub_concurrency ?? 1,
    },
    intent: draft.intent ?? title,
    schema_version: 2,
    speech: draft.authoring?.narration === false ? null : normalizeSpeechInput(draft.speech!),
    target_duration_seconds: draft.target_duration_seconds ?? 30,
    template: draft.template ?? defaultTemplate,
    template_params: draft.template_params ?? null,
    text_selection: draft.text_selection,
    title,
    video_fps: draft.video_fps ?? 30,
  }));
}
