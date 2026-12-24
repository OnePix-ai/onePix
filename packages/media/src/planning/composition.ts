import {planEpisodeComposition} from "@onepix/application";
import {compositionTextIdentity} from "../contracts/composition.js";
import {authoredSceneText,creationDeliveryOutput,creationVisibleTitle} from "@onepix/domain";
import { z } from "zod";
import { sameResourceRevision, creationClipHandles, videoCreationDocumentSchema, creationTransitionWindow } from "@onepix/domain";
import { compositionJobFields, compositionLimits, compositionSampleBoundary, CompositionError, type CompositionScene, type CompositionSourceBinding } from "../contracts/composition.js";
import { intendedArtifactSchema, mediaJobSchema, type MediaJob } from "../contracts/media-job.js";
import { exactSourceRangeFits } from "../contracts/exact-timing.js";

export type CompositionJob = Extract<MediaJob, { kind: "composition" }>;
export function compositionPasses(job:Pick<CompositionJob,"clips"|"scenes"|"audio"|"output_spec"|"document">) {
  const layout=(id:string)=>job.document.shots.find(shot=>shot.id===id)?.performance?.layout.id;
  return planEpisodeComposition({
    fps:job.output_spec.fps,
    clips:job.clips.map((clip,i)=>({...clip,
      scene_break:i>0&&!!layout(clip.shot_id)&&layout(clip.shot_id)!==layout(job.clips[i-1]!.shot_id),
      planes:job.scenes.find(s=>s.shot_id===clip.shot_id)!.layers
      .flatMap(p=>p.kind==="image" || p.kind==="raster" && p.coordinate_space==="scene" ? [p.id] : [])})),
    output_planes:job.scenes.flatMap(s=>s.layers.flatMap(p=>p.kind==="raster" && p.coordinate_space==="output" ? [p] : [])),
    audio_sources:job.audio.map(c=>c.source_id),
  });
}
const inputSchema = z.object({ document: videoCreationDocumentSchema, sources: compositionJobFields.sources, scenes: compositionJobFields.scenes.optional(), output: intendedArtifactSchema }).strict();
export type CompositionPlanInput = z.input<typeof inputSchema>;
const key = (ref: { id: string; revision: number }) => `${ref.id}@${ref.revision}`;
const fail = (code: ConstructorParameters<typeof CompositionError>[0], ids: string[], detail: string): never => { throw new CompositionError(code, ids, detail); };
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }

export function videoCoverage(source: CompositionSourceBinding): { duration_ticks: string; time_base: { numerator: number; denominator: number } } {
  if (source.evidence.kind !== "video") return fail("MISSING_CONTENT", [source.original.id], "Selected source has no video stream");
  const { frames, time_base } = source.evidence;
  let end = BigInt(frames[0]!.pts);
  const start = end;
  for (const [index, frame] of frames.entries()) {
    // With reordered codecs, packet duration can belong to a different presentation frame.
    // A decoded VFR picture covers up to the next observed PTS; only the final picture uses
    // its measured duration. Limit any presentation hold to one second instead of padding
    // arbitrary missing timestamps or extending coverage past the final decoded picture.
    const next = frames[index + 1];
    const extent = next ? BigInt(next.pts) - BigInt(frame.pts) : BigInt(frame.duration);
    if (extent <= 0n || extent * BigInt(time_base.numerator) > BigInt(time_base.denominator)) fail("SOURCE_TIMING", [source.original.id], "Decoded presentation timestamps are unordered or exceed the one-second sampling interval");
    end = BigInt(frame.pts) + BigInt(frame.duration);
  }
  return { duration_ticks: String(end - start), time_base };
}

/** Some MP4 edit lists truncate the original sound at the last whole millisecond.
 * Allow silence for that exact remainder only when the picture ends there too. */
export function originalSoundEndsAtCut(source: CompositionSourceBinding, endFrame: number, fps: { numerator: number; denominator: number }): boolean {
  if (source.evidence.kind !== "video" || !source.evidence.audio) return false;
  const end = BigInt(endFrame) * BigInt(fps.denominator);
  const rate = BigInt(fps.numerator);
  const { duration_ticks, time_base } = videoCoverage(source);
  return BigInt(duration_ticks) * BigInt(time_base.numerator) * rate === end * BigInt(time_base.denominator)
    && BigInt(source.evidence.audio.samples) === (end * 1000n / rate) * 48n;
}

/** Host-only compiler facts, absent from portable/model inputs. Historical title
 * fallback requires a committed original policy and never authorizes dispatch;
 * explicit titles come from the separately authenticated fixed-sample owner. */
export function planComposition(raw: unknown, options?:{readonly historicalTitleFallback?:true;readonly explicitPresentationTitles?:readonly {readonly shot_id:string;readonly title:string}[]}): CompositionJob {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return fail("INVALID", [], "Invalid composition input");
  const { document, sources, output } = parsed.data;
  const presentation=options?.explicitPresentationTitles??[];
  if(presentation.length>64||new Set(presentation.map(value=>value.shot_id)).size!==presentation.length||presentation.some(value=>!document.shots.some(shot=>shot.id===value.shot_id)||!value.title.trim()||value.title.length>20000))fail("INVALID",[],"Explicit presentation titles differ from the authored shot inventory");
  const visibleTitle=(shot:typeof document.shots[number])=>shot.recipe?.title??presentation.find(value=>value.shot_id===shot.id)?.title??creationVisibleTitle(shot);
  const { width, height, fps, duration_frames } = document.brief.output;
  const output_spec = { width, height, fps, duration_frames };
  if (!compositionJobFields.output_spec.safeParse(output_spec).success || document.timeline.clips.length > compositionLimits.maxClips) fail("LIMIT", [document.id], "Composition exceeds frame, clip or canvas capacity");
  if (document.delivery_fps) {
    const delivery = creationDeliveryOutput(document);
    if (!compositionJobFields.output_spec.safeParse({ width, height, fps: delivery.fps, duration_frames: delivery.duration_frames }).success) {
      fail("LIMIT", [document.id], "Delivery frame rate exceeds output frame or duration capacity");
    }
  }
  if (document.audio_tracks.reduce((sum, track) => sum + track.clips.length, 0) > compositionLimits.maxAudioClips) fail("LIMIT", document.audio_tracks.map(track => track.id), "Composition exceeds finite audio clip capacity");
  for (const track of document.audio_tracks) {
    if ((track.ducking?.ranges.length ?? 0) > compositionLimits.maxDuckingRanges) fail("LIMIT", [track.id], "Scheduled ducking exceeds range capacity");
    for (const clip of track.clips) if ((clip.gain_envelope?.length ?? 0) > compositionLimits.maxEnvelopePoints) fail("LIMIT", [clip.id], "Audio envelope exceeds point capacity");
  }
  if (new Set(sources.map(source => key(source.original))).size !== sources.length) fail("INVALID", [], "Duplicate source binding");
  const bindings = new Map(sources.map(source => [key(source.original), source]));
  const used = new Set<string>();
  const resolve = (ref: { id: string; revision: number }, owner: string) => {
    const source = bindings.get(key(ref));
    const original = document.artifacts.find(artifact => key(artifact) === key(ref));
    if (!source || !original || original.digest !== source.original.digest || source.artifact.task_id !== output.task_id) return fail("MISSING_CONTENT", [owner, ref.id], "Exact task-owned source binding is missing");
    if (original.kind !== source.artifact.kind || source.evidence.kind !== source.artifact.kind) fail("SOURCE_TIMING", [owner, ref.id], "Selected source kind differs from its decoded media evidence");
    used.add(key(ref)); return source;
  };
  for (const shot of document.shots) if (!shot.selected_visual || !document.timeline.clips.some(clip => clip.shot_id === shot.id)) fail("MISSING_CONTENT", [shot.id], "Authored shot has no materialized selected visual");
  let end = 0;
  const prefixes = new Map<string, number>();
  const clips = document.timeline.clips.map((clip, index) => {
    if (clip.start_frame !== end) fail("GAP", [document.timeline.clips[index - 1]?.id, clip.id].filter((id): id is string => id !== undefined), "Timeline has an unrenderable gap");
    end = clip.start_frame + clip.duration_frames;
    const source = resolve(clip.artifact, clip.id);
    const handles = creationClipHandles(document.timeline.transitions ?? [], clip.id);
    if (source.evidence.kind === "audio") fail("MISSING_CONTENT", [clip.id], "Visual source has no picture");
    if (source.evidence.kind === "video") {
      const coverage = videoCoverage(source);
      if (clip.source_in_frame < handles.before_frames || !exactSourceRangeFits({ schema_version: 1, stream_index: 0, ...coverage }, {
        source_in_frame: clip.source_in_frame - handles.before_frames,
        duration_frames: clip.duration_frames + handles.before_frames + handles.after_frames, fps,
      })) fail("SOURCE_RANGE", [clip.id], "Selected video source cannot supply its core and transition handles");
    }
    const shot_prefix_frames = prefixes.get(clip.shot_id) ?? 0;
    prefixes.set(clip.shot_id, shot_prefix_frames + clip.duration_frames);
    return { id: clip.id, shot_id: clip.shot_id, source_id: key(clip.artifact), start_frame: clip.start_frame, duration_frames: clip.duration_frames, source_in_frame: clip.source_in_frame, ...handles, shot_prefix_frames };
  });
  if (end !== duration_frames) fail("GAP", [clips.at(-1)?.id ?? document.id], "Timeline does not cover the requested output duration");
  const audio = document.audio_tracks.flatMap(track => track.clips.map(clip => {
    const source = resolve(clip.artifact, clip.id);
    const evidence = source.evidence.kind === "image" ? undefined : source.evidence.audio;
    if(clip.sample_timing){
      const timing=clip.sample_timing;
      if(!evidence||source.evidence.kind!=="audio"||timing.source_in_sample+timing.duration_samples!==evidence.samples)fail("SOURCE_RANGE",[clip.id],"Exact canonical dialogue must consume its original measured source once");
      return {id:clip.id,track_id:track.id,source_id:key(clip.artifact),start_sample:timing.start_sample,duration_samples:timing.duration_samples,source_start_sample:timing.source_in_sample,source_samples:timing.duration_samples,terminal_adjustment_samples:0};
    }
    const source_start_sample = compositionSampleBoundary(clip.source_in_frame, fps);
    const sourceEnd = compositionSampleBoundary(clip.source_in_frame + clip.duration_frames, fps);
    const start_sample = compositionSampleBoundary(clip.start_frame, fps);
    const duration_samples = compositionSampleBoundary(clip.start_frame + clip.duration_frames, fps) - start_sample;
    let source_samples = sourceEnd - source_start_sample;
    if (!evidence) return fail("SOURCE_RANGE", [clip.id], "Selected audio source cannot supply its full finite source range");
    if (sourceEnd > evidence.samples) {
      const numerator = BigInt(evidence.samples) * BigInt(fps.numerator), denominator = 48_000n * BigInt(fps.denominator);
      const wholeSourceFrames = Number((numerator + denominator - 1n) / denominator);
      const padding = duration_samples - evidence.samples;
      const completeSpeech = (track.role === "narration" && clip.narration_binding || track.role === "dialogue" && clip.dialogue_binding)
        && source.evidence.kind === "audio" && clip.source_in_frame === 0 && clip.duration_frames === wholeSourceFrames
        && padding >= 0 && padding <= compositionSampleBoundary(1, fps);
      const roundedSound = track.role === "source" && originalSoundEndsAtCut(source, clip.source_in_frame + clip.duration_frames, fps);
      if (!completeSpeech && !roundedSound) fail("SOURCE_RANGE", [clip.id], "Selected audio source cannot supply its full finite source range");
      source_samples = evidence.samples - source_start_sample;
    }
    return { id: clip.id, track_id: track.id, source_id: key(clip.artifact), start_sample, duration_samples, source_start_sample, source_samples, terminal_adjustment_samples: duration_samples - source_samples };
  }));
  const scenes: CompositionScene[] = parsed.data.scenes ?? document.shots.map(shot => ({ shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width, height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }));
  if (new Set(scenes.map(scene => scene.shot_id)).size !== scenes.length || scenes.length !== document.shots.length) fail("INVALID", [], "Every shot requires one scene plane definition");
  const firstShot = document.shots.find(shot => shot.id === clips[0]?.shot_id);
  // Only a verified read-only original producing policy may replay old metadata fallback.
  let titleMeasured = !(options?.historicalTitleFallback ? firstShot?.recipe?.title ?? document.brief.title : firstShot && visibleTitle(firstShot));
  const planeIds = new Set<string>();
  for (const scene of scenes) {
    const shot = document.shots.find(shot => shot.id === scene.shot_id);
    if (!shot) fail("INVALID", [scene.shot_id], "Scene references missing shot");
    const rect = scene.media.rect;
    if (rect.x + rect.width > width || rect.y + rect.height > height || scene.media.corner_radius_px > Math.min(rect.width, rect.height) / 2) fail("LIMIT", [scene.shot_id], "Media geometry is outside output canvas");
    const text=authoredSceneText(shot!);
    const requestedTitle=options?.historicalTitleFallback ? shot!.recipe?.title ?? (firstShot?.id===shot!.id ? document.brief.title : "") : visibleTitle(shot!);
    if(requestedTitle && !text.some(cue=>cue.role==="title"))text.unshift({role:"title",content:requestedTitle,start_frame:0,duration_frames:shot!.duration_frames});
    const seenText=new Set<string>();
    for (const plane of scene.layers) {
      if (plane.kind === "media") continue;
      if (plane.kind === "shape" || plane.kind === "image") {
        const rect = plane.rect;
        if (rect.x + rect.width > width || rect.y + rect.height > height || plane.corner_radius_px > Math.min(rect.width, rect.height) / 2 || plane.kind === "shape" && plane.border_width_px > Math.ceil(16 * width / 1080) || plane.corner_radius_px > Math.ceil(64 * width / 1080)) fail("LIMIT", [plane.id], "Decoration geometry exceeds the bounded output canvas");
        if(plane.kind==="image"){
          if(plane.artifact.task_id!==output.task_id||planeIds.has(plane.id))fail("INVALID",[plane.id],"Image layer ownership or identity is invalid");
          planeIds.add(plane.id);
        }
        continue;
      }
      if (planeIds.has(plane.id)) fail("INVALID", [plane.id], "Raster identity must be unique");
      planeIds.add(plane.id);
      if (plane.artifact.task_id !== output.task_id || plane.start_frame + plane.duration_frames > (plane.coordinate_space === "scene" ? shot!.duration_frames : duration_frames)) fail("INVALID", [plane.id], "Raster ownership or visibility is invalid");
      if (!plane.text) continue;
      const { measurement: m, measurement_ref } = plane.text;
      const identity=compositionTextIdentity(m);
      const cue=text.find(cue=>compositionTextIdentity(cue)===identity);
      if(!cue || seenText.has(identity) || shot!.performance && m.schema_version!==2)fail("TEXT_EVIDENCE",[plane.id],"Measured text identity differs from the exact authored cue set");
      seenText.add(identity);
      const expected=cue!.content;
      const safe = m.safe_area;
      if (!document.resource_bindings.some(binding => sameResourceRevision(binding.ref, m.style) && (binding.target_shot_id === undefined || binding.target_shot_id === shot!.id))) fail("TEXT_EVIDENCE", [plane.id], "Measured text style differs from the authored shot resource binding");
      if (measurement_ref.task_id !== output.task_id || m.raster_digest !== plane.artifact.digest || m.work.id !== document.id || m.work.revision !== document.revision || m.shot_id !== shot!.id || m.content !== expected || m.width !== width || m.height !== height || safe.x + safe.width > width || safe.y + safe.height > height || m.bounds.some(bound => bound.x < safe.x || bound.y < safe.y || bound.x + bound.width > safe.x + safe.width || bound.y + bound.height > safe.y + safe.height)) fail("TEXT_EVIDENCE", [plane.id], "Text measurement does not match current work, raster or safe area");
      if ((m.role !== "title" || shot!.performance) && (plane.coordinate_space !== "scene" || plane.start_frame !== cue!.start_frame || plane.duration_frames !== cue!.duration_frames)) fail("TEXT_EVIDENCE", [plane.id], "Text visibility must match the exact authored cue clock");
      if(m.role==="title")titleMeasured=true;
    }
    if (seenText.size!==text.length) fail("TEXT_EVIDENCE", [shot!.id], "Every authored cue needs one exact measured raster");
  }
  if (!titleMeasured) fail("TEXT_EVIDENCE", [document.id], "Title needs an actual measured raster");
  if (planeIds.size > compositionLimits.maxRasterPlanes) fail("LIMIT", [...planeIds], "Composition exceeds raster plane capacity");
  try { compositionPasses({clips,audio,scenes,output_spec,document}); }
  catch { fail("LIMIT",clips.map(clip=>clip.id),"Composition exceeds episode or single render capacity"); }
  const transitions = (document.timeline.transitions ?? []).map(transition => {
    const right = clips.find(clip => clip.id === transition.right_clip_id)!;
    const window = creationTransitionWindow(transition, right.start_frame);
    return { id: transition.id, left_clip_id: transition.left_clip_id, right_clip_id: transition.right_clip_id, duration_frames: transition.duration_frames, start_frame: window.start_frame, end_frame: window.end_frame };
  });
  const job = mediaJobSchema.safeParse({
    schema_version: 1, kind: "composition", operation: "compose_exact_timeline", document,
    work: { id: document.id, revision: document.revision }, output_spec, gap_policy: "reject", output,
    sources: sources.filter(source => used.has(key(source.original))), scenes, clips, transitions, audio,
    audio_policy: { sample_rate: 48000, channels: 2, channel_conversion: "duplicate_mono_preserve_stereo", normalize: false, limiter: { limit: 0.95, attack_ms: 5, release_ms: 50, auto_level: false, compensate_latency: true } },
  });
  if (!job.success || job.data.kind !== "composition") fail("LIMIT", [document.id], "Compiled job exceeds strict numeric capacity");
  return freeze(job.data as CompositionJob);
}
