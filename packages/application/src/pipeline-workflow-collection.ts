import {z} from "zod";
import {historyJsonValueSchema,resourceRefSchema,sha256Schema} from "@onepix/domain";
import {canonicalCreationValue} from "./creation/contracts.js";
import {pipelineNativeSourceSchema,pipelineNativeSourceTerminalSchema} from "./pipeline-native-source.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),id=z.string().min(1).max(256),shape=pipelineNativeSourceSchema.shape;
/** Provenance of one original workflow collection, not a provider dispatch or spend owner. */
export const pipelineWorkflowCollectionSchema=z.object({
 schema_version:shape.schema_version,id,run:shape.run,request:shape.request,request_digest:sha256Schema,checkpoint:shape.checkpoint,checkpoint_digest:sha256Schema,plan:shape.plan,plan_digest:sha256Schema,storyboard_owner:shape.storyboard_owner,shot_id:id,frame_index:shape.frame_index,
 role:z.enum(["speech","animation"]),part_index:z.number().int().min(0).max(4),workflow_key:id,
 provider_request:historyJsonValueSchema,provider_request_digest:sha256Schema,descriptor:historyJsonValueSchema,descriptor_digest:sha256Schema,
 submit:z.object({call_id:id,result_ref:resourceRefSchema,request_digest:sha256Schema,provider_snapshot_digest:sha256Schema,external_task_ref:id,adapter:z.object({id,version:id}).strict()}).strict(),
}).strict().superRefine((v,c)=>{
 const {run,request,checkpoint,plan}=v;
 if(run.origin.kind!=="creation"||!["asset-based","short-drama"].includes(run.pipeline_id)||request.pipeline_id!==run.pipeline_id||checkpoint.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||checkpoint.pipeline_version!==run.pipeline_version||checkpoint.task_id!==run.task_id||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||checkpoint.request_sha256!==v.request_digest||!same(checkpoint.original_request,request)||!same(checkpoint.context.input,request.input)||plan.request_digest!==v.request_digest||plan.checkpoint_digest!==v.checkpoint_digest||plan.effective.pipeline_id!==run.pipeline_id||plan.effective.task_id!==run.task_id||plan.document.shots[v.frame_index]?.id!==v.shot_id||plan.effective.shots[v.frame_index]?.id!==v.shot_id||v.role==="animation"&&v.part_index!==0)c.addIssue({code:"custom",message:"Workflow collection original phase/target mismatch"});
 const body=z.object({task_id:z.string(),selection:z.object({workflow_id:id}).passthrough(),correlation_id:id}).passthrough().safeParse(v.provider_request),descriptor=z.object({execution:z.literal("workflow"),selection:z.unknown(),adapter:z.unknown()}).passthrough().safeParse(v.descriptor);
 if(!body.success||!descriptor.success||body.data.task_id!==run.task_id||!same(body.data.selection,descriptor.data.selection)||!same(descriptor.data.adapter,v.submit.adapter)||v.submit.result_ref.task_id!==run.task_id||v.submit.request_digest!==v.provider_request_digest||(run.pipeline_id==="short-drama"?v.role!=="animation"||v.part_index!==0||!/^drama_[a-f0-9]{64}$/u.test(v.workflow_key):v.workflow_key!==(v.role==="speech"?`frame.${v.frame_index}.speech.${v.part_index}`:`frame.${v.frame_index}.animation`)))c.addIssue({code:"custom",message:"Workflow collection original submit mismatch"});
});
export type PipelineWorkflowCollection=z.infer<typeof pipelineWorkflowCollectionSchema>;
export const pipelineWorkflowCollectionTerminalSchema=pipelineNativeSourceTerminalSchema;
export type PipelineWorkflowCollectionTerminal=z.infer<typeof pipelineWorkflowCollectionTerminalSchema>;
