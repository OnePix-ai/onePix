import {pipelineProducedInputEvidenceSchema} from "./pipeline-native-source.js";
import {phaseFeedbackStoryboardProofSchema} from "./creation/phase-feedback-storyboard.js";
import { z } from "zod";
import { artifactRefSchema, artifactRecordSchema, historyJsonValueSchema, pipelineCheckpointSchema, pipelineRequestSchema, relativeArtifactPathSchema, resourceRefSchema, sha256Schema, taskWorkspaceRecordSchema } from "@onepix/domain";
import { canonicalCreationValue } from "./creation/contracts.js";
import { pipelineRunCompositionIdentitySchema } from "./creation/pipeline-run-composition.js";
import {creationArtifactSourceSelectionSchema,creationWorkSourceSelectorSchema} from "./creation/creation-artifact-source.js";
import {compositionAdmissionSchema} from "./creation/composition-contracts.js";
import {productionPlanSchema} from "./creation/production-plan.js";
const id = z.string().min(1).max(256);
export const pipelineProducedSourceSelectionSchema=z.object({kind:z.literal("current-produced"),artifact:artifactRefSchema,proof:pipelineProducedInputEvidenceSchema.shape.proof,target:z.object({frame_index:z.number().int().min(0).max(63),shot_id:id,input_role:z.enum(["first_frame","driving_audio"])}).strict()}).strict();
export const pipelineSourceSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task-resource"), ref: resourceRefSchema }).strict(),
  z.object({ kind: z.literal("specialized-output"), artifact: artifactRefSchema.refine(ref => ref.kind === "video") }).strict(),
  creationArtifactSourceSelectionSchema,
  pipelineProducedSourceSelectionSchema,
]);
export const pipelineSourceMaterializationSchema = z.object({
  schema_version: z.literal(1), id, phase: z.enum(["storyboard", "production"]), run: pipelineRunCompositionIdentitySchema,
  request: pipelineRequestSchema, request_digest: sha256Schema,
  checkpoint: pipelineCheckpointSchema, checkpoint_digest: sha256Schema,
  production_plan:productionPlanSchema.optional(),
  feedback_derivation:phaseFeedbackStoryboardProofSchema.optional(),
  workspace: taskWorkspaceRecordSchema, workspace_root_digest: sha256Schema,
  selection: pipelineSourceSelectionSchema,
  logical_selection:creationWorkSourceSelectorSchema.optional(),
  source: z.discriminatedUnion("kind", [
    pipelineProducedSourceSelectionSchema.extend({record:artifactRecordSchema}).strict(),
    z.object({ kind: z.literal("task-resource"), ref: resourceRefSchema, display_name: z.string(), media_type: z.string(), size: z.number().int().positive() }).strict(),
    z.object({ kind: z.literal("specialized-output"), artifact: artifactRefSchema, terminal_id: id, terminal_digest: sha256Schema, record: artifactRecordSchema }).strict(),
    z.object({kind:z.literal("creation-artifact"),artifact:artifactRefSchema,selection:creationArtifactSourceSelectionSchema,record:artifactRecordSchema,provenance:compositionAdmissionSchema.shape.provenance.element.optional()}).strict(),
  ]),
  intended: z.object({ artifact: artifactRefSchema, path: relativeArtifactPathSchema }).strict(),
  creation_proof: z.object({ operation_id: id, admission_digest: sha256Schema }).strict().optional(),
}).strict().superRefine((value, context) => {
  const original = value.source.kind === "task-resource" ? value.source.ref : value.source.artifact;
  const source = value.selection.kind === "task-resource" ? value.selection.ref : value.selection.artifact;
  if (value.source.kind !== value.selection.kind || canonicalCreationValue(original) !== canonicalCreationValue(source) || value.request.pipeline_version !== value.run.pipeline_version || value.checkpoint.pipeline_version !== value.run.pipeline_version || source.digest !== value.intended.artifact.digest || value.intended.artifact.task_id !== value.run.task_id || value.workspace.task_id !== value.run.task_id || value.checkpoint.task_id !== value.run.task_id || value.checkpoint.pipeline_id !== value.run.pipeline_id || value.request.pipeline_id !== value.run.pipeline_id || value.checkpoint.request_sha256 !== value.request_digest || (value.phase === "storyboard" ? value.checkpoint.completed_stage !== "initialize_storyboard" || value.checkpoint.next_stage !== "prepare_production" : value.checkpoint.completed_stage !== "prepare_production" || value.checkpoint.next_stage !== "produce_assets")) context.addIssue({ code: "custom", message: "Source materialization must bind its original selected source and producer stage" });
  if (value.run.origin.kind === "creation" ? value.creation_proof?.operation_id !== value.run.origin.operation_id : value.creation_proof !== undefined) context.addIssue({ code: "custom", message: "Materialization requires its actual creation admission" });
  if(value.selection.kind==="creation-artifact"){
    if(value.source.kind!=="creation-artifact"||canonicalCreationValue(value.source.selection)!==canonicalCreationValue(value.selection)||value.creation_proof?.operation_id!==value.selection.parent_operation_id||value.creation_proof.admission_digest!==value.selection.admission_digest||value.source.record.sha256!==value.selection.artifact.digest||value.source.record.task_id!==value.selection.artifact.task_id||value.source.record.kind!==value.selection.artifact.kind||value.intended.artifact.kind!==value.selection.artifact.kind)context.addIssue({code:"custom",message:"Original creation source proof mismatch"});
  }
  if(value.selection.kind==="current-produced"){
    const selected=value.selection;
    if(value.source.kind!=="current-produced"||canonicalCreationValue({...value.source,record:undefined})!==canonicalCreationValue({...selected,record:undefined})||value.phase!=="production"||!value.production_plan||value.run.pipeline_id!=="asset-based"||value.production_plan.document.shots[selected.target.frame_index]?.id!==selected.target.shot_id||selected.artifact.task_id!==value.run.task_id||selected.artifact.kind!==(selected.target.input_role==="first_frame"?"image":"audio")||value.source.record.task_id!==value.run.task_id||value.source.record.kind!==selected.artifact.kind||value.source.record.sha256!==selected.artifact.digest||value.intended.artifact.kind!==selected.artifact.kind)context.addIssue({code:"custom",message:"Current produced generation source binding mismatch"});
  }
  if(value.production_plan&&(value.phase!=="production"||value.production_plan.checkpoint_digest!==value.checkpoint_digest||value.production_plan.request_digest!==value.request_digest))context.addIssue({code:"custom",message:"Source effective production proof mismatch"});
  const feedback=value.feedback_derivation;
  if(feedback&&(value.phase!=="storyboard"||value.production_plan||value.run.origin.kind!=="creation"||feedback.parent_operation_id!==value.run.origin.operation_id||feedback.original.request_digest!==value.request_digest||feedback.original.checkpoint.task_id!==value.run.task_id||value.creation_proof?.admission_digest!==feedback.admission_digest))context.addIssue({code:"custom",message:"Source feedback proof mismatch"});
  if(value.logical_selection&&(value.selection.kind!=="creation-artifact"||canonicalCreationValue(value.logical_selection.original)!==canonicalCreationValue(value.selection.original)||canonicalCreationValue(value.logical_selection.target)!==canonicalCreationValue(value.selection.target)))context.addIssue({code:"custom",message:"Logical original source expansion mismatch"});
});
export type PipelineSourceMaterialization = z.infer<typeof pipelineSourceMaterializationSchema>;
export const pipelineSourcePublicationSchema = z.object({ schema_version: z.literal(1), id, owner_digest: sha256Schema, artifact: artifactRefSchema, record: artifactRecordSchema, source_receipt: resourceRefSchema, generation_resource: resourceRefSchema.optional(), probe: historyJsonValueSchema.nullable() }).strict();
export type PipelineSourcePublication = z.infer<typeof pipelineSourcePublicationSchema>;
