import {z} from "zod";
import {applyCreationEdit,creationArtifactRevisionRefSchema,videoCreationDocumentSchema,creationQualityTargetSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import {assertCreationProposal} from "./session-service.js";
const frame=z.number().int().safe().nonnegative(),version={schema_version:z.literal(1)};
export const creationRepairChangeSchema=z.discriminatedUnion("kind",[
 z.object({...version,kind:z.literal("text"),text:z.string().max(20000)}).strict(),
 z.object({...version,kind:z.literal("source-selection"),artifact:creationArtifactRevisionRefSchema}).strict(),
 z.object({...version,kind:z.literal("trim"),source_in_frame:frame}).strict(),
 z.object({...version,kind:z.literal("timing"),start_frame:frame,duration_frames:frame.min(1)}).strict(),
 z.object({...version,kind:z.literal("mix"),clip_id:z.string().min(1).max(256),gain:z.number().finite().min(0).max(4)}).strict(),
]);
export type CreationRepairChange=z.infer<typeof creationRepairChangeSchema>;
/** Narrow transform only; the existing report/phase/action authority must admit it before mutation. */
export function deriveCreationRepairDocument(raw:VideoCreationDocumentV2,rawTarget:unknown,rawChange:unknown):VideoCreationDocumentV2{
 const document=videoCreationDocumentSchema.parse(raw),target=creationQualityTargetSchema.parse(rawTarget),change=creationRepairChangeSchema.parse(rawChange),expected_revision=document.revision;
 const dialogueId=target.kind==="cue"&&target.id.startsWith("dialogue:")?target.id.slice(9):undefined;
 const dialogueShots=dialogueId===undefined?[]:document.shots.filter(shot=>shot.dialogue_captions?.cues.some(cue=>cue.utterance_id===dialogueId));
 if(dialogueId!==undefined&&dialogueShots.length!==1)throw Error("repair_target_missing");
 const dialogueShot=dialogueShots[0];
 let next:VideoCreationDocumentV2;
 if(dialogueShot&&(change.kind==="text"||change.kind==="timing")){
  next=applyCreationEdit(document,{type:"set_dialogue_caption",shot_id:dialogueShot.id,utterance_id:dialogueId!,expected_revision,...(change.kind==="text"?{text:change.text}:{timing:{start_frame:change.start_frame,duration_frames:change.duration_frames}})});
 }else if(change.kind==="text"){
  if(target.kind!=="cue")throw Error("repair_text_target_mismatch");
  const match=/^(title|caption):(.+)$/u.exec(target.id),shot=match&&document.shots.find(row=>row.id===match[2]);if(!shot||!match)throw Error("repair_target_missing");
  if(shot.locked.caption)throw Error("repair_target_locked");
  if(match[1]==="caption")next=applyCreationEdit(document,{type:"set_caption",shot_id:shot.id,expected_revision,caption:change.text});
  else{next=structuredClone(document);const selected=next.shots.find(row=>row.id===shot.id)!;
   if(selected.recipe){selected.recipe.title=change.text;selected.recipe.parameters.title=change.text;}
   else throw Error("repair_title_target_missing");
   next.revision++;
  }
 }else if(change.kind==="source-selection"){
  if(target.kind!=="shot")throw Error("repair_source_target_mismatch");
  next=applyCreationEdit(document,{type:"select_visual",shot_id:target.id,expected_revision,artifact:change.artifact});
 }else if(change.kind==="trim"){
  const clip=target.kind==="clip"&&document.timeline.clips.find(row=>row.id===target.id);if(!clip)throw Error("repair_trim_target_mismatch");
  next=applyCreationEdit(document,{type:"trim_visual_clip",clip_id:clip.id,expected_revision,source_in_frame:change.source_in_frame,duration_frames:clip.duration_frames});
 }else if(change.kind==="timing"){
  if(target.kind!=="cue"||!target.id.startsWith("caption:"))throw Error("repair_timing_target_mismatch");
  next=applyCreationEdit(document,{type:"set_caption_timing",shot_id:target.id.slice(8),expected_revision,timing:{start_frame:change.start_frame,duration_frames:change.duration_frames}});
 }else{
  const track=target.kind==="track"&&document.audio_tracks.find(row=>row.id===target.id);if(!track)throw Error("repair_mix_target_mismatch");if(track.locked)throw Error("repair_target_locked");
  const updated=structuredClone(track),clip=updated.clips.find(row=>row.id===change.clip_id);if(!clip)throw Error("repair_mix_clip_missing");clip.gain=change.gain;
  next=applyCreationEdit(document,{type:"upsert_audio_track",expected_revision,track:updated});
 }
 if(next.revision!==document.revision+1)throw Error("repair_no_effect");
 assertCreationProposal(document,next);return videoCreationDocumentSchema.parse(next);
}
