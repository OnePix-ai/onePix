import { z } from "zod";

import {
  creationArtifactRevisionRefSchema,
  creationAudioTrackSchema,
  videoCreationDocumentSchema,
  type VideoCreationDocumentV2,
  type CreationDocumentV2,
} from "./creation.js";

import {
  creationVisualRequirementSchema, creationVisualMotionSchema, creationCaptionTimingSchema,
  creationTransitionSchema, creationClipHandles, creationAudioLockConflicts, creationVisualLockConflicts, type CreationTransition,
} from "./creation-composition.js";
import { shotOverlaysSchema } from "./shot-overlay.js";

const transitionEdits = z.array(z.discriminatedUnion("type", [
  z.object({ type: z.literal("upsert"), transition: creationTransitionSchema }).strict(),
  z.object({ type: z.literal("remove"), transition_id: z.string().min(1) }).strict(),
]));
const dependencies = { transition_edits: transitionEdits.optional() };
const captionTiming = { caption_timing: creationCaptionTimingSchema.nullable().optional() };
const expected_revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const target = { expected_revision, shot_id: z.string().min(1) };
const offset = { expected_revision, delta_frames: z.number().int().refine(value => value !== 0) };
const cut = { left_clip_id: z.string().min(1), right_clip_id: z.string().min(1) };
const visualOffset = { ...offset, preserve_transitions: z.literal(true).optional() };

export const precisionEditSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("roll_visual_cut"), ...visualOffset, ...cut }).strict(),
  z.object({ type: z.literal("slide_visual_clip"), ...visualOffset, ...cut, clip_id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("slip_visual_clip"), ...visualOffset, clip_id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("roll_audio_cut"), ...offset, ...cut, track_id: z.string().min(1), right_track_id: z.string().min(1).optional() }).strict(),
]);

export const creationEditSchema = z.discriminatedUnion("type", [
  ...precisionEditSchema.options,
  z.object({ type: z.literal("set_short_drama_overlays"), ...target, overlays: shotOverlaysSchema }).strict(),
  z.object({type:z.literal("set_dialogue_caption"),...target,utterance_id:z.string().min(1).max(128),text:z.string().max(20000).optional(),timing:creationCaptionTimingSchema.optional()}).strict().refine(edit=>edit.text!==undefined||edit.timing!==undefined,{message:"Dialogue caption edit requires text or timing"}),
  z.object({ type: z.literal("set_visual_treatment"), ...target, visual_requirement: creationVisualRequirementSchema.nullable(), visual_motion: creationVisualMotionSchema.nullable() }).strict(),
  z.object({ type: z.literal("set_caption_timing"), ...target, timing: creationCaptionTimingSchema.nullable() }).strict(),
  z.object({ type: z.literal("upsert_transition"), expected_revision, transition: creationTransitionSchema }).strict(),
  z.object({ type: z.literal("remove_transition"), expected_revision, transition_id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("trim_visual_clip"), expected_revision, clip_id: z.string().min(1), source_in_frame: expected_revision, duration_frames: expected_revision.min(1), ...dependencies, ...captionTiming }).strict(),
  z.object({ type: z.literal("remove_visual_clip"), expected_revision, clip_id: z.string().min(1), ...dependencies, ...captionTiming }).strict(),
  z.object({
    type: z.literal("upsert_audio_track"),
    expected_revision,
    track: creationAudioTrackSchema,
  }).strict(),
  z.object({
    type: z.literal("remove_audio_track"),
    expected_revision,
    track_id: z.string().min(1),
  }).strict(),
  z.object({
    type: z.literal("set_audio_lock"),
    expected_revision,
    track_id: z.string().min(1),
    locked: z.boolean(),
  }).strict(),
  z.object({
    type: z.literal("reorder_shots"),
    expected_revision,
    shot_ids: z.array(z.string().min(1)),
    ...dependencies,
  }).strict(),
  z.object({
    type: z.literal("select_visual"),
    ...target,
    artifact: creationArtifactRevisionRefSchema,
    visual_motion: creationVisualMotionSchema.nullable().optional(),
    ...dependencies,
  }).strict(),
  z.object({
    type: z.literal("set_caption"),
    ...target,
    caption: z.string(),
  }).strict(),
  z.object({
    type: z.literal("set_duration"),
    ...target,
    duration_frames: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    ...dependencies,
    ...captionTiming,
  }).strict(),
  z.object({
    type: z.literal("set_lock"),
    ...target,
    field: z.enum(["visual", "duration", "caption"]),
    locked: z.boolean(),
  }).strict(),
]);
export type CreationEdit = z.infer<typeof creationEditSchema>;
export type CreationEditErrorCode =
  | "DEPENDENCY_CONFLICT"
  | "CLIP_NOT_FOUND"
  | "TRANSITION_NOT_FOUND"
  | "INVALID_DOCUMENT"
  | "INVALID_EDIT"
  | "STALE_REVISION"
  | "INVALID_PERMUTATION"
  | "SHOT_NOT_FOUND"
  | "AUDIO_TRACK_NOT_FOUND"
  | "INVALID_REFERENCE"
  | "LOCKED";

export class CreationEditError extends Error {
  readonly code: CreationEditErrorCode;
  readonly affected_ids: readonly string[];

  constructor(code: CreationEditErrorCode, message: string, affectedIds: readonly string[] = []) {
    super(message);
    this.code = code;
    this.affected_ids = affectedIds;
    this.name = "CreationEditError";
  }
}

function retime(document: VideoCreationDocumentV2): void {
  const clips = document.shots.flatMap((shot) =>
    document.timeline.clips.filter((clip) => clip.shot_id === shot.id),
  );
  let frame = 0;
  for (const clip of clips) {
    clip.start_frame = frame;
    frame += clip.duration_frames;
  }
  document.timeline.clips = clips;
}

function anchorEpisodeTitles(document: VideoCreationDocumentV2): void {
  const episodeTitles = document.shots.flatMap(shot => (shot.overlays ?? []).filter(cue => cue.kind !== "character"));
  if (!episodeTitles.length) return;
  for (const shot of document.shots) {
    const retained = shot.overlays?.filter(cue => cue.kind === "character") ?? [];
    if (retained.length) shot.overlays = retained;
    else delete shot.overlays;
  }
  for (const cue of episodeTitles) {
    const shot = cue.kind === "opening" ? document.shots[0]! : document.shots.at(-1)!;
    const start_frame = cue.kind === "opening" ? 0 : shot.duration_frames - cue.duration_frames;
    shot.overlays = [...(shot.overlays ?? []), { ...cue, start_frame }];
  }
}

function transitionId(edit: z.infer<typeof transitionEdits>[number]): string {
  return edit.type === "upsert" ? edit.transition.id : edit.transition_id;
}
function updateTransitions(document: VideoCreationDocumentV2, edits: z.infer<typeof transitionEdits>): void {
  if (new Set(edits.map(transitionId)).size !== edits.length) throw new CreationEditError("INVALID_EDIT", "Duplicate transition edit identity");
  if (!edits.length) return;
  const transitions = document.timeline.transitions ??= [];
  for (const edit of edits) {
    const index = transitions.findIndex(t => t.id === transitionId(edit));
    if (edit.type === "remove") {
      if (index < 0) throw new CreationEditError("TRANSITION_NOT_FOUND", "Transition does not exist", [edit.transition_id]);
      transitions.splice(index, 1);
    } else if (index < 0) transitions.push(edit.transition);
    else transitions[index] = edit.transition;
  }
}
function transitionContext(document: VideoCreationDocumentV2, transition: CreationTransition): string {
  const index = document.timeline.clips.findIndex(clip => clip.id === transition.left_clip_id);
  const context = (clip: VideoCreationDocumentV2["timeline"]["clips"][number] | undefined) => clip && [
    clip.id, clip.shot_id, clip.artifact.id, clip.artifact.revision,
    clip.start_frame, clip.duration_frames, clip.source_in_frame,
  ];
  return JSON.stringify([context(document.timeline.clips[index]), context(document.timeline.clips[index + 1]),
    context(document.timeline.clips.find(clip => clip.id === transition.right_clip_id))]);
}
function assertDependencies(before: VideoCreationDocumentV2, after: VideoCreationDocumentV2, edits: z.infer<typeof transitionEdits>): void {
  const explicit = new Set(edits.map(transitionId));
  const affected = (before.timeline.transitions ?? []).filter(transition =>
    !explicit.has(transition.id) && transitionContext(before, transition) !== transitionContext(after, transition),
  ).map(transition => transition.id);
  for (const shot of after.shots) {
    if (shot.caption_timing && shot.caption_timing.start_frame + shot.caption_timing.duration_frames > shot.duration_frames) affected.push(`caption:${shot.id}`);
  }
  for(const shot of after.shots)for(const cue of shot.dialogue_captions?.cues??[])if(cue.start_frame+cue.duration_frames>shot.duration_frames)affected.push(`dialogue:${cue.utterance_id}`);
  if (affected.length) throw new CreationEditError("DEPENDENCY_CONFLICT", `Explicit dependent edits required: ${affected.join(", ")}`, affected);
}
function setTiming(shot: VideoCreationDocumentV2["shots"][number], timing: z.infer<typeof creationCaptionTimingSchema> | null | undefined): void {
  if (timing === undefined) return;
  if(shot.performance)throw new CreationEditError("INVALID_EDIT","V2 dialogue captions require a cue edit");
  if (shot.locked.caption && JSON.stringify(shot.caption_timing) !== JSON.stringify(timing ?? undefined)) throw new CreationEditError("LOCKED", "Shot caption is locked");
  if (timing === null) delete shot.caption_timing;
  else shot.caption_timing = timing;
}

function setShotDuration(shot: VideoCreationDocumentV2["shots"][number], frames: number): void {
  const ending = shot.overlays?.find(cue => cue.kind === "ending");
  if (ending && ending.start_frame + ending.duration_frames === shot.duration_frames && frames >= ending.duration_frames) {
    ending.start_frame = frames - ending.duration_frames;
  }
  shot.duration_frames = frames;
}

type VisualClip = VideoCreationDocumentV2["timeline"]["clips"][number];
type TimedClip = Pick<VisualClip, "id" | "start_frame" | "duration_frames" | "source_in_frame">;
type PictureEdit = Extract<CreationEdit, { type: "roll_visual_cut" | "slide_visual_clip" | "slip_visual_clip" }>;

function adjacent<C extends TimedClip>(clips: C[], leftId: string, rightId: string): [C,C] {
  const index = clips.findIndex(clip => clip.id === leftId);
  const left = clips[index], right = clips[index + 1];
  if (!left || !clips.some(clip => clip.id === rightId)) {
    throw new CreationEditError("CLIP_NOT_FOUND", "Unknown cut endpoint", [left ? rightId : leftId]);
  }
  if (!right || right.id !== rightId || left.start_frame + left.duration_frames !== right.start_frame) {
    throw new CreationEditError("DEPENDENCY_CONFLICT", "A cut needs adjacent, touching clips", [leftId, rightId]);
  }
  return [left, right];
}

// Keep the outer endpoints fixed. For slide edits the middle clip moves
// intact. A still image has no source clock, so its in-point stays unchanged.
function moveCut(left: TimedClip, right: TimedClip, delta: number, moveSource: boolean) {
  if (left.duration_frames <= -delta || right.duration_frames <= delta || moveSource && right.source_in_frame < -delta) {
    throw new CreationEditError("INVALID_EDIT", "Insufficient frames at cut", [left.id,right.id]);
  }
  left.duration_frames += delta;
  right.start_frame += delta;
  right.duration_frames -= delta;
  if (moveSource) right.source_in_frame += delta;
}

function editPicture(document: VideoCreationDocumentV2, edit: PictureEdit): void {
  const clips = document.timeline.clips;
  const isVideo = (clip: VisualClip) => document.artifacts.some(a =>
    a.id === clip.artifact.id && a.revision === clip.artifact.revision && a.kind === "video");
  const touched: VisualClip[] = [];
  if (edit.type === "slip_visual_clip") {
    const clip = clips.find(c => c.id === edit.clip_id);
    if (!clip) throw new CreationEditError("CLIP_NOT_FOUND", "Missing video clip", [edit.clip_id]);
    if (!isVideo(clip) || clip.source_in_frame < -edit.delta_frames)
      throw new CreationEditError("INVALID_EDIT", "Slip requires available video frames", [clip.id]);
    clip.source_in_frame += edit.delta_frames;
    touched.push(clip);
  } else {
    const [left, next] = adjacent(clips,edit.left_clip_id,edit.type === "slide_visual_clip" ? edit.clip_id : edit.right_clip_id);
    const right = edit.type === "slide_visual_clip" ? adjacent(clips,next.id,edit.right_clip_id)[1] : next;
    moveCut(left,right,edit.delta_frames,isVideo(right));
    if (next !== right) {
      next.start_frame += edit.delta_frames;
      touched.push(next);
    }
    touched.push(left,right);
  }
  for (const clip of touched) {
    const shot = document.shots.find(s => s.id === clip.shot_id)!;
    if (shot.locked.visual) throw new CreationEditError("LOCKED", "Visual is locked", [shot.id]);
    if (isVideo(clip) && clip.source_in_frame < creationClipHandles(document.timeline.transitions ?? [],clip.id).before_frames)
      throw new CreationEditError("DEPENDENCY_CONFLICT", "Missing transition handle", [clip.id]);
    const frames = clips.reduce((sum,c) => c.shot_id === shot.id ? sum + c.duration_frames : sum, 0);
    if (frames !== shot.duration_frames) {
      if (shot.locked.duration) throw new CreationEditError("LOCKED", "Shot duration is locked", [shot.id]);
      setShotDuration(shot,frames);
    }
  }
}

export function applyCreationEdit(
  document: CreationDocumentV2,
  edit: CreationEdit,
): VideoCreationDocumentV2 {
  if(document.work_kind!=="video")throw new CreationEditError("INVALID_DOCUMENT","Video edit requires a video work");
  const parsed = videoCreationDocumentSchema.safeParse(document);
  if (!parsed.success) {
    throw new CreationEditError("INVALID_DOCUMENT", "Invalid creation document");
  }
  const parsedEdit = creationEditSchema.safeParse(edit);
  if (!parsedEdit.success) {
    throw new CreationEditError("INVALID_EDIT", "Invalid creation edit");
  }
  edit = parsedEdit.data;
  if (edit.expected_revision !== document.revision) {
    throw new CreationEditError("STALE_REVISION", "Edit revision is stale");
  }
  const next = parsed.data;
  const before = JSON.stringify(next);
  if (edit.type === "roll_visual_cut" || edit.type === "slide_visual_clip" || edit.type === "slip_visual_clip") {
    editPicture(next,edit);
  } else if (edit.type === "roll_audio_cut") {
    const sourceTrack = (id: string) => {
      const track = next.audio_tracks.find(t => t.id === id);
      if (!track) throw new CreationEditError("AUDIO_TRACK_NOT_FOUND", "Missing audio track", [id]);
      if (track.locked) throw new CreationEditError("LOCKED", "Audio track is locked", [id]);
      if (track.role !== "source") throw new CreationEditError("INVALID_EDIT", "Use a source audio track", [id]);
      return track;
    };
    const track = sourceTrack(edit.track_id);
    const other = edit.right_track_id ? sourceTrack(edit.right_track_id) : track;
    // Standard production owns one original sound track per shot. A drama
    // instead keeps the original sound clips in a single shared track.
    if (other !== track && (track.clips.length !== 1 || other.clips.length !== 1))
      throw new CreationEditError("DEPENDENCY_CONFLICT", "Expected one source per track", [track.id,other.id]);
    const clips = other === track ? track.clips : [...track.clips,...other.clips];
    const [left,right] = adjacent(clips,edit.left_clip_id,edit.right_clip_id);
    if (right.gain_envelope || left.gain_envelope?.some(point => point.frame > left.duration_frames + edit.delta_frames))
      throw new CreationEditError("DEPENDENCY_CONFLICT", "Edit would move or truncate gain automation", [left.id,right.id]);
    moveCut(left,right,edit.delta_frames,true);
  } else if (edit.type === "upsert_transition" || edit.type === "remove_transition") {
    updateTransitions(next, [edit.type === "upsert_transition" ? { type: "upsert", transition: edit.transition } : { type: "remove", transition_id: edit.transition_id }]);
  } else if (edit.type === "trim_visual_clip" || edit.type === "remove_visual_clip") {
    const index = next.timeline.clips.findIndex(clip => clip.id === edit.clip_id);
    const clip = next.timeline.clips[index];
    if (!clip) throw new CreationEditError("CLIP_NOT_FOUND", "Visual clip does not exist", [edit.clip_id]);
    const shot = next.shots.find(shot => shot.id === clip.shot_id)!;
    if (shot.locked.visual || (shot.locked.duration && (edit.type === "remove_visual_clip" || clip.duration_frames !== edit.duration_frames))) throw new CreationEditError("LOCKED", "Visual clip is locked");
    setTiming(shot, edit.caption_timing);
    if (edit.type === "remove_visual_clip") {
      next.timeline.clips.splice(index, 1);
      const remaining = next.timeline.clips.filter(value => value.shot_id === shot.id).reduce((sum, value) => sum + value.duration_frames, 0);
      // With no materialized clips the shot retains its authored duration and caption for later selection.
      if (remaining) setShotDuration(shot, remaining);
    } else {
      const delta = edit.duration_frames - clip.duration_frames;
      clip.source_in_frame = edit.source_in_frame;
      clip.duration_frames = edit.duration_frames;
      setShotDuration(shot, shot.duration_frames + delta);
      const affected = next.timeline.clips.slice(index + 1)
        .filter(later => later.start_frame < clip.start_frame + clip.duration_frames)
        .map(later => later.id);
      if (affected.length) throw new CreationEditError("DEPENDENCY_CONFLICT", `Local trim overlaps clips: ${affected.join(", ")}`, affected);
    }
  } else if (edit.type === "upsert_audio_track") {
    const index = next.audio_tracks.findIndex(track => track.id === edit.track.id);
    const current = next.audio_tracks[index];
    if (current?.locked && JSON.stringify(current) !== JSON.stringify(edit.track)) {
      throw new CreationEditError("LOCKED", "Audio track is locked");
    }
    if (index === -1) {
      next.audio_tracks.push(edit.track);
    } else {
      next.audio_tracks[index] = edit.track;
    }
  } else if (edit.type === "remove_audio_track" || edit.type === "set_audio_lock") {
    const index = next.audio_tracks.findIndex(track => track.id === edit.track_id);
    const track = next.audio_tracks[index];
    if (!track) {
      throw new CreationEditError("AUDIO_TRACK_NOT_FOUND", "Audio track does not exist");
    }
    if (edit.type === "set_audio_lock") {
      track.locked = edit.locked;
    } else {
      if (track.locked) throw new CreationEditError("LOCKED", "Audio track is locked");
      next.audio_tracks.splice(index, 1);
    }
  } else if (edit.type === "reorder_shots") {
    const shots = new Map(next.shots.map((shot) => [shot.id, shot]));
    if (
      edit.shot_ids.length !== shots.size ||
      new Set(edit.shot_ids).size !== shots.size ||
      edit.shot_ids.some((id) => !shots.has(id))
    ) {
      throw new CreationEditError(
        "INVALID_PERMUTATION",
        "Expected a complete shot permutation",
      );
    }
    if (!edit.shot_ids.every((id, i) => next.shots[i]?.id === id)) {
      next.shots = edit.shot_ids.map((id) => shots.get(id)!);
      retime(next);
      anchorEpisodeTitles(next);
    }
  } else {
    const shot = next.shots.find((shot) => shot.id === edit.shot_id);
    if (!shot) {
      throw new CreationEditError("SHOT_NOT_FOUND", "Shot does not exist");
    }
    if (edit.type === "set_short_drama_overlays") {
      if (next.production?.recipe.id !== "short-drama") {
        throw new CreationEditError("INVALID_EDIT", "Shot overlays require a short-drama work");
      }
      for (const cue of edit.overlays) {
        if ((cue.kind === "opening" && (shot !== next.shots[0] || cue.start_frame !== 0)) ||
          (cue.kind === "ending" && (shot !== next.shots.at(-1) || cue.start_frame + cue.duration_frames !== shot.duration_frames))) {
          throw new CreationEditError("INVALID_EDIT", "The opening and ending must align with the work boundaries", [shot.id]);
        }
      }
      if (edit.overlays.length) shot.overlays = edit.overlays;
      else delete shot.overlays;
    } else if (edit.type === "set_lock") {
      shot.locked[edit.field] = edit.locked;
    } else {
      const field = edit.type === "select_visual" || edit.type === "set_visual_treatment"
        ? "visual"
        : edit.type === "set_duration" ? "duration" : "caption";
      if (shot.locked[field]) {
        throw new CreationEditError("LOCKED", `Shot ${field} is locked`);
      }
      if(edit.type==="set_dialogue_caption"){
        if(!shot.performance||!shot.dialogue_captions)throw new CreationEditError("INVALID_EDIT","Dialogue caption edit requires V2 performance");
        const cue=shot.dialogue_captions.cues.find(row=>row.utterance_id===edit.utterance_id);
        if(!cue)throw new CreationEditError("INVALID_REFERENCE","Dialogue caption cue does not exist",[edit.utterance_id]);
        if(edit.text!==undefined){cue.text=edit.text;cue.text_source="custom";}
        if(edit.timing){cue.start_frame=edit.timing.start_frame;cue.duration_frames=edit.timing.duration_frames;cue.timing_source="custom";}
      } else if (edit.type === "set_visual_treatment") {
        if (edit.visual_requirement === null) delete shot.visual_requirement;
        else shot.visual_requirement = edit.visual_requirement;
        if (edit.visual_motion === null) delete shot.visual_motion;
        else shot.visual_motion = edit.visual_motion;
      } else if (edit.type === "set_caption_timing") {
        setTiming(shot, edit.timing);
      } else if (edit.type === "select_visual") {
        const ref = edit.artifact;
        if (!shot.candidates.some((candidate) =>
          candidate.id === ref.id && candidate.revision === ref.revision,
        )) {
          throw new CreationEditError(
            "INVALID_REFERENCE",
            "Visual must match a known shot candidate",
          );
        }
        const changed = shot.selected_visual?.id !== ref.id ||
          shot.selected_visual.revision !== ref.revision;
        shot.selected_visual = ref;
        if (edit.visual_motion === null) delete shot.visual_motion;
        else if (edit.visual_motion !== undefined) shot.visual_motion = edit.visual_motion;
        for (const clip of next.timeline.clips.filter((clip) => clip.shot_id === shot.id)) {
          clip.artifact = { ...ref };
          if (changed) {
            clip.source_in_frame = 0;
          }
        }
      } else if (edit.type === "set_caption") {
        if(shot.performance)throw new CreationEditError("INVALID_EDIT","V2 dialogue captions require a cue edit");
        shot.caption = edit.caption;
      } else if (edit.type === "set_duration") {
        setTiming(shot, edit.caption_timing);
        if (shot.duration_frames !== edit.duration_frames) {
          const clips = next.timeline.clips.filter((clip) => clip.shot_id === shot.id);
          // Preserve authored gaps and cuts; adjust only the final segment and later clips.
          const last = clips.at(-1);
          if (last) {
            const delta = edit.duration_frames - shot.duration_frames;
            last.duration_frames += delta;
            const lastIndex = next.timeline.clips.indexOf(last);
            for (const clip of next.timeline.clips.slice(lastIndex + 1)) {
              clip.start_frame += delta;
            }
          }
          setShotDuration(shot, edit.duration_frames);
        }
      }
    }
  }
  const dependentEdits = "transition_edits" in edit ? edit.transition_edits ?? [] : [];
  // An explicit preserve request pins every existing transition to its pair.
  // Normal validation below still checks timing, overlaps and visual locks.
  const unchanged = "preserve_transitions" in edit && edit.preserve_transitions
    ? (document.timeline.transitions ?? []).map(transition => ({ type: "upsert" as const, transition }))
    : [];
  assertDependencies(document, next, [...dependentEdits, ...unchanged]);
  updateTransitions(next, dependentEdits);
  const visualConflicts = creationVisualLockConflicts(document, next);
  if (visualConflicts.length) throw new CreationEditError("LOCKED", "Edit changes protected visual or caption timing", visualConflicts);
  const audioConflicts = creationAudioLockConflicts(document, next);
  if (audioConflicts.length) throw new CreationEditError("LOCKED", "Edit changes protected sound or its dialogue triggers", audioConflicts);
  if (JSON.stringify(next) === before) {
    return next;
  }
  next.revision += 1;
  const result = videoCreationDocumentSchema.safeParse(next);
  if (!result.success) {
    throw new CreationEditError(
      "INVALID_DOCUMENT",
      "Edit would produce an invalid creation document",
    );
  }
  return result.data;
}
