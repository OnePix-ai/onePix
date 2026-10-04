import {z} from "zod";
import {artifactRefSchema,artifactRecordSchema,historyJsonValueSchema,pipelineCheckpointSchema,pipelineRequestSchema,sha256Schema} from "@onepix/domain";
import {pipelineRunCompositionIdentitySchema} from "./creation/pipeline-run-composition.js";
import {productionPlanSchema} from "./creation/production-plan.js";
import {pipelineProducedInputEvidenceSchema} from "./pipeline-native-source.js";
import {canonicalCreationValue} from "./creation/contracts.js";
const id=z.string().min(1).max(256),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Exact local publication fact for an already succeeded creation provider call. No dispatch state. */
export const pipelineCreationProviderPublicationSchema=z.object({
 schema_version:z.literal(1),id,run:pipelineRunCompositionIdentitySchema,request:pipelineRequestSchema,request_digest:sha256Schema,
 checkpoint:pipelineCheckpointSchema,checkpoint_digest:sha256Schema,plan:productionPlanSchema,plan_digest:sha256Schema,
 storyboard_owner:z.object({id,digest:sha256Schema}).strict(),admission_digest:sha256Schema,
 shot_id:id,frame_index:z.number().int().min(0).max(63),role:z.enum(["speech","animation"]),part_index:z.number().int().min(0).max(4),
 evidence:pipelineProducedInputEvidenceSchema,record:artifactRecordSchema,probe:historyJsonValueSchema,
}).strict().superRefine((value,ctx)=>{
 const {run,request,checkpoint,plan,evidence,record}=value,proof=evidence.proof;
 if(run.origin.kind!=="creation"||run.pipeline_id!=="asset-based"||request.pipeline_id!==run.pipeline_id||checkpoint.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||checkpoint.pipeline_version!==run.pipeline_version||checkpoint.task_id!==run.task_id||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||checkpoint.request_sha256!==value.request_digest||!same(checkpoint.original_request,request)||!same(checkpoint.context.input,request.input)||plan.request_digest!==value.request_digest||plan.checkpoint_digest!==value.checkpoint_digest||plan.effective.pipeline_id!==run.pipeline_id||plan.effective.task_id!==run.task_id||plan.document.shots[value.frame_index]?.id!==value.shot_id||plan.effective.shots[value.frame_index]?.id!==value.shot_id)ctx.addIssue({code:"custom",message:"Creation publication original phase/target mismatch"});
 if(proof.kind!=="provider-result"||proof.result_ref.task_id!==run.task_id||evidence.artifact.task_id!==run.task_id||evidence.artifact.kind!==(value.role==="speech"?"audio":"video")||record.task_id!==run.task_id||record.kind!==evidence.artifact.kind||record.sha256!==evidence.artifact.digest||value.role==="animation"&&value.part_index!==0)ctx.addIssue({code:"custom",message:"Creation publication exact provider/record mismatch"});
 const parsed=artifactRefSchema.safeParse(evidence.artifact);if(!parsed.success)ctx.addIssue({code:"custom",message:"Creation publication missing artifact"});
});
export type PipelineCreationProviderPublication=z.infer<typeof pipelineCreationProviderPublicationSchema>;
