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
