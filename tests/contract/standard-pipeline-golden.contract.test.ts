import { describe, expect, it } from "vitest";
import { pipelineStages } from "@onepix/domain";
import { standardOutputSchema } from "@onepix/pipelines";
import { normalizeStandardPipelineProgress } from "../support/semantic-comparator.js";
import {
  STANDARD_PIPELINE_REFERENCE_SCENARIOS, loadStandardPipelineGolden,
  projectStandardPipelinePythonSemantics, projectStandardPipelineTypeScriptSemantics,
  runStandardPipelineFixture, assertStandardFixtureBarrier, assertCurrentStandardProgress,
  validateCurrentComposition, type StandardPipelineFixtureResult, type StandardPipelineScenarioId,
} from "../support/standard-pipeline-fixtures.js";

// These scenario aliases preserve reviewed catalog identity; current authoring is explicit.
const narrations: Record<Exclude<StandardPipelineScenarioId, "batch.continue-after-failure" | "standard.fixed.empty">, readonly string[]> = {
  "error.cancel": ["Fixture generated narration"],
  "standard.bgm.loop": ["BGM fixture."], "standard.bgm.none": ["BGM fixture."], "standard.bgm.truncate": ["BGM fixture."],
  "standard.fixed.line": ["First line.", "Second line."],
  "standard.fixed.paragraph": ["First paragraph.", "Second paragraph."],
  "standard.fixed.sentence": ["First sentence.", "Second sentence."],
  "standard.generate.single": ["Fixture generated narration"], "standard.persistence-warning": ["Persistence fixture."],
  "standard.runninghub.concurrent": ["First frame.", "Second frame."],
  "template.image.landscape": ["Landscape frame"], "template.static.portrait": ["Static frame"], "template.video.square": ["Square video frame"],
};
function assertCurrentFixture(fixture: StandardPipelineFixtureResult): void {
  const id = fixture.scenarioId, c = fixture.current;
  if (id === "batch.continue-after-failure") {
    expect(fixture.outcome).toEqual({ failed_count: 1, status: "completed", success_count: 2 });
    expect(fixture.metadata).toEqual({ failed_count: 1, pipeline: "batch", status: "completed", success_count: 2, total_count: 3 });
    expect(fixture.serviceCalls).toEqual(["batch.start:first", "batch.complete:first", "batch.start:fixture failure", "batch.start:third", "batch.complete:third"]);
    expect(c.checkpoint_log).toEqual([]); expect(c.composition).toBeNull(); return;
  }
  if (id === "standard.fixed.empty") {
    expect(fixture.outcome).toEqual({ code: "INPUT_INVALID", message: "Standard text must be non-blank", retryable: false });
    expect(fixture.events).toEqual([]); expect(fixture.serviceCalls).toEqual([]); expect(c.checkpoint_log).toEqual([]); expect(c.requests).toEqual([]); return;
  }
  expect(fixture.serviceCalls.filter(call => call === "generate_title")).toEqual(["generate_title"]);
  expect(fixture.serviceCalls.indexOf("workspace")).toBeLessThan(fixture.serviceCalls.indexOf("generate_title"));
  expect(fixture.serviceCalls.indexOf("generate_title")).toBeLessThan(fixture.serviceCalls.indexOf(id === "template.static.portrait" ? "frame.start:0" : "visual_prompts"));
  expect(c.canonical!.shots.map(shot => shot.text)).toEqual(narrations[id]);
  expect(c.canonical!.title).toBe("Fixture title");
  expect(c.canonical!.shots.map(shot => shot.visual_prompt ?? null)).toEqual(narrations[id].map((_text, index) => id === "template.static.portrait" ? null : `Fixture visual ${index + 1}`));
  expect(c.prepared!.status).toBe("unavailable"); expect(c.prepared).not.toHaveProperty("proxy");
  expect(c.prepared!.missing_audio).toBe("Logical preparation precedes controlled speech publication");
  expect(c.saved).not.toBeNull(); expect(c.reconciled).toEqual(c.saved);
  assertStandardFixtureBarrier(c, c.saved!.context);
  expect(c.order.indexOf("phase.prepare")).toBeLessThan(c.order.indexOf("checkpoint.prepare.saved"));
  expect(c.order.indexOf("checkpoint.prepare.saved")).toBeLessThan(c.order.indexOf("phase.reconcile"));
  if (id === "error.cancel") {
    expect(fixture.outcome).toEqual({ code: "TASK_CANCELLED", status: "cancelled" });
    expect(fixture.events.filter(event => event.type === "pipeline.cancelled")).toHaveLength(1);
    const cancelled = fixture.events.find(event => event.type === "pipeline.cancelled")!;
    if (cancelled.type === "pipeline.cancelled") expect(cancelled.error.code).toBe("TASK_CANCELLED");
    expect(c.plan).toBeNull(); expect(c.requests).toEqual([]); expect(c.publication).toBeNull(); expect(c.verification).toBeNull();
    expect(fixture.serviceCalls.some(call => call.startsWith("persistence."))).toBe(false);
    expect(fixture.events.filter(event => event.type === "stage.started").map(event => event.stage)).toEqual(pipelineStages.slice(0, 7)); return;
  }
  assertStandardFixtureBarrier(c, c.resolved_context);
  expect(c.order.indexOf("phase.reconcile")).toBeLessThan(c.order.indexOf("phase.resolve"));
  expect(c.order.indexOf("phase.resolve")).toBeLessThan(c.order.indexOf("frame.start:0"));
  expect(c.plan!.request_digest).toBe(c.prepared!.request_digest);
  expect(c.plan!.work).toEqual({ id: c.prepared!.draft.id, revision: 0, digest: c.prepared!.draft_ref.digest });
  expect(c.plan!.feedback_event_ids).toEqual([]); expect(c.plan!.source_overrides).toEqual([]);
  expect(fixture.events.filter(event => event.type === "stage.started").map(event => event.stage)).toEqual(pipelineStages);
  for (const event of fixture.events) {
    const activity = fixture.activities.find(value => value.event_type === "progress" && "stage" in value && value.stage === ("stage" in event ? event.stage : undefined) &&
      value.progress === Math.min(.99, (pipelineStages.indexOf(("stage" in event ? event.stage : "setup_environment") as typeof pipelineStages[number]) + (event.type === "stage.progress" ? event.progress : event.type === "stage.completed" ? 1 : 0)) / 9));
    if (event.type === "stage.started" || event.type === "stage.progress" || event.type === "stage.completed") expect(activity).toBeDefined();
  }
  expect(fixture.activities.at(-1)?.progress).toBe(1);
  expect(c.composition).not.toBeNull(); validateCurrentComposition(c, c.composition!);
  const out = standardOutputSchema.parse(fixture.output), document = c.composition!.document, count = narrations[id].length;
  const canvas = id === "template.image.landscape" ? { width: 1920, height: 1080 } : id === "template.video.square" ? { width: 1080, height: 1080 } : { width: 1080, height: 1920 };
  expect(document.brief.output).toEqual({ schema_version: 1, ...canvas, fps: { numerator: 30, denominator: 1 }, duration_frames: count * 150, duration_tolerance_frames: 0 });
  expect(out.frame_count).toBe(count); expect(out.duration_seconds).toBe(count * 5); expect(out.storyboard.total_duration).toBe(count * 5);
  expect(out.storyboard.frames.map(frame => frame.duration)).toEqual(narrations[id].map(() => 5));
  expect(out.storyboard.frames.map(frame => [frame.index, frame.narration, frame.image_prompt, frame.video_segment_path])).toEqual(narrations[id].map((text, index) => [index, text, id === "template.static.portrait" ? null : `Fixture visual ${index + 1}`, null]));
  expect(document.timeline.clips.map(clip => [clip.start_frame, clip.duration_frames, clip.source_in_frame])).toEqual(narrations[id].map((_text, index) => [index * 150, 150, 0]));
  expect(document.audio_tracks.find(track => track.role === "narration")!.clips.map(clip => [clip.start_frame, clip.duration_frames, clip.source_in_frame, clip.gain, clip.narration_binding])).toEqual(narrations[id].map((text, index) => [index * 150, (index + 1) * 30, 0, 1, { schema_version: 1, shot_id: `shot_${index}`, parts: [text] }]));
  expect(document.audio_tracks.filter(track => track.role === "effect")).toEqual([]);
  const music = id === "standard.bgm.loop" || id === "standard.bgm.truncate";
  expect(out.inventory.map(item => [item.frame_index, item.operation])).toEqual([
    ...narrations[id].flatMap((_text, index) => [[index, "speech"], [index, id === "template.static.portrait" ? "composed" : "visual"]]),
    ...(music ? [[null, "music"]] : []), [null, "final"],
  ]);
  for (const item of out.inventory) { expect(item.artifact.task_id).toBe(out.task_id); expect(item.size_bytes).toBeGreaterThan(0); expect(item.artifact.digest).toMatch(/^[a-f0-9]{64}$/u); }
  expect(c.requests.every(row => row.signal_live)).toBe(true);
  expect(c.signal_associations.every(row => row.same_worker_signal && row.live)).toBe(true);
  expect(c.requests.filter(row => row.operation === "music.materialize")).toHaveLength(music ? 1 : 0);
  expect(document.audio_tracks.filter(track => track.role === "music").map(track => track.clips.map(clip => [clip.start_frame, clip.duration_frames, clip.source_in_frame, clip.gain]))).toEqual(
    id === "standard.bgm.loop" ? [[[0, 60, 0, .2], [60, 60, 0, .2], [120, 30, 0, .2]]] : id === "standard.bgm.truncate" ? [[[0, 60, 0, .2]]] : []);
  expect(c.verification).toEqual({ task_id: out.task_id, pipeline_id: "standard", document, publication: c.publication });
  expect(out.final_video).toEqual(c.publication!.artifact); expect(out.storyboard.final_video_path).toBe(`media/${out.final_video.id}.mp4`);
  expect(out.media_summary).toEqual(c.publication!.probe); expect(out.size_bytes).toBe(1200);
  const savedMetadata = fixture.metadata as unknown as {task_id: string; status: string; result: unknown};
  expect(savedMetadata.task_id).toBe(out.task_id); expect(savedMetadata.status).toBe("completed");
  expect(savedMetadata.result).toEqual({duration_seconds: count * 5, final_video: out.final_video, frame_count: count, media_summary: out.media_summary, size_bytes: 1200});
  expect(fixture.input!.template).toBeUndefined();
  expect(c.saved!.original_request!.input.template).toMatchObject({id: id === "template.image.landscape" ? "onepix.1920x1080.image-landscape" : id === "template.video.square" ? "onepix.1080x1080.video-fixture" : id === "template.static.portrait" ? "onepix.1080x1920.static-default" : "onepix.1080x1920.image-default"});
  expect(out.media_summary.streams.find(stream => stream.codec_type === "video")).toEqual({ codec_name: "h264", codec_type: "video", height: canvas.height, width: canvas.width, pixel_format: "yuv420p", r_frame_rate: "30/1" });
  expect(c.order.indexOf("composition.compose")).toBeLessThan(c.order.indexOf("composition.verify"));
  expect(c.order.indexOf("composition.verify")).toBeLessThan(c.order.indexOf("persistence.metadata.saved"));
  expect(c.checkpoint_log.at(-1)?.action).toBe("remove");
  expect(out.warnings).toEqual(id === "standard.persistence-warning" ? [{ code: "PERSISTENCE_WARNING", message: "Storyboard could not be saved", retryable: true, target: "storyboard" }] : []);
  expect(c.order.includes("persistence.storyboard.failed")).toBe(id === "standard.persistence-warning");
  if (id === "template.static.portrait") {
    expect(c.requests.filter(row => row.operation === "graphic.publish")).toHaveLength(1);
    expect(c.requests.some(row => row.operation.startsWith("workflow."))).toBe(false);
  } else {
    const visualParameters = c.requests.filter(row => row.operation === "workflow.submit")
      .map(row => (row.request as {parameters: unknown}).parameters);
    // Dispatch order is fixture-causal; completed work remains in shot order.
    const expectedVisualParameters = id === "standard.runninghub.concurrent" ? [
      { frame_index: 1, height: 1920, width: 1080, operation: "image", prompt: "Fixture visual 2" },
      { frame_index: 0, height: 1920, width: 1080, operation: "image", prompt: "Fixture visual 1" },
    ] : id === "standard.fixed.line" || id === "standard.fixed.paragraph" || id === "standard.fixed.sentence" ? [
      { frame_index: 0, height: 1920, width: 1080, operation: "image", prompt: "Fixture visual 1" },
      { frame_index: 1, height: 1920, width: 1080, operation: "image", prompt: "Fixture visual 2" },
    ] : id === "template.image.landscape" ? [
      { frame_index: 0, height: 1080, width: 1920, operation: "image", prompt: "Fixture visual 1" },
    ] : id === "template.video.square" ? [
      { frame_index: 0, height: 1080, width: 1080, operation: "video", prompt: "Fixture visual 1" },
    ] : [
      { frame_index: 0, height: 1920, width: 1080, operation: "image", prompt: "Fixture visual 1" },
    ];
    expect(visualParameters).toStrictEqual(expectedVisualParameters);
  }
  const produce = fixture.events.filter(event => event.type === "stage.progress" && event.stage === "produce_assets");
  const units = count * 2 + Number(music);
  expect(produce.map(event => event.type === "stage.progress" ? event.progress : null)).toEqual(Array.from({length: units}, (_value, index) => (index + 1) / units));
  expect(fixture.events.filter(event => event.type === "stage.progress" && event.stage === "post_production").map(event => event.type === "stage.progress" ? event.progress : null)).toEqual([1]);
  if (id === "standard.runninghub.concurrent") {
    expect(c.signal_associations.filter(row => row.operation === "frame.complete.progress").map(row => row.frame_index)).toEqual([1, 0]);
    expect(c.max_active_frames).toBe(2); expect(c.active_frames).toEqual([]); expect(c.frame_completion_order).toEqual([1, 0]);
    expect(c.order.indexOf("frame.start:0")).toBeLessThan(c.order.indexOf("frame.complete:1"));
    expect(c.order.indexOf("frame.start:1")).toBeLessThan(c.order.indexOf("frame.complete:1"));
    expect(c.order.indexOf("frame.complete:1")).toBeLessThan(c.order.indexOf("frame.complete:0"));
    assertCurrentStandardProgress(fixture.progress, fixture.events, count);
  }
}

describe("Standard current kernel contracts and immutable Python archive provenance", () => {
  it("keeps the reviewed Standard pipeline scenario catalog sorted and candidate-independent", () => {
    expect(STANDARD_PIPELINE_REFERENCE_SCENARIOS).toEqual([
      "batch.continue-after-failure", "error.cancel", "standard.bgm.loop", "standard.bgm.none", "standard.bgm.truncate", "standard.fixed.empty", "standard.fixed.line", "standard.fixed.paragraph", "standard.fixed.sentence", "standard.generate.single", "standard.persistence-warning", "standard.runninghub.concurrent", "template.image.landscape", "template.static.portrait", "template.video.square",
    ]); expect(Object.isFrozen(STANDARD_PIPELINE_REFERENCE_SCENARIOS)).toBe(true);
  });
  for (const scenarioId of STANDARD_PIPELINE_REFERENCE_SCENARIOS) {
    it(`preserves the current authored kernel contract for ${scenarioId} (archive alias)`, async () => {
      const reviewed = await loadStandardPipelineGolden(scenarioId);
      expect(reviewed.index.schema_version).toBe(1); expect(reviewed.entry.sha256).toBe(reviewed.goldenSha256);
      expect(reviewed.golden.scenario_id).toBe(scenarioId); expect(reviewed.golden.implementation).toBe("python-0.3.0");
      // Archive interpretation is authenticated independently; no cross-runtime equality.
      expect(projectStandardPipelinePythonSemantics(reviewed.golden).scenario_id).toBe(scenarioId);
      assertCurrentFixture(await runStandardPipelineFixture(scenarioId, {seed: 1}));
    });
  }
  it("is deterministic for the same scenario and seed", async () => {
    const first = await runStandardPipelineFixture("standard.runninghub.concurrent", {seed: 1});
    const second = await runStandardPipelineFixture("standard.runninghub.concurrent", {seed: 1});
    expect(projectStandardPipelineTypeScriptSemantics(first)).toEqual(projectStandardPipelineTypeScriptSemantics(second));
    expect(first).toEqual(second);
    await expect(runStandardPipelineFixture("standard.fixed.line", {seed: 2})).rejects.toThrow("Standard pipeline fixture seed must be 1");
  });
  it("binds service order to observed TypeScript calls", async () => {
    const fixture = await runStandardPipelineFixture("standard.fixed.line", {seed: 1}); assertCurrentFixture(fixture);
    expect(() => assertCurrentFixture({...fixture, serviceCalls: fixture.serviceCalls.filter(call => call !== "generate_title")})).toThrow();
    const mutation = {...fixture, serviceCalls: [...fixture.serviceCalls]};
    const calls = mutation.serviceCalls, title = calls.indexOf("generate_title"), visual = calls.indexOf("visual_prompts");
    [calls[title], calls[visual]] = [calls[visual]!, calls[title]!];
    expect(() => assertCurrentFixture(mutation)).toThrow();
  });
  it("binds generated Storyboard text and prompts to exact observed values", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.generate.single"), archived = projectStandardPipelinePythonSemantics(reviewed.golden);
    for (const field of ["narration", "image_prompt"] as const) {
      const mutation = structuredClone(reviewed.golden); const frames = (mutation.storyboard as Record<string, unknown>).frames as Array<Record<string, unknown>>;
      frames[0]![field] = `mutated-${field}`; expect(projectStandardPipelinePythonSemantics(mutation).storyboard).not.toEqual(archived.storyboard);
    }
    const fixture = await runStandardPipelineFixture("standard.generate.single", {seed: 1}); assertCurrentFixture(fixture);
    for (const field of ["narration", "image_prompt"] as const) {
      const mutation = structuredClone(fixture); const frames = (mutation.output!.storyboard as Record<string, unknown>).frames as Array<Record<string, unknown>>;
      frames[0]![field] = `mutated-${field}`; expect(() => assertCurrentFixture(mutation)).toThrow();
      expect(projectStandardPipelineTypeScriptSemantics(mutation).storyboard).not.toEqual(projectStandardPipelineTypeScriptSemantics(fixture).storyboard);
    }
  });
  it("derives the Python seed from the reviewed Golden input", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.generate.single");
    const original = projectStandardPipelinePythonSemantics(reviewed.golden);
    const mutation = structuredClone(reviewed.golden);
    const input = mutation.input as Record<string, unknown>;
    const params = input.params as Record<string, unknown>;
    params.seed = 2;

    expect(projectStandardPipelinePythonSemantics(mutation).metadata).not.toEqual(
      original.metadata,
    );
  });

  it("binds RunningHub actions to cumulative source progress and Main projection", async () => {
    const fixture = await runStandardPipelineFixture("standard.runninghub.concurrent", {seed: 1}); assertCurrentFixture(fixture);
    const byAction = Object.fromEntries(fixture.progress.map(row => [row.action, row]));
    for (const action of ["frame.0.start", "frame.1.start"]) expect(byAction[action]).toMatchObject({ consumed_stage_progress: [], projected_progress: 6/9, source_type: "stage.started" });
    expect(byAction["frame.1.complete"]).toMatchObject({ consumed_stage_progress: [.25, .5], projected_progress: 6.5/9, source_type: "stage.progress" });
    expect(byAction["frame.0.complete"]).toMatchObject({ consumed_stage_progress: [.25, .5, .75, 1], projected_progress: 7/9, source_type: "stage.progress" });
    expect(byAction.compose_final).toMatchObject({ consumed_stage_progress: [], projected_progress: 7/9, source_type: "stage.started" });
  });
  it("projects actual Golden artifact records", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.fixed.line");
    const artifactMutation = structuredClone(reviewed.golden);
    const artifact = artifactMutation.artifacts[0] as Record<string, unknown>;
    artifact.kind = "mutated-output";
    expect(() => projectStandardPipelinePythonSemantics(artifactMutation)).toThrow(
      /Python artifact/iu,
    );
  });

  it("derives Python stage order from causal sequence evidence", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.fixed.line");
    const original = projectStandardPipelinePythonSemantics(reviewed.golden);
    const orderMutation = structuredClone(reviewed.golden);
    const progress = orderMutation.progress_events as Array<Record<string, unknown>>;
    const split = progress.find((record) => record.event_type === "splitting_script");
    const title = progress.find((record) => record.event_type === "generating_title");
    expect(split).toBeDefined();
    expect(title).toBeDefined();
    [split!.sequence, title!.sequence] = [title!.sequence, split!.sequence];
    expect(projectStandardPipelinePythonSemantics(orderMutation).stage_order).not.toEqual(
      original.stage_order,
    );
  });

  it("fails closed on arbitrary legacy or stage-relative progress records", async () => {
    expect(() => normalizeStandardPipelineProgress("python", [{ action: null, event_type: "invented_progress", extra_info: null, frame_current: null, frame_total: null, progress: .06, sequence: 3, step: null }])).toThrow(/Unsupported Python progress event/iu);
    expect(() => normalizeStandardPipelineProgress("python", [{ action: "invented", event_type: "generating_title", extra_info: null, frame_current: null, frame_total: null, progress: .01, sequence: 4, step: null }])).toThrow(/Unsupported Python progress event/iu);
    expect(() => normalizeStandardPipelineProgress("typescript", [{ action: "invented progress", event_type: "progress", progress: .2, stage: "setup_environment" }])).toThrow(/TypeScript progress event/iu);
    const f = await runStandardPipelineFixture("standard.runninghub.concurrent", {seed: 1});
    const complete = f.progress.find(row => row.action === "frame.1.complete")!;
    expect(() => assertCurrentStandardProgress([{...complete, action: "invented"}], f.events, 2)).toThrow(/Unsupported current action\/source/u);
    expect(() => assertCurrentStandardProgress([{...complete, source_type: "stage.completed"}], f.events, 2)).toThrow(/Unsupported current action\/source/u);
    expect(() => assertCurrentStandardProgress([{...complete, consumed_stage_progress: [.5, .25]}], f.events, 2)).toThrow(/monotone and cumulative/u);
    expect(() => assertCurrentStandardProgress([{...complete, consumed_stage_progress: [.5]}], f.events, 2)).toThrow(/monotone and cumulative/u);
    expect(() => assertCurrentStandardProgress([{...complete, projected_progress: .675}], f.events, 2)).toThrow(/Current Main projection mismatch/u);
    const events = structuredClone(f.events); const event = events[complete.source_event_index]!;
    if (event.type !== "stage.progress") throw Error("expected actual completion progress source");
    event.progress = .4;
    expect(() => assertCurrentStandardProgress([{...complete, consumed_stage_progress: [.25,.4], projected_progress: 6.4/9}], events, 2)).toThrow(/Current frame completion source mismatch/u);
    const nonmonotone = structuredClone(f.events); const last = nonmonotone[complete.source_event_index]!;
    if (last.type !== "stage.progress") throw Error("expected progress source"); last.progress = .2;
    expect(() => assertCurrentStandardProgress([{...complete, consumed_stage_progress: [.25,.2], projected_progress: 6.2/9}], nonmonotone, 2)).toThrow(/monotone and cumulative/u);
  });
  it("authenticates the acknowledged preparation barrier before original production effects", async () => {
    const fixture = await runStandardPipelineFixture("standard.fixed.line", {seed: 1});
    const c = fixture.current; assertStandardFixtureBarrier(c, c.resolved_context);
    const mutations: Array<(value: typeof c) => void> = [
      value => { value.saved = null; }, value => { value.checkpoint_log = []; }, value => { value.reconciled = null; },
      value => { value.saved!.task_id = "task_foreign"; }, value => { value.saved!.request_sha256 = "b".repeat(64); },
      value => { value.prepared!.phase_id = "foreign_phase"; }, value => { value.prepared!.draft.brief.title = "foreign draft"; },
      value => { value.target_seal!.targets = []; }, value => { value.canonical!.shots[0]!.text = "changed narration"; },
    ];
    for (const mutate of mutations) { const value = structuredClone(c); mutate(value); expect(() => assertStandardFixtureBarrier(value, value.resolved_context)).toThrow(/fixture_/u); }
    const wrong = structuredClone(c.resolved_context!); wrong.title = "foreign context";
    expect(() => assertStandardFixtureBarrier(c, wrong)).toThrow(/fixture_saved_context_mismatch/u);
  });
  it("joins composition and verification to original selected task work and publication", async () => {
    const fixture = await runStandardPipelineFixture("standard.bgm.loop", {seed: 1}), c = fixture.current;
    validateCurrentComposition(c, c.composition!);
    const request = structuredClone(c.composition!); request.document.timeline.clips[0]!.duration_frames -= 1;
    expect(() => validateCurrentComposition(c, request)).toThrow();
    const music = structuredClone(c); const record = music.requests.find(row => row.operation === "music.materialize")!;
    (record.result as {source_receipt: {digest: string}}).source_receipt.digest = "b".repeat(64);
    expect(() => validateCurrentComposition(music, music.composition!)).toThrow(/fixture_composition_full_inventory_mismatch/u);
    const publication = structuredClone(fixture); (publication.current.verification!.publication as {size: number}).size -= 1;
    expect(() => assertCurrentFixture(publication)).toThrow();
  });
});
