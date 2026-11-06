import {expect,it} from "vitest";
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
it("admits a locked absence of captions for a silent draft shot", () => {
 const f=fixture();
 f.document.shots[0]!.locked.caption=true;
 expect(f.input.shots[0]!.dialogue_cues).toEqual([]);
 expect(() => assertDramaAuthoringCapacity(f.document,f.input,f.script)).not.toThrow();
});
it("rejects known layer or argument capacity before any provider/media preparation",()=>{
 expect(()=>{const f=fixture(16);assertDramaAuthoringCapacity(f.document,f.input,f.script);}).toThrow("drama_authoring_composition_capacity");
 const f=fixture(21);f.input.shots[1]!.dialogue_cues=f.script.scenes[0]!.utterances.slice(0,11).map(row=>({utterance_id:row.utterance_id,delivery:"on_screen"}));f.input.shots[2]!.dialogue_cues=f.script.scenes[0]!.utterances.slice(11).map(row=>({utterance_id:row.utterance_id,delivery:"on_screen"}));
 expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_composition_capacity");
});
it("refuses to discard an ordinary authored caption or removed custom cue before media effects",()=>{
 const f=fixture();f.document.shots[0]!.caption="keep my words";expect(()=>assertDramaAuthoringCapacity(f.document,f.input,f.script)).toThrow("drama_authoring_caption_conflict");
 const missing=fixture();const shot=missing.document.shots[0]!;shot.performance={schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:[{utterance_id:"removed",delivery:"narration"}],speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"};shot.dialogue_captions={schema_version:1,cues:[{utterance_id:"removed",text:"custom",start_frame:0,duration_frames:1,text_source:"custom",timing_source:"clock"}]};
 expect(()=>assertDramaAuthoringCapacity(missing.document,missing.input,missing.script)).toThrow("drama_authoring_caption_conflict");
});
