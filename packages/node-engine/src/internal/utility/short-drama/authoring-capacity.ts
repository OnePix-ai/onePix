import {screenplaySchema,videoCreationDocumentSchema,type ScreenplayV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {shortDramaPipelineInputSchema,validateShortDramaScreenplay,projectDraftDialogueCaption} from "@onepix/application";
import {compositionLimits} from "@onepix/media";

/** Authoring-known minima; actual measured clocks and resolved decoration counts are checked later. */
export function assertDramaAuthoringCapacity(document:VideoCreationDocumentV2,raw:unknown,screenplay:ScreenplayV1):void {
 const work=videoCreationDocumentSchema.parse(document),input=shortDramaPipelineInputSchema.parse(raw),script=screenplaySchema.parse(screenplay);
 validateShortDramaScreenplay(input,script);
 for(const previous of work.shots){
  const next=input.shots.find(shot=>shot.shot_id===previous.id);
  const addsCaptionsToLockedDraft = !previous.performance && previous.locked.caption && (!next || next.dialogue_cues.length > 0);
  const ordinary=previous.caption!==undefined||previous.caption_timing!==undefined||previous.recipe?.caption!==undefined;
  if(addsCaptionsToLockedDraft||ordinary&&!projectDraftDialogueCaption(previous,next?.dialogue_cues??[])||previous.dialogue_captions?.cues.some(cue=>(cue.text_source==="custom"||cue.timing_source==="custom")&&!next?.dialogue_cues.some(row=>row.utterance_id===cue.utterance_id)))throw Error("drama_authoring_caption_conflict");
 }
 const lines=script.scenes.flatMap(scene=>scene.utterances),counts=input.shots.map(shot=>{
  const previous=work.shots.find(row=>row.id===shot.shot_id);
  const projected=previous&&projectDraftDialogueCaption(previous,shot.dialogue_cues);
  return Number(Boolean(previous?.recipe?.title))+shot.dialogue_cues.filter(cue=>{
   const custom=previous?.dialogue_captions?.cues.find(row=>row.utterance_id===cue.utterance_id&&row.text_source==="custom");
   return (projected?.text??custom?.text??lines.find(row=>row.utterance_id===cue.utterance_id)!.text).length>0;
  }).length;
 }),visuals=input.shots.length,audio=lines.length,rasters=counts.reduce((n,count)=>n+count,0),output=input.output;
 if(counts.some(count=>count+1>16)||rasters>compositionLimits.maxRasterPlanes||visuals+audio>compositionLimits.maxSources||audio>compositionLimits.maxAudioClips||visuals>compositionLimits.maxClips||visuals*2+audio*8+rasters*2>compositionLimits.maxInputArguments||output.duration_frames>compositionLimits.maxFrames||BigInt(output.duration_frames)*BigInt(output.fps.denominator)>BigInt(compositionLimits.maxDurationSeconds)*BigInt(output.fps.numerator))throw Error("drama_authoring_composition_capacity");
}
