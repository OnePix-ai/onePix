import { describe, expect, it } from "vitest";
import * as media from "../src/index.js";
import { creationFixture } from "../../domain/test/creation-fixture.js";

function input() {
  const document = creationFixture();
  document.brief.title = "";
  document.brief.output.width = 160; document.brief.output.height = 90;
  document.brief.output.duration_frames = 60;
  document.shots.forEach(shot => { shot.duration_frames = 20; });
  document.timeline.clips.forEach((clip, i) => { clip.start_frame = i * 20; clip.duration_frames = 20; });
  const task_id = "task_01k00000000000000000000000";
  const sources = document.artifacts.map((artifact, i) => ({
    original: { id: artifact.id, revision: artifact.revision, digest: artifact.digest },
    artifact: { schema_version: 1, id: `art_${String(i).padStart(26, "0")}`, task_id, kind: artifact.kind, digest: artifact.digest },
    evidence: i < 2 ? { kind: "image", width: 160, height: 90, orientation: 1, pixel_digest: "a".repeat(64) } : {
      kind: "video", width: 160, height: 90,
      time_base: { numerator: 1, denominator: 30 },
      frames: Array.from({ length: 30 }, (_, n) => ({ pts: String(n), duration: "1" })),
    },
  }));
  return { document, sources, output: { schema_version: 1, id: `art_${"z".repeat(26)}`, kind: "video", task_id } };
}

describe("composition planning", () => {
  it("compiles an immutable exact-frame silent job without changing source identities", () => {
    const raw = input(); const before = structuredClone(raw);
    const job = media.planComposition(raw);
    expect(job.kind).toBe("composition");
    expect(job.output_spec).toMatchObject({ width: 160, height: 90, duration_frames: 60, fps: { numerator: 30, denominator: 1 } });
    expect(job.audio).toEqual([]);
    expect(job.clips.map(clip => [clip.id, clip.start_frame, clip.duration_frames])).toEqual([["clip_1", 0, 20], ["clip_2", 20, 20], ["clip_3", 40, 20]]);
    expect(job.sources[2]!.original).toEqual(raw.sources[2]!.original);
    expect(Object.isFrozen(job.clips[0])).toBe(true);
    expect(raw).toEqual(before);
  });

  it("rejects a local trim gap and names the surrounding clips", () => {
    const raw = input(); raw.document.timeline.clips[0]!.duration_frames = 19; raw.document.shots[0]!.duration_frames = 19;
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "GAP", affected_ids: ["clip_1", "clip_2"] }));
  });

  it("requires real incoming video handles for an odd transition", () => {
    const raw = input(); raw.document.timeline.transitions = [{ id: "fade", kind: "crossfade", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 5 }];
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "SOURCE_RANGE", affected_ids: ["clip_3"] }));
    raw.document.timeline.clips[2]!.source_in_frame = 2;
    const job = media.planComposition(raw);
    expect(job.clips[2]).toMatchObject({ before_frames: 2, after_frames: 0, source_in_frame: 2 });
    expect(job.transitions[0]).toMatchObject({ start_frame: 38, end_frame: 43 });
  });

  it("rejects capacity overflow without shortening the requested clock", () => {
    const raw = input();
    raw.document.timeline.clips = raw.document.timeline.clips.slice(0, 1);
    raw.document.shots = raw.document.shots.slice(0, 1);
    raw.document.shots[0]!.duration_frames = 3601;
    raw.document.timeline.clips[0]!.duration_frames = 3601;
    raw.document.brief.output.duration_frames = 3601;
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "LIMIT" }));
    expect(raw.document.brief.output.duration_frames).toBe(3601);
  });

  it("bounds envelope compilation before building filter expressions", () => {
    const raw = input(); raw.document.brief.output.duration_frames = 128;
    raw.document.audio_tracks = [{ id: "dense_audio", role: "source", locked: false, clips: [{ id: "dense_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 128, source_in_frame: 0, gain: 1, gain_envelope: Array.from({ length: 65 }, (_, frame) => ({ frame, gain: 1 })) }] }];
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "LIMIT", affected_ids: ["dense_clip"] }));
  });

  it("rejects a selected video identity backed by image evidence", () => {
    const raw = input(); raw.sources[2]!.evidence = { kind: "image", width: 160, height: 90, orientation: 1, pixel_digest: "a".repeat(64) };
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "SOURCE_TIMING", affected_ids: ["clip_3", "local_video"] }));
  });
});
