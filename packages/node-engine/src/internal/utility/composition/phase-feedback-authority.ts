import {z} from "zod";
import {CreationPhaseFeedbackRejection} from "@onepix/agent-execution";
import {validateFeedbackCandidate} from "./phase-feedback-candidate.js";
import {readProductionCanonicalDraft} from "./production-canonical-draft.js";
import {phaseFeedbackDecisionSchema,type CreationJournalEventV2,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import {canonicalCreationValue,type PhaseFeedbackAuthorityMode,type PhaseFeedbackStoryboardProof} from "@onepix/application";
import {compositionDigest} from "../media/creation-composition-authority.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Read the actual durable journal; unknown permits reconciliation of an existing result only. */
type PreflightProof=Omit<PhaseFeedbackStoryboardProof,"application">;
type VerificationMode=PhaseFeedbackAuthorityMode|"preflight";
export function assertFeedbackJournalApplication(proof:PhaseFeedbackStoryboardProof|PreflightProof,head:CreationJournalHeadV2,events:readonly CreationJournalEventV2[],mode:VerificationMode,historicalReceipt:boolean){
 const get=(id:string)=>events.find(event=>event.event_id===id),binding=proof.binding;
 const applicationProof="application" in proof?proof.application:undefined;
 const feedback=get(binding.feedback.event_id),request=get(proof.request_event_id),decision=get(proof.decision.event_id),application=applicationProof?get(applicationProof.event_id):undefined,action=get(binding.action_event_id),originalDecision=get(proof.original_decision_event_id);
 if(!feedback||feedback.payload.type!=="user.message"||feedback.sequence!==binding.feedback.sequence||compositionDigest(feedback)!==binding.feedback.digest)throw Error("phase_feedback_event_mismatch");
 if(!request||request.payload.type!=="phase.feedback.request"||request.payload.continuation_id!==proof.continuation_id||!same(request.payload.binding,binding)||feedback.sequence>=request.sequence)throw Error("phase_feedback_request_mismatch");
 if(!decision||decision.payload.type!=="phase.feedback.decision"||decision.payload.continuation_id!==proof.continuation_id||decision.payload.request_event_id!==request.event_id||compositionDigest(decision)!==proof.decision.digest||decision.sequence<=request.sequence)throw Error("phase_feedback_decision_mismatch");
 if(request.payload.adopted_conversation_id||request.payload.adopted_decision_event_id){
  const requestPayload=request.payload;
  const adopted=get(requestPayload.adopted_decision_event_id??""),conversation=events.find(event=>event.payload.type==="conversation.start"&&event.payload.conversation_id===requestPayload.adopted_conversation_id);
  const modelRequest=adopted?.payload.type==="model.decision"?get(adopted.payload.request_event_id):undefined;
  if(!adopted||adopted.payload.type!=="model.decision"||!conversation||conversation.payload.type!=="conversation.start"||conversation.payload.continuation_id!==proof.continuation_id||adopted.payload.continuation_id!==proof.continuation_id||adopted.payload.conversation_id!==conversation.payload.conversation_id||!same(adopted.payload.decision,decision.payload.decision)||adopted.sequence>=request.sequence||!modelRequest||modelRequest.payload.type!=="model.request"||modelRequest.payload.conversation_id!==conversation.payload.conversation_id||modelRequest.sequence<=conversation.sequence||modelRequest.sequence>=adopted.sequence||!same(modelRequest.payload.applied_resources,request.payload.applied_resources)||conversation.payload.binding.message_event_id!==feedback.event_id||conversation.payload.binding.message_digest!==binding.feedback.digest||conversation.payload.binding.work_digest!==binding.work.digest||conversation.payload.binding.model_digest!==binding.model_digest||conversation.payload.binding.outer_action?.event_id!==binding.action_event_id||conversation.payload.binding.outer_action.operation_id!==binding.operation_id||conversation.payload.binding.outer_action.digest!==compositionDigest(action))throw Error("phase_feedback_adopted_context_mismatch");
 }
 if(mode!=="preflight"&&(!applicationProof||!application||application.payload.type!=="phase.feedback.application"||application.payload.continuation_id!==proof.continuation_id||application.payload.request_event_id!==request.event_id||application.payload.decision_event_id!==decision.event_id||application.payload.operation_id!==applicationProof.operation_id||application.sequence<=decision.sequence))throw Error("phase_feedback_application_mismatch");
 if(!action||action.payload.type!=="action.intent"||action.payload.continuation_id!==proof.continuation_id||action.payload.operation_id!==binding.operation_id||action.payload.decision_event_id!==originalDecision?.event_id||originalDecision?.payload.type!=="model.decision"||originalDecision.payload.decision.type!=="command"||originalDecision.payload.decision.tool.id!=="pipeline.execute"||originalDecision.sequence>=action.sequence||action.sequence>=feedback.sequence)throw Error("phase_feedback_original_action_mismatch");
 const c=head.continuation,slot=c?.phase_feedback;
 if(mode==="fresh_effect"&&(historicalReceipt||slot?.status!=="applying"))throw Error("phase_feedback_fresh_application_required");
 if(!historicalReceipt){
  if(!c||c.status!=="active"||c.continuation_id!==proof.continuation_id||c.active_action?.event_id!==action.event_id||c.active_action.operation_id!==binding.operation_id||c.active_decision?.event_id!==originalDecision.event_id||!slot||slot.request_event_id!==request.event_id||!same(slot.binding,binding)||slot.decision?.event_id!==decision.event_id||(mode==="preflight"?slot.application!==undefined||applicationProof!==undefined:!applicationProof||slot.application?.event_id!==application?.event_id||slot.application?.operation_id!==applicationProof.operation_id))throw Error("phase_feedback_application_mismatch");
  if(!(mode==="preflight"?["decided","failed"]:["applying","unknown","applied",...(mode==="read"?["failed"]:[])]).includes(slot.status))throw Error("phase_feedback_application_mismatch");
 }
 const parsed=phaseFeedbackDecisionSchema.parse(decision.payload.decision);
 if(parsed.type==="reply")throw Error("phase_feedback_mutation_decision_required");
 return parsed;
}

import {phaseFeedbackStoryboardProofSchema,productionPhasePolicySchema,productionPhaseTargets,productionPhaseTargetSealSchema,type CreationSessionStore,type PipelineRunCompositionStore,type CheckpointStore} from "@onepix/application";
import {videoCreationDocumentSchema} from "@onepix/domain";
import type {CreationJournalStore} from "@onepix/agent-contracts";
import type {DesktopCreationCompositionAuthority} from "../media/creation-composition-authority.js";
export interface DesktopPhaseFeedbackAuthorityOptions {
 dramaPreparation?:Pick<import("../short-drama/phase-sources.js").NativeDramaPhaseSources,"read">;
 owners:Pick<PipelineRunCompositionStore,"get">;
 sessions:CreationSessionStore;
 journal:CreationJournalStore;
 checkpoints:CheckpointStore;
 creationAuthority:Pick<DesktopCreationCompositionAuthority,"resolveProducerOwner">;
}
const {application:_application,...preflightShape}=phaseFeedbackStoryboardProofSchema.shape;
const preflightProofSchema=z.object(preflightShape).strict();
export const phaseFeedbackIntentDigest=(events:readonly CreationJournalEventV2[],before=Infinity)=>compositionDigest(events.filter(event=>event.sequence<before&&(event.payload.type==="user.message"||event.payload.type==="control.notice")).map(event=>({event_id:event.event_id,sequence:event.sequence,digest:compositionDigest(event)})));
/** Original phase, original journal and original work are all read independently of the caller's proof. */
export class DesktopPhaseFeedbackAuthority {
 constructor(readonly options:DesktopPhaseFeedbackAuthorityOptions){}
 async verify(raw:PhaseFeedbackStoryboardProof,mode:PhaseFeedbackAuthorityMode,signal:AbortSignal){return this.verifyProof(phaseFeedbackStoryboardProofSchema.parse(raw),mode,signal);}
 async verifyPreflight(raw:unknown,signal:AbortSignal){return this.verifyProof(preflightProofSchema.parse(raw),"preflight",signal);}
 private async verifyProof(proof:PhaseFeedbackStoryboardProof|PreflightProof,mode:VerificationMode,signal:AbortSignal){
  signal.throwIfAborted();const o=this.options,application="application" in proof?proof.application:undefined;
  if(proof.parent_operation_id!==proof.binding.operation_id||proof.original.phase_id!==proof.binding.phase_id||proof.original.phase_proof_digest!==proof.binding.phase_proof_digest||proof.proposed.id!==proof.binding.work.id||proof.proposed.revision!==proof.binding.work.revision+1||proof.original.checkpoint.completed_stage!=="prepare_production"||proof.original.checkpoint.next_stage!=="produce_assets"||proof.original.checkpoint.request_sha256!==proof.original.request_digest)throw Error("phase_feedback_original_binding_mismatch");
  const owner=await o.owners.get(proof.original.owner_id);
  if(!owner||owner.phase.kind!=="storyboard"||owner.phase.feedback_derivation||compositionDigest(owner)!==proof.original.owner_digest)throw Error("phase_feedback_original_storyboard_missing");
  const {parent,run}=await o.creationAuthority.resolveProducerOwner(proof.parent_operation_id,signal,mode==="read");
  const state=await o.sessions.get(parent.task_session_id),phase=state?.production_phase;
  if(!state||!phase||!phase.checkpoint||compositionDigest(parent)!==proof.admission_digest||owner.snapshots.creation?.admission_digest!==proof.admission_digest||!same(owner.request,parent.request)||compositionDigest(owner.request)!==owner.request_digest||compositionDigest(owner.checkpoint)!==owner.checkpoint_digest||compositionDigest(owner.document)!==owner.document_digest||compositionDigest(phase.proof)!==proof.original.phase_proof_digest||phase.proof.owner_id!==owner.id||phase.proof.owner_digest!==proof.original.owner_digest||phase.proof.phase_id!==proof.original.phase_id||phase.proof.request_digest!==proof.original.request_digest||!same(phase.checkpoint,proof.original.checkpoint)||compositionDigest(phase.checkpoint)!==proof.original.checkpoint_digest||phase.proof.checkpoint_digest!==proof.original.checkpoint_digest||parent.task_id!==owner.run.task_id||phase.proof.pipeline_operation_id!==parent.operation_id)throw Error("phase_feedback_original_phase_mismatch");
  if(parent.source.kind!=="stage"||parent.source.continuation_id!==proof.continuation_id||parent.source.action_event_id!==proof.binding.action_event_id||parent.source.decision_event_id!==proof.original_decision_event_id||parent.source.model_digest!==proof.binding.model_digest)throw Error("phase_feedback_original_model_action_mismatch");
  const events:CreationJournalEventV2[]=[];
  const visit=(event:CreationJournalEventV2)=>{if(events.length>=10000)throw Error("phase_feedback_journal_limit");events.push(event);};
  if(o.journal.visit)await o.journal.visit(parent.task_session_id,visit);else{let cursor:number|undefined;do{const page=await o.journal.page(parent.task_session_id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(visit);cursor=page.next_cursor;}while(cursor!==undefined);}
  const head=await o.journal.readHead(parent.task_session_id);if(!head)throw Error("phase_feedback_journal_missing");
  const saved=application?phase.derivations?.find(row=>row.proof.operation_id===application.operation_id):undefined,receipt=application?state.receipts.find(row=>row.operation_id===application.operation_id):undefined;
  const historical=Boolean(saved&&receipt&&saved.receipt_revision===receipt.revision&&saved.proof.binding_digest===compositionDigest(proof)&&same(saved.proof.from,{revision:proof.binding.work.revision,digest:proof.binding.work.digest})&&same(saved.proof.to,{revision:proof.proposed.revision,digest:proof.proposed.digest}));
  if(Boolean(saved)!==Boolean(receipt)||saved&&!historical)throw Error("phase_feedback_saved_derivation_mismatch");
  const decision=assertFeedbackJournalApplication(proof,head,events,mode,historical);
  const originalDecision=events.find(event=>event.event_id===proof.original_decision_event_id),request=events.find(event=>event.event_id===proof.request_event_id);
  const originalAction=events.find(event=>event.event_id===proof.binding.action_event_id);
  if(!originalAction||!originalDecision||compositionDigest(originalAction)!==parent.source.action_digest||compositionDigest(originalDecision)!==parent.source.decision_digest)throw Error("phase_feedback_original_action_bytes_changed");
  const originalRequestId=originalDecision?.payload.type==="model.decision"?originalDecision.payload.request_event_id:undefined;
  const originalRequest=events.find(event=>event.event_id===originalRequestId);
  if(!originalRequest||originalRequest.payload.type!=="model.request"||proof.binding.request_digest!==compositionDigest(originalRequest)||request?.payload.type!=="phase.feedback.request"||proof.binding.resources_digest!==compositionDigest(request.payload.applied_resources)||proof.binding.intent_digest!==phaseFeedbackIntentDigest(events,request!.sequence))throw Error("phase_feedback_original_context_mismatch");
  const from=await o.sessions.getDocument(parent.task_session_id,proof.binding.work.revision);
  if(!from||from.id!==proof.binding.work.id||compositionDigest(from)!==proof.binding.work.digest)throw Error("phase_feedback_from_work_missing");
  const document=videoCreationDocumentSchema.parse(decision.type==="revise_document"?decision.document:{...from,revision:from.revision+1});
  if(document.id!==proof.proposed.id||document.revision!==proof.proposed.revision||compositionDigest(document)!==proof.proposed.digest||decision.type==="submit_review"&&(decision.document_revision!==from.revision||decision.artifacts.some(ref=>!from.artifacts.some(artifact=>same(ref,{id:artifact.id,revision:artifact.revision})))))throw Error("phase_feedback_proposed_work_mismatch");
  if(!historical){
   if(run.status!=="awaiting_review"||state.session.phase!=="awaiting_review"||phase.production||!same(state.document,from)||state.session.pending_review?.id!==proof.binding.review_id||!same(state.session.pending_review,phase.review)||proof.binding.intent_digest!==phaseFeedbackIntentDigest(events,mode==="preflight"?events.find(row=>row.event_id===proof.decision.event_id)!.sequence+1:Infinity)||!same(await o.checkpoints.load(parent.task_id),phase.checkpoint))throw Error("phase_feedback_current_work_changed");
  }else if(mode!=="read")throw Error("phase_feedback_historical_read_only");
  const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase),target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:compositionDigest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)});
  if(compositionDigest(policy)!==proof.original.policy_digest||compositionDigest(target_seal)!==proof.original.target_seal_digest)throw Error("phase_feedback_original_policy_mismatch");
  const canonical=await readProductionCanonicalDraft(owner,o.dramaPreparation,signal);
  const previous=(phase.derivations??[]).filter(row=>row.proof.to.revision<=from.revision).map(row=>row.proof.feedback_event_id);
  let projection:ReturnType<typeof validateFeedbackCandidate>;
  try{projection=validateFeedbackCandidate({request_digest:owner.request_digest,canonical,prepared:owner.document,current:document,policy,target_seal,feedback_event_ids:[...previous,proof.binding.feedback.event_id]});}
  catch(error){
   if(mode==="preflight"&&error instanceof CreationPhaseFeedbackRejection){
    const decisionEvent=events.find(row=>row.event_id===proof.decision.event_id)!,suffix=events.filter(row=>row.sequence>decisionEvent.sequence),slot=head.continuation?.phase_feedback;
    const notice=suffix.filter(row=>row.payload.type==="control.notice"),failure=suffix.filter(row=>row.payload.type==="phase.feedback.failure");
    const expectedFailure=`feedback_rejection_failure_${compositionDigest([proof.binding.operation_id,proof.request_event_id,proof.decision.event_id]).slice(0,40)}`;
    if(notice.length>1||failure.length>1||suffix.length!==notice.length+failure.length||notice.some(row=>row.payload.type!=="control.notice"||row.payload.text!==`Creation capability unavailable: ${error.reason}`)||failure.some(row=>row.payload.type!=="phase.feedback.failure"||row.event_id!==expectedFailure||row.payload.request_event_id!==proof.request_event_id||row.payload.decision_event_id!==proof.decision.event_id||row.payload.message!==error.reason)||Boolean(failure.length)!==(slot?.status==="failed"))throw Error("phase_feedback_current_work_changed");
   }
   throw error;
  }
  if(mode==="preflight"&&phaseFeedbackIntentDigest(events)!==proof.binding.intent_digest)throw Error("phase_feedback_current_work_changed");
  signal.throwIfAborted();return {document,checkpoint:owner.checkpoint,projection,policy,owner,parent,state,historical};
 }
}

export const feedbackStoryboardOwnerId=(proof:PhaseFeedbackStoryboardProof)=>`pipeline_feedback_${compositionDigest([proof.original.owner_id,proof.application.operation_id])}`;
