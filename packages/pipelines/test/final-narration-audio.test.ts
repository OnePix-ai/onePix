import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {artifactRefSchema,type CreationAudioTrack} from "@onepix/domain";
import {buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets} from "@onepix/application";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {finalProductionWork} from "../src/final-production-work.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
it.each(["mute","replace","unbound","duplicate","wrong-parts"])("joins final %s narration by exact stable bindings while retaining other clips and locks",mode=>{
 const prepared=creationFixture();prepared.shots[0]!.narration={schema_version:1,parts:["Old."]};
 const old={id:"old_voice",revision:0,kind:"audio" as const,digest:"d".repeat(64),dependencies:[],content:artifactRefSchema.parse({schema_version:1,id:`art_${"d".repeat(26)}`,task_id:"task_fixture",kind:"audio",digest:"d".repeat(64)})};prepared.artifacts.push(old);
 const clip=(id:string,shot_id:string,start_frame:number)=>({id,artifact:{id:old.id,revision:0},start_frame,duration_frames:100,source_in_frame:0,gain:1,narration_binding:{schema_version:1 as const,shot_id,parts:["Old."]}});
 prepared.audio_tracks=[{id:"narration",role:"narration",locked:false,clips:[clip("target_old","shot_1",0),clip("unrelated_old","shot_2",200)]},{id:"locked_voice",role:"narration",locked:true,clips:[clip("locked_old","shot_3",400)]},{id:"music",role:"music",locked:false,clips:[{id:"music_clip",artifact:{id:old.id,revision:0},start_frame:0,duration_frames:600,source_in_frame:0,gain:0.2}]}];
 if(mode==="unbound")delete prepared.audio_tracks[0]!.clips[0]!.narration_binding;
 if(mode==="duplicate")prepared.audio_tracks[0]!.clips.splice(1,0,clip("ambiguous_old","shot_1",1));
 const current=structuredClone(prepared);current.revision++;current.shots[0]!.narration={schema_version:1,parts:mode==="mute"?[]:["New."]};
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:true,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.narration?.parts.join(" ")??shot.intent,...(shot.narration?{narration:shot.narration}:{}),duration_frames:shot.duration_frames}))};
 const plan=buildProductionPlan({phase_id:"phase_original",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:["actual_feedback"]},hash);
 const raw=structuredClone(current);raw.id="generated_work";raw.shots.forEach((shot,index)=>{shot.intent=plan.effective.shots[index]!.text;});raw.audio_tracks=[];
 if(mode!=="mute"){
  const audio={...old,id:"new_voice",digest:"e".repeat(64),content:{...old.content,id:`art_${"e".repeat(26)}`,digest:"e".repeat(64)}};raw.artifacts.push(audio);
  raw.audio_tracks=[{id:"narration",role:"narration",locked:true,clips:[{...clip("narration_clip_0","shot_1",0),artifact:{id:audio.id,revision:0},narration_binding:{schema_version:1,shot_id:"shot_1",parts:[mode==="wrong-parts"?"Wrong.":"New."]}}]}] as CreationAudioTrack[];
 }
 const run=()=>finalProductionWork(raw,plan,prepared);
 if(["unbound","duplicate","wrong-parts"].includes(mode)){expect(run).toThrow(/narration/i);return;}
 const result=run();expect(result.audio_tracks.find(track=>track.id==="narration")!.clips.filter(clip=>clip.id!=="target_old")).toEqual([prepared.audio_tracks[0]!.clips[1]]);
 expect(result.audio_tracks.find(track=>track.id==="locked_voice")).toEqual(prepared.audio_tracks[1]);expect(result.audio_tracks.find(track=>track.id==="music")).toEqual(prepared.audio_tracks[2]);
 const actual=result.audio_tracks.flatMap(track=>track.clips).filter(clip=>clip.narration_binding?.shot_id==="shot_1");expect(actual).toHaveLength(mode==="mute"?0:1);if(actual.length)expect(actual[0]!.narration_binding!.parts).toEqual(["New."]);
 expect(result.artifacts).toEqual(expect.arrayContaining(prepared.artifacts));expect(prepared.audio_tracks[0]!.clips[0]!.artifact).toEqual({id:"old_voice",revision:0});
});

it("appends a newly produced bound clip without mutating the original track",async()=>{
 const {mergeFinalNarration}=await import("../../application/src/creation/final-narration.js");
 const clip={id:"original",artifact:{id:"audio",revision:0},start_frame:0,duration_frames:10,source_in_frame:0,gain:1,narration_binding:{schema_version:1 as const,shot_id:"shot_a",parts:["A"]}},before:CreationAudioTrack[]=[{id:"narration",role:"narration",locked:false,clips:[clip]}],snapshot=structuredClone(before);
 const fresh={...clip,id:"new",start_frame:10,narration_binding:{schema_version:1 as const,shot_id:"shot_b",parts:["B"]}};
 const result=mergeFinalNarration(before,[{id:"narration",role:"narration",locked:true,clips:[fresh]}],{expected:[{shot_id:"shot_b",parts:["B"]}],required:[]},"final");
 expect(before).toEqual(snapshot);expect(result[0]!.clips).toEqual([clip,fresh]);
});
