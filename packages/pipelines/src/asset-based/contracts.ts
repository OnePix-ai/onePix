import {pipelineCompositionThumbnailSchema} from "../full-pipeline-composition.js";
import {pipelineProducedInputEvidenceSchema} from "@onepix/application";
import {styleLocalEffectsReportSchema,continuityGenerationOutcomeSchema, resolvedStylePlanSchema} from "@onepix/application";
import {productionPlanSchema} from "@onepix/application";
import { productionPhaseResultSchema } from "@onepix/application";
import {
  assetBasedAssetInputSchema,
  assetBasedInputSchema,
  isStandardSafeJsonValue,
  type AssetBasedInputV2,
  type JsonObject,
} from "@onepix/application";
import {
  artifactRefSchema,
  videoCreationDocumentSchema,
  creationShotRecipeSchema,
  resourceRefSchema,
  resourceRevisionRefSchema,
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

function freezeValidatedAssetBasedValue<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      freezeValidatedAssetBasedValue(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function immutableAssetBasedSchema<Output>(
  schema: z.ZodType<Output>,
): z.ZodType<Output> {
  const validated = new WeakSet<object>();
  return z.unknown().transform((value, context): Output => {
    if (
      value !== null &&
      typeof value === "object" &&
      validated.has(value)
    ) {
      return value as Output;
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue(
          { ...issue } as Parameters<typeof context.addIssue>[0],
        );
      }
      return z.NEVER;
    }
    const owned = freezeValidatedAssetBasedValue(parsed.data);
    if (owned !== null && typeof owned === "object") validated.add(owned);
    return owned;
  });
}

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

const rawAssetBasedAnalyzedAssetSchema = assetBasedAssetInputSchema.extend({
  description: analyzedDescriptionSchema,
}).strict();
export const assetBasedAnalyzedAssetSchema = immutableAssetBasedSchema(
  rawAssetBasedAnalyzedAssetSchema,
);

const narrationSchema = z.string().max(10_000).superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected non-whitespace narration" });
  }
});

const rawAssetBasedScriptSceneSchema = z.object({
  asset_reference: z.string().min(1).max(255),
  duration_seconds: z.number().finite().positive().max(120),
  narrations: z.array(narrationSchema).min(1).max(5),
  scene_number: z.number().int().min(1).max(100),
}).strict();
export const assetBasedScriptSceneSchema = immutableAssetBasedSchema(
  rawAssetBasedScriptSceneSchema,
);

const rawAssetBasedPlannedSceneSchema = z.object({
  asset: assetBasedAssetInputSchema,
  duration_seconds: z.number().finite().positive().max(120),
  narrations: z.array(narrationSchema).min(1).max(5),
  scene_number: z.number().int().min(1).max(100),
}).strict();
export const assetBasedPlannedSceneSchema = immutableAssetBasedSchema(
  rawAssetBasedPlannedSceneSchema,
);

const inventoryOperationSchema = z.enum([
  "speech",
  "speech_concat",
  "materialized",
  "animated",
  "tail",
  "composed",
  "segment",
  "music",
  "effect",
  "concat",
  "final",
]);

const rawAssetBasedArtifactInventoryItemSchema = z.object({
  artifact: artifactRefSchema,
  frame_index: z.number().int().min(0).nullable(),
  operation: inventoryOperationSchema,
  path: relativeArtifactPathSchema,
  size_bytes: z.number().int().min(0),
  probe: normalizedProbeSchema.optional(),
  source_receipt: resourceRefSchema.optional(),
  generation_proof:pipelineProducedInputEvidenceSchema.shape.proof.optional(),
  style_receipt:resourceRefSchema.optional(),
  effect_source: resourceRefSchema.optional(),
  generation_inputs: z.array(artifactRefSchema).max(8).optional(),
}).strict().superRefine((value, context) => {
  const terminal = value.operation === "effect" || value.operation === "music" || value.operation === "concat" || value.operation === "final";
  if (terminal !== (value.frame_index === null)) {
    context.addIssue({ code: "custom", message: "Only terminal inventory items omit frame index" });
  }
  const validKind = value.operation === "effect" || value.operation === "music" || value.operation === "speech" || value.operation === "speech_concat"
    ? value.artifact.kind === "audio"
    : value.operation === "materialized"
      ? value.artifact.kind === "image" || value.artifact.kind === "video"
      : value.operation === "tail" || value.operation === "composed"
        ? value.artifact.kind === "image"
        : value.artifact.kind === "video";
  if ((value.operation === "effect") !== Boolean(value.effect_source)) context.addIssue({ code: "custom", message: "Effect inventory requires its exact original resource" });
  if (!validKind) {
    context.addIssue({ code: "custom", message: "Inventory operation and artifact kind disagree", path: ["artifact", "kind"] });
  }
});
export const assetBasedArtifactInventoryItemSchema = immutableAssetBasedSchema(
  rawAssetBasedArtifactInventoryItemSchema,
);

const progressSchema = z.object({
  completed_work: z.number().int().min(0),
  total_work: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (value.completed_work > value.total_work) {
    context.addIssue({ code: "custom", message: "Completed work exceeds total work" });
  }
});

const analyzedAssetsSchema = immutableAssetBasedSchema(
  z.array(assetBasedAnalyzedAssetSchema).max(16),
);
const inventorySchema = immutableAssetBasedSchema(
  z.array(assetBasedArtifactInventoryItemSchema),
);
const plannedScenesSchema = immutableAssetBasedSchema(
  z.array(rawAssetBasedPlannedSceneSchema.extend({narrations:z.array(narrationSchema).max(5)})).max(100),
);
const scriptScenesSchema = immutableAssetBasedSchema(
  z.array(rawAssetBasedScriptSceneSchema.extend({narrations:z.array(narrationSchema).max(5)})).max(100),
);
const immutableStoryboardSchema = immutableAssetBasedSchema(storyboardSchema);

const rawAssetBasedContextSchema = z.object({
  resolved_style_plan: resolvedStylePlanSchema.optional(),
  continuity_results:z.array(continuityGenerationOutcomeSchema).max(1088).optional(),
  production_plan:productionPlanSchema.optional(),
  production_source_context:z.record(z.string(),z.json()).optional(),
  prepared_recipes: z.array(z.object({ target_shot_id: z.string().nullable(), recipe: creationShotRecipeSchema }).strict()).optional(),
  prepared_style: resourceRevisionRefSchema.refine(ref => ref.kind === "style").optional(),
  production_preparation: productionPhaseResultSchema.optional(),
  composition: z.object({thumbnail:pipelineCompositionThumbnailSchema.optional(),style_effects:styleLocalEffectsReportSchema.optional(), document: videoCreationDocumentSchema, owner_id: z.string().min(1), receipt_ref: resourceRefSchema, work_ref: resourceRefSchema }).strict().optional(),
  analyzed_assets: analyzedAssetsSchema,
  final_probe: normalizedProbeSchema.nullable(),
  final_video: videoArtifactSchema.nullable(),
  input: assetBasedInputSchema,
  inventory: inventorySchema,
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  scenes: plannedScenesSchema,
  schema_version: z.literal(1),
  script: scriptScenesSchema,
  storyboard: immutableStoryboardSchema.nullable(),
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
  for(const [index,scene] of [...value.scenes,...value.script].entries()){
    const frame=index<value.scenes.length?index:index-value.scenes.length;
    if(!scene.narrations.length&&(value.production_plan?.effective.shots[frame]?.narration?.parts.length!==0||value.production_plan.document.shots[frame]?.narration?.parts.length!==0))context.addIssue({code:"custom",message:"Empty narration requires the exact explicit sealed silence"});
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
  if (!isStandardSafeJsonValue(value)) {
    context.addIssue({ code: "custom", message: "AssetBased context must contain safe JSON" });
  }
});

export type AssetBasedContextV1 =
  z.output<typeof rawAssetBasedContextSchema> & JsonObject;

const validatedAssetBasedContexts = new WeakSet<object>();

export const assetBasedContextSchema: z.ZodType<AssetBasedContextV1> = z
  .unknown()
  .transform((value, context): AssetBasedContextV1 => {
    if (
      value !== null &&
      typeof value === "object" &&
      validatedAssetBasedContexts.has(value)
    ) {
      return value as AssetBasedContextV1;
    }
    const parsed = rawAssetBasedContextSchema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue(
          { ...issue } as Parameters<typeof context.addIssue>[0],
        );
      }
      return z.NEVER;
    }
    const owned = freezeValidatedAssetBasedValue(
      parsed.data,
    ) as AssetBasedContextV1;
    validatedAssetBasedContexts.add(owned);
    return owned;
  });

export const assetBasedOutputSchema = z.object({
  style_effects:styleLocalEffectsReportSchema.optional(),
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
export type AssetBasedInput = AssetBasedInputV2;
export type AssetBasedOutputV1 = z.output<typeof assetBasedOutputSchema>;
