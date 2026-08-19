import {
  resourceRefSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { legacyNormalizedSpeechSchema } from "../speech.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const assetDisplayNameSchema = z.string().superRefine((value, context) => {
  if (
    value.trim().length === 0 ||
    [...value].length > 255 ||
    value === "." ||
    value === ".." ||
    /[\\/\u0000]/u.test(value)
  ) {
    context.addIssue({ code: "custom", message: "Invalid asset display name" });
  }
});

const legacyAssetSchema = z.object({
  display_name: assetDisplayNameSchema,
  kind: z.enum(["image", "video"]),
  resource: resourceRefSchema,
}).strict();

const assetListSchema = z.array(legacyAssetSchema).min(1).max(16)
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

const bgmSchema = z.object({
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

const animationSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({
    mode: z.literal("provider"),
    parameters: standardSafeJsonRecordSchema,
    selection: legacyCapabilitySelectionSchema,
  }).strict(),
]);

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

export const legacyAssetBasedInputSchema = z.object({
  analysis: legacyCapabilitySelectionSchema,
  animation: animationSchema,
  assets: assetListSchema,
  bgm: bgmSchema,
  execution: z.object({
    runninghub_concurrency: z.number().int().min(1).max(8),
  }).strict(),
  intent: boundedText(100_000),
  schema_version: z.literal(1),
  speech: legacyNormalizedSpeechSchema,
  target_duration_seconds: z.number().int().min(15).max(120),
  template: templateBundleRefSchema,
  template_params: standardSafeJsonRecordSchema.nullable(),
  title: boundedText(200),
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
