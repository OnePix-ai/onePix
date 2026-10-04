import {z} from "zod";
import {artifactRefSchema,artifactRecordSchema,historyJsonValueSchema,pipelineCheckpointSchema,pipelineRequestSchema,resourceRefSchema,sha256Schema} from "@onepix/domain";
import {canonicalCreationValue} from "./creation/contracts.js";
import {pipelineRunCompositionIdentitySchema} from "./creation/pipeline-run-composition.js";
import {productionPlanSchema} from "./creation/production-plan.js";
const id=z.string().min(1).max(256),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const intended=artifactRefSchema.omit({digest:true});
/** This persisted envelope is not an executor. The host parses the identical job with mediaJobSchema. */
const job=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("extractFrame"),operation:z.literal("extract_final_frame"),video:artifactRefSchema,output:intended}).strict(),
 z.object({kind:z.literal("concatAudio"),operation:z.literal("normalize_and_concat"),audio:historyJsonValueSchema,duration_ms:z.number().int().positive(),inputs:z.array(z.object({artifact:artifactRefSchema,probe:historyJsonValueSchema}).strict()).min(2).max(5),output:intended,verification:z.literal("reprobe_audio_inputs_and_match")}).strict(),
]);
export const pipelineProducedInputEvidenceSchema=z.object({artifact:artifactRefSchema,proof:z.discriminatedUnion("kind",[
 z.object({kind:z.literal("source-publication"),owner_id:id,owner_digest:sha256Schema,receipt:resourceRefSchema}).strict(),
 z.object({kind:z.literal("provider-result"),call_id:id,result_ref:resourceRefSchema,request:historyJsonValueSchema,request_digest:sha256Schema,provider_snapshot_digest:sha256Schema}).strict(),
 z.object({kind:z.literal("native-terminal"),id,terminal_digest:sha256Schema}).strict(),
 z.object({kind:z.literal("provider-observation"),id,terminal_digest:sha256Schema}).strict(),
 z.object({kind:z.literal("workflow-collection"),id,terminal_digest:sha256Schema}).strict(),
])}).strict();
export const pipelineNativeSourceSchema=z.object({
 schema_version:z.literal(1),id,run:pipelineRunCompositionIdentitySchema,request:pipelineRequestSchema,request_digest:sha256Schema,
 checkpoint:pipelineCheckpointSchema,checkpoint_digest:sha256Schema,plan:productionPlanSchema,plan_digest:sha256Schema,
 storyboard_owner:z.object({id,digest:sha256Schema}).strict(),shot_id:id,frame_index:z.number().int().min(0).max(63),role:z.enum(["previous_tail","narration_concat"]),
 job,job_digest:sha256Schema,correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),inputs:z.array(pipelineProducedInputEvidenceSchema).min(1).max(5),
}).strict().superRefine((value,ctx)=>{
 const {run,request,checkpoint,plan}=value,refs=value.job.kind==="extractFrame"?[value.job.video]:value.job.inputs.map(input=>input.artifact);
 if(run.pipeline_id!=="asset-based"||request.pipeline_id!==run.pipeline_id||checkpoint.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||checkpoint.pipeline_version!==run.pipeline_version||checkpoint.task_id!==run.task_id||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||checkpoint.request_sha256!==value.request_digest||!same(checkpoint.original_request,request)||!same(checkpoint.context.input,request.input)||plan.request_digest!==value.request_digest||plan.checkpoint_digest!==value.checkpoint_digest||plan.effective.pipeline_id!==run.pipeline_id||plan.effective.task_id!==run.task_id||plan.document.shots[value.frame_index]?.id!==value.shot_id||plan.effective.shots[value.frame_index]?.id!==value.shot_id)ctx.addIssue({code:"custom",message:"Native source original phase/shot binding mismatch"});
 if(value.role==="previous_tail"?(value.job.kind!=="extractFrame"||value.job.output.kind!=="image"||refs.some(ref=>ref.kind!=="video")):(value.job.kind!=="concatAudio"||value.job.output.kind!=="audio"||refs.some(ref=>ref.kind!=="audio")))ctx.addIssue({code:"custom",message:"Native source role/job binding mismatch"});
 if(value.job.output.task_id!==run.task_id||refs.some(ref=>ref.task_id!==run.task_id)||!same(refs,value.inputs.map(input=>input.artifact)))ctx.addIssue({code:"custom",message:"Native source exact input task/order mismatch"});
 for(const input of value.inputs){const proof=input.proof,ref=proof.kind==="provider-result"?proof.result_ref:proof.kind==="source-publication"?proof.receipt:undefined;if(ref&&ref.task_id!==run.task_id)ctx.addIssue({code:"custom",message:"Native source foreign receipt"});}
});
export type PipelineNativeSource=z.infer<typeof pipelineNativeSourceSchema>;
export type PipelineProducedInputEvidence=z.infer<typeof pipelineProducedInputEvidenceSchema>;
export const pipelineNativeSourceTerminalSchema=z.object({schema_version:z.literal(1),id,owner_digest:sha256Schema,artifact:artifactRefSchema,record:artifactRecordSchema,probe:historyJsonValueSchema.nullable()}).strict();
export type PipelineNativeSourceTerminal=z.infer<typeof pipelineNativeSourceTerminalSchema>;

/** Standalone provenance only; creation calls keep their original provider-call owner. */
export const pipelineObservedProviderSchema=z.object({
 schema_version:z.literal(1),id,run:pipelineRunCompositionIdentitySchema,request:pipelineRequestSchema,request_digest:sha256Schema,
 checkpoint:pipelineCheckpointSchema,checkpoint_digest:sha256Schema,plan:productionPlanSchema,plan_digest:sha256Schema,
 storyboard_owner:z.object({id,digest:sha256Schema}).strict(),shot_id:id,frame_index:z.number().int().min(0).max(63),role:z.enum(["speech","animation"]),part_index:z.number().int().min(0).max(4),
 provider_request:historyJsonValueSchema,provider_request_digest:sha256Schema,provider_snapshot:historyJsonValueSchema,provider_snapshot_digest:sha256Schema,
 selection:z.object({provider_id:id,profile_id:id,model_id:id,workflow_id:id.optional()}).strict(),
}).strict().superRefine((value,ctx)=>{
 const {run,request,checkpoint,plan}=value;
 if(run.origin.kind!=="standalone"||run.pipeline_id!=="asset-based"||request.pipeline_id!==run.pipeline_id||checkpoint.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||checkpoint.pipeline_version!==run.pipeline_version||checkpoint.task_id!==run.task_id||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||checkpoint.request_sha256!==value.request_digest||!same(checkpoint.original_request,request)||!same(checkpoint.context.input,request.input)||plan.request_digest!==value.request_digest||plan.checkpoint_digest!==value.checkpoint_digest||plan.effective.pipeline_id!==run.pipeline_id||plan.effective.task_id!==run.task_id||plan.document.shots[value.frame_index]?.id!==value.shot_id||plan.effective.shots[value.frame_index]?.id!==value.shot_id||value.role==="animation"&&value.part_index!==0)ctx.addIssue({code:"custom",message:"Observed provider original phase/target mismatch"});
 const actual=value.provider_request;
 if(!actual||typeof actual!=="object"||Array.isArray(actual)||actual.task_id!==run.task_id||!same(actual.selection,value.selection)||typeof actual.correlation_id!=="string")ctx.addIssue({code:"custom",message:"Observed provider request/selection mismatch"});
});
export type PipelineObservedProvider=z.infer<typeof pipelineObservedProviderSchema>;
export const pipelineObservedProviderTerminalSchema=pipelineNativeSourceTerminalSchema.extend({provider_output:historyJsonValueSchema,provider_output_digest:sha256Schema}).strict();
export type PipelineObservedProviderTerminal=z.infer<typeof pipelineObservedProviderTerminalSchema>;
