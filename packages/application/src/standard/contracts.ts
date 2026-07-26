import {
  resourceRefSchema,
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "../capability.js";
import { standardSafeJsonRecordSchema } from "./safety.js";

const maxTextCodePoints = 100_000;
const maxTitleCodePoints = 200;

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

const optionalResourceRefSchema = resourceRefSchema.nullable().optional();
const capabilityWithPromptBoundsSchema = z.union([
  capabilitySelectionSchema.extend({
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

const draftSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    reference_audio: optionalResourceRefSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: optionalResourceRefSchema,
    selection: capabilitySelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
]);

const normalizedSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    reference_audio: resourceRefSchema.nullable(),
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: resourceRefSchema.nullable(),
    selection: capabilitySelectionSchema,
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
]);

const draftBgmSchema = z.object({
  mode: z.enum(["loop", "truncate", "none"]).optional(),
  music: optionalResourceRefSchema,
  volume: z.number().min(0).max(1).optional(),
}).strict();

const normalizedBgmSchema = z.object({
  mode: z.enum(["loop", "truncate", "none"]),
  music: resourceRefSchema.nullable(),
  volume: z.number().min(0).max(1),
}).strict().superRefine((value, context) => {
  if (value.music === null && (value.mode !== "none" || value.volume !== 0)) {
    context.addIssue({ code: "custom", message: "BGM without music must be disabled" });
  }
  if (value.music !== null && value.mode === "none") {
    context.addIssue({ code: "custom", message: "BGM music requires an active mode" });
  }
});

const executionSchema = z.object({
  runninghub_concurrency: z.number().int().min(1).max(8).optional(),
}).strict();

const normalizedExecutionSchema = z.object({
  runninghub_concurrency: z.number().int().min(1).max(8),
}).strict();

const generateFields = {
  n_scenes: z.number().int().min(1).max(100).optional(),
  narration_max_words: z.number().int().min(0).max(10_000).optional(),
  narration_min_words: z.number().int().min(0).max(10_000).optional(),
};

const normalizedGenerateFields = {
  n_scenes: z.number().int().min(1).max(100),
  narration_max_words: z.number().int().min(0).max(10_000),
  narration_min_words: z.number().int().min(0).max(10_000),
};

const draftCommonFields = {
  bgm: draftBgmSchema.optional(),
  execution: executionSchema.optional(),
  schema_version: z.literal(1),
  speech: draftSpeechSchema.optional(),
  template: templateBundleRefSchema.optional(),
  template_params: standardSafeJsonRecordSchema.optional(),
  text: boundedNonBlankText(maxTextCodePoints),
  title: boundedNonBlankText(maxTitleCodePoints).optional(),
  video_fps: z.number().int().min(1).max(120).optional(),
  visual: capabilityWithPromptBoundsSchema.optional(),
};

const normalizedCommonFields = {
  bgm: normalizedBgmSchema,
  execution: normalizedExecutionSchema,
  schema_version: z.literal(1),
  speech: normalizedSpeechSchema,
  template: templateBundleRefSchema,
  template_params: standardSafeJsonRecordSchema.nullable(),
  text: boundedNonBlankText(maxTextCodePoints),
  title: boundedNonBlankText(maxTitleCodePoints).optional(),
  video_fps: z.number().int().min(1).max(120),
  visual: capabilityWithPromptBoundsSchema,
};

export const standardGenerateConfigurationSchema = z.object({
  ...generateFields,
  visual: capabilityWithPromptBoundsSchema,
}).strict().superRefine((value, context) => {
  if (
    value.narration_min_words !== undefined &&
    value.narration_max_words !== undefined &&
    value.narration_min_words > value.narration_max_words
  ) {
    context.addIssue({ code: "custom", message: "Minimum narration words cannot exceed maximum narration words" });
  }
});

export const standardDraftInputSchema = z.discriminatedUnion("mode", [
  z.object({
    ...draftCommonFields,
    ...generateFields,
    mode: z.literal("generate"),
  }).strict().superRefine((value, context) => {
    if (
      value.narration_min_words !== undefined &&
      value.narration_max_words !== undefined &&
      value.narration_min_words > value.narration_max_words
    ) {
      context.addIssue({ code: "custom", message: "Minimum narration words cannot exceed maximum narration words" });
    }
  }),
  z.object({
    ...draftCommonFields,
    mode: z.literal("fixed"),
    split_mode: z.enum(["paragraph", "line", "sentence"]).optional(),
  }).strict(),
]);

const generateInputSchema = z.object({
  ...normalizedCommonFields,
  ...normalizedGenerateFields,
  mode: z.literal("generate"),
}).strict().superRefine((value, context) => {
  if (value.narration_min_words > value.narration_max_words) {
    context.addIssue({ code: "custom", message: "Minimum narration words cannot exceed maximum narration words" });
  }
});

const fixedInputSchema = z.object({
  ...normalizedCommonFields,
  mode: z.literal("fixed"),
  split_mode: z.enum(["paragraph", "line", "sentence"]),
}).strict();

export const standardInputSchema = z.discriminatedUnion("mode", [
  generateInputSchema,
  fixedInputSchema,
]);

export type StandardDraftInputV1 = z.output<typeof standardDraftInputSchema>;
export type StandardInputV1 = z.output<typeof standardInputSchema>;
export type StandardGenerateInputV1 = z.output<typeof generateInputSchema>;
export type StandardTemplateRef = TemplateBundleRef;
