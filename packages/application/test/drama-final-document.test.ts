import {expect,it} from "vitest";
import {authoredSceneText} from "@onepix/domain";
import {DramaVideoService,dramaVideoBundleSchema} from "../src/creation/drama-video.js";
import {buildDramaFinalDocument} from "../src/creation/drama-final-document.js";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {dramaVideoFixture} from "./drama-video-fixture.js";
import {snapshotFixture,digest,json} from "./production-snapshot-fixture.js";
const signal=new AbortController().signal;

it("keeps original sound only on the selected shot and rejects stale audio policies",async()=>{
 const input=await fixture(true),initial=input.clock;
 const dialogue=input.snapshot.value.dialogue.filter(row=>row.utterance_id!=="line_B");
 const clock=deriveDialogueClock({schema_version:1,output:initial.output,lead_frames:initial.lead_frames,tail_frames:initial.tail_frames,
  shots:initial.shots.map(shot=>({shot_id:shot.shot_id,duration_policy:"explicit",duration_frames:shot.duration_frames,
   utterance_ids:shot.utterance_ids,...(shot.shot_id==="S3"?{native_audio:true}:{})})),dialogue});
 input.prepared.audio_tracks=input.prepared.audio_tracks.filter(row=>row.id!=="dialogue_B");
 input.intent.work.digest=digest(input.prepared);
 input.snapshot.value={...input.snapshot.value,dialogue,clock:json(clock),work:{...input.snapshot.value.work,digest:digest(input.prepared)}};
 input.snapshot.reference=json(input.snapshot.value);
 for(const receipt of input.receipts)receipt.snapshot=input.snapshot.reference;
 Object.assign(input.receipts[2]!,{route:"silent",canonical_dialogue:[],provider_audio:"preserve"});
 const result=await buildDramaFinalDocument({...input,clock});
 const visual=result.timeline.clips[2]!,native=result.audio_tracks.filter(t=>t.role==="source");
 expect(native).toHaveLength(1);
 expect(native[0]!.clips).toMatchObject([{artifact:visual.artifact,start_frame:visual.start_frame,duration_frames:visual.duration_frames,source_in_frame:0}]);
 expect(result.audio_tracks.flatMap(t=>t.clips).filter(c=>c.dialogue_binding)).toHaveLength(1);
 input.receipts[2]!.provider_audio="discard";
 await expect(buildDramaFinalDocument({...input,clock})).rejects.toThrow(/drama_final_clip_mismatch/);
});
it("keeps a subtitle-only shot in the final composition with native motion and no speech source",async()=>{
 const input=await fixture(true),initial=input.clock;
 const dialogue=input.snapshot.value.dialogue.filter(row=>row.utterance_id!=="line_B");
 const clock=deriveDialogueClock({schema_version:1,output:initial.output,lead_frames:initial.lead_frames,tail_frames:initial.tail_frames,
  shots:initial.shots.map(shot=>({shot_id:shot.shot_id,duration_policy:"explicit",duration_frames:shot.duration_frames,
   utterance_ids:shot.utterance_ids,...(shot.shot_id==="S3"?{subtitle_only_utterance_id:"line_B"}:{})})),dialogue});
 input.prepared.audio_tracks=input.prepared.audio_tracks.filter(row=>row.id!=="dialogue_B");
 input.prepared.shots[2]!.performance=input.snapshot.value.performances[2]!;
 input.prepared.shots[2]!.dialogue_captions={schema_version:1,cues:[{utterance_id:"line_B",text:"我一直在这里。",text_source:"screenplay",
  timing_source:"clock",start_frame:0,duration_frames:126}]};
 input.intent.work.digest=digest(input.prepared);
 input.snapshot.value={...input.snapshot.value,dialogue,clock:json(clock),work:{...input.snapshot.value.work,digest:digest(input.prepared)}};
 input.snapshot.reference=json(input.snapshot.value);
 for(const receipt of input.receipts)receipt.snapshot=input.snapshot.reference;
 Object.assign(input.receipts[2]!,{route:"silent",canonical_dialogue:[]});
 const result=await buildDramaFinalDocument({...input,clock});
 expect(result.shots[2]!.visual_motion?.kind).toBe("native_video");
 expect(authoredSceneText(result.shots[2]!)).toContainEqual(expect.objectContaining({role:"caption",content:"我一直在这里。",start_frame:0,duration_frames:126}));
 expect(result.audio_tracks.flatMap(track=>track.clips.map(clip=>clip.dialogue_binding?.utterance_id))).toEqual(["line_A"]);
 await expect(buildDramaFinalDocument({...input,clock:initial})).rejects.toThrow("drama_final_original_clock");
});
it("restores exact original motion intent only after selecting receipt-bound native videos",async()=>{
 const input=await fixture(true),original=structuredClone(input.prepared);original.timeline.clips=[];for(const shot of original.shots){delete shot.selected_visual;delete shot.visual_motion;shot.visual_requirement={motion:"required",description:`Retain actual animal movement for ${shot.id}`};}
 const intent={document:original,work:{id:original.id,revision:original.revision,digest:digest(original)}};
 const result=await buildDramaFinalDocument({...input,intent} as never);expect(result.shots.map(shot=>shot.visual_requirement)).toEqual(original.shots.map(shot=>shot.visual_requirement));expect(result.shots.every(shot=>shot.visual_motion?.kind==="native_video")).toBe(true);
 await expect(buildDramaFinalDocument({...input,intent:{...intent,work:{...intent.work,digest:"f".repeat(64)}}} as never)).rejects.toThrow("drama_final_original_intent");
});
async function fixture(voiceover=false){const f=await dramaVideoFixture(false,{voiceover}),bundle=dramaVideoBundleSchema.parse(await f.ports.load()),prepared=await snapshotFixture(),receipts=[];for(const shot of ["S1","S2","S3"])receipts.push(await new DramaVideoService(f.ports as never).produce(f.input(shot),signal));return{task_id:f.input().task_id,intent:{document:prepared.document,work:{id:prepared.document.id,revision:prepared.document.revision,digest:digest(prepared.document)}},prepared:prepared.document,screenplay:bundle.screenplay,clock:bundle.clock,snapshot:{reference:f.input().snapshot,value:bundle.snapshot},receipts};}
it("selects actual measured video ranges while preserving canonical dialogue once and discarding implicit provider audio",async()=>{
 const input=await fixture(),result=await buildDramaFinalDocument(input);expect(result.id).toBe(input.prepared.id);expect(result.revision).toBe(input.prepared.revision+1);expect(result.brief.output.duration_frames).toBe(276);expect(result.timeline.clips.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(result.shots.every(shot=>shot.visual_motion?.kind==="native_video"&&result.artifacts.find(row=>row.id===shot.selected_visual?.id)?.kind==="video")).toBe(true);expect(result.audio_tracks).toEqual(input.prepared.audio_tracks);expect(result.audio_tracks.flatMap(row=>row.clips)).toHaveLength(2);expect(result.audio_tracks.some(row=>row.role==="source")).toBe(false);expect(result.production?.snapshot).toEqual(input.snapshot.reference);for(const artifact of input.prepared.artifacts)expect(result.artifacts).toContainEqual(artifact);
});
it.each(["music","effect"] as const)("retains frozen authored %s without accepting changed audio bindings",async role=>{
 const input=await fixture(),original=structuredClone(input.prepared);
 const binding={id:"authored_audio",revision:0},content={...input.snapshot.value.dialogue[0]!.canonical_audio,task_id:"task_authoring",id:`art_${"a".repeat(26)}`};
 const artifact={...binding,kind:"audio" as const,content,digest:content.digest,dependencies:[]};
 const track={id:"authored_track",role,locked:false,clips:[{id:"authored_clip",artifact:binding,start_frame:0,duration_frames:50,source_in_frame:0,gain:0.5}]};
 original.audio_tracks.push(track);original.artifacts.push(artifact);input.prepared.audio_tracks.push(structuredClone(track));input.prepared.artifacts.push(structuredClone(artifact));
 input.intent={document:original,work:{id:original.id,revision:original.revision,digest:digest(original)}};
 const seal=()=>{input.snapshot.value.work.digest=digest(input.prepared);input.snapshot.reference=json(input.snapshot.value);for(const receipt of input.receipts)receipt.snapshot=input.snapshot.reference;};
 seal();
 const result=await buildDramaFinalDocument(input);
 expect(result.audio_tracks).toEqual(input.prepared.audio_tracks);
 expect(result.artifacts).toContainEqual(artifact);
 input.prepared.audio_tracks.at(-1)!.clips[0]={...track.clips[0]!,source_in_frame:1};seal();
 await expect(buildDramaFinalDocument(input)).rejects.toThrow("drama_final_authored_audio_changed");
});
it("rejects another snapshot, a changed requested range, or a foreign clip before shared composition",async()=>{
 const input=await fixture();await expect(buildDramaFinalDocument({...input,snapshot:{...input.snapshot,reference:{...input.snapshot.reference,digest:"f".repeat(64)}}})).rejects.toThrow();const changed=structuredClone(input);changed.receipts[1]!.range.duration_frames--;await expect(buildDramaFinalDocument(changed)).rejects.toThrow("drama_final_clip_mismatch");changed.receipts[1]!.range.duration_frames++;changed.receipts[2]!.output={...changed.receipts[2]!.output,task_id:"task_other"};await expect(buildDramaFinalDocument(changed)).rejects.toThrow("drama_final_clip_mismatch");
});

it("keeps co-visible voiceover speech exactly once and rejects a receipt from the other dialogue mode",async()=>{
 const input=await fixture(true),result=await buildDramaFinalDocument(input);expect(result.audio_tracks).toEqual(input.prepared.audio_tracks);expect(result.audio_tracks.some(row=>row.role==="source")).toBe(false);
 const changed=structuredClone(input);changed.receipts[1]!.route="native";await expect(buildDramaFinalDocument(changed)).rejects.toThrow("drama_final_clip_mismatch");
 const precise=await fixture();precise.receipts[1]!.route="voiceover";await expect(buildDramaFinalDocument(precise)).rejects.toThrow("drama_final_clip_mismatch");
});

it.each(["role","voice"])("authenticates canonical screenplay %s on final audio clips",async defect=>{
 const {json}=await import("./production-snapshot-fixture.js"),input=await fixture();
 if(defect==="role")input.prepared.audio_tracks[0]!.clips[0]!.dialogue_binding!.role_id="B";
 else input.snapshot.value.dialogue[1]!.voice.voice_id="forged_voice";
 input.intent.work.digest=digest(input.intent.document);input.snapshot.value.work.digest=digest(input.prepared);input.snapshot.reference=json(input.snapshot.value);for(const receipt of input.receipts)receipt.snapshot=input.snapshot.reference;
 await expect(buildDramaFinalDocument(input)).rejects.toThrow("drama_final_canonical_dialogue_changed");
});
