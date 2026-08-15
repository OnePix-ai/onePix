import { templateBundleRefSchema, type TemplateBundleRef } from "@onepix/domain";

import {
  standardDraftInputSchema,
  standardInputSchema,
  type StandardInputV2,
} from "./contracts.js";
import { normalizeSpeechInput } from "../speech.js";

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

export function createStandardInput(
  draftValue: unknown,
  options: CreateStandardInputOptions,
): StandardInputV2 {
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
    schema_version: 2 as const,
    speech: normalizeSpeechInput(draft.speech),
    template: draft.template ?? defaultTemplate,
    template_params: draft.template_params ?? null,
    text: draft.text,
    text_selection: draft.text_selection,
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
