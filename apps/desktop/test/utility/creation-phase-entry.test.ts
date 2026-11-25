import { expect,it,vi } from "vitest";
import { creationAdmissionIdentity,creationAdmissionSchema } from "@onepix/agent-contracts";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { resourceRefSchema, templateBundleRefSchema, type ResourceRef } from "@onepix/domain";
import { createStandardInput } from "@onepix/application";
import { createLocalProductionFence, createLocalProductionRecovery } from "../../../../packages/node-engine/src/internal/utility/task-session/local-production-recovery.js";

it("exposes original interactive waiting as a running pending action rather than a terminal or unknown result",async()=>{
 const document=creationFixture(),task_id="task_phase",raw=creationAdmissionSchema.parse({schema_version:2,operation_id:"original",task_id,task_session_id:`task_session_${"s".repeat(26)}`,scope:"global",document,input_revision:document.revision,resource_catalog_revision:0,request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}},resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},input_digest:"a".repeat(64),identity_digest:"b".repeat(64),admitted_at:"2026-09-08T00:00:00Z",intent_journal_revision:null});
 const pinned={...raw,input_digest:compositionDigest(raw.request)},admission={...pinned,identity_digest:compositionDigest(creationAdmissionIdentity(pinned))};
 const subject={sessions:{get:async()=>undefined},dependencies:{tasks:{loadRun:async()=>({task_id,status:"awaiting_review",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id}})}},isLocal:()=>false};
 const lookup=DesktopCreationEntry.prototype.lookup as unknown as (this:typeof subject,value:typeof admission)=>Promise<unknown>;
 expect(await lookup.call(subject,admission)).toEqual({status:"running",provider_receipt:task_id});
});

// Entry unit port/order regression only: these hand-built reviews do not establish
// a sealed phase owner, producer/checkpoint provenance or public confirmation receipt.
// The real producer/public creationConfirmReview case remains in creation-live-stage.test.ts.
it("orders exact phase authority port verification before original kernel resume and recovery",async()=>{
 const task_id="task_phase",session_id=`task_session_${"s".repeat(26)}`,document=creationFixture(),digest=compositionDigest(document),request_digest="a".repeat(64),calls:string[]=[];
 const proof={pipeline_operation_id:"original",task_id,phase_id:"phase_original",request_digest,checkpoint_digest:"b".repeat(64),prepared_document_revision:document.revision,prepared_document_digest:digest};
 const state={document,production_phase:{proof,review:{id:"phase_original",stage:"rough_cut",document_revision:document.revision,artifacts:[],summary:"Ready"}},session:{execution_policy:{schema_version:1,mode:"interactive"},confirmations:[] as unknown[],pending_review:undefined},operations:[{id:"original",status:"running",dispatched_at:"2026-10-01T00:00:00Z"}]};
 const admission={task_id,task_session_id:session_id,operation_id:"original",input_digest:request_digest,request:{pipeline_id:"standard",pipeline_version:"1.0.0"},source:{kind:"direct"}};
 const run={task_id,status:"awaiting_review",review:{phase_id:proof.phase_id,stage:"rough_cut",request_digest,checkpoint_digest:proof.checkpoint_digest,work:{id:document.id,revision:document.revision}}};
 let ownerReject=false;
 const verifyResume=vi.fn(async(session:string,current:unknown,signal:AbortSignal)=>{expect(session).toBe(session_id);expect(current).toBe(state);expect(signal).toBeInstanceOf(AbortSignal);signal.throwIfAborted();calls.push("verify");if(ownerReject)throw Error("phase_owner_exact_review_rejected");});
 const start=vi.fn(()=>{throw Error("Unexpected duplicate start");});
 const dependencies={root:"/tmp/onepix-phase-entry-unused",clock:{now:()=>new Date()},tasks:{loadRun:async()=>run},kernel:{resume:async(id:string)=>{expect(id).toBe(task_id);calls.push(id);},startWithAcceptance:start},phaseResume:undefined as ConstructorParameters<typeof DesktopCreationEntry>[0]["phaseResume"]};
 const subject=new DesktopCreationEntry(dependencies as unknown as ConstructorParameters<typeof DesktopCreationEntry>[0]);
 subject.originalAdmission=async()=>admission as Awaited<ReturnType<typeof subject.originalAdmission>>;
 subject.sessions.get=async()=>state as unknown as Awaited<ReturnType<typeof subject.sessions.get>>;
 subject.journal.visit=async()=>{};
 const recover=vi.fn(async(session:string,operation:string)=>{expect(session).toBe(session_id);expect(operation).toBe(admission.operation_id);calls.push("recover");return undefined as unknown as Awaited<ReturnType<typeof subject.controller.recover>>;});
 subject.controller.recover=recover;
 await expect(subject.resume(task_id,session_id)).rejects.toThrow("creation_phase_confirmation_required");expect(calls).toEqual([]);expect(recover).not.toHaveBeenCalled();
 state.session.confirmations.push({...state.production_phase.review,confirmed_at:"2026-10-01T00:00:00Z"});
 await expect(subject.resume(task_id,session_id)).rejects.toThrow("creation_phase_resume_authority_unavailable");expect(calls).toEqual([]);expect(recover).not.toHaveBeenCalled();
 dependencies.phaseResume=verifyResume;
 state.session.confirmations[0]={...state.production_phase.review,document_revision:document.revision+1,confirmed_at:"2026-10-01T00:00:00Z"};
 await expect(subject.resume(task_id,session_id)).rejects.toThrow("creation_phase_confirmation_required");expect(calls).toEqual([]);expect(verifyResume).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled();
 state.session.confirmations[0]={...state.production_phase.review,confirmed_at:"2026-10-01T00:00:00Z"};
 run.review.phase_id="phase_foreign";
 await expect(subject.resume(task_id,session_id)).rejects.toThrow("creation_phase_confirmation_required");expect(calls).toEqual([]);expect(verifyResume).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled();
 run.review.phase_id=proof.phase_id;
 await expect(subject.resume(task_id,`task_session_${"x".repeat(26)}`)).rejects.toThrow("admission_owner_mismatch");expect(calls).toEqual([]);expect(verifyResume).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled();
 ownerReject=true;
 await expect(subject.resume(task_id,session_id)).rejects.toThrow("phase_owner_exact_review_rejected");expect(calls).toEqual(["verify"]);expect(recover).not.toHaveBeenCalled();expect(start).not.toHaveBeenCalled();
 ownerReject=false;calls.length=0;
 await subject.resume(task_id,session_id);expect(calls).toEqual(["verify",task_id,"recover"]);
 expect(verifyResume).toHaveBeenCalledTimes(2);expect(verifyResume).toHaveBeenLastCalledWith(session_id,state,expect.any(AbortSignal));expect(recover).toHaveBeenCalledTimes(1);expect(start).not.toHaveBeenCalled();
 expect(state.operations.map(operation=>operation.id)).toEqual([admission.operation_id]);
 expect(await subject.originalAdmission(task_id)).toEqual(admission);
});

// These are entry port/order checks. The recovery helper independently proves
// the accepted binding, original call, sealed phase, current intent and CAS.
function acceptedRecoveryEntry(status="failed",runStatus="failed"){
 const task_id="task_accepted_video",session_id=`task_session_${"v".repeat(26)}`,order:string[]=[];
 const admission={task_id,task_session_id:session_id,operation_id:"original_video",intent_journal_revision:null,source:{kind:"direct"},request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}}};
 const original={id:admission.operation_id,status,dispatched_at:"2026-10-19T00:00:00Z",cancel_requested_at:undefined as string|undefined,outcome:{status},provider_calls:[{id:"original_video_call",provider_task_id:task_id,capability:"video",status:"unknown",result_ref:undefined as ResourceRef|undefined}]};
 const state={session:{},operations:[original]};
 const run={task_id,status:runStatus,error:{retryable:false},origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:session_id}};
 const start=vi.fn(()=>{throw Error("duplicate_start_forbidden");});
 const resumeOwner=vi.fn(async(_admission:unknown,active:AbortSignal)=>{active.throwIfAborted();order.push("authenticate-original");original.status="running";original.outcome={status:"running"};});
 const dependencies={root:"/tmp/onepix-accepted-entry-unused",clock:{now:()=>new Date()},tasks:{loadRun:async()=>run},providerRecovery:{resumeOwner},kernel:{resume:vi.fn(async()=>{order.push("resume");}),startWithAcceptance:start}};
 const entry=new DesktopCreationEntry(dependencies as unknown as ConstructorParameters<typeof DesktopCreationEntry>[0]);
 entry.originalAdmission=async()=>admission as unknown as Awaited<ReturnType<typeof entry.originalAdmission>>;
 entry.sessions.get=async()=>state as unknown as Awaited<ReturnType<typeof entry.sessions.get>>;
 entry.journal.visit=async()=>{};
 const recover=vi.fn(async()=>{order.push("reconcile");return undefined as unknown as Awaited<ReturnType<typeof entry.controller.recover>>;});entry.controller.recover=recover;
 return {entry,admission,task_id,session_id,state,original,run,dependencies,resumeOwner,start,recover,order};
}
it.each([
 {calls:"empty",runStatus:"failed"},{calls:"text",runStatus:"failed"},
 {calls:"empty",runStatus:"interrupted"},{calls:"text",runStatus:"interrupted"},
])("preserves original stopped $runStatus recovery with $calls provider calls",async({calls,runStatus})=>{
 const h=acceptedRecoveryEntry("unknown",runStatus);
 h.run.error.retryable=true;
 if(calls==="empty")h.original.provider_calls=[];
 else h.original.provider_calls[0]!.capability="text";
 const originalCalls=structuredClone(h.original.provider_calls);
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["resume","reconcile"]);
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
 expect(h.original.provider_calls).toEqual(originalCalls);
});
it.each(["failed","unknown","running","dispatched"])("authenticates an accepted original %s video owner before resuming the same kernel task",async status=>{
 const h=acceptedRecoveryEntry(status),calls=structuredClone(h.original.provider_calls);
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["authenticate-original","resume","reconcile"]);
 expect(h.resumeOwner).toHaveBeenCalledWith(h.admission,expect.any(AbortSignal));
 expect(h.dependencies.kernel.resume).toHaveBeenCalledWith(h.task_id);expect(h.start).not.toHaveBeenCalled();
 expect(h.original.provider_calls).toEqual(calls);expect(h.state.operations.map(operation=>operation.id)).toEqual([h.admission.operation_id]);
});
it.each(["accepted_binding_missing","production_phase_unconsumed_intent","creation_original_cancelled","revision_conflict"])("does not resume when accepted owner recovery rejects %s",async reason=>{
 const h=acceptedRecoveryEntry();h.resumeOwner.mockImplementation(async()=>{throw Error(reason);});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow(reason);
 expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it.each(["unchanged","cancelled","removed"])("rechecks the original owner after recovery rather than trusting a %s transition",async mutation=>{
 const h=acceptedRecoveryEntry();h.resumeOwner.mockImplementation(async()=>{if(mutation==="cancelled"){h.original.status="running";h.original.cancel_requested_at="2026-10-19T00:01:00Z";}if(mutation==="removed")h.state.operations.length=0;});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it.each(["cancelled","succeeded"])("keeps terminal %s owners outside accepted-job recovery",async status=>{
 const h=acceptedRecoveryEntry(status);await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it("rejects another session before authenticating or resuming an accepted original job",async()=>{
 const h=acceptedRecoveryEntry();await expect(h.entry.resume(h.task_id,`task_session_${"x".repeat(26)}`)).rejects.toThrow("admission_owner_mismatch");
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();
});
it.each(["running","completed","cancelled"])("does not reopen a failed owner with a %s kernel run",async runStatus=>{
 const h=acceptedRecoveryEntry("failed",runStatus);await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow();
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});

// Local completion is a different authority from recovering an accepted remote
// job. These checks prove entry ordering only; native proof tests bind retained
// checkpoint/media bytes and forbid provider calls throughout local execution.
function completedProviderEntry(status="failed",runStatus="failed"){
 const h=acceptedRecoveryEntry(status,runStatus);
 const document=creationFixture();document.shots=[];document.artifacts=[];document.timeline.clips=[];
 const admission=Object.assign(h.admission,{document});
 const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"original",model_id:"original"};
 Object.assign(admission.request.input,createStandardInput({schema_version:2,mode:"generate",text:"Original rabbit",n_scenes:1,text_selection:selection,visual:selection,speech:{mode:"direct",selection,voice_id:"original",speed:1},authoring:{schema_version:1,narration:true,visual_kind:"video"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.original",version:"1.0.0",digest:"a".repeat(64)})}));
 Object.assign(h.state.session,{execution_policy:{mode:"direct"}});
 const metadata={kind:"manual"};Object.assign(h.dependencies,{metadata:{get:async()=>metadata}});
 h.original.provider_calls[0]!.status="succeeded";
 h.original.provider_calls[0]!.result_ref=resourceRefSchema.parse({schema_version:1,task_id:h.task_id,id:`res_${"r".repeat(26)}`,digest:"d".repeat(64)});
 const localResumeOwner=vi.fn(async(_admission:unknown,signal:AbortSignal)=>{signal.throwIfAborted();h.order.push("authenticate-local");h.original.status="running";h.original.outcome={status:"running"};});
 Object.assign(h.dependencies,{localProductionRecovery:{resumeOwner:localResumeOwner}});
 return {...h,admission,metadata,localResumeOwner};
}
it("retains automatic manual local recovery for an explicit independent continuity declaration",async()=>{
 const h=completedProviderEntry(),calls=structuredClone(h.original.provider_calls);
 h.admission.document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["authenticate-local","resume","reconcile"]);
 expect(h.localResumeOwner).toHaveBeenCalledWith(h.admission,expect.any(AbortSignal));expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
 expect(h.original.provider_calls).toEqual(calls);
});
it.each(["requirements","visual_pins","voice_pins"] as const)("keeps manual recovery from bypassing actual %s",async kind=>{
 const h=completedProviderEntry(),continuity=h.admission.document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]} as NonNullable<typeof h.admission.document.continuity>;
 if(kind==="requirements")continuity.requirements!.push({id:"shared_look",kind:"style",shot_ids:["planned_shot"],invariants:"Keep the shared watercolor treatment.",visual_inputs:[]});
 if(kind==="visual_pins")continuity.visual_pins.push({id:"hero",kind:"character",artifact:{id:"original_reference",revision:0},locked:true});
 if(kind==="voice_pins")continuity.voice_pins.push({id:"speaker",selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"original",model_id:"original"},voice_id:"retained_voice",speed:1,locked:true});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it.each(["stage","explicit","existing","chat","bgm","effects","shot-source"] as const)("preserves ordinary interrupted resume for unsupported %s work with the real local helper wired",async kind=>{
 const h=completedProviderEntry("running","interrupted");
 if(kind==="stage")Object.assign(h.admission,{source:{kind:"stage"}});
 if(kind==="explicit")Object.assign(h.admission.request.input,{authoring:{...(h.admission.request.input as {authoring:object}).authoring,output:creationFixture().brief.output}});
 if(kind==="existing")h.admission.document.shots=creationFixture().shots;
 if(kind==="chat")h.metadata.kind="chat";
 if(kind==="bgm")Object.assign(h.admission.request.input,{bgm:{mode:"loop",music:resourceRefSchema.parse({schema_version:1,task_id:h.task_id,id:`res_${"m".repeat(26)}`,digest:"e".repeat(64)}),volume:0.2}});
 if(kind==="effects")Object.assign(h.admission.request.input,{authoring:{...(h.admission.request.input as {authoring:object}).authoring,effect_tracks:[{id:"ambient",locked:false,clips:[{id:"rain",source:resourceRefSchema.parse({schema_version:1,task_id:h.task_id,id:`res_${"e".repeat(26)}`,digest:"e".repeat(64)}),start_frame:0,duration_frames:150,source_in_frame:0,gain:1}]}]}});
 if(kind==="shot-source")Object.assign(h.admission.request.input,{authoring:{...(h.admission.request.input as {authoring:object}).authoring,shots:[{id:"shot_0",visual_kind:"video",source:resourceRefSchema.parse({schema_version:1,task_id:h.task_id,id:`res_${"v".repeat(26)}`,digest:"e".repeat(64)})}]}});
 const real=createLocalProductionRecovery({entry:()=>h.entry,production:{verifyCompletedProduction:async()=>{throw Error("unsupported_local_proof_called");}},fence:createLocalProductionFence(),artifacts:{list:async()=>[],get:async()=>undefined,put:async()=>{throw Error("unsupported_local_marker_called");}}}),local=vi.spyOn(real,"resumeOwner");
 Object.assign(h.dependencies,{localProductionRecovery:real});
 await h.entry.resume(h.task_id,h.session_id);
 expect(local).not.toHaveBeenCalled();expect(h.resumeOwner).not.toHaveBeenCalled();
 expect(h.order).toEqual(["resume","reconcile"]);expect(h.start).not.toHaveBeenCalled();
});
it.each(["failed","unknown"])("does not reopen unsupported %s completed-provider owners",async status=>{
 const h=completedProviderEntry(status,"interrupted");Object.assign(h.admission,{source:{kind:"stage"}});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();
});
it.each(["failed","unknown","running","dispatched"])("authenticates the completed-provider %s owner before resuming local post-production",async status=>{
 const h=completedProviderEntry(status),calls=structuredClone(h.original.provider_calls);
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["authenticate-local","resume","reconcile"]);
 expect(h.localResumeOwner).toHaveBeenCalledWith(h.admission,expect.any(AbortSignal));
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
 expect(h.dependencies.kernel.resume).toHaveBeenCalledWith(h.task_id);
 expect(h.original.provider_calls).toEqual(calls);expect(h.state.operations).toHaveLength(1);
});
it.each([
 ["approved_plan","produce_assets","post_production","failed"],
 ["stage","post_production","finalize","interrupted"],
] as const)("resumes the exact %s short-drama local tail after %s",async(source,completed_stage,next_stage,status)=>{
 const h=completedProviderEntry("failed",status);
 Object.assign(h.admission,{source:{kind:source},request:{schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:{}}});
 Object.assign(h.run,{pipeline_id:"short-drama",pipeline_version:"1.0.0"});
 const checkpoint={task_id:h.task_id,pipeline_id:"short-drama",completed_stage,next_stage};
 const approved=vi.fn(async()=>{h.order.push("approved-resume");});
 Object.assign(h.dependencies,{checkpoints:{load:async()=>checkpoint},approved:{resume:approved}});
 const calls=structuredClone(h.original.provider_calls);
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["authenticate-local",source==="approved_plan"?"approved-resume":"resume","reconcile"]);
 expect(h.localResumeOwner).toHaveBeenCalledExactlyOnceWith(h.admission,expect.any(AbortSignal));
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
 expect(h.original.provider_calls).toEqual(calls);
});
it("does not turn a stopped short-drama generation checkpoint into local post-production",async()=>{
 const h=completedProviderEntry();
 Object.assign(h.admission,{source:{kind:"stage"},request:{schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:{}}});
 Object.assign(h.run,{pipeline_id:"short-drama",pipeline_version:"1.0.0"});
 Object.assign(h.dependencies,{checkpoints:{load:async()=>({task_id:h.task_id,pipeline_id:"short-drama",completed_stage:"prepare_production",next_stage:"produce_assets"})}});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();
});
it.each(["failed","running"])("requires a trusted local proof port for completed-provider %s owners",async status=>{
 const h=completedProviderEntry(status);Object.assign(h.dependencies,{localProductionRecovery:undefined});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_local_production_recovery_unavailable");
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();
});
it.each(["local_checkpoint_changed","local_source_bytes_changed","local_intent_changed","revision_conflict"])("keeps local proof rejection %s before every resume effect",async reason=>{
 const h=completedProviderEntry();h.localResumeOwner.mockImplementation(async()=>{throw Error(reason);});
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow(reason);
 expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it.each(["unchanged","cancelled","removed","foreign_run","running_run"])("rechecks original local owner and stopped run after a %s proof transition",async mutation=>{
 const h=completedProviderEntry();h.localResumeOwner.mockImplementation(async()=>{
  if(mutation!=="unchanged")h.original.status="running";
  if(mutation==="cancelled")h.original.cancel_requested_at="2026-10-19T00:01:00Z";
  if(mutation==="removed")h.state.operations.length=0;
  if(mutation==="foreign_run")h.run.origin.operation_id="foreign";
  if(mutation==="running_run")h.run.status="running";
 });
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow(/^creation_original_(operation|run)_not_resumable$/);
 expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();expect(h.recover).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
});
it.each(["cancelled","succeeded"])("keeps terminal %s owners outside completed-provider recovery",async status=>{
 const h=completedProviderEntry(status);await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("creation_original_operation_not_resumable");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.resumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();
});
it("rejects another session before authenticating retained local production",async()=>{
 const h=completedProviderEntry();await expect(h.entry.resume(h.task_id,`task_session_${"x".repeat(26)}`)).rejects.toThrow("admission_owner_mismatch");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();
});
it.each(["failed","interrupted"])("joins an already rejected worker before authenticating its durable %s local recovery",async runStatus=>{
 const h=completedProviderEntry("failed",runStatus),completion=Promise.reject(Error("original_worker_failed"));
 const local=vi.spyOn(h.entry as unknown as {isLocal(admission:unknown):boolean},"isLocal").mockReturnValue(true);
 const initialStart=vi.fn(()=>({accepted:Promise.resolve(),completion}));
 Object.assign(h.dependencies.kernel,{startWithAcceptance:initialStart});
 const loadRun=vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(h.run);h.dependencies.tasks.loadRun=loadRun;
 await h.entry.controller.dependencies.kernel.submit(h.admission as unknown as Parameters<typeof h.entry.controller.dependencies.kernel.submit>[0]);
 local.mockRestore();initialStart.mockClear();
 await h.entry.resume(h.task_id,h.session_id);
 expect(h.order).toEqual(["authenticate-local","resume","reconcile"]);expect(initialStart).not.toHaveBeenCalled();
 expect(h.resumeOwner).not.toHaveBeenCalled();
});
it("retains an in-memory worker error when its durable run has not stopped",async()=>{
 const h=completedProviderEntry("running","running"),completion=Promise.reject(Error("unsettled_worker_failure"));
 const local=vi.spyOn(h.entry as unknown as {isLocal(admission:unknown):boolean},"isLocal").mockReturnValue(true);
 Object.assign(h.dependencies.kernel,{startWithAcceptance:vi.fn(()=>({accepted:Promise.resolve(),completion}))});
 h.dependencies.tasks.loadRun=vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(h.run);
 await h.entry.controller.dependencies.kernel.submit(h.admission as unknown as Parameters<typeof h.entry.controller.dependencies.kernel.submit>[0]);local.mockRestore();
 await expect(h.entry.resume(h.task_id,h.session_id)).rejects.toThrow("unsettled_worker_failure");
 expect(h.localResumeOwner).not.toHaveBeenCalled();expect(h.dependencies.kernel.resume).not.toHaveBeenCalled();
});
