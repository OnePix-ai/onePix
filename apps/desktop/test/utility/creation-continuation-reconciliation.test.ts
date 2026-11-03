import {expect,it} from "vitest";
import {creationJournalEventSchema,reduceCreationJournal,type CreationJournalEventV2,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import {catalogFixture} from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import {requiresContinuationReconciliation} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-service.js";
const task=`task_session_${"a".repeat(26)}`;
function fixture(terminal?:"failed"|"succeeded",time=true){
 const events:CreationJournalEventV2[]=[];let head:CreationJournalHeadV2|undefined;
 const add=(payload:unknown)=>{const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:task,event_id:`event:${events.length}`,sequence:events.length,timestamp:"2026-10-25T00:00:00Z",document_revision:1,stage:"brief",payload});head=reduceCreationJournal(head,event);events.push(event);return event;};
 const run={continuation_id:"original"};
 add({type:"continuation.start",...run,model_call_limit:null,tool_call_limit:null,...(time?{active_time_policy:{schema_version:1,max_active_ms:null,max_dispatch_ms:60000}}:{})});
 const request=add({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]});
 const decision=add({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Original read",tool:{id:"browser.open",version:"1.0.0"},input:{url:"https://example.test"}}});
 const action=add({type:"action.intent",...run,decision_event_id:decision.event_id,operation_id:"original-operation"});
 if(time)add({type:"execution.time.reserve",...run,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 add({type:"action.observation",...run,action_event_id:action.event_id,operation_id:"original-operation",status:"unknown",output:{reason:"original_reply_unavailable"}});
 if(terminal){add({type:"action.observation",...run,action_event_id:action.event_id,operation_id:"original-operation",status:terminal,output:{reason:"original_read_terminal"}});add({type:"assistant.response",...run,decision_event_id:decision.event_id,text:"Original result",verified_previews:[]});add({type:"continuation.yield",...run,reason:"reply"});}
 return{events,head:()=>head!,add,run,action};
}
it.each(["failed","succeeded"] as const)("recognizes a proven %s recovered tool without refunding its retained time",status=>{
 const f=fixture(status),before=structuredClone(f.head());expect(before.continuation!.execution_time).toMatchObject({charged_ms:60000,reservations:[{retained:true,reserved_ms:60000}]});
 expect(requiresContinuationReconciliation(f.head().continuation,f.events)).toBe(false);
 expect(f.head()).toEqual(before);expect(f.head().continuation!.execution_time!.reservations[0]!.elapsed_ms).toBeUndefined();
});
it("retains genuinely unknown tools and cancelled unresolved actions with or without time accounting",()=>{
 for(const time of [true,false]){const f=fixture(undefined,time);expect(requiresContinuationReconciliation(f.head().continuation,f.events)).toBe(true);f.add({type:"continuation.cancel",...f.run,reason:"user cancelled"});expect(requiresContinuationReconciliation(f.head().continuation,f.events)).toBe(true);}
});
it("allows a fresh intent after stopping an idle maintenance lane while preserving unknown calls",()=>{
 const f=fixture("succeeded",false),message=f.add({type:"user.message",text:"Save a skill in this project"});
 f.add({type:"conversation.start",...f.run,conversation_id:"maintenance",binding:{message_event_id:message.event_id,message_sequence:message.sequence,message_digest:"a".repeat(64),state_revision:1,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"working"}});
 expect(requiresContinuationReconciliation(f.head().continuation,f.events)).toBe(true);
 f.add({type:"continuation.cancel",...f.run,reason:"user_cancelled"});
 expect(requiresContinuationReconciliation(f.head().continuation,f.events)).toBe(false);
 const pending=structuredClone(f.head().continuation!);pending.conversation!.active_request={event_id:"unknown",document_revision:1,stage:"brief",status:"unknown"};
 expect(requiresContinuationReconciliation(pending,f.events)).toBe(true);
 const compacting=structuredClone(f.head().continuation!);compacting.unknown_compaction={event_id:"unknown",document_revision:1,stage:"brief",through_sequence:1,history_digest:"a".repeat(64),source_count:1};
 expect(requiresContinuationReconciliation(compacting,f.events)).toBe(true);
 const close=creationJournalEventSchema.parse({schema_version:2,task_session_id:task,event_id:"close-pending",sequence:f.head().event_count,timestamp:"2026-10-25T00:00:00Z",document_revision:1,stage:"brief",payload:{type:"conversation.finish",...f.run,conversation_id:"maintenance",reason:"cancelled"}});
 for(const continuation of [pending,compacting])expect(()=>reduceCreationJournal({...f.head(),continuation},close)).toThrow();
 f.add({type:"conversation.finish",...f.run,conversation_id:"maintenance",reason:"cancelled"});
 expect(f.head().continuation).toMatchObject({status:"cancelled",consumed_conversations:[message.event_id]});
 expect(f.head().continuation!.conversation).toBeUndefined();
});
it.each(["operation","continuation","task","sequence"] as const)("does not accept unrelated %s terminal evidence for a reservation",field=>{
 const f=fixture("failed");const terminal=f.events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="failed")!;
 const events=f.events.map(event=>event!==terminal?event:{...event,...(field==="task"?{task_session_id:`task_session_${"b".repeat(26)}`}:field==="sequence"?{sequence:f.action.sequence-1}:{}),payload:{...event.payload,...(field==="operation"?{operation_id:"other"}:field==="continuation"?{continuation_id:"other"}:{})}} as CreationJournalEventV2);
 expect(requiresContinuationReconciliation(f.head().continuation,events)).toBe(true);
});
