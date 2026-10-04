import {z} from "zod";
import {pipelineCheckpointSchema,sha256Schema} from "@onepix/domain";
const id=z.string().min(1).max(256),revision=z.number().int().safe().nonnegative();
const work=z.object({id,revision,digest:sha256Schema}).strict();
/** Host-authenticated local application identity. It neither confirms nor seals production. */
export const phaseFeedbackStoryboardProofSchema=z.object({
 schema_version:z.literal(1),parent_operation_id:id,admission_digest:sha256Schema,
 original:z.object({phase_id:id,phase_proof_digest:sha256Schema,owner_id:id,owner_digest:sha256Schema,request_digest:sha256Schema,policy_digest:sha256Schema,target_seal_digest:sha256Schema,checkpoint:pipelineCheckpointSchema,checkpoint_digest:sha256Schema}).strict(),
 binding:z.object({action_event_id:id,operation_id:id,phase_id:id,phase_proof_digest:sha256Schema,work,review_id:id,
  feedback:z.object({event_id:id,sequence:revision,digest:sha256Schema}).strict(),model_digest:sha256Schema,request_digest:sha256Schema,resources_digest:sha256Schema,intent_digest:sha256Schema}).strict(),
 continuation_id:id,original_decision_event_id:id,request_event_id:id,
 decision:z.object({event_id:id,digest:sha256Schema}).strict(),application:z.object({event_id:id,operation_id:id}).strict(),proposed:work,
}).strict().superRefine((v,c)=>{
 if(v.parent_operation_id!==v.binding.operation_id||v.original.phase_id!==v.binding.phase_id||v.original.phase_proof_digest!==v.binding.phase_proof_digest||v.proposed.id!==v.binding.work.id||v.proposed.revision!==v.binding.work.revision+1||v.original.checkpoint.completed_stage!=="prepare_production"||v.original.checkpoint.next_stage!=="produce_assets"||v.original.checkpoint.request_sha256!==v.original.request_digest)c.addIssue({code:"custom",message:"phase_feedback_original_binding_mismatch"});
});
export type PhaseFeedbackStoryboardProof=z.infer<typeof phaseFeedbackStoryboardProofSchema>;
export type PhaseFeedbackAuthorityMode="fresh_effect"|"reconciliation"|"read";
