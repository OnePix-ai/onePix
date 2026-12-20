import { canonicalCreationValue, planEpisodeComposition, usesNativeAudio, type EpisodeCompositionInput, type ShortDramaPipelineInputV2 } from "@onepix/application";
import type { AgentExecutionRequestV1 } from "./execution-request.js";

type Projection = EpisodeCompositionInput & {
  episode_id?:string; estimated_clock:boolean; speech_calls:number; native_shots:string[]; reused_shots:string[];
};

/** No model or media access. Keep paths, prompts and resource locators out of the public summary. */
function summarize(input:Projection) {
  let frame=0;
  const seams=input.clips.slice(1).map((next,index)=>{
    const prior=input.clips[index]!;
    frame+=prior.duration_frames;
    return {from:prior.id,to:next.id,frame,scene_break:!!next.scene_break};
  });
  const {clips,audio_sources,...info}=input;
  try {
    const pass=planEpisodeComposition(input);
    return {...info,seams,...pass,audio_clips:audio_sources.length,premix:pass.premix.map(batch=>batch.length)};
  } catch(error) {
    if(!(error instanceof Error)||error.message!=="production_composition_capacity_unavailable")throw error;
    const visuals=clips.map(row=>row.source_id);
    return {...info,seams:seams.slice(0,64),native_shots:info.native_shots.slice(0,64),reused_shots:info.reused_shots.slice(0,64),
      frames:clips.reduce((sum,row)=>sum+row.duration_frames,0),sources:new Set([...visuals,...audio_sources]).size,
      planes:new Set(clips.flatMap(row=>row.planes)).size,visual_inputs:new Set(visuals).size,audio_inputs:new Set(audio_sources).size,
      reasons:[],video:[],premix:[],audio_clips:audio_sources.length,blocked:"production_composition_capacity_unavailable" as const};
  }
}

type Recipe=Pick<ShortDramaPipelineInputV2,"video"|"layouts"|"output"|"shots"|"dialogue_recovery"|"presentation">;
function drama(recipe:Recipe,episode_id?:string,audio_sources:string[]=[]){
  const native_shots:string[]=[];
  const scene=(layout:string)=>recipe.layouts.find(row=>row.id===layout)?.scene.asset_id;
  const decisions=new Map(recipe.dialogue_recovery?.decisions.map(row=>[row.utterance_id,row.kind]));
  let speech_calls=0;
  const clips=recipe.shots.map((shot,i)=>{
    const id=shot.shot_id,source_id="v"+i;
    if(usesNativeAudio(recipe,shot)){
      native_shots.push(id);
      audio_sources.push(source_id);
    }else for(const {utterance_id} of shot.dialogue_cues){
      const decision=decisions.get(utterance_id);
      if(decision==="subtitle_only")continue;
      if(decision!=="reuse")speech_calls++;
      audio_sources.push("speech:"+utterance_id);
    }
    const p=recipe.presentation;
    const overlays=Number(i===0&&!!p?.opening)+Number(i===recipe.shots.length-1&&!!p?.ending)+(p?.characters??[]).filter(row=>row.shot_id===id).length;
    return {id,source_id,duration_frames:shot.duration_frames??1,
      planes:Array.from({length:shot.dialogue_cues.length+overlays},(_,n)=>i+"-"+n),
      scene_break:i>0&&scene(shot.layout_id)!==scene(recipe.shots[i-1]!.layout_id)};
  });
  return summarize({...(episode_id?{episode_id}:{}),fps:recipe.output.fps,clips,audio_sources,speech_calls,native_shots,reused_shots:[],
    estimated_clock:recipe.shots.some(shot=>shot.duration_policy==="auto")});
}

export function projectEpisodePlans(request:AgentExecutionRequestV1){
  switch(request.kind){
    case "short-drama":return [drama(request.input)];
    case "series-production":return request.input.episodes.map(row=>drama(row.recipe,row.episode_id,
      (row.audio_cues??[]).map(cue=>"effect:"+(cue.source?canonicalCreationValue(cue.source):cue.id))));
    case "standard":
    case "asset-based":{
      const a=request.input.authoring;
      if(!a?.output||!a.shots?.every(shot=>shot.duration_frames))return [];
      const native_shots:string[]=[],reused_shots:string[]=[];
      const audio_sources=(a.effect_tracks??[]).flatMap(track=>track.clips.map(clip=>canonicalCreationValue(clip.source)));
      const clips=a.shots.map((shot,i)=>{
        const source=shot.source??shot.source_artifact??shot.source_work;
        const source_id=source?canonicalCreationValue(source):"generate:"+i;
        if(source)reused_shots.push(shot.id);
        if(shot.source_audio){audio_sources.push(source_id);native_shots.push(shot.id);}
        if(a.narration)audio_sources.push("speech:"+i);
        return {id:shot.id,source_id,duration_frames:shot.duration_frames!,planes:[]};
      });
      return [summarize({fps:a.output.fps,clips,audio_sources,speech_calls:a.narration?clips.length:0,native_shots,reused_shots,estimated_clock:a.narration})];
    }
    default:return [];
  }
}
