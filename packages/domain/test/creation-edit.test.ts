import { describe, expect, it } from "vitest";
import { applyCreationEdit, CreationEditError, type CreationEdit } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

describe("creation edits", () => {
  it("reorders identities and recomputes clips without mutating work", () => {
    const work = creationFixture(); const snapshot = structuredClone(work);
    const next = applyCreationEdit(work, { type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_3", "shot_1", "shot_2"] });
    expect(next.shots.map(s => s.id)).toEqual(["shot_3", "shot_1", "shot_2"]);
    expect(next.timeline.clips.map(c => [c.id, c.start_frame])).toEqual([["clip_3", 0], ["clip_1", 200], ["clip_2", 400]]);
    expect(next.shots[1]!.selected_visual).toEqual(snapshot.shots[0]!.selected_visual);
    expect(next.resource_bindings).toEqual(snapshot.resource_bindings);
    expect(work).toEqual(snapshot); expect(next.revision).toBe(1);
  });
  it("updates selected visual and its existing clip together", () => {
    const next = applyCreationEdit(creationFixture(), { type: "select_visual", expected_revision: 0, shot_id: "shot_1", artifact: { id: "image_b", revision: 0 } });
    expect(next.shots[0]!.selected_visual).toEqual({ id: "image_b", revision: 0 });
    expect(next.timeline.clips[0]!.artifact).toEqual(next.shots[0]!.selected_visual);
  });
  it("retimes duration and later clips", () => {
    const next = applyCreationEdit(creationFixture(), { type: "set_duration", expected_revision: 0, shot_id: "shot_1", duration_frames: 100 });
    expect(next.timeline.clips.map(c => [c.start_frame, c.duration_frames])).toEqual([[0, 100], [100, 200], [300, 200]]);
  });
  it("does not retime existing clips when an unrepresented later shot changes duration", () => {
    const work = creationFixture();
    work.timeline.clips = [{ ...work.timeline.clips[0]!, start_frame: 100 }];
    work.audio_tracks = [{ id: "audio_1", role: "source", locked: false, clips: [{
      id: "audio_clip_1", artifact: { id: "local_video", revision: 0 },
      start_frame: 100, duration_frames: 200, source_in_frame: 0, gain: 1,
    }] }];
    const before = structuredClone(work);
    const next = applyCreationEdit(work, {
      type: "set_duration", expected_revision: 0, shot_id: "shot_3", duration_frames: 100,
    });
    expect(next.shots[2]!.duration_frames).toBe(100);
    expect(next.timeline).toEqual(before.timeline);
    expect(next.audio_tracks).toEqual(before.audio_tracks);
    expect(next.revision).toBe(1);
    expect(work).toEqual(before);
  });
  it.each([
    [100, [50, 300, 450]],
    [250, [50, 300, 600]],
  ] as const)("preserves leading and authored gaps when a represented duration becomes %i", (duration, starts) => {
    const work = creationFixture();
    work.brief.output.duration_tolerance_frames = 300;
    work.timeline.clips[0]!.start_frame = 50;
    work.timeline.clips[1]!.start_frame = 300;
    work.timeline.clips[2]!.start_frame = 550;
    work.audio_tracks = [{ id: "audio_1", role: "source", locked: false, clips: [{
      id: "audio_clip_1", artifact: { id: "local_video", revision: 0 },
      start_frame: 50, duration_frames: 200, source_in_frame: 0, gain: 1,
    }] }];
    const before = structuredClone(work);
    const next = applyCreationEdit(work, {
      type: "set_duration", expected_revision: 0, shot_id: "shot_2", duration_frames: duration,
    });
    expect(next.timeline.clips.map(clip => clip.start_frame)).toEqual(starts);
    expect(next.timeline.clips[0]).toEqual(before.timeline.clips[0]);
    expect(next.timeline.clips[1]!.duration_frames).toBe(duration);
    expect(next.timeline.clips[2]!.id).toBe("clip_3");
    expect(next.audio_tracks).toEqual(before.audio_tracks);
    expect(work).toEqual(before);
  });
  it("updates caption, locks and does not advance revision for no-op", () => {
    const next = applyCreationEdit(creationFixture(), { type: "set_caption", expected_revision: 0, shot_id: "shot_1", caption: "Hello" });
    expect(next.shots[0]!.caption).toBe("Hello");
    const locked = applyCreationEdit(next, { type: "set_lock", expected_revision: 1, shot_id: "shot_1", field: "caption", locked: true });
    expect(locked.shots[0]!.locked.caption).toBe(true);
    expect(applyCreationEdit(locked, { type: "set_lock", expected_revision: 2, shot_id: "shot_1", field: "caption", locked: true }).revision).toBe(2);
  });
  it.each<[CreationEdit, string]>([
    [{ type: "reorder_shots", expected_revision: 2, shot_ids: [] }, "STALE_REVISION"],
    [{ type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_1", "shot_1", "shot_3"] }, "INVALID_PERMUTATION"],
    [{ type: "set_caption", expected_revision: 0, shot_id: "absent", caption: "x" }, "SHOT_NOT_FOUND"],
    [{ type: "select_visual", expected_revision: 0, shot_id: "shot_1", artifact: { id: "local_video", revision: 0 } }, "INVALID_REFERENCE"],
    [{ type: "set_duration", expected_revision: 0, shot_id: "shot_1", duration_frames: 900 }, "INVALID_DOCUMENT"],
  ])("rejects invalid edits with typed code", (edit, code) => {
    try { applyCreationEdit(creationFixture(), edit); throw new Error("accepted"); } catch (error) { expect(error).toBeInstanceOf(CreationEditError); expect(error).toMatchObject({ code }); }
  });
  it.each(["visual", "duration", "caption"] as const)("enforces %s locks", (field) => {
    const w = creationFixture(); w.shots[0]!.locked[field] = true;
    const edits = { visual: { type: "select_visual", artifact: { id: "image_b", revision: 0 } }, duration: { type: "set_duration", duration_frames: 100 }, caption: { type: "set_caption", caption: "x" } } as const;
    expect(() => applyCreationEdit(w, { ...edits[field], expected_revision: 0, shot_id: "shot_1" })).toThrow(expect.objectContaining({ code: "LOCKED" }));
  });
});
