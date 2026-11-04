import {z} from "zod";
import {videoCreationDocumentSchema,productionSnapshotSchema,productionRevisionRefSchema,resourceRefSchema,taskIdSchema,exactSourceRangeFits} from "@onepix/domain";
import {dramaVideoReceiptSchema} from "./drama-video.js";
import {productionValueDigest} from "./production-references.js";
import {deriveProductionDocument} from "./production-document.js";
import {canonicalCreationValue} from "./canonical-value.js";
const schema=z.object({task_id:taskIdSchema,intent:z.object({document:videoCreationDocumentSchema,work:productionRevisionRefSchema}).strict(),prepared:videoCreationDocumentSchema,snapshot:z.object({reference:resourceRefSchema,value:productionSnapshotSchema}).strict(),receipts:z.array(dramaVideoReceiptSchema).min(1).max(128)}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** The shared kernel receives native videos and canonical dialogue tracks. Provider audio is never added as an implicit source track. */
export async function buildDramaFinalDocument(raw:z.input<typeof schema>){
 const input=schema.parse(raw),{prepared,snapshot,receipts}=input;
 if(input.intent.document.id!==prepared.id||!same(input.intent.work,{id:input.intent.document.id,revision:input.intent.document.revision,digest:await productionValueDigest(input.intent.document)}))throw Error("drama_final_original_intent");
 if(snapshot.reference.task_id!==input.task_id||snapshot.reference.digest!==await productionValueDigest(snapshot.value,true)||!same(snapshot.value.work,{id:prepared.id,revision:prepared.revision,digest:await productionValueDigest(prepared)}))throw Error("drama_final_original_work");
 if(receipts.length!==prepared.shots.length||new Set(receipts.map(row=>row.shot_id)).size!==receipts.length||snapshot.value.performances.length!==prepared.shots.length)throw Error("drama_final_clip_mismatch");
 const generated=structuredClone(prepared);
 for(const [index,shot]of generated.shots.entries()){
  const receipt=receipts.find(row=>row.shot_id===shot.id),performance=snapshot.value.performances[index],board=snapshot.value.storyboards.find(row=>row.shot_id===shot.id),clip=generated.timeline.clips[index];
  const speaking=Boolean(performance?.utterance_ids.length),voiceover=snapshot.value.dialogue_mode==="voiceover",routeMatches=!speaking?receipt?.route==="silent"&&!receipt.driving:voiceover?receipt?.route==="voiceover"&&!receipt.driving:(receipt?.route==="native"||receipt?.route==="postprocess")&&Boolean(receipt.driving);
  if(!routeMatches||!receipt||!performance||performance.shot_id!==shot.id||!clip||clip.shot_id!==shot.id||receipt.task_id!==input.task_id||receipt.output.task_id!==input.task_id||!same(receipt.snapshot,snapshot.reference)||!same(receipt.storyboard,board?.media)||receipt.speaker_role_id!==performance.speaking_role_id||!same(receipt.canonical_dialogue,snapshot.value.dialogue.filter(row=>performance.utterance_ids.includes(row.utterance_id)).map(row=>row.canonical_audio))||receipt.range.duration_frames!==shot.duration_frames||!same(receipt.range.fps,prepared.brief.output.fps)||!exactSourceRangeFits(receipt.timing,receipt.range)||!shot.selected_visual)throw Error("drama_final_clip_mismatch");
  const ref={id:`clip_video_${(await productionValueDigest([receipt.id,receipt.output])).slice(0,40)}`,revision:0},dependencies=[shot.selected_visual,...generated.audio_tracks.flatMap(track=>track.clips.filter(audio=>audio.dialogue_binding&&performance.utterance_ids.includes(audio.dialogue_binding.utterance_id)).map(audio=>audio.artifact))];
  generated.artifacts.push({...ref,kind:"video",content:receipt.output,digest:receipt.output.digest,dependencies});shot.candidates=[...shot.candidates,ref];shot.selected_visual=ref;shot.visual_motion={kind:"native_video"};clip.artifact=ref;clip.source_in_frame=0;
 }
 generated.production={...(prepared.production??{schema_version:1,recipe:{id:"short-drama",version:"1.0.0"}}),snapshot:snapshot.reference};
 const result=deriveProductionDocument(prepared,videoCreationDocumentSchema.parse(generated),`final_${(await productionValueDigest(snapshot.reference)).slice(0,24)}`);
 const restored=videoCreationDocumentSchema.parse({...result,shots:result.shots.map(shot=>{const requirement=input.intent.document.shots.find(row=>row.id===shot.id)?.visual_requirement;return requirement?{...shot,visual_requirement:requirement}:shot;})});
 if(!same(restored.audio_tracks,prepared.audio_tracks))throw Error("drama_final_canonical_dialogue_changed");return restored;
}
