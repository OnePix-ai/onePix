import { z } from "zod";
import {
  creationAudioLockConflicts,
  creationAudioTrackSchema,
  videoCreationDocumentSchema,
  type CreationAudioTrack,
  type CreationDocumentV2,
  type VideoCreationDocumentV2,
} from "@onepix/domain";
import type { AudioSources } from "./creation-audio-bindings.js";

const frame = z.number().int().safe().nonnegative();
const rangeSchema = z.object({
  track_id: creationAudioTrackSchema.shape.id,
  clip_id: creationAudioTrackSchema.shape.clips.element.shape.id,
  start_frame: frame,
  duration_frames: frame.min(2),
}).strict();
export const dialogueRangeSchema = rangeSchema.extend({
  mode: z.literal("source_mix").optional(),
  source: z.string().min(1),
  source_in_frame: frame.optional(),
  crossfade_frames: frame.min(1).optional(),
});
export const audioGainRangeSchema = rangeSchema.extend({
  gain_multiplier: z.number().finite().min(0).max(4).refine(value => value !== 1, "Choose a new gain multiplier"),
  ramp_frames: frame.min(1).optional(),
});

type AudioClip = CreationAudioTrack["clips"][number];
const endFrame = (clip: { start_frame: number; duration_frames: number }) => clip.start_frame + clip.duration_frames;

function editableTrack(document: VideoCreationDocumentV2, track: CreationAudioTrack): boolean {
  if (track.locked) return false;
  // Locked tracks also protect their transitive ducking sources.
  const withoutTrack = document.audio_tracks.filter(row => row.id !== track.id);
  return !creationAudioLockConflicts(document, { ...document, audio_tracks: withoutTrack }).length;
}

function audioWindow(document: VideoCreationDocumentV2, clip: AudioClip) {
  if (clip.gain === 0 || clip.sample_timing || clip.dialogue_binding) return;
  const end = endFrame(clip);
  if (end > document.brief.output.duration_frames) return;

  const source = document.artifacts.find(row => row.id === clip.artifact.id && row.revision === clip.artifact.revision);
  if (source?.kind !== "audio" && source?.kind !== "video") return;
  const start_frame = clip.start_frame + (clip.fade_in_frames ?? 0);
  const end_frame = end - (clip.fade_out_frames ?? 0);
  if (end_frame - start_frame >= 2) return { start_frame, end_frame, source };
}

function containsVisualRange(document: VideoCreationDocumentV2, start: number, end: number): boolean {
  return document.timeline.clips.some(visual => visual.start_frame <= start && endFrame(visual) >= end);
}

function replacementRole(track: CreationAudioTrack): boolean {
  return track.role === "dialogue" || track.role === "narration" || track.role === "source";
}

function replacementWindow(document: VideoCreationDocumentV2, track: CreationAudioTrack, clip: AudioClip) {
  const window = audioWindow(document, clip);
  if (window && (window.source.kind === "audio" || track.role === "source") &&
      containsVisualRange(document, clip.start_frame, endFrame(clip))) return window;
}

function isUnityThroughout(points: AudioClip["gain_envelope"], start: number, end: number): boolean {
  if (!points?.length) return true;
  let left = points[0]!;
  if (start < left.frame && left.gain !== 1) return false;
  for (const right of points.slice(1)) {
    if (right.frame > start && left.frame < end && (left.gain !== 1 || right.gain !== 1)) return false;
    left = right;
  }
  return end <= left.frame || left.gain === 1;
}

export function canReplaceDialogueRange(document: CreationDocumentV2): boolean {
  return document.work_kind === "video" && document.audio_tracks.some(track =>
    replacementRole(track) && editableTrack(document, track) && track.clips.some(clip => replacementWindow(document, track, clip) !== undefined)
  );
}

export function canAdjustAudioRange(document: CreationDocumentV2): boolean {
  return document.work_kind === "video" && document.audio_tracks.some(track =>
    editableTrack(document, track) && track.clips.some(clip => {
      const window = audioWindow(document, clip);
      return window && document.timeline.clips.some(visual =>
        Math.min(endFrame(visual), window.end_frame) - Math.max(visual.start_frame, window.start_frame) >= 2);
    })
  );
}

type RangeAction = "replace_dialogue_range" | "adjust_audio_range";
const rejectRange = (action: RangeAction) => (field: string, message: string): never => {
  throw new z.ZodError([{ code: "custom", path: ["document", action, field], message }]);
};

function parseRange<T extends z.ZodType>(schema: T, raw: unknown, action: RangeAction): z.output<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new z.ZodError(parsed.error.issues.map(issue => ({
    ...issue, path: ["document", action, ...issue.path],
  })));
  return parsed.data;
}

function exactRange(track: CreationAudioTrack, clip: AudioClip, window: NonNullable<ReturnType<typeof audioWindow>>,
  request: z.infer<typeof rangeSchema>, reject: ReturnType<typeof rejectRange>) {
  const { start_frame, duration_frames } = request;
  const end_frame = start_frame + duration_frames;
  if (!Number.isSafeInteger(end_frame) || start_frame < window.start_frame || end_frame > window.end_frame) {
    reject("start_frame", "The edit must fit within the original audio clip and preserve its existing fades");
  }
  if (track.clips.some(row => row.id !== clip.id && row.start_frame < end_frame && endFrame(row) > start_frame)) {
    reject("clip_id", "The edit overlaps another clip on the same track");
  }
  const offset = start_frame - clip.start_frame;
  const end = offset + duration_frames;
  if (!isUnityThroughout(clip.gain_envelope, offset, end)) {
    reject("clip_id", "The edit would change an existing gain adjustment in this window");
  }
  return { offset, end, end_frame };
}

function rangeEnvelope(clip: AudioClip, offset: number, end: number, ramp: number, gain: number) {
  const previous = clip.gain_envelope ?? [];
  const points = previous.filter(point => point.frame < offset);
  points.push({ frame: offset, gain: 1 }, { frame: offset + ramp, gain });
  if (end - ramp > offset + ramp) points.push({ frame: end - ramp, gain });
  points.push({ frame: end, gain: 1 }, ...previous.filter(point => point.frame > end));
  return points;
}

/** Fade between exact source windows without shifting the original or changing other tracks.
 * A source-mix patch expects the full corrected mix, including the ambience, on its own input clock. */
export function compileDialogueRange(document: VideoCreationDocumentV2, raw: unknown, sources: AudioSources): VideoCreationDocumentV2 {
  const reject: ReturnType<typeof rejectRange> = rejectRange("replace_dialogue_range");
  const request = parseRange(dialogueRangeSchema, raw, "replace_dialogue_range");
  const track = document.audio_tracks.find(row => row.id === request.track_id);
  const sourceMix = request.mode === "source_mix";
  if (!track || !replacementRole(track) || sourceMix !== (track.role === "source") || !editableTrack(document, track)) {
    reject("track_id", sourceMix ? "Select an unlocked source track and supply the full corrected source mix" : "Select an unlocked, independent dialogue or narration track");
  }

  const clip = track.clips.find(row => row.id === request.clip_id);
  const window = clip && replacementWindow(document, track, clip);
  if (!clip || !window) reject("clip_id", "Select an editable audio clip contained in one visual clip");
  const { start_frame, duration_frames } = request;
  const { offset, end } = exactRange(track, clip, window, request, reject);

  const source_in_frame = request.source_in_frame ?? 0;
  const crossfade = request.crossfade_frames ?? 1;
  if (crossfade > Math.floor(duration_frames / 2)) reject("crossfade_frames", "Crossfades must fit inside the replacement window");
  if (!Number.isSafeInteger(source_in_frame + duration_frames)) reject("source_in_frame", "Replacement source range exceeds frame limits");
  const replacement = sources.get(request.source);
  if (!replacement) reject("source", "Select an available task-owned audio source");
  if (replacement.digest === window.source.digest && source_in_frame === clip.source_in_frame + offset) {
    reject("source_in_frame", "Replacement repeats the original source range");
  }
  const adopted = document.artifacts.find(row => row.id === replacement.id && row.revision === replacement.revision);
  if (adopted && (adopted.kind !== "audio" || adopted.digest !== replacement.digest ||
      adopted.content.id !== replacement.content.id || adopted.content.task_id !== replacement.content.task_id)) {
    reject("source", "The selected source conflicts with an existing artifact revision");
  }

  const revision = document.revision + 1;
  if (!Number.isSafeInteger(revision)) reject("clip_id", "Work revision exceeds integer limits");
  const patchId = `dialogue_replacement_${revision}`;
  if (document.audio_tracks.some(row => row.clips.some(value => value.id === patchId))) {
    reject("clip_id", "The replacement clip identity already exists");
  }

  const gain_envelope = rangeEnvelope(clip, offset, end, crossfade, 0);
  const patch: AudioClip = {
    id: patchId,
    artifact: { id: replacement.id, revision: replacement.revision },
    start_frame, duration_frames, source_in_frame,
    gain: clip.gain, fade_in_frames: crossfade, fade_out_frames: crossfade,
  };
  const clips = [...track.clips.map(row => row.id === clip.id ? { ...row, gain_envelope } : row), patch]
    .sort((left, right) => left.start_frame - right.start_frame);
  return videoCreationDocumentSchema.parse({
    ...document, revision,
    artifacts: adopted ? document.artifacts : [...document.artifacts, replacement],
    audio_tracks: document.audio_tracks.map(row => row.id === track.id ? { ...row, clips } : row),
  });
}

/** Change the selected source level with short ramps inside one current visual clip. */
export function compileAudioGainRange(document: VideoCreationDocumentV2, raw: unknown): VideoCreationDocumentV2 {
  const reject: ReturnType<typeof rejectRange> = rejectRange("adjust_audio_range");
  const request = parseRange(audioGainRangeSchema, raw, "adjust_audio_range");
  const track = document.audio_tracks.find(row => row.id === request.track_id);
  if (!track || !editableTrack(document, track)) reject("track_id", "Select an unlocked audio track");
  const clip = track.clips.find(row => row.id === request.clip_id);
  const window = clip && audioWindow(document, clip);
  if (!clip || !window) reject("clip_id", "Select an editable audio clip");
  const { offset, end, end_frame } = exactRange(track, clip, window, request, reject);
  if (!containsVisualRange(document, request.start_frame, end_frame)) reject("start_frame", "The gain edit must fit inside one visual clip");
  const ramp = request.ramp_frames ?? 1;
  if (ramp > Math.floor(request.duration_frames / 2)) reject("ramp_frames", "Ramps must fit inside the gain edit window");
  if (clip.gain * request.gain_multiplier > 4) reject("gain_multiplier", "The adjusted gain exceeds the clip gain limit");
  const gain_envelope = rangeEnvelope(clip, offset, end, ramp, request.gain_multiplier);
  const clips = track.clips.map(row => row.id === clip.id ? { ...row, gain_envelope } : row);
  return videoCreationDocumentSchema.parse({ ...document, revision: document.revision + 1,
    audio_tracks: document.audio_tracks.map(row => row.id === track.id ? { ...row, clips } : row),
  });
}
