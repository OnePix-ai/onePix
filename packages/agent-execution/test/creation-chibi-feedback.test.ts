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
   shots:confirmedIds.map((id,i)=>({id,caption:i===5?"侣鱼虾而友麋鹿。":"",selected_visual:refs[i]})),
   timeline:{clips:confirmedIds.map((id,i)=>({id:`clip-${id}`,shot_id:id,artifact:refs[i],start_frame:clock[i],duration_frames:durations[i],source_in_frame:0})),transitions:[]},
   artifacts:[...new Map(refs.map((ref,i)=>[ref.id,{...ref,kind:i<adopted?"video":"image",content:{kind:i<adopted?"video":"image"}}])).values()],audio_tracks:[],resource_bindings:[],
 } as unknown as VideoCreationDocumentV2;
 return {document,production_phase:{production:{effective:{shots:confirmedIds.map(id=>({id,visual_motion:{kind:"native_video"}}))}}}} as unknown as CreationStateV2;
}

describe("Red Cliff feedback and continuation replay",()=>{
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
 it("binds screenshot feedback to its exact render and does not relocate a stale or ambiguous render",async()=>{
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
  const store={getDocument:async()=>archived};
  await expect(feedbackFocusForState(state,request,store)).resolves.toMatchObject({shot_ids:["chibi-04a"]});
  document.timeline.clips[0]!.source_in_frame=1;
  await expect(feedbackFocusForState(state,request,store)).resolves.toBeUndefined();
  expect(deriveFeedbackFocus(document,{text:"把 47-49s 的对白和字幕补上"})).toEqual({kind:"mixed",frames:[1410,1470],shot_ids:["chibi-03b"]});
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
});
