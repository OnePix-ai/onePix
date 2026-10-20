import { expect, it } from "vitest";
import { createStandardInput, finalProductionTimingSchema, productionPlanSchema, type JsonObject, type PipelineStepRuntime } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import { buildAuthoredWork } from "../src/authored-work-builder.js";
import { resolvePipelineAuthoringPlan } from "../src/authoring-plan.js";
import { standardAuthoredWork } from "../src/standard/authored-work.js";
import { finalProductionWork } from "../src/final-production-work.js";
import { createStandardDefinition, initializeStoryboard, postProduction, standardContextSchema, type StandardContextV1, type StandardServices } from "../src/index.js";

const task_id = "task_timing", digest = "a".repeat(64), title = "Measured narration";
const ref = resourceRefSchema.parse({ schema_version: 1, task_id, id: `res_${"a".repeat(26)}`, digest });
const artifact = (kind: "audio" | "image" | "video", token: string) => artifactRefSchema.parse({ schema_version: 1, task_id, kind, id: `art_${token.repeat(26)}`, digest: token.repeat(64) });
const speech = artifact("audio", "b"), video = artifact("video", "c"), placeholder = artifact("image", "d");
const audioProbe = { format: { duration: 8.544, format_name: "wav" }, streams: [{ codec_type: "audio" as const, codec_name: "pcm_s16le", channels: 1, sample_rate: 24000 }] };
const runtime: PipelineStepRuntime = { taskId: task_id, emitProgress: async () => {}, externalTaskRef: () => undefined, registerExternalTaskRef: async () => {} };
async function fixture(narration = true) {
  const selection = { provider_id: "fixture", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "fixture" };
  const template = templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest });
  const input = createStandardInput({ schema_version: 2, mode: "fixed", title, text: "The entire generated narration remains audible.", text_selection: selection, visual: selection, speech: { mode: "direct", selection }, authoring: { schema_version: 1, narration, visual_kind: "video" } }, { defaultTemplate: template });
  const initial = await createStandardDefinition().createContext(input, runtime);
  let context = await initializeStoryboard(standardContextSchema.parse({ ...initial, title, narrations: [input.text], visual_prompts: ["A continuous scene"], template_category: "static", template: { bundle: template, category: "static", canvas: { width: 1080, height: 1920 }, compatible_resource_fields: [], default_parameters: {}, frame_template: "fixture.frame", media_workflow: null, visual_prompt_prefix: "" } }), { taskId: task_id, clock: { now: () => new Date("2026-10-19T00:00:00.000Z") } });
  const authored = resolvePipelineAuthoringPlan({ authoring: input.authoring, count: 1, fps: 30, title });
  const prepared = buildAuthoredWork({ taskId: task_id, title, objective: input.text, plan: { ...authored, narration: false }, frames: [{ index: 0, narration: input.text, visual: { artifact: placeholder }, graphicCaption: false }], sources: [{ artifact: placeholder }], inventory: [], bgm: input.bgm });
  const effective = { schema_version: 1 as const, task_id, pipeline_id: "standard" as const, context: context as unknown as JsonObject, title, objective: input.text, output: authored.output, narration_requested: narration, shots: [{ id: "shot_0", text: input.text, duration_frames: 150 }] };
  const plan = productionPlanSchema.parse({ schema_version: 1, phase_id: "phase_timing", request_digest: digest, checkpoint_digest: digest, policy_digest: digest, target_seal_digest: digest, parent_allowance_digest: digest, prepared_document_digest: digest, work: { id: prepared.id, revision: prepared.revision, digest }, feedback_event_ids: [], effective, document: prepared, source_overrides: [] });
  context = standardContextSchema.parse({ ...context, production_plan: plan, production_preparation: { schema_version: 1, status: "unavailable", phase_id: plan.phase_id, request_digest: digest, draft: prepared, draft_ref: ref, assessment_ref: ref, missing_audio: "Narration is synthesized later", reason: "Fixture retains its authored draft" }, inventory: [...(narration ? [{ operation: "speech", frame_index: 0, artifact: speech, path: "speech/original.wav", size_bytes: 100, probe: audioProbe }] : []), { operation: "visual", frame_index: 0, artifact: video, path: "media/original.mp4", size_bytes: 200, probe: { format: { duration: 5, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920 }] } }], progress: { completed_work: narration ? 2 : 1, total_work: narration ? 2 : 1 }, storyboard: { ...context.storyboard, total_duration: 5, frames: context.storyboard!.frames.map(frame => ({ ...frame, duration: 5, audio_path: narration ? "speech/original.wav" : null, video_path: "media/original.mp4" })) } });
  const proof = finalProductionTimingSchema.parse({ schema_version: 1, policy_version: "standard-final-timing-v1", task_id, pipeline_id: "standard", from_plan_digest: digest, produced_checkpoint_digest: digest, context_digest: digest, from_work: plan.work, document_digest: digest, sources: [{ shot_id: "shot_0", visual: { artifact: video, timing: { schema_version: 1, stream_index: 0, duration_ticks: "150", time_base: { numerator: 1, denominator: 30 } } }, ...(narration ? { speech: { artifact: speech, samples: 410112, sample_rate: 48000 } } : {}) }], receipt_ref: ref });
  return { context, proof };
}

it("authors measured narration and finite video repeats as a child of the unchanged sealed work", async () => {
  const { context, proof } = await fixture(), before = structuredClone(context);
  const result = standardAuthoredWork({ ...context, final_timing: proof });
  expect(result.id).toBe(context.production_plan!.document.id);
  expect(result.revision).toBe(context.production_plan!.document.revision + 1);
  expect(result.brief.output.duration_frames).toBe(257);
  expect(result.timeline.clips.map(clip => [clip.start_frame, clip.duration_frames, clip.source_in_frame])).toEqual([[0, 150, 0], [150, 107, 0]]);
  expect(result.audio_tracks[0]!.clips[0]!.duration_frames).toBe(257);
  expect(result.artifacts.filter(row => row.kind !== "text").map(row => row.content)).toContainEqual(speech);
  expect(context).toEqual(before);
});

it("requires original source and work bindings instead of trusting an overlay's numerical clock", async () => {
  const { context, proof } = await fixture();
  for (const defect of ["source", "work", "explicit"]) {
    const next = structuredClone(context), timing = structuredClone(proof);
    if (defect === "source") timing.sources[0]!.speech!.artifact = { ...speech, digest: "f".repeat(64) };
    if (defect === "work") timing.from_work.revision++;
    if (defect === "explicit") next.input.authoring!.output = next.production_plan!.effective.output;
    expect(() => standardAuthoredWork({ ...next, final_timing: timing })).toThrow(/final_timing/u);
  }
  expect(() => standardAuthoredWork(context)).toThrow("Narration exceeds authored output");
});

it.each(["range", "narration duration", "narration source", "visual source", "transition"])("rechecks final %s against the original measured proof", async defect => {
  const { context, proof } = await fixture();
  const raw = standardAuthoredWork({ ...context, final_timing: proof });
  if (defect === "range") { raw.timeline.clips[0]!.duration_frames--; raw.timeline.clips[1]!.duration_frames++; raw.timeline.clips[1]!.start_frame--; }
  if (defect === "narration duration") raw.audio_tracks[0]!.clips[0]!.duration_frames--;
  if (defect === "narration source" || defect === "visual source") {
    const kind = defect === "narration source" ? "audio" : "video";
    const selected = raw.artifacts.find(row => row.kind === kind)!;
    Object.assign(selected, { digest: "f".repeat(64), content: { ...(selected.content as object), digest: "f".repeat(64) } });
  }
  if (defect === "transition") raw.timeline.transitions = [{ id: "unauthorized_cut", kind: "cut", left_clip_id: raw.timeline.clips[0]!.id, right_clip_id: raw.timeline.clips[1]!.id, duration_frames: 0 }];
  expect(() => finalProductionWork(raw, context.production_plan, context.production_preparation!.draft, { proof, authoring: context.input.authoring })).toThrow(/final_timing/u);
});

it("measures before authoring, passes the retained overlay to composition, and survives post-state validation", async () => {
  const { context, proof } = await fixture(), events: string[] = [];
  let composed: StandardContextV1 | undefined;
  const services = { composition: {
    resolveFinalTiming: async (request: { context: JsonObject }) => { events.push("measure"); expect(request.context).toEqual(context); return proof; },
    compose: async (request: { document: ReturnType<typeof standardAuthoredWork>; context: StandardContextV1 }) => {
      events.push("compose"); composed = request.context;
      const output = request.document.brief.output, final = artifact("video", "e");
      return { artifact: final, path: `media/${final.id}.mp4`, size: 1000, owner_id: "pipeline_timing", receipt_ref: ref, work_ref: ref, probe: { format: { duration: Math.round(output.duration_frames / 30 * 1000) / 1000, format_name: "mp4" }, streams: [{ codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: 48000 }, { codec_type: "video", codec_name: "h264", pixel_format: "yuv420p", r_frame_rate: "30/1", width: 1080, height: 1920 }] } };
    },
  } } as unknown as StandardServices;
  const result = await postProduction(context, services, new AbortController().signal, runtime);
  expect(events).toEqual(["measure", "compose"]);
  expect(composed?.final_timing).toEqual(proof);
  expect(result.final_timing).toEqual(proof);
  expect(result.composition!.document.brief.output.duration_frames).toBe(257);
});

it("keeps silent automatic creation on its existing clock without a timing receipt", async () => {
  const { context } = await fixture(false);
  const result = standardAuthoredWork(context);
  expect(result.brief.output.duration_frames).toBe(150);
  expect(result.audio_tracks).toEqual([]);
  expect(result.timeline.clips).toHaveLength(1);
});
