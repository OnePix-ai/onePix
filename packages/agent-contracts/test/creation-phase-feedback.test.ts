import { expect,it } from "vitest";
import { creationJournalEventSchema, reduceCreationJournal } from "../src/creation-journal.js";
import { catalogFixture } from "./creation-catalog-fixture.js";
const session=`task_session_${"a".repeat(26)}`,digest="a".repeat(64);
const event=(sequence:number,payload:unknown,revision=1)=>creationJournalEventSchema.parse({schema_version:1,task_session_id:session,event_id:`event:${sequence}`,sequence,timestamp:"2026-10-01T00:00:00Z",document_revision:revision,stage:revision===1?"brief":"rough_cut",payload});
function original(){let h=reduceCreationJournal(undefined,event(0,{type:"continuation.start",continuation_id:"run",model_call_limit:3,tool_call_limit:2}));h=reduceCreationJournal(h,event(1,{type:"model.request",continuation_id:"run",resource_catalog:catalogFixture(0),applied_resources:[]}));h=reduceCreationJournal(h,event(2,{type:"model.decision",continuation_id:"run",request_event_id:"event:1",decision:{schema_version:1,type:"command",assistant_message:"Create",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{}}}));return reduceCreationJournal(h,event(3,{type:"action.intent",continuation_id:"run",decision_event_id:"event:2",operation_id:"original"}));}
const binding={action_event_id:"event:3",operation_id:"original",phase_id:"phase_original",phase_proof_digest:digest,work:{id:"work_original",revision:2,digest},review_id:"phase_review",feedback:{event_id:"event:4",sequence:4,digest},model_digest:digest,request_digest:digest,resources_digest:digest,intent_digest:digest};
const feedbackRequest=(sequence:number)=>event(sequence,{type:"phase.feedback.request",continuation_id:"run",binding,applied_resources:[]},2);
it("reserves a nested current-work request without clearing original action or resetting either counter",()=>{
 const before=original(),message=reduceCreationJournal(before,event(4,{type:"user.message",text:"Revise this scene"},2));
 const current=reduceCreationJournal(message,feedbackRequest(5));
 expect(current.continuation).toMatchObject({active_action:before.continuation!.active_action,active_decision:before.continuation!.active_decision,model_calls:2,tool_calls:1,phase_feedback:{request_event_id:"event:5",binding,status:"unknown"}});
 expect(()=>reduceCreationJournal(current,feedbackRequest(6))).toThrow();
 const unknown=reduceCreationJournal(current,event(6,{type:"phase.feedback.unknown",continuation_id:"run",request_event_id:"event:5",message:"Original reply unknown"},2));
 const later=reduceCreationJournal(unknown,event(7,{type:"user.message",text:"Another thought"},2));
 expect(later.continuation!.phase_feedback).toEqual(unknown.continuation!.phase_feedback);
 expect(()=>reduceCreationJournal(later,feedbackRequest(8))).toThrow();
});
it("charges one local action before mutation and completes only the nested receipt/response",()=>{
 let h=reduceCreationJournal(original(),event(4,{type:"user.message",text:"Review"},2));h=reduceCreationJournal(h,feedbackRequest(5));
 h=reduceCreationJournal(h,event(6,{type:"phase.feedback.decision",continuation_id:"run",request_event_id:"event:5",decision:{schema_version:1,type:"submit_review",stage:"rough_cut",document_revision:2,artifacts:[],summary:"Current",assistant_message:"Ready"}},2));
 expect(()=>reduceCreationJournal(h,event(7,{type:"phase.feedback.response",continuation_id:"run",request_event_id:"event:5",decision_event_id:"event:6",text:"Ready",verified_previews:[]},2))).toThrow();
 h=reduceCreationJournal(h,event(7,{type:"phase.feedback.application",continuation_id:"run",request_event_id:"event:5",decision_event_id:"event:6",operation_id:"phase_application"},2));expect(h.continuation!.tool_calls).toBe(2);
 h=reduceCreationJournal(h,event(8,{type:"phase.feedback.observation",continuation_id:"run",request_event_id:"event:5",operation_id:"phase_application",status:"succeeded",receipt_revision:3},3));
 h=reduceCreationJournal(h,event(9,{type:"phase.feedback.response",continuation_id:"run",request_event_id:"event:5",decision_event_id:"event:6",text:"Ready",verified_previews:[]},3));
 expect(h.continuation).toMatchObject({model_calls:2,tool_calls:2,active_action:{operation_id:"original"},consumed_phase_feedback:["event:4"]});expect(h.continuation!.phase_feedback).toBeUndefined();
 expect(()=>reduceCreationJournal(h,feedbackRequest(10))).toThrow();
});
it("rejects generation commands and wrong original action identity in the restricted slot",()=>{
 const h=reduceCreationJournal(original(),event(4,{type:"user.message",text:"Revise"},2));
 expect(()=>reduceCreationJournal(h,event(5,{type:"phase.feedback.request",continuation_id:"run",binding:{...binding,operation_id:"other"},applied_resources:[]},2))).toThrow();
 expect(()=>event(6,{type:"phase.feedback.decision",continuation_id:"run",request_event_id:"event:5",decision:{schema_version:1,type:"command",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{},assistant_message:"Run"}},2)).toThrow();
});
