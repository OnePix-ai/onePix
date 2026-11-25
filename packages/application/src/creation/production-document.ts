import {mergeFinalNarration,type FinalNarrationJoin} from "./final-narration.js";
import { videoCreationDocumentSchema, type CreationArtifactRevisionRef, type VideoCreationDocumentV2 } from "@onepix/domain";
import { canonicalCreationValue } from "./contracts.js";
import { assertCreationProposal } from "./session-service.js";
import { resolvedStyleResourceBindings, type ResolvedStylePlanV1 } from "./resolved-style-plan.js";
import { projectDraftDialogueCaption } from "./dialogue-caption.js";
const key=(ref:CreationArtifactRevisionRef)=>`${ref.id}:${ref.revision}`;

type AudioTrack = VideoCreationDocumentV2["audio_tracks"][number];
type SourceRange = Pick<AudioTrack["clips"][number],"artifact"|"start_frame"|"duration_frames"|"source_in_frame">;
function sameSourceRange(a:SourceRange,b:SourceRange){
 return key(a.artifact)===key(b.artifact)&&a.start_frame===b.start_frame&&a.duration_frames===b.duration_frames&&a.source_in_frame===b.source_in_frame;
}
function mergePreparedAudio(before:VideoCreationDocumentV2,generated:AudioTrack[]):AudioTrack[]{
 const original=before.audio_tracks.map(track=>{
  const replacement=generated.find(candidate=>candidate.id===track.id);
  if(!replacement)return track;
  if(track.role==="source"&&replacement.role==="source"&&replacement.clips.length&&replacement.clips.every(clip=>
   track.clips.some(existing=>sameSourceRange(existing,clip))||before.timeline.clips.some(visual=>track.id===`source_${visual.shot_id}`&&sameSourceRange(visual,clip))))return track;
  return replacement;
 });
 return [...original,...generated.filter(track=>!before.audio_tracks.some(existing=>existing.id===track.id))];
}

function deriveTimeline(before:VideoCreationDocumentV2, generated:VideoCreationDocumentV2, mapArtifact:(ref:CreationArtifactRevisionRef)=>CreationArtifactRevisionRef):VideoCreationDocumentV2["timeline"] {
 const timeline=generated.timeline;
 const lockedShots=new Set(before.shots.filter(shot=>shot.locked.visual).map(shot=>shot.id));
 const lockedClips=new Set(before.timeline.clips.filter(clip=>lockedShots.has(clip.shot_id)).map(clip=>clip.id));
 const protectedIds=new Set(lockedClips);
 for(const transition of before.timeline.transitions??[]){
  if(lockedClips.has(transition.left_clip_id)||lockedClips.has(transition.right_clip_id)){
   protectedIds.add(transition.left_clip_id);
   protectedIds.add(transition.right_clip_id);
  }
 }
 // The producer assigns temporary clip IDs. Recover the authored identity by shot
 // and segment position. The proposal check still validates the actual locked edit.
 const aliases=new Map<string,string>();
 for(const shot of before.shots){
  const previous=before.timeline.clips.filter(clip=>clip.shot_id===shot.id);
  if(!previous.some(clip=>protectedIds.has(clip.id)))continue;
  const next=timeline.clips.filter(clip=>clip.shot_id===shot.id);
  if(previous.length!==next.length)continue;
  previous.forEach((clip,index)=>{if(protectedIds.has(clip.id))aliases.set(next[index]!.id,clip.id);});
 }
 const retained=new Set(aliases.values());
 const used=new Set([...retained,...timeline.clips.map(clip=>clip.id)]);
 let ordinal=0;
 for(const clip of timeline.clips){
  if(aliases.has(clip.id)||!retained.has(clip.id))continue;
  let id:string;
  do{id=`clip_${ordinal++}`;}while(used.has(id));
  aliases.set(clip.id,id);
  used.add(id);
 }
 const clipId=(id:string)=>aliases.get(id)??id;
 return {
  ...timeline,
  clips:timeline.clips.map(clip=>({...clip,id:clipId(clip.id),artifact:mapArtifact(clip.artifact)})),
  ...(timeline.transitions?{transitions:timeline.transitions.map(transition=>({...transition,left_clip_id:clipId(transition.left_clip_id),right_clip_id:clipId(transition.right_clip_id)}))}:{}),
 };
}
/** Keep one work identity and immutable alternatives across actual kernel phases. */
export function deriveProductionDocument(before:VideoCreationDocumentV2,raw:VideoCreationDocumentV2,namespace:string,copies:readonly {generated:CreationArtifactRevisionRef;original:CreationArtifactRevisionRef}[]=[],finalNarration?:FinalNarrationJoin,stylePlan?:ResolvedStylePlanV1,automaticCaptionTiming:readonly string[]=[]):VideoCreationDocumentV2{
 const {delivery_fps:_generatedDeliveryRate,...generated}=videoCreationDocumentSchema.parse(raw),refs=new Map<string,CreationArtifactRevisionRef>();
 // Shot IDs are authored ownership boundaries. Media copy mappings authorize
 // media aliases only; they never authorize relocating or discarding custom copy.
 for(const previous of before.shots){
  if(generated.shots.some(shot=>shot.id===previous.id))continue;
  const customDialogue=previous.dialogue_captions?.cues.some(cue=>cue.text_source==="custom"||cue.timing_source==="custom");
  const authoredOrdinary=!previous.performance&&(previous.caption!==undefined||previous.caption_timing!==undefined||previous.recipe?.caption!==undefined);
  if(customDialogue||authoredOrdinary)throw Error("production_document_caption_rescope_conflict");
 }

 if(new Set(copies.map(value=>key(value.generated))).size!==copies.length)throw Error("production_document_copy_mapping_conflict");
 const semantics=({id:_id,revision:_revision,...value}:VideoCreationDocumentV2["artifacts"][number])=>canonicalCreationValue(value);
 for(const artifact of generated.artifacts){
  const copied=copies.find(value=>key(value.generated)===key(artifact));
  if(copied){
   const original=before.artifacts.find(value=>key(value)===key(copied.original));
   if(!original||original.kind==="text"||artifact.kind!==original.kind||artifact.digest!==original.digest||"placeholder" in original&&original.placeholder||"placeholder" in artifact&&artifact.placeholder)throw Error("production_document_copy_mapping_mismatch");
   refs.set(key(artifact),copied.original);continue;
  }
  const existing=before.artifacts.find(value=>key(value)===key(artifact)&&semantics(value)===semantics(artifact))??before.artifacts.find(value=>semantics(value)===semantics(artifact));
  const ref=existing?{id:existing.id,revision:existing.revision}:{id:`${namespace}_${artifact.id}`,revision:0};
  if(before.artifacts.some(value=>key(value)===key(ref)&&semantics(value)!==semantics(artifact)))throw Error("production_document_artifact_identity_conflict");
  refs.set(key(artifact),ref);
 }
 if(copies.some(value=>!generated.artifacts.some(artifact=>key(artifact)===key(value.generated))))throw Error("production_document_copy_mapping_missing");
 const map=(ref:CreationArtifactRevisionRef)=>refs.get(key(ref))??ref;
 const additions=generated.artifacts.map(artifact=>({...artifact,...map(artifact),dependencies:artifact.dependencies.map(map)})).filter(artifact=>!before.artifacts.some(value=>key(value)===key(artifact)));
 const audio=generated.audio_tracks.map(track=>({...track,clips:track.clips.map(clip=>({...clip,artifact:map(clip.artifact)}))}));
 const bindings=[...before.resource_bindings];
 const approved=stylePlan?resolvedStyleResourceBindings(before.resource_bindings,stylePlan):[];
 for(const binding of generated.resource_bindings){
  if(bindings.some(value=>canonicalCreationValue(value)===canonicalCreationValue(binding)))continue;
  const replacement=approved.find(value=>canonicalCreationValue(value)===canonicalCreationValue(binding)),index=bindings.findIndex(value=>canonicalCreationValue(value.ref)===canonicalCreationValue(binding.ref)&&value.target_shot_id===binding.target_shot_id);
  if(replacement&&index>=0){bindings[index]=replacement;continue;}
  if(binding.ref.kind!=="style"||binding.target_shot_id!==undefined||bindings.some(value=>value.ref.kind==="style"&&value.target_shot_id===binding.target_shot_id))throw Error("production_document_resource_pin_conflict");
  bindings.push(binding);
 }
 const result=videoCreationDocumentSchema.parse({...generated,...(before.continuity?{continuity:before.continuity}:{}),...(before.delivery_fps?{delivery_fps:before.delivery_fps}:{}),resource_bindings:bindings,id:before.id,revision:before.revision+1,artifacts:[...before.artifacts,...additions],
  shots:generated.shots.map(shot=>{
   const previous=before.shots.find(value=>value.id===shot.id),candidates=[...(previous?.candidates??[]),...shot.candidates.map(map)];
   const selected=generated.artifacts.find(artifact=>shot.selected_visual&&key(artifact)===key(shot.selected_visual));
   const placeholder=selected&&"placeholder" in selected&&selected.placeholder?.kind==="storyboard";
   let dialogueCaptions=shot.dialogue_captions;
   const draftCaption=previous&&shot.performance?projectDraftDialogueCaption(previous,shot.performance.dialogue_cues):undefined;
   if(shot.performance){
    if(previous&&!previous.performance&&((previous.caption!==undefined||previous.caption_timing!==undefined||previous.recipe?.caption!==undefined)&&!draftCaption||
      previous.locked.caption&&shot.performance.dialogue_cues.length>0))throw Error("production_document_dialogue_caption_migration_conflict");
    if(draftCaption)dialogueCaptions={schema_version:1,cues:dialogueCaptions!.cues.map(cue=>cue.utterance_id===draftCaption.utterance_id?{...draftCaption}:cue)};
    if(previous?.dialogue_captions){
     const old=previous.dialogue_captions.cues;
     if(old.some(cue=>(cue.text_source==="custom"||cue.timing_source==="custom")&&!dialogueCaptions!.cues.some(next=>next.utterance_id===cue.utterance_id)))throw Error("production_document_dialogue_caption_removed_custom");
     dialogueCaptions={schema_version:1,cues:dialogueCaptions!.cues.map(cue=>{const retained=old.find(value=>value.utterance_id===cue.utterance_id);return retained?{...cue,...(retained.text_source==="custom"?{text:retained.text,text_source:retained.text_source}:{}),...(retained.timing_source==="custom"?{start_frame:retained.start_frame,duration_frames:retained.duration_frames,timing_source:retained.timing_source}:{})}:cue;})};
     if(previous.locked.caption&&canonicalCreationValue(previous.dialogue_captions)!==canonicalCreationValue(dialogueCaptions))throw Error("production_document_dialogue_caption_locked");
    }
   }else if(previous?.dialogue_captions)throw Error("production_document_dialogue_caption_authority_conflict");
   const derived={...shot,...(dialogueCaptions?{dialogue_captions:dialogueCaptions}:{}),...(!placeholder&&previous?.visual_requirement?{visual_requirement:previous.visual_requirement}:{}),...(previous?.continuity?{continuity:previous.continuity}:{}),...(previous&&(previous.locked.caption||previous.caption!==undefined)?{caption:previous.caption}:{}),...(previous&&(previous.locked.caption||previous.caption_timing&&!automaticCaptionTiming.includes(shot.id))?{caption_timing:previous.caption_timing}:{}),...(previous?.recipe?{recipe:previous.recipe}:{}),locked:previous?.locked??shot.locked,candidates:candidates.filter((ref,index)=>candidates.findIndex(value=>key(value)===key(ref))===index),selected_visual:shot.selected_visual?map(shot.selected_visual):null};
   // A locked absence must remove the generated field, not retain undefined in
   // the JSON document that will be sealed by the production owner store.
   if(derived.caption===undefined||draftCaption)delete derived.caption;
   if(derived.caption_timing===undefined||draftCaption)delete derived.caption_timing;
   return derived;
  }),
  timeline:deriveTimeline(before,generated,map),
  audio_tracks:finalNarration?mergeFinalNarration(before.audio_tracks,audio,finalNarration,namespace):mergePreparedAudio(before,audio),
 });
 assertCreationProposal(before,result);return result;
}
