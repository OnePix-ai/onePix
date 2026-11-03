import {expect,it} from "vitest";
import {creationJournalEventSchema} from "@onepix/agent-contracts";
import {catalogFixture} from "../../packages/agent-contracts/test/creation-catalog-fixture.js";
import {settledLiveStageTurn,liveStageIntentRequest} from "../support/live-stage-turn-proof.js";
const target={userEventId:"request:current",message:"Current third feedback",reply:"Actual fourth reply"};
function fixture(kind:"reply"|"review"="reply"){
 const event=(sequence:number,id:string,payload:unknown)=>creationJournalEventSchema.parse({schema_version:2,task_session_id:`task_session_${"a".repeat(26)}`,event_id:id,sequence,timestamp:"2026-11-02T00:00:00Z",document_revision:4,stage:"final",payload});
 const run={continuation_id:"run:current",...(kind==="reply"?{conversation_id:"talk:current"}:{})};
 return [event(1,target.userEventId,{type:"user.message",text:target.message}),event(2,"start",kind==="reply"?{type:"conversation.start",...run,binding:{message_event_id:target.userEventId,message_sequence:1,message_digest:"a".repeat(64),state_revision:16,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"awaiting_review"}}:{type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8}),event(3,"model",{type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]}),event(4,"decision",{type:"model.decision",...run,request_event_id:"model",decision:kind==="reply"?{schema_version:2,type:"reply",assistant_message:target.reply,rolling_summary:"Same current work"}:{schema_version:2,type:"submit_review",assistant_message:target.reply,stage:"final",document_revision:4,summary:"Current preview",artifacts:[{id:"final_preview",revision:0}]}}),...(kind==="review"?[event(5,"intent",{type:"action.intent",...run,decision_event_id:"decision",operation_id:"review:current"}),event(6,"observed",{type:"action.observation",...run,action_event_id:"intent",operation_id:"review:current",status:"succeeded",output:null})]:[]),event(7,"response",{type:"assistant.response",...run,decision_event_id:"decision",text:target.reply,verified_previews:[]}),event(8,"finished",kind==="reply"?{type:"conversation.finish",...run,reason:"reply"}:{type:"continuation.yield",...run,reason:"awaiting_review"})];
}
it.each(["reply","review"] as const)("requires the actual %s result and settlement for the same request",kind=>{
 expect(settledLiveStageTurn(fixture(kind),target,kind)).toBe(true);
});
it.each(["missing_finish","foreign_request","old_reply","wrong_decision","wrong_text","cancelled","superseded"] as const)("refuses %s as the completed current feedback",change=>{
 const events=fixture(),start=events[1]!,decision=events[3]!,response=events.at(-2)!,finish=events.at(-1)!;
 switch(change){
  case"missing_finish":events.pop();break;
  case"foreign_request":if(start.payload.type==="conversation.start")start.payload.binding.message_event_id="request:old";break;
  case"old_reply":if(response.payload.type==="assistant.response")response.payload.conversation_id="talk:old";break;
  case"wrong_decision":if(decision.payload.type==="model.decision")decision.payload.request_event_id="old_model";break;
  case"wrong_text":if(response.payload.type==="assistant.response")response.payload.text="Old reply";break;
  case"cancelled":if(finish.payload.type==="conversation.finish")finish.payload.reason="cancelled";break;
  case"superseded":if(finish.payload.type==="conversation.finish")finish.payload.superseded_by={event_id:"new_request",sequence:6};break;
 }
 expect(settledLiveStageTurn(events,target,"reply")).toBe(false);
});
it("does not accept an uncommitted or failed initial review",()=>{
 const events=fixture("review");events.splice(5,1);expect(settledLiveStageTurn(events,target,"review")).toBe(false);
});
it("reads the actual initial request inside its IPC evidence row",()=>{
 const request={schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,operation_id:`task_session_operation_${"o".repeat(26)}`,expected_revision:9,document_revision:2,expected_metadata_revision:1,message:"Current initial edit",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:8,max_tool_calls:null,max_no_progress_retries:2,cost_policy:{kind:"unknown_allowed"}}}};
 const row={type:"request",channel:"task-session:creation-new-intent",at:123,request};
 expect(liveStageIntentRequest(row).operation_id).toBe(`task_session_operation_${"o".repeat(26)}`);
 expect(liveStageIntentRequest(row)).toEqual(request);
});
