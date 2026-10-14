import {expect,it} from "vitest";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import * as api from "../../src/utility/composition/production-phase-intent.js";
it("requires genuine consumed original feedback and refuses any newer user intent or control",()=>{
 const h=phaseFeedbackFixture();expect(api.assertProductionPhaseIntent).toBeTypeOf("function");
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,h.state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:h.proof.request_event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 h.append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,text:"Current preview",verified_previews:[]},2);
 const state={...h.state,receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2}],production_phase:{...h.state.production_phase,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id},receipt_revision:2}]}};
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).not.toThrow();
 h.append({type:"user.message",text:"New unconsumed instruction"});expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
});

it("consumes only a completed maintenance conversation bound to the original pending pipeline action",async()=>{
 const {compositionDigest:hash}=await import("../../src/utility/media/creation-composition-authority.js"),{catalogFixture}=await import("../../../../packages/agent-contracts/test/creation-catalog-fixture.js");
 const h=phaseFeedbackFixture();
 h.append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:h.proof.request_event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 h.append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,text:"Current preview",verified_previews:[]},2);
 const state={...h.state,revision:2,document:h.proposed,receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2}],production_phase:{...h.state.production_phase,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id},receipt_revision:2}]}};
 const user=h.append({type:"user.message",text:"Explain the full memory without revising this preview."},2),outer=h.events.find(event=>event.event_id===h.parent.source.action_event_id)!;
 const run={continuation_id:"continuation",conversation_id:"maintenance"};
 h.append({type:"conversation.start",...run,binding:{outer_action:{event_id:outer.event_id,operation_id:h.parent.operation_id,digest:hash(outer)},message_event_id:user.event_id,message_sequence:user.sequence,message_digest:hash(user),state_revision:2,work_digest:hash(state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(state.session.pending_review),policy_digest:hash("policy"),model_digest:h.parent.source.model_digest,phase:"awaiting_review"}},2);
 const request=h.append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]},2);
 const decision=h.append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:1,type:"reply",assistant_message:"The preview is unchanged",rolling_summary:"Answered"}},2);
 h.append({type:"assistant.response",...run,decision_event_id:decision.event_id,text:"The preview is unchanged",verified_previews:[]},2);
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"conversation.finish",...run,reason:"reply"},2);
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).not.toThrow();
 const corrupt=structuredClone(h.events),start=corrupt.find(event=>event.payload.type==="conversation.start")!;
 if(start.payload.type==="conversation.start")start.payload.binding.outer_action!.operation_id="unrelated_pipeline";
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,corrupt,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"user.message",text:"New direction"},2);expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
});
