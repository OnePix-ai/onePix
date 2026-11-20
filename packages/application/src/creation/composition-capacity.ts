import type { PipelineAuthoredShot, PipelineAuthoring } from "./pipeline-authoring.js";

/** Both the authoring policy and compiler budget the same finite output.
 * Source inspection separately limits the size and clock of each input. */
export const compositionPlanningLimits = Object.freeze({
  maxFrames: 7_200, maxDurationSeconds: 240, maxInputArguments: 180, maxSources: 48, maxAudioClips: 128,
});

export function compositionClockFits(frames: number, fps: { numerator: number; denominator: number }): boolean {
  return frames <= compositionPlanningLimits.maxFrames &&
    BigInt(frames) * BigInt(fps.denominator) <= BigInt(compositionPlanningLimits.maxDurationSeconds) * BigInt(fps.numerator);
}

/** Picture/overlay and decoded stereo PCM inputs feed separate compiler passes. */
export function compositionInputsFit(visuals: number, audio: number, planes: number): boolean {
  return (visuals + planes) * 2 <= compositionPlanningLimits.maxInputArguments && audio * 8 <= compositionPlanningLimits.maxInputArguments;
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
    clips <= compositionPlanningLimits.maxAudioClips && compositionInputsFit(visuals.size,audio.size,planes);
}
