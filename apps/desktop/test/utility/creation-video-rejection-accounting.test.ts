import {expect,it,vi} from 'vitest';
import {CreationOperationService} from '@onepix/application';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {videoGenerationRequestSchema,ProviderOperationError,type ModelDescriptor,type SafeProviderProfileV4} from '@onepix/model-ports';
import {canonicalProviderJson,createArkAgentPlanBindings,createProfileFromTemplate,SeedanceVideoAdapter,createProviderConfigSnapshot,createDirectMediaModelBinding,createDirectMediaProtocolBinding,DashScopeVideoAdapter,ProviderConcurrencyRegistry,tokenPlanVideoParameterValidator} from '@onepix/provider-adapters';
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore} from '@onepix/persistence';
import {pipelineRequestSchema,taskEventRecordSchema} from '@onepix/domain';
import {CreationTaskSessionService} from '../../src/utility/task-session/creation-service.js';
import {createCreationProviderAccounting} from '../../src/utility/task-session/creation-provider-accounting.js';
import {DesktopCreationEntry} from '../../src/utility/task-session/creation-entry.js';
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from '../../../../tests/support/configuration-cleanup-native-evidence.js';
const clock={now:()=>new Date('2026-10-26T00:00:00Z')};
async function fixture(root:string,contradictory=false,ark=false){
 const taskId='task_submit_rejection_accounting',tasksRoot=join(root,'tasks'),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
 const adapterIdentity={id:'aliyun-token-plan',version:'1.0.0'},profileId='provider_profile_01jv0000000000000000000000',modelId='happyhorse-1.1-t2v',parameters=tokenPlanVideoParameterValidator(modelId);
 const model:ModelDescriptor={adapter:adapterIdentity,capabilities:['video'],input_modalities:['text'],output_modalities:['video'],model_id:modelId,provider_id:'aliyun-token-plan',version:'2026-08-23',verified:true,parameter_schema:parameters.parameters.parameter_schema};
 const tokenProfile:SafeProviderProfileV4={adapter:adapterIdentity,alias:'Token Plan',config:{},credential_kind:'bearer',credential_ref:'credential_01jv0000000000000000000000',display_name:'Token Plan',enabled:true,endpoint:{kind:'https',origin:'https://token-plan.cn-beijing.maas.aliyuncs.com',proxy:null},limits:{concurrency:1,connect_timeout_ms:100,first_byte_timeout_ms:100,idle_timeout_ms:100,max_attempts:1,retry_base_delay_ms:1,retry_max_delay_ms:1,total_timeout_ms:1000},models:[model],profile_id:profileId,provider_id:'aliyun-token-plan',result_origins:['https://dashscope-result.oss-cn-hangzhou.aliyuncs.com'],template_id:'aliyun-token-plan-personal',template_version:1};
 const arkTemplate=ark?createProfileFromTemplate({template_id:'volcengine-agent-plan',profile_id:profileId,alias:'Ark'}):undefined;
 const profile=arkTemplate?{...arkTemplate,credential_ref:tokenProfile.credential_ref!,enabled:true,limits:{...arkTemplate.limits,max_attempts:1}}:tokenProfile;
 const selection={profile_id:profileId,provider_id:profile.provider_id,model_id:ark?'doubao-seedance-2.5':modelId},snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[profile],defaults:{video:selection},agent_defaults:{}}),at=clock.now().toISOString();
 await workspaces.create({schema_version:1,task_id:taskId,display_title:'Original video',output_policy:'global',created_at:at,updated_at:at});
 const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:'running' as const,origin:options?.origin,provider_invocation_scope:'direct' as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:'global'}});})();return{accepted,completion:accepted};}}});
 await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:'standard',pipeline_version:'1.0.0',input:{selection,visual:selection}}));
 let requests=0,now=0;const semaphoreClock={now:()=>now,setTimeout:(callback:()=>void,delay:number)=>setTimeout(callback,delay),clearTimeout:(handle:unknown)=>clearTimeout(handle as ReturnType<typeof setTimeout>)};
 const forbidden=async():Promise<never>=>{throw Error('No accepted task, media, or network effect');};
 const http={request:async()=>{requests++;return{status:400,headers:{},body:new TextEncoder().encode(JSON.stringify({code:'InvalidParameter',message:'sk-private-response https://private.example/prompt',request_id:'private-id',...(contradictory?{output:{task_id:'unconfirmed-provider-task',task_status:'PENDING'}}:{})}))};}};
 const binding=createDirectMediaModelBinding({model,parameters:parameters.parameters,profile_id:profileId,protocol:createDirectMediaProtocolBinding({adapter:adapterIdentity,capability:'video',input_roles:parameters.input_roles,model_id:modelId,model_version:model.version,operation:'token-plan-video',output_policy:'dashscope-managed',protocol:'token-plan-video-text',provider_id:tokenProfile.provider_id,submission:'async-task',supports_cancel:true,version:'1.0.0'})});
 const dependencies={clock:semaphoreClock,concurrency:new ProviderConcurrencyRegistry(semaphoreClock),control:http,media:http,materializer:{materialize:forbidden},observe_failure:forbidden,poll_interval_ms:1,resources:{resolve:forbidden},sleeper:{sleep:async(ms:number)=>{now+=ms;}},snapshot,store:{bind:forbidden,require:forbidden,transition:forbidden,complete:forbidden}};
 const adapter=ark?new SeedanceVideoAdapter(profile,profile.models.find(row=>row.model_id===selection.model_id)!,createArkAgentPlanBindings(arkTemplate!).find(row=>row.protocol.model_id===selection.model_id)!,{...dependencies,media:{request:async()=>{requests++;return{status:429,headers:{},body:new TextEncoder().encode(JSON.stringify({error:{code:"QuotaExceeded.AgentPlanQuotaExceeded",message:"private"}}))};}}}):new DashScopeVideoAdapter(profile,model,binding,dependencies);
 const request=videoGenerationRequestSchema.parse({task_id:taskId,correlation_id:`correlation_${'a'.repeat(26)}`,selection,prompt:'private prompt',parameters:{},inputs:[],width:720,height:1280});
 const input={capability:'video',snapshot,request},admission=(await entry.originalAdmission(taskId))!;
 const state=()=>entry.sessions.get(admission.task_session_id);
 return{entry,resources,adapter,request,input,admission,state,tasks,metadata,requests:()=>requests};
}

it("replays completed shots and redispatches only the exact Ark refusal under the original allowance",async()=>{
 const evidence=await installCleanupNativeEvidence("ark-rate-limited-video-replay");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path,false,true), accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources});
  const first={...f.input,request:{...f.request,correlation_id:`correlation_${"b".repeat(26)}`}};
  const completed=vi.fn(async()=>({shot:1})), next=vi.fn(async()=>({shot:2}));
  await accounting.run(first,signal,completed);
  await expect(accounting.run(f.input,signal,()=>f.adapter.generate(f.request,signal))).rejects.toMatchObject({failure:{code:"RATE_LIMITED"}});
  const calls=(await f.state())!.operations[0]!.provider_calls!, refusal=calls[1]!;
  expect(calls.map(call=>call.status)).toEqual(["succeeded","failed"]);
  const receipt=JSON.parse(new TextDecoder().decode((await f.resources.resolve(refusal.result_ref!,signal)).bytes));
  expect(receipt).toMatchObject({kind:"creation-provider-submit-failure",call_id:refusal.id,rejection:{kind:"ark-video-submit-rejection",http_status:429,limit_reason:"plan_quota"}});
  expect(JSON.stringify(receipt)).not.toContain("private");
  await expect(accounting.run(first,signal,completed)).resolves.toEqual({shot:1});
  await expect(accounting.run(f.input,signal,next)).resolves.toEqual({shot:2});
  await expect(accounting.run(f.input,signal,next)).resolves.toEqual({shot:2});
  expect(completed).toHaveBeenCalledOnce();expect(next).toHaveBeenCalledOnce();expect(f.requests()).toBe(1);
  expect((await f.state())!.operations[0]!.provider_calls!.map(call=>call.status)).toEqual(["succeeded","succeeded"]);
 },{deadline_ms:90000});
},110000);

it("settles a retained terminal video refusal when reopening the original task without resubmitting it", async () => {
 const evidence=await installCleanupNativeEvidence("video-terminal-refusal-reopen");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path),{admission,entry,input,metadata,request,tasks}=f;
  await expect(createCreationProviderAccounting({entry:()=>entry,resources:f.resources}).run(input,signal,async()=>{
   throw Error("Video request outcome was not recorded");
  })).rejects.toThrow("Video request outcome was not recorded");
  const run=(await tasks.loadRun(request.task_id))!;
  const error={code:"PROVIDER_REJECTED",message:"Video provider rejected the task (reason: content policy)",retryable:false} as const;
  await tasks.saveRun({...run,status:"failed",error});
  await entry.controller.recover(admission.task_session_id,admission.operation_id);
  const before=(await f.state())!;
  const call=before.operations[0]!.provider_calls![0]!;
  expect(call.status).toBe("unknown");
  const {task_id,selection}=request, timestamp=clock.now().toISOString();
  const body={adapter_id:selection.provider_id,adapter_version:"1.0.0",binding_digest:"b".repeat(64),
   code:"UPSTREAM_REJECTED",event_type:"direct-media.safe-failure",failure_class:"content_policy",
   model_id:selection.model_id,phase:"poll",provider_id:selection.provider_id,retryable:false,schema_version:1};
  const digest=createHash("sha256").update("onepix-direct-media-safe-failure-v1\0").update(canonicalProviderJson({body,task_id})).digest("hex");
  const records=[
   {kind:"pipeline",event:{type:"stage.started",stage:"produce_assets"}},
   {kind:"trace",event:{name:"direct-media.safe-failure",attributes:{...body,observation_digest:digest}}},
   {kind:"pipeline",event:{type:"pipeline.failed",error}},
  ].map((record,journal_sequence)=>taskEventRecordSchema.parse({...record,journal_sequence,schema_version:1,task_id,
   event:{...record.event,schema_version:1,sequence:journal_sequence,timestamp}}));
  const invalid=taskEventRecordSchema.parse({...records[1],event:{...records[1]!.event,attributes:{...body,observation_digest:"c".repeat(64)}}});
  let journal=[records[0]!,invalid,records[2]!];
  const loadForTask=vi.fn(async()=>{throw Error("Original runtime snapshot is no longer usable");});
  const reopened=new DesktopCreationEntry({...entry.dependencies,events:{read:async()=>journal},savedSnapshots:{loadForTask}});
  const noPlanning=vi.fn(async()=>{throw Error("Reopening must not plan or submit");});
  const service=new CreationTaskSessionService({entry:reopened,metadata,clock,planner:{
   get:async()=>undefined,plan:noPlanning,recoverGenerate:noPlanning,approve:noPlanning,cancel:noPlanning,reject:noPlanning,
  }});
  const get={schema_version:1,task_session_id:admission.task_session_id} as const;
  await service.get(get,signal);
  expect((await f.state())!.operations[0]!.provider_calls).toEqual([call]);
  journal=records;
  const detail=await service.get(get,signal);
  expect(detail.last_outcome).toBe("failed");
  expect(detail.creation_intent_blocked).toBeUndefined();
  const settled=(await f.state())!;
  expect(settled.operations[0]!.provider_calls).toEqual([{...call,status:"failed"}]);
  expect(settled.parent_allowance).toEqual(before.parent_allowance);
  await service.get(get,signal);
  expect((await f.state())!.revision).toBe(settled.revision);
  expect(f.requests()).toBe(0);
  expect(loadForTask).not.toHaveBeenCalled();
  expect(noPlanning).not.toHaveBeenCalled();
 },{deadline_ms:90000});
},110000);
it('persists an exact received submit rejection before settling failed and never resubmits the charged call',async()=>{
 const evidence=await installCleanupNativeEvidence('video-submit-rejection-accounting');
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources});
  const before=(await f.state())!,error=await accounting.run(f.input,signal,()=>f.adapter.generate(f.request,signal)).catch(error=>error);
  expect(error).toBeInstanceOf(ProviderOperationError);expect(error.failure.phase).toBe('submit');expect(f.requests()).toBe(1);
  const after=(await f.state())!,call=after.operations[0]!.provider_calls![0]!;
  expect(call.status).toBe('failed');expect(call.result_ref).toBeDefined();expect(call.actual_cost_microunits).toBeUndefined();expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.provider_calls).toHaveLength(1);
  const receipt=JSON.parse(new TextDecoder().decode((await f.resources.resolve(call.result_ref!,signal)).bytes));
  expect(receipt).toMatchObject({schema_version:1,kind:'creation-provider-submit-failure',call_id:call.id,request_digest:call.request_digest,provider_task_id:f.request.task_id,provider_snapshot_digest:call.provider_snapshot_digest,rejection:{http_status:400,failure_class:'invalid_request',task_id:f.request.task_id,profile_id:f.request.selection.profile_id,provider_id:f.request.selection.provider_id,model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id}});
  expect(JSON.stringify(receipt)).not.toMatch(/private|prompt|https:|message|stack/);
  await expect(createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources}).run(f.input,signal,()=>f.adapter.generate(f.request,signal))).rejects.toThrow();expect(f.requests()).toBe(1);expect((await f.state())!.operations[0]!.provider_calls).toEqual(after.operations[0]!.provider_calls);
 },{deadline_ms:90000});
},110000);


it.each(["forged","timeout","foreign","mutated","accepted-body","receipt-write","settlement-write"] as const)("keeps %s failure uncertain with the same charge and original error",async kind=>{
 const evidence=await installCleanupNativeEvidence(`video-submit-uncertain-${kind}`);
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path,kind==="accepted-body"),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources}),before=(await f.state())!;
  const original=new ProviderOperationError({adapter:{id:"aliyun-token-plan",version:"1.0.0"},code:kind==="timeout"?"TIMEOUT":"UPSTREAM_REJECTED",phase:"submit",retryable:kind==="timeout",detail:"DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:invalid_request",provider_id:f.request.selection.provider_id,model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id});
  const write=kind==="receipt-write"?vi.spyOn(f.resources,"putJson").mockRejectedValue(Error("private receipt writer failure")):undefined;
  const settle=kind==="settlement-write"?vi.spyOn(CreationOperationService.prototype,"settleProviderCall").mockRejectedValueOnce(Error("private settlement failure")):undefined;
  try{
   const dispatch=()=>{if(kind==="mutated")f.request.prompt="mutated private prompt";return kind==="forged"||kind==="timeout"?Promise.reject(original):f.adapter.generate(kind==="foreign"?{...f.request,prompt:"different private prompt"}:f.request,signal);};
   const error=await accounting.run(f.input,signal,dispatch).catch(error=>error);
   expect(error).toBeInstanceOf(ProviderOperationError);if(kind==="forged"||kind==="timeout")expect(error).toBe(original);
   const after=(await f.state())!,call=after.operations[0]!.provider_calls![0]!;
   expect(call.status).toBe("unknown");expect(call.result_ref).toBeUndefined();expect(call.actual_cost_microunits).toBeUndefined();expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.provider_calls).toHaveLength(1);expect(JSON.stringify(call)).not.toContain("private");
   const requests=f.requests();const repeated=accounting.run(f.input,signal,()=>f.adapter.generate(f.request,signal));if(kind==="mutated")await expect(repeated).rejects.toThrow();else await expect(repeated).rejects.toThrow("creation_provider_outcome_unknown");expect(f.requests()).toBe(requests);expect((await f.state())!.operations[0]!.provider_calls).toEqual(after.operations[0]!.provider_calls);
  }finally{write?.mockRestore();settle?.mockRestore();}
 },{deadline_ms:90000});
},110000);

it("never uses a new submit rejection to settle an already accepted video observation as failed",async()=>{
 const evidence=await installCleanupNativeEvidence("video-accepted-uncertain-rejection");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path);let recoveries=0,dispatches=0;
  const accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,recovery:{prepareCall:async()=>({binding_digest:"e".repeat(64),execute:async active=>{recoveries++;return f.adapter.generate(f.request,active);},close(){}})}});
  await expect(accounting.run(f.input,signal,async()=>{dispatches++;throw Error("Original accepted response unknown");})).rejects.toThrow("Original accepted response unknown");
  const before=(await f.state())!,original=before.operations[0]!.provider_calls![0]!;
  await expect(accounting.run(f.input,signal,async()=>{dispatches++;throw Error("No duplicate dispatch");})).rejects.toBeInstanceOf(ProviderOperationError);
  const after=(await f.state())!;expect(after.operations[0]!.provider_calls).toEqual([original]);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(dispatches).toBe(1);expect(recoveries).toBe(1);expect(f.requests()).toBe(1);
 },{deadline_ms:90000});
},110000);
