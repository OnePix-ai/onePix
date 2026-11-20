import { z } from "zod";
import { describe, expect, it } from "vitest";

import {
  type JsonObject,
  sanitizeJsonValue,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStepRuntime,
  type PipelineServices,
  type PipelineStep,
  type RequestHasher,
  type Sleeper,
} from "@onepix/application";
import {
  pipelineStages,
  traceEventSchema,
  type OnePixErrorRecord,
  type PipelineEventV1,
  type PipelineRequestV1,
  type PipelineStage,
  type TraceEventV1,
} from "@onepix/domain";

import {
  CancellationController,
  defaultRetryPolicy,
  PipelineRunner,
  TraceWriter,
  type CheckpointStore,
  type PipelineCheckpointV1,
} from "../src/index.js";

type FixtureInput = { seed: number };
type FixtureContext = { value: number };
type FixtureOutput = { value: number };
type FixtureServices = PipelineServices & {
  attempts: Partial<Record<PipelineStage, number>>;
  calls: PipelineStage[];
  signals: AbortSignal[];
};
type FixtureDefinition = PipelineDefinition<
  FixtureInput,
  FixtureContext,
  FixtureOutput,
  FixtureServices
>;

const TASK_ID = "task_recovery";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const transientError: OnePixErrorRecord = {
  code: "PROVIDER_TRANSIENT",
  message: "temporary provider failure",
  retryable: true,
};

function deferred() {
  let reject!: (reason?: unknown) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

class MemoryCheckpointStore implements CheckpointStore {
  readonly saves: PipelineCheckpointV1[] = [];
  readonly values = new Map<string, PipelineCheckpointV1>();
  failLoad = false;
  failRemove = false;
  failSave = false;
  onRemove: ((taskId: string) => Promise<void> | void) | undefined;
  onSave: ((checkpoint: PipelineCheckpointV1) => Promise<void> | void) | undefined;
  removeCalls = 0;

  async load(taskId: string): Promise<PipelineCheckpointV1 | undefined> {
    if (this.failLoad) {
      throw new Error("load token=do-not-leak");
    }
    return this.values.get(taskId);
  }

  async remove(taskId: string): Promise<void> {
    this.removeCalls += 1;
    await this.onRemove?.(taskId);
    if (this.failRemove) {
      throw new Error("remove password=do-not-leak");
    }
    this.values.delete(taskId);
  }

  async save(checkpoint: PipelineCheckpointV1): Promise<void> {
    if (this.failSave) {
      throw new Error("database password=do-not-leak");
    }
    this.saves.push(checkpoint);
    this.values.set(checkpoint.task_id, checkpoint);
    await this.onSave?.(checkpoint);
  }
}

function createServices(): FixtureServices {
  return { attempts: {}, calls: [], signals: [] };
}

function createDefinition(
  onExecute?: (
    stage: PipelineStage,
    attempt: number,
    context: FixtureContext,
    services: FixtureServices,
    signal: AbortSignal,
    runtime: PipelineStepRuntime,
  ) => Promise<FixtureContext> | FixtureContext,
): FixtureDefinition {
  const steps: readonly PipelineStep<FixtureContext, FixtureServices>[] = pipelineStages.map(
    (id) => ({
      execute: async (context, services, signal, runtime) => {
        const attempt = (services.attempts[id] ?? 0) + 1;
        services.attempts[id] = attempt;
        services.calls.push(id);
        services.signals.push(signal);
        return (
          (await onExecute?.(id, attempt, context, services, signal, runtime)) ?? {
            value: context.value + 1,
          }
        );
      },
      id,
      retryPolicy: defaultRetryPolicy,
      version: "1.0.0",
    }),
  );

  return {
    buildResult: async (context) => ({ value: context.value }),
    contextSchema: z.object({ value: z.number().int() }).strict(),
    createContext: async (input) => ({ value: input.seed - 1 }),
    id: "fixture",
    inputSchema: z.object({ seed: z.number().int() }).strict(),
    outputSchema: z.object({ value: z.number().int() }).strict(),
    steps,
    version: "1.0.0",
  };
}

function createHarness(options: {
  checkpoints?: MemoryCheckpointStore;
  eventSink?: (event: PipelineEventV1) => Promise<void> | void;
  hash?: (request: PipelineRequestV1) => string;
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  traceSink?: (event: TraceEventV1) => Promise<void> | void;
} = {}) {
  const checkpoints = options.checkpoints ?? new MemoryCheckpointStore();
  const delays: number[] = [];
  const events: PipelineEventV1[] = [];
  const hashedRequests: PipelineRequestV1[] = [];
  const trace: TraceEventV1[] = [];
  const requestHasher: RequestHasher = {
    hash: async (request) => {
      hashedRequests.push(request);
      return options.hash?.(request) ?? HASH_A;
    },
  };
  const sleeper: Sleeper = {
    sleep: async (delayMs, signal) => {
      delays.push(delayMs);
      await options.sleep?.(delayMs, signal);
    },
  };
  const runner = new PipelineRunner({
    checkpointStore: checkpoints,
    clock: { now: () => new Date("2026-07-15T12:00:00.000Z") },
    pipelineEventSink: {
      emit: async (event) => {
        await options.eventSink?.(event);
        events.push(event);
      },
    },
    requestHasher,
    sleeper,
    traceSink: {
      emit: async (event) => {
        await options.traceSink?.(event);
        trace.push(event);
      },
    },
  });

  return { checkpoints, delays, events, hashedRequests, runner, trace };
}

function run(
  runner: PipelineRunner,
  definition: FixtureDefinition,
  services: FixtureServices,
  signal = new AbortController().signal,
  input: unknown = { seed: 1 },
) {
  return runner.run({ definition, input, services, signal, taskId: TASK_ID });
}

function checkpoint(overrides: Partial<PipelineCheckpointV1> = {}): PipelineCheckpointV1 {
  return {
    completed_stage: "generate_content",
    context: { value: 2 },
    external_task_refs: {},
    next_stage: "determine_title",
    pipeline_id: "fixture",
    pipeline_version: "1.0.0",
    request_sha256: HASH_A,
    schema_version: 1,
    task_id: TASK_ID,
    updated_at: "2026-07-15T12:00:00.000Z",
    ...overrides,
  };
}

function encodeRepeatedly(value: string, depth: number): string {
  let encoded = value;
  for (let index = 0; index < depth; index += 1) {
    encoded = JSON.stringify(encoded);
  }
  return encoded;
}

describe("PipelineRunner recovery lifecycle", () => {
  it("maps a pre-aborted signal to a sanitized cancellation", async () => {
    const controller = new CancellationController();
    const services = createServices();
    const { runner } = createHarness();
    controller.cancel();

    await expect(run(runner, createDefinition(), services, controller.signal)).rejects.toEqual({
      code: "TASK_CANCELLED",
      message: "Pipeline execution cancelled",
      retryable: false,
    });
    expect(services.calls).toEqual([]);
  });

  it("checkpoints only parsed successful contexts and maps in-flight cancellation", async () => {
    const controller = new CancellationController();
    const services = createServices();
    const definition = createDefinition((stage, _attempt, context, _services, signal) => {
      if (stage === "determine_title") {
        controller.cancel();
        signal.throwIfAborted();
      }
      return { value: context.value + 1 };
    });
    const { checkpoints, runner } = createHarness();

    await expect(run(runner, definition, services, controller.signal)).rejects.toMatchObject({
      code: "TASK_CANCELLED",
      retryable: false,
    });
    expect(await checkpoints.load(TASK_ID)).toMatchObject({
      completed_stage: "generate_content",
      context: { value: 2 },
      external_task_refs: {},
      next_stage: "determine_title",
      pipeline_id: definition.id,
      pipeline_version: definition.version,
      request_sha256: HASH_A,
      schema_version: 1,
    });
    expect(checkpoints.saves).toHaveLength(2);
  });

  it("resumes at next_stage without input and preserves external task references", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(
      TASK_ID,
      checkpoint({ external_task_refs: { provider_job: "job-17" } }),
    );
    const services = createServices();
    const { events, hashedRequests, runner } = createHarness({ checkpoints });

    const result = await runner.resume({
      definition: createDefinition(),
      services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(services.calls).toEqual([
      "determine_title",
      "plan_visuals",
      "initialize_storyboard",
      "prepare_production",
      "produce_assets",
      "post_production",
      "finalize",
    ]);
    expect(result.completed_stages).toEqual(pipelineStages);
    expect(events[0]?.type).toBe("pipeline.resumed");
    expect(hashedRequests).toEqual([]);
    expect(checkpoints.saves).not.toHaveLength(0);
    for (const saved of checkpoints.saves) {
      expect(saved.external_task_refs).toEqual({ provider_job: "job-17" });
      expect(Object.isFrozen(saved.external_task_refs)).toBe(true);
    }
  });

  it("resumes from a definition-owned alternate lifecycle order", async () => {
    const definition = createDefinition();
    const steps = [
      definition.steps[0]!,
      definition.steps[2]!,
      definition.steps[1]!,
      ...definition.steps.slice(3),
    ];
    const alternateDefinition = { ...definition, steps };
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, checkpoint({
      completed_stage: "determine_title",
      context: { value: 2 },
      next_stage: "generate_content",
    }));
    const services = createServices();
    const { runner } = createHarness({ checkpoints });

    const result = await runner.resume({
      definition: alternateDefinition,
      services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(services.calls).toEqual([
      "generate_content",
      "plan_visuals",
      "initialize_storyboard",
      "prepare_production",
      "produce_assets",
      "post_production",
      "finalize",
    ]);
    expect(result.completed_stages).toEqual(steps.map(({ id }) => id));
  });

  it("persists an external reference before registration resolves", async () => {
    let observed: PipelineCheckpointV1 | undefined;
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage !== "produce_assets") return { value: context.value + 1 };
      expect(runtime.externalTaskRef("frame.0.image")).toBeUndefined();
      await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
      observed = await checkpoints.load(TASK_ID);
      expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());

    expect(observed).toMatchObject({
      completed_stage: "prepare_production",
      next_stage: "produce_assets",
      external_task_refs: { "frame.0.image": "job_fixture_01" },
    });
  });

  it("projects every resumed stage and external-reference checkpoint from one immutable source context", async () => {
    const sourceContext = {
      legacy_input: { schema_version: 1, selection: "provider-without-profile" },
      value: 2,
    };
    const before = structuredClone(sourceContext);
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, checkpoint({ context: sourceContext }));
    const { runner } = createHarness({ checkpoints });
    const base = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "determine_title") {
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
      }
      return { value: context.value + 1 };
    });
    const definition = {
      ...base,
      contextSchema: {
        parse(value: unknown) {
          if (
            value !== null && typeof value === "object" &&
            "value" in value
          ) {
            return { value: z.number().int().parse(value.value) };
          }
          return base.contextSchema.parse(value);
        },
      },
      projectCheckpointContext(
        context: JsonObject,
        source: JsonObject | undefined,
      ) {
        if (
          source === undefined || !("legacy_input" in source)
        ) {
          return context;
        }
        return { ...context, legacy_input: source.legacy_input };
      },
    };

    await runner.resume({
      definition,
      services: createServices(),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(checkpoints.saves.length).toBeGreaterThan(1);
    expect(checkpoints.saves.some(({ external_task_refs }) =>
      external_task_refs["frame.0.image"] === "job_fixture_01"
    )).toBe(true);
    for (const saved of checkpoints.saves) {
      expect(saved.context.legacy_input).toEqual(sourceContext.legacy_input);
    }
    expect(sourceContext).toEqual(before);
    expect(Object.isFrozen(sourceContext)).toBe(false);
  });

  it("fails closed when checkpoint context projection rejects", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, checkpoint());
    const { runner } = createHarness({ checkpoints });
    const definition = {
      ...createDefinition(),
      projectCheckpointContext() {
        throw new Error("Invalid recovered checkpoint projection");
      },
    };

    await expect(runner.resume({
      definition,
      services: createServices(),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).rejects.toThrow("Invalid recovered checkpoint projection");
    expect(checkpoints.saves).toEqual([]);
  });

  it("replays completed units across stage retries without publishing backwards progress", async () => {
    const { events, runner, delays } = createHarness();
    const definition = createDefinition(async (stage, attempt, context, _services, _signal, runtime) => {
      if (stage === "produce_assets") {
        const completed = attempt === 1 ? 6 : attempt === 2 ? 2 : 18;
        for (let unit = 1; unit <= completed; unit++) {
          await runtime.emitProgress(unit / 18, `attempt ${attempt}, unit ${unit}`);
        }
        if (attempt < 3) throw {code:"PROVIDER_RATE_LIMITED", retryable:true, message:"Rate limited"};
      }
      return {value: context.value + 1};
    });

    await run(runner, definition, createServices());

    expect(delays).toHaveLength(2);
    expect(events.filter(event => event.type === "stage.progress")).toMatchObject(
      Array.from({length:18}, (_, i) => ({progress:(i+1)/18,detail:`attempt ${i<6?1:3}, unit ${i+1}`})),
    );
  });

  it("rejects decreasing progress within a retry even below the previously published progress", async () => {
    const { events, runner } = createHarness();
    let replayedProgress = false;
    const definition = createDefinition(async (stage, attempt, context, _services, _signal, runtime) => {
      if (stage === "produce_assets") {
        if (attempt === 1) {
          await runtime.emitProgress(0.6);
          throw transientError;
        }
        await runtime.emitProgress(0.2);
        replayedProgress = true;
        await runtime.emitProgress(0.1);
      }
      return {value: context.value + 1};
    });
    await expect(run(runner, definition, createServices())).rejects.toMatchObject({code:"WORKFLOW_FAILED",retryable:false});
    expect(replayedProgress).toBe(true);
    expect(events.filter(event => event.type === "stage.progress")).toMatchObject([{progress:0.6}]);
  });

  it("rejects a regressing stage progress update without emitting it", async () => {
    const { events, runner } = createHarness();
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.emitProgress(0.4, "first progress");
        await runtime.emitProgress(0.3, "regressing progress");
      }
      return { value: context.value + 1 };
    });

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
      retryable: false,
    });
    expect(events.filter((event) => event.type === "stage.progress")).toMatchObject([
      { detail: "first progress", progress: 0.4, stage: "setup_environment" },
    ]);
  });

  it("serializes concurrent external reference registrations in invocation order", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await Promise.all([
          runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01"),
          runtime.registerExternalTaskRef("frame.0.video", "job_fixture_02"),
        ]);
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());

    expect(
      checkpoints.saves
        .filter(
          (saved) =>
            saved.completed_stage === null && saved.next_stage === "setup_environment",
        )
        .map(({ external_task_refs }) => external_task_refs),
    ).toEqual([
      { "frame.0.image": "job_fixture_01" },
      { "frame.0.image": "job_fixture_01", "frame.0.video": "job_fixture_02" },
    ]);
  });

  it("treats identical external reference registration as idempotent", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());

    expect(
      checkpoints.saves.filter(
        (saved) => saved.completed_stage === null && saved.next_stage === "setup_environment",
      ),
    ).toHaveLength(1);
  });

  it("rejects conflicting external reference registration without overwriting the original", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        await expect(
          runtime.registerExternalTaskRef("frame.0.image", "job_fixture_02"),
        ).rejects.toMatchObject({ code: "WORKFLOW_FAILED", retryable: false });
        expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());

    expect(checkpoints.saves[0]?.external_task_refs).toEqual({ "frame.0.image": "job_fixture_01" });
  });

  it("validates bounded external reference keys and values", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.registerExternalTaskRef("a".repeat(128), "a".repeat(256));
        for (const [key, value] of [
          ["Frame.0.image", "job_fixture_01"],
          ["a".repeat(129), "job_fixture_01"],
          ["frame.0.image", ""],
          ["frame.0.video", "job fixture 02"],
          ["frame.0.audio", "a".repeat(257)],
        ] as const) {
          await expect(runtime.registerExternalTaskRef(key, value)).rejects.toMatchObject({
            code: "WORKFLOW_FAILED",
            retryable: false,
          });
        }
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());

    expect(checkpoints.saves[0]?.external_task_refs).toEqual({ ["a".repeat(128)]: "a".repeat(256) });
  });

  it("maps active-stage checkpoint save failure to STORAGE_FAILED", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.failSave = true;
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
      }
      return { value: context.value + 1 };
    });

    await expect(run(runner, definition, createServices())).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Failed to save pipeline checkpoint",
      retryable: false,
    });
  });

  it("waits for a concurrent identical external reference registration to become durable", async () => {
    const firstSaveEntered = deferred();
    const releaseFirstSave = deferred();
    const checkpoints = new MemoryCheckpointStore();
    let blockFirstSave = true;
    checkpoints.onSave = async (saved) => {
      if (
        blockFirstSave &&
        saved.completed_stage === null &&
        saved.next_stage === "setup_environment" &&
        saved.external_task_refs["frame.0.image"] === "job_fixture_01"
      ) {
        blockFirstSave = false;
        firstSaveEntered.resolve();
        await releaseFirstSave.promise;
      }
    };
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        const firstRegistration = runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        await firstSaveEntered.promise;
        const secondRegistration = runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        let secondRegistrationSettled = false;
        void secondRegistration.then(() => {
          secondRegistrationSettled = true;
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(secondRegistrationSettled).toBe(false);
        releaseFirstSave.resolve();
        await Promise.all([firstRegistration, secondRegistration]);
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());
  });

  it("retries a failed external reference publication before treating it as idempotent", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.failSave = true;
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await expect(
          runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01"),
        ).rejects.toMatchObject({ code: "STORAGE_FAILED", retryable: false });
        checkpoints.failSave = false;
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        expect(await checkpoints.load(TASK_ID)).toMatchObject({
          completed_stage: null,
          external_task_refs: { "frame.0.image": "job_fixture_01" },
          next_stage: "setup_environment",
        });
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());
  });

  it("blocks the stage boundary after an unawaited registration save failure", async () => {
    const checkpoints = new MemoryCheckpointStore();
    let failRegistrationSave = true;
    checkpoints.onSave = (saved) => {
      if (
        failRegistrationSave &&
        saved.completed_stage === null &&
        saved.next_stage === "setup_environment" &&
        saved.external_task_refs["frame.0.image"] === "job_fixture_01"
      ) {
        failRegistrationSave = false;
        throw new Error("database password=do-not-leak");
      }
    };
    const { events, runner } = createHarness({ checkpoints });
    const definition = createDefinition((stage, _attempt, context, _services, _signal, runtime) => {
      if (stage === "setup_environment") {
        void runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01").catch(() => undefined);
      }
      return { value: context.value + 1 };
    });

    await expect(run(runner, definition, createServices())).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Failed to save pipeline checkpoint",
      retryable: false,
    });
    expect(events).not.toContainEqual(
      expect.objectContaining({ stage: "setup_environment", type: "stage.completed" }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ stage: "generate_content", type: "stage.started" }),
    );
  });

  it("does not clean up after an unawaited final-stage registration save failure", async () => {
    const checkpoints = new MemoryCheckpointStore();
    let failRegistrationSave = true;
    checkpoints.onSave = (saved) => {
      if (
        failRegistrationSave &&
        saved.completed_stage === "post_production" &&
        saved.next_stage === "finalize" &&
        saved.external_task_refs["frame.0.image"] === "job_fixture_01"
      ) {
        failRegistrationSave = false;
        throw new Error("database password=do-not-leak");
      }
    };
    const { events, runner } = createHarness({ checkpoints });
    const definition = createDefinition((stage, _attempt, context, _services, _signal, runtime) => {
      if (stage === "finalize") {
        void runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01").catch(() => undefined);
      }
      return { value: context.value + 1 };
    });

    await expect(run(runner, definition, createServices())).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Failed to save pipeline checkpoint",
      retryable: false,
    });
    expect(checkpoints.removeCalls).toBe(0);
    expect(events.map(({ type }) => type)).not.toContain("pipeline.completed");
  });

  it("rejects deferred progress after a completed pipeline without emitting it", async () => {
    let emitLateProgress: (() => Promise<void>) | undefined;
    const { events, runner } = createHarness();
    const definition = createDefinition((stage, _attempt, context, _services, _signal, runtime) => {
      if (stage === "setup_environment") {
        emitLateProgress = () => runtime.emitProgress(0.5, "too late");
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());
    if (emitLateProgress === undefined) {
      throw new Error("Expected step to capture deferred progress");
    }
    const eventCount = events.length;
    await expect(emitLateProgress()).rejects.toThrow("active stage");
    expect(events).toHaveLength(eventCount);
  });

  it("rejects deferred registration after cleanup without creating another checkpoint", async () => {
    let registerLateReference: (() => Promise<void>) | undefined;
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition((stage, _attempt, context, _services, _signal, runtime) => {
      if (stage === "setup_environment") {
        registerLateReference = () => runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());
    if (registerLateReference === undefined) {
      throw new Error("Expected step to capture deferred registration");
    }
    const saveCount = checkpoints.saves.length;
    await expect(registerLateReference()).rejects.toThrow("active stage");
    expect(checkpoints.saves).toHaveLength(saveCount);
    expect(await checkpoints.load(TASK_ID)).toBeUndefined();
  });

  it("looks up durable external references after resume", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(
      TASK_ID,
      checkpoint({ external_task_refs: { "frame.0.image": "job_fixture_01" } }),
    );
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "determine_title") {
        expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
        await runtime.registerExternalTaskRef("frame.0.video", "job_fixture_02");
      }
      return { value: context.value + 1 };
    });

    await runner.resume({
      definition,
      services: createServices(),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(checkpoints.saves[0]).toMatchObject({
      completed_stage: "generate_content",
      next_stage: "determine_title",
      external_task_refs: {
        "frame.0.image": "job_fixture_01",
        "frame.0.video": "job_fixture_02",
      },
    });
  });

  it("does not expose a mutable external reference map", async () => {
    let observed: PipelineCheckpointV1 | undefined;
    const checkpoints = new MemoryCheckpointStore();
    const { runner } = createHarness({ checkpoints });
    const definition = createDefinition(async (
      stage,
      _attempt,
      context,
      _services,
      _signal,
      runtime,
    ) => {
      if (stage === "setup_environment") {
        await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
        observed = await checkpoints.load(TASK_ID);
        expect(Object.isFrozen(observed?.external_task_refs)).toBe(true);
        expect(() => {
          (observed?.external_task_refs as Record<string, string>)["frame.0.image"] = "job_fixture_02";
        }).toThrow();
        expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, createServices());
  });

  it("hashes the parsed full request on run and rejects an invalid hash implementation", async () => {
    const services = createServices();
    const harness = createHarness();

    await run(harness.runner, createDefinition(), services);
    expect(harness.hashedRequests).toEqual([
      {
        input: { seed: 1 },
        pipeline_id: "fixture",
        pipeline_version: "1.0.0",
        schema_version: 1,
      },
    ]);

    const invalid = createHarness({ hash: () => "A".repeat(64) });
    await expect(run(invalid.runner, createDefinition(), createServices())).rejects.toThrow(
      "lowercase SHA-256",
    );
  });

  it("recomputes and compares the request hash when resume input is provided", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, checkpoint());
    const { runner } = createHarness({
      checkpoints,
      hash: (request) => (request.input.seed === 1 ? HASH_A : HASH_B),
    });

    await expect(
      runner.resume({
        definition: createDefinition(),
        input: { seed: 2 },
        services: createServices(),
        signal: new AbortController().signal,
        taskId: TASK_ID,
      }),
    ).rejects.toThrow("request hash");
  });

  it.each([
    ["task", checkpoint({ task_id: "task_other" })],
    ["pipeline", checkpoint({ pipeline_id: "other" })],
    ["version", checkpoint({ pipeline_version: "2.0.0" })],
  ])("rejects a checkpoint with mismatched %s identity", async (_kind, savedCheckpoint) => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, savedCheckpoint);
    const { runner } = createHarness({ checkpoints });

    await expect(
      runner.resume({
        definition: createDefinition(),
        services: createServices(),
        signal: new AbortController().signal,
        taskId: TASK_ID,
      }),
    ).rejects.toThrow("checkpoint");
  });

  it("maps checkpoint load failure without invoking event or trace sinks", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.failLoad = true;
    const { events, runner, trace } = createHarness({ checkpoints });

    await expect(
      runner.resume({
        definition: createDefinition(),
        services: createServices(),
        signal: new AbortController().signal,
        taskId: TASK_ID,
      }),
    ).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Failed to load pipeline checkpoint",
      retryable: false,
    });
    expect(events).toEqual([]);
    expect(trace).toEqual([]);
  });

  it.each([
    checkpoint({ completed_stage: "setup_environment", next_stage: "determine_title" }),
    checkpoint({ completed_stage: null, next_stage: "generate_content" }),
  ])("rejects an invalid checkpoint stage transition before executing", async (saved) => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, saved);
    const services = createServices();
    const { runner } = createHarness({ checkpoints });

    await expect(
      runner.resume({
        definition: createDefinition(),
        services,
        signal: new AbortController().signal,
        taskId: TASK_ID,
      }),
    ).rejects.toThrow("stage transition");
    expect(services.calls).toEqual([]);
  });

  it("rejects invalid checkpoint context before executing", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.values.set(TASK_ID, checkpoint({ context: { value: "invalid" } }));
    const services = createServices();
    const { runner } = createHarness({ checkpoints });

    await expect(
      runner.resume({
        definition: createDefinition(),
        services,
        signal: new AbortController().signal,
        taskId: TASK_ID,
      }),
    ).rejects.toThrow();
    expect(services.calls).toEqual([]);
  });

  it.each([
    ["AUTH_FAILED", true],
    ["INPUT_INVALID", true],
  ] as const)("never retries %s errors", async (code, retryable) => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const error: OnePixErrorRecord = { code, message: "not retryable", retryable };
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        throw error;
      }
      return { value: 0 };
    });

    await expect(run(runner, definition, services)).rejects.toMatchObject({ code });
    expect(services.attempts.setup_environment).toBe(1);
    expect(delays).toEqual([]);
  });

  it("uses deterministic exponential delays and succeeds on the third total attempt", async () => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const definition = createDefinition((stage, attempt, context) => {
      if (stage === "setup_environment" && attempt < 3) {
        throw transientError;
      }
      return { value: context.value + 1 };
    });

    await run(runner, definition, services);
    expect(services.attempts.setup_environment).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it("stops retryable transient errors after three total attempts", async () => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        throw transientError;
      }
      return { value: 0 };
    });

    await expect(run(runner, definition, services)).rejects.toEqual(transientError);
    expect(services.attempts.setup_environment).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it.each([
    ["AUTH_FAILED", true],
    ["INPUT_INVALID", true],
    ["PROVIDER_TRANSIENT", false],
    ["TASK_CANCELLED", true],
    ["TASK_INTERRUPTED", true],
  ] as const)("does not let a step policy retry guarded %s errors", async (code, retryable) => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const guardedError: OnePixErrorRecord = { code, message: "guarded failure", retryable };
    const definition = createDefinition((stage, attempt, context) => {
      if (stage === "setup_environment" && attempt === 1) {
        throw guardedError;
      }
      return { value: context.value + 1 };
    });
    const steps = definition.steps.map((step) => ({
      ...step,
      retryPolicy: { decide: () => ({ delay_ms: 1, retry: true as const }) },
    }));

    await expect(run(runner, { ...definition, steps }, services)).rejects.toMatchObject({ code });
    expect(services.attempts.setup_environment).toBe(1);
    expect(delays).toEqual([]);
  });

  it("enforces three total attempts even when the step policy always retries", async () => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const definition = createDefinition((stage, attempt, context) => {
      if (stage === "setup_environment" && attempt <= 3) {
        throw transientError;
      }
      return { value: context.value + 1 };
    });
    const steps = definition.steps.map((step) => ({
      ...step,
      retryPolicy: { decide: () => ({ delay_ms: 1, retry: true as const }) },
    }));

    await expect(run(runner, { ...definition, steps }, services)).rejects.toEqual(transientError);
    expect(services.attempts.setup_environment).toBe(3);
    expect(delays).toEqual([1, 1]);
  });

  it("passes one signal through steps and backoff and does not call again after cancellation", async () => {
    const controller = new CancellationController();
    const services = createServices();
    const sleepSignals: AbortSignal[] = [];
    const { runner } = createHarness({
      sleep: async (_delayMs, signal) => {
        sleepSignals.push(signal);
        controller.cancel();
        signal.throwIfAborted();
      },
    });
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        throw transientError;
      }
      return { value: 0 };
    });

    await expect(run(runner, definition, services, controller.signal)).rejects.toMatchObject({
      code: "TASK_CANCELLED",
    });
    expect(services.attempts.setup_environment).toBe(1);
    expect(services.signals).toEqual([controller.signal]);
    expect(sleepSignals).toEqual([controller.signal]);
  });

  it("cancels immediately after an ordinary checkpoint save without starting the next stage", async () => {
    const controller = new CancellationController();
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.onSave = (saved) => {
      if (saved.completed_stage === "setup_environment") {
        controller.cancel();
      }
    };
    const { events, runner } = createHarness({ checkpoints });

    await expect(
      run(runner, createDefinition(), createServices(), controller.signal),
    ).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(events).not.toContainEqual(
      expect.objectContaining({ stage: "generate_content", type: "stage.started" }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ stage: "setup_environment", type: "stage.completed" }),
    );
    expect(await checkpoints.load(TASK_ID)).toMatchObject({
      completed_stage: "setup_environment",
      next_stage: "generate_content",
    });
  });

  it("cancels after the final checkpoint without building or committing completed", async () => {
    const controller = new CancellationController();
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.onSave = (saved) => {
      if (saved.completed_stage === "finalize") {
        controller.cancel();
      }
    };
    let buildCalls = 0;
    const definition: FixtureDefinition = {
      ...createDefinition(),
      buildResult: async (context) => {
        buildCalls += 1;
        return { value: context.value };
      },
    };
    const { events, runner } = createHarness({ checkpoints });

    await expect(
      run(runner, definition, createServices(), controller.signal),
    ).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(buildCalls).toBe(0);
    expect(events.map(({ type }) => type)).not.toContain("pipeline.completed");
    expect(events).not.toContainEqual(
      expect.objectContaining({ stage: "finalize", type: "stage.completed" }),
    );
    expect(await checkpoints.load(TASK_ID)).toMatchObject({
      completed_stage: "finalize",
      next_stage: null,
    });
  });

  it("cancels when buildResult aborts before the terminal commit", async () => {
    const controller = new CancellationController();
    const checkpoints = new MemoryCheckpointStore();
    const definition: FixtureDefinition = {
      ...createDefinition(),
      buildResult: async (context) => {
        controller.cancel();
        return { value: context.value };
      },
    };
    const { events, runner } = createHarness({ checkpoints });

    await expect(
      run(runner, definition, createServices(), controller.signal),
    ).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(events.map(({ type }) => type)).not.toContain("pipeline.completed");
    expect(await checkpoints.load(TASK_ID)).toMatchObject({
      completed_stage: "finalize",
      next_stage: null,
    });
  });

  it("does not checkpoint a failed stage", async () => {
    const services = createServices();
    const { checkpoints, runner } = createHarness();
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        throw { ...transientError, retryable: false };
      }
      return { value: 0 };
    });

    await expect(run(runner, definition, services)).rejects.toMatchObject({
      code: "PROVIDER_TRANSIENT",
    });
    expect(checkpoints.saves).toEqual([]);
  });

  it("does not checkpoint a context that fails schema parsing", async () => {
    const services = createServices();
    const { checkpoints, runner } = createHarness();
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        return { value: "invalid" } as unknown as FixtureContext;
      }
      return { value: 0 };
    });

    await expect(run(runner, definition, services)).rejects.toThrow();
    expect(checkpoints.saves).toEqual([]);
  });

  it("rejects an invalid per-step retry decision before sleeping", async () => {
    const services = createServices();
    const { delays, runner } = createHarness();
    const definition = createDefinition((stage) => {
      if (stage === "setup_environment") {
        throw transientError;
      }
      return { value: 0 };
    });
    const steps = [...definition.steps];
    steps[0] = {
      ...steps[0]!,
      retryPolicy: { decide: () => ({ delay_ms: -1, retry: true }) },
    };

    await expect(run(runner, { ...definition, steps }, services)).rejects.toThrow();
    expect(services.attempts.setup_environment).toBe(1);
    expect(delays).toEqual([]);
  });

  it("maps checkpoint save failures to sanitized STORAGE_FAILED", async () => {
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.failSave = true;
    const { events, runner, trace } = createHarness({ checkpoints });

    await expect(run(runner, createDefinition(), createServices())).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Failed to save pipeline checkpoint",
      retryable: false,
    });
    expect(JSON.stringify({ events, trace })).not.toContain("do-not-leak");
  });

  it("commits terminal trace then event before checkpoint cleanup", async () => {
    const order: string[] = [];
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.onRemove = () => void order.push("remove");
    const { runner } = createHarness({
      checkpoints,
      eventSink: (event) => {
        if (event.type === "pipeline.completed") {
          order.push("event:pipeline.completed");
        }
      },
      traceSink: (event) => {
        if (event.name === "pipeline.completed") {
          order.push("trace:pipeline.completed");
        }
      },
    });

    await run(runner, createDefinition(), createServices());
    expect(order).toEqual(["trace:pipeline.completed", "event:pipeline.completed", "remove"]);
    expect(await checkpoints.load(TASK_ID)).toBeUndefined();
  });

  it.each([
    ["failed", "PROVIDER_REJECTED"],
    ["cancelled", "TASK_CANCELLED"],
  ] as const)("commits %s terminal trace before its authoritative event", async (kind, code) => {
    const order: string[] = [];
    const controller = new CancellationController();
    const definition = createDefinition((stage, _attempt, context, _services, signal) => {
      if (stage === "setup_environment") {
        if (kind === "cancelled") {
          controller.cancel();
          signal.throwIfAborted();
        }
        throw {
          code: "PROVIDER_REJECTED",
          message: "provider rejected",
          retryable: false,
        } satisfies OnePixErrorRecord;
      }
      return { value: context.value + 1 };
    });
    const terminalName = `pipeline.${kind}`;
    const { runner } = createHarness({
      eventSink: (event) => {
        if (event.type === terminalName) {
          order.push(`event:${event.type}`);
        }
      },
      traceSink: (event) => {
        if (event.name === terminalName) {
          order.push(`trace:${event.name}`);
        }
      },
    });

    await expect(
      run(runner, definition, createServices(), controller.signal),
    ).rejects.toMatchObject({ code });
    expect(order).toEqual([`trace:${terminalName}`, `event:${terminalName}`]);
  });

  it.each([
    ["one-time", 1],
    ["persistent", Number.POSITIVE_INFINITY],
  ])("does not recursively report a %s terminal event delivery failure", async (_case, failures) => {
    const checkpoints = new MemoryCheckpointStore();
    const terminalAttempts: PipelineEventV1[] = [];
    let remainingFailures = failures;
    const { events, runner } = createHarness({
      checkpoints,
      eventSink: (event) => {
        if (
          event.type === "pipeline.completed" ||
          event.type === "pipeline.failed" ||
          event.type === "pipeline.cancelled"
        ) {
          terminalAttempts.push(event);
          if (remainingFailures > 0) {
            remainingFailures -= 1;
            throw new Error("event password=delivery-secret");
          }
        }
      },
    });

    const failure = await run(runner, createDefinition(), createServices()).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: "Pipeline event delivery failed" });
    expect(String(failure)).not.toContain("delivery-secret");
    expect(terminalAttempts.map(({ type }) => type)).toEqual(["pipeline.completed"]);
    expect(terminalAttempts[0]?.sequence).toBe(events.length);
    expect(checkpoints.removeCalls).toBe(0);
    expect(await checkpoints.load(TASK_ID)).toMatchObject({
      completed_stage: "finalize",
      next_stage: null,
    });
  });

  it("does not publish an authoritative terminal event when terminal trace delivery fails", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const terminalEventAttempts: PipelineEventV1[] = [];
    const terminalTraceAttempts: TraceEventV1[] = [];
    const { runner } = createHarness({
      checkpoints,
      eventSink: (event) => {
        if (event.type.startsWith("pipeline.") && event.type !== "pipeline.started") {
          terminalEventAttempts.push(event);
        }
      },
      traceSink: (event) => {
        if (event.name === "pipeline.completed") {
          terminalTraceAttempts.push(event);
          throw new Error("trace api_key=delivery-secret");
        }
      },
    });

    const failure = await run(runner, createDefinition(), createServices()).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: "Trace delivery failed" });
    expect(String(failure)).not.toContain("delivery-secret");
    expect(terminalTraceAttempts).toHaveLength(1);
    expect(terminalEventAttempts).toEqual([]);
    expect(checkpoints.removeCalls).toBe(0);
    expect(await checkpoints.load(TASK_ID)).toMatchObject({ completed_stage: "finalize" });
  });

  it("does not convert a nonterminal sink failure into a workflow terminal", async () => {
    const checkpoints = new MemoryCheckpointStore();
    const { events, runner } = createHarness({
      checkpoints,
      traceSink: (event) => {
        if (event.name === "stage.attempt.started") {
          throw new Error("trace token=nonterminal-secret");
        }
      },
    });

    const failure = await run(runner, createDefinition(), createServices()).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: "Trace delivery failed" });
    expect(String(failure)).not.toContain("nonterminal-secret");
    expect(events.map(({ type }) => type)).not.toContain("pipeline.failed");
    expect(events.map(({ type }) => type)).not.toContain("pipeline.cancelled");
    expect(checkpoints.saves).toEqual([]);
  });

  it("serializes concurrent trace appends in invocation order", async () => {
    const firstEntered = deferred();
    const releaseFirst = deferred();
    const attempts: TraceEventV1[] = [];
    const writer = new TraceWriter(
      { now: () => new Date("2026-07-15T12:00:00.000Z") },
      {
        emit: async (event) => {
          attempts.push(event);
          if (attempts.length === 1) {
            firstEntered.resolve();
            await releaseFirst.promise;
          }
        },
      },
    );

    const first = writer.append("first", {});
    await firstEntered.promise;
    const second = writer.append("second", {});
    await Promise.resolve();
    const attemptsBeforeRelease = attempts.length;
    releaseFirst.resolve();
    await Promise.all([first, second]);

    expect(attemptsBeforeRelease).toBe(1);
    expect(attempts.map(({ name }) => name)).toEqual(["first", "second"]);
    expect(attempts.map(({ sequence }) => sequence)).toEqual([0, 1]);
  });

  it("continues a queued trace append with the unconsumed sequence after rejection", async () => {
    const firstEntered = deferred();
    const rejectFirst = deferred();
    const attempts: TraceEventV1[] = [];
    const accepted: TraceEventV1[] = [];
    const writer = new TraceWriter(
      { now: () => new Date("2026-07-15T12:00:00.000Z") },
      {
        emit: async (event) => {
          attempts.push(event);
          if (attempts.length === 1) {
            firstEntered.resolve();
            await rejectFirst.promise;
          }
          accepted.push(event);
        },
      },
    );

    const firstResult = writer.append("first", {}).catch((error: unknown) => error);
    await firstEntered.promise;
    const second = writer.append("second", {});
    await Promise.resolve();
    const attemptsBeforeReject = attempts.length;
    rejectFirst.reject(new Error("trace password=sequence-secret"));
    const failure = await firstResult;
    await second;

    expect(failure).toMatchObject({ message: "Trace delivery failed" });
    expect(attemptsBeforeReject).toBe(1);
    expect(attempts.map(({ sequence }) => sequence)).toEqual([0, 0]);
    expect(accepted.map(({ name, sequence }) => ({ name, sequence }))).toEqual([
      { name: "second", sequence: 0 },
    ]);
  });

  it("serializes concurrent progress events in invocation order", async () => {
    const firstEntered = deferred();
    const releaseFirst = deferred();
    const progressAttempts: PipelineEventV1[] = [];
    let runtime: PipelineRuntime | undefined;
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        if (runtime === undefined) {
          throw new Error("runtime not initialized");
        }
        await Promise.all([
          runtime.emitProgress(0.1, "first concurrent progress"),
          runtime.emitProgress(0.2, "second concurrent progress"),
        ]);
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner } = createHarness({
      eventSink: async (event) => {
        if (event.type === "stage.progress") {
          progressAttempts.push(event);
          if (progressAttempts.length === 1) {
            firstEntered.resolve();
            await releaseFirst.promise;
          }
        }
      },
    });

    const execution = run(runner, definition, createServices());
    await firstEntered.promise;
    await Promise.resolve();
    const attemptsBeforeRelease = progressAttempts.length;
    releaseFirst.resolve();
    await execution;

    expect(attemptsBeforeRelease).toBe(1);
    expect(progressAttempts.map(({ sequence }) => sequence)).toEqual([2, 3]);
    expect(
      progressAttempts.map((event) => event.type === "stage.progress" && event.detail),
    ).toEqual(["first concurrent progress", "second concurrent progress"]);
    expect(events.map(({ sequence }) => sequence)).toEqual(
      events.map((_event, index) => index),
    );
  });

  it("continues queued progress with the unconsumed sequence after sink rejection", async () => {
    const firstEntered = deferred();
    const rejectFirst = deferred();
    const progressAttempts: PipelineEventV1[] = [];
    let progressResults: PromiseSettledResult<void>[] = [];
    let runtime: PipelineRuntime | undefined;
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        if (runtime === undefined) {
          throw new Error("runtime not initialized");
        }
        progressResults = await Promise.allSettled([
          runtime.emitProgress(0.1, "rejected progress"),
          runtime.emitProgress(0.2, "accepted progress"),
        ]);
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner } = createHarness({
      eventSink: async (event) => {
        if (event.type === "stage.progress") {
          progressAttempts.push(event);
          if (progressAttempts.length === 1) {
            firstEntered.resolve();
            await rejectFirst.promise;
          }
        }
      },
    });

    const execution = run(runner, definition, createServices());
    await firstEntered.promise;
    await Promise.resolve();
    const attemptsBeforeReject = progressAttempts.length;
    rejectFirst.reject(new Error("event token=sequence-secret"));
    await execution;

    expect(attemptsBeforeReject).toBe(1);
    expect(progressAttempts.map(({ sequence }) => sequence)).toEqual([2, 2]);
    expect(progressResults.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
    expect(
      events
        .filter((event) => event.type === "stage.progress")
        .map((event) => event.detail),
    ).toEqual(["accepted progress"]);
    expect(events.map(({ sequence }) => sequence)).toEqual(
      events.map((_event, index) => index),
    );
  });

  it("returns completed and leaves the checkpoint when post-commit cleanup fails", async () => {
    const order: string[] = [];
    const checkpoints = new MemoryCheckpointStore();
    checkpoints.failRemove = true;
    checkpoints.onRemove = () => void order.push("remove");
    const { events, runner, trace } = createHarness({
      checkpoints,
      eventSink: (event) => {
        if (event.type === "pipeline.completed") {
          order.push("event:pipeline.completed");
        }
      },
      traceSink: (event) => {
        if (event.name === "pipeline.completed") {
          order.push("trace:pipeline.completed");
        }
      },
    });

    const result = await run(runner, createDefinition(), createServices());
    expect(result.status).toBe("completed");
    expect(order).toEqual(["trace:pipeline.completed", "event:pipeline.completed", "remove"]);
    expect(events.filter(({ type }) => type === "pipeline.completed")).toHaveLength(1);
    expect(events.filter(({ type }) => type === "pipeline.failed")).toHaveLength(0);
    expect(trace.filter(({ name }) => name === "pipeline.completed")).toHaveLength(1);
    expect(trace.filter(({ name }) => name === "pipeline.failed")).toHaveLength(0);
    expect(await checkpoints.load(TASK_ID)).toMatchObject({ completed_stage: "finalize" });
  });

  it("sanitizes recursively before appending schema-validated monotonic traces", async () => {
    const dirty = {
      api_key: "key-value",
      nested: {
        password: "password-value",
        safe: "https://example.test/resource?signature=signed-value",
        token: "token-value",
      },
      raw: "Authorization: Bearer bearer-value",
    };
    const sanitized = sanitizeJsonValue(dirty);
    expect(JSON.stringify(sanitized)).not.toMatch(
      /api_key|password|signature|signed-value|token-value|bearer-value/iu,
    );

    const dirtyTrace: TraceEventV1[] = [];
    const writer = new TraceWriter(
      { now: () => new Date("2026-07-15T12:00:00.000Z") },
      { emit: async (event) => void dirtyTrace.push(event) },
    );
    await writer.append("dirty.arguments", dirty);
    expect(dirtyTrace).toHaveLength(1);
    expect(traceEventSchema.parse(dirtyTrace[0])).toEqual(dirtyTrace[0]);
    expect(JSON.stringify(dirtyTrace)).not.toMatch(
      /api_key|password|signature|signed-value|token-value|bearer-value/iu,
    );

    const services = createServices();
    const { runner, trace } = createHarness();
    await run(runner, createDefinition(), services);

    expect(trace).not.toHaveLength(0);
    expect(trace.map(({ sequence }) => sequence)).toEqual(
      trace.map((_event, index) => index),
    );
    for (const event of trace) {
      expect(traceEventSchema.parse(event)).toEqual(event);
    }
  });

  it("redacts serialized credentials without flagging safe lookalikes", () => {
    const sanitized = sanitizeJsonValue({
      assignment: "password=password-secret; api_key: key-secret",
      authorization_assignment: "Authorization=Bearer authorization-secret",
      aws: "Authorization: AWS4-HMAC-SHA256 Credential=aws-secret, Signature=aws-signature",
      database: "DATABASE_PASSWORD=database-secret",
      openai: "OPENAI_API_KEY='sk-secret'",
      raw_model_response: "raw-response-secret",
      serialized: "{\"Authorization\":\"Bearer header-secret\"}",
      serialized_raw: "{\"raw_model_response\":\"full response\"}",
      signed: "https://example.test/value?safe=1&X-Amz-Signature=signed-query-secret",
    });
    const serialized = JSON.stringify(sanitized);

    expect(serialized).not.toMatch(
      /password-secret|key-secret|authorization-secret|aws-secret|aws-signature|database-secret|sk-secret|header-secret|raw-response-secret|full response|signed-query-secret/u,
    );
    expect(serialized).toContain("[REDACTED]");
    expect(sanitizeJsonValue(sanitized)).toEqual(sanitized);
    expect(
      sanitizeJsonValue({
        input_token_count: 17,
        model_response: "safe model response",
        phrases: ["Basic training", "bearer of the news"],
        prose: "The authorization: enabled flag is documented",
        provider_response: "safe provider response",
        secretary: "safe value",
      }),
    ).toEqual({
      input_token_count: 17,
      model_response: "safe model response",
      phrases: ["Basic training", "bearer of the news"],
      prose: "The authorization: enabled flag is documented",
      provider_response: "safe provider response",
      secretary: "safe value",
    });
  });

  it("fully consumes complex serialized and embedded raw response assignments", () => {
    const reviewerObject =
      "{\"raw_model_response\":{\"id\":\"x\",\"content\":\"full raw response\"}}";
    const reviewerEncoded =
      "{\"raw_model_response\":\"{\\\"content\\\":\\\"encoded full raw response\\\"}\"}";
    const embeddedObject =
      `before raw_model_response=${JSON.stringify({ content: "embedded object raw body", id: "x" })}; after`;
    const embeddedEncoded =
      `before raw_model_response=${JSON.stringify(JSON.stringify({
        content: "escaped \\\\ path and \"quote\" raw body",
      }))}; after`;
    const embeddedArray =
      `before raw_model_response=${JSON.stringify([
        { content: "array raw response" },
        "array tail raw response",
      ])}; after`;
    const malformed =
      "before raw_model_response={\"content\":\"malformed raw body\",\"nested\":[1,2}; after";
    const rawBodies = [
      "full raw response",
      "encoded full raw response",
      "embedded object raw body",
      "escaped \\\\ path and \"quote\" raw body",
      "array raw response",
      "array tail raw response",
      "malformed raw body",
    ];

    for (const input of [
      reviewerObject,
      reviewerEncoded,
      embeddedObject,
      embeddedEncoded,
      embeddedArray,
      malformed,
    ]) {
      const sanitized = String(sanitizeJsonValue(input));
      for (const rawBody of rawBodies) {
        expect(sanitized).not.toContain(rawBody);
      }
      expect(sanitizeJsonValue(sanitized)).toBe(sanitized);
    }

    expect(sanitizeJsonValue(reviewerObject)).toBe('{"redacted":"[REDACTED]"}');
    expect(sanitizeJsonValue(reviewerEncoded)).toBe('{"redacted":"[REDACTED]"}');
    expect(sanitizeJsonValue(embeddedObject)).toBe(
      "before raw_model_response=[REDACTED]; after",
    );
    expect(sanitizeJsonValue(embeddedEncoded)).toBe(
      'before raw_model_response="[REDACTED]"; after',
    );
    expect(sanitizeJsonValue(embeddedArray)).toBe(
      "before raw_model_response=[REDACTED]; after",
    );
    expect(sanitizeJsonValue(malformed)).toBe(
      "before raw_model_response=[REDACTED]; after",
    );

    const nestedEncodedJson = JSON.stringify(
      JSON.stringify({ raw_model_response: { content: "nested encoded raw body" } }),
    );
    const sanitizedNested = String(sanitizeJsonValue(nestedEncodedJson));
    expect(sanitizedNested).not.toContain("nested encoded raw body");
    expect(sanitizeJsonValue(sanitizedNested)).toBe(sanitizedNested);

    const safeJson =
      "{\"message\":\"safe response text\",\"items\":[{\"id\":\"x\"}],\"enabled\":true}";
    expect(sanitizeJsonValue(safeJson)).toBe(safeJson);
    expect(sanitizeJsonValue(sanitizeJsonValue(safeJson))).toBe(safeJson);
    expect(sanitizeJsonValue("\"Basic training\"")).toBe("\"Basic training\"");
    const safeAssignment =
      "before safe_response={\"content\":\"safe body\",\"items\":[1,2]}; after";
    expect(sanitizeJsonValue(safeAssignment)).toBe(safeAssignment);
  });

  it("consumes multiline structured assignments and preserves comma-dense safe tails", () => {
    const prettyObject = [
      "before raw_model_response={",
      '  "id": "x",',
      '  "content": "pretty object raw body",',
      '  "nested": { "content": "nested pretty object raw body" }',
      "}; after",
    ].join("\r\n");
    const prettyArray = [
      "before raw_model_response=[",
      '  { "content": "pretty array raw body" },',
      '  "pretty array tail raw body"',
      "]; after",
    ].join("\n");

    expect(sanitizeJsonValue(prettyObject)).toBe(
      "before raw_model_response=[REDACTED]; after",
    );
    expect(sanitizeJsonValue(prettyArray)).toBe(
      "before raw_model_response=[REDACTED]; after",
    );

    const safeTail = Array.from(
      { length: 1_000 },
      (_unused, index) => `safe_${index}=value_${index}`,
    ).join(", ");
    const commaDense = `raw_model_response=comma-dense raw body, ${safeTail}`;
    expect(sanitizeJsonValue(commaDense)).toBe(
      `raw_model_response=[REDACTED], ${safeTail}`,
    );
  });

  it("sanitizes chained assignments from each non-sensitive value start", () => {
    const nestedAuthorization = "safe=Authorization=Bearer nested-secret";
    const nestedRaw =
      'safe=raw_model_response={"content":"nested chained raw secret"}';
    const deepAuthorization =
      "safe=safe2=Authorization=Bearer deep-secret";

    expect(sanitizeJsonValue(nestedAuthorization)).toBe(
      "safe=Authorization=[REDACTED]",
    );
    expect(sanitizeJsonValue(nestedRaw)).toBe("safe=raw_model_response=[REDACTED]");
    expect(sanitizeJsonValue(deepAuthorization)).toBe(
      "safe=safe2=Authorization=[REDACTED]",
    );

    const safeChain = "safe=safe2=Basic training";
    expect(sanitizeJsonValue(safeChain)).toBe(safeChain);
    expect(sanitizeJsonValue(sanitizeJsonValue(safeChain))).toBe(safeChain);
  });

  it("uses a line separator crossed by whitespace as the assignment boundary", () => {
    const lfAuthorization =
      "prefix \t \nAuthorization: Custom opaque-line-secret";
    const crlfRawResponse =
      "prefix \t \r\nraw_model_response: opaque-line-raw";

    expect(sanitizeJsonValue(lfAuthorization)).toBe(
      "prefix \t \nAuthorization: [REDACTED]",
    );
    expect(sanitizeJsonValue(crlfRawResponse)).toBe(
      "prefix \t \r\nraw_model_response: [REDACTED]",
    );

    const prose = "The authorization: enabled flag is documented";
    expect(sanitizeJsonValue(prose)).toBe(prose);
  });

  it("preserves safe complete JSON text and removes all duplicate sensitive values", () => {
    const safeJsonInputs = [
      '  {\r\n    "message": "safe response",\r\n    "items": [1, 2]\r\n  }  ',
      '{"safe":"first","safe":"second","nested":{"id":"x"}}',
      '{"safe_integer":9007199254740993,"enabled":true}',
    ];

    for (const input of safeJsonInputs) {
      expect(sanitizeJsonValue(input)).toBe(input);
      expect(sanitizeJsonValue(sanitizeJsonValue(input))).toBe(input);
    }

    const duplicateSensitive = [
      "{",
      '  "raw_model_response": { "content": "first duplicate raw body" },',
      '  "raw_model_response": ["second duplicate raw body"],',
      '  "Authorization": "AWS4-HMAC-SHA256 first duplicate credential",',
      '  "Authorization": "Basic second duplicate credential",',
      '  "safe": "kept"',
      "}",
    ].join("\n");
    const sanitized = String(sanitizeJsonValue(duplicateSensitive));

    expect(JSON.parse(sanitized)).toEqual({ redacted: "[REDACTED]", safe: "kept" });
    expect(sanitized).not.toMatch(
      /first duplicate raw body|second duplicate raw body|first duplicate credential|second duplicate credential/u,
    );
    expect(sanitizeJsonValue(sanitized)).toBe(sanitized);
  });

  it("sanitizes every duplicate-collapsed JSON string value before parsing", () => {
    const duplicateAuthorization =
      '{"safe":"Authorization: Bearer duplicate-secret","safe":"kept"}';
    const duplicateRawAssignment =
      '{"safe":"before raw_model_response={\\"content\\":\\"duplicate raw body\\"}; after","safe":"kept"}';

    for (const [input, secret] of [
      [duplicateAuthorization, "duplicate-secret"],
      [duplicateRawAssignment, "duplicate raw body"],
    ] as const) {
      const sanitized = String(sanitizeJsonValue(input));
      expect(sanitized).not.toContain(secret);
      expect(JSON.parse(sanitized)).toEqual({ safe: "kept" });
      expect(sanitizeJsonValue(sanitized)).toBe(sanitized);
    }

    const safeDuplicate =
      ' { "safe": "Basic training", "safe": "kept", "note": "safe response" } ';
    expect(sanitizeJsonValue(safeDuplicate)).toBe(safeDuplicate);
    expect(sanitizeJsonValue(sanitizeJsonValue(safeDuplicate))).toBe(safeDuplicate);
  });

  it("sanitizes depth-13 encoded JSON strings in one budgeted traversal", () => {
    const depth = 13;
    const safeEncoded = encodeRepeatedly("safe encoded response", depth);
    const authorizationEncoded = encodeRepeatedly(
      "Authorization: Bearer encoded-depth-secret",
      depth,
    );
    const rawEncoded = encodeRepeatedly(
      'before raw_model_response={"content":"encoded-depth-raw-secret"}; after',
      depth,
    );

    expect(safeEncoded.length).toBeGreaterThan(16_000);
    expect(safeEncoded.length).toBeLessThan(64 * 1_024);
    expect(sanitizeJsonValue(safeEncoded)).toBe(safeEncoded);

    for (const [input, secret] of [
      [authorizationEncoded, "encoded-depth-secret"],
      [rawEncoded, "encoded-depth-raw-secret"],
    ] as const) {
      const sanitized = String(sanitizeJsonValue(input));
      expect(sanitized).not.toBe("[REDACTED]");
      expect(sanitized).not.toContain(secret);
      expect(sanitizeJsonValue(sanitized)).toBe(sanitized);
    }
  });

  it("fails closed when sanitizer string, depth, or node budgets are exceeded", () => {
    const maxStringLength = 64 * 1_024;
    const maxDepth = 32;
    const maxNodes = 20_000;
    const normalEventDetail = "x".repeat(1_024);
    expect(sanitizeJsonValue(normalEventDetail)).toBe(normalEventDetail);

    const oversizedString = "x".repeat(maxStringLength + 1);
    expect(sanitizeJsonValue(oversizedString) === "[REDACTED]").toBe(true);

    let overDepth: unknown = "deep raw body";
    for (let depth = 0; depth <= maxDepth; depth += 1) {
      overDepth = { safe: overDepth };
    }
    expect(sanitizeJsonValue(overDepth) === "[REDACTED]").toBe(true);

    const overNodes = Array.from({ length: maxNodes + 1 }, () => "safe");
    expect(sanitizeJsonValue(overNodes) === "[REDACTED]").toBe(true);
  });

  it("preserves near-budget whitespace and comma-dense safe text", () => {
    const belowStringBudget = 64 * 1_024 - 1;
    const whitespace = " ".repeat(belowStringBudget);
    expect(sanitizeJsonValue(whitespace)).toBe(whitespace);

    const unit = ", safe_field=value";
    const repeated = unit.repeat(Math.floor(belowStringBudget / unit.length));
    const commaDense = repeated + "x".repeat(belowStringBudget - repeated.length);
    expect(commaDense).toHaveLength(belowStringBudget);
    expect(sanitizeJsonValue(commaDense)).toBe(commaDense);
  });

  it("removes complex raw response bodies on real runner progress, error, and trace paths", async () => {
    const progressObject =
      "{\"raw_model_response\":{\"id\":\"x\",\"content\":\"runner object raw body\"}}";
    const progressEncoded =
      "{\"raw_model_response\":\"{\\\"content\\\":\\\"runner encoded raw body\\\"}\"}";
    const errorBody = "runner terminal raw body";
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message:
        `before raw_model_response=${JSON.stringify({ content: errorBody, nested: [1, 2] })}; after`,
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        await runtime?.emitProgress(0.1, progressObject);
        await runtime?.emitProgress(0.2, progressEncoded);
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    expect(events.filter(({ type }) => type === "stage.progress")).toHaveLength(2);
    const delivered = JSON.stringify({ events, trace });
    for (const rawBody of [
      "runner object raw body",
      "runner encoded raw body",
      errorBody,
    ]) {
      expect(delivered).not.toContain(rawBody);
    }
  });

  it("removes multiline pretty raw responses on real runner event and trace paths", async () => {
    const prettyObject = [
      "before raw_model_response={",
      '  "id": "x",',
      '  "content": "runner pretty object raw body"',
      "}; after",
    ].join("\r\n");
    const prettyArray = [
      "before raw_model_response=[",
      '  { "content": "runner pretty array raw body" },',
      '  "runner pretty array tail raw body"',
      "]; after",
    ].join("\n");
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message: `${prettyObject}\n${prettyArray}`,
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        await runtime?.emitProgress(0.1, prettyObject);
        await runtime?.emitProgress(0.2, prettyArray);
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    expect(events.filter(({ type }) => type === "stage.progress")).toHaveLength(2);
    const delivered = JSON.stringify({ events, trace });
    expect(delivered).not.toMatch(
      /runner pretty object raw body|runner pretty array raw body|runner pretty array tail raw body/u,
    );
  });

  it("sanitizes duplicate-collapsed strings on progress, failed event, and trace paths", async () => {
    const progressDetail =
      '{"safe":"Authorization: Bearer runner duplicate progress secret","safe":"kept"}';
    const safeProgressDetail =
      '{"safe":"Basic training","safe":"kept","note":"safe response"}';
    const failedMessage =
      '{"safe":"before raw_model_response={\\"content\\":\\"runner duplicate failed raw body\\"}; after","safe":"kept"}';
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message: failedMessage,
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        await runtime?.emitProgress(0.1, progressDetail);
        await runtime?.emitProgress(0.2, safeProgressDetail);
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    const progressEvents = events.filter(({ type }) => type === "stage.progress");
    expect(progressEvents).toHaveLength(2);
    expect(progressEvents[1]).toMatchObject({ detail: safeProgressDetail });
    expect(JSON.stringify(progressEvents)).not.toContain("runner duplicate progress secret");

    const failedEvent = events.find(({ type }) => type === "pipeline.failed");
    expect(failedEvent).toBeDefined();
    expect(JSON.stringify(failedEvent)).not.toContain("runner duplicate failed raw body");

    const failedTrace = trace.find(({ name }) => name === "pipeline.failed");
    expect(failedTrace).toBeDefined();
    expect(JSON.stringify(failedTrace)).not.toContain("runner duplicate failed raw body");
  });

  it("sanitizes chained assignments on progress, failed event, and trace paths", async () => {
    const secretChains = [
      "safe=Authorization=Bearer runner nested-secret",
      'safe=raw_model_response={"content":"runner chained raw secret"}',
      "safe=safe2=Authorization=Bearer runner deep-secret",
    ] as const;
    const safeChain = "safe=safe2=Basic training";
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message: secretChains.join("; "),
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        for (const [index, detail] of [...secretChains, safeChain].entries()) {
          await runtime?.emitProgress((index + 1) / 10, detail);
        }
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    const progressEvents = events.filter(({ type }) => type === "stage.progress");
    expect(progressEvents).toHaveLength(4);
    expect(progressEvents[3]).toMatchObject({ detail: safeChain });
    expect(JSON.stringify(progressEvents)).not.toMatch(
      /runner nested-secret|runner chained raw secret|runner deep-secret/u,
    );

    const failedEvent = events.find(({ type }) => type === "pipeline.failed");
    expect(JSON.stringify(failedEvent)).not.toMatch(
      /runner nested-secret|runner chained raw secret|runner deep-secret/u,
    );
    const failedTrace = trace.find(({ name }) => name === "pipeline.failed");
    expect(JSON.stringify(failedTrace)).not.toMatch(
      /runner nested-secret|runner chained raw secret|runner deep-secret/u,
    );
  });

  it("sanitizes line-start assignments after mixed whitespace on runner paths", async () => {
    const lfAuthorization =
      "prefix \t \nAuthorization: Custom runner-line-secret";
    const crlfRawResponse =
      "prefix \t \r\nraw_model_response: runner-line-raw";
    const prose = "The authorization: enabled flag is documented";
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message: `${lfAuthorization}; ${crlfRawResponse}`,
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        await runtime?.emitProgress(0.1, lfAuthorization);
        await runtime?.emitProgress(0.2, crlfRawResponse);
        await runtime?.emitProgress(0.3, prose);
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    const progressEvents = events.filter(({ type }) => type === "stage.progress");
    expect(progressEvents).toHaveLength(3);
    expect(progressEvents[2]).toMatchObject({ detail: prose });
    expect(JSON.stringify(progressEvents)).not.toMatch(
      /runner-line-secret|runner-line-raw/u,
    );

    const failedEvent = events.find(({ type }) => type === "pipeline.failed");
    expect(JSON.stringify(failedEvent)).not.toMatch(
      /runner-line-secret|runner-line-raw/u,
    );
    const failedTrace = trace.find(({ name }) => name === "pipeline.failed");
    expect(JSON.stringify(failedTrace)).not.toMatch(
      /runner-line-secret|runner-line-raw/u,
    );
  });

  it("sanitizes depth-13 encoded strings on the runner completed-event path", async () => {
    const depth = 13;
    const safeEncoded = encodeRepeatedly("safe runner encoded response", depth);
    const authorizationEncoded = encodeRepeatedly(
      "Authorization: Bearer runner-encoded-depth-secret",
      depth,
    );
    const rawEncoded = encodeRepeatedly(
      'raw_model_response={"content":"runner-encoded-depth-raw-secret"}',
      depth,
    );
    const base = createDefinition();
    const definition: PipelineDefinition<
      FixtureInput,
      FixtureContext,
      string[],
      FixtureServices
    > = {
      ...base,
      buildResult: async () => [safeEncoded, authorizationEncoded, rawEncoded],
      outputSchema: z.array(z.string()),
    };
    const { events, runner } = createHarness();

    const result = await runner.run({
      definition,
      input: { seed: 1 },
      services: createServices(),
      signal: new AbortController().signal,
      taskId: "task_encoded_depth",
    });
    expect(result.status).toBe("completed");
    const completed = events.find(({ type }) => type === "pipeline.completed");
    expect(completed).toBeDefined();
    if (completed?.type !== "pipeline.completed" || !Array.isArray(completed.output)) {
      throw new Error("Expected completed event with encoded output array");
    }
    expect(completed.output[0]).toBe(safeEncoded);
    expect(completed.output[1]).not.toBe("[REDACTED]");
    expect(completed.output[2]).not.toBe("[REDACTED]");
    expect(JSON.stringify(completed.output)).not.toMatch(
      /runner-encoded-depth-secret|runner-encoded-depth-raw-secret/u,
    );
  });

  it("sanitizes dirty progress and errors on the real runner event and trace paths", async () => {
    let runtime: PipelineRuntime | undefined;
    const dirtyError: OnePixErrorRecord = {
      code: "PROVIDER_REJECTED",
      message:
        "Authorization=Bearer error-authorization; DATABASE_PASSWORD=error-database; Authorization: AWS4-HMAC-SHA256 Credential=error-credential, Signature=error-signature; api_key: error-key",
      retryable: false,
    };
    const base = createDefinition(async (stage, _attempt, context) => {
      if (stage === "setup_environment") {
        await runtime?.emitProgress(
          0.25,
          "{\"Authorization\":\"Bearer progress-secret\"}; OPENAI_API_KEY=progress-openai; {\"raw_model_response\":\"progress-raw\"}; password=progress-password",
        );
        throw dirtyError;
      }
      return { value: context.value + 1 };
    });
    const definition: FixtureDefinition = {
      ...base,
      createContext: async (input, pipelineRuntime) => {
        runtime = pipelineRuntime;
        return { value: input.seed - 1 };
      },
    };
    const { events, runner, trace } = createHarness();

    await expect(run(runner, definition, createServices())).rejects.toMatchObject({
      code: "PROVIDER_REJECTED",
    });
    expect(events.map(({ type }) => type)).toContain("stage.progress");
    expect(events.map(({ type }) => type)).toContain("pipeline.failed");
    const delivered = JSON.stringify({ events, trace });
    expect(delivered).not.toMatch(
      /progress-secret|progress-openai|progress-raw|progress-password|error-authorization|error-database|error-credential|error-signature|error-key/u,
    );
  });
});
