import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {templateBundleRefSchema} from "@onepix/domain";
import {createAssetBasedInput} from "@onepix/application";
import {pipelineNativeSourceFixture} from "../../../../packages/persistence/test/pipeline-native-source-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import * as authority from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-produced-input-authority.js";
import {DesktopPipelineProducedOutput} from "../../src/utility/composition/pipeline-produced-output.js";
import {createUtilityAssetBasedTaskServiceFactory} from "../../src/utility/asset-based/services.js";
import {planAudioConcat} from "@onepix/media";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
import {pipelineProductionFixture} from "../../../../packages/persistence/test/pipeline-production-fixture.js";
import {FilePipelineSourceStore,TaskResourceStore,FsTaskWorkspaceStore,FsTaskStore} from "@onepix/persistence";
afterEach(()=>vi.restoreAllMocks());
it.each(["native-concat","factory","exact","sealed-voice","unknown","wrong-target","wrong-voice","bad-bytes"])("captures %s standalone speech through its original source owner",async mode=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-produced-speech-"));try{
 const {value}=pipelineNativeSourceFixture(),task_id=value.run.task_id,selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"speech"},snapshot={snapshot_id:`provider_snapshot_${"a".repeat(64)}`,profiles:[]};
 const input=createAssetBasedInput({schema_version:2,intent:"Original",title:"Title",assets:[{display_name:"source.png",kind:"image",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id,digest:"a".repeat(64)}}],analysis_selection:selection,text_selection:selection,speech:{mode:"direct",selection},animation:mode==="native-concat"?{mode:"provider",selection,parameters:{use_narration_audio_as_driving_audio:true}}:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.original",version:"1.0.0",digest:"a".repeat(64)})});
 const request={...value.request,input},checkpoint={...value.checkpoint,original_request:request,request_sha256:hash(request),context:{...value.checkpoint.context,input,scenes:[{asset:input.assets[0],narrations:mode==="native-concat"?["First.","Second."]:[value.plan.effective.shots[0]!.text]}]}},plan={...value.plan,request_digest:hash(request),checkpoint_digest:hash(checkpoint)};
 if(mode==="sealed-voice"){const pin={id:"original_voice",selection,voice_id:"retained",speed:1.2,locked:true};plan.document={...plan.document,continuity:{schema_version:1,visual_pins:[],voice_pins:[pin]},shots:plan.document.shots.map(shot=>({...shot,continuity:{visuals:[],voice_pin_id:pin.id},narration:{schema_version:1,parts:["Explicit new speech"]}}))};plan.effective={...plan.effective,shots:plan.effective.shots.map(shot=>({...shot,text:"Explicit new speech",narration:{schema_version:1,parts:["Explicit new speech"]}}))};}
 if(mode==="native-concat"){plan.document.shots[0]!.narration={schema_version:1,parts:["First.","Second."]};plan.effective.shots[0]={...plan.effective.shots[0]!,text:"First. Second.",narration:{schema_version:1,parts:["First.","Second."]}};}
 plan.work={...plan.work,digest:hash(plan.document)};
 const originalPhase=pipelineProductionFixture().owner;
 const owner={workspace:originalPhase.workspace,workspace_root_digest:originalPhase.workspace_root_digest,snapshots:{...originalPhase.snapshots,provider:{id:snapshot.snapshot_id,digest:"a".repeat(64)}},id:value.storyboard_owner.id,run:value.run,request,request_digest:hash(request),document:plan.document},scope={run:{...value.run,status:"running"},owner,checkpoint,plan,creation:undefined,creationOwner:undefined};vi.spyOn(authority,"readProducedInputAuthority").mockResolvedValue(scope as never);
 const bytes=new Uint8Array([1,2,3]),digest=createHash("sha256").update(bytes).digest("hex"),artifact={schema_version:1,id:`art_${"c".repeat(26)}`,task_id,kind:"audio",digest},record={schema_version:1,task_id,kind:"audio",path:`speech/${artifact.id}.wav`,sha256:digest,size:3,created_at:"2026-10-02T00:00:00Z"},published={artifact,path:record.path,size:3,probe:{format:{duration:1,format_name:"wav"},streams:[{codec_type:"audio",codec_name:"pcm_s16le",channels:1,sample_rate:48000}]}};
 const store=new FilePipelineSourceStore(root),observations:string[]=[],produced=new DesktopPipelineProducedOutput({root,artifacts:{list:async()=>[record],get:async()=>mode==="bad-bytes"?new Uint8Array([9]):bytes}} as never,{snapshot,speechConfiguration:()=>({voice_ids:["retained"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false})} as never);
 const actual={budget:{max_duration_seconds:3600,max_text_characters:20000},correlation_id:`correlation_${"0".repeat(24)}sp`,format:"wav" as const,speed:mode==="sealed-voice"?1.2:input.speech!.speed,task_id,text:mode==="native-concat"?"First.":plan.effective.shots[0]!.text,voice:mode==="wrong-voice"?"other":mode==="sealed-voice"?"retained":input.speech!.voice_id,selection};
 const dispatch=vi.fn(async()=>{const id=`observed_${hash([value.run,hash(request),value.shot_id,"speech",0])}`;expect(await store.observedProvider(id)).toBeDefined();expect(await store.observedProviderTerminal(id)).toBeUndefined();observations.push("actual_dispatch");if(mode==="unknown")throw Error("actual_transport_unknown");return published;});
 const originalExecute=()=>produced.speech({task_id,frame_index:mode==="wrong-target"?50:0,part_index:0,request:actual},dispatch as never,new AbortController().signal);
 const lease={snapshot,snapshot_id:snapshot.snapshot_id};
 const factory=createUtilityAssetBasedTaskServiceFactory({producedOutput:()=>produced,artifactManifest:{},artifactStore:{},generationMedia:{},ids:{},media:{},standardTaskServices:{create:()=>({lease,snapshot,services:{assets:{synthesizeSpeech:dispatch}}})}} as never);
 const execute=()=>mode==="factory"?factory.create(lease as never).services.assets.synthesizeSpeech({...actual,workflow_key:"frame.0.speech.0"},new AbortController().signal):originalExecute();
 if(mode==="native-concat"){
  const first=await originalExecute(),second=await produced.speech({task_id,frame_index:0,part_index:1,request:{...actual,correlation_id:`correlation_${"0".repeat(23)}1sp`,text:"Second."}},async()=>published as never,new AbortController().signal);
  const job=planAudioConcat({output:{schema_version:1,id:`art_${"0".repeat(24)}ac`,task_id,kind:"audio"},inputs:[first,second].map(part=>({artifact:part.artifact,probe:part.probe!}))});
  const combined={...published,artifact:{...published.artifact,id:job.output.id},path:`media/${job.output.id}.mp3`},combinedRecord={...record,path:combined.path};
  produced.options.artifacts.list=async()=>[record,combinedRecord] as never;
  const native=vi.fn(async(_job:unknown,_signal:AbortSignal,admit:()=>Promise<void>)=>{await admit();return combined;});
  const input={frame_index:0,job,inputs:[first,second].map(part=>({artifact:part.artifact,proof:part.generation_proof}))};
  const nativeFactory=createUtilityAssetBasedTaskServiceFactory({producedOutput:()=>produced,artifactManifest:{},artifactStore:{},generationMedia:{},ids:{},media:{concatAudio:native},standardTaskServices:{create:()=>({lease,snapshot,services:{assets:{}}})}} as never);
  const output=await nativeFactory.create(lease as never).services.media.concatAudio(job,new AbortController().signal,{frame_index:0,inputs:input.inputs});
  expect(output).toMatchObject({...combined,generation_proof:{kind:"native-terminal"}});
  expect(await produced.native(input,native as never,new AbortController().signal)).toEqual(output);expect(native).toHaveBeenCalledOnce();
  await expect(produced.native({...input,inputs:[input.inputs[1]!,input.inputs[0]!]},native as never,new AbortController().signal)).rejects.toThrow();expect(native).toHaveBeenCalledOnce();
  const records=[record,combinedRecord],copied:Uint8Array[]=[];
  await new FsTaskWorkspaceStore(join(root,"tasks")).create(owner.workspace);
  await new FsTaskStore(join(root,"tasks")).saveMetadata(task_id,{task_id,status:"running",created_at:owner.workspace.created_at,input:{text:"Original"}});
  Object.assign(produced.options,{resources:new TaskResourceStore(join(root,"tasks"))});
  produced.options.artifacts.list=async()=>records as never;
  produced.options.artifacts.put=async(value)=>{copied.push(value.bytes);const saved={...combinedRecord,path:value.path};records.push(saved);return saved as never;};
  if(output.generation_proof?.kind!=="native-terminal")throw Error("fixture_native_proof_missing");
  const sourceOwner=new DesktopPipelineSourceOwner(produced.options),selection={kind:"current-produced" as const,artifact:output.artifact,proof:output.generation_proof,target:{frame_index:0,shot_id:plan.document.shots[0]!.id,input_role:"driving_audio" as const}};
  const materialized=await sourceOwner.materializeProduced(selection,new AbortController().signal);
  expect(materialized.generation_resource.id).toMatch(/^res_/);expect(materialized.generation_resource.task_id).toBe(task_id);expect((await produced.options.resources.resolve(materialized.generation_resource)).bytes).toEqual(bytes);expect(copied).toEqual([bytes]);
  expect(await sourceOwner.materializeProduced(selection,new AbortController().signal)).toEqual(materialized);expect(copied).toHaveLength(1);
  await expect(sourceOwner.materializeProduced({...selection,proof:{...selection.proof,terminal_digest:"f".repeat(64)}},new AbortController().signal)).rejects.toThrow();expect(copied).toHaveLength(1);
 }else if(mode==="factory"||mode==="exact"||mode==="sealed-voice"){const result=await execute();expect(result).toMatchObject({...published,generation_proof:{kind:"provider-observation"}});expect(await execute()).toEqual(result);expect(dispatch).toHaveBeenCalledOnce();}
 else{await expect(execute()).rejects.toThrow(mode==="wrong-target"?/target/:mode==="wrong-voice"?/request/:mode==="bad-bytes"?/bytes|digest/:/unknown/);if(mode==="unknown"){await expect(execute()).rejects.toThrow(/unknown/);expect(dispatch).toHaveBeenCalledOnce();}if(mode==="wrong-target"||mode==="wrong-voice")expect(dispatch).not.toHaveBeenCalled();}
 }finally{await rm(root,{recursive:true,force:true});}
});
