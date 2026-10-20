import { expect, it } from "vitest";
import { artifactRefSchema } from "@onepix/domain";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";

const digest = "a".repeat(64);
const artifact = (kind: "image" | "video" | "audio", token: string) => artifactRefSchema.parse({ schema_version: 1, id: `art_${token.repeat(26)}`, task_id: "task_timing", kind, digest });
function input(count = 1) {
  const prepared = creationFixture();
  prepared.shots = prepared.shots.slice(0, count);
  prepared.timeline.clips = prepared.timeline.clips.slice(0, count);
  prepared.brief.output.duration_frames = count * 150;
  for (const [index, shot] of prepared.shots.entries()) {
    shot.duration_frames = 150;
    prepared.timeline.clips[index]!.start_frame = index * 150;
    prepared.timeline.clips[index]!.duration_frames = 150;
  }
  const effective = { schema_version: 1 as const, task_id: "task_timing", pipeline_id: "standard" as const, context: {}, title: prepared.brief.title, objective: prepared.brief.objective, output: prepared.brief.output, narration_requested: true, shots: prepared.shots.map(shot => ({ id: shot.id, text: shot.intent, duration_frames: shot.duration_frames })) };
  const plan = app.productionPlanSchema.parse({ schema_version: 1, phase_id: "phase_timing", request_digest: digest, checkpoint_digest: digest, policy_digest: digest, target_seal_digest: digest, parent_allowance_digest: digest, prepared_document_digest: digest, work: { id: prepared.id, revision: prepared.revision, digest }, feedback_event_ids: [], effective, document: prepared, source_overrides: [] });
  return { task_id: "task_timing", authoring: { schema_version: 1 as const, narration: true, visual_kind: "video" as const }, prepared, plan,
    sources: prepared.shots.map((shot, index) => ({ shot_id: shot.id, visual: { artifact: artifact("video", String(index)), timing: { schema_version: 1 as const, stream_index: 0, duration_ticks: "150", time_base: { numerator: 1, denominator: 30 } } }, speech: { artifact: artifact("audio", String(index + 3)), samples: 410112, sample_rate: 48000 as const } })),
  };
}

it("derives a finite measured clock while retaining every source and the sealed work", () => {
  expect(app.deriveFinalProductionClock).toBeTypeOf("function");
  const raw = input(), before = structuredClone(raw), result = app.deriveFinalProductionClock(raw);
  expect(result.output.duration_frames).toBe(257);
  expect(result.shots).toEqual([{ id: "shot_1", duration_frames: 257, speech_frames: 257, visual_ranges: [{ source_in_frame: 0, duration_frames: 150 }, { source_in_frame: 0, duration_frames: 107 }] }]);
  expect(raw).toEqual(before);
});

it.each([
  [{ numerator: 30, denominator: 1 }, 240000, 150],
  [{ numerator: 30, denominator: 1 }, 240001, 151],
  [{ numerator: 30000, denominator: 1001 }, 240240, 150],
  [{ numerator: 30000, denominator: 1001 }, 240241, 151],
])("uses whole exact samples for rational frame rate %j", (fps, samples, expected) => {
  const raw = input(); raw.prepared.brief.output.fps = fps; raw.plan.document.brief.output.fps = fps; raw.plan.effective.output.fps = fps; raw.sources[0]!.speech.samples = samples;
  expect(app.deriveFinalProductionClock(raw).shots[0]!.speech_frames).toBe(expected);
});

it("retains shot ordering and gives each measured narration its own nonoverlapping interval", () => {
  const raw = input(2); raw.sources[1]!.speech.samples = 288000;
  const result = app.deriveFinalProductionClock(raw);
  expect(result.output.duration_frames).toBe(437);
  expect(result.shots.map(shot => [shot.id, shot.duration_frames, shot.speech_frames])).toEqual([["shot_1", 257, 257], ["shot_2", 180, 180]]);
});

it.each(["output", "shot duration", "locked duration", "locked visual", "locked caption", "source audio", "retained audio", "review timing"])("rejects automatic derivation across %s", defect => {
  const raw = input();
  if (defect === "output") Object.assign(raw.authoring, { output: raw.prepared.brief.output });
  if (defect === "shot duration") Object.assign(raw.authoring, { shots: [{ id: "shot_1", visual_kind: "video", duration_frames: 150 }] });
  if (defect.startsWith("locked")) raw.plan.document.shots[0]!.locked[defect.split(" ")[1] as "duration" | "visual" | "caption"] = true;
  if (defect === "source audio") Object.assign(raw.plan.effective.shots[0]!, { source_audio: { gain: 1, locked: false } });
  if (defect === "retained audio") raw.plan.document.audio_tracks = [{ id: "retained", role: "music", locked: true, clips: [] }];
  if (defect === "review timing") { raw.plan.document.shots[0]!.duration_frames = 151; raw.plan.document.timeline.clips[0]!.duration_frames = 151; raw.plan.document.brief.output.duration_frames = 151; raw.plan.effective.output.duration_frames = 151; raw.plan.effective.shots[0]!.duration_frames = 151; }
  expect(() => app.deriveFinalProductionClock(raw)).toThrow();
});

it("does not silently shorten coverage or exceed the finite composition capacities", () => {
  const unavailable = input(); unavailable.sources[0]!.visual.timing.duration_ticks = "0";
  expect(() => app.deriveFinalProductionClock(unavailable)).toThrow();
  const huge = input(); huge.sources[0]!.speech.samples = 48000 * 121;
  expect(() => app.deriveFinalProductionClock(huge)).toThrow(/capacity/u);
  const fragmented = input(); fragmented.sources[0]!.visual.timing.duration_ticks = "1";
  expect(() => app.deriveFinalProductionClock(fragmented)).toThrow(/capacity/u);
});

it("uses exact source ticks and authored trims when allocating every finite repeat", () => {
  const raw = input(); raw.sources[0]!.visual.timing = { schema_version: 1, stream_index: 0, duration_ticks: "5004", time_base: { numerator: 1, denominator: 1000 } };
  Object.assign(raw.plan.effective.shots[0]!, { source_in_frame: 10 }); raw.plan.document.timeline.clips[0]!.source_in_frame = 10; raw.prepared.timeline.clips[0]!.source_in_frame = 10;
  expect(app.deriveFinalProductionClock(raw).shots[0]!.visual_ranges).toEqual([{ source_in_frame: 10, duration_frames: 140 }, { source_in_frame: 10, duration_frames: 117 }]);
});

it("rejects foreign source identities and duplicate or missing measured shots", () => {
  for (const defect of ["foreign", "duplicate", "missing"]) {
    const raw = input();
    if (defect === "foreign") raw.sources[0]!.speech.artifact = { ...raw.sources[0]!.speech.artifact, task_id: "task_foreign" };
    if (defect === "duplicate") raw.sources.push(structuredClone(raw.sources[0]!));
    if (defect === "missing") raw.sources = [];
    expect(() => app.deriveFinalProductionClock(raw)).toThrow();
  }
});

it("carries only an owned receipt and measured facts, and removes its overlay from context hashing", () => {
  const raw = input();
  const proof = { schema_version: 1, policy_version: "standard-final-timing-v1", task_id: raw.task_id, pipeline_id: "standard", from_plan_digest: digest, produced_checkpoint_digest: digest, context_digest: digest, from_work: raw.plan.work, document_digest: digest, sources: raw.sources, receipt_ref: { schema_version: 1, task_id: raw.task_id, id: `res_${"a".repeat(26)}`, digest } };
  expect(app.finalProductionTimingSchema.parse(proof)).toEqual(proof);
  expect(app.finalProductionTimingSchema.safeParse({ ...proof, original_new_work: true }).success).toBe(false);
  expect(app.finalProductionTimingSchema.safeParse({ ...proof, receipt_ref: { ...proof.receipt_ref, task_id: "task_other" } }).success).toBe(false);
  const context = { input: { text: "Original" }, final_timing: proof };
  expect(app.finalProductionTimingContext(context)).toEqual({ input: { text: "Original" } });
  expect(context.final_timing).toEqual(proof);
});
