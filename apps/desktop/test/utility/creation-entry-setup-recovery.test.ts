import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {z} from "zod";
import {canonicalCreationValue,shortDramaPipelineInputSchema} from "@onepix/application";
import {agentGoalRequestSchema,agentPlanBundleSchema,agentSessionSchema,defaultCreationLocalToolPolicy} from "@onepix/agent-contracts";
import {pipelineCheckpointSchema,pipelineRequestSchema,resourceRefSchema,videoCreationDocumentSchema,type PipelineCheckpointV1,type TaskRunV1} from "@onepix/domain";
import {FileAgentSessionStore,FileTaskSessionStore} from "@onepix/persistence";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";
import {createShortDramaDefinition} from "@onepix/pipelines";
import {DesktopCreationEntry,type DesktopCreationEntryDependencies} from "../../src/utility/task-session/creation-entry.js";
import {DesktopCreationPlanEntry,approvedTaskId} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-plan-entry.js";
import {productionFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";

const roots:string[]=[],now="2026-11-08T00:00:00.000Z",clock={now:()=>new Date(now)},signal=()=>new AbortController().signal;
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});

const speechSelection={profile_id:"provider_profile_01jv0000000000000000000000",provider_id:"volcengine-ark",model_id:"speech-original"};
const speechAdapter={id:"ark-speech",version:"1.0.0"};
function speechProfile(){return{profile_id:speechSelection.profile_id,provider_id:speechSelection.provider_id,adapter:speechAdapter,alias:"Speech",display_name:"Speech",enabled:true,config:{},credential_kind:"bearer" as const,credential_ref:"credential_01jv0000000000000000000000",endpoint:{kind:"https" as const,origin:"https://speech.example",proxy:null},limits:{concurrency:1,connect_timeout_ms:100,first_byte_timeout_ms:100,idle_timeout_ms:100,max_attempts:1,retry_base_delay_ms:1,retry_max_delay_ms:1,total_timeout_ms:1000},models:[{adapter:speechAdapter,provider_id:speechSelection.provider_id,model_id:speechSelection.model_id,version:"1",verified:true,capabilities:["speech" as const],input_modalities:["text" as const],output_modalities:["audio" as const],parameter_schema:{}}],result_origins:[],template_id:"speech-original",template_version:1};}
async function fixture(withSpeech=false){
 const root=await mkdtemp(join(tmpdir(),"onepix-setup-recovery-"));roots.push(root);
 const sessions=new FileAgentSessionStore(root),metadata=new FileTaskSessionStore(root),runs=new Map<string,TaskRunV1>(),snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:withSpeech?[speechProfile()]:[],defaults:{},agent_defaults:{}}),pins:unknown[]=[],resume=vi.fn(async(task:string)=>{runs.set(task,{...runs.get(task)!,status:"running"});}),accepted=vi.fn(async()=>{}),verifyInput=vi.fn(async()=>{throw Error("No produced media to verify at setup");});let starts=0;
 const document=videoCreationDocumentSchema.parse({...productionFixture().document,revision:2}),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());input.work={id:document.id,revision:document.revision,digest:hash(document)};
 const budget={max_approval_points:0,max_cost_microunits:0,max_time_ms:300000,max_tool_calls:8},bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"b".repeat(64),context_digest:"c".repeat(64),model_digest:"d".repeat(64),prompt_digest:"e".repeat(64),registry_digest:"f".repeat(64),skill_set_digest:"a".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],skill:{id:"short-drama",version:"1.0.0"},execution_request:{kind:"short-drama",input},plan:{schema_version:1,pipeline:{id:"short-drama",version:"1.0.0"},budget,capability_requirements:["short-drama"],constraints:{},approval_points:[],max_steps:1,estimates:{approval_points:0,cost_microunits:0,time_ms:1,tool_calls:0},steps:[{id:"produce",version:"1.0.0",stage:"setup_environment",description:"Produce the approved film",tools:[]}],target_artifacts:[{kind:"video",path:"agent/film.mp4"}]}}),taskId=approvedTaskId(bundle.bundle_digest);
 let checkpoint:PipelineCheckpointV1|undefined;
 const dependencies:DesktopCreationEntryDependencies={root,clock,metadata,
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Approved film",output_policy:"global",created_at:now,updated_at:now})},
  tasks:{loadRun:async task=>runs.get(task),loadMetadata:async()=>undefined},checkpoints:{load:async()=>checkpoint},inputs:{verify:verifyInput},
  artifacts:{list:async()=>[],get:async()=>undefined},savedSnapshots:{loadForTask:async()=>snapshot},
  snapshots:{retainForTasks:async(ids,scope,options)=>{pins.push({ids,scope,options});return{snapshot,activate:async()=>{},release:async()=>{}};}},
  kernel:{cancel:async()=>{},resume,startWithAcceptance:(task_id,request,options)=>{starts++;runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:now,updated_at:now,provider_invocation_scope:options!.provider_invocation_scope!,origin:options!.origin!});return{accepted:Promise.resolve(),completion:Promise.resolve()};}},
 };
 const entry=new DesktopCreationEntry(dependencies),workspace=(await dependencies.workspaces.load(taskId))!,id=await entry.bind(taskId,workspace);
 await entry.controller.create({operation_id:"initialize",task_session_id:id,kind:"agent",display_title:"Approved film",output_policy:"global",scope:"global",document:{...document,revision:0},execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null},resource_catalog_revision:0,resources:[],models:[],local_tool_policy:defaultCreationLocalToolPolicy,budget:{max_calls:8,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}}});
 for(const revision of [1,2])await entry.sessions.reviseDocument({task_session_id:id,expected_revision:(await entry.sessions.get(id))!.revision,operation_id:`author_revision_${revision}`,document:{...document,revision}});
 const goal=agentGoalRequestSchema.parse({schema_version:1,goal:"Create the approved film",budget,desired_artifact_kinds:["video"],preferred_pipeline:{id:"short-drama",version:"1.0.0"},capability_requirements:["short-drama"],constraints:{},context_scopes:[],prompt_version:"1.0.0",skill_set_version:"1.0.0"}),reviewed=agentSessionSchema.parse({schema_version:1,agent_session_id:bundle.agent_session_id,goal_request:goal,bundle,revision:0,status:"awaiting_approval",created_at:now,updated_at:now});await sessions.save(reviewed,null);
 const owner=new DesktopCreationPlanEntry({entry,sessions,revalidate:async current=>current.bundle!,workspace:{bindBeforeStart:async()=>{}},delegate:{start:async(request,options)=>{const task=approvedTaskId(options.idempotency_key),started=entry.startApprovedKernel(task,pipelineRequestSchema.parse({schema_version:1,pipeline_id:request.kind,pipeline_version:"1.0.0",input:request.input}),{provider_invocation_scope:"agent-interactive"});await started.accepted;await started.completion;return{pipeline_task_id:task};}},batch:{lookup:async()=>undefined,cancel:async()=>undefined}});
 await owner.approve({schema_version:1,decision:"approved",agent_session_id:bundle.agent_session_id,approval_id:"original_approval",budget,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,plan_id:bundle.plan_id});
 const admission=(await entry.originalAdmission(taskId))!;
 const context=await createShortDramaDefinition({provider_snapshot:{provider_snapshot_id:snapshot.snapshot_id,provider_snapshot_sha256:snapshot.snapshot_id.slice("provider_snapshot_".length)}}).createContext(input,{taskId} as never);
 checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:taskId,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:null,next_stage:"setup_environment",context:z.record(z.string(),z.json()).parse(context),external_task_refs:{},original_request:admission.request,request_sha256:admission.input_digest,updated_at:now});
 runs.set(taskId,{...runs.get(taskId)!,status:"failed",error:{code:"WORKFLOW_FAILED",message:"Local setup rejected",retryable:false}});await entry.controller.recover(id,admission.operation_id);
 expect((await entry.sessions.get(id))!.operations.at(-1)).toMatchObject({status:"failed",provider_receipt:taskId});
 return{root,entry,id,taskId,admission,sessions,snapshot,pins,resume,accepted,verifyInput,dependencies,runs,starts:()=>starts,checkpoint:()=>checkpoint!,setCheckpoint:(value:PipelineCheckpointV1)=>{checkpoint=value;}};
}

it.each(["exact","unknown","forged","drift"] as const)("resumes prepared assets only with proven local-unsent speech (%s)",async mode=>{
 const f=await fixture(true),records=new Map<string,Uint8Array>(),resources={putJson:async(task_id:string,value:unknown)=>{const digest=hash(value),id=`res_${digest.slice(0,26)}`;records.set(id,new TextEncoder().encode(canonicalCreationValue(value)));return resourceRefSchema.parse({schema_version:1,task_id,id,digest});},resolve:async(ref:import("@onepix/domain").ResourceRef,_active:AbortSignal)=>{const bytes=records.get(ref.id);if(!bytes)throw Error("missing fixture receipt");return{bytes};}},correlation_id=`correlation_${"s".repeat(26)}`;
 const result=await resources.putJson(f.taskId,{original:"image-result"}),request_digest="d".repeat(64),call_id=`provider_${hash({task_id:f.taskId,capability:"speech",correlation_id}).slice(0,48)}`;
 const refusal=await resources.putJson(f.taskId,{schema_version:1,kind:"creation-provider-local-failure",call_id,request_digest,provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,
  rejection:{schema_version:1,kind:mode==="forged"?"remote-rejection":"native-provider-preflight-rejection",disposition:"local-unsent",capability:"speech",adapter:speechAdapter,...speechSelection,correlation_id,phase:"configure",code:"CONFIG_INVALID",retryable:false,reason:"http-target-policy",request_digest:mode==="drift"?"e".repeat(64):request_digest,task_id:f.taskId}});
 f.dependencies.inputs={verify:async ref=>{await resources.resolve(ref,signal());},resolve:async(ref,active)=>resources.resolve(ref,active)};
 const state=(await f.entry.sessions.get(f.id))!,revision=state.revision,operation=state.operations.at(-1)!;
 operation.provider_calls=[{id:"original_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"succeeded",result_ref:result,created_at:now,updated_at:now},
  {id:call_id,provider_task_id:f.taskId,capability:"speech",request_digest,provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:mode==="unknown"?"unknown":"failed",result_ref:refusal,created_at:now,updated_at:now}];
 operation.outcome={status:"failed",error:{code:"PROVIDER_REJECTED",retryable:false}};state.revision++;await f.entry.sessions.store.save(state,revision);
 f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,error:{code:"PROVIDER_REJECTED",message:"Local preflight",retryable:false}});
 f.setCheckpoint({...f.checkpoint(),completed_stage:"prepare_assets",next_stage:"synthesize_dialogue",context:{...f.checkpoint().context,screenplay:result,assets:result}});
 const before=(await f.entry.sessions.get(f.id))!,checkpoint=structuredClone(f.checkpoint()),resumed=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 if(mode==="exact"){expect(resumed).toBe(true);expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);const after=(await f.entry.sessions.get(f.id))!;expect(after.operations.at(-1)!.provider_calls).toEqual(before.operations.at(-1)!.provider_calls);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.document).toEqual(before.document);expect(f.checkpoint()).toEqual(checkpoint);expect(f.starts()).toBe(1);}
 else{expect(resumed).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);}
});

it("resumes the same approved native setup checkpoint without provider effects or replacement authority",async()=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!,originalCheckpoint=structuredClone(f.checkpoint());
 expect(await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted)).toBe(true);
 expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);expect(f.accepted).toHaveBeenCalledOnce();expect(f.starts()).toBe(1);expect(f.verifyInput).not.toHaveBeenCalled();
 const after=(await f.entry.sessions.get(f.id))!;
 expect(after.document).toEqual(before.document);expect(after.session.execution_policy).toEqual(before.session.execution_policy);expect(after.parent_allowance).toEqual(before.parent_allowance);
 expect(after.operations.at(-1)?.authorization).toEqual(before.operations.at(-1)?.authorization);expect(after.operations.at(-1)?.provider_calls).toBeUndefined();expect(f.checkpoint()).toEqual(originalCheckpoint);expect(await f.entry.originalAdmission(f.taskId)).toEqual(f.admission);
 expect(f.pins.at(-1)).toEqual({ids:[f.taskId],scope:"agent-interactive",options:{recoverySnapshot:f.snapshot}});
});

it.each(["cancel","provider-call","context","approval","missing-verifier"] as const)("leaves the original failed setup untouched across %s",async defect=>{
 const f=await fixture();
 if(defect==="cancel")await f.entry.cancel(f.taskId);
 if(defect==="context")f.setCheckpoint({...f.checkpoint(),context:{...f.checkpoint().context,verified:true}});
 if(defect==="approval"){const current=(await f.sessions.get(f.admission.source.kind==="approved_plan"?f.admission.source.bundle.agent_session_id:""))!;await f.sessions.save({...current,revision:current.revision+1,approval_id:"different_approval"},current.revision);}
 if(defect==="missing-verifier")delete f.dependencies.approved!.verifyResume;
 if(defect==="provider-call"){
  const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;state.operations.at(-1)!.provider_calls=[{id:"uncertain_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];state.revision++;await f.entry.sessions.store.save(state,revision);
 }
 const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it("rejects every recorded provider outcome at the original setup checkpoint",async()=>{
 const f=await fixture();
 for(const status of ["dispatched","failed","unknown","succeeded"] as const){
  const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
  state.operations.at(-1)!.provider_calls=[{id:"original_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status,created_at:now,updated_at:now,...(status==="succeeded"?{result_ref:resourceRefSchema.parse({schema_version:1,task_id:f.taskId,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)})}:{})}];state.revision++;await f.entry.sessions.store.save(state,revision);
  const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
  expect(result,status).not.toBe(true);expect(f.resume,status).not.toHaveBeenCalled();expect(f.accepted,status).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id),status).toEqual(before);
 }
});

it("rejects a same-task provider receipt retained under another stopped operation",async()=>{
 const f=await fixture(),state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
 state.operations.unshift({...structuredClone(state.operations.at(-1)!),id:"another_stopped_operation",provider_calls:[{id:"other_owner_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}]});state.revision++;await f.entry.sessions.store.save(state,revision);
 const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it.each(["missing","changed"] as const)("rejects a %s original snapshot before reopening setup",async defect=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!;
 f.dependencies.savedSnapshots!.loadForTask=async()=>defect==="missing"?undefined:{...f.snapshot,revision:f.snapshot.revision+1};
 const result=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it("requires the exact original run and pristine native checkpoint rather than a setup label",async()=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!,baseRun=structuredClone(f.runs.get(f.taskId)!),baseCheckpoint=structuredClone(f.checkpoint());
 for(const defect of ["task","origin-session","origin-operation","run-version","checkpoint-task","checkpoint-pipeline","checkpoint-version","request-digest","original-request","stage","external-reference","context-task","context-input","context-snapshot","produced-result","prepared-style","unknown-context-field"]){
  const run=structuredClone(baseRun),checkpoint=structuredClone(baseCheckpoint);
  if(defect==="task")run.task_id="task_foreign";
  if(defect==="origin-session"&&run.origin?.kind==="creation")run.origin.task_session_id=`task_session_${"b".repeat(26)}`;
  if(defect==="origin-operation"&&run.origin?.kind==="creation")run.origin.operation_id="foreign_operation";
  if(defect==="run-version")run.pipeline_version="9.0.0";
  if(defect==="checkpoint-task")checkpoint.task_id="task_foreign";
  if(defect==="checkpoint-pipeline")checkpoint.pipeline_id="standard";
  if(defect==="checkpoint-version")checkpoint.pipeline_version="9.0.0";
  if(defect==="request-digest")checkpoint.request_sha256="e".repeat(64);
  if(defect==="original-request")checkpoint.original_request={...checkpoint.original_request!,input:{different:true}};
  if(defect==="stage"){checkpoint.completed_stage="setup_environment";checkpoint.next_stage="plan_storyboards";}
  if(defect==="external-reference")checkpoint.external_task_refs={image:"accepted_external"};
  if(defect==="context-task")checkpoint.context.task_id="task_foreign";
  if(defect==="context-input"){const input=shortDramaPipelineInputSchema.parse(checkpoint.context.input);input.work.id="foreign_work";checkpoint.context.input=z.record(z.string(),z.json()).parse(input);}
  if(defect==="context-snapshot")checkpoint.context.provider_snapshot={provider_snapshot_id:f.snapshot.snapshot_id,provider_snapshot_sha256:"e".repeat(64)};
  if(defect==="produced-result")checkpoint.context.screenplay={schema_version:1,task_id:f.taskId,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)};
  if(defect==="prepared-style")checkpoint.context.prepared_style={};
  if(defect==="unknown-context-field")checkpoint.context.unrecognized_result=true;
  f.runs.set(f.taskId,run);f.setCheckpoint(checkpoint);
  const result=await f.entry.resumePreparedDrama(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
  expect(result,defect).not.toBe(true);expect(f.resume,defect).not.toHaveBeenCalled();expect(f.accepted,defect).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id),defect).toEqual(before);
 }
});

it.each(["checkpoint","run","revision","provider-call","approval","snapshot","cancel","signal"] as const)("rechecks %s after setup recovery preflight before committing",async defect=>{
 const f=await fixture(),active=new AbortController(),approved=f.dependencies.approved!,verify=approved.verifyResume!;let checks=0;
 vi.spyOn(approved,"verifyResume").mockImplementation(async original=>{
  await verify(original);
  if(++checks!==1)return;
  if(defect==="checkpoint")f.setCheckpoint({...f.checkpoint(),updated_at:"2026-11-08T00:00:01.000Z"});
  if(defect==="run")f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,updated_at:"2026-11-08T00:00:01.000Z"});
  if(defect==="revision"||defect==="provider-call"){
   const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
   if(defect==="provider-call")state.operations.at(-1)!.provider_calls=[{id:"concurrent_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];
   state.revision++;await f.entry.sessions.store.save(state,revision);
  }
  if(defect==="approval"){if(f.admission.source.kind!=="approved_plan")throw Error("approval");const current=(await f.sessions.get(f.admission.source.bundle.agent_session_id))!;await f.sessions.save({...current,revision:current.revision+1,approval_id:"concurrent_approval"},current.revision);}
  if(defect==="snapshot")f.dependencies.savedSnapshots!.loadForTask=async()=>undefined;
  if(defect==="cancel")await f.entry.cancel(f.taskId);
  if(defect==="signal")active.abort(Error("explicit stop"));
 });
 const result=await f.entry.resumePreparedDrama(f.id,f.taskId,active.signal,f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect((await f.entry.sessions.get(f.id))!.operations.at(-1)?.status).not.toBe("running");
});
