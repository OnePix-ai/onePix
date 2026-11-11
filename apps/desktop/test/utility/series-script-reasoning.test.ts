import {expect,it,vi} from "vitest";
import {seriesCreationDocumentSchema,pipelineRequestSchema} from "@onepix/domain";
import {creationAdmissionAuthorization,creationAdmissionIdentity} from "@onepix/agent-contracts";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {createProfileFromTemplate,listTokenPlanReviewedModelDescriptors,ProviderConcurrencyRegistry,TokenPlanTextAdapter,type ProviderSemaphoreClock} from "@onepix/provider-adapters";
import {safeProviderProfileV4Schema,type ProviderRegistryLease,type TextGenerationRequest} from "@onepix/model-ports";
import type {ProviderHttpTransport} from "../../../../packages/provider-adapters/src/node/http-transport.js";
import {withJsonObjectEvidence} from "../../../../packages/provider-adapters/test/fixtures/capability-evidence.js";
import {BoundedSeriesScriptAdapter} from "@onepix/agent-runtime";
import {compileEpisodeContext,creationOperationSchema} from "@onepix/application";
import type {SeriesProductionContextV1} from "@onepix/pipelines";
import {NativeSeriesHost} from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {seriesContextFixture} from "../../../../packages/application/test/series-context-fixture.js";

it.each([
 [undefined, "empty", true],
 ["fast", "succeeded", true],
 ["deep", "child-unknown", true],
 ["fast", "unknown", false],
 ["fast", "dispatched", false],
 ["fast", "failed", false],
] as const)("checks original script call history before native dispatch (mode %s, history %s)",async (reasoning_mode,history,canDispatch)=>{
 const seed=await assetHostFixture(),f=await seriesProductionFixture(["E1"]),{snapshot_id:_snapshot,...body}=seed.f.snapshot;
 const snapshot=createProviderConfigSnapshot({...body,agent_defaults:{...body.agent_defaults,...(reasoning_mode?{reasoning_mode}:{})}}),root=structuredClone(seed.f.admission);
 root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Original series",objective:"Prepare original scripts",language:"zh"},artifacts:[],resource_bindings:[],series:{}});
 f.input.work={id:root.document.id,revision:0,digest:productionDigest(root.document)};
 root.scope="project";root.project_id=f.input.manifest.project_id;root.request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:f.input});root.provider_snapshot={id:snapshot.snapshot_id,digest:productionDigest(snapshot)};root.input_digest=productionDigest(root.request);root.identity_digest=productionDigest(creationAdmissionIdentity(root));
 const requests:TextGenerationRequest[]=[],stop=Error("Stopped at the controlled text port before media or persistence");
 const lease={snapshot,snapshot_id:snapshot.snapshot_id,resolveText:()=>({generate:async(request:TextGenerationRequest)=>{requests.push(request);throw stop;}})} as unknown as ProviderRegistryLease;
 const prior={
  id:`provider_${"a".repeat(48)}`,
  capability:"text",
  provider_task_id:history==="child-unknown"?`task_${"c".repeat(26)}`:root.task_id,
  request_digest:"d".repeat(64),
  provider_snapshot_digest:root.provider_snapshot.digest,
  estimated_cost:{kind:"unknown"},
  status:history==="child-unknown"?"unknown":history,
  created_at:root.admitted_at,
  updated_at:root.admitted_at,
  ...(history==="succeeded"?{result_ref:{schema_version:1,task_id:root.task_id,id:`res_${"r".repeat(26)}`,digest:"e".repeat(64)}}:{}),
 };
 const operation=creationOperationSchema.parse({
  ...seed.f.state.operations[0]!,
  id:root.operation_id,
  created_at:root.admitted_at,
  updated_at:root.admitted_at,
  capability:"series-production",
  input_digest:root.input_digest,
  authorization:creationAdmissionAuthorization(root),
  provider_calls:history==="empty"?undefined:[prior],
 });
 const host=new NativeSeriesHost({root:"/controlled-series-script-test",entry:()=>({originalAdmission:async()=>root,sessions:{get:async()=>({operations:[operation]})}} as never),...seed.nativeOptions,projects:{get:async()=>undefined},packages:{} as never,intents:{} as never,publisher:{} as never,retained:{} as never,acceptance:{assertCurrent:async()=>{}},publish:async()=>{throw Error("No publication");}});
 // Configuration handoff is isolated here; original admission/recovery authority has separate native regressions.
 const authorize=vi.spyOn(host,"authorize").mockResolvedValue();
 try{
  const services=host.factory.create(lease).services;
  const prepare=services.series.prepareScripts({task_id:root.task_id,input:f.input} as unknown as SeriesProductionContextV1,new AbortController().signal,{taskId:root.task_id,emitProgress:async()=>{},externalTaskRef:()=>undefined,registerExternalTaskRef:async()=>{throw Error("No external submission");}});
  if(canDispatch){
   await expect(prepare).rejects.toBe(stop);
   expect(requests).toHaveLength(1);
   expect(requests[0]).toMatchObject({task_id:root.task_id,max_output_tokens:8192,response_format:"json",reasoning:{schema_version:1,mode:reasoning_mode??"auto",effort:"high"}});
  }else{
   await expect(prepare).rejects.toThrow("creation_provider_outcome_unknown");
   expect(requests).toHaveLength(0);
  }
 }finally{authorize.mockRestore();}
});

it("executes bounded script JSON through an explicit-only capability profile without relaxing the plain request guard",async()=>{
 const profile=withJsonObjectEvidence(safeProviderProfileV4Schema.parse({...createProfileFromTemplate({alias:"Controlled script profile",profile_id:"provider_profile_01j80000000000000000000000",template_id:"aliyun-token-plan-personal"}),enabled:true,credential_ref:"credential_01j80000000000000000000000",models:listTokenPlanReviewedModelDescriptors()}),{schema_version:1,protocol:"chat-completions",response_format:"json",reasoning:{schema_version:1,mode:"fast",effort:"high"},max_output_tokens:32768});
 const model=profile.models.find(row=>row.model_id==="qwen3.8-max")!,selection={profile_id:profile.profile_id,provider_id:profile.provider_id,model_id:model.model_id},f=await seriesContextFixture(),pack=await compileEpisodeContext(f.input);
 const result={screenplay:{schema_version:1,id:"controlled_script",revision:0,language:"zh",roles:[],scenes:[{scene_id:"window",heading:"窗边",action:"观察",utterances:[]}]},requires:[],changes:[]};let httpCalls=0;
 const clock:ProviderSemaphoreClock={now:()=>1000,setTimeout:(callback,delay)=>setTimeout(callback,delay),clearTimeout:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>)};
 const text=new TokenPlanTextAdapter(profile,model,{snapshot_id:`provider_snapshot_${"8".repeat(64)}`,clock,concurrency:new ProviderConcurrencyRegistry(clock),http:{request:async()=>{httpCalls++;return{status:200,headers:{},body:new TextEncoder().encode(JSON.stringify({id:"chatcmpl-controlled",object:"chat.completion",created:1000,model:model.model_id,choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify(result)}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}))};}} as unknown as ProviderHttpTransport});
 const task_id=`task_${"a".repeat(26)}`,signal=new AbortController().signal;
 await expect(text.generate({task_id,selection,correlation_id:`correlation_${"a".repeat(26)}`,prompt:pack.body,response_format:"json",max_output_tokens:8192,temperature:0},signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID",phase:"configure"}});
 expect(httpCalls).toBe(0);
 const adapter=new BoundedSeriesScriptAdapter({task_id,selection,max_output_tokens:8192,text});
 await expect(adapter.prepare({schema_version:1,series_id:"series_A",episode_id:pack.episode_id,body:pack.body,body_digest:pack.body_digest,max_input_bytes:pack.max_input_bytes,provider_snapshot_digest:"b".repeat(64),input_digest:"c".repeat(64)},signal)).resolves.toEqual(result);
 expect(httpCalls).toBe(1);
});
