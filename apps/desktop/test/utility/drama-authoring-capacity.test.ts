import {expect,it} from "vitest";
import {artifactRefSchema,creationShotRecipeSchema} from "@onepix/domain";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {productionFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {assertDramaAuthoringCapacity} from "../../../../packages/node-engine/src/internal/utility/short-drama/authoring-capacity.js";
function fixture(lines=2){
 const input=productionAuthoringFixture(),document=productionFixture().document,script=input.screenplay.value,template=script.scenes[0]!.utterances[0]!;
 script.scenes[0]!.utterances=Array.from({length:lines},(_,i)=>({...template,utterance_id:`line_${i}`,role_id:i%2?"B":"A",text:`sentence ${i}`}));
 for(const shot of input.shots)shot.dialogue_cues=[];
 for(const shot of input.shots.slice(1)){shot.visible_instance_ids=[...input.shots[0]!.visible_instance_ids];shot.start_states=structuredClone(input.shots[0]!.start_states);shot.end_states=structuredClone(input.shots[0]!.end_states);shot.views=structuredClone(input.shots[0]!.views);shot.speaker_targets=[{slot:"left",instance_id:input.characters[0]!.instance_id},{slot:"right",instance_id:input.characters[1]!.instance_id}];}
 input.shots[1]!.dialogue_cues=script.scenes[0]!.utterances.map(row=>({utterance_id:row.utterance_id,delivery:"on_screen"}));
 return{input,document,script};
}
it("accepts a small canonical scene without modifying authored work",()=>{
 const f=fixture(3),before=structuredClone(f);expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();expect(f).toEqual(before);
});
it("admits an unlocked ordinary draft caption with one dialogue owner without mutating authored text or timing",()=>{
 const f=fixture(1),shot=f.document.shots[1]!;shot.duration_frames=120;f.document.timeline.clips[1]!.duration_frames=120;f.document.timeline.clips[2]!.start_frame+=30;f.document.brief.output.duration_frames+=30;
 shot.caption="闪身步！";shot.caption_timing={start_frame:40,duration_frames:55};
 const before=structuredClone(f);expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();expect(f).toEqual(before);
});
it.each(["no dialogue owner","multiple dialogue owners","caption lock"])("refuses ambiguous ordinary draft caption projection: %s",reason=>{
 const f=fixture(reason==="multiple dialogue owners"?2:1),shot=f.document.shots[1]!;shot.caption="Keep authored words";
 if(reason==="no dialogue owner"){f.input.shots[1]!.dialogue_cues=[];f.input.shots[2]!.dialogue_cues=[{utterance_id:"line_0",delivery:"on_screen"}];}
 if(reason==="caption lock")shot.locked.caption=true;
 const before=structuredClone(f);expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_caption_conflict");expect(f).toEqual(before);
});
it("refuses to merge an independent recipe caption into the draft's sole dialogue owner",()=>{
 const f=fixture(1),shot=f.document.shots[1]!;shot.caption="Keep authored words";
 shot.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)},parameters:{},caption:"Independent subtitle",layout:{id:"fixture",description:"Explicit caption",layers:["media","caption"],regions:{media:{x:0,y:0,width:1,height:1},caption:{x:0.1,y:0.7,width:0.8,height:0.2}}},overrides:{}});
 const before=structuredClone(f);expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_caption_conflict");expect(f).toEqual(before);
});
it.each([20000,20001])("checks the projected dialogue caption text boundary before paid media: %i characters",length=>{
 const f=fixture(1);f.document.shots[1]!.caption="a".repeat(length);const before=structuredClone(f);
 if(length===20000)expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();
 else expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_caption_conflict");
 expect(f).toEqual(before);
});
it("admits a locked absence of captions for a silent draft shot", () => {
 const f=fixture();
 f.document.shots[0]!.locked.caption=true;
 expect(f.input.shots[0]!.dialogue_cues).toEqual([]);
 expect(() => assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();
});
it("rejects known layer or argument capacity before any provider/media preparation",()=>{
 expect(()=>{const f=fixture(16);assertDramaAuthoringCapacity(f.document,f.input,f.script);}).toThrow("drama_authoring_composition_capacity");
 const f=fixture(23);f.input.shots[1]!.dialogue_cues=f.script.scenes[0]!.utterances.slice(0,11).map(row=>({utterance_id:row.utterance_id,delivery:"on_screen"}));f.input.shots[2]!.dialogue_cues=f.script.scenes[0]!.utterances.slice(11).map(row=>({utterance_id:row.utterance_id,delivery:"on_screen"}));
 expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_composition_capacity");
});
it("counts distinct retained audio inputs separately from repeated clips",()=>{
 const f=fixture(),clips=Array.from({length:22},(_,index)=>{
  const ref={id:`effect_${index}`,revision:0},digest=String(index).padStart(64,"0");
  const content=artifactRefSchema.parse({schema_version:1,task_id:"task_authored",id:`art_${String(index).padStart(26,"0")}`,kind:"audio",digest});
  f.document.artifacts.push({...ref,kind:"audio",content,digest,dependencies:[]});
  return{id:`effect_clip_${index}`,artifact:ref,start_frame:index,duration_frames:1,source_in_frame:0,gain:1};
 });
 f.document.audio_tracks.push({id:"effect_track",locked:false,role:"effect",clips});
 expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_composition_capacity");
 for(const clip of clips)clip.artifact=clips[0]!.artifact;
 expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();
});
it("refuses to discard an ordinary authored caption or removed custom cue before media effects",()=>{
 const f=fixture();f.document.shots[0]!.caption="keep my words";expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_caption_conflict");
 const missing=fixture();const shot=missing.document.shots[0]!;shot.performance={schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:[{utterance_id:"removed",delivery:"narration"}],speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"};shot.dialogue_captions={schema_version:1,cues:[{utterance_id:"removed",text:"custom",start_frame:0,duration_frames:1,text_source:"custom",timing_source:"clock"}]};
 expect(()=>assertDramaAuthoringCapacity(missing.document,missing.input,missing.script)).toThrow("drama_authoring_caption_conflict");
});
