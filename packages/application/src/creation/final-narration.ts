import type {VideoCreationDocumentV2} from "@onepix/domain";
import {canonicalCreationValue} from "./contracts.js";
type Tracks=VideoCreationDocumentV2["audio_tracks"];
export interface FinalNarrationJoin {readonly expected:readonly {shot_id:string;parts:readonly string[]}[];readonly required:readonly string[];}
/** Final-only merge; producer references have already been translated into this work. */
export function mergeFinalNarration(before:Tracks,generated:Tracks,policy:FinalNarrationJoin,namespace:string):Tracks {
 const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),expected=new Map(policy.expected.map(v=>[v.shot_id,v.parts])),fresh=new Map<string,Tracks[number]["clips"][number]>(),retire=new Set(policy.required);
 for(const track of generated)if(track.role==="narration")for(const clip of track.clips){
  const binding=clip.narration_binding,parts=binding&&expected.get(binding.shot_id);
  if(!binding||!parts?.length||!same(binding.parts,parts)||fresh.has(binding.shot_id))throw Error("production_final_narration_producer_mismatch");
  fresh.set(binding.shot_id,clip);retire.add(binding.shot_id);
 }
 for(const target of retire){const parts=expected.get(target);if(!parts||parts.length&&!fresh.has(target))throw Error("production_final_narration_output_missing");}
 const claimed=new Set<string>(),used=new Set<string>();
 const tracks=before.map(track=>{
  if(track.role!=="narration")return track;
  const clips=track.clips.flatMap(clip=>{
   const binding=clip.narration_binding;
   if(!binding){if(!track.locked&&retire.size)throw Error("production_final_narration_binding_missing");return [clip];}
   if(!retire.has(binding.shot_id))return [clip];
   if(track.locked)throw Error("production_final_narration_locked");
   if(claimed.has(binding.shot_id))throw Error("production_final_narration_binding_conflict");claimed.add(binding.shot_id);
   const replacement=fresh.get(binding.shot_id);if(!replacement)return [];
   used.add(binding.shot_id);return [{...replacement,id:clip.id}];
  });
  return same(clips,track.clips)?track:{...track,clips:clips.sort((a,b)=>a.start_frame-b.start_frame)};
 });
 for(const track of generated){
  if(track.role!=="narration"){if(!before.some(old=>old.id===track.id))tracks.push(track);continue;}
  const clips=track.clips.filter(clip=>!used.has(clip.narration_binding!.shot_id));if(!clips.length)continue;
  const previous=tracks.find(value=>value.id===track.id);
  if(previous?.role==="narration"&&!previous.locked)tracks[tracks.indexOf(previous)]={...previous,clips:[...previous.clips,...clips].sort((a,b)=>a.start_frame-b.start_frame)};
  else tracks.push({...track,id:previous?`${namespace}_${track.id}`:track.id,clips});
 }
 return tracks;
}
