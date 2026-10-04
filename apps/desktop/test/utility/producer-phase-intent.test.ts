import {expect,it} from "vitest";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {DesktopCreationCompositionAuthority} from "../../src/utility/media/creation-composition-authority.js";
function fixture(){
 const h=phaseFeedbackFixture();
 h.append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:h.proof.request_event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 h.append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,text:"Current preview",verified_previews:[]},2);
 const state={...h.state,receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2}],production_phase:{...h.state.production_phase,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id},receipt_revision:2}]}};
 const authority=new DesktopCreationCompositionAuthority({sessions:{get:async()=>state},journal:{visit:async(_id:string,visit:(event:unknown)=>void)=>{for(const event of h.events)visit(event);},readHead:async()=>h.head()}} as never);
 return {h,state,authority};
}
it("checks actual retained feedback journal and unchanged current work without source IO",async()=>{
 const {h,state,authority}=fixture();await expect(authority.verifyProducerPhaseIntent(h.parent as never,state as never,new AbortController().signal)).resolves.toBeUndefined();
});
it.each(["user","control","cancel","original-action","state-race"])("refuses %s before a fresh final derivative",async mode=>{
 const {h,state,authority}=fixture();
 if(mode==="user")h.append({type:"user.message",text:"Change the instructions again"});
 else if(mode==="control"||mode==="cancel")h.append({type:"control.notice",text:mode==="cancel"?"The user cancelled future progression.":"New current intent"});
 else if(mode==="original-action"){if(h.originalDecision.payload.type!=="model.decision")throw Error("fixture");h.originalDecision.payload.decision.assistant_message="Altered original action";}
 else authority.options.sessions.get=async()=>({...state,revision:999}) as never;
 await expect(authority.verifyProducerPhaseIntent(h.parent as never,state as never,new AbortController().signal)).rejects.toThrow(/production_phase_(unconsumed_intent|original_action_changed|current_state_changed)/);
});
