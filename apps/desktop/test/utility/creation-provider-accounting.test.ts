import { artifactRefSchema, videoCreationDocumentSchema, type ArtifactRecord } from "@onepix/domain";
import {z} from "zod";
import {templateBundleRefSchema,pipelineRequestSchema} from "@onepix/domain";
import {createHash} from "node:crypto";
import {CreationController} from "@onepix/agent-execution";
import {canonicalCreationValue,createBatchChildRequest,createStandardInput,CreationPipelineStageReviewService} from "@onepix/application";
import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {FsEventStore,FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore,FsTaskResourceUsageStore} from "@onepix/persistence";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {createDirectMediaProtocolBinding,createOpenAiImageBindings,DefaultDirectMediaTaskBindingStore,executeAsyncDirectMedia,OpenAiImageAdapter,openAiImageParameterValidator,ProviderConcurrencyRegistry,type DirectMediaTaskRecovery} from "@onepix/provider-adapters";
import {imageGenerationRequestSchema,ProviderOperationError,type ModelDescriptor,type ProviderRegistryLease,type SafeProviderProfileV4} from "@onepix/model-ports";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {TaskResourceUsageRecorder,createTaskResourceUsageProviderHost} from "../../src/utility/task-resource-usage.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const clock={now:()=>new Date("2026-10-01T00:00:00.000Z")};
const forbidden=():never=>{throw Error("Unrelated effect");};
it.each(["text","speech","video","image","workflow"])("blocks %s accounting before any owner read or reservation during local-only resume",async capability=>{
 let entered=false;
 const accounting=createCreationProviderAccounting({entry:()=>{entered=true;return forbidden();},resources:{} as TaskResourceStore,localProductionFence:{assertProviderAllowed:()=>{throw Error("local_production_provider_forbidden");}}});
 await expect(accounting.run({capability,snapshot:{} as never,request:{task_id:"task_local_only",correlation_id:"local-only",selection:{profile_id:"original",provider_id:"original",model_id:"original"}}},new AbortController().signal,async()=>forbidden())).rejects.toThrow("local_production_provider_forbidden");expect(entered).toBe(false);
});
it.each(["poll-timeout","after-media-before-accounting","handoff-write-fails-identical-bytes"] as const)("settles an accepted original video after %s without another dispatch or reservation",async crash=>{
 const evidence=await installCleanupNativeEvidence("accepted-video-accounting");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current,{snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,defaults:{},agent_defaults:{},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["video" as const],output_modalities:["video" as const]}))}))});
  const taskId="task_original_accepted_video",at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"Accepted video",output_policy:"global",created_at:at,updated_at:at});
  const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};}}});
  await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{selection}}));
  let dispatches=0,recoveries=0,acknowledgements=0,document:unknown;
  let failHandoff=crash==="handoff-write-fails-identical-bytes";
  const bindings=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{const next=transform(document);if(failHandoff&&JSON.stringify(next).includes('"completed"')){failHandoff=false;throw Error("Completed handoff write failed");}document=structuredClone(next);}},{isDurable:async()=>true});
  const bytes=new Uint8Array([1,2,3]),digest=createHash("sha256").update(bytes).digest("hex");
  let materialized={artifact:artifactRefSchema.parse({schema_version:1 as const,id:`art_${"a".repeat(26)}`,digest,kind:"video" as const,task_id:taskId}),task_id:taskId,kind:"video" as const,width:1280,height:720,duration_seconds:5,mime_type:"video/mp4" as const};
  const records:ArtifactRecord[]=[],restored:object[]=[];
  const input={capability:"video",snapshot,request:{task_id:taskId,correlation_id:`correlation_${"0".repeat(24)}vi`,selection}};
  const profile=snapshot.profiles[0]!,model=profile.models[0]!,requestDigest=createHash("sha256").update(canonicalCreationValue(input.request)).digest("hex");
  let output={adapter:profile.adapter,diagnostics:[],artifact:materialized.artifact,task_id:taskId,width:1280,height:720,duration_seconds:5,mime_type:"video/mp4" as const};
  const recordFor=(id:string):ArtifactRecord=>({schema_version:1,task_id:taskId,path:`media/${id}.mp4`,sha256:digest,size:bytes.byteLength,kind:"video",created_at:at});
  if(crash==="poll-timeout")records.push(recordFor(materialized.artifact.id));
  const reservationInput={snapshot,profile,model,credential_ref:profile.credential_ref!,request_digest:requestDigest,task_id:taskId,protocol:createDirectMediaProtocolBinding({adapter:model.adapter,capability:"video",input_roles:[],model_id:model.model_id,model_version:model.version,operation:"dashscope-video",output_policy:"dashscope-managed",protocol:"accounting-test",provider_id:model.provider_id,submission:"async-task",supports_cancel:false,version:"1.0.0"})};
  const execute=(recovery?:DirectMediaTaskRecovery)=>executeAsyncDirectMedia({execution:recovery?{kind:"recovery",recovery}:{kind:"new",reservation_input:reservationInput,bind_input:accepted=>({snapshot,profile,model,credential_ref:profile.credential_ref!,request_digest:requestDigest,external_task_ref:accepted.external_task_ref,task_id:taskId,protocol:createDirectMediaProtocolBinding({adapter:model.adapter,capability:"video",input_roles:[],model_id:model.model_id,model_version:model.version,operation:"dashscope-video",output_policy:"dashscope-managed",protocol:"accounting-test",provider_id:model.provider_id,submission:"async-task",supports_cancel:false,version:"1.0.0"})})},failure_context:{adapter:model.adapter,provider_id:model.provider_id,model_id:model.model_id,correlation_id:input.request.correlation_id},materialize:async()=>{const id=`art_${(records.length?"b":"a").repeat(26)}`;materialized={...materialized,artifact:artifactRefSchema.parse({...materialized.artifact,id})};records.push(recordFor(id));output={...output,artifact:materialized.artifact};return materialized;},observe_failure:forbidden,poll_interval_ms:1,protocol:{submit:async()=>({external_task_ref:"original-paid-job"}),poll:async()=>({kind:"succeeded",result:true})},retry:{clock:{now:()=>0},policy:{deadline_at_ms:1000,initial_delay_ms:1,max_attempts:1,max_delay_ms:2},sleeper:{sleep:async()=>{}}},store:bindings},signal).then(()=>output);
  let loseResult=crash==="after-media-before-accounting";
  const put=resources.putJson.bind(resources);resources.putJson=async(...args)=>{if(loseResult){loseResult=false;throw Error("Original result persistence lost");}return put(...args);};
  const accounting=createCreationProviderAccounting({entry:()=>entry,resources,originalArtifacts:{store:{list:async()=>records,get:async()=>bytes},manifest:{restoreProviderResult:value=>{restored.push(value);},transferRestoredProviderResult(){}}},outputHandoff:{run:(owner,dispatch)=>bindings.withOutputHandoff(owner,dispatch)},recovery:{prepareCall:async()=>({binding_digest:"e".repeat(64),execute:async()=>{recoveries++;return (crash!=="poll-timeout"?await execute((await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:taskId}))[0]!):output) as never;},close(){}}),acknowledgeResult:async()=>{
   acknowledgements++;const admission=(await entry.originalAdmission(taskId))!,state=(await entry.sessions.get(admission.task_session_id))!;
   expect(state.operations[0]!.provider_calls![0]!.status).toBe("succeeded");
   if(crash==="after-media-before-accounting"&&acknowledgements===1)throw Error("Acknowledgement write failed");
   const receipt=(await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:taskId}))[0];if(receipt)await bindings.acknowledge({identity:receipt.identity,request_digest:requestDigest,output:materialized});
  }}});
  await expect(accounting.run(input,signal,async()=>{dispatches++;if(crash!=="poll-timeout")return execute();throw Error("Original poll deadline");})).rejects.toThrow(crash==="after-media-before-accounting"?"Original result persistence lost":crash==="handoff-write-fails-identical-bytes"?"Completed handoff write failed":"Original poll deadline");
  if(crash==="after-media-before-accounting")expect(await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:taskId})).toMatchObject([{state:"completed"}]);
  const admission=(await entry.originalAdmission(taskId))!,before=(await entry.sessions.get(admission.task_session_id))!,call=before.operations[0]!.provider_calls![0]!;
  expect(await accounting.run(input,signal,async()=>{dispatches++;throw Error("Duplicate submit");})).toEqual(output);
  const after=(await entry.sessions.get(admission.task_session_id))!;
  expect(dispatches).toBe(1);expect(recoveries).toBe(1);expect(after.operations[0]!.provider_calls).toHaveLength(1);
  expect(after.operations[0]!.provider_calls![0]).toMatchObject({id:call.id,request_digest:call.request_digest,status:"succeeded"});expect(after.parent_allowance).toEqual(before.parent_allowance);
  if(crash==="after-media-before-accounting"){
   expect(await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:taskId})).toMatchObject([{state:"completed"}]);
   expect(await accounting.run(input,signal,async()=>forbidden())).toEqual(output);
  }
  expect(acknowledgements).toBe(crash==="after-media-before-accounting"?2:1);expect(await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:taskId})).toEqual([]);
 },{deadline_ms:90000});
},110000);
it.each([false,true])("charges actual wrapped calls to the original one-click owner with project membership %s",async project=>{
 const project_id=`project_${"p".repeat(26)}`,scope=project?{kind:"project" as const,project_id}:{kind:"global" as const};
 const evidence=await installCleanupNativeEvidence("provider-accounting",{evidence_root:resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/provider-fixtures")});
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,defaults:{text:selection}});
  const taskId="task_provider_original",at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"One-click provider fixture",output_policy:"global",created_at:at,updated_at:at,...(project?{project_id}:{})});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{
   const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope});})();return {accepted,completion:accepted};
  }}});
  await entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"source film"}});
  let dispatches=0,unknown=false;
  const lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:[],workflow_catalog:[],release(){},resolveText:()=>({generate:async()=>{dispatches++;if(unknown)throw Error("Original provider response lost");return {adapter:{id:"controlled-text",version:"1.0.0"},diagnostics:[],response_format:"text",response:"Observed output"};}})} as unknown as ProviderRegistryLease;
  const recorder=new TaskResourceUsageRecorder({clock:{now:()=>1},epoch_id:`task_usage_epoch_${"a".repeat(26)}`,store:new FsTaskResourceUsageStore(tasksRoot)});
  const wrap=()=>createTaskResourceUsageProviderHost({accounting:createCreationProviderAccounting({entry:()=>entry,resources}),recorder,host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease}}).retainCurrent().resolveText(selection);
  const request={task_id:taskId,correlation_id:`correlation_${"a".repeat(26)}`,selection,prompt:"Use admitted source",response_format:"text" as const,max_output_tokens:32,temperature:0};
  expect(await wrap().generate(request,signal)).toMatchObject({response:"Observed output"});
  expect(await wrap().generate(request,signal)).toMatchObject({response:"Observed output"});expect(dispatches).toBe(1);
  await wrap().generate({...request,correlation_id:`correlation_${"b".repeat(26)}`},signal);expect(dispatches).toBe(2);
  const admission=(await entry.originalAdmission(taskId))!,state=(await entry.sessions.get(admission.task_session_id))!;
  expect(state.parent_allowance?.max_calls).toBeNull();expect(state.session.confirmations).toEqual([]);expect(state.operations[0]?.provider_calls).toHaveLength(2);
  expect(state.operations[0]?.provider_calls?.every(call=>call.status==="succeeded"&&call.result_ref?.task_id===taskId)).toBe(true);
  unknown=true;const lost={...request,correlation_id:`correlation_${"c".repeat(26)}`};await expect(wrap().generate(lost,signal)).rejects.toThrow("Original provider response lost");await expect(wrap().generate(lost,signal)).rejects.toThrow("creation_provider_outcome_unknown");expect(dispatches).toBe(3);
  await expect(wrap().generate({...request,task_id:"task_missing_run"},signal)).rejects.toThrow("creation_provider_run_missing");
  await expect(createCreationProviderAccounting({entry:()=>entry,resources}).run({capability:"text",request:{...request,correlation_id:`correlation_${"e".repeat(26)}`},snapshot:{...snapshot,revision:99}},signal,async()=>{dispatches++;return {}; })).rejects.toThrow("creation_provider_snapshot_changed");
  const current=(await entry.sessions.get(admission.task_session_id))!;
  await expect(entry.sessions.reviseDocument({task_session_id:admission.task_session_id,expected_revision:current.revision,operation_id:"user_changes_work",document:videoCreationDocumentSchema.parse({...current.document,revision:current.document.revision+1,brief:{...current.document.brief,title:"New user work revision"}})})).rejects.toThrow("ACTIVE_OPERATION");
  await entry.cancel(taskId);await expect(wrap().generate({...request,correlation_id:`correlation_${"d".repeat(26)}`},signal)).rejects.toThrow();expect(dispatches).toBe(3);
 },{deadline_ms:90000});
},110000);

it("keeps both actual approved batch parent and child cancellation boundaries",async()=>{
 const evidence=await installCleanupNativeEvidence("provider-batch",{evidence_root:resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/provider-fixtures")});
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!,snapshot=createProviderConfigSnapshot({...body,defaults:{text:selection}});
  const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),at=clock.now().toISOString();
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{
   const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"agent-interactive" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};
  }}});
  const batchId="task_original_batch",operationId=`plan_${hash(batchId).slice(0,40)}`,bundleDigest="b".repeat(64),template=templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)});
  const configuration={template,authoring:{schema_version:1 as const,narration:false,visual_kind:"image" as const},text_selection:selection,visual:selection};
  const batch={schema_version:2 as const,configuration,topics:["First","Second"]},budget={max_approval_points:0,max_cost_microunits:0,max_time_ms:10000,max_tool_calls:8};
  await workspaces.create({schema_version:1,task_id:batchId,display_title:"Approved batch",output_policy:"global",created_at:at,updated_at:at});
  const original=await entry.prepareApproved({task_id:batchId,operation_id:operationId,request:{kind:"batch",input:z.record(z.string(),z.json()).parse(batch)},budget:{max_calls:8,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"}});
  const bundle={schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:bundleDigest,context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"batch",input:batch},skill:{id:"creator",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget,capability_requirements:["batch"],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}};
  const controller=new CreationController({sessions:entry.sessions,clock,admissions:entry.admissions,journal:entry.journal,plans:{resolve:async()=>({plan_revision:0,bundle,input:{...original,provider_snapshot:{id:snapshot.snapshot_id,digest:hash(snapshot)}}})},kernel:{id:"desktop_pipeline",submit:async()=>({status:"running",provider_receipt:batchId}),lookup:async()=>({status:"running",provider_receipt:batchId})}});
  await controller.approvePlan({task_session_id:original.task_session_id,operation_id:operationId,expected_revision:(await entry.sessions.get(original.task_session_id))!.revision,plan_id:bundle.plan_id,plan_revision:0,approval_id:"human_approval"});
  const ids=batch.topics.map((_,index)=>`task_${createHash("sha256").update(`${bundleDigest}:child-${index}`).digest("hex").slice(0,26)}`),grant=entry.prepareBatchChildren(ids,snapshot,"agent-interactive",batchId);
  for(const [index,id] of ids.entries()){
   await workspaces.create({schema_version:1,task_id:id,display_title:batch.topics[index]!,output_policy:"global",created_at:at,updated_at:at});
   const request=pipelineRequestSchema.parse({schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:createStandardInput(createBatchChildRequest(configuration,batch.topics[index]!,undefined),{defaultTemplate:template})});
   if(index===0)await expect(entry.startBatchChild(id,{...request,input:{...request.input,text:"Forged child"}},grant)).rejects.toThrow("approved_batch_child_request_mismatch");
   await entry.startBatchChild(id,request,grant);
  }
  let dispatches=0;const accounting=createCreationProviderAccounting({entry:()=>entry,resources});
  const call=(id:string,correlation:string)=>accounting.run({capability:"text",snapshot,request:{task_id:id,correlation_id:correlation,selection}},signal,async()=>{dispatches++;return {observed:true};});
  await call(ids[0]!,"original_child_1");await entry.cancel(ids[0]!);
  await expect(call(ids[0]!,"cancelled_child_1")).rejects.toThrow();
  await call(ids[1]!,"original_child_2");
  await controller.cancel({task_session_id:original.task_session_id,operation_id:"human_cancel_parent"});
  await expect(call(ids[1]!,"cancelled_parent_child_2")).rejects.toThrow();expect(dispatches).toBe(2);
  const state=(await entry.sessions.get(original.task_session_id))!;
  expect(state.operations[0]!.provider_calls?.map(call=>call.provider_task_id)).toEqual(ids);
  expect(state.operations[0]!.provider_calls?.every(call=>call.result_ref?.task_id===call.provider_task_id)).toBe(true);
 },{deadline_ms:90000});
},110000);

it("admits the explicit Standard visual identity with prompt bounds and no image default, keeping foreign selections denied",async()=>{
 const evidence=await installCleanupNativeEvidence("explicit-standard-visual");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,text=initial.agent_defaults.planning!,selection={...text,model_id:"model-a"};
  const snapshot=createProviderConfigSnapshot({...body,defaults:{text},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["text" as const,"image" as const],output_modalities:["text" as const,"image" as const]}))}))});
  const taskId="task_explicit_visual",at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"Explicit visual",output_policy:"global",created_at:at,updated_at:at});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{
   const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};
  }}});
  const input=createStandardInput({schema_version:2,mode:"generate",text:"Original portrait source",text_selection:text,visual:selection,authoring:{schema_version:1,narration:false,visual_kind:"image"},speech:null},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)})});
  expect(input.visual).toMatchObject({...selection,min_prompt_words:30,max_prompt_words:60});expect(snapshot.defaults.image).toBeUndefined();
  await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input}));
  const accounting=createCreationProviderAccounting({entry:()=>entry,resources});let dispatched=0;
  const request={task_id:taskId,correlation_id:"explicit_original",selection};
  expect(await accounting.run({capability:"image",snapshot,request},signal,async()=>{dispatched++;return {unit_response:"original-observed"};})).toEqual({unit_response:"original-observed"});
  const admission=(await entry.originalAdmission(taskId))!,state=(await entry.sessions.get(admission.task_session_id))!;
  expect(state.operations[0]?.provider_calls).toHaveLength(1);expect(dispatched).toBe(1);
  await expect(accounting.run({capability:"image",snapshot,request:{...request,correlation_id:"foreign_workflow",selection:{...selection,workflow_id:"foreign.workflow"}}},signal,async()=>{dispatched++;return {};})).rejects.toThrow("creation_provider_selection_not_admitted");expect(dispatched).toBe(1);
  for(const foreign of [{...selection,profile_id:`provider_profile_${"f".repeat(26)}`},{...selection,model_id:"not-admitted"}])await expect(accounting.run({capability:"image",snapshot,request:{...request,correlation_id:"foreign_selection",selection:foreign}},signal,async()=>{dispatched++;return {};})).rejects.toThrow("creation_provider_selection_invalid");
  const {snapshot_id:_id,...originalSnapshot}=snapshot,changed=createProviderConfigSnapshot({...originalSnapshot,revision:snapshot.revision+1});
  await expect(accounting.run({capability:"image",snapshot:changed,request:{...request,correlation_id:"changed_snapshot"}},signal,async()=>{dispatched++;return {};})).rejects.toThrow("creation_provider_snapshot_changed");expect(dispatched).toBe(1);
 },{deadline_ms:90000});
},110000);

it("settles an authenticated OpenAI Image local failure and reuses its exact proof for a retry",async()=>{
 const evidence=await installCleanupNativeEvidence("openai-image-pre-dispatch-accounting");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const {snapshot_id:_snapshot,...body}=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current;
  const adapter={id:"openai-image",version:"1.0.0"};
  const model:ModelDescriptor={adapter,capabilities:["image"],input_modalities:["text","image"],output_modalities:["image"],model_id:"gpt-image-2",parameter_schema:openAiImageParameterValidator.parameter_schema,provider_id:"openai-image",verified:true,version:"2026-04-21"};
  const profile:SafeProviderProfileV4={...body.profiles[0]!,adapter,alias:"OpenAI Image",display_name:"OpenAI Image",config:{},endpoint:{kind:"https",origin:"https://api.openai.com",proxy:null},models:[model],profile_id:`provider_profile_${"b".repeat(26)}`,provider_id:"openai-image",result_origins:[],template_id:"openai-image",template_version:1};
  const selection={profile_id:profile.profile_id,provider_id:profile.provider_id,model_id:model.model_id};
  const snapshot=createProviderConfigSnapshot({...body,defaults:{image:selection},profiles:[...body.profiles,profile]});
  const taskId="task_openai_image_accounting",at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"Image configuration",output_policy:"global",created_at:at,updated_at:at});
  const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{
   const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return{accepted,completion:accepted};
  }}});
  await entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{selection}});
  const providerClock={now:()=>0,setTimeout:()=>0,clearTimeout:()=>{}};
  const image=new OpenAiImageAdapter(profile,model,createOpenAiImageBindings(profile)[0]!,{clock:providerClock,concurrency:new ProviderConcurrencyRegistry(providerClock),materializer:{materialize:forbidden},media:{request:forbidden},resources:{resolve:forbidden},snapshot_id:snapshot.snapshot_id});
  const request=imageGenerationRequestSchema.parse({task_id:taskId,correlation_id:`correlation_${"a".repeat(26)}`,selection,prompt:"Original scene",width:1080,height:1920,inputs:[],parameters:{}});
  const admission=(await entry.originalAdmission(taskId))!;
  const latestCalls=async()=>(await entry.sessions.get(admission.task_session_id))!.operations[0]!.provider_calls!;
  entry.recoveryAdmission=()=>({signal,verify:async()=>{signal.throwIfAborted();}});
  const events=new FsEventStore(tasksRoot),observedStatuses: string[]=[];
  const accounting=createCreationProviderAccounting({entry:()=>entry,resources,observeImageFailure:async ({task_id,...attributes})=>{
   observedStatuses.push((await latestCalls()).find(call=>call.id===attributes.call_id)!.status);
   await events.append(task_id,{kind:"trace",event:{schema_version:1,name:"creation.image.failure",sequence:0,timestamp:at,attributes}});
  }});
  const failure=await accounting.run({capability:"image",snapshot,request},signal,()=>image.generate(request,signal)).catch(error=>error as ProviderOperationError);
  expect(failure).toBeInstanceOf(ProviderOperationError);
  const [settled]=await latestCalls();
  expect(settled).toMatchObject({status:"failed",result_ref:{task_id:taskId}});
  const proof=JSON.parse(new TextDecoder().decode((await resources.resolve(settled!.result_ref!,signal)).bytes));
  expect(proof).toMatchObject({kind:"creation-provider-local-failure",call_id:settled!.id,request_digest:settled!.request_digest,
   rejection:{capability:"image",reason:"openai-image-request-configuration",disposition:"local-unsent"}});
  expect(await accounting.run({capability:"image",snapshot,request},signal,async()=>({replayed:"same original"}))).toEqual({replayed:"same original"});
  expect(await latestCalls()).toMatchObject([{id:settled!.id,status:"succeeded"}]);

  const uncertain={...request,correlation_id:`correlation_${"b".repeat(26)}`};
  const unproved=new ProviderOperationError({...((failure as ProviderOperationError).failure),correlation_id:uncertain.correlation_id});
  await expect(accounting.run({capability:"image",snapshot,request:uncertain},signal,async()=>{throw unproved;})).rejects.toBe(unproved);
  expect((await latestCalls())[1]).toMatchObject({status:"unknown"});
  await expect(accounting.run({capability:"image",snapshot,request:uncertain},signal,async()=>forbidden())).rejects.toThrow("creation_provider_outcome_unknown");

  const deadlineRequest={...request,width:1024,height:1024,correlation_id:`correlation_${"c".repeat(26)}`};
  const entered=Promise.withResolvers<AbortSignal>();
  const timers=new Map<number,()=>void>();
  let now=0,sends=0,nextTimer=0;
  const deadlineClock={
   now:()=>now,
   setTimeout:(callback:()=>void)=>{const id=nextTimer++;timers.set(id,callback);return id;},
   clearTimeout:(id:unknown)=>{timers.delete(id as number);},
  };
  const stalled=new OpenAiImageAdapter(profile,model,createOpenAiImageBindings(profile)[0]!,{
   clock:deadlineClock,concurrency:new ProviderConcurrencyRegistry(deadlineClock),materializer:{materialize:forbidden},
   media:{request:async(_request,child)=>{sends++;entered.resolve(child);return new Promise(()=>{});}},
   resources:{resolve:forbidden},snapshot_id:snapshot.snapshot_id,
  });
  const timed=accounting.run({capability:"image",snapshot,request:deadlineRequest},signal,()=>stalled.generate(deadlineRequest,signal));
  const failureAssertion=expect(timed).rejects.toMatchObject({failure:{code:"TIMEOUT",correlation_id:deadlineRequest.correlation_id}});
  const child=await entered.promise;
  now=profile.limits.total_timeout_ms;
  for(const expire of [...timers.values()])expire();
  await failureAssertion;
  expect(child.aborted).toBe(true);
  const timeoutCall=(await latestCalls()).find(call=>call.request_digest===createHash("sha256").update(canonicalCreationValue(deadlineRequest)).digest("hex"))!;
  expect(timeoutCall.status).toBe("unknown");
  expect(timeoutCall.result_ref).toBeUndefined();
  expect(observedStatuses.at(-1)).toBe("dispatched");
  expect((await events.read(taskId)).at(-1)).toMatchObject({task_id:taskId,kind:"trace",event:{name:"creation.image.failure",attributes:{call_id:timeoutCall.id,request_digest:timeoutCall.request_digest,boundary:"provider_call",code:"TIMEOUT",provider_phase:"connect"}}});
  await expect(accounting.run({capability:"image",snapshot,request:deadlineRequest},signal,async()=>{sends++;return forbidden();})).rejects.toThrow("creation_provider_outcome_unknown");
  expect(sends).toBe(1);
 },{deadline_ms:90000});
},110000);

it.each(["direct","interactive"] as const)("accounts standalone asset images in %s mode without requiring video shots or a narration voice",async mode=>{
 const evidence=await installCleanupNativeEvidence("asset-image-accounting");
 await runCleanupOwnerOperation(evidence,async signal=>{
  const {assetPreparationDocumentSchema}=await import("@onepix/domain"),{assetFixture}=await import("../../../../packages/application/test/asset-preparation-fixture.js");
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current,{snapshot_id:_id,...body}=initial,selection=initial.agent_defaults.planning!,snapshot=createProviderConfigSnapshot({...body,defaults:{},agent_defaults:{},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["image" as const],output_modalities:["image" as const]}))}))});
  const taskId="task_standalone_asset_accounting",at=clock.now().toISOString(),workspace={schema_version:1 as const,task_id:taskId,display_title:"Cup views",output_policy:"global" as const,created_at:at,updated_at:at};await workspaces.create(workspace);
  const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return{accepted,completion:accepted};}}});
  const session=await entry.bind(taskId,workspace),asset=assetFixture("object",["front","left","top"],[]).asset,document=assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:"cup_work",revision:0,brief:{title:"Cup",objective:"Prepare three views",language:"en"},artifacts:[],resource_bindings:[],preparation:{schema_version:1,id:"cup_plan",revision:0,assets:[asset],publish:false},packages:[]});
  await entry.sessions.create({task_session_id:session,scope:"global",document,execution_policy:mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode},resource_catalog_revision:0});
  await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:{schema_version:1,work:{id:document.id,revision:0,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")},plan:document.preparation,width:1024,height:1024,projection:"orthographic",framing:"full-subject",image:{selection,route_id:"reference-image"}}}),session);
  if(mode==="interactive"){
   const current=(await entry.sessions.get(session))!,admission=(await entry.originalAdmission(taskId))!;
   const revision=current.revision;current.session.execution_policy={schema_version:1,mode:"interactive"};current.revision++;expect(await entry.sessions.store.save(current,revision)).toBe(true);
   await new CreationPipelineStageReviewService({sessions:entry.sessions.store,clock,digest:value=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),authority:{verify:async()=>{}}}).publish({task_session_id:session,expected_revision:current.revision,proof:{schema_version:1,pipeline_id:"asset-preparation",operation_id:admission.operation_id,task_id:taskId,phase_id:"original_asset_brief",stage:"brief",request_digest:admission.input_digest,checkpoint_digest:"c".repeat(64),work:{id:document.id,revision:document.revision,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")},resources:[],artifacts:[],summary:"Original brief"}},signal);
   const pending=(await entry.sessions.get(session))!;
   await entry.sessions.confirmReview({task_session_id:session,operation_id:"confirm_original_asset_brief",expected_revision:pending.revision,stage:"brief",document_revision:document.revision});
   expect((await entry.sessions.get(session))!.session.current_stage).toBe("storyboard");
  }
  let verified=0,dispatches=0;const accounting=createCreationProviderAccounting({entry:()=>entry,resources,production:{verifyRequest:async()=>{verified++;}}});
  expect(await accounting.run({capability:"image",snapshot,request:{task_id:taskId,correlation_id:`correlation_${"k".repeat(26)}`,selection}},signal,async()=>{dispatches++;return{asset_image:"observed"};})).toEqual({asset_image:"observed"});
  expect(verified).toBe(1);expect(dispatches).toBe(1);const admission=(await entry.originalAdmission(taskId))!,state=(await entry.sessions.get(session))!;expect(admission.document.work_kind).toBe("asset_preparation");expect(state.operations[0]!.provider_calls).toHaveLength(1);expect(state.session.confirmations).toHaveLength(mode==="interactive"?1:0);
 },{deadline_ms:90000});
},110000);
