import {creationAppliedResourceProofsSchema} from "./creation-port.js";
import { z } from "zod";
import { artifactRefSchema,sha256Schema } from "@onepix/domain";
import { creationDecisionSchema } from "./creation.js";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u),integer=z.number().int().safe().nonnegative(),text=z.string().max(256*1024),run={continuation_id:id},request={...run,request_event_id:id};
export const phaseFeedbackBindingSchema=z.object({
 action_event_id:id,operation_id:id,phase_id:id,phase_proof_digest:sha256Schema,
 work:z.object({id,revision:integer,digest:sha256Schema}).strict(),review_id:id,
 feedback:z.object({event_id:id,sequence:integer,digest:sha256Schema}).strict(),
 model_digest:sha256Schema,request_digest:sha256Schema,resources_digest:sha256Schema,intent_digest:sha256Schema,
}).strict();
export const phaseFeedbackDecisionSchema=z.discriminatedUnion("type",[creationDecisionSchema.options[0],creationDecisionSchema.options[2],creationDecisionSchema.options[3].refine(value=>value.stage==="rough_cut","phase_feedback_review_stage_mismatch")]);
export const phaseFeedbackPayloadSchemas=[
 z.object({type:z.literal("phase.feedback.request"),...run,adopted_conversation_id:id.optional(),adopted_decision_event_id:id.optional(),binding:phaseFeedbackBindingSchema,applied_resources:creationAppliedResourceProofsSchema(32)}).strict(),
 z.object({type:z.literal("phase.feedback.decision"),...request,decision:phaseFeedbackDecisionSchema}).strict(),
 z.object({type:z.literal("phase.feedback.application"),...request,decision_event_id:id,operation_id:id}).strict(),
 z.object({type:z.literal("phase.feedback.observation"),...request,operation_id:id,status:z.enum(["succeeded","failed","unknown"]),receipt_revision:integer.optional(),message:text.optional()}).strict().refine(value=>value.status!=="succeeded"||value.receipt_revision!==undefined,"phase_feedback_receipt_required"),
 z.object({type:z.literal("phase.feedback.response"),...request,decision_event_id:id,text,verified_previews:z.array(artifactRefSchema).max(32)}).strict(),
 z.object({type:z.literal("phase.feedback.unknown"),...request,message:text}).strict(),
 z.object({type:z.literal("phase.feedback.failure"),...request,decision_event_id:id.optional(),message:text}).strict(),
] as const;
export const phaseFeedbackSlotSchema=z.object({
 request_event_id:id,binding:phaseFeedbackBindingSchema,status:z.enum(["unknown","decided","applying","applied","failed"]),
 decision:z.object({event_id:id,type:z.enum(["reply","revise_document","submit_review"])}).strict().optional(),
 application:z.object({operation_id:id,event_id:id,receipt_revision:integer.optional()}).strict().optional(),
 result_document_revision:integer.optional(),
}).strict().superRefine((value,ctx)=>{
 if(value.status!=="unknown"&&!value.decision||value.application&&!value.decision||["applying","applied"].includes(value.status)&&!value.application||value.status==="failed"&&!value.application&&value.result_document_revision!==value.binding.work.revision||value.status==="applied"&&(value.application?.receipt_revision===undefined||value.result_document_revision===undefined))ctx.addIssue({code:"custom",message:"phase_feedback_slot_invalid"});
});
export type PhaseFeedbackBinding=z.infer<typeof phaseFeedbackBindingSchema>;
export type PhaseFeedbackDecision=z.infer<typeof phaseFeedbackDecisionSchema>;
export type PhaseFeedbackSlot=z.infer<typeof phaseFeedbackSlotSchema>;
