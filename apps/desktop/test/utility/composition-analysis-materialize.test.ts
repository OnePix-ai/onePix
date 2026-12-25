import {it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,resourceRefSchema,taskMetadataSchema} from "@onepix/domain";
import {creationAssetAnalysisInputSchema} from "@onepix/application";
import {FileWorkspaceOwnerStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore} from "@onepix/persistence";
import {encodeDialogueWav,inspectDialogueWav} from "@onepix/media/node";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {createUtilityAssetAnalysisTaskServiceFactory} from "../../src/utility/task-session/creation-asset-analysis.js";
const now="2026-10-02T00:00:00Z",id=`task_session_${"a".repeat(26)}`,taskId="task_analysis",clock={now:()=>new Date(now)},signal=new AbortController().signal;
async function fixture(mode:"video"|"transcription"="video",audio_range?:{start_ms:number;end_ms:number},silence=false,splitCaptionShot=false){
 const root=await mkdtemp(join(tmpdir(),"quality-analysis-source-")),tasksRoot=join(root,"tasks"),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),document=creationFixture();
 if(audio_range){
  document.brief.output.duration_frames=2700;
  document.shots.forEach((shot,index)=>{
   shot.duration_frames=900;
   Object.assign(document.timeline.clips[index]!,{start_frame:index*900,duration_frames:900});
  });
  Object.assign(document.shots[1]!,{caption:"侣鱼虾而友麋鹿",caption_timing:{start_frame:525,duration_frames:30}});
  document.shots[2]!.caption="Next shot";
  if(splitCaptionShot){
   const clip=document.timeline.clips[1]!;
   document.timeline.clips.splice(1,1,
    {...clip,duration_frames:540},
    {...clip,id:"clip_2_second",start_frame:clip.start_frame+540,duration_frames:360});
  }
 }
 await workspaces.create({schema_version:1,task_id:taskId,created_at:now,updated_at:now,display_title:"Actual analysis copy control",output_policy:"global"});
 await new FileWorkspaceOwnerStore(root).create({schema_version:2,session_id:id,original_sha256:hash("original"),source:"initialization",source_operation_id:"original",task_id:"task_workspace",root_id:"root_global",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,scope:{kind:"global"},created_at:now,writable_prefixes:[],revision:0,revoked:false});
 const bytes=new TextEncoder().encode("exact controlled published bytes"),sha=createHash("sha256").update(bytes).digest("hex"),artifact={schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_producer",kind:"video",digest:sha};
 const source={kind:"composition-publication",artifact,proof:{schema_version:1,task_session_id:id,scope:{kind:"global"},work:{id:document.id,revision:0,digest:hash(document),render_input_digest:hash(document)},publication:{kind:"pipeline-run",owner_id:"owner",owner_digest:hash("owner"),parent_operation_id:"producer",admission_digest:hash("producer"),receipt:{schema_version:1,id:`res_${"r".repeat(26)}`,task_id:"task_producer",digest:hash("receipt")}},record:{schema_version:1,task_id:"task_producer",kind:"video",path:"original.mp4",sha256:sha,size:bytes.length,created_at:now}}};
 const selection={model_id:"vision",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"provider"},scope={task_session_id:id,work_id:document.id,modes:[mode],limits:DEFAULT_CREATION_ANALYSIS_LIMITS,selections:{vision:selection,transcription:selection}};
 const input=creationAssetAnalysisInputSchema.parse({comparisons:[],schema_version:2,source,mode,question:"Review exact samples",selection,...(audio_range?{audio_range}:{}),authorization_digest:hash(scope),limits:scope.limits,deadline:"2026-10-02T00:01:00Z"});
 await new FsTaskStore(tasksRoot).saveMetadata(taskId,taskMetadataSchema.parse({task_id:taskId,status:"running",input,created_at:now}));
 const admission={task_id:taskId,task_session_id:id,operation_id:"analysis",source:{kind:"direct"},scope:"global",document,request:{pipeline_id:"asset.analysis",input},analysis_scope:scope,workspace_output_owner:{original_sha256:hash("original")},input_digest:hash({pipeline_id:"asset.analysis",input}),identity_digest:hash("admission"),input_revision:0,budget:{max_calls:1,max_cost_microunits:0}};
 let allowed=true,elapsed=0;const operation={id:"analysis",status:"running",dispatched_at:now,input_digest:admission.input_digest,authorization:creationAdmissionAuthorization(admission as never),provider_calls:[] as unknown[]},state={document,session:{scope:"global"},operations:[operation]};
 const events: import("@onepix/agent-contracts").CreationJournalEventV2[] = [];
 const visit=vi.fn(async (_id:string,read:(event:typeof events[number])=>void)=>events.forEach(read));
 const readCommittedEventCount=vi.fn(async()=>events.length);
 // Current entry/admission/publication readers are controlled boundaries here; copy uses the actual guarded store.
 const verifySource=vi.fn(async(actual:unknown,work:unknown,active:AbortSignal)=>{active.throwIfAborted();if(!allowed)throw Error("publication_revoked");expect(actual).toEqual(input.source);expect(work).toEqual(document);return {source:input.source,bytes,mediaType:"video/mp4"};});
 const entry={dependencies:{root,clock:{now:()=>new Date(clock.now().getTime()+elapsed)},workspaces,metadata:{get:async()=>({output_policy:"global"})},tasks:{loadRun:async()=>({status:"running",origin:{kind:"creation",operation_id:"analysis",task_session_id:id},created_at:now}),loadMetadata:async()=>({input,created_at:now})},quality:{verifyAnalysisSource:verifySource}},originalAdmission:async()=>admission,sessions:{get:async()=>state},journal:{visit,readCommittedEventCount}};
 const media={async executeAnalysisSource(job:{start_sample:number;end_sample:number;video:{digest:string}},inputBytes:Uint8Array){
  expect(inputBytes).toEqual(bytes);expect(job.video.digest).toBe(sha);
  const pcm=new Int16Array(job.end_sample-job.start_sample);if(!silence)pcm[0]=32;
  return {kind:"extracted-audio-range",source_digest:sha,start_sample:job.start_sample,end_sample:job.end_sample,sample_rate:48000,bytes:encodeDialogueWav(pcm,48000)};
 }};
 const lease={resolveTranscription:()=>({async transcribe(request:import("@onepix/model-ports").AudioTranscriptionRequest){
  const extracted=await resources.resolve(resourceRefSchema.parse(request.audio),signal);expect(extracted.mediaType).toBe("audio/wav");expect(inspectDialogueWav(extracted.bytes).samples).toBe(96000);
  const output={adapter:{id:"fixture-asr",version:"1.0.0"},diagnostics:[],transcript:"侣鱼虾而友麋鹿"};
  const request_digest=hash(request),call_id="fixture-provider-call";
  const result_ref=await resources.putJson(taskId,{call_id,request_digest,provider_task_id:taskId,output},signal);
  operation.provider_calls.push({id:call_id,request_digest,provider_task_id:taskId,capability:"transcription",status:"succeeded",result_ref});
  return output;
 }})};
 const factory=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>entry as never,resources,media:media as never}),analysis=factory.create(lease as never).services.analysis;
 return {root,resources,input,analysis,bytes,operation,visit,verifySource,expire:()=>elapsed=60_000,revoke:()=>allowed=false,
  cancel:()=>events.push({schema_version:2,task_session_id:id,event_id:"cancelled",sequence:events.length,timestamp:now,stage:"final",document_revision:0,payload:{type:"control.notice",text:"The user cancelled future progression."}})};
}

it("reuses the validated journal during intermediate writes and rechecks a committed cancellation",async()=>{
 const stable=await fixture();
 await stable.analysis.materialize(taskId,stable.input,signal);
 expect(stable.visit).toHaveBeenCalledTimes(1);

 const changed=await fixture(),put=changed.resources.putDerivedMedia.bind(changed.resources);
 vi.spyOn(changed.resources,"putDerivedMedia").mockImplementationOnce(async (...args)=>{changed.cancel();return put(...args);});
 await expect(changed.analysis.materialize(taskId,changed.input,signal)).rejects.toThrow("creation_original_cancelled");
 expect(changed.visit).toHaveBeenCalledTimes(2);
});

it("validates a cancellation committed while the journal snapshot was being checked",async()=>{
 const h=await fixture();
 h.visit.mockImplementationOnce(async()=>{h.cancel();});
 await expect(h.analysis.materialize(taskId,h.input,signal)).rejects.toThrow("creation_original_cancelled");
 expect(h.visit).toHaveBeenCalledTimes(2);
 expect(h.verifySource).not.toHaveBeenCalled();
});

it("uses the sealed deadline for analysis source validation and reports expiration before further work",async()=>{
 const h=await fixture("transcription",{start_ms:47000,end_ms:49000},true);
 const proof=await h.analysis.materialize(taskId,h.input,signal);
 await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(h.verifySource.mock.lastCall?.[2]).not.toBe(signal);
 const reads=h.verifySource.mock.calls.length;
 h.expire();
 await expect(h.analysis.analyze(taskId,h.input,proof,signal)).rejects.toMatchObject({message:"Asset analysis exceeded its time limit",code:"WORKFLOW_FAILED",retryable:false});
 expect(h.verifySource).toHaveBeenCalledTimes(reads);
});
it("copies exact composition bytes into the actual analysis task and refuses a video transcription",async()=>{
 const h=await fixture(),proof=await h.analysis.materialize(taskId,h.input,signal);
 expect(proof.source.kind).toBe("composition-publication");expect(proof.target.task_id).toBe(taskId);expect(proof.target.id).toMatch(/^res_/);expect(proof.role).toBe("analysis-input");expect((await h.resources.resolve(proof.target,signal)).bytes).toEqual(h.bytes);
 h.revoke();await expect(h.analysis.materialize(taskId,h.input,signal)).rejects.toThrow("publication_revoked");
 const audio=await fixture("transcription");await expect(audio.analysis.materialize(taskId,audio.input,signal)).rejects.toThrow(/mode/);
});
it("sends only the extracted WAV and retains its exact source interval without claiming word timings",async()=>{
 const h=await fixture("transcription",{start_ms:47000,end_ms:49000}),proof=await h.analysis.materialize(taskId,h.input,signal);
 expect(proof).toMatchObject({media_type:"audio/wav",source_audio_range:{start_sample:2256000,end_sample:2352000,sample_rate:48000}});
 expect(proof.target.digest).not.toBe(h.input.source.kind==="composition-publication"?h.input.source.artifact.digest:undefined);
 const output=await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(await h.analysis.verify(taskId,h.input,output,signal)).toMatchObject({mode:"transcription",text:"侣鱼虾而友麋鹿",coverage:{kind:"audio-interval",complete:false},audio_range:{work_revision:0,transcript_timing:"untimed",range:proof.source_audio_range,authored_caption_count:1,authored_captions:[{shot_id:"shot_2",start_frame:1425,end_frame:1455,text:"侣鱼虾而友麋鹿"}]}});
 await expect(h.analysis.analyze(taskId,h.input,{...proof,source_audio_range:{start_sample:0,end_sample:96000,sample_rate:48000}},signal)).rejects.toThrow(/materialization/);
});
it("does not call the transcription provider for an exactly silent review interval",async()=>{
 const h=await fixture("transcription",{start_ms:47000,end_ms:49000},true),proof=await h.analysis.materialize(taskId,h.input,signal);
 const output=await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(await h.analysis.verify(taskId,h.input,output,signal)).toMatchObject({basis:"deterministic-extraction",provider_result_refs:[],audio_range:{transcript_timing:"not-assessed",peak_dbfs:null,rms_dbfs:null}});
 expect(h.operation.provider_calls).toEqual([]);
});
it("separates cue-level digital silence from an otherwise audible interval and an untimed transcript",async()=>{
 const h=await fixture("transcription",{start_ms:47000,end_ms:49000});
 const proof=await h.analysis.materialize(taskId,h.input,signal),output=await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(await h.analysis.verify(taskId,h.input,output,signal)).toMatchObject({audio_range:{
  transcript_timing:"untimed",caption_text_comparison:"normalized-match",
  authored_captions:[{shot_id:"shot_2",signal:{start_sample:2280000,end_sample:2328000,fully_covered:true,digital_silence:true,peak_dbfs:null,rms_dbfs:null}}],
 }});
});
it("marks a cue truncated by an audio review and declines to infer word or mouth alignment",async()=>{
 const h=await fixture("transcription",{start_ms:48000,end_ms:50000});
 const proof=await h.analysis.materialize(taskId,h.input,signal),output=await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(await h.analysis.verify(taskId,h.input,output,signal)).toMatchObject({audio_range:{
  transcript_timing:"untimed",caption_text_comparison:"not-assessed",
  authored_captions:[{signal:{start_sample:2304000,end_sample:2328000,fully_covered:false,digital_silence:false,peak_dbfs:expect.any(Number)}}],
 }});
});
it("projects one authored cue on the shot clock when visual clips split inside the caption",async()=>{
 const h=await fixture("transcription",{start_ms:47000,end_ms:67000},true,true),proof=await h.analysis.materialize(taskId,h.input,signal);
 const output=await h.analysis.analyze(taskId,h.input,proof,signal);
 expect(await h.analysis.verify(taskId,h.input,output,signal)).toMatchObject({audio_range:{
  authored_caption_count:2,authored_captions:[
   {shot_id:"shot_2",start_frame:1425,end_frame:1455,text:"侣鱼虾而友麋鹿"},
   {shot_id:"shot_3",start_frame:1800,end_frame:2700,text:"Next shot"},
  ],
 }});
});
it("refuses a cancelled original analysis before publication",async()=>{
 const h=await fixture();Object.assign(h.operation,{cancel_requested_at:now});await expect(h.analysis.materialize(taskId,h.input,signal)).rejects.toThrow(/not_live/);
});
