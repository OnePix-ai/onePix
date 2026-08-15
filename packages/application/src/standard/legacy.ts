import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { legacyNormalizedSpeechSchema } from "../speech.js";
import { standardSafeJsonRecordSchema } from "./safety.js";

function boundedNonBlankText(maximum: number) {
  return z.string().superRefine((value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
    }
    if ([...value].length > maximum) {
      context.addIssue({ code: "custom", message: `Expected at most ${maximum} Unicode code points` });
    }
  });
}

const legacyVisualSchema = z.union([
  legacyCapabilitySelectionSchema.extend({
    max_prompt_words: z.number().int().min(0).max(10_000).optional(),
    min_prompt_words: z.number().int().min(0).max(10_000).optional(),
  }).strict(),
  z.object({
    max_prompt_words: z.number().int().min(0).max(10_000).optional(),
    min_prompt_words: z.number().int().min(0).max(10_000).optional(),
  }).strict(),
]).superRefine((value, context) => {
  if (
    value.min_prompt_words !== undefined &&
    value.max_prompt_words !== undefined &&
    value.min_prompt_words > value.max_prompt_words
  ) {
    context.addIssue({ code: "custom", message: "Minimum prompt words cannot exceed maximum prompt words" });
  }
});

const common = {
  bgm: z.object({
    mode: z.enum(["loop", "truncate", "none"]),
    music: resourceRefSchema.nullable(),
    volume: z.number().min(0).max(1),
  }).strict(),
  execution: z.object({
    runninghub_concurrency: z.number().int().min(1).max(8),
  }).strict(),
  schema_version: z.literal(1),
  speech: legacyNormalizedSpeechSchema,
  template: templateBundleRefSchema,
  template_params: standardSafeJsonRecordSchema.nullable(),
  text: boundedNonBlankText(100_000),
  title: boundedNonBlankText(200).optional(),
  video_fps: z.number().int().min(1).max(120),
  visual: legacyVisualSchema,
};

const generate = z.object({
  ...common,
  mode: z.literal("generate"),
  n_scenes: z.number().int().min(1).max(100),
  narration_max_words: z.number().int().min(0).max(10_000),
  narration_min_words: z.number().int().min(0).max(10_000),
}).strict().superRefine((value, context) => {
  if (value.narration_min_words > value.narration_max_words) {
    context.addIssue({ code: "custom", message: "Minimum narration words cannot exceed maximum narration words" });
  }
});

const fixed = z.object({
  ...common,
  mode: z.literal("fixed"),
  split_mode: z.enum(["paragraph", "line", "sentence"]),
}).strict();

export const legacyStandardInputSchema = z.discriminatedUnion("mode", [
  generate,
  fixed,
]);

export type LegacyStandardInputV1 = z.output<typeof legacyStandardInputSchema>;
