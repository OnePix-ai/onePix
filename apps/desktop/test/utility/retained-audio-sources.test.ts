import {it,expect} from "vitest";
import * as retained from "../../src/utility/composition/retained-audio-sources.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {defaultProductionPhasePolicy,pipelineSourceMaterializationSchema} from "@onepix/application";
import {pipelineRunCompositionFixture} from "../../../../packages/application/test/pipeline-run-composition-fixture.js";
const signal=new AbortController().signal;
function fixture(){
 const document=creationFixture();const content={schema_version:1,id:"art_audio",task_id:"task_original",kind:"audio",digest:"a".repeat(64)};
 document.artifacts.push({id:"background",revision:0,kind:"audio",digest:content.digest,content,dependencies:[]} as never);
 document.audio_tracks=[{id:"locked_background",role:"music",locked:true,clips:[{id:"clip_bg",artifact:{id:"background",revision:0},start_frame:0,duration_frames:120,source_in_frame:0,gain:0.15}]}];
 return document;
}
it("copies an original retained audio target and keeps exact track/clip/role without changing work",async()=>{
 const document=fixture(),before=structuredClone(document),calls:unknown[]=[];
 const result=await retained.prepareRetainedAudioSources(document,before,[],async source=>{calls.push(source);return {artifact:{...(document.artifacts.at(-1)! as Extract<typeof document.artifacts[number],{kind:"audio"}>).content,task_id:"task_generation"},record:{path:"assets/copied.wav"},evidence:{kind:"audio"},materializations:[{id:"res_proof"}]} as never;},signal);
 expect(calls).toEqual([{kind:"creation-work",original:{id:"background",revision:0},target:{role:"audio",track_id:"locked_background",clip_id:"clip_bg",audio_role:"music"}}]);
 expect(result).toHaveLength(1);expect(result[0]!.original).toEqual({id:"background",revision:0,digest:"a".repeat(64)});expect(document).toEqual(before);
 expect(await retained.prepareRetainedAudioSources(document,before,result,async()=>{throw Error("duplicate copy");},signal)).toEqual(result);
});
it("rejects same logical binding with wrong bytes and original target changes before copying",async()=>{
 const document=fixture();let calls=0;const copy=async()=>{calls++;throw Error("copy");};
 await expect(retained.prepareRetainedAudioSources(document,document,[{original:{id:"background",revision:0,digest:"b".repeat(64)}}] as never,copy,signal)).rejects.toThrow(/conflict/);
 const original=fixture();original.audio_tracks[0]!.clips[0]!.id="foreign";
 await expect(retained.prepareRetainedAudioSources(document,original,[],copy,signal)).rejects.toThrow(/original_target/);expect(calls).toBe(0);
});
it("reuses only exact original retained audio mappings in final work, never arbitrary missing visual sources",()=>{
 const document=fixture(),source={original:{id:"background",revision:0,digest:"a".repeat(64)},materializations:[{id:"res_proof"}]};
 const owner={document,sources:[source]};
 expect(retained.retainedAudioSource(document,document.artifacts.at(-1)!,owner as never)).toEqual(source);
 const changed=fixture();changed.audio_tracks[0]!.role="effect";
 expect(()=>retained.retainedAudioSource(changed,changed.artifacts.at(-1)!,owner as never)).toThrow(/target/);
 expect(retained.retainedAudioSource(document,document.artifacts[0]!,owner as never)).toBeUndefined();
});
it("deduplicates existing input BGM/effect mappings without replacing their exact bytes",async()=>{
 const document=fixture();document.audio_tracks.push({...structuredClone(document.audio_tracks[0]!),id:"effect",role:"effect",clips:[{...document.audio_tracks[0]!.clips[0]!,id:"effect_clip"}]});
 const source={original:{id:"background",revision:0,digest:"a".repeat(64)},artifact:{digest:"a".repeat(64)}};
 expect(await retained.prepareRetainedAudioSources(document,document,[source] as never,async()=>{throw Error("duplicate effect");},signal)).toEqual([source]);
});

function storyboardAudio(){
 const document=creationFixture(),shot=document.shots[2]!,artifact=document.artifacts[2]!;
 document.shots=[shot];document.brief.output.duration_frames=200;
 document.timeline.clips=[{...document.timeline.clips[2]!,start_frame:0}];
 document.audio_tracks=[{id:`source_${shot.id}`,role:"source",locked:true,clips:[{id:`source_clip_${shot.id}`,artifact:{id:artifact.id,revision:artifact.revision},start_frame:0,duration_frames:200,source_in_frame:0,gain:.6}]}];
 const resource={schema_version:1,task_id:"task_fixture",id:`res_${"r".repeat(26)}`,digest:artifact.digest};
 const input={production_phase:defaultProductionPhasePolicy(),text:"Original source audio",video_fps:30,authoring:{schema_version:1,narration:false,visual_kind:"video",shots:[{id:shot.id,visual_kind:"video",source:resource,duration_frames:200,source_audio:{gain:.6,locked:true}}]}};
 const request={schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input};
 const checkpoint={original_request:request,request_sha256:"request_digest",context:{task_id:"task_fixture",input,title:"Original source audio",narrations:["Original"],storyboard:{frames:[{index:0,narration:"Original"}]}}};
 const source={original:{id:artifact.id,revision:artifact.revision,digest:artifact.digest},artifact:artifact.content,record:{path:"sources/original.mp4"},materializations:[{id:"res_original_storyboard_proof"}]};
 const owner={document,sources:[source],phase:{kind:"storyboard",source_map:[{shot_id:shot.id,source:{id:artifact.id,revision:artifact.revision},treatment:"selected-source"}]},run:{task_id:"task_fixture",pipeline_id:"standard"},request,request_digest:"request_digest",checkpoint,checkpoint_digest:"checkpoint_digest",workspace:{task_id:"task_fixture"},workspace_root_digest:"root_digest"};
 const proof={phase:"storyboard",selection:{kind:"task-resource",ref:resource},source:{kind:"task-resource",ref:resource},intended:{artifact:source.artifact,path:source.record.path},run:owner.run,request,request_digest:owner.request_digest,checkpoint,checkpoint_digest:owner.checkpoint_digest,workspace:owner.workspace,workspace_root_digest:owner.workspace_root_digest};
 return {document,artifact,owner,source,proof};
}
function verifyStoryAudio(f:ReturnType<typeof storyboardAudio>,proofs:unknown[]=[f.proof]){
 return retained.assertRetainedAudioSourceProofs(f.document,f.artifact,f.owner as never,f.source as never,proofs as never);
}
it("retains native video source audio only through its exact original storyboard resource proof",()=>{
 const f=storyboardAudio(),before=structuredClone(f);
 expect(()=>verifyStoryAudio(f)).not.toThrow();expect(f).toEqual(before);
});
function originalCreationAudio(){
 const f=storyboardAudio(),base=pipelineRunCompositionFixture(),sha="a".repeat(64),operation="original_operation";
 if(f.artifact.kind!=="video")throw Error("fixture_native_video_required");
 const original={...f.artifact.content,task_id:`task_${"o".repeat(26)}`},copied={...original,task_id:base.run.task_id};
 f.artifact.content=original;
 const source={...f.source,artifact:copied},run={...base.run,origin:{kind:"creation",task_session_id:`task_session_${"s".repeat(26)}`,operation_id:operation}};
 const checkpoint={...base.checkpoint,completed_stage:"initialize_storyboard",next_stage:"prepare_production",original_request:base.request};
 const selection={kind:"creation-artifact",parent_operation_id:operation,admission_digest:sha,work:{id:f.document.id,revision:f.document.revision,digest:sha},original:{id:f.artifact.id,revision:f.artifact.revision},artifact:original,
  target:{role:"audio",track_id:f.document.audio_tracks[0]!.id,clip_id:f.document.audio_tracks[0]!.clips[0]!.id,audio_role:"source"},
  origin:{artifact:{id:f.artifact.id,revision:f.artifact.revision},producer_operation_id:operation,checkpoint_digest:sha}};
 const proof=pipelineSourceMaterializationSchema.parse({schema_version:1,id:"original_source_audio",phase:"storyboard",run,request:base.request,request_digest:base.request_digest,checkpoint,checkpoint_digest:base.checkpoint_digest,workspace:base.workspace,workspace_root_digest:base.workspace_root_digest,
  selection,source:{kind:"creation-artifact",artifact:original,selection,record:{schema_version:1,task_id:original.task_id,path:"sources/original.mp4",kind:"video",sha256:sha,size:12,created_at:base.run.created_at}},
  intended:{artifact:copied,path:source.record.path},creation_proof:{operation_id:operation,admission_digest:sha}});
 const owner={...base,run,checkpoint,document:f.document,sources:[source],phase:{kind:"storyboard",phase_id:"original_phase",source_map:[{shot_id:f.document.shots[0]!.id,source:{id:f.artifact.id,revision:f.artifact.revision},treatment:"selected-source"}]}};
 return {...f,owner,source,proof};
}
it("keeps the separately authorized exact creation-work audio target proof",()=>{
 const f=originalCreationAudio();expect(pipelineSourceMaterializationSchema.safeParse(f.proof).success).toBe(true);
 expect(()=>retained.assertRetainedAudioSourceProofs(f.document,f.artifact,f.owner as never,f.source as never,[f.proof])).not.toThrow();
});
it("never substitutes a valid creation-work visual proof for original audio permission",()=>{
 const f=originalCreationAudio();
 const selection={...f.proof.selection,target:{role:"visual",shot_id:f.document.shots[0]!.id}};
 const proof=pipelineSourceMaterializationSchema.parse({...f.proof,selection,source:{...f.proof.source,selection}});
 expect(()=>retained.assertRetainedAudioSourceProofs(f.document,f.artifact,f.owner as never,f.source as never,[proof])).toThrow("retained_audio_original_proof_mismatch");
});
it.each(["missing_receipt","missing_proof","foreign_resource","foreign_owner","foreign_work","foreign_root","changed_lock","changed_clock","changed_gain"] as const)("rejects retained storyboard source audio with %s",change=>{
 const f=storyboardAudio();let proofs:unknown[]=[f.proof];
 switch(change){
  case "missing_receipt":f.source.materializations=[];break;
  case "missing_proof":proofs=[];break;
  case "foreign_resource":f.proof.selection.ref={...f.proof.selection.ref,id:`res_${"x".repeat(26)}`};break;
  case "foreign_owner":f.proof.run={...f.proof.run,task_id:"task_foreign"};break;
  case "foreign_work":f.owner.document={...f.owner.document,id:"foreign_work"};break;
  case "foreign_root":f.proof.workspace_root_digest="foreign_root";break;
  case "changed_lock":f.document=structuredClone(f.document);f.document.audio_tracks[0]!.locked=false;break;
  case "changed_clock":f.document=structuredClone(f.document);f.document.audio_tracks[0]!.clips[0]!.duration_frames--;break;
  case "changed_gain":f.document=structuredClone(f.document);f.document.audio_tracks[0]!.clips[0]!.gain=.2;break;
 }
 expect(()=>verifyStoryAudio(f,proofs)).toThrow("retained_audio_original_proof_mismatch");
});
