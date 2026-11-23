import {assertCreationAudioCapacity} from "./creation-audio-capacity.js";
import {CreationPhaseFeedbackRejection,recordPhaseFeedbackRejection} from "@onepix/agent-execution";
import {validateFeedbackCandidate} from "../composition/phase-feedback-candidate.js";
import {readProductionCanonicalDraft} from "../composition/production-canonical-draft.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import {verifyPipelineSpeechRequest} from "../composition/pipeline-speech-request.js";
import {DesktopPipelineSourceOwner} from "../composition/pipeline-source-owner.js";
import {verifyProductionResourceBindings} from "../composition/production-resource-bindings.js";
import {assertProductionPhaseIntent} from "../composition/production-phase-intent.js";
import {readSealedProductionPlan} from "../composition/production-plan-owner.js";
import {creationAppliedResourceProof,parseCreationTurn,type CreationJournalEventV2,type CreationJournalStore,type PhaseFeedbackBinding} from "@onepix/agent-contracts";
import {buildProductionPlan,canonicalCreationValue,phaseFeedbackStoryboardProofSchema,productionPhasePolicySchema,productionPhaseResultSchema,productionPhaseTargets,productionPhaseTargetSealSchema,type CreationProductionPhaseDerivation,type CreationStateV2} from "@onepix/application";
import {canAdvanceCreationStage,creationDocumentSchema} from "@onepix/domain";
import {assertFocusedFeedbackRevision,feedbackFocusForState,projectCreationContextHistory,type CreationPhaseFeedbackPort,type CreationRunnerDependencies} from "@onepix/agent-execution";
import {compositionDigest} from "../media/creation-composition-authority.js";
import {phaseFeedbackIntentDigest,type DesktopPhaseFeedbackAuthority} from "../composition/phase-feedback-authority.js";
import type {DesktopFeedbackStoryboardService} from "../composition/phase-feedback-storyboard.js";
import {openDesktopProductionPhase,type DesktopProductionPhaseSessionOptions} from "../composition/production-phase-session.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type Runtime={modelDigest:string;verify(state:CreationStateV2,signal:AbortSignal):Promise<void>;resources:CreationRunnerDependencies["resources"]["resolve"]};
type Application=Parameters<CreationPhaseFeedbackPort["apply"]>[0];
export interface DesktopCreationPhaseFeedbackOptions {
 phase:DesktopProductionPhaseSessionOptions;
 journal:CreationJournalStore;
 authority:DesktopPhaseFeedbackAuthority;
 storyboards:DesktopFeedbackStoryboardService;
}
/** Host adapter for the existing runner's single restricted slot, not a second agent loop. */
export class DesktopCreationPhaseFeedback {
 constructor(readonly options:DesktopCreationPhaseFeedbackOptions){}
 private async events(id:string){
  const values:CreationJournalEventV2[]=[],visit=(event:CreationJournalEventV2)=>{if(values.length>=10000)throw Error("phase_feedback_journal_limit");values.push(event);},journal=this.options.journal;
  if(journal.visit)await journal.visit(id,visit);else{let cursor:number|undefined;do{const page=await journal.page(id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(visit);cursor=page.next_cursor;}while(cursor!==undefined);}
  return values;
 }
 private async current(binding:PhaseFeedbackBinding,runtime:Runtime,signal:AbortSignal){
  const original=await this.options.phase.creationAuthority!.resolveProducerOwner(binding.operation_id,signal),parent=original.parent;
  const state=await this.options.phase.sessions.get(parent.task_session_id),phase=state?.production_phase;
  if(!state||!phase||!phase.checkpoint||original.run.status!=="awaiting_review"||state.session.phase!=="awaiting_review"||phase.production||phase.proof.pipeline_operation_id!==parent.operation_id||phase.proof.phase_id!==binding.phase_id||compositionDigest(phase.proof)!==binding.phase_proof_digest||state.document.id!==binding.work.id||state.document.revision!==binding.work.revision||compositionDigest(state.document)!==binding.work.digest||state.session.pending_review?.id!==binding.review_id||!same(state.session.pending_review,phase.review))throw Error("phase_feedback_current_binding_mismatch");
  await runtime.verify(state,signal);
  if(parent.source.kind!=="stage"||parent.source.action_event_id!==binding.action_event_id||parent.source.model_digest!==runtime.modelDigest||binding.model_digest!==runtime.modelDigest)throw Error("phase_feedback_retained_model_mismatch");
  const events=await this.events(parent.task_session_id),head=await this.options.journal.readHead(parent.task_session_id),cursor=head?.continuation;
  const action=events.find(event=>event.event_id===binding.action_event_id);
  // The actual admission already seals both original event digests; verify their current journal bytes.
  const originalDecisionId=parent.source.decision_event_id,originalDecision=events.find(event=>event.event_id===originalDecisionId);
  const requestId=originalDecision?.payload.type==="model.decision"?originalDecision.payload.request_event_id:undefined,request=events.find(event=>event.event_id===requestId);
  const user=events.find(event=>event.event_id===binding.feedback.event_id);
  if(!cursor||cursor.status!=="active"||cursor.continuation_id!==parent.source.continuation_id||cursor.active_action?.event_id!==action?.event_id||cursor.active_action?.operation_id!==parent.operation_id||cursor.active_decision?.event_id!==originalDecisionId||!action||compositionDigest(action)!==parent.source.action_digest||!originalDecision||compositionDigest(originalDecision)!==parent.source.decision_digest||!request||request.payload.type!=="model.request"||compositionDigest(request)!==binding.request_digest||!user||user.payload.type!=="user.message"||user.sequence!==binding.feedback.sequence||compositionDigest(user)!==binding.feedback.digest||phaseFeedbackIntentDigest(events)!==binding.intent_digest)throw Error("phase_feedback_current_intent_mismatch");
  if(cursor.phase_feedback&&!same(cursor.phase_feedback.binding,binding))throw Error("phase_feedback_slot_changed");
  await openDesktopProductionPhase(this.options.phase,phase.checkpoint,productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation),signal);
  return {parent,state,phase,events,head:head!,cursor,request};
 }
 forRunner(runtime:Runtime):CreationPhaseFeedbackPort {
  return {
   prepare:async({state,action,decision,feedback,signal})=>{
    const phase=state.production_phase;
    if(state.session.phase!=="awaiting_review"||!phase?.checkpoint||action.payload.type!=="action.intent"||action.payload.operation_id!==phase.proof.pipeline_operation_id||decision.payload.type!=="model.decision"||feedback.payload.type!=="user.message")return undefined;
    const events=await this.events(state.session.task_session_id),requestId=decision.payload.request_event_id,request=events.find(event=>event.event_id===requestId);
    if(!request||request.payload.type!=="model.request")throw Error("phase_feedback_original_request_missing");
    const head=await this.options.journal.readHead(state.session.task_session_id),cursor=head?.continuation;if(!cursor)throw Error("phase_feedback_continuation_missing");
    const resolved=await runtime.resources(state,request.payload.resource_catalog.through_revision);
    const binding:PhaseFeedbackBinding={action_event_id:action.event_id,operation_id:action.payload.operation_id,phase_id:phase.proof.phase_id,phase_proof_digest:compositionDigest(phase.proof),work:{id:state.document.id,revision:state.document.revision,digest:compositionDigest(state.document)},review_id:phase.review.id,feedback:{event_id:feedback.event_id,sequence:feedback.sequence,digest:compositionDigest(feedback)},model_digest:runtime.modelDigest,request_digest:compositionDigest(request),resources_digest:compositionDigest(resolved.applied_resources.map(creationAppliedResourceProof)),intent_digest:phaseFeedbackIntentDigest(events)};
    await this.current(binding,runtime,signal);
    const {messages,context_checkpoint}=projectCreationContextHistory(events,feedback.sequence);
    if(phase.preview)messages.push({role:"assistant",text:"Current storyboard preview; local assessment does not establish visual or spoken content.",previews:[phase.preview]});
    const feedbackFocus=await feedbackFocusForState(state,feedback.payload);
    const review=({summary:_summary,...rest}:typeof phase.review)=>rest;
    const turn=parseCreationTurn({schema_version:2,task_session_id:state.session.task_session_id,scope:state.session.scope,...(state.session.project_id?{project_id:state.session.project_id}:{}),current_stage:phase.review.stage,phase:"awaiting_review",execution_policy:state.session.execution_policy,document:state.document,review_state:{pending_review:review(phase.review),confirmations:state.session.confirmations.map(value=>review(value as typeof phase.review))},messages,current_user_request:{event_id:feedback.event_id,sequence:feedback.sequence,text:feedback.payload.text},...(feedbackFocus?{feedback_focus:feedbackFocus}:{}),...(context_checkpoint?{context_checkpoint}:{}),observations:[],tools:[],...(resolved.execution_inputs?{execution_inputs:resolved.execution_inputs}:{}),resource_catalog:resolved.catalog,resource_context_issues:resolved.diagnostics??[],...(resolved.source_links?{source_links:resolved.source_links}:{}),...(resolved.file_references?{file_references:resolved.file_references}:{}),remaining_model_calls:cursor.model_call_limit===null?null:Math.max(0,cursor.model_call_limit-cursor.model_calls-1),remaining_tool_calls:cursor.tool_call_limit===null?null:Math.max(0,cursor.tool_call_limit-cursor.tool_calls)});
    return {binding,turn,applied_resources:resolved.applied_resources};
   },
   verify:async(binding,signal)=>{await this.current(binding,runtime,signal);},
   validateCandidate:async({binding,decision,signal})=>{
    const {state,phase,events}=await this.current(binding,runtime,signal);
    const owner=await this.options.authority.options.owners.get(phase.proof.owner_id);
    if(!owner||compositionDigest(owner)!==phase.proof.owner_digest)throw Error("phase_feedback_original_storyboard_missing");
    const current=requireVideoCreationDocument(decision.type==="revise_document"?decision.document:{...state.document,revision:state.document.revision+1});
    if(decision.type==="revise_document"){
     const user=events.find(event=>event.event_id===binding.feedback.event_id);
     if(user?.payload.type==="user.message"){
      const focus=await feedbackFocusForState(state,user.payload);
      const before=requireVideoCreationDocument(state.document);
      try {
       assertFocusedFeedbackRevision(before,current,focus);
       assertCreationAudioCapacity(before,current);
      } catch(error){
       if(error instanceof Error&&error.message==="feedback_scope_exceeded")throw new CreationPhaseFeedbackRejection("production_plan_target_expansion_denied");
       if(error instanceof Error&&/^creation_audio_(clip|envelope|source)_capacity$/u.test(error.message))throw new CreationPhaseFeedbackRejection("production_plan_mix_not_admitted");
       throw error;
      }
     }
    }
    const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase);
    const target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:compositionDigest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)});
    const canonical=await readProductionCanonicalDraft(owner,this.options.phase.dramaPreparation,signal);
    validateFeedbackCandidate({request_digest:owner.request_digest,canonical,prepared:owner.document,current,policy,target_seal,feedback_event_ids:[...(phase.derivations??[]).map(row=>row.proof.feedback_event_id),binding.feedback.event_id]});
    await this.current(binding,runtime,signal);
   },
   apply:async input=>{const result=await this.apply(input,false);if(!result)throw Error("phase_feedback_publication_missing");return result;},lookup:input=>this.apply(input,true),
  };
 }
 /** Explicit command recovery only. Reads never call this original rejection finisher. */
 async reconcileRejected(id:import("@onepix/domain").TaskSessionId,signal:AbortSignal):Promise<boolean> {
  const state=await this.options.phase.sessions.get(id),head=await this.options.journal.readHead(id),cursor=head?.continuation,slot=cursor?.phase_feedback;
  if(!state||!head||!cursor||cursor.status!=="active"||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||!slot?.decision||!(slot.application?["unknown","failed"]:["decided","failed"]).includes(slot.status))return false;
  const stateSnapshot=canonicalCreationValue(state),headRevision=head.revision;
  const events=await this.events(id),event=events.find(row=>row.event_id===slot.decision!.event_id);
  if(event?.payload.type!=="phase.feedback.decision"||event.payload.decision.type==="reply")return false;
  const applicationInput={task_session_id:id,binding:slot.binding,decision:event.payload.decision,signal};
  const proof=slot.application?await this.proof({...applicationInput,operation_id:slot.application.operation_id}):await this.proofForDecision({...applicationInput,request_event_id:slot.request_event_id,decision_event_id:event.event_id});
  let rejection:CreationPhaseFeedbackRejection;
  try {
   if(slot.application)await this.options.authority.verify(phaseFeedbackStoryboardProofSchema.parse(proof),"read",signal);else await this.options.authority.verifyPreflight(proof,signal);
   return false;
  } catch(error) {
   if(!(error instanceof CreationPhaseFeedbackRejection))return false;
   rejection=error;
  }
  if(canonicalCreationValue(await this.options.phase.sessions.get(id))!==stateSnapshot||(await this.options.journal.readHead(id))?.revision!==headRevision)throw Error("phase_feedback_rejection_binding_changed");
  await recordPhaseFeedbackRejection({journal:this.options.journal,sessions:this.options.phase.sessions,clock:this.options.phase.clock,task_session_id:id,continuation_id:cursor.continuation_id,request_event_id:slot.request_event_id,decision_event_id:event.event_id,...(slot.application?{operation_id:slot.application.operation_id}:{}),expected_head_revision:headRevision,binding:slot.binding,rejection,signal});
  return true;
 }
 private async proof(input:Application) {
  return phaseFeedbackStoryboardProofSchema.parse(await this.proofForDecision(input));
 }
 private async proofForDecision(input:Omit<Application,"operation_id">&{
  operation_id?:string;request_event_id?:string;decision_event_id?:string;
 }) {
  const resolved=await this.options.phase.creationAuthority!.resolveProducerOwner(input.binding.operation_id,input.signal);
  const parent=resolved.parent;
  if(parent.task_session_id!==input.task_session_id)throw Error("phase_feedback_session_mismatch");

  const state=await this.options.phase.sessions.get(input.task_session_id);
  const phase=state?.production_phase;
  if(!state||!phase?.checkpoint)throw Error("phase_feedback_original_phase_missing");
  const owner=await this.options.authority.options.owners.get(phase.proof.owner_id);
  if(!owner)throw Error("phase_feedback_original_storyboard_missing");

  const events=await this.events(input.task_session_id);
  const savedApplication=input.operation_id===undefined?undefined:events.find(event=>
   event.payload.type==="phase.feedback.application"&&event.payload.operation_id===input.operation_id);
  const applicationPayload=savedApplication?.payload;
  const application=savedApplication&&applicationPayload?.type==="phase.feedback.application"
   ? {event_id:savedApplication.event_id,payload:applicationPayload}
   : undefined;
  if(input.operation_id!==undefined&&!application)throw Error("phase_feedback_application_missing");

  const requestId=application?.payload.request_event_id??input.request_event_id;
  const decisionId=application?.payload.decision_event_id??input.decision_event_id;
  const request=events.find(event=>event.event_id===requestId);
  const decision=events.find(event=>event.event_id===decisionId);
  if(!request||request.payload.type!=="phase.feedback.request"||
     !same(request.payload.binding,input.binding)||
     !decision||decision.payload.type!=="phase.feedback.decision"||
     !same(decision.payload.decision,input.decision)||parent.source.kind!=="stage") {
   throw Error("phase_feedback_saved_decision_mismatch");
  }
  const requestPayload=request.payload;
  const source=parent.source;
  const from=await this.options.phase.sessions.getDocument(input.task_session_id,input.binding.work.revision);
  if(!from)throw Error("phase_feedback_from_work_missing");
  const proposed=creationDocumentSchema.parse(input.decision.type==="revise_document"
   ? input.decision.document : {...from,revision:from.revision+1});
  const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase);
  const seal=productionPhaseTargetSealSchema.parse({
   schema_version:1,selector:policy.automatic_repair.target_selector,
   request_digest:owner.request_digest,policy_digest:compositionDigest(policy),
   draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document),
  });
  return {
   schema_version:1 as const,parent_operation_id:parent.operation_id,
   admission_digest:compositionDigest(parent),
   original:{
    phase_id:phase.proof.phase_id,phase_proof_digest:compositionDigest(phase.proof),
    owner_id:owner.id,owner_digest:compositionDigest(owner),
    request_digest:phase.proof.request_digest,policy_digest:compositionDigest(policy),
    target_seal_digest:compositionDigest(seal),checkpoint:phase.checkpoint,
    checkpoint_digest:compositionDigest(phase.checkpoint),
   },
   binding:input.binding,continuation_id:requestPayload.continuation_id,
   original_decision_event_id:source.decision_event_id,request_event_id:request.event_id,
   decision:{event_id:decision.event_id,digest:compositionDigest(decision)},
   ...(application?{application:{
    event_id:application.event_id,operation_id:application.payload.operation_id,
   }}:{}),
   proposed:{id:proposed.id,revision:proposed.revision,digest:compositionDigest(proposed)},
  };
 }
 private async apply(input:Application,lookup:boolean){
  const proof=await this.proof(input),result=lookup?await this.options.storyboards.lookup(proof,input.signal):await this.options.storyboards.render(proof,input.signal);
  if(!result)return undefined;
  const state=await this.options.phase.sessions.get(input.task_session_id),phase=state?.production_phase;if(!state||!phase?.checkpoint)throw Error("phase_feedback_original_phase_missing");
  const opened=await openDesktopProductionPhase(this.options.phase,phase.checkpoint,productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation),input.signal);
  if(!opened.creation)throw Error("phase_feedback_creation_required");
  const derivation:CreationProductionPhaseDerivation={schema_version:1,operation_id:input.operation_id,feedback_event_id:input.binding.feedback.event_id,binding_digest:compositionDigest(proof),from:{revision:proof.binding.work.revision,digest:proof.binding.work.digest},to:{revision:proof.proposed.revision,digest:proof.proposed.digest},owner:{id:result.owner.id,digest:compositionDigest(result.owner)}};
  const receipt=await opened.creation.service.derive({task_session_id:input.task_session_id,expected_revision:state.revision,phase:phase.proof,document:result.owner.document,derivation,summary:input.decision.type==="submit_review"?input.decision.summary:input.decision.assistant_message,artifacts:result.owner.document.shots.flatMap(shot=>shot.selected_visual?[shot.selected_visual]:[]),preview:result.publication.artifact},input.signal);
  await this.options.phase.publishQuality?.(input.task_session_id,result.owner.id,input.signal);
  return {receipt_revision:receipt.revision,document_revision:receipt.document_revision,previews:[result.publication.artifact]};
 }
 /** Current original voice selection is a narrow provider-admission exception, not a new grant. */
 async verifyVoice(parent:import("@onepix/agent-contracts").CreationAdmissionV2,state:CreationStateV2,input:Parameters<import("../task-resource-usage.js").TaskProviderAccounting["run"]>[0],signal:AbortSignal){
  if(input.capability!=="speech"&&input.capability!=="workflow")throw Error("production_phase_voice_capability_unavailable");
  const plan=await this.verifyProduction(parent,state,"live",signal),sealed=await readSealedProductionPlan(this.options.phase,parent.task_id,signal);
  if(!same(plan,sealed.plan))throw Error("production_phase_voice_plan_changed");
  const pipeline_id=plan.effective.pipeline_id;if(pipeline_id==="short-drama")throw Error("production_phase_drama_voice_authority_required");
  await verifyPipelineSpeechRequest({task_id:parent.task_id,pipeline_id,original:requireVideoCreationDocument(parent.document),plan,checkpoint:sealed.checkpoint,request:input.request,configuration:input.speech_configuration,workflow_reference_inputs:input.workflow_reference_inputs,verifySource:(proof,active)=>new DesktopPipelineSourceOwner(this.options.phase).verifyGenerationSource(proof,{task_id:parent.task_id,pipeline_id,request_digest:parent.input_digest},active)},signal);
  await this.verifyProduction(parent,state,"live",signal);
 }
 /** Shared read-only fence for provider dispatch and original terminal adoption. */
 async verifyProduction(parent:import("@onepix/agent-contracts").CreationAdmissionV2,expected:CreationStateV2,mode:"live"|"terminal"|"recovery",signal:AbortSignal){
  const state=await this.options.phase.sessions.get(parent.task_session_id),phase=state?.production_phase;
  if(!state||!phase?.production||!phase.checkpoint||!same(state,expected))throw Error("production_phase_current_state_missing");
  const sealed=await readSealedProductionPlan(this.options.phase,parent.task_id,signal),{owner,plan}=sealed;
  const original=await this.options.phase.creationAuthority!.resolveProducerOwner(parent.operation_id,signal,mode==="terminal");
  const operation=state.operations.find(value=>value.id===parent.operation_id);
  if(!sealed.creation||!same(sealed.creation.state,state)||!same(original.parent,parent)||!same(plan.document,state.document)||plan.work.digest!==compositionDigest(state.document)||phase.proof.original_document_revision!==parent.document.revision||phase.proof.pipeline_operation_id!==parent.operation_id||!operation||operation.document_revision!==parent.document.revision||operation.cancel_requested_at||owner.checkpoint_digest!==compositionDigest(owner.checkpoint)||owner.document_digest!==compositionDigest(owner.document)||!same(owner.request,parent.request)||owner.snapshots.creation?.admission_digest!==compositionDigest(parent))throw Error("production_phase_sealed_authority_mismatch");
  const validStatus=mode==="live"?original.run.status==="running"&&["running","dispatched"].includes(operation.status):mode==="recovery"?["failed","interrupted"].includes(original.run.status)&&["failed","unknown","running","dispatched"].includes(operation.status):original.run.status==="completed"&&operation.status==="succeeded"&&operation.outcome?.status==="succeeded";
  if(!validStatus)throw Error("production_phase_original_status_mismatch");
  await verifyProductionResourceBindings(owner,requireVideoCreationDocument(parent.document),this.options.phase.stylePreparation?.verifyChoice?(style,active)=>this.options.phase.stylePreparation!.verifyChoice!(owner.run,owner.request,style,active):undefined,signal);
  const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase),target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:compositionDigest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)});
  const canonical=await readProductionCanonicalDraft(owner,this.options.phase.dramaPreparation,signal);
  const rebuilt=buildProductionPlan({phase_id:phase.proof.phase_id,request_digest:parent.input_digest,checkpoint_digest:phase.proof.checkpoint_digest,canonical,prepared:owner.document,current:requireVideoCreationDocument(state.document),policy,target_seal,parent_allowance_digest:compositionDigest(state.parent_allowance??operation.authorization.parent_allowance??operation.authorization),feedback_event_ids:(phase.derivations??[]).map(row=>row.proof.feedback_event_id)},compositionDigest);
  if(!same(rebuilt,plan))throw Error("production_phase_sealed_projection_changed");
  const prepared=productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation);
  const draft=JSON.parse(new TextDecoder().decode((await this.options.phase.resources.resolve(prepared.draft_ref,signal)).bytes)),assessment=JSON.parse(new TextDecoder().decode((await this.options.phase.resources.resolve(prepared.assessment_ref,signal)).bytes));
  if(!same(draft,owner.document)||assessment.kind!=="production-phase-assessment"||assessment.phase_id!==phase.proof.phase_id||assessment.owner_id!==owner.id||assessment.owner_digest!==compositionDigest(owner)||!same(assessment.target_seal,target_seal))throw Error("production_phase_original_evidence_changed");
  if(prepared.status==="ready"&&!await this.verifyPreview(parent.task_session_id,phase.proof.prepared_document_revision,prepared.proxy,signal,mode==="recovery"))throw Error("production_phase_original_preview_missing");
  for(const row of phase.derivations??[])await this.verifyDerivation(row.proof,state,signal);
  if(state.session.pending_review)throw Error("production_phase_current_confirmation_required");
  if(!canAdvanceCreationStage(state.session.execution_policy,phase.review.stage,state.document.revision)){
   const confirmed=state.session.confirmations.some(value=>same({...value,confirmed_at:undefined},{...phase.review,confirmed_at:undefined}));
   const receipt=state.receipts.some(value=>value.document_revision===plan.work.revision&&value.command_identity===compositionDigest({kind:"confirm_review",task_session_id:parent.task_session_id,operation_id:value.operation_id,stage:phase.review.stage,document_revision:plan.work.revision}));
   if(!confirmed||!receipt)throw Error("production_phase_current_confirmation_required");
  }
  assertProductionPhaseIntent(parent,state,await this.events(parent.task_session_id),await this.options.journal.readHead(parent.task_session_id));
  signal.throwIfAborted();if(!same(await this.options.phase.sessions.get(parent.task_session_id),state))throw Error("production_phase_current_state_changed");
  return plan;
 }
 async verifyResume(sessionId:import("@onepix/domain").TaskSessionId,expected:CreationStateV2,signal:AbortSignal):Promise<void>{
  const state=await this.options.phase.sessions.get(sessionId),phase=state?.production_phase;
  if(!state||!phase?.checkpoint||!same(state,expected))throw Error("phase_resume_current_state_changed");
  const opened=await openDesktopProductionPhase(this.options.phase,phase.checkpoint,productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation),signal);
  if(!opened.creation||await opened.creation.service.disposition({task_session_id:sessionId,phase:phase.proof},signal))throw Error("phase_resume_confirmation_required");
  if(!same(await this.options.phase.sessions.get(sessionId),expected))throw Error("phase_resume_current_state_changed");
 }
 /** Read-only membership is tied to the immutable producing work and actual native publication. */
 async verifyPreview(sessionId:import("@onepix/domain").TaskSessionId,revision:number,artifact:import("@onepix/domain").ArtifactRef,signal:AbortSignal,acceptedRecovery=false):Promise<boolean>{
  signal.throwIfAborted();
  const state=await this.options.phase.sessions.get(sessionId),phase=state?.production_phase;
  if(!state||!phase?.checkpoint)return false;
  const prepared=productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation);
  const derived=phase.derivations?.find(row=>row.proof.to.revision===revision&&same(row.preview,artifact));
  const initial=prepared.status==="ready"&&phase.proof.prepared_document_revision===revision&&same(prepared.proxy,artifact);
  if(!derived&&!initial)return false;
  const ownerId=derived?.proof.owner.id??phase.proof.owner_id;
  const owner=await this.options.authority.options.owners.get(ownerId),document=await this.options.phase.sessions.getDocument(sessionId,revision);
  if(!owner||owner.phase.kind!=="storyboard"||owner.run.origin.kind!=="creation"||owner.run.origin.task_session_id!==sessionId||!document||document.id!==state.document.id||document.revision!==revision||!same(document,owner.document)||compositionDigest(document)!==(derived?.proof.to.digest??phase.proof.prepared_document_digest)||compositionDigest(phase.checkpoint)!==phase.proof.checkpoint_digest)throw Error("phase_preview_producing_work_mismatch");
  if(derived)await this.verifyDerivation(derived.proof,state,signal);
  else if(prepared.status!=="ready"||prepared.owner_id!==owner.id||phase.proof.owner_digest!==compositionDigest(owner))throw Error("phase_preview_original_owner_mismatch");
  const publication=acceptedRecovery?await this.options.phase.composition.readStoryboardPublication(owner.id,signal,"accepted-recovery"):await this.options.phase.composition.readStoryboardPublication(owner.id,signal);
  if(!same(publication.artifact,artifact)||!derived&&prepared.status==="ready"&&!same(publication.receipt_ref,prepared.receipt_ref))throw Error("phase_preview_publication_mismatch");
  return true;
 }
 async verifyDerivation(proof:CreationProductionPhaseDerivation,state:CreationStateV2,signal:AbortSignal){
  const owner=await this.options.authority.options.owners.get(proof.owner.id);
  if(!owner||owner.phase.kind!=="storyboard"||!owner.phase.feedback_derivation||compositionDigest(owner)!==proof.owner.digest)throw Error("phase_feedback_derivation_owner_missing");
  const binding=owner.phase.feedback_derivation;
  if(proof.operation_id!==binding.application.operation_id||proof.feedback_event_id!==binding.binding.feedback.event_id||proof.binding_digest!==compositionDigest(binding)||!same(proof.from,{revision:binding.binding.work.revision,digest:binding.binding.work.digest})||!same(proof.to,{revision:binding.proposed.revision,digest:binding.proposed.digest})||owner.run.origin.kind!=="creation"||state.session.task_session_id!==owner.run.origin.task_session_id)throw Error("phase_feedback_derivation_binding_mismatch");
  if(!await this.options.storyboards.lookup(binding,signal))throw Error("phase_feedback_derivation_publication_missing");
 }
}
