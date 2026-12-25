import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CreationSessionService, canonicalCreationValue } from "@onepix/application";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { FileCreationSessionStore, FileCreationJournalStore } from "@onepix/persistence";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";
import { CreationAuxiliaryModelCalls } from "../src/creation-auxiliary-model-calls.js";
const roots: string[] = [];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const id=`task_session_${"a".repeat(26)}`;
const clock={now:()=>new Date("2026-09-10T00:00:00Z")};
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function setup(limit=3) {
  const root=await mkdtemp(join(tmpdir(),"onepix-aux-calls-"));roots.push(root);
  const sessions=new CreationSessionService({store:new FileCreationSessionStore(root),clock});
  const state=await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
  const journal=new FileCreationJournalStore(root);
  const append=async(payload:unknown)=>{
    const head=await journal.readHead(id);
    return journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`event:${head?.event_count??0}`,sequence:head?.event_count??0,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload}),head?.revision??null);
  };
  await append({type:"continuation.start",continuation_id:"original",model_call_limit:limit,tool_call_limit:2});
  await append({type:"model.request",continuation_id:"original",resource_catalog:catalogFixture(),applied_resources:[]});
  await append({type:"model.decision",continuation_id:"original",request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Evaluate",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{}}});
  await append({type:"action.intent",continuation_id:"original",decision_event_id:"event:2",operation_id:"creator-action"});
  const request={schema_version:1 as const,task_session_id:id,continuation_id:"original",action_event_id:"event:3",operation_id:"creator-action",document_revision:state.document.revision,stage:state.session.current_stage,call:{auxiliary_task_id:`task_${"b".repeat(26)}`,evaluation_operation_id:"resource_operation_original",call_id:"case_0_execute",authorization_digest:hash("original host grant"),model_digest:hash("original model"),request_digest:hash("original example")}};
  const authorize=async(value:typeof request,signal:AbortSignal,purpose:"reserve"|"lookup")=>{
    signal.throwIfAborted();
    const current=await sessions.get(id);
    if(!current || value.task_session_id!==current.session.task_session_id || value.call.authorization_digest!==request.call.authorization_digest || value.call.model_digest!==request.call.model_digest) throw Error("original_authority_mismatch");
    if(purpose==="reserve" && current.document.revision!==value.document_revision) throw Error("original_document_changed");
  };
  const options={journal,sessions,clock,digests:{digest:async(value:unknown)=>hash(value)},authorize};
  return {root,sessions,journal,state,request,append,options,calls:new CreationAuxiliaryModelCalls(options)};
}
it("reserves a single working follow-up call under a verified host decision without charging synthetic parent turns",async()=>{
  const f=await setup(2), lane={continuation_id:"original",conversation_id:"followup"};
  await f.append({type:"action.observation",continuation_id:"original",action_event_id:"event:3",operation_id:"creator-action",status:"succeeded",output:{}});
  await f.append({type:"assistant.response",continuation_id:"original",decision_event_id:"event:2",text:"Completed",verified_previews:[]});
  const start=(index:number)=>({type:"conversation.start",...lane,binding:{collaboration_followup:true,
    message_event_id:"event:"+index,message_sequence:index,message_digest:hash("message"),state_revision:f.state.revision,
    work_digest:hash(f.state.document),scope_digest:hash("global"),review_digest:hash(null),policy_digest:hash("policy"),
    model_digest:hash("model"),phase:"working"}});
  await f.append({type:"user.message",text:"Normal message"});
  await expect(f.append(start(6))).rejects.toThrow();
  await f.append({type:"user.message",text:"@director#earlier Explain"});
  await f.append(start(7));
  const host={...lane,host_decision:true};
  const request={type:"model.request",...host,resource_catalog:catalogFixture(),applied_resources:[]};
  await expect(f.append({...request,host_decision:undefined})).rejects.toThrow();
  await f.append(request);
  const decide=(tool:string)=>({type:"model.decision",...host,request_event_id:"event:9",
    decision:{schema_version:2,type:"command",assistant_message:"Follow up",tool:{id:tool,version:"1.0.0"},
      input:{roles:["director"],question:"Explain",reply_to:"earlier"}}});
  await expect(f.append(decide("resources.skill.mutate"))).rejects.toThrow();
  await f.append(decide("creation.review.delegate"));
  await f.append({type:"action.intent",...lane,decision_event_id:"event:10",operation_id:"followup"});
  const action={...lane,action_event_id:"event:11",operation_id:"followup"};
  await f.calls.reserve({...f.request,...action},new AbortController().signal);
  await f.append({type:"action.observation",...action,status:"succeeded",output:{}});
  await f.append({type:"assistant.response",...lane,decision_event_id:"event:10",text:"Follow up",verified_previews:[]});
  await f.append(request);
  await f.append({type:"model.decision",...host,request_event_id:"event:15",decision:{schema_version:2,type:"reply",
    assistant_message:"Answer",rolling_summary:"",planning_intent:"none"}});
  expect((await f.journal.readHead(id))?.continuation).toMatchObject({model_calls:2,tool_calls:2});
});
it("debits original shared calls once across concurrency and restart without refreshing the allowance",async()=>{
  const f=await setup(3),signal=new AbortController().signal;
  const receipts=await Promise.all([f.calls.reserve(f.request,signal),f.calls.reserve(f.request,signal)]);
  expect(receipts[0]).toEqual(receipts[1]);
  expect((await f.journal.readHead(id))!.continuation!.model_calls).toBe(2);
  expect(await new CreationAuxiliaryModelCalls({...f.options,journal:new FileCreationJournalStore(f.root)}).lookup(f.request,signal)).toEqual(receipts[0]);
  await f.calls.reserve({...f.request,call:{...f.request.call,call_id:"case_0_judge"}},signal);
  expect((await f.journal.readHead(id))!.continuation!.model_calls).toBe(3);
  await expect(f.calls.reserve({...f.request,call:{...f.request.call,call_id:"case_1_execute"}},signal)).rejects.toThrow();
  await f.append({type:"action.observation",continuation_id:"original",action_event_id:"event:3",operation_id:"creator-action",status:"succeeded",output:{}});
  await f.append({type:"assistant.response",continuation_id:"original",decision_event_id:"event:2",text:"Evaluated",verified_previews:[]});
  await expect(f.append({type:"model.request",continuation_id:"original",resource_catalog:catalogFixture(),applied_resources:[]})).rejects.toThrow();
});
it("conflicts changed bytes or auxiliary owner for the same original logical call",async()=>{
  const f=await setup(),signal=new AbortController().signal;
  await f.calls.reserve(f.request,signal);
  for(const call of [{...f.request.call,request_digest:hash("changed")},{...f.request.call,auxiliary_task_id:`task_${"c".repeat(26)}`}]) {
    await expect(f.calls.reserve({...f.request,call},signal)).rejects.toThrow(/conflict/);
    await expect(f.calls.lookup({...f.request,call},signal)).rejects.toThrow(/conflict/);
  }
  expect((await f.journal.readHead(id))!.continuation!.model_calls).toBe(2);
});
it("allows readonly original receipt lookup after cancellation but refuses a new debit",async()=>{
  const f=await setup(),signal=new AbortController().signal;
  const receipt=await f.calls.reserve(f.request,signal);
  await f.append({type:"continuation.cancel",continuation_id:"original",reason:"user cancelled"});
  const before=await f.journal.readHead(id);
  expect(await f.calls.lookup(f.request,signal)).toEqual(receipt);
  await expect(f.calls.reserve({...f.request,call:{...f.request.call,call_id:"case_0_judge"}},signal)).rejects.toThrow();
  expect(await f.journal.readHead(id)).toEqual(before);
});
it("rejects wrong original action and honors cancellation around authorization",async()=>{
  const f=await setup(),signal=new AbortController().signal;
  await expect(f.calls.reserve({...f.request,action_event_id:"event:wrong"},signal)).rejects.toThrow();
  const cancelled=new AbortController();
  const calls=new CreationAuxiliaryModelCalls({...f.options,authorize:async(...args:Parameters<typeof f.options.authorize>)=>{await f.options.authorize(...args);cancelled.abort();}});
  await expect(calls.reserve(f.request,cancelled.signal)).rejects.toThrow();
  expect((await f.journal.readHead(id))!.continuation!.model_calls).toBe(1);
});
it("detaches the original request before async authority and rejects getters without invoking them",async()=>{
  const f=await setup(),signal=new AbortController().signal;
  const original=structuredClone(f.request);
  const pending=f.calls.reserve(f.request,signal);
  f.request.call.request_digest=hash("changed after call");
  const receipt=await pending;
  expect(await f.calls.lookup(original,signal)).toEqual(receipt);
  let reads=0;
  await expect(f.calls.reserve({...original,get call(){reads++;return original.call;}},signal)).rejects.toThrow();
  expect(reads).toBe(0);
});
it("refuses a mismatched session returned by the owner read port",async()=>{
  const f=await setup(),signal=new AbortController().signal;
  const calls=new CreationAuxiliaryModelCalls({...f.options,sessions:{get:async()=>({...f.state,session:{...f.state.session,task_session_id:`task_session_${"c".repeat(26)}`}})}});
  await expect(calls.reserve(f.request,signal)).rejects.toThrow();
  expect((await f.journal.readHead(id))!.continuation!.model_calls).toBe(1);
});


it("charges nested waiting-review validation to the original shared model budget",async()=>{
 const f=await setup(4),signal=new AbortController().signal;
 await f.append({type:"action.observation",continuation_id:"original",action_event_id:"event:3",operation_id:"creator-action",status:"succeeded",output:{}});
 await f.append({type:"assistant.response",continuation_id:"original",decision_event_id:"event:2",text:"Done",verified_previews:[]});
 await f.append({type:"continuation.yield",continuation_id:"original",reason:"awaiting_review"});
 const current=(await f.sessions.get(id))!;
 await f.sessions.submitReview({task_session_id:id,operation_id:"review",expected_revision:current.revision,stage:current.session.current_stage,document_revision:current.document.revision,summary:"review",artifacts:[]});
 const state=(await f.sessions.get(id))!;
 const user=await f.append({type:"user.message",text:"Validate this skill while retaining this review"});
 const binding={message_event_id:user.event.event_id,message_sequence:user.event.sequence,message_digest:hash(user.event),state_revision:state.revision,work_digest:hash(state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(state.session.pending_review),policy_digest:hash(state.session.execution_policy),model_digest:hash("model"),phase:"awaiting_review"};
 await f.append({type:"conversation.start",continuation_id:"original",conversation_id:"nested",binding});
 const request=await f.append({type:"model.request",continuation_id:"original",conversation_id:"nested",resource_catalog:catalogFixture(),applied_resources:[]});
 const decision=await f.append({type:"model.decision",continuation_id:"original",conversation_id:"nested",request_event_id:request.event.event_id,decision:{schema_version:2,type:"command",assistant_message:"Validate",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{}}});
 const action=await f.append({type:"action.intent",continuation_id:"original",conversation_id:"nested",decision_event_id:decision.event.event_id,operation_id:"nested-validation"});
 const reservation={...f.request,conversation_id:"nested",action_event_id:action.event.event_id,operation_id:"nested-validation"};
 const receipt=await f.calls.reserve(reservation,signal);
 expect((await f.journal.readHead(id))!.continuation).toMatchObject({model_calls:3,status:"yielded",conversation:{conversation_id:"nested",active_action:{event_id:action.event.event_id}}});
 expect(await f.calls.lookup(reservation,signal)).toEqual(receipt);
 expect((await f.sessions.get(id))!.session.pending_review).toEqual(state.session.pending_review);
});
