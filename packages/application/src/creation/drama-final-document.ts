import {z} from "zod";
import {videoCreationDocumentSchema,productionSnapshotSchema,productionRevisionRefSchema,resourceRefSchema,taskIdSchema,exactSourceRangeFits,screenplaySchema} from "@onepix/domain";
import {dramaVideoReceiptSchema} from "./drama-video.js";
import {productionValueDigest} from "./production-references.js";
import {deriveProductionDocument} from "./production-document.js";
import {resolveShotDialogue} from "./shot-dialogue.js";
import {canonicalCreationValue} from "./canonical-value.js";
import {dialogueClockSchema} from "./dialogue-clock.js";
import {captionFramesForShot} from "./dialogue-caption.js";
const schema=z.object({task_id:taskIdSchema,intent:z.object({document:videoCreationDocumentSchema,work:productionRevisionRefSchema}).strict(),prepared:videoCreationDocumentSchema,screenplay:screenplaySchema,clock:dialogueClockSchema,snapshot:z.object({reference:resourceRefSchema,value:productionSnapshotSchema}).strict(),receipts:z.array(dramaVideoReceiptSchema).min(1).max(128)}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** The shared kernel receives native videos, canonical dialogue, and original authored audio. */
export async function buildDramaFinalDocument(raw:z.input<typeof schema>){
 const input=schema.parse(raw),{prepared,snapshot,receipts,clock}=input;
 if(input.intent.document.id!==prepared.id||!same(input.intent.work,{id:input.intent.document.id,revision:input.intent.document.revision,digest:await productionValueDigest(input.intent.document)}))throw Error("drama_final_original_intent");
 if(snapshot.reference.task_id!==input.task_id||snapshot.reference.digest!==await productionValueDigest(snapshot.value,true)||!same(snapshot.value.work,{id:prepared.id,revision:prepared.revision,digest:await productionValueDigest(prepared)}))throw Error("drama_final_original_work");
 if(receipts.length!==prepared.shots.length||new Set(receipts.map(row=>row.shot_id)).size!==receipts.length||snapshot.value.performances.length!==prepared.shots.length)throw Error("drama_final_clip_mismatch");
 if(snapshot.value.screenplay.digest!==await productionValueDigest(input.screenplay,true)||snapshot.value.screenplay.task_id!==input.task_id)throw Error("drama_final_original_screenplay");
 if(snapshot.value.clock.task_id!==input.task_id||snapshot.value.clock.digest!==await productionValueDigest(clock,true)||
  !same(clock.output,prepared.brief.output)||clock.shots.length!==prepared.shots.length)throw Error("drama_final_original_clock");
 const resolved=snapshot.value.performances.flatMap((performance,index)=>{
  const timing=clock.shots[index],shot_id=performance.shot_id;
  const rows=resolveShotDialogue(performance,input.screenplay,snapshot.value.characters,timing?.native_audio?"original":snapshot.value.dialogue_mode==="voiceover"?"voiceover":"native");
  if(timing?.shot_id!==shot_id||timing.duration_frames!==prepared.shots[index]?.duration_frames||
   !same(timing.utterance_ids,rows.map(row=>row.cue.utterance_id)))throw Error("drama_final_original_clock");
  if(timing.subtitle_only_utterance_id||timing.native_audio){
   captionFramesForShot(timing,clock.placements.filter(row=>row.shot_id===shot_id));
   return [];
  }
  return rows.map(row=>({...row,shot_id}));
 });
 const independent=(track:typeof prepared.audio_tracks[number])=>track.role==="music"||track.role==="effect";
 const authored=input.intent.document.audio_tracks.filter(independent);
 if(!same(authored,prepared.audio_tracks.filter(independent)))throw Error("drama_final_authored_audio_changed");
 for(const track of authored)for(const clip of track.clips){
  const matches=(artifact:{id:string;revision:number})=>artifact.id===clip.artifact.id&&artifact.revision===clip.artifact.revision;
  const original=input.intent.document.artifacts.find(matches),current=prepared.artifacts.find(matches);
  if(clip.dialogue_binding||clip.narration_binding||original?.kind!=="audio"||!same(original,current))throw Error("drama_final_authored_audio_changed");
 }
 const dialogue=prepared.audio_tracks.filter(track=>track.role==="dialogue");
 if(prepared.audio_tracks.some(track=>track.clips.length&&track.role!=="dialogue"&&!independent(track)))throw Error("drama_final_canonical_dialogue_changed");
 for(const track of dialogue)for(const clip of track.clips){
  if(!clip.dialogue_binding)throw Error("drama_final_canonical_dialogue_changed");
  const row=resolved.find(row=>row.cue.utterance_id===clip.dialogue_binding?.utterance_id),binding=snapshot.value.dialogue.find(binding=>binding.utterance_id===row?.cue.utterance_id),artifact=prepared.artifacts.find(artifact=>artifact.id===clip.artifact.id&&artifact.revision===clip.artifact.revision);
  if(!row||!binding||clip.dialogue_binding.role_id!==row.utterance.role_id||clip.dialogue_binding.binding_digest!==await productionValueDigest(binding)||binding.utterance_digest!==await productionValueDigest(row.utterance)||binding.character_binding_digest!==await productionValueDigest(row.character)||!same(binding.voice,row.character.voice)||!same(artifact?.content,binding.canonical_audio))throw Error("drama_final_canonical_dialogue_changed");
 }
 const logical=dialogue.flatMap(track=>track.clips.map(clip=>clip.dialogue_binding?.utterance_id));
 if(!same(logical.slice().sort(),resolved.map(row=>row.cue.utterance_id).sort()))throw Error("drama_final_canonical_dialogue_changed");
 const generated=structuredClone(prepared);
 for(const [index,shot]of generated.shots.entries()){
  const receipt=receipts.find(row=>row.shot_id===shot.id),performance=snapshot.value.performances[index],board=snapshot.value.storyboards.find(row=>row.shot_id===shot.id),clip=generated.timeline.clips[index];
  const rows=resolved.filter(row=>row.shot_id===shot.id),hasDriving=receipt?.driving.kind!=="none",voiceover=snapshot.value.dialogue_mode==="voiceover"||!rows.some(row=>row.cue.delivery==="on_screen"),routeMatches=!rows.length?receipt?.route==="silent"&&!hasDriving:voiceover?receipt?.route==="voiceover"&&!hasDriving:(receipt?.route==="native"||receipt?.route==="postprocess")&&hasDriving;
  const canonical=rows.map(row=>({utterance_id:row.cue.utterance_id,canonical_audio:snapshot.value.dialogue.find(binding=>binding.utterance_id===row.cue.utterance_id)?.canonical_audio}));
  if(!routeMatches||!receipt||receipt.provider_audio!==(clock.shots[index]?.native_audio?"preserve":"discard")||!performance||performance.shot_id!==shot.id||!clip||clip.shot_id!==shot.id||receipt.task_id!==input.task_id||receipt.output.task_id!==input.task_id||!same(receipt.snapshot,snapshot.reference)||!same(receipt.storyboard,board?.media)||!same(receipt.canonical_dialogue,canonical)||receipt.range.duration_frames!==shot.duration_frames||!same(receipt.range.fps,prepared.brief.output.fps)||!exactSourceRangeFits(receipt.timing,receipt.range)||!shot.selected_visual)throw Error("drama_final_clip_mismatch");
  const ref={id:`clip_video_${(await productionValueDigest([receipt.id,receipt.output])).slice(0,40)}`,revision:0},dependencies=[shot.selected_visual,...generated.audio_tracks.flatMap(track=>track.clips.filter(audio=>audio.dialogue_binding&&performance.dialogue_cues.some(cue=>cue.utterance_id===audio.dialogue_binding?.utterance_id)).map(audio=>audio.artifact))];
  generated.artifacts.push({...ref,kind:"video",content:receipt.output,digest:receipt.output.digest,dependencies});shot.candidates=[...shot.candidates,ref];shot.selected_visual=ref;shot.visual_motion={kind:"native_video"};clip.artifact=ref;clip.source_in_frame=0;
 }
 generated.production={...(prepared.production??{schema_version:1,recipe:{id:"short-drama",version:"1.0.0"}}),snapshot:snapshot.reference};
 const result=deriveProductionDocument(prepared,videoCreationDocumentSchema.parse(generated),`final_${(await productionValueDigest(snapshot.reference)).slice(0,24)}`);
 const restored=videoCreationDocumentSchema.parse({...result,shots:result.shots.map(shot=>{const requirement=input.intent.document.shots.find(row=>row.id===shot.id)?.visual_requirement;return requirement?{...shot,visual_requirement:requirement}:shot;})});
 if(!same(restored.audio_tracks,prepared.audio_tracks))throw Error("drama_final_canonical_dialogue_changed");
 const originals=restored.timeline.clips.flatMap((clip,index)=>clock.shots[index]?.native_audio?[{
  id:"original_"+index,artifact:clip.artifact,start_frame:clip.start_frame,source_in_frame:clip.source_in_frame,duration_frames:clip.duration_frames,gain:1,
 }]:[]);
 if(!originals.length)return restored;
 return videoCreationDocumentSchema.parse({...restored,audio_tracks:[...restored.audio_tracks,{id:"drama_original_audio",role:"source",locked:true,clips:originals}]});
}
