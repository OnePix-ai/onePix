import {expect,it} from "vitest";
import {screenplaySchema,type ShotPerformanceV2} from "@onepix/domain";
import {resolveShotDialogue,resolveMeasuredShotDialogue} from "../src/creation/shot-dialogue.js";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {productionValueDigest} from "../src/creation/production-references.js";
import {validateShortDramaScreenplay,shortDramaPipelineInputSchema,type ShortDramaPipelineInputV2} from "../src/creation/production-input.js";
import {character,binding,clockInput} from "./dialogue-fixture.js";
const screenplay=()=>screenplaySchema.parse({schema_version:1,id:"script",revision:0,language:"zh-CN",roles:[{role_id:"A",name:"A"},{role_id:"B",name:"B"}],scenes:[{scene_id:"scene",heading:"room",action:"",utterances:[{utterance_id:"line_A1",role_id:"A",text:"one",emotion:"",locked:false},{utterance_id:"line_B",role_id:"B",text:"two",emotion:"",locked:false},{utterance_id:"line_A2",role_id:"A",text:"three",emotion:"",locked:false}]}]});
const shot=():Pick<ShotPerformanceV2,"shot_id"|"visible_instance_ids"|"dialogue_cues"|"speaker_targets">=>({shot_id:"S",visible_instance_ids:["person_A","person_B"],dialogue_cues:[{utterance_id:"line_A1",delivery:"on_screen"},{utterance_id:"line_B",delivery:"on_screen"},{utterance_id:"line_A2",delivery:"off_screen"}],speaker_targets:[{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}]} satisfies Pick<ShotPerformanceV2,"shot_id"|"visible_instance_ids"|"dialogue_cues"|"speaker_targets">);
const cast=()=>[character("A"),character("B")];
it("joins original references in A/B/A order and excludes the same role's offscreen cue from targets",()=>{
 const p=shot(),s=screenplay(),c=cast(),rows=resolveShotDialogue(p,s,c,"native");expect(rows.map(row=>row.utterance.role_id)).toEqual(["A","B","A"]);expect(rows[0]!.cue).toBe(p.dialogue_cues[0]);expect(rows[0]!.utterance).toBe(s.scenes[0]!.utterances[0]);expect(rows[0]!.character).toBe(c[0]);expect(rows[0]!.target).toBe(p.speaker_targets[0]);expect(rows[2]!.target).toBeUndefined();
});
it("allows a bound visible listener and voiceover without explicit targets",()=>{
 const p=shot();p.dialogue_cues=[p.dialogue_cues[0]!,{...p.dialogue_cues[1]!,delivery:"narration"},p.dialogue_cues[2]!];expect(resolveShotDialogue(p,screenplay(),cast(),"native")[1]!.target).toBeUndefined();p.speaker_targets=[];p.visible_instance_ids=[];expect(resolveShotDialogue(p,screenplay(),cast(),"voiceover")).toHaveLength(3);
});
it.each(["unknown","duplicate","order","voice","target","invisible","role","instance","unrelated"])("rejects %s ambiguity before generation",defect=>{
 const p=shot(),s=screenplay(),c=cast();
 if(defect==="unknown")p.dialogue_cues[1]!.utterance_id="missing";
 if(defect==="duplicate")p.dialogue_cues[1]!.utterance_id="line_A1";
 if(defect==="order")p.dialogue_cues.reverse();
 if(defect==="voice")delete c[1]!.voice;
 if(defect==="target")p.speaker_targets.pop();
 if(defect==="invisible")p.visible_instance_ids.pop();
 if(defect==="role")c.push(c[0]!);
 if(defect==="instance")c[1]!.instance_id=c[0]!.instance_id;
 if(defect==="unrelated")p.speaker_targets[1]!.instance_id="stranger";
 expect(()=>resolveShotDialogue(p,s,c,"native")).toThrow();
});
it("requires exact canonical order and cast across shots without a single-line limit",()=>{
 const p=shot(),s=screenplay(),input={shots:[p],characters:cast(),video:{dialogue_route:"native"}} as ShortDramaPipelineInputV2;
 expect(()=>validateShortDramaScreenplay(input,s)).not.toThrow();input.shots=[{...p,dialogue_cues:p.dialogue_cues.slice(1)}, {...p,shot_id:"S2",dialogue_cues:p.dialogue_cues.slice(0,1)}] as ShortDramaPipelineInputV2["shots"];expect(()=>validateShortDramaScreenplay(input,s)).toThrow();
 input.shots=[p] as ShortDramaPipelineInputV2["shots"];input.characters.push(character("C"));expect(()=>validateShortDramaScreenplay(input,s)).toThrow();
});
function authoring(){
 const position={x:0,y:0,z:0},state=(instance_id:string)=>({instance_id,position,pose:"",held_instance_ids:[]}),selection={provider_id:"image",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"image"};
 const assets=["A","B","room"].map(asset_id=>({definition:{schema_version:1,asset_id,scope:{kind:"global"},revision:0,name:asset_id,category:asset_id==="room"?"scene":"human",description:"scene",invariants:[],source_binding_ids:[]},sources:[],recipe:{id:asset_id,version:"1",required_views:["front"]},nodes:[{id:`node_${asset_id}`,angle:"front",kind:"generate",depends_on:[]}]}));
 return{schema_version:2,work:{id:"work",revision:0,digest:"a".repeat(64)},output:clockInput().output,screenplay:{kind:"inline",value:screenplay()},asset_preparation:{schema_version:1,plan:{schema_version:1,id:"prep",revision:0,assets,publish:false},width:1024,height:1024,projection:"perspective",framing:"full-subject"},instances:[{instance_id:"person_A",asset_id:"A"},{instance_id:"person_B",asset_id:"B"}],characters:cast(),layouts:[{schema_version:1,id:"room",revision:0,scene:{asset_id:"room",angle:"front"},coordinate_system:"meters-z-up",initial_states:[state("person_A"),state("person_B")],axis:{id:"axis",origin:position,direction:{x:1,y:0,z:0}},relations:[],lighting:""}],shots:[{schema_version:2,...shot(),layout_id:"room",views:["A","B"].map(id=>({instance_id:`person_${id}`,angle:"front",purpose:"identity"})),start_states:[state("person_A"),state("person_B")],end_states:[state("person_A"),state("person_B")],action:"",gaze:"",axis_id:"axis",duration_policy:"auto"}],storyboard:{selection,route_id:"reference"},video:{selection,route_id:"driven",dialogue_route:"native",silent:{selection,route_id:"silent"},fallback:{selection,route_id:"fallback"}},lead_frames:9,tail_frames:9,template:{id:"onepix.1080x1920.text",version:"1.0.0",digest:"a".repeat(64)}};
}
it("gates active pipeline V2 and accepts frozen silent/fallback route selections",()=>{
 const raw=authoring();expect(shortDramaPipelineInputSchema.parse(raw)).toBeDefined();expect(shortDramaPipelineInputSchema.safeParse({...raw,schema_version:1}).success).toBe(false);
});
async function measured(){const s=screenplay(),c=cast(),rows=resolveShotDialogue(shot(),s,c,"native"),bindings=await Promise.all(rows.map(async(row,i)=>({...binding(i===1?"B":i===0?"A1":"A2",1601),utterance_digest:await productionValueDigest(row.utterance),character_binding_digest:await productionValueDigest(row.character),voice:row.character.voice!}))),input=clockInput();input.output.fps={numerator:30000,denominator:1001};input.dialogue=bindings;input.shots=[{shot_id:"lead",duration_policy:"explicit",duration_frames:61,utterance_ids:[]},{shot_id:"S",duration_policy:"auto",utterance_ids:rows.map(row=>row.cue.utterance_id)}];return{rows,bindings,clock:deriveDialogueClock(input)};}
it("joins measured canonical bindings in cue order with original placement references",async()=>{const f=await measured(),rows=await resolveMeasuredShotDialogue(f.rows,"S",f.clock,f.bindings);expect(rows).toHaveLength(3);expect(rows[1]!.binding).toBe(f.bindings[1]);expect(rows[1]!.placement).toBe(f.clock.placements[1]);expect(rows[2]!.cue).toBe(f.rows[2]!.cue);});
it.each(["second-audio","utterance-hash","character-hash","voice","task","rate","samples","order","clock-offset","clock-frame","clock-total","duplicate-binding","clock-shot"])("rejects measured %s corruption",async defect=>{const f=await measured();if(defect==="second-audio")f.clock.placements[1]!.canonical_audio={...f.clock.placements[0]!.canonical_audio};if(defect==="utterance-hash")f.bindings[1]!.utterance_digest="0".repeat(64);if(defect==="character-hash")f.bindings[1]!.character_binding_digest="0".repeat(64);if(defect==="voice")f.bindings[1]!.voice.voice_id="wrong";if(defect==="task")f.bindings[1]!.generation_receipt.task_id="task_other" as never;if(defect==="rate")f.bindings[1]!.measurement.sample_rate=24000;if(defect==="samples")f.bindings[1]!.measurement.samples++;if(defect==="order")f.clock.placements.reverse();if(defect==="clock-offset")f.clock.placements[1]!.offset_samples++;if(defect==="clock-frame")f.clock.placements[1]!.duration_frames++;if(defect==="clock-total")f.clock.shots[1]!.driving_samples++;if(defect==="duplicate-binding")f.bindings.push(f.bindings[1]!);if(defect==="clock-shot")f.clock.placements[1]!.shot_id="wrong";await expect(resolveMeasuredShotDialogue(f.rows,"S",f.clock,f.bindings)).rejects.toThrow();});
it("keeps precise targets and state validation in the active V2 authoring boundary",()=>{
 const raw=authoring();raw.shots[0]!.dialogue_cues.push(raw.shots[0]!.dialogue_cues[0]!);expect(shortDramaPipelineInputSchema.safeParse(raw).success).toBe(false);
 const changed=authoring();changed.shots[0]!.start_states[0]!.pose="changed";const result=shortDramaPipelineInputSchema.safeParse(changed);expect(result.success).toBe(false);if(!result.success)expect(result.error.issues).toContainEqual(expect.objectContaining({path:["shots",0,"start_states",0],message:"production_continuity_start_state_conflict"}));
 const voiceover=authoring();voiceover.video.dialogue_route="voiceover";voiceover.shots[0]!.speaker_targets=[];expect(shortDramaPipelineInputSchema.safeParse(voiceover).success).toBe(true);
});
it("permits a real visible listener target without synthesizing a voice for that listener",()=>{
 const p=shot(),s=screenplay(),c=cast();s.scenes[0]!.utterances.splice(1,1);p.dialogue_cues.splice(1,1);delete c[1]!.voice;
 const rows=resolveShotDialogue(p,s,c,"native");expect(rows).toHaveLength(2);expect(rows[0]!.target).toBe(p.speaker_targets[0]);expect(rows[1]!.target).toBeUndefined();
});
it("enforces the same on-screen target proof for postprocess",()=>{
 const p=shot();expect(resolveShotDialogue(p,screenplay(),cast(),"postprocess")[1]!.target).toBe(p.speaker_targets[1]);p.speaker_targets.pop();expect(()=>resolveShotDialogue(p,screenplay(),cast(),"postprocess")).toThrow("shot_dialogue_target_missing");
});
