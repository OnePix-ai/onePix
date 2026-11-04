import {expect,it,vi} from 'vitest';
import {CreationOperationService} from '@onepix/application';
import {join} from 'node:path';
import {imageGenerationRequestSchema,ProviderOperationError,type ModelDescriptor,type SafeProviderProfileV4} from '@onepix/model-ports';
import {createProviderConfigSnapshot,createDirectMediaModelBinding,createDirectMediaProtocolBinding,DashScopeImageAdapter,ProviderConcurrencyRegistry,tokenPlanImageParameterValidator} from '@onepix/provider-adapters';
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore} from '@onepix/persistence';
import {pipelineRequestSchema} from '@onepix/domain';
import {createCreationProviderAccounting} from '../../src/utility/task-session/creation-provider-accounting.js';
import {DesktopCreationEntry} from '../../src/utility/task-session/creation-entry.js';
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from '../../../../tests/support/configuration-cleanup-native-evidence.js';
const clock={now:()=>new Date('2026-10-26T00:00:00Z')};
async function fixture(root:string){
 const taskId='task_image_rejection_accounting',tasksRoot=join(root,'tasks'),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
 const adapterIdentity={id:'aliyun-token-plan',version:'1.0.0'},profileId='provider_profile_01jv0000000000000000000000',modelId='wan2.7-image',parameters=tokenPlanImageParameterValidator(modelId);
 const model:ModelDescriptor={adapter:adapterIdentity,capabilities:['image'],input_modalities:['text','image'],output_modalities:['image'],model_id:modelId,provider_id:'aliyun-token-plan',version:'2026-08-23',verified:true,parameter_schema:parameters.parameter_schema};
 const profile:SafeProviderProfileV4={adapter:adapterIdentity,alias:'Token Plan',config:{},credential_kind:'bearer',credential_ref:'credential_01jv0000000000000000000000',display_name:'Token Plan',enabled:true,endpoint:{kind:'https',origin:'https://token-plan.cn-beijing.maas.aliyuncs.com',proxy:null},limits:{concurrency:1,connect_timeout_ms:100,first_byte_timeout_ms:100,idle_timeout_ms:100,max_attempts:1,retry_base_delay_ms:1,retry_max_delay_ms:1,total_timeout_ms:1000},models:[model],profile_id:profileId,provider_id:'aliyun-token-plan',result_origins:['https://dashscope-result.oss-cn-hangzhou.aliyuncs.com'],template_id:'aliyun-token-plan-personal',template_version:1};
 const selection={profile_id:profileId,provider_id:profile.provider_id,model_id:modelId},snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[profile],defaults:{image:selection},agent_defaults:{}}),at=clock.now().toISOString();
 await workspaces.create({schema_version:1,task_id:taskId,display_title:'Original image',output_policy:'global',created_at:at,updated_at:at});
 const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:'running' as const,origin:options?.origin,provider_invocation_scope:'direct' as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:'global'}});})();return{accepted,completion:accepted};}}});
 await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:'standard',pipeline_version:'1.0.0',input:{selection}}));
 const semaphoreClock = { now: () => 0, setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
 const forbidden = async (): Promise<never> => { throw Error("Unexpected external or storage effect"); };
 const http = vi.fn(forbidden);
 const binding = createDirectMediaModelBinding({
  model, parameters, profile_id: profileId,
  protocol: createDirectMediaProtocolBinding({
   adapter: adapterIdentity, capability: "image", input_roles: ["reference_image"], model_id: modelId,
   model_version: model.version, operation: "token-plan-image", output_policy: "dashscope-managed",
   protocol: "token-plan-wan-image-sync", provider_id: profile.provider_id,
   submission: "synchronous", supports_cancel: false, version: "1.0.0",
  }),
 });
 const adapter = new DashScopeImageAdapter(profile, model, binding, {
  clock: semaphoreClock, concurrency: new ProviderConcurrencyRegistry(semaphoreClock),
  control: { request: http }, media: { request: http }, materializer: { materialize: forbidden },
  observe_failure: forbidden, poll_interval_ms: 1, resources: { resolve: forbidden },
  sleeper: { sleep: forbidden }, snapshot,
  store: { bind: forbidden, require: forbidden, transition: forbidden, complete: forbidden },
 });
 const request = imageGenerationRequestSchema.parse({
  task_id: taskId, correlation_id: "correlation_" + "a".repeat(26), selection,
  prompt: "private" + "x".repeat(5001), parameters: {}, inputs: [], width: 1024, height: 1024,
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
    await expect(accounting.run(f.input, signal, dispatch)).rejects.toThrow("creation_provider_outcome_unknown");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((await f.state())!.operations[0]!.provider_calls).toEqual(calls);
   } finally {
    receiptWrite?.mockRestore();
    settlement?.mockRestore();
   }
  }, { deadline_ms: 90000 });
 }, 110000,
);
