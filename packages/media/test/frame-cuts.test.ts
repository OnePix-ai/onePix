import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { frameCutJobSchema } from "../src/index.js";
import { composeFrameCuts, preflightFrameCuts } from "../src/node/index.js";
import { context, digest, harness, output, taskId } from "./composition-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function source(id: string, bytes: Uint8Array) {
  return resourceRefSchema.parse({
    schema_version: 1, id: "res_" + id.repeat(26), task_id: taskId, digest: digest(bytes),
  });
}

const video = source("a", Buffer.from("test"));
const job = {
  width: 160, height: 90, fps: { numerator: 24, denominator: 1 },
  output,
  clips: [{ shot_id: "E01-14B", video, duration_frames: 24, source_start_frame: 0 }],
};

describe("frame cut requests", () => {
  it("rejects nonlocal bindings, raw paths, ambiguous identifiers, clock errors and invalid ranges", () => {
    const first = job.clips[0]!;
    expect(frameCutJobSchema.safeParse(job).success).toBe(true);
    for (const invalid of [
      { ...job, width: 161 }, { ...job, clips: [first, first] },
      { ...job, range: { start_frame: 13, end_frame: 25 } },
      { ...job, range: { start_frame: 13, end_frame: 13 } },
      { ...job, clips: [{ ...first, duration_frames: 7201 }] },
      { ...job, clips: [{ ...first, video: "/tmp/unverified.mp4" }] },
      { ...job, clips: [{ ...first, video: { ...video, task_id: "task_" + "q".repeat(26) } }] },
      { ...job, clips: [{ ...first, gain_db: 13 }] },
      { ...job, clips: [{ ...first, gain_db: 0, audio: "mute" }] },
      { ...job, clips: [{ ...first, source_start_frame: 3.5 }] },
      { ...job, clips: [{ ...first, audio: { source: { ...video, digest: "e".repeat(64) }, source_start_frame: 0 } }] },
    ]) expect(frameCutJobSchema.safeParse(invalid).success).toBe(false);
  });

  it("reports every short or missing shot before publication, even outside a preview", async () => {
    const h = await harness(); roots.push(h.root);
    const visual = await h.run(["-f", "lavfi", "-i", "color=yellow:s=160x90:r=24:d=1", "-an", "-c:v", "libx264"], "mp4");
    const silent = source("b", visual.bytes);
    h.values.set(silent.digest, visual.bytes);
    const invalid = { ...job, clips: [
      { shot_id: "A", video: silent, source_start_frame: 0, duration_frames: 24 },
      { shot_id: "B", video: silent, source_start_frame: 1, duration_frames: 24, audio: "mute" as const },
      { shot_id: "C", video, source_start_frame: 0, duration_frames: 24 },
    ], range: { start_frame: 0, end_frame: 2 } };
    const result = await preflightFrameCuts(h.options, context, invalid);
    expect(result).toMatchObject({ ok: false, duration_frames: 72, render_frames: 2 });
    expect(result.issues).toEqual([
      { shot_id: "A", code: "MISSING_CONTENT", source: "audio" },
      { shot_id: "B", code: "SOURCE_RANGE", source: "video" },
      { shot_id: "C", code: "MISSING_CONTENT", source: "video" },
    ]);
    await expect(composeFrameCuts(h.options, context, invalid)).rejects.toMatchObject({ issues: result.issues });
    expect(h.records).toHaveLength(0);
  }, 60_000);

  it("keeps cancelled reads distinct from missing content and never commits them", async () => {
    const h = await harness(); roots.push(h.root);
    const controller = new AbortController();
    const inputBytes = { async resolve() { controller.abort(); throw new Error("interrupted"); } };
    await expect(preflightFrameCuts({ ...h.options, inputBytes }, { ...context, signal: controller.signal }, job))
      .rejects.toMatchObject({ diagnostic: { code: "MEDIA_CANCELLED" } });
    expect(h.records).toHaveLength(0);
  }, 60_000);

  it("selects a real audio-only source by offset, leaves muted shots silent and verifies artifact identity", async () => {
    const h = await harness(); roots.push(h.root);
    const videoFile = await h.run(["-f", "lavfi", "-i", "color=black:s=160x90:r=24:d=1", "-vf",
      "drawbox=color=white:t=fill:enable='gte(n,12)'", "-an", "-c:v", "libx264"], "mp4");
    const audioFile = await h.run(["-f", "lavfi", "-i", "sine=frequency=680:sample_rate=48000:duration=0.5",
      "-af", "adelay=500:all=1", "-c:a", "pcm_s16le"], "wav");
    const picture = artifactRefSchema.parse({ ...output, id: "art_" + "x".repeat(26), digest: digest(videoFile.bytes) });
    const music = source("m", audioFile.bytes);
    const inputBytes = {
      async resolve(ref: typeof picture | typeof music) {
        if (ref.id === picture.id) return videoFile.bytes;
        if (ref.id === music.id) return audioFile.bytes;
      },
    };
    const { evidence } = await composeFrameCuts({ ...h.options, inputBytes }, context, { ...job, clips: [
      { shot_id: "A", video: picture, source_start_frame: 0, duration_frames: 8, audio: "mute" },
      { shot_id: "B", video: picture, source_start_frame: 12, duration_frames: 12, audio: { source: music, source_start_frame: 12 } },
    ] });
    const [a, b] = evidence.audio!.mix_windows!;
    expect(a!.rms).toBe(0);
    expect(b!.rms).toBeGreaterThan(0.02);
    expect(evidence.decoded_visual!.frames[7]!.mean).toBeLessThan(8);
    expect(evidence.decoded_visual!.frames[8]!.mean).toBeGreaterThan(240);
  }, 60_000);

  it("trims video and original sound across the requested seam, and selects separate audio with gain", async () => {
    const h = await harness(); roots.push(h.root);
    const first = await h.run(["-f", "lavfi", "-i", "color=yellow:s=160x90:r=24:d=2", "-f", "lavfi", "-i",
      "sine=frequency=440:sample_rate=48000:duration=2", "-c:v", "libx264", "-c:a", "aac"], "mp4");
    const second = await h.run(["-f", "lavfi", "-i", "color=blue:s=160x90:r=24:d=2", "-an", "-c:v", "libx264"], "mp4");
    const yellow = source("c", first.bytes), blue = source("d", second.bytes);
    h.values.set(yellow.digest, first.bytes);
    h.values.set(blue.digest, second.bytes);
    const preview = { ...job, clips: [
      { shot_id: "A", video: yellow, source_start_frame: 14, duration_frames: 24 },
      { shot_id: "B", video: blue, source_start_frame: 2, duration_frames: 24, gain_db: -6,
        audio: { source: yellow, source_start_frame: 1 } },
    ], range: { start_frame: 18, end_frame: 30 } };
    expect(await preflightFrameCuts(h.options, context, preview)).toEqual({
      ok: true, duration_frames: 48, render_frames: 12, issues: [],
    });
    expect(h.records).toHaveLength(0);
    const { artifact, evidence } = await composeFrameCuts(h.options, context, preview);
    expect(h.published.has(artifact.digest)).toBe(true);
    expect(evidence.video).toMatchObject({ width: 160, height: 90, frames: 12, fps: job.fps });
    const frames = evidence.decoded_visual!.frames;
    expect(frames[5]!.mean - frames[6]!.mean).toBeGreaterThan(100);
    expect(evidence.audio?.content_samples).toBe(24000);
    const [a,b] = evidence.audio!.mix_windows!;
    expect([a!.start_sample, a!.end_sample, b!.start_sample, b!.end_sample]).toEqual([0,12000,12000,24000]);
    expect(b!.rms / a!.rms).toBeCloseTo(0.5, 1);
  }, 60_000);
});
