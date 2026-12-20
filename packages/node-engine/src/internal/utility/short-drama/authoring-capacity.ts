import {fitInheritedOverlayCopy,overlayTitleSchema,screenplaySchema,shotOverlayCopyLimits,videoCreationDocumentSchema,type ScreenplayV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {compositionClockFits,usesNativeAudio,originalUtterances,shortDramaPipelineInputSchema,validateShortDramaScreenplay,projectDraftDialogueCaption} from "@onepix/application";
import { compositionLimits} from "@onepix/media";

/** Authoring-known minima; actual measured clocks and resolved decoration counts are checked later. */
export function assertDramaAuthoringCapacity(document:VideoCreationDocumentV2,raw:unknown,screenplay:ScreenplayV1):void {
 const work=videoCreationDocumentSchema.parse(document),input=shortDramaPipelineInputSchema.parse(raw),script=screenplaySchema.parse(screenplay);
 validateShortDramaScreenplay(input,script);
 const preservesOverlays = work.production?.recipe.id === "short-drama" && Boolean(work.production.snapshot);
 if (!preservesOverlays && (input.presentation?.opening || input.presentation?.ending)) {
  overlayTitleSchema.parse(input.presentation.series_title ?? fitInheritedOverlayCopy(work.brief.title, shotOverlayCopyLimits.seriesTitle));
 }
 for(const previous of work.shots){
  const next=input.shots.find(shot=>shot.shot_id===previous.id);
  const addsCaptionsToLockedDraft = !previous.performance && previous.locked.caption && (!next || next.dialogue_cues.length > 0);
  const ordinary=previous.caption!==undefined||previous.caption_timing!==undefined||previous.recipe?.caption!==undefined;
  if(addsCaptionsToLockedDraft||ordinary&&!projectDraftDialogueCaption(previous,next?.dialogue_cues??[])||previous.dialogue_captions?.cues.some(cue=>(cue.text_source==="custom"||cue.timing_source==="custom")&&!next?.dialogue_cues.some(row=>row.utterance_id===cue.utterance_id)))throw Error("drama_authoring_caption_conflict");
 }
 const lines=script.scenes.flatMap(scene=>scene.utterances),counts=input.shots.map((shot,index)=>{
  const previous=work.shots.find(row=>row.id===shot.shot_id);
  const projected=previous&&projectDraftDialogueCaption(previous,shot.dialogue_cues);
  const overlays = preservesOverlays ? previous?.overlays?.length ?? 0 : (input.presentation?.characters ?? []).filter(cue => cue.shot_id === shot.shot_id).length +
   Number(index === 0 && Boolean(input.presentation?.opening)) +
   Number(index === input.shots.length - 1 && Boolean(input.presentation?.ending));
  return overlays+Number(Boolean(previous?.recipe?.title))+shot.dialogue_cues.filter(cue=>{
   const custom=previous?.dialogue_captions?.cues.find(row=>row.utterance_id===cue.utterance_id&&row.text_source==="custom");
   return (projected?.text??custom?.text??lines.find(row=>row.utterance_id===cue.utterance_id)!.text).length>0;
  }).length;
 });
 const visuals=input.shots.length,authored=work.audio_tracks.filter(track=>track.role==="music"||track.role==="effect").flatMap(track=>track.clips),
 speech=lines.length-originalUtterances(input).size-(input.dialogue_recovery?.decisions.filter(row=>row.kind==='subtitle_only').length??0),
 audio=speech+new Set(authored.map(clip=>JSON.stringify([clip.artifact.id,clip.artifact.revision]))).size,
 audioClips=speech+input.shots.filter(shot=>usesNativeAudio(input,shot)).length+authored.length,rasters=counts.reduce((n,count)=>n+count,0),output=input.output;
 const minimumFrames=input.shots.reduce((n,shot)=>n+(shot.duration_frames??1),0);
 if(!compositionClockFits(minimumFrames,output.fps)||counts.some(count=>count+1>16)||rasters>compositionLimits.maxRasterPlanes||visuals+audio>compositionLimits.maxSources||audioClips>compositionLimits.maxAudioClips||visuals>compositionLimits.maxClips||output.duration_frames>compositionLimits.maxFrames||BigInt(output.duration_frames)*BigInt(output.fps.denominator)>BigInt(compositionLimits.maxDurationSeconds)*BigInt(output.fps.numerator))throw Error("drama_authoring_composition_capacity");
}
