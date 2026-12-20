import type { PipelineAuthoredShot, PipelineAuthoring } from "./pipeline-authoring.js";

/** Both the authoring policy and compiler budget the same finite output.
 * Source inspection separately limits the size and clock of each input. */
export const compositionPlanningLimits = Object.freeze({
  maxFrames: 18_000, maxDurationSeconds: 300, maxInputArguments: 180, maxSources: 128, maxAudioClips: 128,
  maxClips: 64, maxRasterPlanes: 128,
});

/** Per-process limits remain independent of the episode and of source inspection. */
export const compositionPassLimits = Object.freeze({
  maxFrames: 7_200, maxDurationSeconds: 240, maxSources: 48, maxRasterPlanes: 64,
  maxAudioInputs: Math.floor(compositionPlanningLimits.maxInputArguments / 8),
});

export function compositionClockFits(frames: number, fps: { numerator: number; denominator: number }): boolean {
  return frames <= compositionPlanningLimits.maxFrames &&
    BigInt(frames) * BigInt(fps.denominator) <= BigInt(compositionPlanningLimits.maxDurationSeconds) * BigInt(fps.numerator);
}

/** Picture/overlay and decoded stereo PCM inputs feed separate compiler passes. */
export function compositionInputsFit(visuals: number, audio: number, planes: number): boolean {
  return (visuals + planes) * 2 <= compositionPlanningLimits.maxInputArguments && audio * 8 <= compositionPlanningLimits.maxInputArguments;
}

/** Use the selected timeline, never a prior plan's estimated speech clock. */
export function episodeCutPreviews({fps,clips}:{
  fps:{numerator:number;denominator:number};
  clips:readonly {shot_id:string;start_frame:number;duration_frames:number}[];
}){
  const seconds=(frames:number)=>frames*fps.denominator/fps.numerator;
  const last=clips.at(-1);
  if(!last)return [];
  const end=seconds(last.start_frame+last.duration_frames);
  return clips.slice(1).map((shot,i)=>({
    from:clips[i]!.shot_id,to:shot.shot_id,frame:shot.start_frame,
    start_seconds:Math.max(0,seconds(shot.start_frame)-2),end_seconds:Math.min(end,seconds(shot.start_frame)+2),
  }));
}

export type EpisodeClip = {
  id: string; source_id: string; duration_frames: number; planes: string[];
  before_frames?: number; after_frames?: number; scene_break?: boolean;
};
export interface EpisodeCompositionInput {
  fps: {numerator:number;denominator:number};
  clips: EpisodeClip[];
  audio_sources: string[];
  output_planes?: {id:string;start_frame:number;duration_frames:number}[];
}

/** Half-open frame ranges on the original clock. Handles belong to both sides
 * of a cut. A reused source only consumes one input in a given process. */
export function planEpisodeComposition(input:EpisodeCompositionInput) {
  const {fps, clips, audio_sources, output_planes=[]}=input;
  const limit=compositionPlanningLimits, pass=compositionPassLimits;
  let frames=0;
  const rows=clips.map(clip=>{
    const start=frames;
    frames+=clip.duration_frames;
    return {...clip,start,end:frames};
  });
  const audio=[...new Set(audio_sources)], visuals=new Set(clips.map(c=>c.source_id));
  const sources=new Set([...audio,...visuals]).size;
  const planes=new Set([...clips.flatMap(c=>c.planes),...output_planes.map(p=>p.id)]).size;
  if (!clips.length || clips.length>limit.maxClips || clips.some(c=>!Number.isSafeInteger(c.duration_frames)||c.duration_frames<1) ||
      sources>limit.maxSources || audio_sources.length>limit.maxAudioClips || planes>limit.maxRasterPlanes || !compositionClockFits(frames,fps))
    throw Error("production_composition_capacity_unavailable");
  const clock=Math.min(pass.maxFrames,Number(BigInt(pass.maxDurationSeconds)*BigInt(fps.numerator)/BigInt(fps.denominator)));
  const reasons:("clock"|"sources"|"audio_inputs"|"planes"|"visual_inputs")[]=[];
  if(frames>clock)reasons.push("clock");
  if(sources>pass.maxSources)reasons.push("sources");
  if(audio.length>pass.maxAudioInputs)reasons.push("audio_inputs");
  if(planes>pass.maxRasterPlanes)reasons.push("planes");
  if(!compositionInputsFit(visuals.size,0,planes))reasons.push("visual_inputs");
  const premix:string[][]=[];
  for(let i=0;i<audio.length;i+=pass.maxAudioInputs)premix.push(audio.slice(i,i+pass.maxAudioInputs));
  const video=[];
  for(let start=0;start<frames;){
    const ceiling=Math.min(frames,start+clock);
    const candidates=rows.filter(row=>row.end>start&&row.end<=ceiling).map(row=>row.end).reverse();
    if(!candidates.length)candidates.push(ceiling);
    const preferred=rows.filter(row=>row.scene_break&&row.start>start&&row.start<=ceiling).map(row=>row.start).reverse();
    const ends=new Set([...(ceiling===frames?[frames]:[]),...preferred,...candidates]);
    let next;
    for(const end of ends){
      const active=rows.filter(row=>row.start-(row.before_frames??0)<end && row.end+(row.after_frames??0)>start);
      const visual_inputs=new Set(active.map(c=>c.source_id)).size;
      const overlays=output_planes.filter(p=>p.start_frame<end&&p.start_frame+p.duration_frames>start);
      const count=new Set([...active.flatMap(c=>c.planes),...overlays.map(p=>p.id)]).size;
      if(visual_inputs<=pass.maxSources && count<=pass.maxRasterPlanes && compositionInputsFit(visual_inputs,0,count)){
        next={start_frame:start,end_frame:end,clip_ids:active.map(c=>c.id),visual_inputs,planes:count};
        break;
      }
    }
    if(!next||next.end_frame<=start)throw Error("production_composition_capacity_unavailable");
    video.push(next);
    start=next.end_frame;
  }
  return {frames,sources,visual_inputs:visuals.size,audio_inputs:audio.length,planes,reasons,premix,video};
}

/** A proposal only. A new cut changes the storyboard and possibly paid calls.
 * Never replay the source action twice or alter an approved/locked shot. */
export function previewShotSplit(
  shot:{shot_id:string;duration_frames?:number|undefined;duration_policy:string;dialogue_cues:readonly {utterance_id:string}[]},
  fps:EpisodeCompositionInput["fps"],maxSeconds:number,
){
  const frames=shot.duration_frames, max_frames=Math.floor(maxSeconds*fps.numerator/fps.denominator);
  if(!frames||max_frames<1||frames<=max_frames)return;
  const count=Math.ceil(frames/max_frames);
  const at=(index:number)=>Math.floor(index*frames/count);
  const cue=(index:number)=>Math.floor(index*shot.dialogue_cues.length/count);
  return {shot_id:shot.shot_id,locked:shot.duration_policy==="locked",frames,max_frames,
    parts:Array.from({length:count},(_,i)=>({part:i+1,start_frame:at(i),duration_frames:at(i+1)-at(i),
      utterance_ids:shot.dialogue_cues.slice(cue(i),cue(i+1)).map(row=>row.utterance_id)}))};
}

export function pipelineAuthoredInputsFit(shots: readonly PipelineAuthoredShot[], narration: boolean, effects: PipelineAuthoring["effect_tracks"], planes: number): boolean {
  const visuals = new Set<string>(), audio = new Set<string>();
  let clips = 0;
  for (const [index, shot] of shots.entries()) {
    const source = shot.source ?? shot.source_artifact ?? (shot.source_work && {source_work:shot.source_work});
    const id = source ? JSON.stringify(source) : `generated:${index}`;
    visuals.add(id);
    if (shot.source_audio) { audio.add(id); clips++; }
    if (narration) { audio.add(`narration:${index}`); clips++; }
  }
  for (const track of effects ?? []) for (const clip of track.clips) { audio.add(JSON.stringify(clip.source)); clips++; }
  return new Set([...visuals,...audio]).size <= compositionPlanningLimits.maxSources &&
    clips <= compositionPlanningLimits.maxAudioClips && planes <= compositionPlanningLimits.maxRasterPlanes;
}
