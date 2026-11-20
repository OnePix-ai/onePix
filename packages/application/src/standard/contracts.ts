import { defaultProductionPhasePolicy, productionPhasePolicySchema } from "../creation/production-phase-policy.js";
import { pipelineAuthoringSchema, type PipelineAuthoring } from "../creation/pipeline-authoring.js";
import {
  resourceRefSchema,
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "../capability.js";
import { draftSpeechSchema, normalizedSpeechSchema } from "../speech.js";
import { standardSafeJsonRecordSchema } from "./safety.js";

const textSelectionSchema = capabilitySelectionSchema.omit({
  workflow_id: true,
}).strict();

function boundedNonBlankText(maximum: number) {
  return z.string().min(1).regex(/\S/u, "Expected non-whitespace text")
    .superRefine((value, context) => {
      if ([...value].length > maximum) {
        context.addIssue({ code: "custom", message: `Expected at most ${maximum} Unicode code points` });
      }
    }).describe(`Non-whitespace text, at most ${maximum} Unicode code points.`);
}

const optionalResourceRefSchema = resourceRefSchema.nullable().optional();
const visualPromptFields = {
  max_prompt_words: z.number().int().min(0).max(10_000).optional(),
  min_prompt_words: z.number().int().min(0).max(10_000).optional(),
};
function refineVisualPromptBounds(
  value: {
    readonly max_prompt_words?: number | undefined;
    readonly min_prompt_words?: number | undefined;
  },
  context: z.RefinementCtx,
) {
  if (
    value.min_prompt_words !== undefined &&
    value.max_prompt_words !== undefined &&
    value.min_prompt_words > value.max_prompt_words
  ) {
    context.addIssue({ code: "custom", message: "Minimum prompt words cannot exceed maximum prompt words" });
  }
}
const visualSelectionSchema = capabilitySelectionSchema.extend({
  ...visualPromptFields,
}).strict().superRefine(refineVisualPromptBounds);
const noProviderVisualSchema = z.object({
  mode: z.literal("none"),
  ...visualPromptFields,
}).strict().superRefine(refineVisualPromptBounds);
const visualUseSchema = z.union([
  visualSelectionSchema,
  noProviderVisualSchema,
]);
const normalizedVisualPromptFields = {
  max_prompt_words: visualPromptFields.max_prompt_words.default(60),
  min_prompt_words: visualPromptFields.min_prompt_words.default(30),
};
const normalizedVisualUseSchema = z.union([
  visualSelectionSchema.safeExtend(normalizedVisualPromptFields),
  noProviderVisualSchema.safeExtend(normalizedVisualPromptFields),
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
  schema_version: z.literal(2),
  authoring: pipelineAuthoringSchema.optional(),
  production_phase: productionPhasePolicySchema.optional(),
  speech: draftSpeechSchema.nullable().optional(),
  template: templateBundleRefSchema.optional(),
  template_params: standardSafeJsonRecordSchema.nullable().optional(),
  text: boundedNonBlankText(100_000),
  text_selection: textSelectionSchema,
  title: boundedNonBlankText(200).optional(),
  video_fps: z.number().int().min(1).max(120).optional(),
  visual: visualUseSchema,
};
const normalizedCommonFields = {
  bgm: normalizedBgmSchema,
  execution: normalizedExecutionSchema,
  schema_version: z.literal(2),
  authoring: pipelineAuthoringSchema.optional(),
  production_phase: productionPhasePolicySchema.default(defaultProductionPhasePolicy),
  speech: normalizedSpeechSchema.nullable(),
  template: templateBundleRefSchema,
  template_params: standardSafeJsonRecordSchema.nullable(),
  text: boundedNonBlankText(100_000),
  text_selection: textSelectionSchema,
  title: boundedNonBlankText(200).optional(),
  video_fps: z.number().int().min(1).max(120),
  visual: normalizedVisualUseSchema,
};

export const standardGenerateConfigurationSchema = z.object({
  template: templateBundleRefSchema.optional(),
  ...generateFields,
  authoring: pipelineAuthoringSchema.optional(),
  production_phase: productionPhasePolicySchema.optional(),
  speech: draftSpeechSchema.nullable().optional(),
  text_selection: textSelectionSchema,
  visual: visualSelectionSchema,
}).strict().superRefine((value, context) => {
  if (
    value.narration_min_words !== undefined &&
    value.narration_max_words !== undefined &&
    value.narration_min_words > value.narration_max_words
  ) {
    context.addIssue({ code: "custom", message: "Minimum narration words cannot exceed maximum narration words" });
  }
});

const standardDraftShape = z.discriminatedUnion("mode", [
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

function validateNativeVideoSize(value: {
  authoring?: PipelineAuthoring | undefined;
  visual: z.infer<typeof visualUseSchema>;
}, context: z.RefinementCtx): void {
  if (value.authoring?.shots?.some(shot => shot.video_size && !shot.selection && ("mode" in value.visual || value.visual.workflow_id))) {
    context.addIssue({code:"custom",path:["authoring","shots"],message:"Native video size requires a direct video selection"});
  }
}

export const standardDraftInputSchema = standardDraftShape.superRefine((value, context) => {
  validateNativeVideoSize(value, context);
  if (value.authoring?.shots?.some(shot => shot.animation !== undefined)) context.addIssue({ code: "custom", path: ["authoring", "shots"], message: "Image animation strategies require the asset-based pipeline" });
  if (value.authoring?.narration !== false && !value.speech) context.addIssue({ code: "custom", path: ["authoring", "narration"], message: "Narration requires an exact speech selection" });
});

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

const standardInputShape = z.discriminatedUnion("mode", [
  generateInputSchema,
  fixedInputSchema,
]);

export const standardInputSchema = standardInputShape.superRefine((value, context) => {
  validateNativeVideoSize(value, context);
  if (value.authoring?.shots?.some(shot => shot.animation !== undefined)) context.addIssue({ code: "custom", path: ["authoring", "shots"], message: "Image animation strategies require the asset-based pipeline" });
  if ((value.authoring?.narration !== false) !== (value.speech !== null)) context.addIssue({ code: "custom", message: "Speech presence must match authored narration" });
});

export type StandardDraftInputV2 = z.output<typeof standardDraftInputSchema>;
export type StandardInputV2 = z.output<typeof standardInputSchema>;
export type StandardGenerateInputV2 = z.output<typeof generateInputSchema>;
export type StandardTemplateRef = TemplateBundleRef;
