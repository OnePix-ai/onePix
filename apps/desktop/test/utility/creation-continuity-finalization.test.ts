import {expect,it,vi} from "vitest";
import {CreationSessionService,creationStateSchema,creationAssetAnalysisInputSchema,creationCompositionAnalysisSourceSchema,type CreationStateV2,type CreationSessionStore,type CreationOperationV1} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,resourceRefSchema,type ExecutionPolicyV1,type CreationDocumentV2} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopCreationLiveStage} from "../../src/utility/task-session/creation-live-stage.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {assertCreationAdmissionNotCancelled} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-cancellation.js";

const id=`task_session_${"a".repeat(26)}`,now="2026-10-02T00:00:00.000Z",signal=new AbortController().signal;
class Store implements CreationSessionStore{
 state?:CreationStateV2;documents=new Map<number,CreationDocumentV2>();
 async get(){return this.state&&creationStateSchema.parse(this.state);}
 async getDocument(_id:string,revision:number){return structuredClone(this.documents.get(revision));}
 async save(state:CreationStateV2,expected:number|null){if((this.state?.revision??null)!==expected)return false;this.state=creationStateSchema.parse(state);this.documents.set(state.document.revision,structuredClone(state.document));return true;}
}
async function fixture(mode:"direct"|"interactive"="direct",status:"succeeded"|"failed"|"unknown"="succeeded",sourceKind:"composition"|"workspace"="composition",producerKind:"stage"|"direct"="stage",consumedFeedback=false,analysisScope?:"range"|"transition"){
 const store=new Store(),sessions=new CreationSessionService({store,clock:{now:()=>new Date(now)}}),initial=creationFixture(),policy:ExecutionPolicyV1=mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode};
 initial.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"art",kind:"style",shot_ids:["shot_1","shot_2"],invariants:"Cartoon throughout",visual_inputs:[]}]};
 await sessions.create({task_session_id:id,scope:"global",document:initial,execution_policy:policy,resource_catalog_revision:0});
 const output=initial.artifacts.find(row=>row.kind==="video")!.content;if(typeof output==="string")throw Error("fixture");
 const event=(event_id:string,sequence:number,payload:CreationJournalEventV2["payload"],document_revision=0)=>({schema_version:2 as const,task_session_id:id,event_id,sequence,timestamp:now,stage:document_revision?"final" as const:"brief" as const,document_revision,payload});
 const producerDecision=event("producer_decision",0,{type:"model.decision",continuation_id:"original",request_event_id:"request_producer",decision:{schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:{}},assistant_message:"Produce the original film"}}),producerAction=event("producer_action",1,{type:"action.intent",continuation_id:"original",decision_event_id:producerDecision.event_id,operation_id:"producer"});
 const events:CreationJournalEventV2[]=[producerDecision,producerAction],grant={kind:"initialization" as const,operation_id:"initial",identity_digest:hash("initial"),approved_plan_revision:null},budget={max_calls:20,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const stageSource=(decision:CreationJournalEventV2,action:CreationJournalEventV2)=>({kind:"stage" as const,continuation_id:"original",decision_event_id:decision.event_id,decision_digest:hash(decision),action_event_id:action.event_id,action_digest:hash(action),command_input_digest:hash(decision.payload.type==="model.decision"&&decision.payload.decision.type==="command"?decision.payload.decision.input:null),model_digest:hash("model"),execution_policy:policy,authorization:grant});
 const admission=(operation_id:string,task_id:string,document:CreationDocumentV2,request:CreationAdmissionV2["request"],source:CreationAdmissionV2["source"],intent_journal_revision:number):CreationAdmissionV2=>{const value={schema_version:2 as const,operation_id,task_id,task_session_id:id,scope:"global" as const,input_revision:0,document,resource_catalog_revision:0,resources:[],models:[],budget,estimated_cost:{kind:"known" as const,microunits:0},request,source,intent_journal_revision,input_digest:hash(request),identity_digest:"",admitted_at:now};value.identity_digest=hash(creationAdmissionIdentity(value as never));return value as CreationAdmissionV2;};
 const producer=admission("producer",output.task_id,initial,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}},producerKind==="stage"?stageSource(producerDecision,producerAction):{kind:"direct"},2);
 const operation=(owner:CreationAdmissionV2,capability:string,opStatus:"succeeded"|"failed"|"unknown"):CreationOperationV1=>({id:owner.operation_id,stage:owner.document.revision?"final":"brief",document_revision:owner.document.revision,input_revision:0,input_digest:owner.input_digest,capability,resource_versions:owner.document.resource_bindings,estimated_cost:{kind:"known",microunits:0},provider_id:"desktop_pipeline",authorization:{input_revision:0,approved_plan_revision:null,...budget},status:opStatus,created_at:now,updated_at:now,dispatched_at:now,provider_receipt:owner.task_id,outcome:opStatus==="succeeded"?{status:"succeeded",provider_receipt:owner.task_id,artifacts:[output]}:opStatus==="failed"?{status:"failed",error:{code:"PROVIDER_REJECTED",retryable:false}}:{status:"unknown",provider_receipt:owner.task_id}});
 let state=(await store.get())!;state.operations.push(operation(producer,"standard","succeeded"));state.revision++;await store.save(state,0);
 if(consumedFeedback)events.push(event("consumed_feedback",events.length,{type:"user.message",text:"Use the revised lighting in the final film."}));
 const finalDocument={...initial,revision:1};await sessions.adoptCompletedDocument({task_session_id:id,operation_id:"adopt_output",expected_revision:1,pipeline_operation_id:"producer",document:finalDocument,defer_completion:true,adoption_journal_revision:events.length});
 const receipt=resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:output.task_id,digest:hash("receipt")});
 const composition=creationCompositionAnalysisSourceSchema.parse({kind:"composition-publication",artifact:output,proof:{schema_version:1,task_session_id:id,scope:{kind:"global"},work:{id:finalDocument.id,revision:1,digest:hash(finalDocument),render_input_digest:hash(finalDocument)},publication:{kind:"pipeline-run",owner_id:"owner",owner_digest:hash("owner"),parent_operation_id:producer.operation_id,admission_digest:hash(producer),receipt},record:{schema_version:1,task_id:output.task_id,kind:"video",path:"composition/final.mp4",sha256:output.digest,size:10,created_at:now}}});
 const image=initial.artifacts.find(row=>row.kind==="image")!.content;if(typeof image==="string")throw Error("fixture");
 const scope=analysisScope==="range"?{video_frame_range:{start_frame:0,end_frame:10}}:analysisScope==="transition"?{transition_frames:[48]}:{};
 const source=sourceKind==="composition"?composition:{kind:"workspace-adoption" as const,artifact:image,origin:{id:`adoption_${"a".repeat(26)}`,receipt_digest:hash("adoption")}},analysisTask="task_analysis",analysisRef=resourceRefSchema.parse({...receipt,task_id:analysisTask}),input=creationAssetAnalysisInputSchema.parse({schema_version:2,...scope,source,mode:sourceKind==="composition"?"video":"vision",question:"Check continuity",selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"vision"},authorization_digest:hash("scope"),limits:DEFAULT_CREATION_ANALYSIS_LIMITS,deadline:"2026-10-02T00:02:00.000Z"});
 const nextSequence=events.length,analysisDecision=event("analysis_decision",nextSequence,{type:"model.decision",continuation_id:"original",request_event_id:"request_analysis",decision:{schema_version:2,type:"command",tool:{id:"creation.asset.analyze",version:"1.0.0"},input:{schema_version:2,artifact:source.artifact,mode:input.mode,...scope},assistant_message:"Review original output"}},1),analysisAction=event("analysis_action",nextSequence+1,{type:"action.intent",continuation_id:"original",decision_event_id:analysisDecision.event_id,operation_id:"analysis"},1);events.push(analysisDecision,analysisAction);
 const analysis=admission("analysis",analysisTask,finalDocument,{schema_version:1,pipeline_id:"asset.analysis",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))},stageSource(analysisDecision,analysisAction),events.length),analysisOperation=operation(analysis,"asset.analysis",status);state=(await store.get())!;state.operations.push(analysisOperation);state.revision++;await store.save(state,state.revision-1);
 const admissions=new Map([[producer.operation_id,producer],[analysis.operation_id,analysis]]),journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>unknown)=>{for(const row of events)await visit(row);},readHead:async()=>({revision:events.length,event_count:events.length})};
 let publishes=0;const current={status:"current",publication:{output},report:{id:"quality",subject:"video",artifacts:[output],work:{id:finalDocument.id,revision:1,digest:hash(finalDocument),render_input_digest:hash(finalDocument)}}};
 const evidence={schema_version:2,task_id:analysisTask,input_digest:hash(input),mode:input.mode,source:{schema_version:2,source,target:analysisRef,task_session_id:id,work_id:finalDocument.id,role:"analysis-input",byte_count:10,media_type:sourceKind==="composition"?"video/mp4":"image/png",comparisons:[],...(analysisScope?{video_snapshot:true}:{})},text:"Sampled observation",description:"Sampled observation",basis:"model-derived",confidence:"unknown",coverage:{kind:sourceKind==="composition"?"sampled-video":"image",sample_count:1,complete:false},adapter:{id:"fixture",version:"1.0.0"},provider_result_refs:[],diagnostics:[]};
 const entry={sessions,journal,admissions:{get:async(key:string)=>admissions.get(key)},originalAdmission:async(task:string)=>[...admissions.values()].find(row=>row.task_id===task),lookup:async(owner:CreationAdmissionV2)=>(await sessions.get(id))!.operations.find(row=>row.id===owner.operation_id)!.outcome,completedAnalysis:async()=>evidence,dependencies:{root:"/unused",clock:{now:()=>new Date(now)},quality:{current:async()=>current,publishAnalysis:async()=>{publishes++;Object.assign(current.report,{analysis:[{operation_id:analysis.operation_id}]});return current.report;}},events:{read:async()=>[{kind:"pipeline",event:{type:"pipeline.completed",output:{schema_version:2,task_id:analysisTask,result_ref:analysisRef,input_digest:hash(input)}}}]}}};
 const stage=new DesktopCreationLiveStage(entry as never,{} as never,"original");
 vi.spyOn(stage,"authorization").mockImplementation(async()=>{await assertCreationAdmissionNotCancelled(analysis,journal as never);return{source:grant,initial:{analysis_scope:{modes:["video"],selections:{vision:input.selection},snapshot:{id:"original"},limits:DEFAULT_CREATION_ANALYSIS_LIMITS}},grant:{capabilities:["standard","asset.analysis"],...budget}} as never;});
 return{store,sessions,stage,analysis,producer,events,entry,output,publishes:()=>publishes,append:(payload:CreationJournalEventV2["payload"],eventId=`later_${events.length}`)=>events.push(event(eventId,events.length,payload,1)),change:async()=>{const before=(await sessions.get(id))!;await sessions.reviseDocument({task_session_id:id,expected_revision:before.revision,operation_id:"new_work",document:{...before.document,revision:2}});},mutate:async(change:(state:CreationStateV2)=>void)=>{const before=(await store.get())!;change(before);before.revision++;await store.save(before,before.revision-1);}};
}

it("finishes a definite failed video review as unavailable without inventing a semantic verdict",async()=>{
 const h=await fixture("direct","failed");expect(await h.stage.settled("analysis",signal)).toEqual({status:"unavailable"});const state=(await h.sessions.get(id))!;expect(state.session.phase).toBe("completed");expect(state.pending_continuity_analysis).toBeUndefined();expect(h.publishes()).toBe(0);
});
it.each([["direct","range"],["interactive","transition"]] as const)("finishes an exact failed scoped %s video review with %s sampling as unavailable",async(mode,scope)=>{
 const h=await fixture(mode,"failed","composition","stage",false,scope),before=(await h.sessions.get(id))!;
 expect(await h.stage.settled("analysis",signal)).toEqual({status:"unavailable"});
 const state=(await h.sessions.get(id))!;
 expect(state.document).toEqual(before.document);
 expect(state.session.phase).toBe(mode==="direct"?"completed":"awaiting_review");
 expect(state.session.pending_review?.stage).toBe(mode==="direct"?undefined:"final");
 expect(state.pending_continuity_analysis).toBeUndefined();
 expect(h.publishes()).toBe(0);
});
it("keeps successful scoped evidence without treating it as the automatic full continuity review",async()=>{
 const h=await fixture("interactive","succeeded","composition","stage",false,"range");
 expect(await h.stage.project("analysis")).toMatchObject({mode:"video",text:"Sampled observation",result_ref:{task_id:h.analysis.task_id},coverage:{kind:"sampled-video",complete:false}});
 const state=(await h.sessions.get(id))!;
 expect(state.session.phase).toBe("working");
 expect(state.pending_continuity_analysis).toBeDefined();
 expect(h.publishes()).toBe(0);
});
it("does not report unavailable when a failed scoped analysis lost its original authority",async()=>{
 const h=await fixture("direct","failed","composition","stage",false,"range");
 h.append({type:"user.message",text:"Start a different edit now."});
 expect(await h.stage.settled("analysis",signal)).toBeUndefined();
 expect((await h.sessions.get(id))?.pending_continuity_analysis).toBeDefined();
});
it.each(["exact","interrupted_before_notice","forged_notice","new_feedback","cancelled","missing_terminal","busy_owner"] as const)("repairs a yielded scoped continuity failure on detail read with %s proof",async mode=>{
 const h=await fixture("interactive","failed","composition","stage",false,"range"),taskId=h.analysis.task_id;
 const source=h.analysis.source;
 if(source.kind!=="stage")throw Error("expected_stage_fixture");
 const verify=vi.fn(async()=>{}),reconcile=vi.fn(async()=>{throw Error("already reconciled");});
 await h.mutate(state=>{
  const failed=state.operations.find(row=>row.id===h.analysis.operation_id)!;
  if(failed.outcome?.status==="failed")failed.outcome.provider_receipt=taskId;
 });
 const before=(await h.sessions.get(id))!,failed=before.operations.at(-1)!;
 if(failed.outcome?.status!=="failed"||!failed.outcome.error)throw Error("expected_failed_fixture");
 const observed={status:failed.outcome.status,provider_receipt:taskId,error:{code:failed.outcome.error.code,retryable:failed.outcome.error.retryable}};
 h.append({type:"action.observation",continuation_id:source.continuation_id,action_event_id:source.action_event_id,operation_id:failed.id,status:"failed",output:observed});
 h.append({type:"assistant.response",continuation_id:source.continuation_id,decision_event_id:source.decision_event_id,text:"Analysis unavailable",verified_previews:[]});
 h.append({type:"continuation.yield",continuation_id:source.continuation_id,reason:"recovery_not_allowed"});
 if(mode!=="interrupted_before_notice")h.append({type:"control.notice",text:"Creation capability unavailable: recovery_not_allowed"},mode==="forged_notice"?"control_foreign":`control_${hash(`${failed.id}:blocked:recovery_not_allowed`)}`);
 if(mode==="new_feedback")h.append({type:"user.message",text:"Start a different edit now."});
 if(mode==="cancelled")h.append({type:"control.notice",text:"The user cancelled future progression."});
 Object.assign(h.entry.journal,{readHead:async()=>({revision:h.events.length,event_count:h.events.length,continuation:{continuation_id:source.continuation_id,status:"yielded"}})});
 const error={...failed.outcome.error,message:"Pipeline execution failed"};
 const run={status:"failed",task_id:taskId,pipeline_id:"asset.analysis",pipeline_version:"1.0.0",error,origin:{kind:"creation",operation_id:failed.id,task_session_id:id}};
 const entry={...h.entry,controller:{reconcileSubmitted:reconcile},recoveryAdmission:()=>({signal,verify}),dependencies:{...h.entry.dependencies,tasks:{loadRun:async()=>run},events:{read:async()=>mode==="missing_terminal"?[]:[{kind:"pipeline",event:{type:"pipeline.failed",error}}]}}};
 const metadata={task_session_id:id,run_task_ids:[h.producer.task_id,taskId]};
 const service=new CreationTaskSessionService({entry,metadata:{get:async()=>metadata},clock:{now:()=>new Date(now)},ownership:{currentSignal:()=>undefined,withSession:async(_id:string,_signal:AbortSignal,settle:(signal:AbortSignal)=>Promise<unknown>)=>{if(mode==="busy_owner")throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});return settle(signal);}}} as never);
 const repair=service as unknown as {reconcileCompleted(metadata:unknown,state:CreationStateV2,signal:AbortSignal,recoverAbandonedAnalysis:boolean):Promise<boolean>};
 const authorization=vi.spyOn(DesktopCreationLiveStage.prototype,"authorization").mockImplementation(h.stage.authorization);
 try{
  const eventCount=h.events.length,eligible=mode==="exact"||mode==="interrupted_before_notice";
  expect(await repair.reconcileCompleted(metadata,before,signal,true)).toBe(eligible);
  const after=(await h.sessions.get(id))!;
  expect(after.session.pending_review?.stage).toBe(eligible?"final":undefined);
  expect(Boolean(after.pending_continuity_analysis)).toBe(!eligible);
  expect(after.document).toEqual(before.document);
  expect(after.operations).toEqual(before.operations);
  expect(h.events).toHaveLength(eventCount);
  expect(reconcile).not.toHaveBeenCalled();
  expect(h.publishes()).toBe(0);
 }finally{authorization.mockRestore();}
});
it.each(["direct","interactive"] as const)("publishes successful video evidence before restoring the original %s final policy",async mode=>{
 const h=await fixture(mode);await h.stage.project("analysis");const state=(await h.sessions.get(id))!;expect(h.publishes()).toBe(1);expect(state.session.phase).toBe(mode==="direct"?"completed":"awaiting_review");expect(state.session.pending_review?.stage).toBe(mode==="direct"?undefined:"final");expect(state.pending_continuity_analysis).toBeUndefined();
});
it.each(["succeeded","failed"] as const)("keeps unrelated workspace image analysis %s from finalizing the film",async status=>{
 const h=await fixture("direct",status,"workspace");if(status==="succeeded")await h.stage.project("analysis");else await h.stage.settled("analysis",signal);expect((await h.sessions.get(id))!.session.phase).toBe("working");expect((await h.sessions.get(id))!.pending_continuity_analysis).toBeDefined();expect(h.publishes()).toBe(0);
});
it.each(["succeeded","failed"] as const)("does not close changed output after an old %s analysis",async status=>{
 const h=await fixture("direct",status);await h.change();if(status==="succeeded")await h.stage.project("analysis");else await h.stage.settled("analysis",signal);expect((await h.sessions.get(id))!.session).toMatchObject({phase:"working"});expect((await h.sessions.get(id))!.document.revision).toBe(2);expect(h.publishes()).toBe(0);
});
it("leaves an unknown analysis with its original recovery state",async()=>{
 const h=await fixture("direct","unknown");expect(await h.stage.settled("analysis",signal)).toBeUndefined();expect((await h.sessions.get(id))!.session.phase).toBe("working");expect((await h.sessions.get(id))!.pending_continuity_analysis).toBeDefined();
});
it("retains assessment evidence but does not finalize after a newer user message",async()=>{
 const h=await fixture();h.append({type:"user.message",text:"Change the ending before finishing."});await h.stage.project("analysis");expect(h.publishes()).toBe(1);expect((await h.sessions.get(id))!.session.phase).toBe("working");expect((await h.sessions.get(id))!.pending_continuity_analysis).toBeDefined();
});
it.each(["succeeded","failed"] as const)("allows %s analysis of the exact final work after earlier production feedback was consumed",async status=>{
 const h=await fixture("direct",status,"composition","stage",true);if(status==="succeeded")await h.stage.project("analysis");else await h.stage.settled("analysis",signal);expect((await h.sessions.get(id))!.session.phase).toBe("completed");
});
it("does not finalize after fresh cancellation",async()=>{
 const h=await fixture("direct","failed");h.append({type:"control.notice",text:"The user cancelled future progression."});await h.stage.settled("analysis",signal);expect((await h.sessions.get(id))!.session.phase).toBe("working");expect((await h.sessions.get(id))!.pending_continuity_analysis).toBeDefined();
});
it("authenticates a non-stage direct producer when review is unavailable",async()=>{
 const h=await fixture("direct","failed","composition","direct");vi.spyOn(h.stage,"reviewCheck").mockResolvedValue(undefined);expect(await h.stage.settled("producer",signal)).toEqual({status:"unavailable"});expect((await h.sessions.get(id))!.session.phase).toBe("completed");
});
it("does not close a non-stage producer after a user message beyond its original journal boundary",async()=>{
 const h=await fixture("direct","failed","composition","direct");vi.spyOn(h.stage,"reviewCheck").mockResolvedValue(undefined);h.append({type:"user.message",text:"Keep working on a different ending."});await h.stage.settled("producer",signal);expect((await h.sessions.get(id))!.session.phase).toBe("working");
});
it.each(["stage","direct"] as const)("uses the authenticated adoption fence for a %s producer fallback after consumed feedback",async kind=>{
 const h=await fixture("direct","failed","composition",kind,true);vi.spyOn(h.stage,"reviewCheck").mockResolvedValue(undefined);await h.stage.settled("producer",signal);expect((await h.sessions.get(id))!.session.phase).toBe("completed");
});
it("rechecks new intent at the authentic final-review commit boundary",async()=>{
 const h=await fixture(),submit=h.sessions.submitReview.bind(h.sessions);vi.spyOn(h.sessions,"submitReview").mockImplementation(async(input,beforeCommit)=>{h.append({type:"user.message",text:"A correction arrived during finalization."});return submit(input,beforeCommit);});
 await h.stage.project("analysis");expect(h.publishes()).toBe(1);expect((await h.sessions.get(id))!.session.phase).toBe("working");expect((await h.sessions.get(id))!.pending_continuity_analysis).toBeDefined();
});
it("retains the pending work when the original immutable producer can no longer be authenticated",async()=>{
 const h=await fixture();vi.spyOn(h.entry,"originalAdmission").mockResolvedValue(undefined);await h.stage.project("analysis");expect(h.publishes()).toBe(1);expect((await h.sessions.get(id))!.session.phase).toBe("working");
});
