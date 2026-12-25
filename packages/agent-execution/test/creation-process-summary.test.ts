import {assert,expect,it} from "vitest";
import {creationJournalEventSchema} from "@onepix/agent-contracts";
import {projectCreationJournalPage} from "../src/creation-view.js";
import {creationFixture} from "../../domain/test/creation-fixture.js";
const task=`task_session_${"a".repeat(26)}`;
const event=(sequence:number,payload:unknown)=>creationJournalEventSchema.parse({schema_version:2,task_session_id:task,event_id:`event:${sequence}`,sequence,timestamp:new Date(Date.UTC(2026,10,1,0,0,sequence)).toISOString(),stage:"brief",document_revision:1,payload});
const request=event(0,{type:"model.request",continuation_id:"run",resource_catalog:{schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]},applied_resources:[],context_measurement:{schema_version:1,input_bytes:2400,input_tokens_estimate:1200,input_budget_tokens:8000,utilization:0.15,fits:true,band:"normal",estimation:"utf8-conservative-v1"}});
const decision=event(1,{type:"model.decision",continuation_id:"run",request_event_id:"event:0",decision:{schema_version:2,type:"command",tool:{id:"assets.query",version:"1.0.0"},input:{api_key:"PRIVATE_INPUT",path:"/private/source",query:"PRIVATE_PROMPT"},assistant_message:"Private model explanation"}});
const action=event(2,{type:"action.intent",continuation_id:"run",decision_event_id:"event:1",operation_id:"operation"});
const observed=(output:unknown,status="succeeded")=>event(3,{type:"action.observation",continuation_id:"run",action_event_id:"event:2",operation_id:"operation",status,output});
it("shows the exact tool and a bounded result count without projecting tool arguments or returned content",()=>{
 const page=projectCreationJournalPage(task,{items:[request,decision,action,observed({items:[{text:"PRIVATE_BODY"},{api_key:"PRIVATE_SECRET"}],total_count:900,private_path:"/private/result"})]});
 expect(page.items.find(item=>item.event_id===action.event_id)).toMatchObject({summary:{operation:"command",tool:"assets.query",facts:[]}});
 expect(page.items.at(-1)).toMatchObject({summary:{operation:"command",tool:"assets.query",facts:[{kind:"items",value:2},{kind:"elapsed_ms",value:1000}]}});
 expect(JSON.stringify(page)).not.toMatch(/PRIVATE_|\/private|private_path|900/);
});
it("shows only estimated context size and integrated resource count for model calls",()=>{
 const card=projectCreationJournalPage(task,{items:[request]}).items[0];
 assert(card?.kind==="process");
 expect(card.summary).toEqual({operation:"model",facts:[{kind:"resources",value:0},{kind:"input_tokens",value:1200}]});
});
it("links response and compaction durations without copying prompts, summaries or history digests",()=>{
 const start=event(2,{type:"context.compaction.request",continuation_id:"run",through_sequence:1,history_digest:"f".repeat(64),source_count:2});
 const failed=event(3,{type:"context.compaction.failure",continuation_id:"run",request_event_id:start.event_id,unknown:false,reason:"invalid_summary"});
 const page=projectCreationJournalPage(task,{items:[request,decision,start,failed]});
 expect(page.items.slice(1)).toMatchObject([
  {label:"Model response received",status:"completed",summary:{operation:"model",facts:[{kind:"elapsed_ms",value:1000}]}},
  {label:"Context compaction started",status:"running",summary:{operation:"compaction",facts:[{kind:"items",value:2}]}},
  {label:"Context compaction failed",status:"failed",summary:{operation:"compaction",facts:[{kind:"elapsed_ms",value:1000}]}},
 ]);
 expect(JSON.stringify(page)).not.toMatch(/PRIVATE_|Private model|f{64}/u);
});
it("projects the recorded model context budget onto its request and matching failure",()=>{
 const model=event(0,{...request.payload,context_budget:{source:"declared",input_budget_tokens:8000}});
 const failure=event(1,{type:"model.failure",continuation_id:"run",request_event_id:model.event_id,message:"PRIVATE_FAILURE"});
 const page=projectCreationJournalPage(task,{items:[model,failure]});
 const [started,failed]=page.items;
 assert(started?.kind==="process"&&failed?.kind==="process");
 expect(started.summary?.context_budget).toEqual({source:"declared",input_budget_tokens:8000});
 expect(failed.summary).toEqual({operation:"model",facts:[{kind:"resources",value:0},{kind:"input_tokens",value:1200},{kind:"elapsed_ms",value:1000}],context_budget:{source:"declared",input_budget_tokens:8000}});
 expect(JSON.stringify(page)).not.toContain("PRIVATE_FAILURE");
});
it("counts an integrated resource once when several exact pages of it were read",()=>{
 const ref={kind:"knowledge",id:"knowledge.test",scope:{kind:"global"},revision:0,digest:"a".repeat(64)};
 const first={schema_version:1,ref,source:{kind:"body"},offset:0,next_offset:4,total_bytes:8,format:"json",page_digest:"b".repeat(64),completeness:"partial"};
 const {next_offset:_next,...remaining}=first;
 const second={...remaining,offset:4,page_digest:"c".repeat(64)};
 const model=event(0,{...request.payload,applied_resources:[first,second]});
 expect(projectCreationJournalPage(task,{items:[model]}).items[0]).toMatchObject({summary:{facts:[{kind:"resources",value:1},{kind:"input_tokens",value:1200}]}});
});
it("preserves unknown status and exposes only recognized error codes, never raw failure text or a success claim",()=>{
 const output={saved:true,error:{code:"recovery_required",message:"PRIVATE_SECRET"},items:["PRIVATE_BODY"]};
 const card=projectCreationJournalPage(task,{items:[decision,action,observed(output,"unknown")]}).items.at(-1)!;
 expect(card).toMatchObject({status:"unknown",summary:{facts:[{kind:"error",value:"recovery_required"},{kind:"elapsed_ms",value:1000}]}});
 expect(JSON.stringify(card)).not.toMatch(/PRIVATE_|saved|items/);
 const invalid=projectCreationJournalPage(task,{items:[decision,action,observed({error:{code:"PRIVATE_SECRET"}},"failed")]}).items.at(-1)!;
 expect(JSON.stringify(invalid)).not.toContain("PRIVATE_SECRET");
});
it("does not add a successful-save summary when the displayed observation is an explicit owner rejection",()=>{
 const card=projectCreationJournalPage(task,{items:[decision,action,observed({saved:true,applied:false,rejection:{code:"scope_denied",reason:"PRIVATE_REASON"}})]}).items.at(-1)!;
 expect(card).toMatchObject({status:"failed",summary:{facts:[{kind:"error",value:"scope_denied"},{kind:"elapsed_ms",value:1000}]}});
 expect(JSON.stringify(card)).not.toMatch(/PRIVATE_|"saved"/);
});
it("does not borrow tool identity from another operation, task, revision or nested conversation",()=>{
 for(const patch of [{operation_id:"other"},{continuation_id:"other"},{conversation_id:"nested"}]){
  const bad=event(3,{...observed({items:[]}).payload,...patch});
  expect(projectCreationJournalPage(task,{items:[decision,action,bad]}).items.at(-1)).not.toHaveProperty("summary.tool");
 }
 const other=creationJournalEventSchema.parse({...decision,task_session_id:`task_session_${"b".repeat(26)}`});
 expect(()=>projectCreationJournalPage(task,{items:[action,observed({items:[]})]},{related_events:[other]} as any)).toThrow(/ownership/);
 const changedRevision=creationJournalEventSchema.parse({...decision,document_revision:2});
 expect(projectCreationJournalPage(task,{items:[changedRevision,action,observed({items:[]})]}).items.at(-1)).not.toHaveProperty("summary.tool");
});
it("retains at most three short facts even when a result contains many useful fields",()=>{
 const card=projectCreationJournalPage(task,{items:[decision,action,observed({saved:true,applied:true,receipt:{resource_ref:{revision:2}},items:[1,2,3],byte_count:5000,body:"x".repeat(32000)})]}).items.at(-1)!;
 expect(card).toMatchObject({summary:{facts:[{kind:"outcome",value:"saved"},{kind:"revision",value:2},{kind:"items",value:3}]}});
 expect(JSON.stringify(card).length).toBeLessThan(600);
});
it("summarizes the real document-edit receipt without confusing its aggregate revision with a document version",()=>{
 const edit=event(1,{type:"model.decision",continuation_id:"run",request_event_id:"event:0",decision:{schema_version:2,type:"revise_document",document:creationFixture(),assistant_message:"Update the draft"}});
 expect(projectCreationJournalPage(task,{items:[edit,action,observed({receipt_revision:7})]}).items.at(-1)).toMatchObject({summary:{operation:"revise_document",facts:[{kind:"outcome",value:"updated"},{kind:"elapsed_ms",value:1000}]}});
});
it("uses the typed successful resource envelope for its concise save result",()=>{
 expect(projectCreationJournalPage(task,{items:[decision,action,observed({status:"ok",value:{saved:true,receipt:{resource_ref:{revision:2}}}})]}).items.at(-1)).toMatchObject({summary:{facts:[{kind:"outcome",value:"saved"},{kind:"revision",value:2},{kind:"elapsed_ms",value:1000}]}});
});

it.each([
 ["unknown","AUTHENTICATION_FAILED",false,"check_original"],
 ["failed","AUTHENTICATION_FAILED",false,"provider_authentication_failed"],
 ["failed","AUTH_FAILED",false,"provider_authentication_failed"],
 ["failed","CONFIG_MISSING",false,"provider_configuration_invalid"],
 ["failed","CONFIG_INVALID",false,"provider_configuration_invalid"],
 ["failed","PERMISSION_DENIED",false,"provider_permission_denied"],
 ["failed","QUOTA_EXCEEDED",false,"provider_quota_exceeded"],
 ["unknown","QUOTA_EXCEEDED",false,"check_original"],
 ["failed","PROVIDER_RATE_LIMITED",false,"provider_rate_limited"],
 ["failed","RATE_LIMITED",true,"provider_rate_limited"],
 ["failed","PROVIDER_TRANSIENT",false,"provider_retry_disabled"],
 ["failed","PROVIDER_TRANSIENT",true,"provider_unavailable"],
 ["failed","WORKFLOW_FAILED",false,"requires_attention"],
 ["failed","PRIVATE_PROVIDER_CODE",true,undefined],
] as const)("projects original %s provider outcome %s with retryable=%s", (status,code,retryable,disposition)=>{
 const provider=event(1,{type:"model.decision",continuation_id:"run",request_event_id:"event:0",decision:{schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:{},assistant_message:"Generate"}});
 const receipt=observed({provider_receipt:"PRIVATE_RECEIPT",error:{code,retryable}},status);
 const card=projectCreationJournalPage(task,{items:[provider,action,receipt]}).items.at(-1)!;
 assert(card.kind==="process");
 expect(card.summary?.disposition).toBe(disposition);
 expect(JSON.stringify(card)).not.toMatch(/PRIVATE_/);
});
