import {z} from 'zod';
import {videoCreationDocumentSchema,dialogueCaptionsSchema,type VideoCreationDocumentV2,type ScreenplayV1,type CharacterBindingV1,type DialogueAudioBindingV1,type DialogueCaptionsV1} from '@onepix/domain';
import {resolveShotDialogue,resolveMeasuredShotDialogue} from './shot-dialogue.js';
import {assertCreationProposal} from './session-service.js';
import type {DialogueClockV2} from './dialogue-clock.js';
/** A sole dialogue owner can retain an unlocked draft's authored caption without guessing attribution or timing. */
export function projectDraftDialogueCaption(shot:VideoCreationDocumentV2['shots'][number],cues:readonly {utterance_id:string}[]):DialogueCaptionsV1['cues'][number]|undefined{
 if(shot.performance||shot.locked.caption||shot.caption===undefined||shot.recipe?.caption!==undefined||cues.length!==1)return undefined;
 const projected=dialogueCaptionsSchema.safeParse({schema_version:1,cues:[{utterance_id:cues[0]!.utterance_id,text:shot.caption,text_source:'custom',timing_source:'custom',...(shot.caption_timing??{start_frame:0,duration_frames:shot.duration_frames})}]});
 return projected.success?projected.data.cues[0]:undefined;
}
/** Visual ownership at a measured handoff changes to the incoming sentence. Audio is never retimed. */
export function captionFramesForShot(shot:DialogueClockV2['shots'][number],placements:readonly DialogueClockV2['placements'][number][]):{utterance_id:string;start_frame:number;duration_frames:number}[]{
 if(new Set(shot.utterance_ids).size!==shot.utterance_ids.length||!Number.isSafeInteger(shot.start_frame)||!Number.isSafeInteger(shot.duration_frames)||shot.start_frame<0||shot.duration_frames<1)throw Error('dialogue_caption_clock_conflict');
 if(shot.native_audio){
  // Authored timing, not measured speech. Keep integer boundaries local to the shot.
  const count=shot.utterance_ids.length;
  if(placements.length||shot.leading_samples||shot.driving_samples||shot.padding||shot.subtitle_only_utterance_id||count>shot.duration_frames)throw Error('dialogue_caption_clock_conflict');
  const at=(i:number)=>Math.floor(i*shot.duration_frames/count);
  return shot.utterance_ids.map((utterance_id,i)=>({utterance_id,start_frame:at(i),duration_frames:at(i+1)-at(i)}));
 }
 if(shot.subtitle_only_utterance_id){
  if(shot.utterance_ids.length!==1||shot.utterance_ids[0]!==shot.subtitle_only_utterance_id||placements.length||shot.leading_samples||shot.driving_samples||shot.padding)throw Error('dialogue_caption_clock_conflict');
  return [{utterance_id:shot.subtitle_only_utterance_id,start_frame:0,duration_frames:shot.duration_frames}];
 }
 if(placements.length!==shot.utterance_ids.length)throw Error('dialogue_caption_clock_conflict');
 return placements.map((placement,index)=>{
  const next=placements[index+1],start=placement.offset_frames,coverEnd=start+placement.duration_frames,end=Math.min(coverEnd,next?.offset_frames??coverEnd),previous=placements[index-1];
  if(placement.shot_id!==shot.shot_id||placement.utterance_id!==shot.utterance_ids[index]||placement.start_frame!==shot.start_frame+start||![start,placement.duration_frames,coverEnd,end,placement.start_sample,placement.duration_samples,placement.start_sample+placement.duration_samples].every(Number.isSafeInteger)||placement.start_sample<0||placement.duration_samples<1||start<0||placement.duration_frames<1||coverEnd>shot.duration_frames||end<=start||previous&&(previous.offset_frames>=start||previous.start_sample+previous.duration_samples>placement.start_sample))throw Error('dialogue_caption_clock_conflict');
  return{utterance_id:placement.utterance_id,start_frame:start,duration_frames:end-start};
 });
}
export const dialogueCaptionRestoreSchema=z.object({expected_revision:z.number().int().safe().nonnegative(),shot_id:z.string().min(1),utterance_id:z.string().min(1).max(128),fields:z.array(z.enum(['text','timing'])).min(1).max(2).refine(fields=>new Set(fields).size===fields.length)}).strict();
export type DialogueCaptionRestoreIntent=z.infer<typeof dialogueCaptionRestoreSchema>;
export interface DialogueCaptionAuthority {screenplay:ScreenplayV1;characters:readonly CharacterBindingV1[];mode:'native'|'postprocess'|'voiceover';clock:DialogueClockV2;dialogue:readonly DialogueAudioBindingV1[]}
/** Native owner supplies canonical persisted inputs; client intent never includes automatic values or authority. */
export async function restoreAutomaticDialogueCaption(raw:VideoCreationDocumentV2,rawIntent:DialogueCaptionRestoreIntent,authority:DialogueCaptionAuthority):Promise<VideoCreationDocumentV2>{
 const document=videoCreationDocumentSchema.parse(raw),intent=dialogueCaptionRestoreSchema.parse(rawIntent);
 if(document.revision!==intent.expected_revision)throw Error('dialogue_caption_restore_stale_revision');
 const shot=document.shots.find(shot=>shot.id===intent.shot_id),cue=shot?.dialogue_captions?.cues.find(cue=>cue.utterance_id===intent.utterance_id);
 if(!shot?.performance||!cue)throw Error('dialogue_caption_restore_target_missing');
 if(shot.locked.caption)throw Error('dialogue_caption_restore_locked');
 const resolved=resolveShotDialogue(shot.performance,authority.screenplay,authority.characters,authority.clock.shots.find(row=>row.shot_id===shot.id)?.native_audio?'original':authority.mode),measured=await resolveMeasuredShotDialogue(resolved,shot.id,authority.clock,authority.dialogue),timing=authority.clock.shots.find(row=>row.shot_id===shot.id)!;
 if(timing.duration_frames!==shot.duration_frames)throw Error('dialogue_caption_restore_clock_conflict');
 const frames=captionFramesForShot(timing,measured.map(row=>row.placement)),index=resolved.findIndex(row=>row.cue.utterance_id===intent.utterance_id);
 if(index<0)throw Error('dialogue_caption_restore_target_missing');
 if(intent.fields.includes('text')){cue.text=resolved[index]!.utterance.text;cue.text_source='screenplay';}
 if(intent.fields.includes('timing')){cue.start_frame=frames[index]!.start_frame;cue.duration_frames=frames[index]!.duration_frames;cue.timing_source='clock';}
 document.revision++;const next=videoCreationDocumentSchema.parse(document);assertCreationProposal(raw,next);return next;
}
