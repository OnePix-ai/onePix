import { z } from "zod";
import type { VideoCreationDocumentV2 } from "./creation.js";

const frame = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveFrame = frame.min(1);
const identity = z.string().min(1);
const gain = z.number().finite().min(0).max(4);

export const creationVisualRequirementSchema = z.object({
  motion: z.enum(["optional", "required"]),
  description: z.string().min(1),
}).strict();
const crop = z.object({
  center_x: z.number().finite().min(0).max(1),
  center_y: z.number().finite().min(0).max(1),
  zoom: z.number().finite().min(1).max(8),
}).strict().refine(value => {
  const half = 1 / (2 * value.zoom);
  return value.center_x >= half && value.center_x <= 1 - half &&
    value.center_y >= half && value.center_y <= 1 - half;
}, { message: "Normalized crop must stay inside the source image", params: { constraint: "image_crop_out_of_bounds" } });
// Centers and zoom interpolate linearly over shot-relative [0, duration_frames - 1].
// Shot-relative clocks concatenate that shot's core clip frames, excluding timeline gaps.
// Transition handles hold the nearest endpoint transform rather than extrapolating.
// The crop has normalized width and height 1/zoom; output fitting is a later compiler concern.
export const creationVisualMotionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("still") }).strict(),
  z.object({ kind: z.literal("native_video") }).strict(),
  z.object({ kind: z.literal("image_pan_zoom"), interpolation: z.literal("linear"), from: crop, to: crop }).strict(),
]);
// Caption timing uses the same cumulative shot-core clock (absence means the whole shot).
export const creationCaptionTimingSchema = z.object({ start_frame: frame, duration_frames: positiveFrame }).strict();
// Crossfade uses a linear incoming weight (frame - window.start_frame) / duration_frames
// inside its half-open window, and outgoing weight 1 - incoming. A cut has no blend window.
export const creationTransitionSchema = z.discriminatedUnion("kind", [
  z.object({ id: identity, kind: z.literal("cut"), left_clip_id: identity, right_clip_id: identity, duration_frames: z.literal(0) }).strict(),
  z.object({ id: identity, kind: z.literal("crossfade"), left_clip_id: identity, right_clip_id: identity, duration_frames: positiveFrame }).strict(),
]);
export type CreationTransition = z.infer<typeof creationTransitionSchema>;
// Clip-relative envelope points interpolate linearly and hold the first/last gain outside
// their point range. Fade-in rises 0→1 on [0, fade_in_frames]; fade-out falls 1→0 on
// [duration_frames - fade_out_frames, duration_frames]. Missing controls are identity gain.
export const creationAudioEnvelopeFields = {
  gain,
  fade_in_frames: frame.optional(),
  fade_out_frames: frame.optional(),
  gain_envelope: z.array(z.object({ frame, gain }).strict()).min(2).optional(),
};
// Ranges use the document frame clock, are half-open, and contain their attack/release ramps.
// Each scheduled range ramps 1→gain through attack, holds gain, then ramps gain→1
// through release. Source IDs bind dialogue dependencies; there is no implicit level detector
// or automatic range following when a source moves. Outside scheduled ranges gain is 1.
// Gain, linear envelope, linear fades and ducking attenuation multiply; no implicit looping.
export const creationAudioDuckingSchema = z.object({
  source_track_ids: z.array(identity).min(1),
  ranges: z.array(creationCaptionTimingSchema).min(1),
  gain: z.number().finite().min(0).max(1),
  attack_frames: frame,
  release_frames: frame,
}).strict();

export function creationTransitionWindow(transition: CreationTransition, cutFrame: number) {
  creationTransitionSchema.parse(transition);
  frame.parse(cutFrame);
  const before = Math.floor(transition.duration_frames / 2);
  const after = transition.duration_frames - before;
  const start_frame = cutFrame - before;
  const end_frame = cutFrame + after;
  if (start_frame < 0 || !Number.isSafeInteger(end_frame)) throw new Error(`Invalid transition window: ${transition.id}`);
  return { start_frame, end_frame, left_handle_frames: after, right_handle_frames: before };
}

/** Requires the unique, adjacent transitions of a validated creation document. */
export function creationClipHandles(transitions: readonly CreationTransition[], clipId: string) {
  let before_frames = 0;
  let after_frames = 0;
  for (const transition of transitions) {
    if (transition.right_clip_id === clipId) before_frames = Math.floor(transition.duration_frames / 2);
    if (transition.left_clip_id === clipId) after_frames = transition.duration_frames - Math.floor(transition.duration_frames / 2);
  }
  return { before_frames, after_frames };
}

function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}

/** A protected audible result includes every transitive dialogue trigger, excluding lock metadata. */
export function creationAudioLockConflicts(before: VideoCreationDocumentV2, after: VideoCreationDocumentV2): string[] {
  const conflicts: string[] = [];
  for (const locked of before.audio_tracks.filter(track => track.locked)) {
    const pending = [locked.id];
    const seen = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const previous = before.audio_tracks.find(track => track.id === id);
      const next = after.audio_tracks.find(track => track.id === id);
      const audible = (track: typeof previous) => track && { ...track, locked: undefined };
      if (canonical(audible(previous)) !== canonical(audible(next))) {
        conflicts.push(locked.id);
        break;
      }
      pending.push(...previous?.ducking?.source_track_ids ?? []);
    }
  }
  return conflicts;
}

/** Visual locks also protect selected-media trims and transitions that touch that shot. */
export function creationVisualLockConflicts(before: VideoCreationDocumentV2, after: VideoCreationDocumentV2): string[] {
  const conflicts: string[] = [];
  const visual = (document: VideoCreationDocumentV2, shotId: string) => {
    const shot = document.shots.find(value => value.id === shotId);
    const clips = document.timeline.clips.filter(clip => clip.shot_id === shotId);
    const ids = new Set(clips.map(clip => clip.id));
    return {
      requirement: shot?.visual_requirement, motion: shot?.visual_motion,
      clips: clips.map(clip => ({ id: clip.id, artifact: clip.artifact, source_in_frame: clip.source_in_frame, duration_frames: clip.duration_frames })),
      transitions: (document.timeline.transitions ?? []).filter(t => ids.has(t.left_clip_id) || ids.has(t.right_clip_id)).sort((a, b) => a.id.localeCompare(b.id)),
    };
  };
  for (const shot of before.shots) {
    const next = after.shots.find(value => value.id === shot.id);
    if (shot.locked.visual && canonical(visual(before, shot.id)) !== canonical(visual(after, shot.id))) conflicts.push(shot.id);
    // Silent native performances carry a required, empty cue list.
    if (shot.locked.caption && canonical({caption:shot.caption,timing:shot.caption_timing,dialogue:shot.dialogue_captions?.cues??[]}) !== canonical({caption:next?.caption,timing:next?.caption_timing,dialogue:next?.dialogue_captions?.cues??[]})) conflicts.push(`caption:${shot.id}`);
  }
  return conflicts;
}
