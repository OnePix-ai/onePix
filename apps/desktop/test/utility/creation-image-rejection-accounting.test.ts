import {expect,it,vi} from 'vitest';
import {CreationOperationService} from '@onepix/application';
import {canonicalCreationValue} from '@onepix/application';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {imageGenerationRequestSchema,ProviderOperationError,type ModelDescriptor,type SafeProviderProfileV4} from '@onepix/model-ports';
import {createProviderConfigSnapshot,createDirectMediaModelBinding,createDirectMediaProtocolBinding,DashScopeImageAdapter,SeedreamImageAdapter,ProviderConcurrencyRegistry,tokenPlanImageParameterValidator} from '@onepix/provider-adapters';
import {agentPlanImageParameterValidator} from '../../../../packages/provider-adapters/src/ark-agent-plan/image-contracts.js';
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore} from '@onepix/persistence';
import {pipelineRequestSchema} from '@onepix/domain';
import {createCreationProviderAccounting} from '../../src/utility/task-session/creation-provider-accounting.js';
import {DesktopCreationEntry} from '../../src/utility/task-session/creation-entry.js';
import {mapProviderFailure} from '../../src/utility/standard/content-service.js';
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from '../../../../tests/support/configuration-cleanup-native-evidence.js';
const clock={now:()=>new Date('2026-10-26T00:00:00Z')};
const localHash=(value:unknown)=>createHash('sha256').update(canonicalCreationValue(value)).digest('hex');
async function fixture(root:string,ark?:{status:number;body:unknown;failure?:ProviderOperationError}){
 const taskId='task_image_rejection_accounting',tasksRoot=join(root,'tasks'),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
 const providerId=ark?'volcengine-agent-plan':'aliyun-token-plan',adapterIdentity={id:providerId,version:'1.0.0'},profileId='provider_profile_01jv0000000000000000000000',modelId=ark?'doubao-seedream-5-0-pro':'wan2.7-image',parameters=ark?agentPlanImageParameterValidator:tokenPlanImageParameterValidator(modelId);
 const model:ModelDescriptor={adapter:adapterIdentity,capabilities:['image'],input_modalities:['text','image'],output_modalities:['image'],model_id:modelId,provider_id:providerId,version:ark?'2026-10-27':'2026-08-23',verified:true,parameter_schema:parameters.parameter_schema};
 const profile:SafeProviderProfileV4={adapter:adapterIdentity,alias:'Image',config:ark?{base_path:'/api/plan/v3'}:{},credential_kind:'bearer',credential_ref:'credential_01jv0000000000000000000000',display_name:'Image',enabled:true,endpoint:{kind:'https',origin:ark?'https://ark.cn-beijing.volces.com':'https://token-plan.cn-beijing.maas.aliyuncs.com',proxy:null},limits:{concurrency:1,connect_timeout_ms:100,first_byte_timeout_ms:100,idle_timeout_ms:100,max_attempts:1,retry_base_delay_ms:1,retry_max_delay_ms:1,total_timeout_ms:1000},models:[model],profile_id:profileId,provider_id:providerId,result_origins:ark?[]:['https://dashscope-result.oss-cn-hangzhou.aliyuncs.com'],template_id:ark?'volcengine-agent-plan':'aliyun-token-plan-personal',template_version:1};
 const selection={profile_id:profileId,provider_id:profile.provider_id,model_id:modelId},snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[profile],defaults:{image:selection},agent_defaults:{}}),at=clock.now().toISOString();
 await workspaces.create({schema_version:1,task_id:taskId,display_title:'Original image',output_policy:'global',created_at:at,updated_at:at});
 const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:'running' as const,origin:options?.origin,provider_invocation_scope:'direct' as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:'global'}});})();return{accepted,completion:accepted};}}});
 await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:'standard',pipeline_version:'1.0.0',input:{selection}}));
 const semaphoreClock = { now: () => 0, setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
 const forbidden = async (): Promise<never> => { throw Error("Unexpected external or storage effect"); };
 const http = vi.fn(async () => {
  if (!ark) return forbidden();
  if (ark.failure) throw ark.failure;
  return {status:ark.status,headers:{authorization:'Bearer private-header'},body:new TextEncoder().encode(typeof ark.body==='string'?ark.body:JSON.stringify(ark.body))};
 });
 const binding = createDirectMediaModelBinding({
  model, parameters, profile_id: profileId,
  protocol: createDirectMediaProtocolBinding({
   adapter: adapterIdentity, capability: "image", input_roles: ["reference_image"], model_id: modelId,
   model_version: model.version, operation: ark?"ark-image":"token-plan-image", output_policy: ark?"base64-only":"dashscope-managed",
   protocol: ark?"ark-agent-plan-image-v3-sync":"token-plan-wan-image-sync", provider_id: profile.provider_id,
   submission: "synchronous", supports_cancel: false, version: "1.0.0",
  }),
 });
 const adapter = ark?new SeedreamImageAdapter(profile,model,binding,{
  clock:semaphoreClock,concurrency:new ProviderConcurrencyRegistry(semaphoreClock),media:{request:http},
  materializer:{materialize:forbidden},resources:{resolve:forbidden},snapshot_id:snapshot.snapshot_id,
 }):new DashScopeImageAdapter(profile, model, binding, {
  clock: semaphoreClock, concurrency: new ProviderConcurrencyRegistry(semaphoreClock),
  control: { request: http }, media: { request: http }, materializer: { materialize: forbidden },
  observe_failure: forbidden, poll_interval_ms: 1, resources: { resolve: forbidden },
  sleeper: { sleep: forbidden }, snapshot,
  store: { bind: forbidden, require: forbidden, transition: forbidden, complete: forbidden },
 });
 const request = imageGenerationRequestSchema.parse({
  task_id: taskId, correlation_id: "correlation_" + "a".repeat(26), selection,
  prompt: ark?"private image prompt":"private" + "x".repeat(5001), parameters: {}, inputs: [], width: 1024, height: 1024,
 });
 const input = { capability: "image", snapshot, request };
 const admission = (await entry.originalAdmission(taskId))!;
 return { entry, resources, adapter, request, input, state: () => entry.sessions.get(admission.task_session_id), http };
}

it.each(["exact", "forged", "foreign", "receipt-write", "settlement-write"] as const)(
 "settles only the durably proven local image refusal (%s) without replaying or refunding the call",
 async mode => {
  const evidence = await installCleanupNativeEvidence(`image-local-refusal-${mode}`);
  await runCleanupOwnerOperation(evidence, async signal => {
   const f = await fixture(evidence.path);
   const accounting = createCreationProviderAccounting({ entry: () => f.entry, resources: f.resources });
   const before = (await f.state())!;
   const receiptWrite = mode === "receipt-write" ? vi.spyOn(f.resources, "putJson").mockRejectedValueOnce(Error("receipt unavailable")) : undefined;
   const settlement = mode === "settlement-write" ? vi.spyOn(CreationOperationService.prototype, "settleProviderCall").mockRejectedValueOnce(Error("settlement unavailable")) : undefined;
   const forged = new ProviderOperationError({
    adapter: { id: "aliyun-token-plan", version: "1.0.0" }, provider_id: f.request.selection.provider_id,
    model_id: f.request.selection.model_id, correlation_id: f.request.correlation_id,
    code: "CONFIG_INVALID", phase: "configure", retryable: false, detail: "Image operation failed",
   });
   const dispatch = vi.fn(async () => {
    if (mode === "forged") throw forged;
    return f.adapter.generate(mode === "foreign" ? { ...f.request, prompt: f.request.prompt + "x" } : f.request, signal);
   });
   try {
    const error = await accounting.run(f.input, signal, dispatch).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderOperationError);
    if (mode === "forged") expect(error).toBe(forged);
    expect(f.http).not.toHaveBeenCalled();
    const after = (await f.state())!, calls = after.operations[0]!.provider_calls!;
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.actual_cost_microunits).toBeUndefined();
    expect(after.parent_allowance).toEqual(before.parent_allowance);
    if (mode === "exact") {
     expect(call.status).toBe("failed");
     const receipt = JSON.parse(new TextDecoder().decode((await f.resources.resolve(call.result_ref!, signal)).bytes));
     expect(receipt).toMatchObject({
      schema_version: 1, kind: "creation-provider-local-failure", call_id: call.id, request_digest: call.request_digest,
      provider_task_id: f.request.task_id, provider_snapshot_digest: call.provider_snapshot_digest,
      rejection: { schema_version: 1, kind: "dashscope-image-local-rejection", code: "CONFIG_INVALID", phase: "configure",
       retryable: false, request_digest: call.request_digest, task_id: f.request.task_id, profile_id: f.request.selection.profile_id,
       model_id: f.request.selection.model_id, provider_id: f.request.selection.provider_id, correlation_id: f.request.correlation_id },
     });
     expect(JSON.stringify(receipt)).not.toMatch(/private|prompt|https:|message|stack/);
    } else {
     expect(call.status).toBe("unknown");
     expect(call.result_ref).toBeUndefined();
    }
    await expect(accounting.run(f.input, signal, dispatch)).rejects.toThrow(mode==="exact"?"creation_provider_local_unsent_unproven":"creation_provider_outcome_unknown");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((await f.state())!.operations[0]!.provider_calls).toEqual(calls);
   } finally {
    receiptWrite?.mockRestore();
    settlement?.mockRestore();
   }
  }, { deadline_ms: 90000 });
 }, 110000,
);

it.each(["exact","policy","quota","forged","foreign","mutated","accepted-task","accepted-image","malformed","duplicate","oversized","timeout","upstream","request-timeout","conflict","receipt-write","settlement-write"] as const)(
 "settles only a durable original Ark HTTP refusal (%s) without replaying its image call",
 async mode => {
  const evidence=await installCleanupNativeEvidence(`ark-image-refusal-${mode}`);
  await runCleanupOwnerOperation(evidence,async signal=>{
   const status=mode==="quota"?429:mode==="upstream"?503:mode==="request-timeout"?408:mode==="conflict"?409:400;
   const body=mode==="accepted-task"?{error:{code:"InvalidParameter"},output:{task_id:"private-task"}}:
    mode==="accepted-image"?{error:{code:"InvalidParameter"},data:[{b64_json:"private-image"}]}:
    mode==="malformed"?"not JSON":mode==="duplicate"?'{"error":{"code":"InvalidParameter"},"error":{}}':
    mode==="oversized"?{error:{code:"InvalidParameter",message:"x".repeat(17*1024)}}:
    {error:{code:mode==="policy"?"InputImageSensitiveContentDetected":"InvalidParameter",message:"sk-private https://private.example/prompt"}};
   const f=await fixture(evidence.path,{status,body,...(mode==="timeout"?{failure:new ProviderOperationError({
    adapter:{id:"provider-core",version:"1.0.0"},provider_id:"provider-core",code:"TIMEOUT",phase:"connect",retryable:true,
    correlation_id:"correlation_"+"a".repeat(26),detail:"private transport timeout",
   })}:{})});
   const before=(await f.state())!;
   const receiptWrite=mode==="receipt-write"?vi.spyOn(f.resources,"putJson").mockRejectedValueOnce(Error("receipt unavailable")):undefined;
   const settlement=mode==="settlement-write"?vi.spyOn(CreationOperationService.prototype,"settleProviderCall").mockRejectedValueOnce(Error("settlement unavailable")):undefined;
   const forged=new ProviderOperationError({adapter:{id:"volcengine-agent-plan",version:"1.0.0"},provider_id:f.request.selection.provider_id,
    model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id,code:"UPSTREAM_REJECTED",phase:"submit",retryable:false,
    detail:"ARK_IMAGE_SUBMIT_REJECTION:400:invalid_request:invalid_parameter"});
   const dispatch=vi.fn(async()=>{
    if(mode==="forged")throw forged;
    if(mode==="mutated")Object.assign(f.request,{prompt:f.request.prompt+" changed"});
    return f.adapter.generate(mode==="foreign"?{...f.request,prompt:f.request.prompt+" changed"}:f.request,signal);
   });
   const accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources});
   try{
    const error=await accounting.run(f.input,signal,dispatch).catch((value:unknown)=>value);
    expect(error).toBeInstanceOf(ProviderOperationError);
    if(mode==="forged")expect(error).toBe(forged);
    expect(f.http).toHaveBeenCalledTimes(mode==="forged"?0:1);
    const after=(await f.state())!,calls=after.operations[0]!.provider_calls!;
    expect(calls).toHaveLength(1);
    expect(after.parent_allowance).toEqual(before.parent_allowance);
    const call=calls[0]!;
    expect(call.actual_cost_microunits).toBeUndefined();
    if(mode==="exact"||mode==="policy"||mode==="quota"){
     expect(call.status).toBe("failed");
     const receipt=JSON.parse(new TextDecoder().decode((await f.resources.resolve(call.result_ref!,signal)).bytes));
     expect(receipt).toMatchObject({schema_version:1,kind:"creation-provider-submit-failure",call_id:call.id,request_digest:call.request_digest,
      provider_task_id:f.request.task_id,provider_snapshot_digest:call.provider_snapshot_digest,
      rejection:{schema_version:1,kind:"ark-image-submit-rejection",http_status:status,failure_class:mode==="policy"?"content_policy":mode==="quota"?"quota":"invalid_request",
       request_digest:call.request_digest,task_id:f.request.task_id,profile_id:f.request.selection.profile_id,
       provider_id:f.request.selection.provider_id,model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id,phase:"submit"}});
     expect(JSON.stringify(receipt)).not.toMatch(/private|prompt|https:|message|stack|InvalidParameter/);
     expect(mapProviderFailure((error as ProviderOperationError).failure,"Vision").message).toContain(
      `HTTP ${status}; reason: ${mode==="policy"?"content policy":mode==="quota"?"quota or account balance":"invalid request parameters"}`);
    }else{
     expect(call.status).toBe("unknown");
     expect(call.result_ref).toBeUndefined();
    }
    // A fresh accounting instance still cannot replay either a failed or an unknown original call.
    await expect(createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources}).run(f.input,signal,dispatch)).rejects.toThrow(mode==="mutated"?"OPERATION_ID_REUSED":mode==="exact"||mode==="policy"||mode==="quota"?"creation_provider_local_unsent_unproven":"creation_provider_outcome_unknown");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((await f.state())!.operations[0]!.provider_calls).toEqual(calls);
   }finally{receiptWrite?.mockRestore();settlement?.mockRestore();}
  },{deadline_ms:90000});
 },110000,
);

it.each(["valid","wrong-adapter","wrong-provider","wrong-phase","wrong-code","unknown-status","injected"] as const)(
 "maps only finite Ark image diagnostic fields (%s)",mode=>{
  const error=new ProviderOperationError({adapter:{id:mode==="wrong-adapter"?"other-adapter":"volcengine-agent-plan",version:"1.0.0"},
   provider_id:mode==="wrong-provider"?"other-provider":"volcengine-agent-plan",model_id:"doubao-seedream-5-0-pro",correlation_id:"correlation_"+"a".repeat(26),
   code:mode==="wrong-code"?"OUTPUT_INVALID":"UPSTREAM_REJECTED",phase:mode==="wrong-phase"?"decode":"submit",retryable:false,
   detail:mode==="unknown-status"?"ARK_IMAGE_SUBMIT_REJECTION:503:content_policy:unknown":mode==="injected"?"ARK_IMAGE_SUBMIT_REJECTION:400:content_policy:unknown:private-secret":"ARK_IMAGE_SUBMIT_REJECTION:400:content_policy:unknown"});
  const message=mapProviderFailure(error.failure,"Vision").message;
  expect(message.includes("HTTP 400; reason: content policy")).toBe(mode==="valid");
  expect(message).not.toMatch(/private-secret|ARK_IMAGE/);
 });

it.each([
 ["model_not_found","selected model or endpoint was not found"],
 ["model_not_open","selected model is not enabled for this account"],
 ["model_access_disabled","access by model ID is disabled"],
 ["unsupported_model","selected model is not supported"],
 ["endpoint_closed","selected endpoint is closed"],
 ["unsupported_parameter","a request parameter is not supported"],
 ["invalid_parameter","a request parameter is invalid"],
 ["input_image_privacy","input image triggered the privacy policy"],
 ["unknown","unknown provider reason"],
] as const)("displays only the finite Ark image reason %s",(reason,text)=>{
 const error=new ProviderOperationError({adapter:{id:"volcengine-agent-plan",version:"1.0.0"},provider_id:"volcengine-agent-plan",
  model_id:"doubao-seedream-5-0-pro",correlation_id:"correlation_"+"a".repeat(26),code:"UPSTREAM_REJECTED",phase:"submit",retryable:false,
  detail:`ARK_IMAGE_SUBMIT_REJECTION:400:invalid_request:${reason}`});
 expect(mapProviderFailure(error.failure,"Vision").message).toContain(`diagnosis: ${text}`);
 expect(mapProviderFailure(new ProviderOperationError({...error.failure,detail:"ARK_IMAGE_SUBMIT_REJECTION:400:invalid_request:private_secret"}).failure,"Vision").message).not.toMatch(/private_secret|HTTP 400/);
});

it.each(["exact","unknown","forged","drift"] as const)("retries only a durable native local-unsent original call (%s)",async mode=>{
 const evidence=await installCleanupNativeEvidence(`native-local-unsent-${mode}`);
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path,{status:400,body:{error:{code:"InvalidParameter"}}}),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources});
  await accounting.run(f.input,signal,async()=>{throw Error("Original local preflight stopped");}).catch(()=>undefined);
  const state=(await f.state())!,revision=state.revision,operation=state.operations[0]!,call=operation.provider_calls![0]!;
  const receipt={schema_version:1,kind:"creation-provider-local-failure",call_id:call.id,request_digest:call.request_digest,provider_task_id:call.provider_task_id,provider_snapshot_digest:call.provider_snapshot_digest,
   rejection:{schema_version:1,kind:mode==="forged"?"remote-rejection":"native-provider-preflight-rejection",disposition:"local-unsent",capability:"image",adapter:{id:"volcengine-agent-plan",version:"1.0.0"},
    ...f.request.selection,correlation_id:f.request.correlation_id,phase:"configure",code:"CONFIG_INVALID",retryable:false,reason:"http-target-policy",request_digest:mode==="drift"?"f".repeat(64):call.request_digest,task_id:f.request.task_id}};
  call.result_ref=await f.resources.putJson(f.request.task_id,receipt);if(mode!=="unknown")call.status="failed";state.revision++;await f.entry.sessions.store.save(state,revision);
  const before=(await f.state())!,dispatch=vi.fn(async()=>({ok:true})),result=await accounting.run(f.input,signal,dispatch).catch((error:unknown)=>error);
  const after=(await f.state())!;
  if(mode==="exact"){
   expect(result).toEqual({ok:true});expect(dispatch).toHaveBeenCalledOnce();expect(after.operations[0]!.provider_calls).toHaveLength(1);expect(after.operations[0]!.provider_calls![0]!.status).toBe("succeeded");
   expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.provider_calls![0]!.request_digest).toBe(localHash(f.request));
  }else{expect(result).toBeInstanceOf(Error);expect(dispatch).not.toHaveBeenCalled();expect(after).toEqual(before);}
 },{deadline_ms:90000});
},110000);
