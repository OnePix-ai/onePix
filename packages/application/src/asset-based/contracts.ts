import {
  resourceRefSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import {
  legacyDraftSpeechSchema,
  legacyNormalizedSpeechSchema,
} from "../speech.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const maxIntentCodePoints = 100_000;
const maxTitleCodePoints = 200;
const maxDisplayNameCodePoints = 255;

function boundedText(maximum: number) {
  return z.string().superRefine((value, context) => {
    if ([...value].length > maximum) {
      context.addIssue({
        code: "custom",
        message: `Expected at most ${maximum} Unicode code points`,
      });
    }
  });
}

const assetDisplayNameSchema = z.string().superRefine((value, context) => {
  if (
    value.trim().length === 0 ||
    [...value].length > maxDisplayNameCodePoints ||
    value === "." ||
    value === ".." ||
    /[\\/\u0000]/u.test(value)
  ) {
    context.addIssue({ code: "custom", message: "Invalid asset display name" });
  }
});

export const assetBasedAssetInputSchema = z.object({
  display_name: assetDisplayNameSchema,
  kind: z.enum(["image", "video"]),
  resource: resourceRefSchema,
}).strict();

const assetListSchema = z.array(assetBasedAssetInputSchema).min(1).max(16)
  .superRefine((assets, context) => {
    const names = new Set<string>();
    const resourceIds = new Set<string>();
    for (const [index, asset] of assets.entries()) {
      const name = asset.display_name.toLocaleLowerCase("en-US");
      if (names.has(name)) {
        context.addIssue({
          code: "custom",
          message: "Asset display names must be unique",
          path: [index, "display_name"],
        });
      }
      names.add(name);
      if (resourceIds.has(asset.resource.id)) {
        context.addIssue({
          code: "custom",
          message: "Asset resources must be unique",
          path: [index, "resource", "id"],
        });
      }
      resourceIds.add(asset.resource.id);
    }
  });

const optionalResourceRefSchema = resourceRefSchema.nullable().optional();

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

const draftAnimationSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({
    mode: z.literal("provider"),
    parameters: standardSafeJsonRecordSchema.optional(),
    selection: legacyCapabilitySelectionSchema,
  }).strict(),
]);

const normalizedAnimationSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({
    mode: z.literal("provider"),
    parameters: standardSafeJsonRecordSchema,
    selection: legacyCapabilitySelectionSchema,
  }).strict(),
]);

const draftExecutionSchema = z.object({
  runninghub_concurrency: z.number().int().min(1).max(8).optional(),
}).strict();

const normalizedExecutionSchema = z.object({
  runninghub_concurrency: z.number().int().min(1).max(8),
}).strict();

export const assetBasedDraftInputSchema = z.object({
  analysis: legacyCapabilitySelectionSchema.optional(),
  animation: draftAnimationSchema.optional(),
  assets: assetListSchema,
  bgm: draftBgmSchema.optional(),
  execution: draftExecutionSchema.optional(),
  intent: boundedText(maxIntentCodePoints).optional(),
  schema_version: z.literal(1),
  speech: legacyDraftSpeechSchema.optional(),
  target_duration_seconds: z.number().int().min(15).max(120).optional(),
  template: templateBundleRefSchema.optional(),
  template_params: standardSafeJsonRecordSchema.optional(),
  title: boundedText(maxTitleCodePoints).optional(),
  video_fps: z.literal(30).optional(),
}).strict();

const rawAssetBasedInputSchema = z.object({
  analysis: legacyCapabilitySelectionSchema,
  animation: normalizedAnimationSchema,
  assets: assetListSchema,
  bgm: normalizedBgmSchema,
  execution: normalizedExecutionSchema,
  intent: boundedText(maxIntentCodePoints),
  schema_version: z.literal(1),
  speech: legacyNormalizedSpeechSchema,
  target_duration_seconds: z.number().int().min(15).max(120),
  template: templateBundleRefSchema,
  template_params: standardSafeJsonRecordSchema.nullable(),
  title: boundedText(maxTitleCodePoints),
  video_fps: z.literal(30),
}).strict().superRefine((value, context) => {
  const owner = value.assets[0]?.resource.task_id;
  const references = [
    ...value.assets.map((asset) => asset.resource),
    value.bgm.music,
    value.speech.reference_audio,
  ].filter((reference) => reference !== null);
  for (const reference of references) {
    if (reference.task_id !== owner) {
      context.addIssue({
        code: "custom",
        message: "AssetBased resources must belong to one task",
      });
    }
  }
});

export type AssetBasedInputV1 = z.output<typeof rawAssetBasedInputSchema>;

const validatedAssetBasedInputs = new WeakSet<object>();

function freezeValidatedAssetBasedInput<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      freezeValidatedAssetBasedInput(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export const assetBasedInputSchema: z.ZodType<AssetBasedInputV1> = z
  .unknown()
  .transform((value, context): AssetBasedInputV1 => {
    if (
      value !== null &&
      typeof value === "object" &&
      validatedAssetBasedInputs.has(value)
    ) {
      return value as AssetBasedInputV1;
    }
    const parsed = rawAssetBasedInputSchema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue(
          { ...issue } as Parameters<typeof context.addIssue>[0],
        );
      }
      return z.NEVER;
    }
    const owned = freezeValidatedAssetBasedInput(parsed.data);
    validatedAssetBasedInputs.add(owned);
    return owned;
  });

export type AssetBasedAssetInputV1 = z.output<typeof assetBasedAssetInputSchema>;
export type AssetBasedDraftInputV1 = z.output<typeof assetBasedDraftInputSchema>;
