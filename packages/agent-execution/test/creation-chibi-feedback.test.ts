import { describe, expect, it } from "vitest";
import type { CreationStateV2 } from "@onepix/application";
import { artifactRefSchema, taskMessageImagesSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import { assertFocusedFeedbackRevision, deriveFeedbackFocus, feedbackFocusForState, projectProductionContinuation } from "../src/creation-feedback-scope.js";

// The real Red Cliff work at revision 11 has this 30 fps timeline. The
// original sealed Standard intent calls for motion on all eighteen shots.
const confirmedIds = ["01", "02a", "02b", "03a", "03b", "04a", "04b", "05a", "05b", "06a", "06b", "07a", "07b", "08a", "08b", "08c", "09a", "09b"].map(id=>`chibi-${id}`);
const durations = [150,330,360,360,390,330,330,330,360,270,300,360,390,300,300,330,240,150];
// Preserve the actual source clock rather than depending on a clip index.
const clock = durations.map((_,i)=>durations.slice(0,i).reduce((a,b)=>a+b,0));
function example(adopted=7):CreationStateV2 {
 const refs=confirmedIds.map((_,i)=>({id:i<adopted?`original-${i}`:"storyboard-proxy",revision:1}));
 const document={
   work_kind:"video",id:"chibi-replay",revision:11,brief:{output:{fps:{numerator:30,denominator:1},duration_frames:5580}},
   shots:confirmedIds.map((id,i)=>({id,duration_frames:durations[i],caption:i===5?"侣鱼虾而友麋鹿。":"",selected_visual:refs[i]})),
   timeline:{clips:confirmedIds.map((id,i)=>({id:`clip-${id}`,shot_id:id,artifact:refs[i],start_frame:clock[i],duration_frames:durations[i],source_in_frame:0})),transitions:[]},
   artifacts:[...new Map(refs.map((ref,i)=>[ref.id,{...ref,kind:i<adopted?"video":"image",content:{kind:i<adopted?"video":"image"}}])).values()],audio_tracks:[],resource_bindings:[],
 } as unknown as VideoCreationDocumentV2;
 return {document,production_phase:{production:{work:{id:document.id,revision:document.revision},effective:{shots:confirmedIds.map((id,index)=>({id,duration_frames:durations[index],visual_motion:{kind:"native_video"}}))}}}} as unknown as CreationStateV2;
}

describe("Red Cliff feedback and continuation replay",()=>{
 it("keeps the work-wide delivery FPS outside timecoded caption feedback",()=>{
  const before=example().document as VideoCreationDocumentV2;
  before.delivery_fps={numerator:60000,denominator:1001};
  const focus=deriveFeedbackFocus(before,{text:"修正 0:57 的字幕"});
  expect(focus).toMatchObject({frames:[1710],kind:"caption"});
  const after=structuredClone(before);
  after.shots[5]!.caption="侣鱼虾而友麋鹿。";
  expect(()=>assertFocusedFeedbackRevision(before,after,focus)).not.toThrow();
  after.delivery_fps={numerator:24,denominator:1};
  expect(()=>assertFocusedFeedbackRevision(before,after,focus)).toThrow("feedback_scope_exceeded");
 });

 it("interprets the 0:57 sound feedback inside shot 04a and confines edits to it",()=>{
  const before=example().document as VideoCreationDocumentV2;
  const focus=deriveFeedbackFocus(before,{text:"把 0:57 的‘侣鱼’读音修正，再复核其他对白"});
  expect(focus).toMatchObject({frames:[1710],shot_ids:["chibi-04a"],kind:"audio"});
  const after=structuredClone(before);
  after.timeline.clips[0]!.source_in_frame=1;
  expect(()=>assertFocusedFeedbackRevision(before,after,focus)).toThrow("feedback_scope_exceeded");
  const good=structuredClone(before);
  good.audio_tracks=[{id:"repair",role:"dialogue",locked:false,clips:[{id:"repair-phrase",artifact:{id:"replacement",revision:1},start_frame:1710,duration_frames:14,source_in_frame:0,gain:1}]}];
  expect(()=>assertFocusedFeedbackRevision(before,good,focus)).not.toThrow();
 });
 it("protects audio outside the explicitly requested 47–49s interval even inside the same shot",()=>{
  const before=example().document as VideoCreationDocumentV2;
  const focus=deriveFeedbackFocus(before,{text:"把 47-49s 的音量调小"});
  const next=structuredClone(before);
  next.audio_tracks=[{id:"repair",role:"dialogue",locked:false,clips:[{id:"repair-phrase",artifact:{id:"replacement",revision:1},start_frame:1410,duration_frames:60,source_in_frame:0,gain:1}]}];
  expect(()=>assertFocusedFeedbackRevision(before,next,focus)).not.toThrow();
  next.audio_tracks[0]!.clips[0]!.start_frame=1470;
  expect(()=>assertFocusedFeedbackRevision(before,next,focus)).toThrow("feedback_scope_exceeded");
 });
 it("admits the 29s gain change on a crossing clip only when its envelope outside the focused shot is identical",()=>{
  const before=example().document as VideoCreationDocumentV2;
  const focus=deriveFeedbackFocus(before,{text:"把 29 秒声音太小的那句调大"});
  expect(focus).toEqual({frames:[870],shot_ids:["chibi-03a"],kind:"audio"});
  const later=[{frame:1200,gain:1},{frame:1296,gain:0.8},{frame:1400,gain:1}];
  before.audio_tracks=[{id:"mix",role:"source",locked:false,clips:[
   {id:"long-source",artifact:{id:"native-mix",revision:2},start_frame:0,duration_frames:5580,source_in_frame:0,gain:0.75,gain_envelope:later},
  ]}];
  const after=structuredClone(before),clip=after.audio_tracks[0]!.clips[0]!;
  clip.gain_envelope=[{frame:870,gain:1},{frame:871,gain:1.4},{frame:898,gain:1.4},{frame:899,gain:1},...later];
  expect(()=>assertFocusedFeedbackRevision(before,after,focus)).not.toThrow();
  const leak=structuredClone(after);
  leak.audio_tracks[0]!.clips[0]!.gain_envelope!.find(point=>point.frame===1200)!.gain=0.99;
  expect(()=>assertFocusedFeedbackRevision(before,leak,focus)).toThrow("feedback_scope_exceeded");
  const widerGain=structuredClone(after);
  widerGain.audio_tracks[0]!.clips[0]!.gain=0.9;
  expect(()=>assertFocusedFeedbackRevision(before,widerGain,focus)).toThrow("feedback_scope_exceeded");
  before.audio_tracks[0]!.locked=true;
  after.audio_tracks[0]!.locked=true;
  expect(()=>assertFocusedFeedbackRevision(before,after,focus)).toThrow("feedback_scope_exceeded");
 });
 it("[agent-perf] binds screenshot feedback to its exact render and does not relocate a stale or ambiguous render",async()=>{
  const state=example();
  const document=state.document as VideoCreationDocumentV2;
  const output=artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,kind:"video",task_id:"task_red_cliff",digest:"b".repeat(64)});
  const images=taskMessageImagesSchema.parse([{reference:{schema_version:1,id:`agent_file_${"e".repeat(32)}`,digest:"b".repeat(64),display_name:"Frame.png",kind:"image",scope:{kind:"global"}},media_type:"image/png",frame:{artifact:output,document_revision:11,timestamp_ms:57000,frame_index:1710,fps:30,width:1920,height:1080}}]);
  const request={text:"修正这里的发音",images};
  expect(deriveFeedbackFocus(document,request,[output])).toEqual({kind:"audio",frames:[1710],shot_ids:["chibi-04a"]});
  expect(deriveFeedbackFocus(document,request)).toBeUndefined();
  state.session={task_session_id:`task_session_${"a".repeat(26)}`} as CreationStateV2["session"];
  state.quality_reports=[{report_id:"report_red_cliff",report_digest:"a".repeat(64),document_revision:11,output}];
  const archived=structuredClone(document);
  document.revision=12;
  let reads = 0;
  const store={getDocument:async()=>{ reads++; return archived; }};
  const next = structuredClone(images[0]!);
  next.frame!.frame_index = 1725;
  next.frame!.timestamp_ms = 57500;
  await expect(feedbackFocusForState(state,{...request,images:[...images, next]},store)).resolves.toMatchObject({shot_ids:["chibi-04a"],frames:[1710,1725]});
  expect(reads).toBe(1);
  document.timeline.clips[0]!.source_in_frame=1;
  await expect(feedbackFocusForState(state,request,store)).resolves.toBeUndefined();
  expect(reads).toBe(2);
  expect(deriveFeedbackFocus(document,{text:"把 47-49s 的对白和字幕补上"})).toEqual({kind:"mixed",frames:[1410,1470],shot_ids:["chibi-03b"],audio_ranges:[{start_frame:1410,duration_frames:60}]});
  expect(deriveFeedbackFocus(document,{text:"把 57 秒的对白和全片音量都调一下"})).toBeUndefined();
 });
 it("uses the adopted revision and counts storyboard stills as pending motion",()=>{
  const original=projectProductionContinuation(example());
  expect(original).toMatchObject({document_revision:11,reuse:expect.any(Array),next:{shot_id:"chibi-05a",start_frame:2250}});
  expect(original?.reuse).toHaveLength(7);
  expect(original?.pending).toHaveLength(11);
  const later=projectProductionContinuation(example(8));
  expect(later?.reuse).toHaveLength(8);
  expect(later?.pending).toHaveLength(10);
  expect(later?.next).toMatchObject({shot_id:"chibi-05b",start_frame:2580});
 });
 it("distinguishes placeholder, missing, held, and usable selections and stops the preview at the first gap",()=>{
  const state=example(8),document=state.document as VideoCreationDocumentV2;
  const proxy=document.artifacts.find(row=>row.id==="storyboard-proxy");
  if(proxy?.kind!=="image")throw Error("fixture requires a storyboard proxy");
  proxy.placeholder={schema_version:1,kind:"storyboard",phase_id:"storyboard"};
  document.timeline.clips=document.timeline.clips.filter(clip=>clip.shot_id!=="chibi-06a");
  const later=document.timeline.clips.find(clip=>clip.shot_id==="chibi-06b")!;
  later.artifact=document.shots[0]!.selected_visual!;
  const progress=projectProductionContinuation(state);
  expect(progress).toMatchObject({
   document_revision:11,export_ready:false,
   preview_prefix:{duration_frames:2580,shot_ids:confirmedIds.slice(0,8)},
   next:{shot_id:"chibi-05b",start_frame:2580},
  });
  expect(progress?.shots).toEqual(expect.arrayContaining([
   expect.objectContaining({shot_id:"chibi-05a",status:"ready_video",source_work:{id:"original-7",revision:1}}),
   expect.objectContaining({shot_id:"chibi-05b",status:"placeholder"}),
   expect.objectContaining({shot_id:"chibi-06a",status:"missing"}),
   expect.objectContaining({shot_id:"chibi-06b",status:"hold"}),
  ]));
  expect(progress?.pending).toEqual(expect.arrayContaining([expect.objectContaining({shot_id:"chibi-06a",start_frame:2940})]));
 });
 it("reuses beyond a hole, previews the contiguous beginning, and only declares exact full coverage ready",()=>{
  const state=example(18),document=state.document as VideoCreationDocumentV2;
  expect(projectProductionContinuation(state)).toMatchObject({export_ready:true,preview_prefix:{duration_frames:5580}});
  document.timeline.clips=document.timeline.clips.filter(clip=>clip.shot_id!=="chibi-05b");
  const progress=projectProductionContinuation(state);
  expect(progress?.reuse).toHaveLength(17);
  expect(progress).toMatchObject({export_ready:false,next:{shot_id:"chibi-05b"},preview_prefix:{duration_frames:2580}});
  expect(projectProductionContinuation({document})?.next?.shot_id).toBe("chibi-05b");
 });
 it("reuses the source picture while keeping a custom source mix out of the simple audio request",()=>{
  const state=example(),document=state.document as VideoCreationDocumentV2,clip=document.timeline.clips[0]!;
  const sound={...clip,id:"source_clip",gain:0.65,gain_envelope:[{frame:0,gain:0.5},{frame:100,gain:1}]};
  const {shot_id: _shotId,...audio}=sound;
  document.audio_tracks=[{id:`source_${clip.shot_id}`,role:"source",locked:false,clips:[audio]}];
  const plan=state.production_phase!.production!;
  plan.effective.shots[0]!.source_audio={gain:1,locked:false};
  const reused=projectProductionContinuation(state)?.reuse[0];
  expect(reused?.source_work).toEqual(clip.artifact);
  expect(reused?.source_audio).toBeUndefined();
 });
 it("counts a shot with discontinuous source trims as ready without asking to regenerate it",()=>{
  const state=example(18),document=state.document as VideoCreationDocumentV2;
  const first=document.timeline.clips[0]!;
  document.timeline.clips.splice(0,1,
    {...first,id:"first_part",duration_frames:70},
    {...first,id:"second_part",start_frame:70,duration_frames:80,source_in_frame:200},
  );
  const progress=projectProductionContinuation(state);
  expect(progress).toMatchObject({export_ready:true,preview_prefix:{duration_frames:5580},pending:[],shots:[expect.objectContaining({shot_id:first.shot_id,status:"ready_video"}),...confirmedIds.slice(1).map(id=>expect.objectContaining({shot_id:id,status:"ready_video"}))]});
  expect(progress?.reuse.some(shot=>shot.shot_id===first.shot_id)).toBe(false);
 });
 it("does not preview a suffix that starts at zero when the first storyboard shot is missing",()=>{
  const state=example(18),document=state.document as VideoCreationDocumentV2;
  document.timeline.clips.shift();
  for(const clip of document.timeline.clips)clip.start_frame-=150;
  const progress=projectProductionContinuation(state);
  expect(progress?.preview_prefix).toBeUndefined();
  expect(progress?.next?.shot_id).toBe(confirmedIds[0]);
  expect(progress?.reuse).toHaveLength(17);
 });
 it("does not restore absent audio on an adopted ready video from the old production plan",()=>{
  const state=example(),document=state.document as VideoCreationDocumentV2;
  state.production_phase!.production!.effective.shots[0]!.source_audio={gain:1,locked:false};
  const reused=projectProductionContinuation(state)?.reuse[0];
  expect(reused?.source_work).toEqual(document.shots[0]!.selected_visual);
  expect(reused?.source_audio).toBeUndefined();
 });
 it("uses the current adopted shot order and trims after a historical production plan",()=>{
  const state=example(18),document=state.document as VideoCreationDocumentV2;
  document.revision=12;
  const first=document.shots.shift()!;
  document.timeline.clips.shift();
  for(const clip of document.timeline.clips)clip.start_frame-=first.duration_frames;
  document.brief.output.duration_frames-=first.duration_frames;
  const progress=projectProductionContinuation(state);
  expect(progress).toMatchObject({export_ready:true,pending:[],preview_prefix:{shot_ids:confirmedIds.slice(1),duration_frames:5430}});
 });
});
