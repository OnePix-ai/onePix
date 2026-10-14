import {planAudioConcat} from "@onepix/media";
import {createHash} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {expect,it,vi,afterEach} from "vitest";
import {createAssetBasedInput} from "@onepix/application";
import {templateBundleRefSchema,artifactRefSchema} from "@onepix/domain";
import {FsArtifactStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore,FilePipelineSourceStore} from "@onepix/persistence";
import {pipelineNativeSourceFixture} from "../../../../packages/persistence/test/pipeline-native-source-fixture.js";
import {pipelineProductionFixture} from "../../../../packages/persistence/test/pipeline-production-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import * as authority from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-produced-input-authority.js";
import {DesktopPipelineProducedOutput} from "../../src/utility/composition/pipeline-produced-output.js";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
afterEach(()=>vi.restoreAllMocks());
it.each(["single","same-byte-outputs","missing-publication","workflow","workflow-concat"])("reads exact %s provider media without alias selection or dispatch replay",async mode=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-produced-provider-copy-")),signal=new AbortController().signal,clock={now:()=>new Date("2026-10-02T00:00:00Z")};
 try{
  const {value}=pipelineNativeSourceFixture(),phase=pipelineProductionFixture().owner,task_id=value.run.task_id,selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"speech",...(mode.startsWith("workflow")?{workflow_id:"original-workflow"}:{})};
  const {workflow_id:_workflow,...planningSelection}=selection;
  const input=createAssetBasedInput({schema_version:2,intent:"Original",title:"Title",assets:[{display_name:"source.png",kind:"image",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id,digest:"a".repeat(64)}}],analysis_selection:planningSelection,text_selection:planningSelection,speech:{mode:mode.startsWith("workflow")?"workflow":"direct",selection},animation:{mode:"provider",selection,parameters:{use_narration_audio_as_driving_audio:true}}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.original",version:"1.0.0",digest:"a".repeat(64)})});
  const request={...value.request,input},checkpoint={...value.checkpoint,original_request:request,request_sha256:hash(request),context:{...value.checkpoint.context,input,scenes:value.plan.effective.shots.map(shot=>({asset:input.assets[0],narrations:[shot.text]}))}},plan={...value.plan,request_digest:hash(request),checkpoint_digest:hash(checkpoint)};
  if(mode==="workflow-concat"){
   const parts=["First original part.","Second original part."];checkpoint.context.scenes[0]!.narrations=parts;plan.checkpoint_digest=hash(checkpoint);plan.document.shots[0]!.narration={schema_version:1,parts};plan.effective.shots[0]={...plan.effective.shots[0]!,text:parts.join(" "),narration:{schema_version:1,parts}};plan.work={...plan.work,digest:hash(plan.document)};
  }
  const origin={kind:"creation",operation_id:"operation_original",task_session_id:"task_session_original"},run={...value.run,origin},owner={workspace:phase.workspace,workspace_root_digest:phase.workspace_root_digest,snapshots:phase.snapshots,id:value.storyboard_owner.id,run,request,request_digest:hash(request),document:plan.document};
  const parent={task_id,task_session_id:origin.task_session_id,operation_id:origin.operation_id,provider_snapshot:{id:`provider_snapshot_${"e".repeat(64)}`,digest:"e".repeat(64)}},state={operations:[{id:origin.operation_id,provider_calls:[] as unknown[]}]};
  vi.spyOn(authority,"readProducedInputAuthority").mockResolvedValue({run:{...run,status:"running"},owner,checkpoint,plan,creationOwner:{parent},creation:{state}} as never);
  const tasksRoot=join(root,"tasks");await new FsTaskWorkspaceStore(tasksRoot).create(phase.workspace);await new FsTaskStore(tasksRoot).saveMetadata(task_id,{task_id,status:"running",created_at:phase.workspace.created_at,input:{text:"Original"}});
  const artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),bytes=new Uint8Array([1,2,3]),digest=createHash("sha256").update(bytes).digest("hex"),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"c".repeat(26)}`,task_id,kind:"audio",digest});
  const actual={budget:{max_duration_seconds:3600,max_text_characters:20000},correlation_id:`correlation_${"0".repeat(24)}sp`,format:"wav" as const,speed:input.speech!.speed,task_id,text:mode==="workflow-concat"?"First original part.":plan.effective.shots[0]!.text,voice:input.speech!.voice_id,selection};
  const options={root,artifacts,resources},produced=new DesktopPipelineProducedOutput(options as never,{snapshot:{snapshot_id:parent.provider_snapshot.id},workflow_catalog:[{profile_id:selection.profile_id,workflow:{workflow_id:"original-workflow",provider_id:selection.provider_id,model_id:selection.model_id,adapter:{id:"fixture",version:"1.0.0"},capabilities:["speech"],digest:"a".repeat(64),display_name:"Original workflow",parameter_schema:{type:"object"},supports_cancel:false,version:"1.0.0"}}],workflowReferenceInputs:()=>({workflow_digest:"a".repeat(64),inputs:[]}),speechConfiguration:()=>({voice_ids:[actual.voice],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false})} as never);
  const publish=async(actualRequest=actual,actualArtifact=artifact)=>{
   const record=await artifacts.put({task_id,kind:"audio",path:`speech/${actualArtifact.id}.wav`,bytes});
   const call_id=`provider_${hash({task_id,capability:"speech",correlation_id:actualRequest.correlation_id}).slice(0,48)}`,result_ref=await resources.putJson(task_id,{schema_version:1,kind:"creation-provider-result",call_id,request_digest:hash(actualRequest),provider_task_id:task_id,provider_snapshot_digest:parent.provider_snapshot.digest,output:{adapter:{id:"fixture",version:"1.0.0"},artifact:actualArtifact,channels:1,duration_seconds:1,format:"wav",sample_rate:48000,diagnostics:[]}});
   state.operations[0]!.provider_calls.push({id:call_id,capability:"speech",provider_task_id:task_id,request_digest:hash(actualRequest),provider_snapshot_digest:parent.provider_snapshot.digest,status:"succeeded",result_ref});
   return {artifact:actualArtifact,path:record.path,size:record.size,probe:{format:{duration:1,format_name:"wav"},streams:[{codec_type:"audio" as const,codec_name:"pcm_s16le",channels:1,sample_rate:48000}]}};
  };
  if(mode.startsWith("workflow")){
   const store=new FilePipelineSourceStore(root);
   const perform=vi.fn(async(req:import("@onepix/model-ports").WorkflowSubmitRequest,descriptor:unknown,observe:import("../../src/utility/composition/pipeline-workflow-output.js").ObserveCollection)=>{
    const part=Number.parseInt(req.correlation_id.slice(-14,-2),36),id=`collection_${hash([run,owner.request_digest,plan.document.shots[0]!.id,"speech",part])}`;expect(req.parameters.text).toBe(part===0?actual.text:"Second original part.");expect(descriptor).toMatchObject({execution:"workflow",reference_inputs:{workflow_digest:"a".repeat(64)}});
    const call_id=`provider_${hash({task_id,capability:"workflow",correlation_id:req.correlation_id}).slice(0,48)}`,result_ref=await resources.putJson(task_id,{schema_version:1,kind:"creation-provider-result",call_id,request_digest:hash(req),provider_task_id:task_id,provider_snapshot_digest:parent.provider_snapshot.digest,output:{schema_version:1,adapter:{id:"fixture",version:"1.0.0"},external_task_ref:"original_external",submitted_at:"2026-10-02T00:00:00Z"}});
    state.operations[0]!.provider_calls.push({id:call_id,capability:"workflow",provider_task_id:task_id,request_digest:hash(req),provider_snapshot_digest:parent.provider_snapshot.digest,status:"succeeded",result_ref});
    return observe("original_external",async()=>{expect(await store.workflowCollection(id)).toBeDefined();expect(await store.workflowCollectionTerminal(id)).toBeUndefined();const record=await artifacts.put({task_id,kind:"audio",path:`workflow/${artifact.id}.wav`,bytes});return {artifact,path:record.path,size:record.size,probe:{format:{duration:1,format_name:"wav"},streams:[{codec_type:"audio",codec_name:"pcm_s16le",channels:1,sample_rate:48000}]}};});
   });
   const workflowRequest={...actual,workflow_key:"frame.0.speech.0"},speech=await produced.workflowSpeech(workflowRequest,perform,signal);expect(speech.generation_proof).toMatchObject({kind:"workflow-collection"});
   if(mode==="workflow-concat"){
    const second=await produced.workflowSpeech({...workflowRequest,workflow_key:"frame.0.speech.1",correlation_id:`correlation_${"0".repeat(23)}1sp`,text:"Second original part."},perform,signal),job=planAudioConcat({output:{schema_version:1,id:`art_${"0".repeat(24)}ac`,task_id,kind:"audio"},inputs:[speech,second].map(row=>({artifact:row.artifact,probe:row.probe}))});
    const execute=vi.fn(async(_job:unknown,_signal:AbortSignal,admit:()=>Promise<void>)=>{await admit();const record=await artifacts.put({task_id,kind:"audio",path:`media/${job.output.id}.mp3`,bytes});return {artifact:artifactRefSchema.parse({...job.output,digest:record.sha256}),path:record.path,size:record.size,probe:{format:{duration:2,format_name:"mp3"},streams:[{codec_type:"audio" as const,codec_name:"mp3",channels:1,sample_rate:48000}]}};});
    const nativeInput={frame_index:0,job,inputs:[speech,second].map(row=>({artifact:row.artifact,proof:row.generation_proof!}))},result=await produced.native(nativeInput,execute,signal),sources=new DesktopPipelineSourceOwner(options as never),source={kind:"current-produced" as const,artifact:result.artifact,proof:result.generation_proof,target:{frame_index:0,shot_id:plan.document.shots[0]!.id,input_role:"driving_audio" as const}},copy=await sources.materializeProduced(source,signal);
    expect((await resources.resolve(copy.generation_resource)).bytes).toEqual(bytes);expect(await sources.materializeProduced(source,signal,true)).toEqual(copy);expect(await produced.native(nativeInput,execute,signal)).toEqual(result);expect(execute).toHaveBeenCalledOnce();expect(perform).toHaveBeenCalledTimes(2);return;
   }
   const sources=new DesktopPipelineSourceOwner(options as never),source={kind:"current-produced" as const,artifact:speech.artifact,proof:speech.generation_proof!,target:{frame_index:0,shot_id:plan.document.shots[0]!.id,input_role:"driving_audio" as const}},copy=await sources.materializeProduced(source,signal);
   expect((await resources.resolve(copy.generation_resource)).bytes).toEqual(bytes);expect(await sources.materializeProduced(source,signal,true)).toEqual(copy);expect(await produced.workflowSpeech(workflowRequest,perform,signal)).toEqual(speech);expect(perform).toHaveBeenCalledOnce();
   (state.operations[0]!.provider_calls[0] as {status:string}).status="unknown";await expect(sources.materializeProduced(source,signal,true)).rejects.toThrow();expect(perform).toHaveBeenCalledOnce();return;
  }
  const dispatch=vi.fn(()=>publish());
  if(mode==="missing-publication"){
   await publish();await expect(produced.speech({task_id,frame_index:0,part_index:0,request:actual},dispatch,signal)).rejects.toThrow(/unavailable/);expect(dispatch).not.toHaveBeenCalled();return;
  }
  const speech=await produced.speech({task_id,frame_index:0,part_index:0,request:actual},dispatch,signal),sources=new DesktopPipelineSourceOwner(options as never),source={kind:"current-produced" as const,artifact,proof:speech.generation_proof,target:{frame_index:0,shot_id:plan.document.shots[0]!.id,input_role:"driving_audio" as const}};
  if(mode==="same-byte-outputs"){
   const secondRequest={...actual,correlation_id:`correlation_${"1".padStart(12,"0")}${"0".repeat(12)}sp`,text:plan.effective.shots[1]!.text},secondArtifact={...artifact,id:`art_${"d".repeat(26)}`};
   const second=await produced.speech({task_id,frame_index:1,part_index:0,request:secondRequest},()=>publish(secondRequest,secondArtifact),signal);
   const copy=await sources.materializeProduced({...source,artifact:secondArtifact,proof:second.generation_proof,target:{...source.target,frame_index:1,shot_id:plan.document.shots[1]!.id}},signal);expect(copy.artifact.digest).toBe(artifact.digest);
  }
  const first=await sources.materializeProduced(source,signal);expect((await resources.resolve(first.generation_resource)).bytes).toEqual(bytes);expect((await artifacts.list(task_id)).filter(r=>r.sha256===digest)).toHaveLength(mode==="same-byte-outputs"?4:2);
  expect(await sources.materializeProduced(source,signal,true)).toEqual(first);expect(dispatch).toHaveBeenCalledOnce();
  expect(await produced.speech({task_id,frame_index:0,part_index:0,request:actual},dispatch,signal)).toEqual(speech);expect(dispatch).toHaveBeenCalledOnce();
  if(speech.generation_proof.kind!=="provider-result")throw Error("Expected original provider proof");
  const store=new FilePipelineSourceStore(root),publication=await store.creationProviderPublication(`publication_${hash([run,owner.request_digest,speech.generation_proof.call_id])}`);expect(publication!.record.path).toBe(speech.path);
  await expect(store.publishCreationProvider({...publication!,record:{...publication!.record,path:"speech/wrong.wav" as never}})).rejects.toThrow(/conflict/);
  await expect(sources.materializeProduced({...source,target:{...source.target,frame_index:1,shot_id:plan.document.shots[1]!.id}},signal)).rejects.toThrow();
  (state.operations[0]!.provider_calls[0] as {status:string}).status="unknown";
  await expect(produced.speech({task_id,frame_index:0,part_index:0,request:actual},dispatch,signal)).rejects.toThrow(/unavailable/);expect(dispatch).toHaveBeenCalledOnce();
  (state.operations[0]!.provider_calls[0] as {status:string}).status="succeeded";
  await writeFile(join(tasksRoot,task_id,speech.path),new Uint8Array([9,9,9]));
  await expect(sources.materializeProduced(source,signal,true)).rejects.toThrow();expect(dispatch).toHaveBeenCalledOnce();
 }finally{await rm(root,{recursive:true,force:true});}
});
