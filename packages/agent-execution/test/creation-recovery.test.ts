import {expect,it} from "vitest";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import {CreationRecoveryTracker} from "../src/creation-recovery.js";
function fixture(){let sequence=0;const tracker=new CreationRecoveryTracker();const accept=(payload:unknown,revision=0,stage="brief")=>{const event={event_id:`event_${sequence}`,sequence:sequence++,stage,document_revision:revision,payload} as CreationJournalEventV2;tracker.accept(event);return event;};return{tracker,accept};}
const command=(id:string,tool="workspace.write")=>({type:"model.decision",decision:{type:"command",tool:{id:tool}},request_event_id:`request_${id}`});
function repairFixture(){
 const f=fixture();
 function call(id:string,input:unknown,result:unknown,status="succeeded",stale=false){
  const request=f.accept({type:"model.request"});
  const decision=f.accept({type:"model.decision",request_event_id:stale?"stale":request.event_id,decision:{type:"command",tool:{id,version:"1.0.0"},input}});
  const action=f.accept({type:"action.intent",decision_event_id:decision.event_id,operation_id:request.event_id});
  const output=typeof result==="function"?result(decision):result;
  f.accept({type:"action.observation",action_event_id:action.event_id,operation_id:request.event_id,status,output});
  return decision;
 }
 const reject=(reason="creation_execution_input_invalid",mismatch=false,input:unknown={kind:"series-production"})=>call("pipeline.execute",input,(d:CreationJournalEventV2)=>({
  reason,validation:{schema_version:1,issues:[{code:"custom",path:["input"]}]},
  failed_command_proposal:{history_tool:"creation.history.read",decision_event_id:mismatch?"wrong":d.event_id,event_sequence:d.sequence}
 }),"failed");
 const list=(path:string,stale=false)=>call("workspace.list",{root_id:"project",path,cursor:null},(d:CreationJournalEventV2)=>({items:[{relative_path:path+"/script",node_id:d.event_id}]}),"succeeded",stale);
 const describe=(id:string,kind?:string)=>call("creation.tools.describe",{tool:{id},...(kind?{pipeline_kind:kind}:{})},{descriptor:{tool:{id},input_schema:{type:"object"}}});
 return {...f,call,reject,list,describe,snapshot:(limit=5)=>f.tracker.snapshot("brief",0,limit)};
}
it.each(["workspace_time_binding_mismatch","workspace_not_authorized","workspace_operation_outcome_unknown"])(
 "stops automatic workspace retries for %s until the user continues",reason=>{
  const f=repairFixture();
  f.call("workspace.read",{}, {reason},"failed");
  expect(f.snapshot()).toMatchObject({blocked:true,reason:"recovery_not_allowed",attempts:0});
  f.accept({type:"control.notice",restart_recovery:true});
  expect(f.snapshot()).toMatchObject({blocked:false});
 });
it.each(["workspace_file_not_found","workspace_operation_timeout"])(
 "keeps bounded workspace correction for %s",reason=>{
  const f=repairFixture();
  f.call("workspace.read",{}, {reason},"failed");
  expect(f.snapshot(1)).toMatchObject({blocked:false});
  f.call("workspace.read",{}, {reason},"failed");
  expect(f.snapshot(1)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
 });
it("allows distinct evidence for a rejected series proposal without clearing it or charging failed retries",()=>{
 const f=repairFixture(),d=f.reject();
 f.describe("creation.history.read");
 f.call("creation.history.read",{event_sequence:d.sequence,offset:0},{event:{sequence:d.sequence,event_id:d.event_id,type:"model.decision",text:"rejected proposal",offset:0}});
 f.describe("pipeline.execute","series-production");
 f.list("project");f.accept({type:"continuation.start"});f.accept({type:"context.compaction.completed"});f.list("project/series");
 expect(f.snapshot()).toMatchObject({attempts:0,blocked:false,failure_sequence:d.sequence+2});
 expect(f.snapshot(0)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
 f.call("pipeline.execute",{kind:"series-production",input:{}},{accepted:true});
 expect(f.snapshot()).toMatchObject({failure_sequence:-1,blocked:false});
});
it("keeps the rejected proposal and earlier read limits when a failed schema lookup is corrected",()=>{
 const f=repairFixture(),d=f.reject();f.list("project");
 f.call("creation.tools.describe",{tool:{id:"pipeline.execute"}},{reason:"pipeline_kind_required"},"failed");
 f.describe("pipeline.execute","series-production");
 expect(f.snapshot(2)).toMatchObject({attempts:1,blocked:false,failure_sequence:d.sequence+2});
 f.list("project");
 expect(f.snapshot(2)).toMatchObject({attempts:2,blocked:true});
});
it("allows deferred read schemas but not writes, mismatched workflows or empty results",()=>{
 const f=repairFixture();f.reject();
 for(const tool of ["workspace.list","workspace.read","workspace.search"])f.describe(tool);
 f.call("workspace.search",{root_id:"project",path:"scripts",query:"script"},{matches:[{relative_path:"script"}]});
 expect(f.snapshot(1)).toMatchObject({attempts:0,blocked:false});
 f.describe("workspace.write");f.describe("pipeline.execute","standard");
 f.call("workspace.read",{root_id:"project",path:"scripts/a",offset:0},{text:"",offset:0});
 expect(f.snapshot(3)).toMatchObject({attempts:3,blocked:true});
});
it("allows one workflow schema when kind was omitted and stops on a denied diagnostic",()=>{
 const f=repairFixture();f.reject("creation_execution_input_invalid",false,{});
 f.describe("pipeline.execute","series-production");
 expect(f.snapshot(1)).toMatchObject({attempts:0,blocked:false});
 f.describe("pipeline.execute","standard");
 expect(f.snapshot(2)).toMatchObject({attempts:1,blocked:false});
 f.call("workspace.read",{root_id:"project",path:"production"},{status:"denied"},"failed");
 expect(f.snapshot()).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
it("does not refund rejected submissions, empty reads, duplicate locations, unrelated or unlinked diagnostic calls",()=>{
 const f=repairFixture(),d=f.reject();
 f.list("a");f.reject();f.list("a");f.list("b",true);
 f.call("workspace.list",{root_id:"project",path:"c"},{items:[]});
 f.call("creation.history.read",{event_sequence:d.sequence,offset:0},{event:{sequence:d.sequence,event_id:d.event_id,text:"other",offset:0}});
 f.call("workspace.read",{root_id:"project",path:"a/file"},{text:"script",offset:0,byte_length:6});
 expect(f.snapshot()).toMatchObject({blocked:true,attempts:5,reason:"recovery_exhausted"});
});
it.each([["creation_execution_input_invalid",true],["provider_failed",false],["PERMISSION_DENIED",false]] as const)("requires a verified preflight rejection before discounting reads (%s)",(reason,mismatch)=>{
 const f=repairFixture();f.reject(reason,mismatch);f.list("a");
 expect(f.snapshot(1)).toMatchObject({attempts:1,blocked:true,reason:reason==="PERMISSION_DENIED"?"recovery_not_allowed":"recovery_exhausted"});
});
it("bounds even unique diagnostic reads across repeated invalid submissions and continuation boundaries",()=>{
 const f=repairFixture();f.reject();
 for(let i=0;i<16;i++){if(i===8){f.accept({type:"continuation.start"});f.reject();}f.list(String(i));}
 expect(f.snapshot(2)).toMatchObject({attempts:1,blocked:false});
 f.list("excess");
 expect(f.snapshot(2)).toMatchObject({attempts:2,blocked:true,reason:"recovery_exhausted"});
});
function successfulCall(f:ReturnType<typeof fixture>,operation:string,tool:string,input:unknown,output:unknown,revision=0){
 const decision=f.accept({type:"model.decision",decision:{type:"command",tool:{id:tool,version:"1.0.0"},input}},revision);
 const action=f.accept({type:"action.intent",decision_event_id:decision.event_id,operation_id:operation},revision);
 f.accept({type:"action.observation",action_event_id:action.event_id,operation_id:operation,status:"succeeded",output},revision);
}
it.each(["explicit_user_model_retry","Correct one received invalid decision"])("ends a recovered model episode at its validated decision before normal asset business: %s",reason=>{
 const f=fixture();f.accept({type:"model.unknown",request_event_id:"old_request",message:"Original response unavailable"});
 f.accept({type:"user.message",text:"Continue the asset task"});f.accept({type:"model.retry",request_event_id:"old_request",reason});
 f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:1,blocked:false});
 const decision=f.accept({type:"model.decision",request_event_id:"recovered_request",decision:{schema_version:2,type:"command",assistant_message:"Publish the verified asset",tool:{id:"assets.register",version:"1.0.0"},input:{}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,failure_sequence:-1,blocked:false});
 const action=f.accept({type:"action.intent",decision_event_id:decision.event_id,operation_id:"published_asset"});
 f.accept({type:"action.observation",action_event_id:action.event_id,operation_id:"published_asset",status:"succeeded",output:{publication:{version:{asset_id:"character",revision:1,digest:"a".repeat(64),scope:{kind:"global"}}}}});
 f.accept({type:"model.request"});successfulCall(f,"verify_publication","assets.query",{query:"character"},{items:[{asset_id:"character",revision:1}]});
 f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,blocked:false});
});
it.each(["stage","revision"] as const)("does not clear a model recovery episode for a decision from another %s",boundary=>{
 const f=fixture();f.accept({type:"model.retry",reason:"Retry received output"});f.accept({type:"model.request"});
 f.accept({type:"model.decision",request_event_id:"different_request",decision:{schema_version:2,type:"reply",assistant_message:"Different work",rolling_summary:""}},boundary==="revision"?1:0,boundary==="stage"?"research":"brief");
 expect(f.tracker.snapshot("brief",0,1)).toMatchObject({attempts:1,blocked:true,reason:"recovery_exhausted"});
});
it.each(["model.unknown","model.failure"] as const)("keeps model recovery exhausted when the retry ends with %s",type=>{
 const f=fixture();f.accept({type:"model.retry",reason:"Retry received output"});f.accept({type:"model.request"});
 f.accept({type,request_event_id:"retry_request",message:"No validated decision"});
 expect(f.tracker.snapshot("brief",0,1)).toMatchObject({attempts:1,blocked:true,reason:"recovery_exhausted"});
});
it("preserves successful repetition protection after a model recovery succeeds",()=>{
 const f=fixture();for(let n=0;n<3;n++)successfulCall(f,`read_${n}`,"assets.query",{query:"same"},{items:[]});
 f.accept({type:"model.retry",reason:"Retry received output"});f.accept({type:"model.request"});
 f.accept({type:"model.decision",request_event_id:"recovered_request",decision:{schema_version:2,type:"reply",assistant_message:"Model recovered",rolling_summary:""}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,reason:"repeated_success_no_progress"});
});
it("pauses alternating successful queries and adoptions of the same exact assets without treating new receipt IDs as progress",()=>{
 const f=fixture(),pip={asset_id:"pip",revision:1,digest:"a".repeat(64),scope:{kind:"global"}},posy={...pip,asset_id:"posy"};
 for(let n=0;n<3;n++){
  successfulCall(f,`query${n}`,"assets.query",{query:"pip and posy"},{items:[{version:pip},{version:posy}]});
  successfulCall(f,`pip${n}`,"assets.adopt",{version:pip},{id:`receipt_pip_${n}`,version:pip,entries:[{entry_id:"media",source_digest:"a".repeat(64)}]});
  successfulCall(f,`posy${n}`,"assets.adopt",{version:posy},{id:`receipt_posy_${n}`,version:posy,entries:[{entry_id:"media",source_digest:"a".repeat(64)}]});
 }
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"repeated_success_no_progress"});
 f.accept({type:"continuation.start"});f.accept({type:"context.compaction.completed"});
 expect(f.tracker.snapshot("brief",0,2).blocked).toBe(true);
});
it("allows new pages and changed observations, and clears successful repetition after a real work revision or fresh human input",()=>{
 const f=fixture();
 for(let n=0;n<8;n++)successfulCall(f,`page${n}`,"assets.query",{cursor:n},{items:[n]});
 expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
 successfulCall(f,"same1","assets.query",{query:"same"},{items:[]});successfulCall(f,"same2","assets.query",{query:"same"},{items:[]});successfulCall(f,"same3","assets.query",{query:"same"},{items:[]});
 expect(f.tracker.snapshot("brief",0,2).blocked).toBe(true);
 expect(f.tracker.snapshot("brief",1,2).blocked).toBe(false);
 f.accept({type:"user.message",text:"Use a different character reference"});expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
});
it("recognizes repeated subject-package adoption when remapped definition refs receive new digests",()=>{
 const f=fixture(),version={asset_id:"character",revision:1,digest:"a".repeat(64),scope:{kind:"global"}};
 for(let n=0;n<3;n++)successfulCall(f,`subject${n}`,"assets.adopt",{version},{id:`receipt_${n}`,version,entries:[{entry_id:"definition",source_digest:"b".repeat(64),transform:"json-remap",target:{id:`resource_${n}`,digest:String(n+1).repeat(64)}}]});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"repeated_success_no_progress"});
});
it("does not pause repeated schema reads interleaved with genuinely new adopted assets",()=>{
 const f=fixture();
 for(let n=0;n<4;n++){
  successfulCall(f,`schema${n}`,"creation.tools.describe",{tool:"assets.adopt"},{descriptor:{input_schema:{type:"object"}}});
  const version={asset_id:`character_${n}`,revision:1,digest:"a".repeat(64),scope:{kind:"global"}};
  successfulCall(f,`newasset${n}`,"assets.adopt",{version},{id:`receipt_${n}`,version,entries:[{entry_id:"media",source_digest:"b".repeat(64),target:{digest:"b".repeat(64)},transform:"identity"}]});
  expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
 }
});
function failure(f:ReturnType<typeof fixture>,id:string,reason="invalid_input",tool="workspace.write"){
 f.accept(command(id,tool));f.accept({type:"action.intent",decision_event_id:`event_${0}`,operation_id:id});f.accept({type:"action.observation",operation_id:id,status:"failed",output:{reason}});
}
it.each(["invalid_input","scope_denied"])("does not clear an existing failed tool episode on a validated model decision: %s",reason=>{
 const f=fixture();failure(f,"failed_tool",reason);f.accept({type:"model.request"});
 f.accept({type:"model.decision",request_event_id:"tool_recovery_request",decision:{schema_version:2,type:"reply",assistant_message:"A valid response alone does not repair the tool",rolling_summary:""}});
 expect(f.tracker.snapshot("brief",0,1)).toMatchObject({attempts:1,blocked:true,reason:reason==="scope_denied"?"recovery_not_allowed":"recovery_exhausted"});
});
it.each([
 ["model","user.message"],["model","control.notice"],["tool","user.message"],["tool","control.notice"],
] as const)("opens a fresh bounded %s recovery episode only for actual user input (%s)",(origin,type)=>{
 const f=fixture();if(origin==="tool")failure(f,"invalid_tool");else f.accept({type:"model.retry",reason:"Correct one received invalid decision"});f.accept({type:"model.request"});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,reason:"recovery_exhausted"});
 f.accept({type:"continuation.start"});f.accept({type:"context.compaction.completed"});expect(f.tracker.snapshot("brief",0,2).blocked).toBe(true);
 f.accept({type,text:"Try again"});expect(f.tracker.snapshot("brief",0,2)).toMatchObject(type==="user.message"?{attempts:0,blocked:false}:{attempts:2,blocked:true});
});
it("bounds the new human recovery episode again and does not reopen it on host notices or resume",()=>{
 const f=fixture();failure(f,"original");f.accept({type:"model.request"});f.accept({type:"model.request"});
 f.accept({type:"continuation.yield",reason:"recovery_exhausted"});f.accept({type:"user.message",text:"重试"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,blocked:false});
 failure(f,"still_invalid");f.accept({type:"model.request"});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,reason:"recovery_exhausted"});
 f.accept({type:"control.notice",text:"Please retry later"});f.accept({type:"continuation.resume"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true});
});
it("starts one bounded episode for a host-marked Continue click while ordinary notices keep the exhausted episode",()=>{
 const f=fixture();failure(f,"failed");f.accept({type:"model.request"});f.accept({type:"model.request"});
 f.accept({type:"control.notice",text:"Continue creation: not marked"});expect(f.tracker.snapshot("brief",0,2).blocked).toBe(true);
 f.accept({type:"control.notice",text:"Continue creation: original manual operation",restart_recovery:true});expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,blocked:false});
});
it("lets an explicit Continue click leave a repeated-success pause without marking any work as complete",()=>{
 const f=fixture();for(let i=0;i<3;i++)successfulCall(f,`read_${i}`,"creation.tools.describe",{tool:"pipeline.execute"},{descriptor:{input_schema:{type:"object"}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"repeated_success_no_progress"});
 f.accept({type:"control.notice",text:"Continue creation",restart_recovery:true});expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
});
it("keeps an exact format correction inside its original logical recovery attempt without granting another attempt",()=>{
 const f=fixture();failure(f,"unavailable","creation_artifact_unavailable","creation.application");f.accept({type:"model.request"});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true});
 f.accept({type:"model.retry",output_repair:{message_event_id:"user",context_digest:"a".repeat(64),trusted_sequence:0,feedback:{schema_version:1,failed_request_event_id:"failed",issues:[{code:"custom",path:["document"]}]}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,format_correction_available:true});
 expect(f.tracker.snapshot("brief",0,0).format_correction_available).toBe(false);
 f.accept({type:"model.request",output_repair_for:"failed"});expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,format_correction_available:false});
 f.accept({type:"model.request"});expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:3,blocked:true,format_correction_available:false});
});
it.each(["notice","request-mismatch","other-lane","denied","repeated-success"] as const)("never uses format correction to bypass %s boundaries",boundary=>{
 const f=fixture();failure(f,"original",boundary==="denied"?"scope_denied":"invalid_input");
 f.accept({type:"model.request"});f.accept({type:"model.request"});
 if(boundary==="repeated-success")for(let i=0;i<3;i++)successfulCall(f,`schema_${i}`,"creation.tools.describe",{tool:"pipeline.execute"},{descriptor:{input_schema:{type:"object"}}});
 f.accept({type:"model.retry",output_repair:{feedback:{failed_request_event_id:"original_request"}}});
 if(boundary==="notice")f.accept({type:"control.notice",text:"Host inputs changed"});
 if(boundary==="request-mismatch")f.accept({type:"model.request",output_repair_for:"different_request"});
 expect(f.tracker.snapshot(boundary==="other-lane"?"research":"brief",0,2).format_correction_available).toBe(false);
 if(boundary==="request-mismatch")expect(f.tracker.snapshot("brief",0,2).attempts).toBe(3);
});
it("recovery limits survive continue and compaction rather than resetting with tool names",()=>{
 const f=fixture();failure(f,"bad");
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,blocked:false});
 f.accept({type:"continuation.resume",reason:"authorized_work_progression"});f.accept({type:"continuation.start"});
 f.accept({type:"model.request"});f.accept({type:"context.compaction.completed"});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,reason:"recovery_exhausted"});
});
it("recovery does not treat schema reads as progress but accepts a committed document revision",()=>{
 const f=fixture();failure(f,"bad");
 f.accept({type:"model.request"});f.accept(command("read","creation.tools.describe"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"read"});f.accept({type:"action.observation",operation_id:"read",status:"succeeded",output:{schema:{type:"object"}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
 f.accept({type:"application.receipt"},1);expect(f.tracker.snapshot("brief",1,1).blocked).toBe(false);
});
it("recovery stops immediately for permission failures or a disabled policy",()=>{
 const f=fixture();failure(f,"denied","workspace_not_authorized");expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
 const other=fixture();failure(other,"bad");expect(other.tracker.snapshot("brief",0,0)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
});
it("automatic recovery recognizes the failed tool succeeding or the work changing",()=>{
 const f=fixture();failure(f,"bad");f.accept({type:"model.request"});f.accept(command("corrected"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"corrected"});f.accept({type:"action.observation",operation_id:"corrected",status:"succeeded",output:{status:"committed"}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(false);
 const changed=fixture();failure(changed,"bad");expect(changed.tracker.snapshot("brief",1,0).blocked).toBe(false);
});
it("recovery never treats unapplied rejection output as successful progress",()=>{
 const f=fixture();failure(f,"bad");f.accept({type:"model.request"});f.accept(command("rejected"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"rejected"});f.accept({type:"action.observation",operation_id:"rejected",status:"succeeded",output:{applied:false,rejection:{reason:"scope_denied"}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
});
it("recovery recognizes a trusted material permission rejection even when the command returned a receipt",()=>{
 const f=fixture();f.accept(command("denied","assets.edit"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});
 f.accept({type:"action.observation",operation_id:"denied",status:"succeeded",output:{saved:false,applied:false,rejection:{code:"scope_denied",reason:"creation_management_global_write_denied"}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
it.each(["settled","not_required"])("counts a %s authored resource as progress even before it is applied to a work",settlement=>{
 const f=fixture();failure(f,"bad","invalid_input","resources.author");f.accept({type:"model.request"});f.accept(command("saved","resources.author"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"saved"});f.accept({type:"action.observation",operation_id:"saved",status:"succeeded",output:{saved:true,applied:false,settlement,receipt:{resource_ref:{kind:"knowledge"}}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(false);
});
it("does not count an unresolved authored save as recovery progress",()=>{
 const f=fixture();failure(f,"bad","invalid_input","resources.author");f.accept({type:"model.request"});f.accept(command("pending","resources.author"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"pending"});f.accept({type:"action.observation",operation_id:"pending",status:"succeeded",output:{saved:true,applied:false,settlement:"pending",receipt:{resource_ref:{kind:"knowledge"}}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
});

it.each(["scope_denied","protected_resource","operation_conflict"])("stops automatic recovery for the formal resource owner error %s",code=>{
 const f=fixture();f.accept(command("denied","resources.knowledge.mutate"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});f.accept({type:"action.observation",operation_id:"denied",status:"failed",output:{status:"error",error:{code,message:"Owner rejected",conflicts:[],default_conflicts:[]}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
it("allows bounded resource revision correction without treating a successful read as repaired work",()=>{
 const f=fixture();f.accept(command("stale","resources.knowledge.mutate"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"stale"});f.accept({type:"action.observation",operation_id:"stale",status:"failed",output:{status:"error",error:{code:"revision_conflict"}}});
 expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
 f.accept({type:"model.request"});f.accept(command("read","resources.get"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"read"});f.accept({type:"action.observation",operation_id:"read",status:"succeeded",output:{status:"ok",value:{revision:1}}});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
});
it("stops recovery when the original workspace receipt denies the write",()=>{
 const f=fixture();f.accept(command("denied","workspace.write"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});f.accept({type:"action.observation",operation_id:"denied",status:"failed",output:{status:"denied"}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});

it("honors the terminal provider receipt when a nested transient error forbids another charge",()=>{
 const f=fixture();
 const decision=f.accept(command("speech","pipeline.execute"));
 const action=f.accept({type:"action.intent",decision_event_id:decision.event_id,operation_id:"original_speech"});
 const evidence={status:"failed",provider_receipt:"original_run",error:{code:"PROVIDER_TRANSIENT",retryable:false}};
 f.accept({type:"action.observation",action_event_id:action.event_id,operation_id:"original_speech",status:"failed",output:evidence});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});

it.each(["quota","permission"])("waits for user action on a confirmed provider %s refusal even with a retryable transport code",category=>{
 const f=fixture(),decision=f.accept(command("episode","pipeline.execute"));
 const action=f.accept({type:"action.intent",decision_event_id:decision.event_id,operation_id:"original_episode"});
 f.accept({type:"action.observation",action_event_id:action.event_id,operation_id:"original_episode",status:"failed",
  output:{status:"failed",error:{code:"PROVIDER_RATE_LIMITED",retryable:true,provider_rejection:{category,http_status:429}}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
