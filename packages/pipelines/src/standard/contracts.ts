import {explicitSilentNarrations} from "./silence.js";
import {pipelineCompositionThumbnailSchema} from "../full-pipeline-composition.js";
import {styleLocalEffectsReportSchema,continuityGenerationOutcomeSchema, resolvedStylePlanSchema} from "@onepix/application";
import {productionPlanSchema} from "@onepix/application";
import {finalProductionTimingSchema} from "@onepix/application";
import { productionPhaseResultSchema } from "@onepix/application";
import {
  canonicalCreationValue, standardInputSchema,
  standardSafeJsonValueSchema,
  type StandardInputV2,
} from "@onepix/application";
import {
  artifactRefSchema,
  videoCreationDocumentSchema,
  creationShotRecipeSchema,
  resourceRefSchema,
  resourceRevisionRefSchema,
  pipelineReferenceSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
  taskIdSchema,
} from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import {
  providerSnapshotIdSchema,
  type ProviderSnapshotId,
} from "@onepix/model-ports";
import { z } from "zod";

import {
  standardRegistryIdentitySchema,
  standardTemplateDescriptorSchema,
} from "./descriptors.js";
import {
  standardCheckpointTitleSchema,
  standardNarrationSchema,
  standardVisualPromptSchema,
} from "./safety.js";

const videoArtifactRefSchema = artifactRefSchema.refine(
  (artifact) => artifact.kind === "video",
  "Expected a video ArtifactRef",
);

const standardStoryboardSchema = storyboardSchema.superRefine((storyboard, context) => {
  const parsed = standardSafeJsonValueSchema.safeParse(storyboard);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      context.addIssue({
        code: "custom",
        message: "Storyboard must contain only Standard-safe JSON",
        path: issue.path,
      });
    }
  }
  for (const field of ["media_workflow", "tts_workflow"] as const) {
    const identity = storyboard.config[field];
    if (
      identity !== null &&
      !standardRegistryIdentitySchema.safeParse(identity).success
    ) {
      context.addIssue({
        code: "custom",
        message: "Storyboard workflow fields must contain registry identities",
        path: ["config", field],
      });
    }
  }
});

const operationOrder = {
  speech: 0,
  visual: 1,
  composed: 2,
  segment: 3,
  music: 4,
  effect: 5,
  concat: 6,
  final: 7,
} as const;

const inventoryOperationSchema = z.enum([
  "speech",
  "visual",
  "composed",
  "segment",
  "music",
  "effect",
  "concat",
  "final",
]);

export const standardArtifactInventoryItemSchema = z.object({
  style_receipt: resourceRefSchema.optional(),
  artifact: artifactRefSchema,
  frame_index: z.number().int().min(0).nullable(),
  operation: inventoryOperationSchema,
  path: relativeArtifactPathSchema,
  size_bytes: z.number().int().min(0),
  probe: normalizedProbeSchema.optional(),
  source_receipt: resourceRefSchema.optional(),
  effect_source: resourceRefSchema.optional(),
}).strict().superRefine((value, context) => {
  const finalOperation = value.operation === "effect" || value.operation === "music" || value.operation === "concat" || value.operation === "final";
  if (finalOperation !== (value.frame_index === null)) {
    context.addIssue({ code: "custom", message: "Final operations must not have a frame index" });
  }
  const validKind =
    value.operation === "effect" || value.operation === "music" || value.operation === "speech"
      ? value.artifact.kind === "audio"
      : value.operation === "visual"
        ? value.artifact.kind === "image" || value.artifact.kind === "video"
        : value.operation === "composed"
          ? value.artifact.kind === "image"
          : value.artifact.kind === "video";
  if ((value.operation === "effect") !== Boolean(value.effect_source)) context.addIssue({ code: "custom", message: "Effect inventory requires its exact original resource" });
  if (!validKind) {
    context.addIssue({
      code: "custom",
      message: `Artifact kind does not match ${value.operation} operation`,
      path: ["artifact", "kind"],
    });
  }
});

function addInventoryIssues(
  inventory: readonly z.output<typeof standardArtifactInventoryItemSchema>[],
  context: z.RefinementCtx,
) {
  const ids = new Set<string>();
  const paths = new Set<string>();
  let previous: readonly [number, number] | undefined;
  for (const [index, item] of inventory.entries()) {
    const duplicate = inventory.slice(0, index).find(previous => previous.artifact.id === item.artifact.id || previous.path === item.path);
    const { frame_index: ignoredFrame, ...identity } = item;
    const reusableVisual = duplicate && item.operation === "visual" && item.source_receipt && duplicate.frame_index !== ignoredFrame && canonicalCreationValue(identity) === canonicalCreationValue(Object.fromEntries(Object.entries(duplicate).filter(([key]) => key !== "frame_index")));
    const reusableAudio = duplicate && item.operation === "effect" && duplicate.operation === "music" && item.source_receipt && canonicalCreationValue([item.artifact, item.path, item.size_bytes, item.probe, item.source_receipt]) === canonicalCreationValue([duplicate.artifact, duplicate.path, duplicate.size_bytes, duplicate.probe, duplicate.source_receipt]);
    const reusableSpeech = duplicate && item.operation === "speech" && duplicate.operation === "speech" && duplicate.frame_index !== ignoredFrame && canonicalCreationValue(identity) === canonicalCreationValue(Object.fromEntries(Object.entries(duplicate).filter(([key]) => key !== "frame_index")));
    const reusable = reusableVisual || reusableAudio || reusableSpeech;
    if (ids.has(item.artifact.id) && !reusable) {
      context.addIssue({ code: "custom", message: "Artifact inventory IDs must be unique", path: [index, "artifact", "id"] });
    }
    ids.add(item.artifact.id);
    if (paths.has(item.path) && !reusable) {
      context.addIssue({ code: "custom", message: "Artifact inventory paths must be unique", path: [index, "path"] });
    }
    paths.add(item.path);
    const current: readonly [number, number] = [
      item.frame_index ?? Number.MAX_SAFE_INTEGER,
      operationOrder[item.operation],
    ];
    if (previous !== undefined && (current[0] < previous[0] || current[0] === previous[0] && (current[1] < previous[1] || current[1] === previous[1] && item.operation !== "effect"))) {
      context.addIssue({ code: "custom", message: "Artifact inventory must use deterministic frame and operation ordering", path: [index] });
    }
    previous = current;
  }
}

export const standardWarningSchema = z.union([
  z.object({
    code: z.literal("PERSISTENCE_WARNING"),
    message: z.literal("Task metadata could not be saved"),
    retryable: z.boolean(),
    target: z.literal("metadata"),
  }).strict(),
  z.object({
    code: z.literal("PERSISTENCE_WARNING"),
    message: z.literal("Storyboard could not be saved"),
    retryable: z.boolean(),
    target: z.literal("storyboard"),
  }).strict(),
]);

const warningsSchema = z.array(standardWarningSchema).superRefine((warnings, context) => {
  let previous = -1;
  const seen = new Set<string>();
  for (const [index, warning] of warnings.entries()) {
    const current = warning.target === "metadata" ? 0 : 1;
    if (seen.has(warning.target) || current <= previous) {
      context.addIssue({ code: "custom", message: "Warnings must be unique and deterministically ordered", path: [index] });
    }
    seen.add(warning.target);
    previous = current;
  }
});

const progressSchema = z.object({
  completed_work: z.number().int().min(0),
  total_work: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (value.completed_work > value.total_work) {
    context.addIssue({ code: "custom", message: "Completed work cannot exceed total work" });
  }
});

export interface StandardProviderSnapshotTrace {
  readonly provider_snapshot_id: ProviderSnapshotId;
  readonly provider_snapshot_sha256: string;
}

export const standardProviderSnapshotTraceSchema = z.object({
  provider_snapshot_id: providerSnapshotIdSchema,
  provider_snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict().superRefine((value, context) => {
  if (
    value.provider_snapshot_sha256 !==
      value.provider_snapshot_id.slice("provider_snapshot_".length)
  ) {
    context.addIssue({
      code: "custom",
      message: "Provider snapshot trace digest must match its ID",
      path: ["provider_snapshot_sha256"],
    });
  }
}).transform((value) =>
  Object.freeze(value) as StandardProviderSnapshotTrace
);

export const standardContextSchema = z.object({
  final_timing: finalProductionTimingSchema.optional(),
  resolved_style_plan: resolvedStylePlanSchema.optional(),
  continuity_results:z.array(continuityGenerationOutcomeSchema).max(1088).optional(),
  production_plan:productionPlanSchema.optional(),
  production_source_context:z.record(z.string(),z.json()).optional(),
  production_preparation: productionPhaseResultSchema.optional(),
  prepared_recipes: z.array(z.object({ target_shot_id: z.string().nullable(), recipe: creationShotRecipeSchema }).strict()).optional(),
  prepared_style: resourceRevisionRefSchema.refine(ref => ref.kind === "style").optional(),
  composition: z.object({thumbnail:pipelineCompositionThumbnailSchema.optional(),style_effects:styleLocalEffectsReportSchema.optional(), document: videoCreationDocumentSchema, owner_id: z.string().min(1), receipt_ref: resourceRefSchema, work_ref: resourceRefSchema }).strict().optional(),
  final_probe: normalizedProbeSchema.nullable(),
  final_video: videoArtifactRefSchema.nullable(),
  input: standardInputSchema,
  inventory: z.array(standardArtifactInventoryItemSchema).superRefine(addInventoryIssues),
  narrations: z.array(z.union([standardNarrationSchema,z.literal("")])).max(100),
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  schema_version: z.literal(1),
  storyboard: standardStoryboardSchema.nullable(),
  task_id: taskIdSchema,
  template: standardTemplateDescriptorSchema.nullable(),
  template_category: z.enum(["static", "image", "video"]).nullable(),
  title: standardCheckpointTitleSchema.nullable(),
  visual_prompts: z.array(standardVisualPromptSchema.nullable()).max(100),
  warnings: warningsSchema,
  workspace_path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  const speechWorkflowId = value.input.speech?.mode === "workflow"
    ? value.input.speech.selection.workflow_id
    : undefined;
  const visualWorkflowId = "workflow_id" in value.input.visual
    ? value.input.visual.workflow_id
    : undefined;
  for (const [field, identity] of [
    ["speech", speechWorkflowId],
    ["visual", visualWorkflowId],
  ] as const) {
    if (
      identity !== undefined &&
      !standardRegistryIdentitySchema.safeParse(identity).success
    ) {
      context.addIssue({
        code: "custom",
        message: "Standard workflow selection must use a registry identity",
        path: ["input", field, "selection", "workflow_id"],
      });
    }
  }
  if (value.template === null) {
    if (value.template_category !== null) {
      context.addIssue({
        code: "custom",
        message: "Template category requires a resolved descriptor",
        path: ["template_category"],
      });
    }
  } else {
    if (
      value.template.bundle.id !== value.input.template.id ||
      value.template.bundle.version !== value.input.template.version ||
      value.template.bundle.digest !== value.input.template.digest
    ) {
      context.addIssue({
        code: "custom",
        message: "Resolved template must match the Standard input template",
        path: ["template", "bundle"],
      });
    }
    if (value.template_category !== value.template.category) {
      context.addIssue({
        code: "custom",
        message: "Template category must match the resolved descriptor",
        path: ["template_category"],
      });
    }
  }
  if (value.title !== null) {
    if (value.input.title !== undefined) {
      if (value.title !== value.input.title) {
        context.addIssue({
          code: "custom",
          message: "Context title must preserve the supplied input title",
          path: ["title"],
        });
      }
    } else if (value.title.trim().length === 0 || [...value.title].length > 15) {
      context.addIssue({
        code: "custom",
        message: "Generated title must be non-whitespace and at most 15 Unicode code points",
        path: ["title"],
      });
    }
  }
  const silentSlots=explicitSilentNarrations(value.input);
  const unsealedSilence=value.production_plan===undefined&&silentSlots!==undefined&&silentSlots.length===value.narrations.length&&(value.input.authoring?.shots===undefined||value.input.authoring.shots.length===silentSlots.length)&&value.narrations.every(text=>text==="");
  for(const [index,text] of value.narrations.entries())if(text===""&&!unsealedSilence&&(value.production_plan?.effective.shots[index]?.narration?.parts.length!==0||value.production_plan.document.shots[index]?.narration?.parts.length!==0))context.addIssue({code:"custom",message:"Empty narration requires explicit aligned authoring or the exact sealed silence"});
  if (value.narrations.length !== value.visual_prompts.length) {
    context.addIssue({ code: "custom", message: "Narrations and visual prompts must have equal lengths" });
  }
  for (const [index, item] of value.inventory.entries()) {
    if (item.artifact.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Inventory artifact must belong to the task", path: ["inventory", index, "artifact", "task_id"] });
    }
  }
  if (value.final_video !== null && value.final_video.task_id !== value.task_id) {
    context.addIssue({ code: "custom", message: "Final video must belong to the task", path: ["final_video", "task_id"] });
  }
});

export const standardOutputSchema = z.object({
  style_effects:styleLocalEffectsReportSchema.optional(),
  duration_seconds: z.number().finite().nonnegative(),
  final_video: videoArtifactRefSchema,
  frame_count: z.number().int().min(0).max(100),
  inventory: z.array(standardArtifactInventoryItemSchema).superRefine(addInventoryIssues),
  media_summary: normalizedProbeSchema,
  pipeline: pipelineReferenceSchema.refine(
    (value) => value.id === "standard" && value.version === "1.0.0",
    "Expected standard@1.0.0",
  ),
  schema_version: z.literal(1),
  size_bytes: z.number().int().min(0),
  storyboard: standardStoryboardSchema,
  task_id: taskIdSchema,
  warnings: warningsSchema,
}).strict().superRefine((value, context) => {
  if (value.final_video.task_id !== value.task_id) {
    context.addIssue({ code: "custom", message: "Final video must belong to the task", path: ["final_video", "task_id"] });
  }
  for (const [index, item] of value.inventory.entries()) {
    if (item.artifact.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Inventory artifact must belong to the task", path: ["inventory", index, "artifact", "task_id"] });
    }
  }
});

export type StandardContextV1 = z.output<typeof standardContextSchema>;
export type StandardOutputV1 = z.output<typeof standardOutputSchema>;
export type StandardWarningV1 = z.output<typeof standardWarningSchema>;
export type StandardInput = StandardInputV2;
