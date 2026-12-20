import {compositionPlanningLimits} from "./composition-capacity.js";
import {creationProductionPhasePublicationSchema} from "./production-phase-review.js";
import {localCompositionRepairLinkSchema} from "./local-composition-repair.js";
import {phaseFeedbackStoryboardProofSchema} from "./phase-feedback-storyboard.js";
import {productionPlanSchema} from "./production-plan.js";
import { z } from "zod";
import {
  creationArtifactRevisionRefSchema,
  artifactRecordSchema, artifactRefSchema, videoCreationDocumentSchema, historyJsonValueSchema,
  isoDateTimeSchema, pipelineCheckpointSchema, pipelineRequestSchema, resourceRevisionRefSchema,
  resourceScopeSchema, resourceRefSchema, sameResourceScope, sha256Schema, taskIdSchema, taskRunOriginSchema, taskWorkspaceRecordSchema, taskOwnershipScope,
} from "@onepix/domain";
import { capabilitySelectionSchema } from "../capability.js";
import { compositionExecutionBudgetSchema, compositionExecutionVariantSchema, shortDramaFinalCompositionBudgetPolicy } from "./composition-execution-contracts.js";

const id = z.string().min(1).max(256);
/** Immutable identity only: mutable run status is checked separately at dispatch. */
export const pipelineRunCompositionIdentitySchema = z.object({
  task_id: taskIdSchema, created_at: isoDateTimeSchema,
  pipeline_id: z.enum(["standard", "asset-based", "short-drama"]), pipeline_version: z.literal("1.0.0"),
  provider_invocation_scope: z.enum(["direct", "agent-interactive"]), origin: taskRunOriginSchema,
}).strict();
export const pipelineRunCompositionSourceSchema = z.object({
  artifact: artifactRefSchema, record: artifactRecordSchema,
  original: z.object({ id, revision: z.number().int().nonnegative(), digest: sha256Schema }).strict(),
  evidence: historyJsonValueSchema, materializations:z.array(resourceRefSchema).min(1).max(128).optional(),
}).strict().superRefine((v, c) => {
  if (v.artifact.task_id !== v.record.task_id || v.artifact.kind !== v.record.kind || v.artifact.digest !== v.record.sha256 || v.original.digest !== v.artifact.digest) {
    c.addIssue({ code: "custom", message: "pipeline_composition_source_identity_mismatch" });
  }
});
export const pipelineCompositionPhaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("final") }).strict(),
  z.object({ kind: z.literal("storyboard"), phase_id: id, feedback_derivation:phaseFeedbackStoryboardProofSchema.optional(),
    source_map: z.array(z.object({ shot_id: id, source: creationArtifactRevisionRefSchema,
      treatment: z.enum(["selected-source", "labelled-placeholder"]) }).strict()).min(1).max(64),
  }).strict(),
]);
/** Host-only original admission; never accepted as an IPC/model assertion. */
export const pipelineRunCompositionRecordSchema = z.object({
  schema_version: z.literal(1), id, execution_id: id,
  phase: pipelineCompositionPhaseSchema,
  run: pipelineRunCompositionIdentitySchema, request: pipelineRequestSchema, request_digest: sha256Schema,
  workspace: taskWorkspaceRecordSchema, scope: resourceScopeSchema, workspace_root_digest: sha256Schema,
  snapshots: z.object({
    provider: z.object({ id: z.string().regex(/^provider_snapshot_[a-f0-9]{64}$/u), digest: sha256Schema }).strict().refine(v => v.id === `provider_snapshot_${v.digest}`),
    // The host revalidates the original Agent admission. Retain only its typed identity
    // and full digest here; generic history JSON intentionally rejects authority keys.
    creation: z.object({ operation_id: id, task_session_id: id, admission_digest: sha256Schema,
      identity_digest: sha256Schema, input_digest: sha256Schema,
      source_kind: z.enum(["direct", "stage", "approved_plan", "series_child"]) }).strict().optional(),
    resources: z.array(resourceRevisionRefSchema).max(256), models: z.array(capabilitySelectionSchema).max(64),
  }).strict(),
  checkpoint: pipelineCheckpointSchema, checkpoint_digest: sha256Schema,
  sources: z.array(pipelineRunCompositionSourceSchema).max(compositionPlanningLimits.maxSources),
  document: videoCreationDocumentSchema, document_digest: sha256Schema,
  variant: compositionExecutionVariantSchema, styles: z.array(resourceRevisionRefSchema.refine(v => v.kind === "style")).max(64),
  budget: compositionExecutionBudgetSchema,
}).strict().superRefine((v, c) => {
  const run = v.run, checkpoint = v.checkpoint;
  const creation = v.snapshots.creation;
  if (run.origin.kind === "creation" ? !creation || creation.operation_id !== run.origin.operation_id || creation.task_session_id !== run.origin.task_session_id : creation !== undefined) {
    c.addIssue({ code: "custom", message: "pipeline_composition_original_creation_snapshot_mismatch" });
  }
  if (v.request.pipeline_id !== run.pipeline_id || v.request.pipeline_version !== run.pipeline_version ||
      checkpoint.task_id !== run.task_id || checkpoint.context.task_id !== run.task_id ||
      checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
      checkpoint.request_sha256 !== v.request_digest || (v.phase.kind === "final"
        ? checkpoint.completed_stage !== "produce_assets" || checkpoint.next_stage !== "post_production" || v.variant.purpose !== "export"
        : checkpoint.completed_stage !== (run.pipeline_id==="short-drama"?"plan_storyboards":"initialize_storyboard") || checkpoint.next_stage !== "prepare_production" || v.variant.purpose !== "preview" || v.variant.policy_version !== "production-phase-v1") ||
      v.workspace.task_id !== run.task_id || v.sources.some(source => source.artifact.task_id !== run.task_id) ||
      v.budget.parent.id !== v.id) c.addIssue({ code: "custom", message: "pipeline_composition_original_identity_mismatch" });
  if (v.budget.policy_version === shortDramaFinalCompositionBudgetPolicy && (run.pipeline_id !== "short-drama" || v.phase.kind !== "final" || v.variant.id !== "final")) {
    c.addIssue({ code: "custom", message: "pipeline_composition_short_drama_final_budget_mismatch" });
  }
  if (v.phase.kind === "final" && v.document.timeline.clips.some(clip => v.document.artifacts.some(artifact => artifact.id === clip.artifact.id && artifact.revision === clip.artifact.revision && "placeholder" in artifact && artifact.placeholder))) {
    c.addIssue({ code: "custom", message: "pipeline_final_placeholder_promotion_denied" });
  }
  if (v.phase.kind === "storyboard") {
    const mappings = v.phase.source_map;
    const feedback=v.phase.feedback_derivation;
    if(feedback&&(v.run.origin.kind!=="creation"||feedback.parent_operation_id!==v.run.origin.operation_id||feedback.original.phase_id!==v.phase.phase_id||feedback.original.request_digest!==v.request_digest||feedback.original.checkpoint.task_id!==v.run.task_id||feedback.admission_digest!==v.snapshots.creation?.admission_digest||feedback.proposed.id!==v.document.id||feedback.proposed.revision!==v.document.revision||feedback.proposed.digest!==v.document_digest))c.addIssue({code:"custom",message:"pipeline_feedback_storyboard_binding_mismatch"});
    for (const row of mappings) {
      const artifact = v.document.artifacts.find(artifact => artifact.id === row.source.id && artifact.revision === row.source.revision);
      const placeholder = artifact && "placeholder" in artifact ? artifact.placeholder : undefined;
      if (row.treatment === "labelled-placeholder" ? placeholder?.phase_id !== v.phase.phase_id : Boolean(placeholder)) c.addIssue({ code: "custom", message: "pipeline_storyboard_placeholder_label_mismatch" });
    }
    if (mappings.length !== v.document.shots.length || new Set(mappings.map(row => row.shot_id)).size !== mappings.length ||
      mappings.some(row => !v.document.shots.some(shot => shot.id === row.shot_id && shot.selected_visual?.id === row.source.id && shot.selected_visual.revision === row.source.revision))) {
      c.addIssue({ code: "custom", message: "pipeline_storyboard_exact_source_map_required" });
    }
  }
  if (!sameResourceScope(taskOwnershipScope(v.workspace), v.scope)) {
    c.addIssue({ code: "custom", message: "pipeline_composition_workspace_scope_mismatch" });
  }
});
export type PipelineRunCompositionRecord = z.infer<typeof pipelineRunCompositionRecordSchema>;
export type PipelineRunCompositionIdentity = z.infer<typeof pipelineRunCompositionIdentitySchema>;
export interface PipelineRunCompositionStore {
  get(id: string): Promise<PipelineRunCompositionRecord | undefined>;
  getPublication(id: string): Promise<PipelineRunCompositionPublication | undefined>;
  complete(value: PipelineRunCompositionPublication): Promise<void>;
  admit(record: PipelineRunCompositionRecord): Promise<PipelineRunCompositionRecord>;
}

export const pipelineRunCompositionPublicationSchema = z.object({ schema_version: z.literal(1), id, owner_digest: sha256Schema, receipt_ref: resourceRefSchema, local_repair:localCompositionRepairLinkSchema.optional() }).strict();
export type PipelineRunCompositionPublication = z.infer<typeof pipelineRunCompositionPublicationSchema>;

/** Immutable phase child for original runs without a CreationSession owner. */
export const pipelineRunProductionRecordSchema=z.object({schema_version:z.literal(1),owner_id:id,owner_digest:sha256Schema,checkpoint:pipelineCheckpointSchema,checkpoint_digest:sha256Schema,plan:productionPlanSchema,plan_digest:sha256Schema,creation_seal:z.object({phase:creationProductionPhasePublicationSchema,allowance:z.json()}).strict().optional()}).strict().superRefine((value,ctx)=>{
 if(value.checkpoint.completed_stage!=="prepare_production"||value.checkpoint.next_stage!=="produce_assets"||value.checkpoint.task_id!==value.plan.effective.task_id||value.checkpoint.pipeline_id!==value.plan.effective.pipeline_id||value.checkpoint.request_sha256!==value.plan.request_digest||value.checkpoint_digest!==value.plan.checkpoint_digest)ctx.addIssue({code:"custom",message:"pipeline_production_checkpoint_mismatch"});
});
export type PipelineRunProductionRecord=z.infer<typeof pipelineRunProductionRecordSchema>;
export function standaloneProductionAllowanceIdentity(owner:PipelineRunCompositionRecord){return {kind:"original-run" as const,run:owner.run,request:owner.request,policy:owner.budget};}
