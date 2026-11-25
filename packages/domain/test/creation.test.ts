import { describe, expect, it } from "vitest";
import { creationDeliveryOutput, videoCreationDocumentSchema, outputSpecSchema } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

describe("creation document", () => {
  it("keeps the authored clock and projects the requested rational delivery rate with full coverage", () => {
    const original = creationFixture();
    const requested = { numerator: 24000, denominator: 1001 };
    const document = videoCreationDocumentSchema.parse({ ...original, delivery_fps: requested });
    const spec = creationDeliveryOutput(document);
    expect(spec.fps).toEqual(requested);
    expect(spec.duration_frames).toBe(Math.ceil(original.brief.output.duration_frames * 24000 / (30 * 1001)));
    expect(document.brief.output).toEqual(original.brief.output);
    expect(document.timeline).toEqual(original.timeline);
    expect(creationDeliveryOutput(original)).toEqual(original.brief.output);
    expect(videoCreationDocumentSchema.safeParse({ ...original, delivery_fps: { numerator: 121, denominator: 1 } }).success).toBe(false);
    expect(videoCreationDocumentSchema.safeParse({ ...original, delivery_fps: { numerator: 25, denominator: 0 } }).success).toBe(false);
  });
  it("rejects a requested cadence whose converted frame limit is unsafe", () => {
    const original = creationFixture();
    original.brief.output.duration_tolerance_frames = Number.MAX_SAFE_INTEGER - original.brief.output.duration_frames;
    expect(videoCreationDocumentSchema.safeParse({ ...original, delivery_fps: { numerator: 60, denominator: 1 } }).success).toBe(false);
  });
  it("accepts silent work and an empty draft timeline", () => {
    const work = creationFixture();
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(true);
    work.timeline.clips = [];
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(true);
  });
  it.each([
    ["duplicate shot", (w: ReturnType<typeof creationFixture>) => { w.shots.push(w.shots[0]!); }],
    ["duplicate artifact revision", (w: ReturnType<typeof creationFixture>) => { w.artifacts.push(w.artifacts[0]!); }],
    ["missing revision", (w: ReturnType<typeof creationFixture>) => { w.shots[0]!.selected_visual!.revision = 3; }],
    ["cycle", (w: ReturnType<typeof creationFixture>) => { w.artifacts[0]!.dependencies = [{ id: "image_b", revision: 0 }]; w.artifacts[1]!.dependencies = [{ id: "image_a", revision: 0 }]; }],
    ["absent shot", (w: ReturnType<typeof creationFixture>) => { w.timeline.clips[0]!.shot_id = "absent"; }],
    ["overrun", (w: ReturnType<typeof creationFixture>) => { w.timeline.clips[2]!.duration_frames = 201; }],
    ["wrong selected clip", (w: ReturnType<typeof creationFixture>) => { w.timeline.clips[0]!.artifact.id = "image_b"; }],
    ["unsafe source sum", (w: ReturnType<typeof creationFixture>) => { w.timeline.clips[0]!.source_in_frame = Number.MAX_SAFE_INTEGER; }],
    ["missing resource target", (w: ReturnType<typeof creationFixture>) => { w.resource_bindings[0]!.target_shot_id = "absent"; }],
    ["media kind mismatch", (w: ReturnType<typeof creationFixture>) => { w.artifacts[0]!.kind = "video"; }],
  ])("rejects %s", (_name, mutate) => {
    const work = creationFixture(); mutate(work);
    expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);
  });
  it("resolves separate revisions and independent video source audio", () => {
    const w = creationFixture();
    w.artifacts.push({ ...w.artifacts[0]!, revision: 1, dependencies: [{ id: "image_a", revision: 0 }] });
    w.audio_tracks.push({ id: "audio_1", role: "source", locked: false, clips: [{ id: "audio_clip_1", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 600, source_in_frame: 0, gain: 0.5 }] });
    expect(videoCreationDocumentSchema.safeParse(w).success).toBe(true);
    w.audio_tracks[0]!.clips[0]!.artifact.id = "image_a";
    expect(videoCreationDocumentSchema.safeParse(w).success).toBe(false);
  });
  it.each([{ width: 15 }, { height: 8194 }, { width: 1079 }, { fps: { numerator: 121, denominator: 1 } }, { fps: { numerator: 1, denominator: 2 } }, { duration_frames: Number.MAX_SAFE_INTEGER + 1 }, { duration_tolerance_frames: Number.MAX_SAFE_INTEGER }, { extra: true }])("rejects invalid desired output %j", (change) => {
    expect(outputSpecSchema.safeParse({ ...creationFixture().brief.output, ...change }).success).toBe(false);
  });
  it("accepts rational fps independent of concrete encoder support", () => {
    expect(outputSpecSchema.safeParse({ ...creationFixture().brief.output, fps: { numerator: 30000, denominator: 1001 } }).success).toBe(true);
  });
});

it("requires exact scoped resource references in authored work", () => {
  const work = creationFixture();
  const ref = { kind: "style", id: "style_1", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) };
  const current = { ...work, resource_bindings: [{ ref, target_shot_id: "shot_1" }] };
  expect(videoCreationDocumentSchema.safeParse(current).success).toBe(true);
  for (const key of ["scope", "digest"]) {
    const incomplete: Record<string, unknown> = { ...ref }; delete incomplete[key];
    expect(videoCreationDocumentSchema.safeParse({ ...current, resource_bindings: [{ ref: incomplete }] }).success).toBe(false);
  }
  expect(videoCreationDocumentSchema.safeParse({ ...current, resource_bindings: [{ resource_id: ref.id, kind: ref.kind, revision: ref.revision }] }).success).toBe(false);
});
