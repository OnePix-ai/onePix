import { expect, it, vi } from "vitest";
import { creationJournalEventSchema, reduceCreationJournal, type CreationJournalEventV2, type CreationJournalHeadV2 } from "@onepix/agent-contracts";
import {artifactRefSchema} from "@onepix/domain";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { finishNativeCreationCompletion } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-native-completion.js";
import { intentDigest } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-intent.js";
import type { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";

function fixture() {
 const id=`task_session_${"n".repeat(26)}`,now="2026-10-26T07:22:22.332Z",run={continuation_id:"original_native"};
 let head:CreationJournalHeadV2|undefined;
 const events:CreationJournalEventV2[]=[];
 const append=async(payload:CreationJournalEventV2["payload"],binding?:CreationJournalEventV2)=>{
  const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`event_${events.length}`,sequence:events.length,timestamp:now,document_revision:binding?.document_revision??1,stage:binding?.stage??"brief",payload});
  head=reduceCreationJournal(head,event);events.push(event);return event;
 };
 const setup=async()=>{
  await append({type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8,active_time_policy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000}});
  const request=await append({type:"model.request",...run,resource_catalog:{schema_version:1,scope:{kind:"global"},system_inventory_digest:"a".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]},resource_context_issues:[],applied_resources:[]});
  const decision=await append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:{topic:"Original"}},assistant_message:"Execute the original video"}});
  const action=await append({type:"action.intent",...run,decision_event_id:decision.event_id,operation_id:"original_operation"});
  await append({type:"execution.time.reserve",...run,call_event_id:action.event_id,kind:"tool",reserved_ms:10000});
  await append({type:"action.observation",...run,action_event_id:action.event_id,operation_id:"original_operation",status:"running",output:{status:"running"}});
  const artifact=artifactRefSchema.parse({schema_version:1 as const,task_id:`task_${"t".repeat(26)}`,id:`art_${"a".repeat(26)}`,kind:"video" as const,digest:"b".repeat(64)});
  const outcome={status:"succeeded" as const,provider_receipt:artifact.task_id,artifacts:[artifact]};
  const admission={task_session_id:id,task_id:artifact.task_id,operation_id:"original_operation",input_digest:"c".repeat(64),source:{kind:"stage",...run,action_event_id:action.event_id,decision_event_id:decision.event_id,action_digest:intentDigest(action),decision_digest:intentDigest(decision),command_input_digest:intentDigest({kind:"standard",input:{topic:"Original"}})}};
  const state={revision:20,session:{task_session_id:id,phase:"completed",current_stage:"final"},document:{...creationFixture(),revision:9},operations:[{id:"original_operation",status:"succeeded",outcome,provider_calls:[{status:"succeeded"}]}]};
  const lookup=vi.fn(async()=>outcome as Awaited<ReturnType<DesktopCreationEntry["lookup"]>>),verify=vi.fn(async()=>true);
  const owner={journal:{readHead:async()=>structuredClone(head),visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{events.forEach(visit);},append:async(event:CreationJournalEventV2,expected:number|null)=>{if(head?.revision!==expected)throw Error("journal_revision_conflict");head=reduceCreationJournal(head,event);events.push(event);return {head,appended:true};}},sessions:{get:async()=>structuredClone(state)},admissions:{get:async()=>admission},originalAdmission:async()=>admission,lookup,verifyOriginalFinalArtifact:verify};
  return {id,now,events,head:()=>head!,append,action,decision,state,admission,outcome,lookup,verify,owner:owner as unknown as Parameters<typeof finishNativeCreationCompletion>[0]};
 };
 return setup();
}
it("finishes only the verified native original without a new model or changing retained charges",async()=>{
 const f=await fixture(),charged=structuredClone(f.head().continuation!.execution_time);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(true);
 const terminal=f.events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")!;
 expect(terminal).toMatchObject({document_revision:1,stage:"brief",payload:{action_event_id:f.action.event_id,operation_id:f.admission.operation_id,output:f.outcome}});
 expect(f.events.find(event=>event.payload.type==="assistant.response")).toMatchObject({document_revision:1,stage:"brief",payload:{decision_event_id:f.decision.event_id,text:"Execute the original video",verified_previews:f.outcome.artifacts}});
 expect(f.events.at(-1)).toMatchObject({payload:{type:"continuation.finish",reason:"completed"}});
 expect(f.head().continuation).toMatchObject({status:"finished",execution_time:charged});
 expect(f.head().continuation!.active_action).toBeUndefined();expect(f.head().continuation!.active_decision).toBeUndefined();
 expect(f.events.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
 expect(f.lookup).toHaveBeenCalledExactlyOnceWith(f.admission);expect(f.verify).toHaveBeenCalledExactlyOnceWith(f.outcome.artifacts[0]);
 const length=f.events.length;expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(false);expect(f.events).toHaveLength(length);
});
it.each(["unknown","provider_unknown","cancelled","review","nested","mismatched_action","mismatched_command","foreign_origin","artifact_unverified","state_race","journal_race","model_unknown","missing_origin"] as const)("preserves original uncertainty or ownership for %s",async kind=>{
 const f=await fixture();
 if(kind==="model_unknown")Object.assign(f.head().continuation!,{active_request:{event_id:"unresolved_model",status:"unknown",document_revision:1,stage:"brief"}});
 if(kind==="missing_origin")f.owner.originalAdmission=async()=>undefined;
 if(kind==="unknown")f.lookup.mockResolvedValue({status:"unknown",provider_receipt:f.admission.task_id});
 if(kind==="provider_unknown")f.state.operations[0]!.provider_calls[0]!.status="unknown";
 if(kind==="cancelled")await f.append({type:"continuation.cancel",continuation_id:"original_native",reason:"user cancelled"});
 if(kind==="review")Object.assign(f.state.session,{pending_review:{id:"review"}});
 if(kind==="nested")Object.assign(f.head().continuation!,{conversation:{conversation_id:"unresolved"}});
 if(kind==="mismatched_action")f.admission.source.action_digest="f".repeat(64);
 if(kind==="mismatched_command")f.admission.source.command_input_digest="f".repeat(64);
 if(kind==="foreign_origin")f.owner.originalAdmission=async()=>({...f.admission,operation_id:"foreign"}) as Awaited<ReturnType<DesktopCreationEntry["originalAdmission"]>>;
 if(kind==="artifact_unverified")f.verify.mockResolvedValue(false);
 if(kind==="state_race")f.lookup.mockImplementation(async()=>{f.state.revision++;return f.outcome;});
 if(kind==="journal_race")f.lookup.mockImplementation(async()=>{await f.append({type:"control.notice",text:"Concurrent explicit feedback"});return f.outcome;});
 const length=f.events.length;await finishNativeCreationCompletion(f.owner,f.id,()=>f.now);
 expect(f.events.slice(length).filter(event=>event.payload.type!=="control.notice")).toEqual([]);
 expect(f.events.some(event=>event.payload.type==="continuation.finish")).toBe(false);
});
it("resumes a partial native acknowledgement without duplicating its original terminal observation",async()=>{
 const f=await fixture();
 await f.append({type:"action.observation",continuation_id:"original_native",action_event_id:f.action.event_id,operation_id:f.admission.operation_id,status:"succeeded",output:f.outcome},f.action);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(true);
 expect(f.events.filter(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")).toHaveLength(1);
 expect(f.events.filter(event=>event.payload.type==="assistant.response")).toHaveLength(1);
 expect(f.head().continuation!.status).toBe("finished");
});

it("finishes a partial native response without another observation or acknowledgement",async()=>{
 const f=await fixture();
 const observation=f.owner.journal.append.bind(f.owner.journal);let calls=0;
 f.owner.journal.append=async(...args)=>{if(++calls===3)throw Error("interrupted_before_finish");return observation(...args);};
 await expect(finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).rejects.toThrow("interrupted_before_finish");
 f.owner.journal.append=observation;
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(true);
 expect(f.events.filter(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")).toHaveLength(1);
 expect(f.events.filter(event=>event.payload.type==="assistant.response")).toHaveLength(1);
 expect(f.head().continuation!.status).toBe("finished");
});

async function abandonedAnalysisFixture(status:"failed"|"succeeded") {
 const f=await fixture();
 if(f.decision.payload.type!=="model.decision"||f.decision.payload.decision.type!=="command")throw Error("fixture_expected_analysis_decision");
 f.decision.payload.decision.tool.id="creation.asset.analyze";
 f.admission.source.decision_digest=intentDigest(f.decision);
 f.state.document.revision=f.action.document_revision;
 f.state.session.phase="working";
 const result={status,provider_receipt:f.admission.task_id,...(status==="failed"?{error:{code:"WORKFLOW_FAILED",retryable:false}}:{artifacts:[]})};
 Object.assign(f.admission,{request:{pipeline_id:"asset.analysis",pipeline_version:"1.0.0"},document:structuredClone(f.state.document)});
 Object.assign(f.state.operations[0]!,{status,outcome:result,capability:"asset.analysis",document_revision:f.action.document_revision,provider_id:"desktop_pipeline",provider_receipt:f.admission.task_id});
 f.lookup.mockResolvedValue(result as Awaited<ReturnType<DesktopCreationEntry["lookup"]>>);
 return {...f,result};
}
it.each(["failed", "succeeded"] as const)("closes the exact abandoned %s analysis without another model request or changing the video work", async status => {
 const f=await abandonedAnalysisFixture(status);
 const before=structuredClone(f.state), charged=structuredClone(f.head().continuation!.execution_time);
 const recovery={operationId:f.admission.operation_id,verify:vi.fn(async()=>{})};
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(false);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now,undefined,recovery)).toBe(true);
 expect(f.events.at(-3)?.payload).toMatchObject({type:"action.observation",status,output:f.result});
 expect(f.events.at(-2)?.payload).toMatchObject({type:"assistant.response",text:status==="failed"?"Asset analysis failed. You can continue with a new message.":"Asset analysis completed.",verified_previews:[]});
 expect(f.events.at(-1)?.payload).toMatchObject({type:"continuation.finish",reason:status==="failed"?"failed":"completed"});
 expect(f.state).toEqual(before);
 expect(f.head().continuation).toMatchObject({status:"finished",execution_time:charged});
 expect(f.events.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now,undefined,recovery)).toBe(false);
 expect(recovery.verify).toHaveBeenCalledTimes(3);
});

it.each(["exact", "previously-settled", "awaiting-review", "superseded-journal", "running", "mismatched-event", "foreign-owner", "live-lease"] as const)("recovers an abandoned analysis on detail read with %s proof",async mode=>{
 const f=await abandonedAnalysisFixture("failed"),op=f.state.operations[0]!;
 Object.assign(f.state,{receipts:[]});
 const settled=mode==="previously-settled"||mode==="awaiting-review";
 Object.assign(op,{dispatched_at:f.now,...(settled?{}:{status:"dispatched",outcome:undefined,provider_receipt:undefined})});
 const review={id:"continuity_review_original",stage:"final",document_revision:f.state.document.revision};
 if(mode==="awaiting-review")Object.assign(f.state.session,{phase:"awaiting_review",pending_review:review});
 if(mode==="superseded-journal")await f.append({type:"user.message",text:"Continue with new feedback"});
 const taskId=f.admission.task_id,error={code:"WORKFLOW_FAILED",message:"Pipeline execution failed",retryable:false};
 const run={task_id:taskId,pipeline_id:"asset.analysis",pipeline_version:"1.0.0",status:mode==="running"?"running":"failed",error,origin:{kind:"creation",task_session_id:f.id,operation_id:mode==="foreign-owner"?"another_operation":op.id}};
 const reconcileSubmitted=vi.fn(async()=>{
  if(op.status!=="failed")f.state.revision++;
  Object.assign(op,{status:"failed",outcome:f.result,provider_receipt:taskId});
  return op;
 });
 const active=new AbortController().signal, verify=vi.fn(async()=>{});
 const withSession=vi.fn(async(_id:string,_signal:AbortSignal,settle:(signal:AbortSignal)=>Promise<boolean>)=>settle(active));
 const entry={...f.owner,controller:{reconcileSubmitted},recoveryAdmission:()=>({signal:active,verify}),dependencies:{tasks:{loadRun:async()=>run},events:{read:async()=>[{kind:"pipeline",event:{type:"pipeline.failed",error:mode==="mismatched-event"?{...error,code:"CONFIG_MISSING"}:error}}]}}};
 const metadata={task_session_id:f.id,run_task_ids:[taskId]};
 const service=new CreationTaskSessionService({entry,metadata:{get:async()=>metadata},clock:{now:()=>new Date(f.now)},ownership:{currentSignal:()=>mode==="live-lease"?active:undefined,withSession}} as never);
 const reconcile=service as unknown as {reconcileCompleted(metadata:unknown,state:unknown,signal:AbortSignal,recoverAbandonedAnalysis:boolean):Promise<boolean>};
 const finished=mode==="exact"||settled,changed=finished||mode==="superseded-journal";
 expect(await reconcile.reconcileCompleted(metadata,f.state,active,true)).toBe(changed);
 expect(reconcileSubmitted).toHaveBeenCalledTimes(changed?1:0);
 expect(f.head().continuation?.status).toBe(finished?"finished":"active");
 expect(f.events.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
 if(mode==="awaiting-review")expect(f.state.session).toMatchObject({phase:"awaiting_review",pending_review:review});
 if(mode==="live-lease")expect(withSession).not.toHaveBeenCalled();
});

async function failedProductionFixture(){
 const f=await fixture(),outcome={status:"failed" as const,provider_receipt:f.admission.task_id,error:{code:"WORKFLOW_FAILED" as const,retryable:false}};
 f.state.session.phase="working";
 Object.assign(f.admission,{request:{pipeline_id:"standard",pipeline_version:"1.0.0"},document:{...f.state.document,revision:f.action.document_revision}});
 Object.assign(f.state.operations[0]!,{status:"failed",outcome,capability:"standard",document_revision:f.action.document_revision,provider_id:"desktop_pipeline",provider_receipt:f.admission.task_id});
 const proof={pipeline_operation_id:f.admission.operation_id,task_id:f.admission.task_id,original_document_revision:f.action.document_revision,phase_id:"original_phase",request_digest:f.admission.input_digest,checkpoint_digest:"d".repeat(64)};
 Object.assign(f.state,{production_phase:{proof,production:{phase_id:proof.phase_id,request_digest:proof.request_digest,checkpoint_digest:proof.checkpoint_digest,document:f.state.document,work:{id:f.state.document.id,revision:f.state.document.revision,digest:intentDigest(f.state.document)}}}});
 f.lookup.mockResolvedValue(outcome);
 return {...f,failedOutcome:outcome};
}
it("closes the exact failed production tail while confirmed work remains working, without modifying history or charges",async()=>{
 const f=await failedProductionFixture(),before=structuredClone(f.state),charged=structuredClone(f.head().continuation!.execution_time);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(true);
 expect(f.events.at(-3)).toMatchObject({document_revision:f.action.document_revision,stage:f.action.stage,payload:{type:"action.observation",status:"failed",output:f.failedOutcome}});
 expect(f.events.at(-2)).toMatchObject({payload:{type:"assistant.response",verified_previews:[]}});
 expect(f.events.at(-1)).toMatchObject({document_revision:f.state.document.revision,stage:"final",payload:{type:"continuation.finish",reason:"failed"}});
 expect(f.state).toEqual(before);expect(f.head().continuation!.execution_time).toEqual(charged);
 expect(f.head().continuation!.active_action).toBeUndefined();expect(f.head().continuation!.status).toBe("finished");
 expect(f.verify).not.toHaveBeenCalled();expect(f.events.filter(e=>e.payload.type==="model.request")).toHaveLength(1);
 const length=f.events.length;expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(false);expect(f.events).toHaveLength(length);
});
it.each(["no-phase","foreign-phase","changed-work","changed-task","changed-seal","retryable-native","native-unknown","provider-unknown","pending-review","cancelled"])("does not close a working failed production without exact terminal evidence: %s",async defect=>{
 const f=await failedProductionFixture(),state=f.state as typeof f.state&{production_phase?:{proof:{pipeline_operation_id:string;task_id:string};production:{request_digest:string;work:{digest:string}}}};
 if(defect==="no-phase")delete state.production_phase;
 if(defect==="foreign-phase")state.production_phase!.proof.pipeline_operation_id="foreign";
 if(defect==="changed-work")state.production_phase!.production.work.digest="e".repeat(64);
 if(defect==="changed-task")state.production_phase!.proof.task_id="foreign";
 if(defect==="changed-seal")state.production_phase!.production.request_digest="e".repeat(64);
 if(defect==="retryable-native"||defect==="native-unknown")f.lookup.mockResolvedValue({status:"unknown",provider_receipt:f.admission.task_id});
 if(defect==="provider-unknown")f.state.operations[0]!.provider_calls[0]!.status="unknown";
 if(defect==="pending-review")Object.assign(f.state.session,{pending_review:{id:"unconfirmed"}});
 if(defect==="cancelled")await f.append({type:"control.notice",text:"The user cancelled future progression."});
 const before=f.events.length;expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(false);expect(f.events).toHaveLength(before);
});

it.each(["absent","retired"] as const)("closes only an unchanged original pre-publication failed tail with %s old phase",async phase=>{
 const f=await failedProductionFixture();f.state.document=structuredClone((f.admission as unknown as {document:typeof f.state.document}).document);
 if(phase==="absent")Reflect.deleteProperty(f.state,"production_phase");else Object.assign(f.state,{production_phase:{proof:{pipeline_operation_id:"old_retired_owner"},sentinel:"keep exact historical pointer"}});
 const before=structuredClone(f.state),charged=structuredClone(f.head().continuation!.execution_time);
 expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(true);expect(f.events.at(-1)?.payload).toMatchObject({type:"continuation.finish",reason:"failed"});expect(f.state).toEqual(before);expect(f.head().continuation!.execution_time).toEqual(charged);expect(f.verify).not.toHaveBeenCalled();
});
it.each(["changed-work","foreign-work","analysis-tool","unknown","provider-dispatched","cancelled"])("refuses an unproven pre-publication failed tail: %s",async defect=>{
 const f=await failedProductionFixture();f.state.document=structuredClone((f.admission as unknown as {document:typeof f.state.document}).document);Reflect.deleteProperty(f.state,"production_phase");
 if(defect==="changed-work")f.state.document.brief.objective="New unconfirmed work";
 if(defect==="foreign-work")f.state.document.id="foreign_work";
 if(defect==="analysis-tool"&&f.decision.payload.type==="model.decision"&&f.decision.payload.decision.type==="command"){f.decision.payload.decision.tool.id="creation.asset.analyze";f.admission.source.decision_digest=intentDigest(f.decision);}
 if(defect==="unknown")f.lookup.mockResolvedValue({status:"unknown",provider_receipt:f.admission.task_id});
 if(defect==="provider-dispatched")f.state.operations[0]!.provider_calls[0]!.status="dispatched";
 if(defect==="cancelled")await f.append({type:"control.notice",text:"The user cancelled future progression."});
 const count=f.events.length;expect(await finishNativeCreationCompletion(f.owner,f.id,()=>f.now)).toBe(false);expect(f.events).toHaveLength(count);
});

async function explicitFailedContinueFixture(){
 const {canonicalCreationValue}=await import("@onepix/application");
 const f=await failedProductionFixture();
 Object.assign(f.state.operations[0]!,{dispatched_at:f.now,input_digest:f.admission.input_digest});
 const review={id:"confirmed_review",stage:"rough_cut",document_revision:f.state.document.revision,artifacts:[],summary:"Current prepared work"};
 Object.assign(f.state.session,{confirmations:[{...review,confirmed_at:f.now}]});Object.assign((f.state as unknown as {production_phase:object}).production_phase,{review});
 await finishNativeCreationCompletion(f.owner,f.id,()=>f.now);
 const request={schema_version:1,task_session_id:f.id,operation_id:`task_session_operation_${"r".repeat(26)}`,expected_revision:f.state.revision,document_revision:f.state.document.revision};
 const event=creationJournalEventSchema.parse({...f.events.at(-1)!,event_id:`control_${intentDigest(request.operation_id)}`,sequence:f.head().event_count,payload:{type:"control.notice",text:`Continue creation: ${canonicalCreationValue(request)}`}});
 await f.owner.journal.append(event,f.head().revision);
 const run={task_id:f.admission.task_id,status:"failed",error:{code:"WORKFLOW_FAILED",retryable:false},origin:{kind:"creation",task_session_id:f.id,operation_id:f.admission.operation_id}};
 const entry={...f.owner,dependencies:{tasks:{loadRun:async()=>run}}};
 return{...f,request,event,run,entry};
}
it("routes a fresh exact Continue after native known failure to a quota-inheriting model successor without native resume",async()=>{
 const {failedCreationContinue}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-failed-continue.js");
 const f=await explicitFailedContinueFixture(),before=structuredClone(f.state),head=structuredClone(f.head());
 const proof=await failedCreationContinue(f.entry as never,f.id,{event_id:f.event.event_id,type:"control.notice",text:f.event.payload.type==="control.notice"?f.event.payload.text:""});
 expect(proof).toMatchObject({head:{revision:head.revision},cursor:{continuation_id:"original_native",model_calls:head.continuation!.model_calls}});
 expect(f.state).toEqual(before);expect(f.head()).toEqual(head);expect(f.lookup).toHaveBeenCalledTimes(2);
});
it.each(["unknown-provider","cancelled","new-user","foreign-control","foreign-source","lookup-unknown","state-race","active-owner","completed"] as const)("does not open an inherited successor without exact terminal Continue authority: %s",async defect=>{
 const {failedCreationContinue}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-failed-continue.js");
 const f=await explicitFailedContinueFixture();
 if(defect==="unknown-provider")f.state.operations[0]!.provider_calls[0]!.status="unknown";
 if(defect==="cancelled")Object.assign(f.state.operations[0]!,{cancel_requested_at:f.now});
 if(defect==="new-user")await f.append({type:"user.message",text:"A different request"});
 if(defect==="foreign-control")await f.append({type:"control.notice",text:"Change execution settings"});
 if(defect==="foreign-source")f.admission.source.action_digest="f".repeat(64);
 if(defect==="lookup-unknown")f.lookup.mockResolvedValue({status:"unknown",provider_receipt:f.admission.task_id});
 if(defect==="state-race")f.lookup.mockImplementation(async()=>{f.state.revision++;return f.failedOutcome;});
 if(defect==="active-owner")f.head().continuation!.status="active";
 if(defect==="completed")f.run.status="completed";
 expect(await failedCreationContinue(f.entry as never,f.id,{event_id:f.event.event_id,type:"control.notice",text:f.event.payload.type==="control.notice"?f.event.payload.text:""})).toBeUndefined();
});
