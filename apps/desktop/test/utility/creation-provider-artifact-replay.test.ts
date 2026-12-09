import {join} from "node:path";
import {expect,it} from "vitest";
import {pipelineRequestSchema,artifactRefSchema,artifactRecordSchema} from "@onepix/domain";
import {FsArtifactStore,FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore,FsTaskResourceUsageStore} from "@onepix/persistence";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {StandardArtifactManifestRegistry} from "../../src/utility/standard/media-service.js";
import {createUtilityStandardServices} from "../../src/utility/standard/services.js";
import {StandardVisualService,UtilityStandardCapabilityRegistry} from "../../src/utility/standard/visual-service.js";
import {TaskResourceUsageRecorder,createTaskResourceUsageProviderHost} from "../../src/utility/task-resource-usage.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const clock={now:()=>new Date("2026-10-19T00:00:00.000Z")},forbidden=():never=>{throw Error("Unrelated effect");};

it.each([["speech",false],["image",false],["video",false],["video","mov"],["speech",true],["speech","overlap"]] as const)("restores only ledger-proven cached %s through a fresh host and result parser (canonical speech=%s)",async (capability,canonical)=>{
 const evidence=await installCleanupNativeEvidence(`original-artifact-${capability}`);
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const initial=creationModelFixture({decide:forbidden,capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}).state.current,{snapshot_id:_id,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,defaults:{},agent_defaults:{},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["speech" as const,"image" as const,"video" as const],output_modalities:["audio" as const,"image" as const,"video" as const]}))}))});
  const taskId=`task_cached_${capability}`,at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"Original result",output_policy:"global",created_at:at,updated_at:at});
  const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts,snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};}}});
  await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{selection}}));
  let dispatches=0,hostNumber=0,freshDuplicate=false,abortAfterPublish:AbortController|undefined;
  const overlap=canonical==="overlap";let writes=0,begin!:()=>void,finish!:()=>void;
  const allEntered=new Promise<void>(resolve=>{begin=resolve;}),allWritten=new Promise<void>(resolve=>{finish=resolve;});
  const publish=async()=>{const sequence=++dispatches;if(overlap){if(dispatches===2)begin();await allEntered;}
   const kind=capability==="speech"?"audio":capability,id=canonical?`art_${String(sequence).padStart(26,"0")}`:`art_${(freshDuplicate?"b":"a").repeat(26)}`;
   const extension=canonical==="mov"?"mov":{speech:"wav",image:"png",video:"mp4"}[capability];
   const canonicalPath=`${capability==="speech"?"speech":"media"}/${id}.${extension}`;
   const path=capability==="speech"&&!canonical?`assets/${freshDuplicate?`fresh-${sequence}`:"original"}.wav`:canonicalPath;
   const record=await artifacts.put({task_id:taskId,kind,path,bytes:new Uint8Array([1,2,3,4])}),artifact=artifactRefSchema.parse({schema_version:1,task_id:taskId,id,kind,digest:record.sha256});
   if(overlap){if(++writes===2)finish();await allWritten;}
   const adapter=snapshot.profiles[0]!.models[0]!.adapter;
   if(canonical==="mov"){
    const frameId=`art_${"f".repeat(26)}`;
    const frame=await artifacts.put({task_id:taskId,kind:"image",path:`media/${frameId}.jpg`,bytes:new Uint8Array([255,216,255,217])});
    return {adapter,artifact,diagnostics:[],task_id:taskId,width:32,height:32,mime_type:"video/quicktime",duration_seconds:1,
      last_frame:artifactRefSchema.parse({schema_version:1,task_id:taskId,id:frameId,kind:"image",digest:frame.sha256})};
   }
   abortAfterPublish?.abort();
   return capability==="speech"?{adapter,artifact,diagnostics:[],duration_seconds:1,channels:1,sample_rate:24000,format:"wav" as const}:{adapter,artifact,diagnostics:[],task_id:taskId,width:32,height:32,mime_type:capability==="image"?"image/png":"video/mp4",...(capability==="video"?{duration_seconds:1}:{})};};
  const freshHost=(invalidStore?:"bytes"|"ambiguous")=>{
   const manifest=new StandardArtifactManifestRegistry(),lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:snapshot.profiles.flatMap(profile=>profile.models.map(model=>({model,profile_id:profile.profile_id}))),workflow_catalog:[],release(){},videoInputRoles:()=>[],resolveSpeech:()=>({synthesize:publish}),resolveImage:()=>({generate:publish}),resolveVideo:()=>({generate:publish})} as unknown as ProviderRegistryLease;
   const store=invalidStore?{get:(id:string,path:Parameters<typeof artifacts.get>[1])=>artifacts.get(id,path),list:async(id:string)=>{const records=await artifacts.list(id);return invalidStore==="ambiguous"?[...records,...records.slice(0,1)]:records;},getVerified:invalidStore==="bytes"?async()=>new Uint8Array([9,9,9,9]):(record:Parameters<typeof artifacts.getVerified>[0])=>artifacts.getVerified(record)}:artifacts;
   const accounting=createCreationProviderAccounting({entry:()=>entry,resources,originalArtifacts:{store,manifest}});
   const recorder=new TaskResourceUsageRecorder({clock:{now:()=>1},epoch_id:`task_usage_epoch_${String(++hostNumber).padStart(26,"0")}`,store:new FsTaskResourceUsageStore(tasksRoot)});
   const wrapped=createTaskResourceUsageProviderHost({accounting,recorder,host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease}}).retainCurrent();
   const services=createUtilityStandardServices({artifactStore:artifacts,artifactManifest:manifest,clock,fixtureCapabilities:false,bundleLoader:{load:async()=>forbidden()},ids:{nextArtifactId:forbidden,nextCorrelationId:forbidden,nextExternalTaskRef:forbidden,nextRenderRequestId:forbidden},renderBridge:{render:async()=>forbidden()},runtimeResolver:async()=>forbidden(),taskStore:tasks,templateCatalog:{list:async()=>[]},utilityRoot:root}).taskServices.create(wrapped).services;
   const visual=new StandardVisualService({artifactManifest:manifest,artifactStore:artifacts,registry:new UtilityStandardCapabilityRegistry((["image","video"] as const).map(kind=>({descriptor:{adapter:snapshot.profiles[0]!.models[0]!.adapter,execution:"direct",media_kind:kind,registry_identity:null,runninghub_eligible:false,selection,supports_cancel:false},profile_id:selection.profile_id,...(kind==="image"?{image:wrapped.resolveImage(selection)}:{video:wrapped.resolveVideo(selection)})}))) });
   return {manifest,services,visual};
  };
  const request={task_id:taskId,correlation_id:`correlation_${"a".repeat(26)}`,selection};
  const call=async(host:ReturnType<typeof freshHost>,correlation=request.correlation_id,active=signal)=>capability==="speech"?host.services.assets.synthesizeSpeech({...request,correlation_id:correlation,text:"Original",voice:"original",speed:1,format:"wav",budget:{max_duration_seconds:60,max_text_characters:1000}},active):capability==="image"?host.visual.generateImage({...request,correlation_id:correlation,prompt:"Original",width:32,height:32,inputs:[],parameters:{}},active):host.visual.generateVideo({...request,correlation_id:correlation,prompt:"Original",width:32,height:32,inputs:[],parameters:{}},active);
  const first=freshHost(),pair=overlap?await Promise.all([call(first),call(first,`correlation_${"b".repeat(26)}`)]):[await call(first)],original=pair[0]!,admission=(await entry.originalAdmission(taskId))!,before=(await entry.sessions.get(admission.task_session_id))!;
  if(canonical==="mov"){
   const restarted=freshHost();
   expect(await call(restarted)).toEqual(original);
   expect(original).toMatchObject({last_frame:{kind:"image",task_id:taskId}});
   expect(dispatches).toBe(1);
   return;
  }
  if(canonical){
   const correlation=`correlation_${"b".repeat(26)}`,second=pair[1]??await call(first,correlation);
   expect(second.artifact.digest).toBe(original.artifact.digest);expect(second.artifact.id).not.toBe(original.artifact.id);
   const completed=(await entry.sessions.get(admission.task_session_id))!,restarted=freshHost();
   expect(completed.operations[0]!.provider_calls?.map(call=>call.status)).toEqual(["succeeded","succeeded"]);
   expect(await call(restarted)).toEqual(original);expect(await call(restarted,correlation)).toEqual(second);
   expect(dispatches).toBe(2);expect(await entry.sessions.get(admission.task_session_id)).toEqual(completed);
   for(const output of [original,second])expect(restarted.manifest.resolve(output.artifact)?.path).toBe(`speech/${output.artifact.id}.wav`);
   await expect(call(freshHost("bytes"))).rejects.toBeDefined();expect(dispatches).toBe(2);
   return;
  }
  const restarted=freshHost();expect(restarted.manifest.resolve(original.artifact)).toBeUndefined();
  expect(await call(restarted)).toEqual(original);expect(dispatches).toBe(1);expect(restarted.manifest.resolve(original.artifact)).toBeDefined();
  expect(await entry.sessions.get(admission.task_session_id)).toEqual(before);
  for(const mode of ["bytes","ambiguous"] as const){await expect(call(freshHost(mode))).rejects.toBeDefined();expect(dispatches).toBe(1);expect(await entry.sessions.get(admission.task_session_id)).toEqual(before);}
  await expect(call(restarted,`correlation_${"b".repeat(26)}`)).rejects.toBeDefined();
  await expect(call(freshHost(),`correlation_${"b".repeat(26)}`)).rejects.toBeDefined();
  expect((await entry.sessions.get(admission.task_session_id))!.operations[0]!.provider_calls?.map(call=>call.status)).toEqual(["succeeded","unknown"]);expect(dispatches).toBe(2);
  freshDuplicate=true;expect((await call(freshHost(),`correlation_${"c".repeat(26)}`)).artifact.id).toBe(`art_${"b".repeat(26)}`);
  if(capability==="speech"){
   abortAfterPublish=new AbortController();await expect(call(freshHost(),`correlation_${"d".repeat(26)}`,abortAfterPublish.signal)).rejects.toBeDefined();
   expect((await entry.sessions.get(admission.task_session_id))!.operations[0]!.provider_calls?.at(-1)?.status).toBe("succeeded");
  }
 },{deadline_ms:90000});
},110000);

it("moves an exact result receipt once across the trusted parser and refuses clones and foreign tasks",()=>{
 const manifest=new StandardArtifactManifestRegistry(),artifact=artifactRefSchema.parse({schema_version:1,task_id:"task_original",id:`art_${"a".repeat(26)}`,kind:"audio",digest:"b".repeat(64)}),record=artifactRecordSchema.parse({schema_version:1,task_id:artifact.task_id,kind:artifact.kind,path:"assets/original.wav",sha256:artifact.digest,size:4,created_at:clock.now().toISOString()}),original={artifact},parsed=structuredClone(original);
 manifest.restoreProviderResult(original,artifact,record);expect(manifest.consumeRestoredProviderResult(structuredClone(original),artifact)).toBeUndefined();
 manifest.transferRestoredProviderResult(original,parsed);expect(manifest.consumeRestoredProviderResult(original,artifact)).toBeUndefined();
 expect(manifest.consumeRestoredProviderResult(parsed,artifact)).toEqual(record);expect(manifest.consumeRestoredProviderResult(parsed,artifact)).toBeUndefined();
 manifest.restoreProviderResult(original,artifact,record);expect(()=>manifest.consumeRestoredProviderResult(original,artifactRefSchema.parse({...artifact,task_id:"task_foreign"}))).toThrow("Artifact replay result changed");
 expect(manifest.consumeRestoredProviderResult(original,artifact)).toBeUndefined();
});
