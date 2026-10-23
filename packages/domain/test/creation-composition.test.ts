import { describe, expect, it } from "vitest";
import { videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

const motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.6, center_y: 0.5, zoom: 2 } };
const transition = { id: "fade_1", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5 };
function authored() {
  const base = creationFixture();
  return { ...base, shots: base.shots.map((shot, i) => i === 0 ? { ...shot, visual_requirement: { motion: "required", description: "推进到人物的眼睛" }, visual_motion: structuredClone(motion), caption: "你好，世界！ <&> 🎬", caption_timing: { start_frame: 10, duration_frames: 170 } } : shot), timeline: { ...base.timeline, transitions: [structuredClone(transition)] } };
}
function sound(): domain.VideoCreationDocumentV2 {
  const base = creationFixture();
  return { ...base, audio_tracks: [
    { id: "voice", role: "narration", locked: false, clips: [{ id: "voice_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 50, duration_frames: 100, source_in_frame: 0, gain: 1 }] },
    { id: "music", role: "music", locked: false, clips: [{ id: "music_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 400, source_in_frame: 0, gain: 0.5, fade_in_frames: 10, fade_out_frames: 20, gain_envelope: [{ frame: 0, gain: 0.5 }, { frame: 200, gain: 1 }, { frame: 400, gain: 0.5 }] }], ducking: { source_track_ids: ["voice"], ranges: [{ start_frame: 40, duration_frames: 120 }], gain: 0.25, attack_frames: 10, release_frames: 10 } },
  ] };
}

describe("creation composition authoring", () => {
  it.each(["native_video", "still", "image_pan_zoom"] as const)("locates a draft %s strategy without selected media without accepting fabricated completion", kind => {
    const base = creationFixture();
    const draft = { ...base, artifacts: [], timeline: { clips: [] }, resource_bindings: [], shots: [
      { id: "private_rejected_shot", intent: "Rabbit jumps", duration_frames: 90, candidates: [], locked: { visual: false, duration: false, caption: false },
        visual_requirement: { motion: "required", description: "A clear continuous jump" } },
    ] };
    expect(videoCreationDocumentSchema.safeParse(draft).success).toBe(true);
    const invalid = { ...draft, shots: [{ ...draft.shots[0], visual_motion: kind === "image_pan_zoom" ? motion : { kind } }] };
    const result = videoCreationDocumentSchema.safeParse(invalid);
    expect(result.success).toBe(false);
    if (result.success) throw Error("An unbound visual strategy must remain invalid");
    expect(result.error.issues).toMatchObject([{ code: "custom", path: ["shots", 0, "visual_motion"], params: { constraint: "visual_motion_requires_selected_visual" } }]);
  });
  it.each([
    ["visual_motion_media_kind_mismatch", { visual_motion: { kind: "native_video" } }, "visual_motion"],
    ["required_motion_requires_moving_strategy", { visual_motion: { kind: "still" } }, "visual_motion"],
    ["image_pan_zoom_requires_two_frames", { duration_frames: 1 }, "duration_frames"],
    ["caption_timing_requires_caption_within_shot", { caption: undefined }, "caption_timing"],
  ])("retains the selected-media safety constraint %s with a precise field", (constraint, change, field) => {
    const work = authored();
    Object.assign(work.shots[0]!, change);
    const result = videoCreationDocumentSchema.safeParse(work);
    expect(result.success).toBe(false);
    if (result.success) throw Error("Invalid completed media must remain invalid");
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["shots", 0, field], params: { constraint } }));
  });
  it("accepts required image motion and retains one caption authority", () => {
    const parsed = videoCreationDocumentSchema.parse(authored());
    expect(parsed.shots[0]).toMatchObject({ visual_motion: motion, caption: "你好，世界！ <&> 🎬", caption_timing: { start_frame: 10, duration_frames: 170 } });
    expect(videoCreationDocumentSchema.safeParse(creationFixture()).success).toBe(true);
  });
  it.each([
    ["still", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { visual_motion: { kind: "still" } }); }],
    ["no-op", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { visual_motion: { ...motion, to: motion.from } }); }],
    ["crop outside", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { visual_motion: { ...motion, to: { center_x: 0.1, center_y: 0.5, zoom: 2 } } }); }],
    ["non-finite", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { visual_motion: { ...motion, to: { center_x: 0.5, center_y: 0.5, zoom: Infinity } } }); }],
    ["video method on image", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { visual_motion: { kind: "native_video" } }); }],
    ["caption overflow", (work: ReturnType<typeof authored>) => { Object.assign(work.shots[0]!, { caption_timing: { start_frame: 190, duration_frames: 11 } }); }],
    ["orphan caption timing", (work: ReturnType<typeof authored>) => { delete work.shots[0]!.caption; }],
  ] as const)("rejects %s", (_name, mutate) => {
    const work = authored(); mutate(work);
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
  });
  it("accepts both incoming and outgoing transition windows around an internal clip", () => {
    const work = authored();
    work.timeline.transitions.push({ ...transition, id: "fade_2", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 7 });
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(true);
  });
  it.each([
    ["missing", { right_clip_id: "absent" }], ["nonadjacent", { right_clip_id: "clip_3" }],
    ["reversed", { left_clip_id: "clip_2", right_clip_id: "clip_1" }], ["window outside cores", { duration_frames: 401 }],
  ])("rejects %s transition boundary", (_name, update) => {
    const work = authored(); Object.assign(work.timeline.transitions[0]!, update);
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
  });
  it("rejects overlapping transition windows and duplicate boundaries", () => {
    const work = authored(); work.timeline.transitions[0]!.duration_frames = 300;
    work.timeline.transitions.push({ ...transition, id: "fade_2", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 300 });
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
    work.timeline.transitions = [transition, { ...transition, id: "duplicate_boundary" }];
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
  });
  it("accepts independent clip envelopes, fades and explicit dialogue ducking", () => {
    expect(videoCreationDocumentSchema.parse(sound()).audio_tracks[1]).toMatchObject({ ducking: { source_track_ids: ["voice"], gain: 0.25 }, clips: [{ fade_in_frames: 10, fade_out_frames: 20, gain_envelope: [{ frame: 0, gain: 0.5 }, { frame: 200, gain: 1 }, { frame: 400, gain: 0.5 }] }] });
  });
  it.each([
    ["gain overflow", (work: ReturnType<typeof sound>) => { work.audio_tracks[0]!.clips[0]!.gain = 4.01; }],
    ["overlapping fades", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.clips[0]!.fade_in_frames = 390; }],
    ["envelope overflow", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.clips[0]!.gain_envelope![2]!.frame = 401; }],
    ["duplicate point", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.clips[0]!.gain_envelope![1]!.frame = 0; }],
    ["missing source", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.ducking!.source_track_ids = ["absent"]; }],
    ["self reference", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.ducking!.source_track_ids = ["music"]; }],
    ["unrelated range", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.ducking!.ranges = [{ start_frame: 250, duration_frames: 50 }]; }],
    ["range overflow", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.ducking!.ranges = [{ start_frame: 50, duration_frames: 600 }]; }],
    ["duck ramps overflow", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.ducking!.attack_frames = 120; }],
    ["cycle", (work: ReturnType<typeof sound>) => { work.audio_tracks[1]!.role = "source"; work.audio_tracks[0]!.ducking = { ...work.audio_tracks[1]!.ducking!, source_track_ids: ["music"] }; }],
  ] as const)("rejects audio %s", (_name, mutate) => {
    const work = sound(); mutate(work);
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
  });
});

// Exercise the public authoring API; missing exports/edits must fail before implementation.
import * as domain from "@onepix/domain";
import type { CreationEdit } from "@onepix/domain";
const editWork = (work: unknown, edit: unknown) => domain.applyCreationEdit(videoCreationDocumentSchema.parse(work), edit as CreationEdit);

describe("explicit composition edits", () => {
  it("computes odd frame windows and independent dual source handles", () => {
    const fade = { ...transition, kind: "crossfade" as const };
    expect(domain.creationTransitionWindow(fade, 200)).toEqual({ start_frame: 198, end_frame: 203, left_handle_frames: 3, right_handle_frames: 2 });
    expect(domain.creationClipHandles([fade, { ...fade, id: "fade_2", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 7 }], "clip_2")).toEqual({ before_frames: 2, after_frames: 4 });
    expect(domain.creationTransitionWindow({ ...fade, kind: "cut", duration_frames: 0 }, 200)).toEqual({ start_frame: 200, end_frame: 200, left_handle_frames: 0, right_handle_frames: 0 });
  });
  it("edits motion and captions without altering independent sound; repeated edits are no-ops", () => {
    const initial = sound();
    const next = editWork(initial, { type: "set_visual_treatment", expected_revision: 0, shot_id: "shot_1", visual_requirement: { motion: "required", description: "推进" }, visual_motion: motion });
    expect(next.revision).toBe(1);
    expect(next.audio_tracks).toEqual(initial.audio_tracks);
    const same = editWork(next, { type: "set_visual_treatment", expected_revision: 1, shot_id: "shot_1", visual_requirement: { motion: "required", description: "推进" }, visual_motion: motion });
    expect(same.revision).toBe(1);
    const captioned = editWork(next, { type: "set_caption", expected_revision: 1, shot_id: "shot_1", caption: "一素：< & > ✨" });
    const timed = editWork(captioned, { type: "set_caption_timing", expected_revision: 2, shot_id: "shot_1", timing: { start_frame: 5, duration_frames: 80 } });
    expect(timed.shots[0]).toMatchObject({ caption: "一素：< & > ✨", caption_timing: { start_frame: 5, duration_frames: 80 } });
    expect(timed.audio_tracks).toEqual(initial.audio_tracks);
  });
  it.each([
    { type: "reorder_shots", shot_ids: ["shot_2", "shot_1", "shot_3"] },
    { type: "set_duration", shot_id: "shot_1", duration_frames: 190 },
    { type: "trim_visual_clip", clip_id: "clip_1", source_in_frame: 2, duration_frames: 190 },
    { type: "remove_visual_clip", clip_id: "clip_1" },
  ])("names affected transitions for $type and fails atomically", edit => {
    const work = videoCreationDocumentSchema.parse(authored()); const before = structuredClone(work);
    expect(() => editWork(work, { ...edit, expected_revision: 0 })).toThrow(expect.objectContaining({ code: "DEPENDENCY_CONFLICT", affected_ids: ["fade_1"] }));
    expect(work).toEqual(before);
  });
  it("applies explicitly requested boundary changes atomically with reorder and trim", () => {
    const reordered = editWork(authored(), { type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_2", "shot_1", "shot_3"], transition_edits: [{ type: "upsert", transition: { ...transition, left_clip_id: "clip_2", right_clip_id: "clip_1" } }] });
    expect(reordered.timeline.transitions).toEqual([{ ...transition, left_clip_id: "clip_2", right_clip_id: "clip_1" }]);
    const trimmed = editWork(reordered, { type: "trim_visual_clip", expected_revision: 1, clip_id: "clip_2", source_in_frame: 5, duration_frames: 190, transition_edits: [{ type: "remove", transition_id: "fade_1" }] });
    expect(trimmed.timeline.clips[0]).toMatchObject({ id: "clip_2", source_in_frame: 5, duration_frames: 190 });
    expect(trimmed.timeline.transitions).toEqual([]);
    expect(trimmed.shots[0]!.duration_frames).toBe(190);
  });
  it("requires explicit caption timing when trimming past the authored caption", () => {
    const work = authored(); work.timeline.transitions = [];
    expect(() => editWork(work, { type: "set_duration", expected_revision: 0, shot_id: "shot_1", duration_frames: 100 })).toThrow(expect.objectContaining({ code: "DEPENDENCY_CONFLICT", affected_ids: ["caption:shot_1"] }));
    const next = editWork(work, { type: "set_duration", expected_revision: 0, shot_id: "shot_1", duration_frames: 100, caption_timing: { start_frame: 10, duration_frames: 80 } });
    expect(next.shots[0]!.caption).toBe("你好，世界！ <&> 🎬");
    expect(next.shots[0]!.caption_timing).toEqual({ start_frame: 10, duration_frames: 80 });
  });
  it("upserts/removes transition identities and honors visual/caption locks", () => {
    const work = creationFixture();
    const next = editWork(work, { type: "upsert_transition", expected_revision: 0, transition });
    expect(editWork(next, { type: "upsert_transition", expected_revision: 1, transition }).revision).toBe(1);
    expect(editWork(next, { type: "remove_transition", expected_revision: 1, transition_id: "fade_1" }).timeline.transitions).toEqual([]);
    next.shots[0]!.locked.visual = true;
    expect(() => editWork(next, { type: "remove_transition", expected_revision: 1, transition_id: "fade_1" })).toThrow(expect.objectContaining({ code: "LOCKED" }));
    expect(() => editWork(next, { type: "set_visual_treatment", expected_revision: 1, shot_id: "shot_1", visual_requirement: null, visual_motion: motion })).toThrow(expect.objectContaining({ code: "LOCKED" }));
    const captioned = videoCreationDocumentSchema.parse(authored()); captioned.shots[0]!.locked.caption = true;
    expect(() => editWork(captioned, { type: "set_caption_timing", expected_revision: 0, shot_id: "shot_1", timing: null })).toThrow(expect.objectContaining({ code: "LOCKED" }));
  });
  it("protects a locked music track from edits or removal of its dialogue trigger", () => {
    const work = videoCreationDocumentSchema.parse(sound()); work.audio_tracks[1]!.locked = true;
    const changed = structuredClone(work.audio_tracks[0]!); changed.clips[0]!.gain = 0.2;
    expect(() => editWork(work, { type: "upsert_audio_track", expected_revision: 0, track: changed })).toThrow(expect.objectContaining({ code: "LOCKED", affected_ids: ["music"] }));
    expect(() => editWork(work, { type: "remove_audio_track", expected_revision: 0, track_id: "voice" })).toThrow(expect.objectContaining({ code: "LOCKED", affected_ids: ["music"] }));
    const unlocked = editWork(work, { type: "set_audio_lock", expected_revision: 0, track_id: "music", locked: false });
    expect(editWork(unlocked, { type: "upsert_audio_track", expected_revision: 1, track: changed }).audio_tracks[0]!.clips[0]!.gain).toBe(0.2);
  });
});

it("switches a required visual strategy and boundary dependencies in the same explicit selection", () => {
  const work = videoCreationDocumentSchema.parse(authored());
  work.shots[0]!.candidates.push({ id: "local_video", revision: 0 });
  const before = structuredClone(work);
  const next = editWork(work, { type: "select_visual", expected_revision: 0, shot_id: "shot_1", artifact: { id: "local_video", revision: 0 }, visual_motion: { kind: "native_video" }, transition_edits: [{ type: "upsert", transition }] });
  expect(next.shots[0]!.visual_motion).toEqual({ kind: "native_video" });
  expect(next.timeline.clips[0]!.artifact).toEqual({ id: "local_video", revision: 0 });
  expect(next.timeline.transitions).toEqual([transition]);
  expect(work).toEqual(before);
});

it("protects transitive dialogue dependencies while permitting lock metadata changes", () => {
  const work = videoCreationDocumentSchema.parse(sound());
  const narrator = structuredClone(work.audio_tracks[0]!); narrator.id = "narrator"; narrator.clips[0]!.id = "narrator_clip";
  work.audio_tracks.unshift(narrator);
  work.audio_tracks[1]!.ducking = { source_track_ids: ["narrator"], ranges: [{ start_frame: 50, duration_frames: 100 }], gain: 0.5, attack_frames: 5, release_frames: 5 };
  work.audio_tracks[2]!.locked = true;
  const changed = structuredClone(narrator); changed.clips[0]!.fade_out_frames = 10;
  expect(() => editWork(work, { type: "upsert_audio_track", expected_revision: 0, track: changed })).toThrow(expect.objectContaining({ code: "LOCKED", affected_ids: ["music"] }));
  expect(editWork(work, { type: "set_audio_lock", expected_revision: 0, track_id: "narrator", locked: true }).audio_tracks[0]!.locked).toBe(true);
});

it("removes a visual clip only with explicit dependent removal and retains caption/media authority", () => {
  const work = videoCreationDocumentSchema.parse(authored());
  const next = editWork(work, { type: "remove_visual_clip", expected_revision: 0, clip_id: "clip_1", transition_edits: [{ type: "remove", transition_id: "fade_1" }] });
  expect(next.timeline.clips.map(clip => [clip.id, clip.start_frame])).toEqual([["clip_2", 200], ["clip_3", 400]]);
  expect(next.shots[0]).toEqual(work.shots[0]);
  expect(next.artifacts).toEqual(work.artifacts);
});

it("accepts raw document property order for caption edits without changing transition dependencies", () => {
  const work = creationFixture();
  work.timeline.transitions = [{ ...transition, kind: "crossfade" }];
  const before = structuredClone(work);

  const next = domain.applyCreationEdit(work, { type: "set_caption", expected_revision: 0, shot_id: "shot_1", caption: "一素：< & >" });

  expect(next.revision).toBe(1);
  expect(next.shots[0]!.caption).toBe("一素：< & >");
  expect(next.timeline).toEqual(work.timeline);
  expect(work).toEqual(before);
});

it("preserves no-op revisions for raw document property order with a real transition", () => {
  const work = creationFixture();
  work.timeline.transitions = [{ ...transition, kind: "crossfade" }];
  const before = structuredClone(work);

  const next = domain.applyCreationEdit(work, { type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_1", "shot_2", "shot_3"] });

  expect(next).toEqual(work);
  expect(next.revision).toBe(0);
  expect(work).toEqual(before);
});

it("local trim preserves later visual starts and independent sound", () => {
  const work = sound();
  const before = structuredClone(work);

  const next = domain.applyCreationEdit(work, { type: "trim_visual_clip", expected_revision: 0, clip_id: "clip_1", source_in_frame: 5, duration_frames: 190 });

  expect(next.timeline.clips[0]).toMatchObject({ start_frame: 0, source_in_frame: 5, duration_frames: 190 });
  expect(next.shots[0]!.duration_frames).toBe(190);
  expect(next.timeline.clips.slice(1)).toEqual(work.timeline.clips.slice(1));
  expect(next.shots.slice(1)).toEqual(work.shots.slice(1));
  expect(next.audio_tracks).toEqual(work.audio_tracks);
  expect(next.revision).toBe(1);
  expect(work).toEqual(before);
});

it("local trim can extend into an existing gap without moving the following clip", () => {
  const work = creationFixture();
  work.timeline.clips[0]!.duration_frames = 190;
  work.shots[0]!.duration_frames = 190;

  const next = domain.applyCreationEdit(work, { type: "trim_visual_clip", expected_revision: 0, clip_id: "clip_1", source_in_frame: 0, duration_frames: 200 });

  expect(next.timeline.clips[0]!.duration_frames).toBe(200);
  expect(next.timeline.clips.slice(1)).toEqual(work.timeline.clips.slice(1));
  expect(next.shots[0]!.duration_frames).toBe(200);
});

it.each([
  { duration_frames: 210, affected_ids: ["clip_2"] },
  { duration_frames: 410, affected_ids: ["clip_2", "clip_3"] },
])("local trim reports every overlapped clip for an extension to $duration_frames frames", ({ duration_frames, affected_ids }) => {
  const work = sound();
  const before = structuredClone(work);

  expect(() => domain.applyCreationEdit(work, { type: "trim_visual_clip", expected_revision: 0, clip_id: "clip_1", source_in_frame: 0, duration_frames }))
    .toThrow(expect.objectContaining({ code: "DEPENDENCY_CONFLICT", affected_ids }));
  expect(work).toEqual(before);
});
