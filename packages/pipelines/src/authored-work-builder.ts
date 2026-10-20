import { authoredEffects } from "./pipeline-effects.js";
import { canonicalCreationValue, type FinalProductionClock, type PipelineAuthoring, type StandardInputV2 } from "@onepix/application";
import { videoCreationDocumentSchema, type ArtifactRef, type VideoCreationDocumentV2, type ResourceRevisionRef } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
import { authoredMusic } from "./pipeline-music.js";
import type { resolvePipelineAuthoringPlan } from "./authoring-plan.js";

export interface AuthoredSourceFact {
  readonly artifact: ArtifactRef;
  readonly inputs?: readonly ArtifactRef[] | undefined;
  readonly probe?: NormalizedProbe | undefined;
}
export interface AuthoredFrameFact {
  readonly index: number;
  readonly narration: string;
  /** Actual ordered synthesis parts; the single-part default is the exact spoken frame text. */
  readonly narration_parts?: readonly string[] | undefined;
  readonly visual: AuthoredSourceFact;
  readonly speech?: AuthoredSourceFact | undefined;
  readonly graphicCaption: boolean;
}
export interface AuthoredWorkFacts {
  readonly taskId: string;
  readonly title: string;
  readonly objective: string;
  readonly plan: ReturnType<typeof resolvePipelineAuthoringPlan>;
  readonly frames: readonly AuthoredFrameFact[];
  readonly sources: readonly AuthoredSourceFact[];
  readonly recipes?: readonly { readonly target_shot_id: string | null; readonly recipe: NonNullable<VideoCreationDocumentV2["shots"][number]["recipe"]> }[] | undefined;
  readonly style?: ResourceRevisionRef | undefined;
  readonly bgm: StandardInputV2["bgm"];
  readonly inventory: Parameters<typeof authoredEffects>[2];
  readonly authoring?: PipelineAuthoring | undefined;
  readonly final_clock?: FinalProductionClock | undefined;
  readonly narration_fit?: {
    readonly kind: "automatic-asset-clock";
    readonly protected_tracks: readonly VideoCreationDocumentV2["audio_tracks"][number][];
  } | undefined;
}
/** Shared pure translation: producer adapters supply facts, never a second timing/audio policy. */
export function buildAuthoredWork(input: AuthoredWorkFacts): VideoCreationDocumentV2 {
  const output = input.final_clock?.output ?? input.plan.output;
  if (input.final_clock && (input.final_clock.shots.length !== input.plan.shots.length || input.final_clock.shots.some((shot, index) => shot.id !== input.plan.shots[index]?.id) || input.plan.shots.some(shot => shot.source_audio))) throw Error("final_timing_builder_target_mismatch");
  const artifacts: VideoCreationDocumentV2["artifacts"] = [];
  const shots: VideoCreationDocumentV2["shots"] = [];
  const clips: VideoCreationDocumentV2["timeline"]["clips"] = [];
  const narration: VideoCreationDocumentV2["audio_tracks"][number]["clips"] = [];
  const sourceTracks: VideoCreationDocumentV2["audio_tracks"] = [];
  const key = (artifact: ArtifactRef) => canonicalCreationValue(artifact);
  const facts = new Map(input.sources.map(source => [key(source.artifact), source]));
  const refs = new Map<string, { id: string; revision: number }>();
  for (const frame of input.frames) {
    if (!refs.has(key(frame.visual.artifact))) refs.set(key(frame.visual.artifact), { id: `visual_${frame.index}`, revision: 0 });
    if (frame.speech && !refs.has(key(frame.speech.artifact))) refs.set(key(frame.speech.artifact), { id: `narration_${frame.index}`, revision: 0 });
  }
  const visiting = new Set<string>(), added = new Set<string>();
  const add = (fact: AuthoredSourceFact): { id: string; revision: number } => {
    const identity = key(fact.artifact);
    const ref = refs.get(identity) ?? { id: `source_${refs.size}`, revision: 0 };
    refs.set(identity, ref);
    if (added.has(identity)) return ref;
    if (visiting.has(identity)) throw Error("Producer dependency cycle");
    visiting.add(identity);
    const dependencies = (fact.inputs ?? []).map(artifact => {
      const dependency = facts.get(key(artifact));
      if (!dependency) throw Error("Original producer dependency is missing");
      return add(dependency);
    });
    artifacts.push({ ...ref, kind: fact.artifact.kind as "image" | "video" | "audio", digest: fact.artifact.digest, content: fact.artifact, dependencies });
    visiting.delete(identity); added.add(identity); return ref;
  };
  let start = 0;
  for (const frame of input.frames) {
    const authored = input.plan.shots[frame.index]!;
    if (!authored || !["image", "video"].includes(frame.visual.artifact.kind)) throw Error("Authored selected visual is missing");
    const timing = input.final_clock?.shots[frame.index];
    const visualRef = add(frame.visual), duration = timing?.duration_frames ?? authored.duration_frames, shotId = authored.id;
    const recipe = input.recipes?.find(item => item.target_shot_id === shotId)?.recipe ?? input.recipes?.find(item => item.target_shot_id === null)?.recipe;
    shots.push({ ...(recipe ? { recipe, caption: recipe.caption ?? frame.narration } : frame.graphicCaption ? { caption: frame.narration } : {}), id: shotId, intent: frame.narration, duration_frames: duration, candidates: [visualRef], selected_visual: visualRef, visual_motion: authored.visual_motion ?? { kind: frame.visual.artifact.kind === "video" ? "native_video" : "still" }, locked: { visual: false, duration: false, caption: false } });
    let visualStart = start;
    for (const [part, range] of (timing?.visual_ranges ?? [{ duration_frames: duration, source_in_frame: authored.source_in_frame ?? 0 }]).entries()) {
      clips.push({ id: `clip_${frame.index}${part ? `_part_${part}` : ""}`, shot_id: shotId, artifact: visualRef, start_frame: visualStart, duration_frames: range.duration_frames, source_in_frame: range.source_in_frame });
      visualStart += range.duration_frames;
    }
    if (visualStart !== start + duration) throw Error("final_timing_builder_range_mismatch");
    if (authored.source_audio) sourceTracks.push({ id: `source_${shotId}`, role: "source", locked: authored.source_audio.locked, clips: [{ id: `source_clip_${shotId}`, artifact: visualRef, start_frame: start, duration_frames: duration, source_in_frame: authored.source_in_frame ?? 0, gain: authored.source_audio.gain }] });
    if (frame.speech) {
      const speech = frame.speech, ref = add(speech);
      if (!speech.probe?.streams.some(stream => stream.codec_type === "audio")) throw Error("Narration requires original measured audio evidence");
      const measuredFrames = speech.probe.format.duration * output.fps.numerator / output.fps.denominator;
      const speechFrames = timing?.speech_frames ?? (input.narration_fit ? Math.ceil(measuredFrames) : Math.floor(measuredFrames));
      const voiceStart = input.narration_fit ? Math.min(start, output.duration_frames - speechFrames) : start;
      if (speechFrames < 1 || voiceStart < 0 || voiceStart + speechFrames > output.duration_frames) throw Error("Narration exceeds authored output; extend the clock or revise narration");
      if (input.narration_fit) {
        const prior = narration.at(-1);
        const protectedClips = input.narration_fit.protected_tracks.filter(track => track.role === "narration" && track.locked).flatMap(track => track.clips);
        if (prior && voiceStart < prior.start_frame + prior.duration_frames || protectedClips.some(clip => voiceStart < clip.start_frame + clip.duration_frames && clip.start_frame < voiceStart + speechFrames)) throw Error("Narration cannot fit without overlapping retained speech");
      }
      const parts=[...(frame.narration_parts??[frame.narration])];
      if(parts.join(" ")!==frame.narration)throw Error("Narration binding differs from actual producer text");
      narration.push({ narration_binding:{schema_version:1,shot_id:shotId,parts}, id: `narration_clip_${frame.index}`, artifact: ref, start_frame: voiceStart, duration_frames: speechFrames, source_in_frame: 0, gain: 1 });
    }
    start += duration;
  }
  const effects = authoredEffects(input.authoring, output, input.inventory);
  const music = authoredMusic(input.bgm, output, input.inventory);
  return videoCreationDocumentSchema.parse({ schema_version: 2, work_kind: "video", id: `work_${input.taskId}`, revision: 0,
    brief: { title: input.title, objective: input.objective, language: "zh-CN", output }, artifacts: [...artifacts, ...music.artifacts, ...effects.artifacts], shots, timeline: { clips },
    audio_tracks: [...(narration.length ? [{ id: "narration", role: "narration", locked: true, clips: narration }] : []), ...sourceTracks, ...music.tracks, ...effects.tracks], resource_bindings: input.style ? [{ ref: input.style }] : [],
  });
}
