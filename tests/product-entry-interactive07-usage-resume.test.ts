import { createHash } from "node:crypto";
import { readFileSync, statSync, mkdirSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { expect, it, vi } from "vitest";
import { canonicalCreationValue, type PipelineExecutionObserver } from "@onepix/application";
import { pipelineEventSchema, videoCreationDocumentSchema, type PipelineEventV1 } from "@onepix/domain";
import { FsTaskResourceUsageStore } from "@onepix/persistence";
import { PipelineRunner } from "../packages/pipelines/src/runner.js";
import { createStandardDefinition } from "../packages/pipelines/src/standard/definition.js";
import { UtilityPipelineExecutionAdapter } from "../packages/node-engine/src/internal/utility/runtime.js";
import { TaskResourceUsageRecorder } from "../packages/node-engine/src/internal/utility/task-resource-usage.js";

const bytes = readFileSync(new URL("./fixtures/product-entry/interactive07-resource-usage.json", import.meta.url));
expect(createHash("sha256").update(bytes).digest("hex")).toBe("481c6fcad9be2523625c507c3bad3b2730491d32d667e7d59d9794d4744f010b");
const original = JSON.parse(bytes.toString("utf8"));
const pipelineEvents = original.events.filter((row: { kind: string }) => row.kind === "pipeline").map((row: { event: unknown }) => pipelineEventSchema.parse(row.event));
const started = pipelineEvents.find((event: PipelineEventV1) => event.type === "pipeline.started")!;
const review = pipelineEvents.find((event: PipelineEventV1) => event.type === "pipeline.awaiting_review")!;
const failed = pipelineEvents.at(-1)!;
const taskId = original.checkpoint.task_id;

function setup() {
  if (process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1") {
    for (const source of original.provenance) {
      const raw = readFileSync(source.path);
      expect(raw.length).toBe(source.bytes);
      expect(createHash("sha256").update(raw).digest("hex")).toBe(source.sha256);
      expect(statSync(source.path).mode & 0o777).toBe(Number.parseInt(source.mode.slice(2), 8));
    }
  }
  expect(started).toMatchObject({ type: "pipeline.started", sequence: 0 });
  expect(review).toMatchObject({ type: "pipeline.awaiting_review", sequence: 13 });
  expect(failed).toMatchObject({ type: "pipeline.failed", sequence: 1, error: original.run.error });
  expect(original.checkpoint).toMatchObject({ completed_stage: "prepare_production", next_stage: "produce_assets" });
  expect(original.usage.interval_keys).toHaveLength(1);
  const observedStart = `task_usage_observation_${createHash("sha256").update(`active-start\0${taskId}\0${started.type}\0${started.sequence}`).digest("hex")}`;
  expect(original.usage.applied_observations[0].key).toBe(observedStart);
  // The diagnostic owns only a new usage store. It never loads or writes the
  // original task through a runtime owner, and dispatches no effect.
  const parent = resolve("test-results/native-evidence");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "product-entry-usage-resume-"));
  const store = new FsTaskResourceUsageStore(root);
  let now = 1000;
  const recorder = new TaskResourceUsageRecorder({ store, epoch_id: original.usage.first_request.epoch_id, clock: { now: () => now } });
  const rejects: { message: string; stack?: string | undefined }[] = [];
  const observe = store.observe.bind(store);
  vi.spyOn(store, "observe").mockImplementation(async (...args) => {
    try { return await observe(...args); }
    catch (error) { const caught = error as Error; rejects.push({ message: caught.message, stack: caught.stack }); throw error; }
  });
  return { root, recorder, rejects, advance: (value: number) => { now = value; } };
}

it("the real original review pauses its usage interval before a same-epoch resume", async () => {
  const { recorder, advance, rejects } = setup();
  await recorder.observePipelineEvent(taskId, started);
  advance(2000);
  await recorder.observePipelineEvent(taskId, review);
  advance(10000);
  const resumed = pipelineEventSchema.parse({ schema_version: 1, type: "pipeline.resumed", sequence: 0, timestamp: "2026-10-07T05:37:54.000Z", pipeline_id: "standard", pipeline_version: "1.0.0" });
  await expect(recorder.observePipelineEvent(taskId, resumed)).resolves.toBeUndefined();
  expect(rejects).toEqual([]);
  expect((await recorder.load(taskId))?.active_execution_ms).toBe(1000);
});

it("the current typed checkpoint publishes resumed before the controlled event boundary without effects", async () => {
  const { recorder, advance, rejects } = setup();
  await recorder.observePipelineEvent(taskId, started);
  advance(2000);
  await recorder.observePipelineEvent(taskId, review);
  advance(10000);
  const effect = vi.fn(() => { throw Error("diagnostic_effect_forbidden"); });
  const boundaries: Error[] = [];
  const snapshotId = original.modelPin.model.provider_snapshot.snapshot_id;
  const definition = createStandardDefinition({ provider_snapshot: { provider_snapshot_id: snapshotId, provider_snapshot_sha256: snapshotId.slice("provider_snapshot_".length) } });
  const checkpoint = structuredClone(original.checkpoint);
  // The immutable capture remains historical evidence; resume a current typed control.
  checkpoint.context.production_preparation.draft = videoCreationDocumentSchema.parse({ ...checkpoint.context.production_preparation.draft, schema_version: 2, work_kind: "video" });
  const clock = { now: () => new Date("2026-10-07T05:37:54.000Z") };
  const events: PipelineEventV1[] = [];
  const execution = new UtilityPipelineExecutionAdapter({ clock, registry: { get: () => definition }, services: new Proxy({}, { get: effect }), resourceUsage: recorder,
    taskRuns: { loadRun: async () => original.run },
    createRunner(observer: PipelineExecutionObserver) {
      const runner = new PipelineRunner({ clock, checkpointStore: { load: async () => checkpoint, save: effect, remove: effect },
        requestHasher: { hash: async request => createHash("sha256").update(canonicalCreationValue(request)).digest("hex") },
        terminalCapture: { capture: effect }, sleeper: { sleep: effect }, traceSink: { emit: effect },
        pipelineEventSink: { emit: event => observer.onEvent({ kind: "pipeline", event }) } });
      return {
        run: request => runner.run(request as Parameters<PipelineRunner["run"]>[0]),
        resume: request => runner.resume(request as Parameters<PipelineRunner["resume"]>[0]),
      };
    }
  });
  const result = await execution.resume(taskId, { onEvent: async payload => {
    if (payload.kind !== "pipeline") return;
    events.push(payload.event);
    if (payload.event.type === "pipeline.resumed") {
      const boundary = Error("controlled_resumed_boundary");
      boundaries.push(boundary);
      throw boundary;
    }
  } }, original.checkpoint.original_request);
  console.log(JSON.stringify({ original: "interactive07", result, observed: events, usageRejects: rejects, effectCalls: effect.mock.calls.length }));
  expect(effect).not.toHaveBeenCalled();
  expect(boundaries).toHaveLength(1);
  expect(boundaries[0]?.message).toBe("controlled_resumed_boundary");
  expect(events[0]).toMatchObject({ type: "pipeline.resumed", sequence: 0 });
  expect(events.filter(event => event.type === "pipeline.resumed")).toHaveLength(1);
  expect(events.filter(event => event.type === "stage.started")).toEqual([]);
  expect(rejects).toEqual([]);
});

it("replaying the original pause neither charges review twice nor closes the resumed interval", async () => {
  const { root, recorder, advance } = setup();
  await recorder.observePipelineEvent(taskId, started);
  advance(2000);
  await recorder.observePipelineEvent(taskId, review);
  advance(10000);
  const resumed = pipelineEventSchema.parse({ schema_version: 1, type: "pipeline.resumed", sequence: 0, timestamp: "2026-10-07T05:37:54.000Z", pipeline_id: "standard", pipeline_version: "1.0.0" });
  await recorder.observePipelineEvent(taskId, resumed);
  const path = join(root, taskId, "resource-usage.json");
  const before = JSON.parse(readFileSync(path, "utf8"));
  expect(before.active_interval).not.toBeNull();
  advance(11000);
  await recorder.observePipelineEvent(taskId, review);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(before);
  await recorder.observePipelineEvent(taskId, failed);
  expect((await recorder.load(taskId))?.active_execution_ms).toBe(2000);
});

it("a running interval without a review pause still rejects a same-epoch restart", async () => {
  const { recorder, advance } = setup();
  await recorder.observePipelineEvent(taskId, started);
  advance(10000);
  const resumed = pipelineEventSchema.parse({ schema_version: 1, type: "pipeline.resumed", sequence: 0, timestamp: "2026-10-07T05:37:54.000Z", pipeline_id: "standard", pipeline_version: "1.0.0" });
  await expect(recorder.observePipelineEvent(taskId, resumed)).rejects.toThrow("Storage operation failed");
  expect((await recorder.load(taskId))?.active_execution_ms).toBe(0);
});

it.each(["pipeline.completed", "pipeline.cancelled", "pipeline.failed"] as const)("%s still closes an active interval", async type => {
  const { recorder, advance } = setup();
  await recorder.observePipelineEvent(taskId, started);
  advance(2000);
  await recorder.observePipelineEvent(taskId, { ...failed, type } as PipelineEventV1);
  expect((await recorder.load(taskId))?.active_execution_ms).toBe(1000);
});

it("cold semantic replay refreshes the same original start without counting the stopped host gap", async () => {
  const { root, recorder } = setup();
  await recorder.observePipelineEvent(taskId, started);
  const store = new FsTaskResourceUsageStore(root);
  let now = 50;
  const cold = new TaskResourceUsageRecorder({ store, epoch_id: "task_usage_epoch_00000000000000000000000000", clock: { now: () => now } });
  await cold.observePipelineEvent(taskId, started);
  const raw = JSON.parse(readFileSync(join(root, taskId, "resource-usage.json"), "utf8"));
  expect(raw.interval_keys).toHaveLength(1);
  expect(raw.applied_observations).toHaveLength(1);
  expect(raw.active_interval).toMatchObject({ epoch_id: "task_usage_epoch_00000000000000000000000000", monotonic_ms: 50 });
  now = 150;
  await cold.observePipelineEvent(taskId, failed);
  expect((await cold.load(taskId))?.active_execution_ms).toBe(100);
});
