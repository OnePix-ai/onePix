import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { conversationTrace, taskSessionSchema } from "@onepix/domain";
import { FileCreationJournalStore, FileTaskSessionStore } from "@onepix/persistence";
import { taskConversationTiming } from "../../src/renderer/src/features/tasks/task-conversation-timing.js";
import { projectTaskConversation } from "../../src/renderer/src/features/tasks/task-conversation-turns.js";
import { createConversationProjection, CreationConversationReader, projectCreationConversationEvent } from "../../src/utility/task-session/creation-conversation.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const task = `task_session_${"a".repeat(26)}`;
const timestamp = "2026-09-09T00:00:00Z";
const event = (sequence: number, payload: unknown, at = timestamp) => creationJournalEventSchema.parse({ schema_version: 2, task_session_id: task, event_id: `original:${sequence}`, sequence, timestamp: at, document_revision: 1, stage: "brief", payload });
function timingRows(){
 const catalog={schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]};
 const step=(sequence:number,ms:number,payload:object)=>event(sequence,{continuation_id:"run",...payload},new Date(ms).toISOString());
 return [
  step(0,0,{type:"assistant.response",decision_event_id:"prev",text:"PRIVATE_MESSAGE",verified_previews:[]}),
  step(1,244000,{type:"model.request",resource_catalog:catalog,applied_resources:[]}),
  step(2,245000,{type:"execution.time.reserve",call_event_id:"original:1",kind:"model",reserved_ms:60000}),
  step(3,270000,{type:"execution.time.settle",call_event_id:"original:1",elapsed_ms:22401}),
  step(4,287432,{type:"model.decision",request_event_id:"original:1",decision:{
   schema_version:2,type:"command",tool:{id:"workspace.stat",version:"1.0.0"},input:{},assistant_message:"Read"}}),
  step(5,300000,{type:"action.intent",decision_event_id:"original:4",operation_id:"op"}),
  step(6,320000,{type:"execution.time.reserve",call_event_id:"original:5",kind:"tool",reserved_ms:60000}),
  step(7,392000,{type:"execution.time.settle",call_event_id:"original:5",elapsed_ms:60000}),
  step(8,425665,{type:"action.observation",action_event_id:"original:5",operation_id:"op",status:"succeeded",output:{text:"PRIVATE_BODY"}}),
 ];
}
it("[agent-perf] links execution timing across live, latest and paged history with no private output",async()=>{
 const rows=timingRows();
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)await visit(row);}});
 const live=createConversationProjection("live");
 const visible=rows.flatMap(row=>live(row,true)??[]);
 const trace=conversationTrace({task_session_id:task,conversation:visible});
 const tool={kind:"tool",elapsed_ms:125665,execution_ms:60000,other_ms:65665,at_limit:true};
 expect(trace.events.map(row=>row.timing)).toEqual([
  {kind:"request_gap",elapsed_ms:244000},
  {kind:"model",elapsed_ms:43432,execution_ms:22401,other_ms:21031},undefined,tool,
 ]);
 expect(JSON.stringify(trace)).not.toContain("PRIVATE");
 for(const query of [{latest:true,limit:1},{after_sequence:6}]){
  expect((await reader.page(task,query)).items).toMatchObject([{sequence:8,creation:{timing:tool}}]);
 }
});
it("omits execution timing across pauses, missing events, unrelated lanes and inconsistent clocks",()=>{
 const rows=timingRows();
 const measure=(...events:typeof rows)=>{
  const live=createConversationProjection("live");
  return events.map(row=>live(row,true)).at(-1)?.creation?.timing;
 };
 const change=(idx:number,patch:object)=>event(idx,{...rows[idx]!.payload,...patch},rows[idx]!.timestamp);
 expect(measure(rows[0]!,change(1,{continuation_id:"next"}))).toBeUndefined();
 expect(measure(rows[0]!,change(1,{conversation_id:"nested"}))).toBeUndefined();
 expect(measure(rows[0]!,event(1,{type:"continuation.resume",continuation_id:"run",reason:"user"}),{...rows[1]!,sequence:2})).toBeUndefined();
 expect(measure(rows[0]!,{...rows[1]!,sequence:3})).toBeUndefined();
 expect(measure(rows[1]!,rows[4]!)).toBeUndefined();
 expect(measure(...rows.slice(1,3),change(3,{conversation_id:"nested"}),rows[4]!)).toBeUndefined();
 expect(measure(...rows.slice(1,3),change(3,{elapsed_ms:50000}),rows[4]!)).toBeUndefined();
 expect(measure(...rows.slice(1,4),{...rows[4]!,timestamp:timestamp.replace("2026","1960")})).toBeUndefined();
});
it("projects a workspace failure only for the matched workspace action and a public code",()=>{
 const project=(id:string,reason:string,status="failed")=>{
  const decision=event(1,{type:"model.decision",continuation_id:"run",request_event_id:"req",decision:{
   schema_version:2,type:"command",tool:{id,version:"1.0.0"},input:{},assistant_message:"Read"
  }});
  const action=event(2,{type:"action.intent",continuation_id:"run",decision_event_id:decision.event_id,operation_id:"op"});
  const failed=event(3,{type:"action.observation",continuation_id:"run",operation_id:"op",action_event_id:action.event_id,
   status,output:{reason,details:"PRIVATE_FILE_PATH"}});
  return projectCreationConversationEvent(failed,undefined,undefined,[action,decision])?.payload;
 };
 const reason="workspace_time_binding_mismatch";
 expect(project("workspace.read",reason)).toMatchObject({type:"creation.stage",workspace_failure:reason});
 expect(project("workspace.list","workspace_operation_outcome_unknown")).toHaveProperty("workspace_failure","workspace_operation_outcome_unknown");
 expect(project("workspace.read","PRIVATE_FILE_PATH")).not.toHaveProperty("workspace_failure");
 expect(project("workspace.read",reason,"succeeded")).not.toHaveProperty("workspace_failure");
 expect(project("assets.query",reason)).not.toHaveProperty("workspace_failure");
 for (const code of ["history_offset_not_utf8_boundary","history_offset_out_of_range"]) {
  expect(project("creation.history.read",code)).toHaveProperty("history_failure",code);
  expect(project("workspace.read",code)).not.toHaveProperty("history_failure");
 }
 const oldDecodeError="The encoded data was not valid for encoding utf-8";
 expect(project("creation.history.read",oldDecodeError)).toHaveProperty("history_failure","history_offset_not_utf8_boundary");
 expect(project("assets.query",oldDecodeError)).not.toHaveProperty("history_failure");
 expect(JSON.stringify(project("workspace.read",reason))).not.toContain("PRIVATE_FILE_PATH");
});
it("projects a late idle chat reply under its opening question without starting planning",async()=>{
 const f=await setup(),rows=[event(0,{type:"recovery.chat.message",text:"First question"}),event(1,{type:"recovery.chat.message",text:"Second question"}),
  event(2,{type:"recovery.chat.reply",message_event_id:"original:0",text:"First answer"}),event(3,{type:"recovery.chat.reply",message_event_id:"original:1",text:"Second answer"})];
 for(const row of rows)await f.journal.append(row,row.sequence||null);
 const visible=(await new CreationConversationReader(f.journal).page(task)).items;
 expect(visible.map(row=>row.payload.type)).toEqual(["user.message","user.message","assistant.reply","assistant.reply"]);
 const turns=projectTaskConversation(visible);
 expect(turns).toMatchObject([{user:{message:"First question"},reply:{decision:"continue",message:"First answer"}},
  {user:{message:"Second question"},reply:{decision:"continue",message:"Second answer"}}]);
 const partial=projectTaskConversation(visible.slice(1));
 expect(partial.find(turn=>turn.user.message==="Second question")?.reply?.message).toBe("Second answer");
 expect(partial.find(turn=>turn.reply?.message==="First answer")?.continued).toBe(true);
});
it("projects a planning observation as a compact notice that blocks stale readiness without inventing an assistant failure",()=>{
 const row=projectCreationConversationEvent(event(2,{type:"planning.observation",operation_id:"plan:1",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"original:0",code:"invalid_model_output",retryable:true,diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch",planning_feedback:{schema_version:1,boundary:"validation",kind:"guard",guard:"candidate_pipeline_mismatch"}}}));
 expect(row?.payload).toEqual({type:"system.notice",notice:"planning_failed"});
});
it.each(["repeated_success_no_progress", "recovery_exhausted"])("reports %s as a pause and preserves the specific reason",code=>{
 const row=projectCreationConversationEvent(event(0,{type:"control.notice",text:`Creation capability unavailable: ${code}`}));
 expect(row?.payload).toEqual({type:"system.notice",notice:"creation_no_progress",code});
});
it("identifies an interrupted historical resume before dispatch even on a page that only contains the stop", async()=>{
 const run={continuation_id:"original-run"};
 const rows=[
  event(0,{type:"model.failure",...run,request_event_id:"request:1",message:"Model request failed: RATE_LIMITED",
   provider_phase:"submit",rate_limit:{schema_version:1,http_status:429,reason:"quota",outcome:"paused",attempt:1,model_id:"original-model"}}),
  event(1,{type:"continuation.yield",...run,reason:"model_request_failed"}),
  event(2,{type:"control.notice",text:"Creation capability unavailable: model_request_failed"}),
  event(3,{type:"user.message",text:"I switched providers. Continue."}),
  event(4,{type:"continuation.resume",...run,reason:"authorized_work_progression"}),
  event(5,{type:"continuation.cancel",...run,reason:"cancelled"}),
  event(6,{type:"control.notice",text:"Continue creation",restart_recovery:true}),
 ];
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)visit(row);}});
 const expected={type:"creation.stage",label:"Creation interrupted",status:"yielded",review:false,
  interruption:{schema_version:1,reason:"execution_interrupted",request_status:"not_dispatched",model_id:"original-model"}};
 expect((await reader.page(task,{latest:true,limit:1})).items[0]?.payload).toEqual(expected);
 expect((await reader.page(task,{after_sequence:4})).items[0]?.payload).toEqual(expected);
 rows.push(event(7,{type:"continuation.start",continuation_id:"other-run",model_call_limit:3,tool_call_limit:3}),
  event(8,{type:"context.compaction.request",continuation_id:"other-run",through_sequence:5,history_digest:"a".repeat(64),source_count:3}),
  event(9,{type:"continuation.cancel",continuation_id:"other-run",reason:"cancelled"}));
 expect((await reader.page(task,{latest:true,limit:1})).items[0]?.payload).toEqual({...expected,
  interruption:{schema_version:1,reason:"execution_interrupted",request_status:"unknown"}});
 const userCancel=projectCreationConversationEvent(event(10,{type:"continuation.cancel",...run,reason:"user_cancelled"}));
 expect(userCancel?.payload).toEqual({type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false});
 rows.push(event(10,{type:"continuation.start",continuation_id:"fresh",model_call_limit:3,tool_call_limit:3}),
  event(11,{type:"continuation.cancel",continuation_id:"fresh",reason:"cancelled"}));
 expect((await reader.page(task,{latest:true,limit:1})).items[0]?.payload).toEqual({...expected,
  interruption:{schema_version:1,reason:"execution_interrupted",request_status:"not_dispatched"}});
});
it("recovers the rate limit from earlier retry receipts on a paged historical pause without crossing turns",async()=>{
 const rows: ReturnType<typeof event>[] = [];
 const catalog = {schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]};
 const limited = "Retry explicit temporary model rejection: RATE_LIMITED";
 for (const [index, reason] of [limited, limited, limited + " private body"].entries()) {
  const continuation_id = `run:${index}`;
  rows.push(event(rows.length,{type:"user.message",text:"Continue"}));
  rows.push(event(rows.length,{type:"continuation.start",continuation_id,model_call_limit:3,tool_call_limit:3}));
  for(let i=0;i<3;i++) {
   const request=event(rows.length,{type:"model.request",continuation_id,resource_catalog:catalog,applied_resources:[]});
   rows.push(request);
   rows.push(event(rows.length,{type:"model.retry",continuation_id,request_event_id:request.event_id,reason}));
  }
  rows.push(event(rows.length,{type:"continuation.yield",continuation_id,reason:"recovery_exhausted"}));
  rows.push(event(rows.length,{type:"control.notice",text:"Creation capability unavailable: recovery_exhausted"}));
 }
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)visit(row);}});
 const first=(await reader.page(task,{after_sequence:6,limit:3})).items;
 expect(first[0]).toMatchObject({creation:{request_event_id:"original:6"},payload:{type:"creation.stage",rate_limit:{outcome:"limited",attempt:3}}});
 expect(first[2]?.payload).toMatchObject({type:"system.notice",code:"recovery_exhausted",rate_limit:{outcome:"paused",attempt:3}});
 expect((await reader.page(task,{before_sequence:10,limit:1})).items).toEqual(first.slice(-1));
 const second=(await reader.page(task,{after_sequence:9,limit:10})).items;
 expect(second[3]?.payload).toMatchObject({rate_limit:{outcome:"limited",attempt:1}});
 expect(second[9]?.payload).toEqual(first[2]?.payload);
 const unrelated=await reader.page(task,{latest:true,limit:3});
 expect(unrelated.items[2]?.payload).toEqual({type:"system.notice",notice:"creation_no_progress",code:"recovery_exhausted"});
 expect(JSON.stringify(unrelated)).not.toMatch(/private body|rate_limit/);
});
it("projects a waiting request and its final rejection with one precise pause even when history is paged",async()=>{
 const run={continuation_id:"run"};
 const evidence={schema_version:1,http_status:429,reason:"tokens",model_id:"provider/text-model",request_id_hash:"0123456789ab",retry_after_ms:1_000,retry_at:"2026-09-09T00:00:01Z"};
 const retry={...evidence,attempt:1,outcome:"retrying",delay_ms:1000};
 const paused={...evidence,attempt:2,outcome:"paused"};
 const rows=[
  event(0,{type:"model.retry",...run,request_event_id:"request:1",reason:"Retry explicit temporary model rejection: RATE_LIMITED",rate_limit:retry}),
  event(1,{type:"model.failure",...run,request_event_id:"request:2",message:"Model request failed: RATE_LIMITED",provider_phase:"submit",rate_limit:paused}),
  event(2,{type:"continuation.yield",...run,reason:"model_request_failed"}),
  event(3,{type:"control.notice",text:"Creation capability unavailable: model_request_failed"}),
 ];
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)visit(row);}});
 const {items}=await reader.page(task);
 expect(items[0]).toMatchObject({creation:{request_event_id:"request:1"},payload:{type:"creation.stage",rate_limit:retry}});
 expect(items[1]).toMatchObject({creation:{request_event_id:"request:2"},payload:{type:"assistant.failure",code:"PROVIDER_RATE_LIMITED",rate_limit:paused}});
 expect(projectTaskConversation(items)[0]).toMatchObject({failure:{rate_limit:paused},notices:[]});
 const page=await reader.page(task,{latest:true,limit:1});
 expect(projectTaskConversation(page.items)[0]?.notices).toMatchObject([{code:"model_request_failed",rate_limit:paused}]);
});
it("does not classify exhausted provider quota as a retryable rate limit",()=>{
 const rate_limit={schema_version:1,http_status:429,reason:"quota",outcome:"paused",attempt:1};
 const row=projectCreationConversationEvent(event(0,{type:"model.failure",continuation_id:"run",request_event_id:"request:1",
  message:"Model request failed: RATE_LIMITED",provider_phase:"submit",rate_limit}));
 expect(row?.payload).toEqual({type:"assistant.failure",stage:"conversation",code:"PROVIDER_RATE_LIMITED",
  reason:"provider_quota_exceeded",retryable:false,rate_limit});
});
it("retains a compaction rate limit and its original timing in history and in a page containing only the pause",async()=>{
 const run={continuation_id:"run"};
 const rate_limit={schema_version:1,http_status:429,reason:"tokens",outcome:"paused",attempt:1,model_id:"text-1",request_id_hash:"0123456789ab"};
 const rows=[
  event(0,{type:"context.compaction.request",...run,through_sequence:0,history_digest:"a".repeat(64),source_count:1}),
  event(1,{type:"context.compaction.failure",...run,request_event_id:"original:0",unknown:false,reason:"request_failed",
    provider_code:"RATE_LIMITED",provider_phase:"submit",rate_limit},"2026-09-09T00:00:01Z"),
  event(2,{type:"continuation.yield",...run,reason:"context_compaction_failed"}),
  event(3,{type:"control.notice",text:"Creation capability unavailable: context_compaction_failed"}),
 ];
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)visit(row);}});
 const {items}=await reader.page(task);
 expect(items[1]).toMatchObject({creation:{request_event_id:"original:0"},payload:{type:"creation.stage",label:"Context compaction failed",
  status:"failed",summary:{operation:"compaction",facts:[{kind:"elapsed_ms",value:1000}]},rate_limit}});
 expect(items[3]?.payload).toMatchObject({type:"system.notice",code:"context_compaction_failed",rate_limit});
 expect((await reader.page(task,{latest:true,limit:1})).items).toEqual(items.slice(-1));
});
it("only infers a historical compaction rate limit for a confirmed provider rejection",()=>{
 const payload={type:"context.compaction.failure",continuation_id:"run",request_event_id:"request",reason:"request_failed",
   provider_code:"RATE_LIMITED",unknown:false};
 expect(projectCreationConversationEvent(event(0,payload))?.payload).toMatchObject({rate_limit:{reason:"unknown",outcome:"limited"}});
 for(const patch of [{unknown:true},{reason:"context_changed"},{provider_code:"UPSTREAM_REJECTED"}]) {
   expect(projectCreationConversationEvent(event(0,{...payload,...patch}))?.payload).not.toHaveProperty("rate_limit");
 }
});
it("retains exact tool result summaries on a later conversation page without exposing parameters or output bodies",async()=>{
 const f=await setup(),rows=[event(0,{type:"user.message",text:"Search assets"}),event(1,{type:"continuation.start",continuation_id:"run",model_call_limit:3,tool_call_limit:3}),event(2,{type:"model.request",continuation_id:"run",resource_catalog:{schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]},applied_resources:[]}),event(3,{type:"model.decision",continuation_id:"run",request_event_id:"original:2",decision:{schema_version:2,type:"command",tool:{id:"assets.query",version:"1.0.0"},input:{query:"PRIVATE_INPUT"},assistant_message:"Search"}}),event(4,{type:"action.intent",continuation_id:"run",decision_event_id:"original:3",operation_id:"op"}),event(5,{type:"action.observation",continuation_id:"run",action_event_id:"original:4",operation_id:"op",status:"succeeded",output:{items:[{body:"PRIVATE_BODY"},{body:"PRIVATE_BODY"}]}})];
 for(const row of rows)await f.journal.append(row,row.sequence===0?null:row.sequence);
 const restarted=new CreationConversationReader(new FileCreationJournalStore(f.root)),page=await restarted.page(task,{after_sequence:4,limit:1});
 expect(page.items[0]?.payload).toMatchObject({type:"creation.stage",status:"completed",summary:{operation:"command",tool:"assets.query",facts:[{kind:"items",value:2},{kind:"elapsed_ms",value:0}]}});
 expect(JSON.stringify(page)).not.toMatch(/PRIVATE_/);
});
it("projects only original explicit Agent readiness into automatic planning, including later pages",async()=>{
 const f=await setup();
 const rows=[event(0,{type:"user.message",text:"Continue making the video"}),event(1,{type:"continuation.start",continuation_id:"run:1",model_call_limit:4,tool_call_limit:4}),event(2,{type:"model.request",continuation_id:"run:1",resource_catalog:{schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]},applied_resources:[]}),event(3,{type:"model.decision",continuation_id:"run:1",request_event_id:"original:2",decision:{schema_version:2,type:"reply",assistant_message:"Ready for planning",rolling_summary:"Brief is ready",planning_intent:"ready"}}),event(4,{type:"assistant.response",continuation_id:"run:1",decision_event_id:"original:3",text:"Ready for planning",verified_previews:[]})];
 for(const row of rows)await f.journal.append(row,row.sequence===0?null:row.sequence);
 const page=await f.reader.page(task,{after_sequence:2});
 expect(page.items.find(item=>item.payload.type==="assistant.reply")?.payload).toMatchObject({type:"assistant.reply",decision:"plan"});
});
it.each(["id","continuation","revision","stage","nested","ordinary","none"])("does not infer planning readiness from unrelated %s evidence",mismatch=>{
 const decision=event(2,{type:"model.decision",continuation_id:"run:1",request_event_id:"original:1",decision:{schema_version:2,type:"reply",assistant_message:"Ready for planning",rolling_summary:"",...(mismatch==="ordinary"?{}:{planning_intent:mismatch==="none"?"none":"ready"})}});
 const response=event(3,{type:"assistant.response",continuation_id:mismatch==="continuation"?"other":"run:1",decision_event_id:mismatch==="id"?"different":"original:2",text:"Ready for planning",verified_previews:[],...(mismatch==="nested"?{conversation_id:"review-conversation"}:{})});
 const bound=mismatch==="revision"?{...decision,document_revision:0}:mismatch==="stage"?{...decision,stage:"research" as const}:decision;
 expect(projectCreationConversationEvent(response,undefined,bound)?.payload).toMatchObject({type:"assistant.reply",decision:"continue"});
});
it("shows a durable model failure as an actionable conversation failure while preserving unknown results",()=>{
 const failed=projectCreationConversationEvent(event(2,{type:"model.failure",continuation_id:"run:1",request_event_id:"request:1",message:"Model request failed: UPSTREAM_REJECTED"}));
 expect(failed?.payload).toMatchObject({type:"assistant.failure",stage:"conversation",code:"PROVIDER_REJECTED",reason:"provider_request_rejected",retryable:false});
 const unknown=projectCreationConversationEvent(event(3,{type:"model.unknown",continuation_id:"run:1",request_event_id:"request:1",message:"Reply unavailable"}));
 expect(unknown?.payload).toMatchObject({type:"creation.stage",status:"unknown"});
});
it.each([
 ["AUTHORIZATION_DENIED", "WORKFLOW_FAILED", "creation_model_authorization_denied", false],
 ["TOOL_REVIEW_DISABLED", "WORKFLOW_FAILED", "tool_review_disabled", false],
 ["TOOL_REVIEW_FAILED", "WORKFLOW_FAILED", "tool_review_failed", false],
 ["TOOL_REVIEW_DENIED", "WORKFLOW_FAILED", "tool_review_denied", false],
 ["OUTPUT_INVALID", "WORKFLOW_FAILED", "model_output_schema_mismatch", false],
 ["OUTPUT_REJECTED", "PROVIDER_REJECTED", "model_output_rejected", false],
 ["CONFIG_INVALID", "CONFIG_INVALID", "provider_configuration_invalid", false],
 ["CAPABILITY_UNAVAILABLE", "CONFIG_MISSING", "execution_model_unavailable", false],
 ["AUTHENTICATION_FAILED", "AUTH_FAILED", "provider_authentication_failed", false],
 ["PERMISSION_DENIED", "PROVIDER_REJECTED", "provider_permission_denied", false],
 ["RATE_LIMITED", "PROVIDER_RATE_LIMITED", "provider_rate_limited", true],
 ["NETWORK_UNAVAILABLE", "PROVIDER_TRANSIENT", "provider_network_unavailable", true],
 ["QUOTA_EXCEEDED", "PROVIDER_REJECTED", "provider_quota_exceeded", false],
])("preserves actionable safe model failure classification for %s", (failure,code,reason,retryable) => {
 const row=projectCreationConversationEvent(event(2,{type:"model.failure",continuation_id:"run:1",request_event_id:"request:1",message:`Model request failed: ${failure}`}));
 expect(row?.payload).toEqual({type:"assistant.failure",stage:"conversation",code,reason,retryable});
});
it.each([
 "provider_credential_unavailable", "provider_endpoint_rejected", "provider_target_invalid",
 "provider_proxy_invalid", "provider_target_dns_rejected", "provider_proxy_dns_rejected",
])("projects the local cause %s", configuration_issue => {
 const row = projectCreationConversationEvent(event(2, {type: "model.failure", continuation_id: "run:1", request_event_id: "request:1", message: "Model request failed: CONFIG_INVALID", provider_phase: "connect", configuration_issue}));
 expect(row?.payload).toMatchObject({code: "CONFIG_INVALID", reason: configuration_issue});
});
it("distinguishes transport configuration from missing credentials", () => {
 const row = projectCreationConversationEvent(event(2, {type: "model.failure", continuation_id: "run:1", request_event_id: "request:1", message: "Model request failed: CONFIG_INVALID", provider_phase: "connect"}));
 expect(row?.payload).toMatchObject({type: "assistant.failure", code: "CONFIG_INVALID", reason: "provider_connection_configuration_invalid", retryable: false});
});
it.each([
 ["provider_output_incomplete","WORKFLOW_FAILED","model_output_incomplete"],
 ["provider_output_rejected","PROVIDER_REJECTED","model_output_rejected"],
 ["provider_response_contract_invalid","WORKFLOW_FAILED","model_output_schema_mismatch"],
 ["provider_json_content_invalid","WORKFLOW_FAILED","model_output_invalid_json"],
])("projects a finite received-output diagnostic %s as an actionable failure",(diagnostic,code,reason)=>{
 const row=projectCreationConversationEvent(event(2,{type:"model.failure",continuation_id:"run:1",request_event_id:"request:1",message:`Model request failed: OUTPUT_INVALID (${diagnostic})`}));
 expect(row?.payload).toEqual({type:"assistant.failure",stage:"conversation",code,reason,retryable:false});
});
it("does not project unrecognized provider detail as conversation failure text",()=>{
 const row=projectCreationConversationEvent(event(2,{type:"model.failure",continuation_id:"run:1",request_event_id:"request:1",message:"Model request failed: OUTPUT_INVALID (provider_private: secret prompt)"}));
 expect(row?.payload).toMatchObject({type:"creation.stage",status:"failed"});expect(JSON.stringify(row)).not.toContain("secret prompt");
});
async function setup(project = false) {
 const root = await mkdtemp(join(tmpdir(), "onepix-creation-conversation-")); roots.push(root);
 const journal = new FileCreationJournalStore(root), sessions = new FileTaskSessionStore(root);
 await sessions.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: task, kind: "agent", display_title: "偏好", phase: "draft", revision: 0, created_at: timestamp, updated_at: timestamp, output_policy: project ? "project" : "global", ...(project ? { project_id: `project_${"a".repeat(26)}` } : {}), agent_session_ids: [], run_task_ids: [] }), null);
 return { root, journal, sessions, reader: new CreationConversationReader(journal) };
}
it("resolves the exact page-visible original creator message before a media run and after restart", async () => {
 const f = await setup(); const original = event(0, { type: "user.message", text: "请记住：以后使用短句。" });
 await f.journal.append(original, null);
 const visible = (await f.reader.page(task)).items[0]!;
 expect(visible).toEqual(projectCreationConversationEvent(original));
 expect(visible.event_id).toBe(`task_session_event_${createHash("sha256").update(JSON.stringify(original.event_id)).digest("hex").slice(0, 26)}`);
 expect((await f.sessions.get(task))?.run_task_ids).toEqual([]);
 const restarted = new CreationConversationReader(new FileCreationJournalStore(f.root));
 expect((await restarted.page(task)).items).toEqual([visible]);
});
it("paginates visible messages across internal event gaps with truthful continuation", async () => {
 const f = await setup();
 const payloads = [
  { type: "control.notice", text: "Internal stage transition" },
  { type: "user.message", text: "第一轮" },
  { type: "control.notice", text: "Internal authority record" },
  { type: "control.notice", text: "Creation capability unavailable: text_model" },
  { type: "user.message", text: "第二轮" },
  { type: "control.notice", text: "Internal end record" },
 ];
 for (const [i, payload] of payloads.entries()) await f.journal.append(event(i, payload), i === 0 ? null : i);
 const first = await f.reader.page(task, { limit: 2 });
 expect(first.items.map(e => e.sequence)).toEqual([1, 3]); expect(first.next_cursor).toBe(3);
 expect(first.items[1]?.payload).toEqual({ type: "system.notice", notice: "process_unavailable", code: "text_model" });
 const last = await f.reader.page(task, { after_sequence: first.next_cursor!, limit: 2 });
 expect(last.items.map(e => e.sequence)).toEqual([4]); expect(last.next_cursor).toBeUndefined();
 expect(await f.reader.page(task, { after_sequence: 5 })).toEqual({ items: [] });
});
it("projects assistant replies as assistant evidence and hides unrelated notices", async () => {
 const projected = projectCreationConversationEvent(event(1, { type: "assistant.response", continuation_id: "run:1", decision_event_id: "decision:1", text: "记住以后采用短句。", verified_previews: [] }));
 expect(projected?.payload).toMatchObject({ type: "assistant.reply", message: "记住以后采用短句。", rolling_summary_revision: 2 });
 expect(projectCreationConversationEvent(event(2, { type: "control.notice", text: "记住以后采用短句。" }))).toBeUndefined();
});
it("rejects malformed paging before reading the original journal", async () => {
 const f = await setup(true); let reads = 0;
 const reader = new CreationConversationReader({ visit: async (...args) => { reads++; return f.journal.visit(...args); } });
 await expect(reader.page(task, { limit: 0 })).rejects.toThrow();
 await expect(reader.page(task, { after_sequence: -2 })).rejects.toThrow();
 expect(reads).toBe(0);
});
it("rejects wrong-session and nonmonotonic original rows", async () => {
 const row = event(0, { type: "user.message", text: "hello" });
 const wrong = new CreationConversationReader({ visit: async (_task, visitor) => { visitor({ ...row, task_session_id: `task_session_${"b".repeat(26)}` }); } });
 await expect(wrong.page(task)).rejects.toThrow();
 const repeated = new CreationConversationReader({ visit: async (_task, visitor) => { visitor(row); visitor(row); } });
 await expect(repeated.page(task)).rejects.toThrow();
});
it("does not load a later oversized visible payload into the requested bounded page", async () => {
 const f = await setup();
 await f.journal.append(event(0, { type: "user.message", text: "当前消息" }), null);
 await f.journal.append(event(1, { type: "user.message", text: "x".repeat(65537) }), 1);
 const first = await f.reader.page(task, { limit: 1 });
 expect(first.items[0]?.payload).toEqual({ type: "user.message", message: "当前消息" });
 expect(first.next_cursor).toBe(0);
 await expect(f.reader.page(task, { after_sequence: 0, limit: 1 })).rejects.toThrow();
});

it("projects stage events and assistant preview identity with their original producing revisions", () => {
 const started=event(3,{type:"continuation.start",continuation_id:"run:1",model_call_limit:3,tool_call_limit:3});
 const projected=projectCreationConversationEvent(started);
 expect(projected?.creation).toMatchObject({event_id:started.event_id,document_revision:1,stage:"brief"});
 expect(projected?.payload).toMatchObject({type:"creation.stage",label:"Creation continued",status:"running"});
});

it("resumes the turn timer from durable continuation resumption before the next model request", async () => {
 const f = await setup();
 const continuation_id = "run:1";
 const rows = [
  event(0, {type:"user.message",text:"Continue"}),
  event(1, {type:"continuation.start",continuation_id,model_call_limit:4,tool_call_limit:4}),
  event(2, {type:"continuation.yield",continuation_id,reason:"reply"}, "2026-09-09T00:11:32Z"),
  event(3, {type:"continuation.resume",continuation_id,reason:"authorized_work_progression"}, "2026-09-09T00:16:15Z"),
 ];
 for (const row of rows) await f.journal.append(row, row.sequence === 0 ? null : row.sequence);

 const page = await f.reader.page(task);
 const [turn] = projectTaskConversation(page.items);
 expect(taskConversationTiming(turn!, {active:true,now:Date.parse("2026-09-09T00:17:55Z")}))
  .toEqual({elapsedMs:792_000,live:true});

 await f.journal.append(event(4, {type:"continuation.yield",continuation_id,reason:"reply"}, "2026-09-09T00:18:21Z"), 4);
 const finished = await f.reader.page(task);
 expect(taskConversationTiming(projectTaskConversation(finished.items)[0]!, {active:false,now:Date.parse("2026-09-09T00:30:00Z")}))
  .toEqual({elapsedMs:818_000,live:false});
});

it("pages actual restricted feedback process and response previews through the shared conversation",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),f=phaseFeedbackFixture();
 const request=f.events.find(row=>row.payload.type==="phase.feedback.request")!;
 const preview={schema_version:1,id:`art_${"p".repeat(26)}`,task_id:`task_${"p".repeat(26)}`,kind:"video",digest:"a".repeat(64)};
 const rows=[request,event(request.sequence+1,{type:"phase.feedback.unknown",continuation_id:"continuation",request_event_id:request.event_id,message:"Original result remains unknown"}),event(request.sequence+2,{type:"phase.feedback.failure",continuation_id:"continuation",request_event_id:request.event_id,message:"Known restricted rejection"}),event(request.sequence+3,{type:"phase.feedback.response",continuation_id:"continuation",request_event_id:request.event_id,decision_event_id:"feedback_decision",text:"The revised storyboard is ready",verified_previews:[preview]})];
 const reader=new CreationConversationReader({visit:async(_id,visit)=>{for(const row of rows)visit(row);}});
 const first=await reader.page(task,{limit:3});expect(first.items.map(row=>row.payload.type)).toEqual(["creation.stage","creation.stage","creation.stage"]);expect(first.items.map(row=>"status" in row.payload?row.payload.status:undefined)).toEqual(["running","unknown","failed"]);
 const last=await reader.page(task,{after_sequence:first.next_cursor!,limit:3});expect(last.items).toHaveLength(1);expect(last.items[0]!.payload).toMatchObject({type:"assistant.reply",message:"The revised storyboard is ready",previews:[preview]});expect(last.items[0]!.creation).toMatchObject({event_id:rows[3]!.event_id,document_revision:1});
});

it.each([["failed","failed","Creation failed"],["completed","completed","Creation finished"]] as const)("preserves truthful %s terminal status in the public conversation",(reason,status,label)=>{
 const original={...event(116,{type:"continuation.finish",continuation_id:"original_native",reason}),stage:"final" as const,document_revision:4};
 const projected=projectCreationConversationEvent(original);
 expect(projected).toMatchObject({creation:{event_id:original.event_id,document_revision:4,stage:"final"},payload:{type:"creation.stage",label,status,review:false}});
});

it("binds a later-page search reconciliation to its original operation and reports the known outcome", async () => {
 const decision=event(1,{type:"model.decision",continuation_id:"run",request_event_id:"original:0",decision:{schema_version:2,type:"command",tool:{id:"web.search",version:"1.0.0"},input:{},assistant_message:"Search"}});
 const intent=event(2,{type:"action.intent",continuation_id:"run",decision_event_id:decision.event_id,operation_id:"search"});
 const binding={continuation_id:"run",action_event_id:intent.event_id,operation_id:"search"};
 const pending=event(3,{type:"action.observation",...binding,status:"unknown",output:{reason:"original_research_reply_unavailable"}});
 const settled=event(5,{type:"action.reconciliation",...binding,decision_event_id:decision.event_id,status:"failed",output:{reason:"research_search_result_unavailable",message:"PRIVATE_DIAGNOSTICS"}});
 const rows=[decision,intent,pending,event(4,{type:"continuation.cancel",continuation_id:"run",reason:"user_cancelled"}),settled];
 const reader=new CreationConversationReader({visit:async(_id,visit)=>rows.forEach(visit)});
 const response=await reader.page(task,{limit:1});
 expect(response.items[0]?.payload).toMatchObject({label:"Model response received",status:"completed"});
 expect(response.next_cursor).toBe(decision.sequence);
 const first=await reader.page(task,{limit:2,after_sequence:response.next_cursor!});
 expect(first.items.map(row=>row.creation?.action_event_id)).toEqual([intent.event_id,intent.event_id]);
 expect(first.items[1]?.payload).toMatchObject({status:"unknown",summary:{disposition:"check_original"}});
 const last=await reader.page(task,{after_sequence:4});
 expect(last.items).toHaveLength(1);
 expect(last.items[0]).toMatchObject({sequence:5,creation:{action_event_id:intent.event_id},payload:{status:"failed",summary:{tool:"web.search",disposition:"search_result_unavailable"}}});
 expect(JSON.stringify(last)).not.toContain("PRIVATE_DIAGNOSTICS");
 const wrong=event(6,{...settled.payload,decision_event_id:"unrelated"});
 expect(projectCreationConversationEvent(wrong,undefined,undefined,[decision,intent])).toBeUndefined();
});

it("describes a model request rejected by its local owner before dispatch",()=>{
 const row=projectCreationConversationEvent(event(1,{type:"model.failure",continuation_id:"run",request_event_id:"original:0",message:"Model request was not sent: execution ownership lost"}));
 expect(row?.payload).toMatchObject({type:"creation.stage",status:"failed",summary:{disposition:"not_sent"}});
});

it("pins a pending outer decision while nested conversation activity outlives the recent-event window",async()=>{
 const decision=(sequence:number,tool:string,nested=false)=>event(sequence,{type:"model.decision",continuation_id:"run",...(nested?{conversation_id:"conversation"}:{}),request_event_id:`req:${sequence}`,decision:{schema_version:2,type:"command",tool:{id:tool,version:"1.0.0"},input:{},assistant_message:"Read"}});
 const outer=decision(0,"web.search"),intent=event(1,{type:"action.intent",continuation_id:"run",decision_event_id:outer.event_id,operation_id:"search"});
 const rows=[outer,intent];
 // The long-lived decision must be recoverable independently of the bounded recent-decision index.
 for(let index=0;index<140;index++)rows.push(decision(index+2,"assets.query",true));
 const sequence=rows.length;
 rows.push(event(sequence,{type:"action.observation",continuation_id:"run",action_event_id:intent.event_id,operation_id:"search",status:"succeeded",output:{items:[]}}));
 const reader=new CreationConversationReader({visit:async(_id,visit)=>rows.forEach(visit)});
 const page=await reader.page(task,{after_sequence:sequence-1,limit:1});
 expect(page.items[0]).toMatchObject({creation:{action_event_id:intent.event_id},payload:{status:"completed",summary:{tool:"web.search"}}});
});
