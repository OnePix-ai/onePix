import {
  assetBasedAssetInputSchema,
  assetBasedInputSchema,
  standardSafeJsonValueSchema,
  type AssetBasedInputV1,
} from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
  taskIdSchema,
} from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import { z } from "zod";

import {
  standardProviderSnapshotTraceSchema,
  standardWarningSchema,
} from "../standard/contracts.js";
import { assetBasedTemplateDescriptorSchema } from "./descriptors.js";

const videoArtifactSchema = artifactRefSchema.refine(
  (artifact) => artifact.kind === "video",
  "Expected a video artifact",
);
const imageArtifactSchema = artifactRefSchema.refine(
  (artifact) => artifact.kind === "image",
  "Expected an image artifact",
);

const analyzedDescriptionSchema = z.string().max(20_000).superRefine(
  (value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected an asset description" });
    }
  },
);

export const assetBasedAnalyzedAssetSchema = assetBasedAssetInputSchema.extend({
  description: analyzedDescriptionSchema,
}).strict();

const narrationSchema = z.string().max(10_000).superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected non-whitespace narration" });
  }
});

export const assetBasedScriptSceneSchema = z.object({
  asset_reference: z.string().min(1).max(255),
  duration_seconds: z.number().finite().positive().max(120),
  narrations: z.array(narrationSchema).min(1).max(5),
  scene_number: z.number().int().min(1).max(100),
}).strict();

export const assetBasedPlannedSceneSchema = z.object({
  asset: assetBasedAssetInputSchema,
  duration_seconds: z.number().finite().positive().max(120),
  narrations: z.array(narrationSchema).min(1).max(5),
  scene_number: z.number().int().min(1).max(100),
}).strict();

const inventoryOperationSchema = z.enum([
  "speech",
  "speech_concat",
  "materialized",
  "animated",
  "tail",
  "composed",
  "segment",
  "concat",
  "final",
]);

export const assetBasedArtifactInventoryItemSchema = z.object({
  artifact: artifactRefSchema,
  frame_index: z.number().int().min(0).nullable(),
  operation: inventoryOperationSchema,
  path: relativeArtifactPathSchema,
  size_bytes: z.number().int().min(0),
}).strict().superRefine((value, context) => {
  const terminal = value.operation === "concat" || value.operation === "final";
  if (terminal !== (value.frame_index === null)) {
    context.addIssue({ code: "custom", message: "Only terminal inventory items omit frame index" });
  }
  const validKind = value.operation === "speech" || value.operation === "speech_concat"
    ? value.artifact.kind === "audio"
    : value.operation === "materialized"
      ? value.artifact.kind === "image" || value.artifact.kind === "video"
      : value.operation === "tail" || value.operation === "composed"
        ? value.artifact.kind === "image"
        : value.artifact.kind === "video";
  if (!validKind) {
    context.addIssue({ code: "custom", message: "Inventory operation and artifact kind disagree", path: ["artifact", "kind"] });
  }
});

const progressSchema = z.object({
  completed_work: z.number().int().min(0),
  total_work: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (value.completed_work > value.total_work) {
    context.addIssue({ code: "custom", message: "Completed work exceeds total work" });
  }
});

export const assetBasedContextSchema = z.object({
  analyzed_assets: z.array(assetBasedAnalyzedAssetSchema).max(16),
  final_probe: normalizedProbeSchema.nullable(),
  final_video: videoArtifactSchema.nullable(),
  input: assetBasedInputSchema,
  inventory: z.array(assetBasedArtifactInventoryItemSchema),
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  scenes: z.array(assetBasedPlannedSceneSchema).max(100),
  schema_version: z.literal(1),
  script: z.array(assetBasedScriptSceneSchema).max(100),
  storyboard: storyboardSchema.nullable(),
  tail_frame: imageArtifactSchema.nullable(),
  task_id: taskIdSchema,
  template: assetBasedTemplateDescriptorSchema.nullable(),
  title: z.string().max(200).nullable(),
  warnings: z.array(standardWarningSchema),
  workspace_path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  if (value.progress.total_work !== value.input.assets.length + 7) {
    context.addIssue({ code: "custom", message: "AssetBased total work is invalid", path: ["progress", "total_work"] });
  }
  for (const [index, asset] of value.input.assets.entries()) {
    if (asset.resource.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Input asset must belong to the task", path: ["input", "assets", index, "resource", "task_id"] });
    }
  }
  if (value.analyzed_assets.length !== 0 && value.analyzed_assets.length !== value.input.assets.length) {
    context.addIssue({ code: "custom", message: "Analyzed asset index must be empty or complete", path: ["analyzed_assets"] });
  }
  for (const [index, analyzed] of value.analyzed_assets.entries()) {
    const input = value.input.assets[index];
    if (
      input === undefined ||
      analyzed.display_name !== input.display_name ||
      analyzed.kind !== input.kind ||
      analyzed.resource.id !== input.resource.id ||
      analyzed.resource.digest !== input.resource.digest ||
      analyzed.resource.task_id !== input.resource.task_id
    ) {
      context.addIssue({ code: "custom", message: "Analyzed asset must preserve input order and identity", path: ["analyzed_assets", index] });
    }
  }
  if (value.template !== null && (
    value.template.bundle.id !== value.input.template.id ||
    value.template.bundle.version !== value.input.template.version ||
    value.template.bundle.digest !== value.input.template.digest
  )) {
    context.addIssue({ code: "custom", message: "Resolved template must match input", path: ["template", "bundle"] });
  }
  if (value.title !== null && value.title !== value.input.title) {
    context.addIssue({ code: "custom", message: "Title must preserve AssetBased input", path: ["title"] });
  }
  for (const [index, scene] of value.scenes.entries()) {
    if (scene.scene_number !== index + 1) {
      context.addIssue({ code: "custom", message: "Planned scenes must be contiguous", path: ["scenes", index, "scene_number"] });
    }
    if (!value.input.assets.some((asset) => asset.resource.id === scene.asset.resource.id)) {
      context.addIssue({ code: "custom", message: "Planned scene asset must come from input", path: ["scenes", index, "asset"] });
    }
  }
  for (const [index, scene] of value.script.entries()) {
    if (scene.scene_number !== index + 1) {
      context.addIssue({ code: "custom", message: "Script scenes must be contiguous", path: ["script", index, "scene_number"] });
    }
  }
  for (const field of ["final_video", "tail_frame"] as const) {
    const artifact = value[field];
    if (artifact !== null && artifact.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Artifact must belong to the task", path: [field, "task_id"] });
    }
  }
  for (const [index, item] of value.inventory.entries()) {
    if (item.artifact.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Inventory artifact must belong to the task", path: ["inventory", index, "artifact", "task_id"] });
    }
  }
  if (!standardSafeJsonValueSchema.safeParse(value).success) {
    context.addIssue({ code: "custom", message: "AssetBased context must contain safe JSON" });
  }
});

export const assetBasedOutputSchema = z.object({
  duration_seconds: z.number().finite().nonnegative(),
  final_video: videoArtifactSchema,
  frame_count: z.number().int().min(0).max(100),
  inventory: z.array(assetBasedArtifactInventoryItemSchema),
  media_summary: normalizedProbeSchema,
  pipeline: z.object({
    id: z.literal("asset-based"),
    version: z.literal("1.0.0"),
  }).strict(),
  schema_version: z.literal(1),
  size_bytes: z.number().int().min(0),
  storyboard: storyboardSchema,
  task_id: taskIdSchema,
  warnings: z.array(standardWarningSchema),
}).strict().superRefine((value, context) => {
  if (value.final_video.task_id !== value.task_id) {
    context.addIssue({ code: "custom", message: "Final video must belong to the task", path: ["final_video", "task_id"] });
  }
});

export type AssetBasedAnalyzedAsset =
  z.output<typeof assetBasedAnalyzedAssetSchema>;
export type AssetBasedContextV1 = z.output<typeof assetBasedContextSchema>;
export type AssetBasedInput = AssetBasedInputV1;
export type AssetBasedOutputV1 = z.output<typeof assetBasedOutputSchema>;
