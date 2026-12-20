import { compositionPlanningLimits } from "./composition-capacity.js";
import { z } from "zod";
import { artifactRefSchema, creationDeliveryOutput, videoCreationDocumentSchema, historyJsonValueSchema, resourceRefSchema, resourceRevisionRefSchema, relativeArtifactPathSchema, resourceScopeSchema, sha256Schema, taskIdSchema, isoDateTimeSchema } from "@onepix/domain";
const id=z.string().min(1).max(256);
const bytes=(max:number)=>z.number().int().positive().max(max);
export const defaultCompositionInputBytes = 256 * 1024 * 1024;
export const shortDramaFinalCompositionInputBytes = 384 * 1024 * 1024;
export const shortDramaFinalCompositionBudgetPolicy = "short-drama-final-v1";
export const compositionExecutionIntentSchema=z.object({execution_id:id,owner:z.union([z.object({kind:z.enum(["creation","representative"]),admission_id:id}).strict(),z.object({kind:z.literal("pipeline-run"),admission_id:id,task_id:taskIdSchema,run_created_at:isoDateTimeSchema,request_digest:sha256Schema}).strict()])}).strict();
const allowance=(input:number,output:number,time:number)=>z.object({max_attempts:z.literal(1),max_input_bytes:bytes(input),max_output_bytes:bytes(output),max_duration_ms:bytes(time)}).strict();
export const compositionExecutionBudgetSchema=z.object({schema_version:z.literal(1),id,parent:z.object({id,digest:sha256Schema}).strict(),policy_version:id,composition:allowance(shortDramaFinalCompositionInputBytes,512*1024*1024,600_000),thumbnail:allowance(512*1024*1024,24*1024*1024,600_000)}).strict().superRefine((v,c)=>{
 if(v.policy_version!==shortDramaFinalCompositionBudgetPolicy&&v.composition.max_input_bytes>defaultCompositionInputBytes)c.addIssue({code:"custom",path:["composition","max_input_bytes"],message:"Input allowance exceeds the composition policy"});
});
const intended=z.object({schema_version:z.literal(1),id:z.string().regex(/^art_[a-z0-9]{26}$/u),task_id:taskIdSchema,kind:z.enum(["video","image"])}).strict();
export const compositionThumbnailPolicySchema=z.object({output:intended.refine(v=>v.kind==="image"),frame:z.number().int().min(0).max(compositionPlanningLimits.maxFrames-1),width:z.number().int().positive().max(4096),height:z.number().int().positive().max(4096),fit:z.enum(["contain","cover"])}).strict().refine(v=>v.width*v.height<=1920*1920);
export const compositionExecutionVariantSchema=z.object({id,revision:z.number().int().nonnegative(),purpose:z.enum(["preview","export"]),policy_version:id}).strict()
 .refine(value=>value.id!=="ready_prefix"||value.purpose==="preview","Adopted prefix must stay a preview");
/** Immutable host binding. Numeric/media payloads are additionally parsed by the media host. */
export const compositionExecutionBindingSchema=z.object({schema_version:z.literal(1),intent:compositionExecutionIntentSchema,owner_digest:sha256Schema,task_id:taskIdSchema,scope:resourceScopeSchema,
 document:videoCreationDocumentSchema,document_digest:sha256Schema,work_ref:resourceRefSchema,variant:compositionExecutionVariantSchema,
 sources:z.array(historyJsonValueSchema).max(compositionPlanningLimits.maxSources),source_receipts:z.array(resourceRefSchema).min(1).max(256),scenes:z.array(historyJsonValueSchema).max(64),scene_receipts:z.array(resourceRefSchema).max(256),styles:z.array(resourceRevisionRefSchema.refine(v=>v.kind==="style")).max(64),
 inputs:z.array(z.union([artifactRefSchema,resourceRefSchema])).min(1).max(compositionPlanningLimits.maxSources+2*compositionPlanningLimits.maxRasterPlanes),output_path:relativeArtifactPathSchema,thumbnail_path:relativeArtifactPathSchema,output:intended.refine(v=>v.kind==="video"),thumbnail:compositionThumbnailPolicySchema,job_ref:resourceRefSchema,job_digest:sha256Schema,budget:compositionExecutionBudgetSchema,
 retained_export:z.object({recovery_id:id,original_execution_id:id,original_journal_digest:sha256Schema,video_receipt:resourceRefSchema}).strict().optional(),
}).strict().superRefine((v,c)=>{
 if(v.output_path!==`media/${v.output.id}.mp4`||v.thumbnail_path!==`media/${v.thumbnail.output.id}.png`)c.addIssue({code:"custom",message:"Execution output path differs from intended artifact"});
 if(v.output.id===v.thumbnail.output.id||v.output.task_id!==v.task_id||v.thumbnail.output.task_id!==v.task_id||[v.work_ref,v.job_ref,...v.inputs,...v.source_receipts,...v.scene_receipts].some(ref=>ref.task_id!==v.task_id))c.addIssue({code:"custom",message:"Execution references or output identities differ from task ownership"});
 if(v.thumbnail.frame>=creationDeliveryOutput(v.document).duration_frames)c.addIssue({code:"custom",message:"Thumbnail frame exceeds rendered video"});
 if(v.budget.policy_version===shortDramaFinalCompositionBudgetPolicy&&
    (v.intent.owner.kind!=="pipeline-run"||v.intent.owner.task_id!==v.task_id||v.variant.id!=="final"||v.variant.purpose!=="export"||v.retained_export)){
  c.addIssue({code:"custom",message:"Short-drama final allowance requires the original pipeline export"});
 }
 if(v.retained_export&&(v.intent.owner.kind!=="pipeline-run"||v.intent.owner.task_id!==v.task_id||v.variant.purpose!=="export"||v.retained_export.video_receipt.task_id!==v.task_id||v.retained_export.original_execution_id===v.intent.execution_id))c.addIssue({code:"custom",message:"Retained export recovery requires a separate pipeline export binding"});
});
export const compositionExecutionAttemptSchema=z.object({correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),dispatch:z.enum(["prepared","dispatched"]).optional(),started_at:z.number().int().nonnegative(),deadline_at:z.number().int().positive(),capture_ref:resourceRefSchema.optional(),terminal_ref:resourceRefSchema.optional()}).strict().refine(v=>v.deadline_at>v.started_at&&(!v.terminal_ref||Boolean(v.capture_ref))&&(v.dispatch!=="prepared"||(!v.capture_ref&&!v.terminal_ref)));
export const compositionExecutionJournalSchema=z.object({schema_version:z.literal(1),binding:compositionExecutionBindingSchema,attempts:z.object({composition:compositionExecutionAttemptSchema.optional(),thumbnail:compositionExecutionAttemptSchema.optional()}).strict()}).strict().superRefine((v,c)=>{
 for(const stage of ["composition","thumbnail"] as const){const a=v.attempts[stage];if(a&&(a.deadline_at-a.started_at!==v.binding.budget[stage].max_duration_ms||[a.capture_ref,a.terminal_ref].some(ref=>ref&&ref.task_id!==v.binding.task_id)))c.addIssue({code:"custom",message:"Attempt violates original task or elapsed budget"});}
 if(v.binding.retained_export&&v.attempts.composition)c.addIssue({code:"custom",message:"Retained export recovery may only reserve a thumbnail"});
 if(!v.binding.retained_export&&v.attempts.thumbnail&&!v.attempts.composition?.terminal_ref)c.addIssue({code:"custom",message:"Thumbnail requires original composition publication"});
});
export type CompositionExecutionIntent=z.infer<typeof compositionExecutionIntentSchema>;
export type CompositionExecutionBudget=z.infer<typeof compositionExecutionBudgetSchema>;
export type CompositionExecutionVariant=z.infer<typeof compositionExecutionVariantSchema>;
export type CompositionThumbnailPolicy=z.infer<typeof compositionThumbnailPolicySchema>;
export type CompositionExecutionBinding=z.infer<typeof compositionExecutionBindingSchema>;
export type CompositionExecutionAttempt=z.infer<typeof compositionExecutionAttemptSchema>;
export type CompositionExecutionJournal=z.infer<typeof compositionExecutionJournalSchema>;
export type CompositionExecutionStage="composition"|"thumbnail";
export interface CompositionExecutionStore{
 admit(binding:CompositionExecutionBinding):Promise<CompositionExecutionJournal>;
 get(binding:CompositionExecutionBinding):Promise<CompositionExecutionJournal>;
 reserve(binding:CompositionExecutionBinding,stage:CompositionExecutionStage):Promise<{status:"reserved"|"existing";attempt:CompositionExecutionAttempt}>;
 /** A missing dispatch marker is historical unknown evidence, never permission to retry. */
 claimDispatch(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,correlationId:string):Promise<boolean>;
 capture(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,ref:z.infer<typeof resourceRefSchema>):Promise<void>;
 complete(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,ref:z.infer<typeof resourceRefSchema>):Promise<void>;
}
