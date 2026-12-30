import { sourcePage } from "./creation-source-fixture.js";
import { creationAppliedResourceProof } from "../src/creation-port.js";
import { catalogFixture } from "./creation-catalog-fixture.js";
import { describe, expect, it } from "vitest";
import { creationJournalEventSchema, reduceCreationJournal, type CreationJournalEventV2 } from "../src/creation-journal.js";
const task = `task_session_${"a".repeat(26)}`;
const event = (sequence: number, payload: unknown) => creationJournalEventSchema.parse({ schema_version: 2, task_session_id: task, event_id: `event:${sequence}`, sequence, timestamp: "2026-09-07T00:00:00Z", document_revision: 1, stage: "brief", payload });
const start = event(0, { type: "continuation.start", continuation_id: "run:1", model_call_limit: 2, tool_call_limit: 1 });
const request = (sequence: number) => event(sequence, { type: "model.request", continuation_id: "run:1", resource_catalog: catalogFixture(4), applied_resources: [creationAppliedResourceProof(sourcePage())] });
describe("source batch journal", () => {
  const files = ["first", "second"].map(id => ({id, root_id:"project_a", path:id+".png"}));
  const run = {continuation_id:"run:1"};
  const ref = {type:"model.decision", ...run, request_event_id:"event:1"};
  const base = {schema_version:2,assistant_message:"Prepare"};
  const command = (id:string, input:unknown) => ({...base,type:"command",tool:{id,version:"1.0.0"},input});
  const stat = (n:number) => command("workspace.stat",{schema_version:1,operation:"stat",root_id:"project_a",path:files[n]!.path});
  const first = {...stat(0), source_batch:{schema_version:1,files}};
  const imported = (n:number) => command("workspace.import",{schema_version:1,operation:"import",root_id:"project_a",path:files[n]!.path,expected_sha256:"a".repeat(64)});
  const adopt = command("creation.source.adopt",{schema_version:1,import_operation_id:"b".repeat(64)});
  const revise = {...base,type:"revise_document",document:{
    schema_version:2, work_kind:"video", id:"demo", revision:2, brief:{title:"Demo",objective:"Draft",language:"en",
      output:{schema_version:1,width:640,height:360,fps:{numerator:30,denominator:1},duration_frames:90,duration_tolerance_frames:0}},
    shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[],
  }};
  const open = (tools=7) => reduceCreationJournal(reduceCreationJournal(undefined,
    event(0,{...start.payload,model_call_limit:1,tool_call_limit:tools,
      active_time_policy:{schema_version:1,max_active_ms:1000,max_dispatch_ms:100}})),request(1));
  type Head = ReturnType<typeof open>;
  const append = (head:Head,payload:unknown) => reduceCreationJournal(head,event(head.event_count,payload));
  const step = (head:Head,index:number,decision:unknown) => ({...ref,decision,
    source_step:{previous_decision_event_id:head.continuation!.active_decision!.event_id,index}});
  const intent = (head:Head) => append(head,{type:"action.intent",...run,
    decision_event_id:head.continuation!.active_decision!.event_id, operation_id:"op:"+head.event_count});
  const observe = (head:Head,status="succeeded") => {
    const action = head.continuation!.active_action!;
    return append(head,{type:"action.observation",...run, action_event_id:action.event_id,operation_id:action.operation_id,status,output:null});
  };
  const close = (head:Head) => append(head,{type:"assistant.response",...run,
    decision_event_id:head.continuation!.active_decision!.event_id,text:"Done",verified_previews:[]});
  it("binds an explicit resume to the active source decision without replenishing its budgets", () => {
    const active = intent(append(open(),{...ref,decision:first}));
    const resume = {type:"source.batch.resume",...run,request_event_id:"event:1",decision_event_id:"event:2",request_digest:"a".repeat(64)};
    expect(append(active,resume).continuation).toEqual(active.continuation);
    expect(()=>append(open(),resume)).toThrow();
    expect(()=>append(active,{...resume,decision_event_id:"event:1"})).toThrow();
    expect(()=>append(active,{...resume,request_event_id:"event:0"})).toThrow();
    expect(()=>reduceCreationJournal(active,{...event(active.event_count,resume),document_revision:2})).toThrow();
  });
  it("charges one model call, one tool and time allowance per action, then closes a single revision", () => {
    let head = open();
    const decisions = [first,imported(0),adopt,stat(1),imported(1),adopt,revise];
    for (const [index, decision] of decisions.entries()) {
      head = append(head, index ? step(head,index,decision) : {...ref,decision});
      expect(head.continuation!.active_decision!.source_batch).toEqual({request_event_id:"event:1",index,count:2});
      head = intent(head);
      const call_event_id = head.continuation!.active_action!.event_id;
      head = append(head,{type:"execution.time.reserve",...run,call_event_id,kind:"tool",reserved_ms:100});
      head = append(head,{type:"execution.time.settle",...run,call_event_id,elapsed_ms:5});
      head = observe(head);
    }
    expect(() => append(head,step(head,7,imported(1)))).toThrow();
    const done = close(head);
    expect(done.continuation).toMatchObject({model_calls:1,tool_calls:7,execution_time:{charged_ms:35}});
    expect(done.continuation!.active_decision).toBeUndefined();
    expect(() => append(done,step(head,7,adopt))).toThrow();
    expect(() => reduceCreationJournal(done,request(done.event_count))).toThrow();
  });
  it("rejects unbound, out-of-order, cross-lane and failed source steps", () => {
    const initial = open(1);
    const pending = append(initial,{...ref,decision:first});
    const next = step(pending,1,imported(0));
    const active = intent(pending);
    const failed = observe(active,"failed");
    const normal = observe(intent(append(initial,{...ref,decision:stat(0)})));
    for (const head of [initial,pending,active,observe(active,"unknown"),observe(active,"running"),failed,close(failed),normal])
      expect(() => append(head,next)).toThrow();
    const head = observe(active);
    const skill_trial = {schema_version:1,trial_id:"trial_123",example_id:"example",check_id:"check",input_digest:"a".repeat(64)};
    for (const invalid of [
      {host_decision:true}, {conversation_id:"nested"}, {continuation_id:"another"}, {request_event_id:"other"},
      {source_step:{...next.source_step,index:2}}, {source_step:{...next.source_step,previous_decision_event_id:"other"}},
      {decision:first}, {decision:adopt}, {decision:revise}, {decision:{...imported(0),skill_trial}},
      {decision:{...imported(0),tool:{id:"workspace.import",version:"1.0.1"}}},
    ]) expect(() => append(head,{...next,...invalid})).toThrow();
    const valid = event(head.event_count,next);
    expect(() => reduceCreationJournal(head,{...valid,document_revision:2})).toThrow();
    expect(() => reduceCreationJournal(head,{...valid,stage:"script"})).toThrow();
    const exhausted = append(head,next);
    expect(() => intent(exhausted)).toThrow();
  });
  it("does not turn a maintenance request or a host decision into a batch", () => {
    const pending = open();
    expect(() => append(pending,{...ref,decision:first,host_decision:true})).toThrow();
    const digest = "a".repeat(64), conversation_id = "maintenance";
    const message = append(reduceCreationJournal(undefined,start),{type:"user.message",text:"Ask about current work"});
    const nested = append(message,{type:"conversation.start",...run,conversation_id,binding:{
      message_event_id:"event:1",message_sequence:1,message_digest:digest,state_revision:1,phase:"working",
      work_digest:digest,scope_digest:digest,review_digest:digest,policy_digest:digest,model_digest:digest,
    }});
    const waiting = append(nested,{...request(3).payload,conversation_id});
    expect(() => append(waiting,{...ref,conversation_id,request_event_id:"event:3",decision:first})).toThrow();
  });
  it("requires the exact import, adoption and final revision shapes at each index", () => {
    const single = {...first,source_batch:{schema_version:1,files:files.slice(0,1)}};
    const ready = observe(intent(append(open(),{...ref,decision:single})));
    expect(() => append(ready,step(ready,1,{...imported(0),input:stat(0).input}))).toThrow();
    const importedHead = observe(intent(append(ready,step(ready,1,imported(0)))));
    expect(() => append(importedHead,step(importedHead,2,{...adopt,input:{schema_version:1,import_operation_id:"wrong"}}))).toThrow();
    const adoptedHead = observe(intent(append(importedHead,step(importedHead,2,adopt))));
    for (const invalid of [stat(1),first,{...revise,execution_mode:"direct"},
        {...revise,document:{...revise.document,revision:3}}])
      expect(() => append(adoptedHead,step(adoptedHead,3,invalid))).toThrow();
    expect(append(adoptedHead,step(adoptedHead,3,revise)).continuation?.active_decision?.type).toBe("revise_document");
  });
});
it("records finite task planning observations without granting a continuation or resetting its quotas",()=>{
 const observation={type:"planning.observation",operation_id:"plan:1",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"event:1",code:"invalid_model_output",retryable:true,diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch"}};
 let head=reduceCreationJournal(undefined,start);
 head=reduceCreationJournal(head,event(1,{type:"user.message",text:"Create a film"}));
 head=reduceCreationJournal(head,event(2,{type:"continuation.yield",continuation_id:"run:1",reason:"reply"}));
 const before=head.continuation;
 const saved=event(3,observation);head=reduceCreationJournal(head,saved);
 expect(saved.payload).toEqual(observation);expect(head.continuation).toEqual(before);
 for(const invalid of [{...observation,agent_session_id:"other"},{...observation,diagnostic:{...observation.diagnostic,raw_output:"private"}},{...observation,code:"invented"},{...observation,retryable:"true"}])expect(()=>event(3,invalid)).toThrow();
});
it("accepts only the explicit host manual-recovery marker on a control notice",()=>{
 expect(event(1,{type:"control.notice",text:"Continue creation",restart_recovery:true}).payload).toEqual({type:"control.notice",text:"Continue creation",restart_recovery:true});
 for(const value of [false,"true",1])expect(()=>event(1,{type:"control.notice",text:"Continue creation",restart_recovery:value})).toThrow();
});
it("retires only an idle maintenance lane using a newer explicit message without resetting quotas",()=>{
 let head=reduceCreationJournal(undefined,start);
 head=reduceCreationJournal(head,event(1,{type:"user.message",text:"Old maintenance"}));
 head=reduceCreationJournal(head,event(2,{type:"conversation.start",continuation_id:"run:1",conversation_id:"old",binding:{message_event_id:"event:1",message_sequence:1,message_digest:"a".repeat(64),state_revision:1,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"awaiting_review"}}));
 head=reduceCreationJournal(head,event(3,{type:"user.message",text:"Save the current work"}));
 const finish={type:"conversation.finish",continuation_id:"run:1",conversation_id:"old",reason:"context_changed"};
 expect(()=>reduceCreationJournal(head,event(4,finish))).toThrow();
 expect(()=>reduceCreationJournal(head,event(4,{...finish,superseded_by:{event_id:"event:1",sequence:1}}))).toThrow();
 const closed=reduceCreationJournal(head,event(4,{...finish,superseded_by:{event_id:"event:3",sequence:3}}));
 expect(closed.continuation?.conversation).toBeUndefined();expect(closed.continuation).toMatchObject({model_call_limit:2,tool_call_limit:1,consumed_conversations:["event:1"]});
 const pending=reduceCreationJournal(head,event(4,{...request(4).payload,conversation_id:"old"}));
 expect(()=>reduceCreationJournal(pending,event(5,{...finish,superseded_by:{event_id:"event:3",sequence:3}}))).toThrow();
});
it("retains unlimited cumulative model and time accounting past the old call and reservation ceilings",()=>{
 const run={continuation_id:"run:1"};
 let head=reduceCreationJournal(undefined,event(0,{...start.payload,model_call_limit:null,tool_call_limit:null,active_time_policy:{schema_version:1,max_active_ms:null,max_dispatch_ms:60000}}));
 for(let index=0;index<260;index++){
  const sequence=1+index*4,call_event_id=`event:${sequence}`;
  head=reduceCreationJournal(head,request(sequence));
  head=reduceCreationJournal(head,event(sequence+1,{type:"execution.time.reserve",...run,call_event_id,kind:"model",reserved_ms:60000}));
  head=reduceCreationJournal(head,event(sequence+2,{type:"execution.time.settle",...run,call_event_id,elapsed_ms:10000}));
  head=reduceCreationJournal(head,event(sequence+3,{type:"model.failure",...run,request_event_id:call_event_id,message:"Explicit failure"}));
 }
 expect(head.continuation).toMatchObject({model_call_limit:null,model_calls:260,execution_time:{charged_ms:2600000}});
 expect(head.continuation!.execution_time!.reservations).toHaveLength(260);
 expect(()=>reduceCreationJournal(head,event(1041,{type:"model.request",...run,resource_catalog:catalogFixture(4),applied_resources:[]}))).not.toThrow();
});
describe("creator journal admission", () => {
  it("reserves calls and requires explicit retry without resetting consumed counts", () => {
    const head = reduceCreationJournal(reduceCreationJournal(undefined, start), request(1));
    expect(head.continuation).toMatchObject({ model_calls: 1, active_request: { event_id: "event:1", status: "unknown" } });
    expect(() => reduceCreationJournal(head, request(2))).toThrow();
    expect(() => reduceCreationJournal(head, event(2, { ...start.payload, continuation_id: "run:2" }))).toThrow();
    expect(() => reduceCreationJournal(head, event(2, { type: "continuation.yield", continuation_id: "run:1", reason: "waiting" }))).toThrow();
    const retried = reduceCreationJournal(head, event(2, { type: "model.retry", continuation_id: "run:1", request_event_id: "event:1", reason: "user explicitly retried" }));
    const second = reduceCreationJournal(retried, request(3));
    expect(second.continuation?.model_calls).toBe(2);
    const failed = reduceCreationJournal(second, event(4, { type: "model.failure", continuation_id: "run:1", request_event_id: "event:3", message: "failed" }));
    expect(() => reduceCreationJournal(failed, request(5))).toThrow();
  });
  it("binds a rate-limit wait to a rejected model call and refuses contradictory diagnostics", () => {
    const head=reduceCreationJournal(reduceCreationJournal(undefined,start),request(1));
    const binding={continuation_id:"run:1",request_event_id:"event:1"};
    const rate_limit={schema_version:1,http_status:429,attempt:1,reason:"tokens",outcome:"retrying",
      delay_ms:15000,retry_at:"2026-09-07T00:00:15.000Z"};
    const retry={type:"model.retry",...binding,reason:"Retry explicit temporary model rejection: RATE_LIMITED",rate_limit};
    expect(reduceCreationJournal(head,event(2,retry)).continuation?.model_calls).toBe(1);
    for(const change of [{reason:"quota"},{delay_ms:120001},{attempt:0},{request_id_hash:"raw provider identifier"},
        {retry_after_ms:60_000},{reset_after_ms:16_000},{model_id:"sk-secret"},{detail:"untrusted text"}]){
      expect(()=>reduceCreationJournal(head,event(2,{...retry,rate_limit:{...rate_limit,...change}}))).toThrow();
    }
    expect(()=>reduceCreationJournal(head,event(2,{...retry,reason:"Retry a context error"}))).toThrow();
    expect(()=>reduceCreationJournal(head,event(2,{type:"model.failure",...binding,message:"Model request failed: CONFIG_INVALID",
      rate_limit:{schema_version:1,reason:"tokens",attempt:1,outcome:"paused"}}))).toThrow();
  });
  it("rejects unbounded or model-shaped host control fields", () => {
    expect(() => event(0, { ...start.payload, model_call_limit: Infinity })).toThrow();
    expect(() => event(0, { ...start.payload, approval: true })).toThrow();
    expect(() => event(0, { ...start.payload, tool_call_limit: -1 })).toThrow();
  });
  it("pins decisions to exactly one request and actions to their immutable decision", () => {
    let head = reduceCreationJournal(reduceCreationJournal(undefined, start), request(1));
    const decision = event(2, { type: "model.decision", continuation_id: "run:1", request_event_id: "event:1", decision: { schema_version: 2, type: "command", assistant_message: "go", tool: { id: "test.tool", version: "1.0.0" }, input: { prompt: "original" } } });
    head = reduceCreationJournal(head, decision);
    expect(() => reduceCreationJournal(head, { ...decision, event_id: "again", sequence: 3 })).toThrow();
    const intent = event(3, { type: "action.intent", continuation_id: "run:1", decision_event_id: "event:2", operation_id: "op:1" });
    head = reduceCreationJournal(head, intent);
    expect(head.continuation).toMatchObject({ tool_calls: 1, active_action: { event_id: "event:3", operation_id: "op:1", decision_event_id: "event:2", document_revision: 1 } });
    expect(() => reduceCreationJournal(head, request(4))).toThrow();
    expect(() => reduceCreationJournal(head, event(4, { type: "action.observation", continuation_id: "run:1", action_event_id: "event:3", operation_id: "op:wrong", status: "succeeded", output: null }))).toThrow();
    head = reduceCreationJournal(head, event(4, { type: "action.observation", continuation_id: "run:1", action_event_id: "event:3", operation_id: "op:1", status: "unknown", output: null }));
    expect(head.continuation?.active_action).toBeDefined();
    head = reduceCreationJournal(head, event(5, { type: "action.observation", continuation_id: "run:1", action_event_id: "event:3", operation_id: "op:1", status: "succeeded", output: null }));
    expect(head.continuation?.active_action).toBeUndefined();
  });
});
export type JournalTestEvent = CreationJournalEventV2;
it("requires pinned request/action revisions and keeps the prior head detached", () => {
  const started = reduceCreationJournal(undefined, start);
  const pending = reduceCreationJournal(started, request(1));
  expect(started.continuation?.model_calls).toBe(0);
  const reply = event(2, { type: "model.decision", continuation_id: "run:1", request_event_id: "event:1", decision: { schema_version: 2, type: "reply", assistant_message: "done", rolling_summary: "summary" } });
  expect(() => reduceCreationJournal(pending, { ...reply, document_revision: 2 })).toThrow();
  const decided = reduceCreationJournal(pending, reply);
  const responded = reduceCreationJournal(decided, event(3, { type: "assistant.response", continuation_id: "run:1", decision_event_id: "event:2", text: "done", verified_previews: [] }));
  const yielded = reduceCreationJournal(responded, event(4, { type: "continuation.yield", continuation_id: "run:1", reason: "waiting for user" }));
  const next = reduceCreationJournal(yielded, event(5, { ...start.payload, continuation_id: "run:2" }));
  expect(next.continuation?.model_calls).toBe(0);
  expect(yielded.continuation?.model_calls).toBe(1);
});
it("trusted cancellation retains counted history and allows a new continuation", () => {
  const pending = reduceCreationJournal(reduceCreationJournal(undefined, start), request(1));
  const cancelled = reduceCreationJournal(pending, event(2, { type: "continuation.cancel", continuation_id: "run:1", reason: "user stopped" }));
  expect(cancelled.continuation).toMatchObject({ model_calls: 1, status: "cancelled" });
  expect(cancelled.continuation?.active_request).toBeUndefined();
  expect(reduceCreationJournal(cancelled, event(3, { ...start.payload, continuation_id: "run:2" })).continuation?.status).toBe("active");
});
it("publishes a review decision's verified previews after its terminal receipt without another model call", () => {
  let head = reduceCreationJournal(reduceCreationJournal(undefined, start), request(1));
  head = reduceCreationJournal(head, event(2, { type: "model.decision", continuation_id: "run:1", request_event_id: "event:1", decision: { schema_version: 2, type: "submit_review", assistant_message: "Please review", stage: "brief", document_revision: 1, artifacts: [], summary: "Brief ready" } }));
  const response = (sequence: number) => event(sequence, { type: "assistant.response", continuation_id: "run:1", decision_event_id: "event:2", text: "Please review", verified_previews: [] });
  expect(() => reduceCreationJournal(head, response(3))).toThrow();
  const intent = event(3, { type: "action.intent", continuation_id: "run:1", decision_event_id: "event:2", operation_id: "review:1" });
  head = reduceCreationJournal(head, intent);
  expect(() => reduceCreationJournal(head, response(4))).toThrow();
  head = reduceCreationJournal(head, event(4, { type: "application.receipt", continuation_id: "run:1", action_event_id: "event:3", operation_id: "review:1", receipt_revision: 2 }));
  head = reduceCreationJournal(head, event(5, { type: "action.observation", continuation_id: "run:1", action_event_id: "event:3", operation_id: "review:1", status: "succeeded", output: null }));
  expect(() => reduceCreationJournal(head, request(6))).toThrow();
  expect(() => reduceCreationJournal(head, { ...intent, sequence: 6, event_id: "repeat" })).toThrow();
  head = reduceCreationJournal(head, response(6));
  head = reduceCreationJournal(head, event(7, { type: "continuation.yield", continuation_id: "run:1", reason: "application awaiting review" }));
  expect(head.continuation).toMatchObject({ status: "yielded", model_calls: 1, tool_calls: 1 });
  expect(head.continuation?.active_decision).toBeUndefined();
});

it("binds collaboration progress to the current action without changing its authority or quota", () => {
  let head=reduceCreationJournal(reduceCreationJournal(undefined,start),request(1));
  const payload={type:"collaboration.progress",continuation_id:"run:1",action_event_id:"event:3",operation_id:"op:1",
    progress:{role:"director",round:1,status:"queued",task:"Check the pacing",tools:[]}};
  expect(()=>reduceCreationJournal(head,event(2,payload))).toThrow();
  head=reduceCreationJournal(head,event(2,{type:"model.decision",continuation_id:"run:1",request_event_id:"event:1",
    decision:{schema_version:2,type:"command",assistant_message:"Review",tool:{id:"creation.review.delegate",version:"1.0.0"},input:{roles:["director"]}}}));
  head=reduceCreationJournal(head,event(3,{type:"action.intent",continuation_id:"run:1",decision_event_id:"event:2",operation_id:"op:1"}));
  for(const invalid of [{operation_id:"other"},{action_event_id:"event:2"},{conversation_id:"other"}]) {
    expect(()=>reduceCreationJournal(head,event(4,{...payload,...invalid}))).toThrow();
  }
  expect(()=>reduceCreationJournal(head,{...event(4,payload),document_revision:2})).toThrow();
  expect(()=>event(4,{...payload,progress:{...payload.progress,advice:"Authorization: Bearer abcdefghijklmnopqrstuvwxyz"}})).toThrow();
  expect(reduceCreationJournal(head,event(4,payload)).continuation).toEqual(head.continuation);
});

it("admits auxiliary model debits only inside the exact active command and original shared allowance", () => {
  let head=reduceCreationJournal(reduceCreationJournal(undefined,start),request(1));
  const payload={type:"auxiliary.model.reserve",continuation_id:"run:1",action_event_id:"event:3",operation_id:"op:1",call:{auxiliary_task_id:`task_${"b".repeat(26)}`,evaluation_operation_id:"resource_operation_fixture",call_id:"case_0_execute",authorization_digest:"a".repeat(64),model_digest:"b".repeat(64),request_digest:"c".repeat(64)}};
  expect(()=>reduceCreationJournal(head,event(2,payload))).toThrow();
  head=reduceCreationJournal(head,event(2,{type:"model.decision",continuation_id:"run:1",request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Evaluate",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{}}}));
  head=reduceCreationJournal(head,event(3,{type:"action.intent",continuation_id:"run:1",decision_event_id:"event:2",operation_id:"op:1"}));
  expect(()=>reduceCreationJournal(head,event(4,{...payload,operation_id:"wrong"}))).toThrow();
  expect(()=>reduceCreationJournal(head,{...event(4,payload),document_revision:2})).toThrow();
  head=reduceCreationJournal(head,event(4,payload));
  expect(head.continuation).toMatchObject({model_calls:2,tool_calls:1,active_action:{event_id:"event:3"}});
  expect(()=>reduceCreationJournal(head,event(5,{...payload,call:{...payload.call,call_id:"case_0_judge"}}))).toThrow();
});

it("retains distinct exact source ranges without prompt text or fabricated resource identity",()=>{
 const later={...sourcePage("later", "knowledge"),source:{kind:"knowledge_section" as const,section_id:"second"},format:"text" as const,offset:10,total_bytes:15,completeness:"partial" as const};
 const proof=creationAppliedResourceProof(later),saved=event(1,{type:"model.request",continuation_id:"run:1",resource_catalog:catalogFixture(0),applied_resources:[proof]});
 expect(()=>event(1,{type:"model.request",continuation_id:"run:1",resource_catalog:catalogFixture(0),applied_resources:[proof,proof]})).toThrow();
 expect(saved.payload).toMatchObject({applied_resources:[proof]});expect(JSON.stringify(saved)).not.toContain('"text":');
 expect(()=>event(1,{type:"model.request",continuation_id:"run:1",resource_catalog:catalogFixture(0),applied_resources:[later]})).toThrow();
});

it("does not let a conversation finish before an actual assistant reply or release its unknown action",()=>{
 let head=reduceCreationJournal(undefined,start);
 head=reduceCreationJournal(head,event(1,{type:"continuation.yield",continuation_id:"run:1",reason:"pending review"}));
 head=reduceCreationJournal(head,event(2,{type:"user.message",text:"Read the style"}));
 const binding={message_event_id:"event:2",message_sequence:2,message_digest:"a".repeat(64),state_revision:1,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"awaiting_review"};
 head=reduceCreationJournal(head,event(3,{type:"conversation.start",continuation_id:"run:1",conversation_id:"talk",binding}));
 expect(()=>reduceCreationJournal(head,event(4,{type:"conversation.finish",continuation_id:"run:1",conversation_id:"talk",reason:"claimed reply"}))).toThrow();
 head=reduceCreationJournal(head,event(4,{...request(4).payload,conversation_id:"talk"}));
 head=reduceCreationJournal(head,event(5,{type:"model.decision",continuation_id:"run:1",conversation_id:"talk",request_event_id:"event:4",decision:{schema_version:2,type:"command",assistant_message:"Read",tool:{id:"resources.read",version:"1.0.0"},input:{}}}));
 head=reduceCreationJournal(head,event(6,{type:"action.intent",continuation_id:"run:1",conversation_id:"talk",decision_event_id:"event:5",operation_id:"read-original"}));
 head=reduceCreationJournal(head,event(7,{type:"action.observation",continuation_id:"run:1",conversation_id:"talk",action_event_id:"event:6",operation_id:"read-original",status:"unknown",output:null}));
 expect(()=>reduceCreationJournal(head,event(8,{type:"conversation.finish",continuation_id:"run:1",conversation_id:"talk",reason:"claimed reply"}))).toThrow();
 const newer=reduceCreationJournal(head,event(8,{type:"user.message",text:"Use the current work"}));
 expect(()=>reduceCreationJournal(newer,event(9,{type:"conversation.finish",continuation_id:"run:1",conversation_id:"talk",reason:"context_changed",superseded_by:{event_id:"event:8",sequence:8}}))).toThrow();
 expect(()=>reduceCreationJournal(head,event(8,{type:"continuation.start",continuation_id:"reset",model_call_limit:100,tool_call_limit:100}))).toThrow();
 expect(head.continuation).toMatchObject({model_calls:1,tool_calls:1,model_call_limit:2,tool_call_limit:1,conversation:{active_action:{operation_id:"read-original"}}});
});

it("reserves active time before a bound call, excludes idle time and retains unknown reservations",()=>{
 const run={continuation_id:"run:1"};
 let head=reduceCreationJournal(undefined,event(0,{...start.payload,active_time_policy:{schema_version:1,max_active_ms:100,max_dispatch_ms:60}}));
 head=reduceCreationJournal(head,request(1));
 head=reduceCreationJournal(head,event(2,{type:"execution.time.reserve",...run,call_event_id:"event:1",kind:"model",reserved_ms:60}));
 expect(head.continuation).toMatchObject({execution_time:{charged_ms:60,reservations:[{call_event_id:"event:1",reserved_ms:60}]}});
 expect(()=>reduceCreationJournal(head,event(3,{type:"execution.time.reserve",...run,call_event_id:"event:1",kind:"model",reserved_ms:40}))).toThrow();
 head=reduceCreationJournal(head,event(3,{type:"execution.time.settle",...run,call_event_id:"event:1",elapsed_ms:11}));
 expect(head.continuation!.execution_time!.charged_ms).toBe(11);
 head=reduceCreationJournal(head,event(4,{type:"model.unknown",...run,request_event_id:"event:1",message:"missing original result"}));
 expect(()=>reduceCreationJournal(head,event(5,{type:"execution.time.settle",...run,call_event_id:"event:1",elapsed_ms:0}))).toThrow();
 expect(JSON.parse(JSON.stringify(head)).continuation.execution_time.charged_ms).toBe(11);
});

it("never refunds an original unknown time reservation after journal restoration",()=>{
 const run={continuation_id:"run:1"};
 let head=reduceCreationJournal(undefined,event(0,{...start.payload,active_time_policy:{schema_version:1,max_active_ms:100,max_dispatch_ms:60}}));
 head=reduceCreationJournal(head,request(1));head=reduceCreationJournal(head,event(2,{type:"execution.time.reserve",...run,call_event_id:"event:1",kind:"model",reserved_ms:60}));
 head=reduceCreationJournal(JSON.parse(JSON.stringify(head)),event(3,{type:"model.unknown",...run,request_event_id:"event:1",message:"original missing"}));
 expect(head.continuation!.execution_time!.charged_ms).toBe(60);
 expect(()=>reduceCreationJournal(head,event(4,{type:"execution.time.settle",...run,call_event_id:"event:1",elapsed_ms:0}))).toThrow();
});

it("binds a corrective retry's safe feedback to its active received request", () => {
  const head = reduceCreationJournal(reduceCreationJournal(undefined, start), request(1));
  const retry = { type: "model.retry", continuation_id: "run:1", request_event_id: "event:1", reason: "Correct received output", output_repair: { message_event_id: "user:1", context_digest: "a".repeat(64), trusted_sequence: 0, feedback: { schema_version: 1, failed_request_event_id: "wrong:request", issues: [{ code: "invalid_type", path: ["document", "revision"] }] } } };
  expect(() => reduceCreationJournal(head, event(2, retry))).toThrow();
  const corrected = reduceCreationJournal(head, event(2, { ...retry, output_repair: { ...retry.output_repair, feedback: { ...retry.output_repair.feedback, failed_request_event_id: "event:1" } } }));
  expect(corrected.continuation).toMatchObject({ model_calls: 1 });
  expect(corrected.continuation!.active_request).toBeUndefined();
  const failed = reduceCreationJournal(head, event(2, { type: "model.failure", continuation_id: "run:1", request_event_id: "event:1", message: "Invalid" }));
  expect(() => reduceCreationJournal(failed, event(3, { ...retry, output_repair: { ...retry.output_repair, feedback: { ...retry.output_repair.feedback, failed_request_event_id: "event:1" } } }))).toThrow();
});

it('accounts for compaction calls and rejects completion for the wrong source prefix',()=>{
  let head=reduceCreationJournal(undefined,start);
  const original={type:'context.compaction.request',continuation_id:'run:1',through_sequence:0,history_digest:'a'.repeat(64),source_count:1};
  head=reduceCreationJournal(head,event(1,original));
  expect(head.continuation!.model_calls).toBe(1);
  expect(()=>reduceCreationJournal(head,request(2))).toThrow();
  const summary={schema_version:1,goal:'Keep the film',requirements:['No subtitles'],decisions:[],open_items:[],next_steps:[]};
  const checkpoint={schema_version:1,through_sequence:0,history_digest:'b'.repeat(64),source_count:1,summary};
  expect(()=>reduceCreationJournal(head,event(2,{type:'context.compaction.completed',continuation_id:'run:1',request_event_id:'event:1',checkpoint}))).toThrow();
  head=reduceCreationJournal(head,event(2,{type:'context.compaction.completed',continuation_id:'run:1',request_event_id:'event:1',checkpoint:{...checkpoint,history_digest:'a'.repeat(64)}}));
  expect(head.continuation!.active_compaction).toBeUndefined();
  expect(reduceCreationJournal(head,request(3)).continuation!.model_calls).toBe(2);
});

it.each([false, true])("retires only the read-only nested lane after unknown compaction (outer action=%s)", outerAction => {
 let head=reduceCreationJournal(undefined,event(0,{...start.payload,model_call_limit:10,active_time_policy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:1000}}));
 const add=(payload:unknown)=>{head=reduceCreationJournal(head,event(head.event_count,payload));};
 if(outerAction){
  add(request(head.event_count).payload);
  add({type:"model.decision",continuation_id:"run:1",request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Generate",tool:{id:"test.tool",version:"1.0.0"},input:{}}});
  add({type:"action.intent",continuation_id:"run:1",decision_event_id:"event:2",operation_id:"outer_media"});
 }else add({type:"continuation.yield",continuation_id:"run:1",reason:"pending review"});
 const originalAction=head.continuation!.active_action;
 const messageSequence=head.event_count,messageId=`event:${messageSequence}`;
 add({type:"user.message",text:"Explain the preview"});
 const binding={message_event_id:messageId,message_sequence:messageSequence,message_digest:"a".repeat(64),state_revision:1,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"awaiting_review",...(originalAction?{outer_action:{event_id:originalAction.event_id,operation_id:originalAction.operation_id,digest:"a".repeat(64)}}:{})};
 add({type:"conversation.start",continuation_id:"run:1",conversation_id:"nested",binding});
 const requestId=`event:${head.event_count}`;
 add({type:"context.compaction.request",continuation_id:"run:1",conversation_id:"nested",through_sequence:messageSequence,history_digest:"b".repeat(64),source_count:1});
 add({type:"execution.time.reserve",continuation_id:"run:1",conversation_id:"nested",call_event_id:requestId,kind:"model",reserved_ms:1000});
 add({type:"context.compaction.failure",continuation_id:"run:1",conversation_id:"nested",request_event_id:requestId,unknown:true,reason:"request_failed"});
 expect(head.continuation!.conversation).toBeUndefined();
 expect(head.continuation!.unknown_compaction!.event_id).toBe(requestId);
 expect(head.continuation!.consumed_conversations).toContain(messageId);
 expect(head.continuation!.active_action).toEqual(originalAction);
 expect(head.continuation!.execution_time).toMatchObject({charged_ms:1000,reservations:[{call_event_id:requestId,retained:true}]});
 if(outerAction)expect(()=>add({...start.payload,continuation_id:"fresh"})).toThrow();
 else {add({...start.payload,continuation_id:"fresh"});expect(head.continuation!.unknown_compaction).toBeUndefined();}
});

it.each(["continuation.finish", "continuation.yield", "continuation.cancel"])("inherits only exact settled quota, charges and context after %s", type=>{

 let head=reduceCreationJournal(undefined,event(0,{...start.payload,active_time_policy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:1000}}));
 head=reduceCreationJournal(head,request(1));
 head=reduceCreationJournal(head,event(2,{type:"execution.time.reserve",continuation_id:"run:1",call_event_id:"event:1",kind:"model",reserved_ms:1000}));
 head=reduceCreationJournal(head,event(3,{type:"execution.time.settle",continuation_id:"run:1",call_event_id:"event:1",elapsed_ms:400}));
 head=reduceCreationJournal(head,event(4,{type:"model.failure",continuation_id:"run:1",request_event_id:"event:1",message:"Known failure"}));
 head=reduceCreationJournal(head,event(5,{type,continuation_id:"run:1",reason:type==="continuation.cancel"?"cancelled":"failed"}));
 const next=reduceCreationJournal(head,event(6,{...start.payload,continuation_id:"explicit_successor",quota_from_continuation_id:"run:1"}));
 expect(next.continuation).toEqual({...head.continuation,continuation_id:"explicit_successor",status:"active"});
 expect(()=>reduceCreationJournal(head,event(6,{...start.payload,continuation_id:"bad",quota_from_continuation_id:"foreign"}))).toThrow();
 expect(()=>reduceCreationJournal(head,event(6,{...start.payload,continuation_id:"bad",model_call_limit:8,quota_from_continuation_id:"run:1"}))).toThrow();
 expect(()=>reduceCreationJournal(head,event(6,{...start.payload,continuation_id:"bad",active_time_policy:{schema_version:1,max_active_ms:20000,max_dispatch_ms:1000},quota_from_continuation_id:"run:1"}))).toThrow();
});

it('stops repeated successful nested commands without turning a retained revision receipt into resume authority',()=>{
 let head=reduceCreationJournal(undefined,start);
 head=reduceCreationJournal(head,event(1,{type:'continuation.yield',continuation_id:'run:1',reason:'pending review'}));
 head=reduceCreationJournal(head,event(2,{type:'user.message',text:'Explain the original proposal'}));
 const run={continuation_id:'run:1',conversation_id:'talk'},binding={message_event_id:'event:2',message_sequence:2,message_digest:'a'.repeat(64),state_revision:1,work_digest:'a'.repeat(64),scope_digest:'a'.repeat(64),review_digest:'a'.repeat(64),policy_digest:'a'.repeat(64),model_digest:'a'.repeat(64),phase:'awaiting_review'};
 head=reduceCreationJournal(head,event(3,{type:'conversation.start',...run,binding}));
 head=reduceCreationJournal(head,event(4,{...request(4).payload,conversation_id:'talk'}));
 head=reduceCreationJournal(head,event(5,{type:'model.decision',...run,request_event_id:'event:4',decision:{schema_version:2,type:'command',assistant_message:'Read',tool:{id:'resources.read',version:'1.0.0'},input:{}}}));
 head=reduceCreationJournal(head,event(6,{type:'action.intent',...run,decision_event_id:'event:5',operation_id:'original-read'}));
 head=reduceCreationJournal(head,event(7,{type:'action.observation',...run,action_event_id:'event:6',operation_id:'original-read',status:'succeeded',output:null}));
 head=reduceCreationJournal(head,event(8,{type:'assistant.response',...run,decision_event_id:'event:5',text:'Read original evidence',verified_previews:[]}));
 // A prior admitted document receipt can survive later model requests in this cursor.
 head.continuation!.conversation!.revision_receipt=2;
 const finish={type:'conversation.finish',...run,reason:'repeated_success_no_progress'};
 expect(()=>reduceCreationJournal(head,event(9,{...finish,resume_work:true}))).toThrow();
 const closed=reduceCreationJournal(head,event(9,finish));expect(closed.continuation?.conversation).toBeUndefined();expect(closed.continuation).toMatchObject({status:'yielded',model_calls:1,tool_calls:1,model_call_limit:2,tool_call_limit:1});
});
