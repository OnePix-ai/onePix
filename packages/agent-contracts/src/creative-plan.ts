import {
  seriesProductionPipelineStages,shortDramaPipelineStages,assetPreparationPipelineStages,
  actionTransferPipelineStages,
  audioTranscriptionPipelineStages,
  contractVersionSchema,
  digitalHumanPipelineStages,
  imageToVideoPipelineStages,
  pipelineStageSchema,
  pipelineStages,
} from "@onepix/domain";
import { z } from "zod";

import { budgetPolicySchema, MAX_TOOL_CALLS } from "./budget.js";
import {
  addPreflightIssues,
  agentDottedIdentifierSchema,
  agentPipelineReferenceSchema,
  agentRelativeArtifactPathSchema,
  agentToolReferenceSchema,
  findHistorySafetyIssue,
  preflightJsonValue,
  secretSafeStringSchema,
  type JsonObject,
} from "./safety.js";

export const MAX_PLAN_STEPS = 64;
export const MAX_TOOLS_PER_STEP = 32;
export const MAX_TARGET_ARTIFACTS = 128;
export const MAX_CAPABILITY_REQUIREMENTS = 64;
export const MAX_APPROVAL_POINTS = 32;
export const MAX_CONSTRAINT_DEPTH = 32;
export const MAX_CONSTRAINT_NODES = 2_048;
export const MAX_CONSTRAINT_KEYS = 128;
export const MAX_CONSTRAINT_ARRAY_ITEMS = 256;
export const MAX_CONSTRAINT_STRING_BYTES = 16 * 1_024;
export const MAX_CONSTRAINT_BYTES = 64 * 1_024;

const safeFreeTextSchema = (maxLength: number) =>
  secretSafeStringSchema(z.string().min(1).max(maxLength), "Free text contains secret-bearing syntax");

export const targetArtifactSchema = z
  .object({
    kind: agentDottedIdentifierSchema,
    path: agentRelativeArtifactPathSchema,
  })
  .strict();

export const creativePlanStepSchema = z
  .object({
    description: safeFreeTextSchema(4_096),
    id: agentDottedIdentifierSchema,
    stage: pipelineStageSchema,
    tools: z.array(agentToolReferenceSchema).min(1).max(MAX_TOOLS_PER_STEP),
    version: contractVersionSchema,
  })
  .strict();

const pipelinePlanStepSchema = creativePlanStepSchema.extend({
  tools: z.array(agentToolReferenceSchema).max(MAX_TOOLS_PER_STEP),
});

export const approvalPointSchema = z
  .object({
    checkpoint_id: agentDottedIdentifierSchema,
    description: safeFreeTextSchema(1_024),
    stage: pipelineStageSchema,
  })
  .strict();

const estimatesSchema = z
  .object({
    approval_points: z.number().int().min(0).max(MAX_APPROVAL_POINTS),
    cost_microunits: z.number().int().min(0),
    time_ms: z.number().int().min(0),
    tool_calls: z.number().int().min(0),
  })
  .strict();

export const constraintsSchema: z.ZodType<JsonObject> = z
  .unknown()
  .transform((value, context) => {
    const preflight = preflightJsonValue(value, {
      maxArrayItems: MAX_CONSTRAINT_ARRAY_ITEMS,
      maxDepth: MAX_CONSTRAINT_DEPTH,
      maxNodes: MAX_CONSTRAINT_NODES,
      maxObjectKeys: MAX_CONSTRAINT_KEYS,
      maxSerializedBytes: MAX_CONSTRAINT_BYTES,
      maxStringBytes: MAX_CONSTRAINT_STRING_BYTES,
    });
    if (!preflight.ok) {
      addPreflightIssues(context, preflight.issues);
      return z.NEVER;
    }
    return preflight.value;
  })
  .superRefine((value, context) => {
    if (value === null || Array.isArray(value) || typeof value !== "object") {
      context.addIssue({ code: "custom", message: "constraints must be a plain JSON object" });
      return;
    }
    const historyIssue = findHistorySafetyIssue(value);
    if (historyIssue !== undefined) {
      context.addIssue({ code: "custom", message: historyIssue.message, path: [...historyIssue.path] });
    }
  })
  .transform((value) => {
    if (value === null || Array.isArray(value) || typeof value !== "object") {
      return z.NEVER;
    }
    return value;
  });

export const creativePlanSchema = z
  .object({
    approval_points: z.array(approvalPointSchema).max(MAX_APPROVAL_POINTS),
    budget: budgetPolicySchema,
    capability_requirements: z.array(agentDottedIdentifierSchema).max(MAX_CAPABILITY_REQUIREMENTS),
    constraints: constraintsSchema,
    estimates: estimatesSchema,
    max_steps: z.number().int().min(1).max(MAX_PLAN_STEPS),
    pipeline: agentPipelineReferenceSchema,
    schema_version: z.literal(1),
    steps: z.array(pipelinePlanStepSchema).min(1).max(MAX_PLAN_STEPS),
    target_artifacts: z.array(targetArtifactSchema).min(1).max(MAX_TARGET_ARTIFACTS),
  })
  .strict()
  .superRefine((plan, context) => {
    if (plan.steps.length > plan.max_steps) {
      context.addIssue({
        code: "custom",
        message: "Plan steps exceed max_steps",
        path: ["steps"],
      });
    }
    if (plan.estimates.cost_microunits > plan.budget.max_cost_microunits) {
      context.addIssue({ code: "custom", message: "Estimated cost exceeds budget", path: ["estimates", "cost_microunits"] });
    }
    if (plan.estimates.time_ms > plan.budget.max_time_ms) {
      context.addIssue({ code: "custom", message: "Estimated time exceeds budget", path: ["estimates", "time_ms"] });
    }
    if (plan.estimates.tool_calls > plan.budget.max_tool_calls) {
      context.addIssue({ code: "custom", message: "Estimated tool calls exceed budget", path: ["estimates", "tool_calls"] });
    }
    if (plan.estimates.approval_points > plan.budget.max_approval_points) {
      context.addIssue({ code: "custom", message: "Estimated approvals exceed budget", path: ["estimates", "approval_points"] });
    }

    const stepIds = new Set<string>();
    const toolReferences = new Set<string>();
    let totalToolCalls = 0;
    let previousStageIndex = -1;
    const stageOrder: readonly string[] = plan.pipeline.id === "series-production"?seriesProductionPipelineStages:plan.pipeline.id === "short-drama"?shortDramaPipelineStages:plan.pipeline.id === "asset-preparation"?assetPreparationPipelineStages:plan.pipeline.id === "action-transfer"
      ? actionTransferPipelineStages
      : plan.pipeline.id === "audio-transcription"
      ? audioTranscriptionPipelineStages
      : plan.pipeline.id === "digital-human"
      ? digitalHumanPipelineStages
      : plan.pipeline.id === "image-to-video"
      ? imageToVideoPipelineStages
      : pipelineStages;
    for (const [stepIndex, step] of plan.steps.entries()) {
      if (!step.tools.length && !["short-drama", "asset-preparation", "series-production"].includes(plan.pipeline.id)) {
        context.addIssue({ code: "custom", message: "Tool-driven plan stages require a Tool reference", path: ["steps", stepIndex, "tools"] });
      }
      if (stepIds.has(step.id)) {
        context.addIssue({ code: "custom", message: "Duplicate plan step ID", path: ["steps", stepIndex, "id"] });
      }
      stepIds.add(step.id);
      const stageIndex = stageOrder.indexOf(step.stage);
      if (stageIndex < 0) {
        context.addIssue({ code: "custom", message: "Plan stage is incompatible with the pipeline", path: ["steps", stepIndex, "stage"] });
      }
      if (stageIndex < previousStageIndex) {
        context.addIssue({ code: "custom", message: "Plan steps must follow pipeline stage order", path: ["steps", stepIndex, "stage"] });
      }
      previousStageIndex = stageIndex;
      totalToolCalls += step.tools.length;
      for (const [toolIndex, tool] of step.tools.entries()) {
        const key = `${tool.id}@${tool.version}`;
        if (toolReferences.has(key)) {
          context.addIssue({ code: "custom", message: "Duplicate tool reference", path: ["steps", stepIndex, "tools", toolIndex] });
        }
        toolReferences.add(key);
      }
    }
    if (totalToolCalls > plan.budget.max_tool_calls || totalToolCalls > MAX_TOOL_CALLS) {
      context.addIssue({ code: "custom", message: "Plan tool calls exceed budget", path: ["steps"] });
    }

    const artifactPaths = new Set<string>();
    for (const [artifactIndex, artifact] of plan.target_artifacts.entries()) {
      if (artifactPaths.has(artifact.path)) {
        context.addIssue({ code: "custom", message: "Duplicate target artifact path", path: ["target_artifacts", artifactIndex, "path"] });
      }
      artifactPaths.add(artifact.path);
    }

    const capabilities = new Set<string>();
    for (const [capabilityIndex, capability] of plan.capability_requirements.entries()) {
      if (capabilities.has(capability)) {
        context.addIssue({ code: "custom", message: "Duplicate capability requirement", path: ["capability_requirements", capabilityIndex] });
      }
      capabilities.add(capability);
    }

    const approvalIds = new Set<string>();
    for (const [approvalIndex, approval] of plan.approval_points.entries()) {
      if (!stageOrder.includes(approval.stage)) {
        context.addIssue({ code: "custom", message: "Approval stage is incompatible with the pipeline", path: ["approval_points", approvalIndex, "stage"] });
      }
      if (approvalIds.has(approval.checkpoint_id)) {
        context.addIssue({ code: "custom", message: "Duplicate approval checkpoint ID", path: ["approval_points", approvalIndex, "checkpoint_id"] });
      }
      approvalIds.add(approval.checkpoint_id);
    }
    if (plan.approval_points.length > plan.budget.max_approval_points) {
      context.addIssue({ code: "custom", message: "Plan approvals exceed budget", path: ["approval_points"] });
    }
  });

export type TargetArtifactV1 = z.infer<typeof targetArtifactSchema>;
export type CreativePlanStepV1 = z.infer<typeof creativePlanStepSchema>;
export type ApprovalPointV1 = z.infer<typeof approvalPointSchema>;
export type CreativePlanV1 = z.infer<typeof creativePlanSchema>;

void contractVersionSchema;
