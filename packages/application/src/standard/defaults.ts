import { templateBundleRefSchema, type TemplateBundleRef } from "@onepix/domain";

import {
  standardDraftInputSchema,
  standardInputSchema,
  type StandardDraftInputV1,
  type StandardInputV1,
} from "./contracts.js";

export interface CreateStandardInputOptions {
  readonly defaultTemplate: TemplateBundleRef;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function normalizeSpeech(draft: StandardDraftInputV1): StandardInputV1["speech"] {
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

export function createStandardInput(
  draftValue: unknown,
  options: CreateStandardInputOptions,
): StandardInputV1 {
  const defaultTemplate = templateBundleRefSchema.parse(options.defaultTemplate);
  const draft = standardDraftInputSchema.parse(draftValue);
  const music = draft.bgm?.music ?? null;
  const bgm = music === null
    ? { mode: "none" as const, music: null, volume: 0 }
    : {
      mode: draft.bgm?.mode ?? "loop" as const,
      music,
      volume: draft.bgm?.volume ?? 0.2,
    };
  const shared = {
    bgm,
    execution: { runninghub_concurrency: draft.execution?.runninghub_concurrency ?? 1 },
    schema_version: 1 as const,
    speech: normalizeSpeech(draft),
    template: draft.template ?? defaultTemplate,
    template_params: draft.template_params ?? null,
    text: draft.text,
    ...(draft.title === undefined ? {} : { title: draft.title }),
    video_fps: draft.video_fps ?? 30,
    visual: {
      ...(draft.visual ?? {}),
      max_prompt_words: draft.visual?.max_prompt_words ?? 60,
      min_prompt_words: draft.visual?.min_prompt_words ?? 30,
    },
  };
  const normalized = draft.mode === "generate"
    ? {
      ...shared,
      mode: "generate" as const,
      n_scenes: draft.n_scenes ?? 5,
      narration_max_words: draft.narration_max_words ?? 20,
      narration_min_words: draft.narration_min_words ?? 5,
    }
    : {
      ...shared,
      mode: "fixed" as const,
      split_mode: draft.split_mode ?? "paragraph",
    };
  return deepFreeze(standardInputSchema.parse(normalized));
}
