import { z } from "zod";
import { describe, expect, it } from "vitest";
import { ProviderOperationError } from "@onepix/model-ports";

import type {
  PipelineCheckpointV1,
  PipelineDefinition,
  PipelineServices,
  PipelineStep,
  RetryPolicy,
} from "@onepix/application";
import {
  digitalHumanPipelineStages,
  imageToVideoPipelineStages,
  pipelineStages,
  type PipelineEventV1,
  type PipelineStage,
} from "@onepix/domain";

import {
  pipelineRunResultSchema,
  PipelineRegistry,
  PipelineRunner,
} from "../src/index.js";

type FixtureInput = {
  seed: number;
};

type FixtureContext = {
  value: number;
};

type FixtureOutput = {
  value: number;
};

type FixtureServices = PipelineServices & {
  calls: PipelineStage[];
  signals: AbortSignal[];
};

type FixtureDefinition = PipelineDefinition<
  FixtureInput,
  FixtureContext,
  FixtureOutput,
  FixtureServices
>;

const noRetryPolicy: RetryPolicy = {
  decide: () => ({ retry: false }),
};

const inputSchema = z.object({ seed: z.number().int() }).strict();
const contextSchema = z.object({ value: z.number().int() }).strict();
const outputSchema = z.object({ value: z.number().int() }).strict();

function createDefinition(): FixtureDefinition {
  const steps: readonly PipelineStep<FixtureContext, FixtureServices>[] = pipelineStages.map((id) => ({
    execute: async (context, services, signal) => {
      services.calls.push(id);
      services.signals.push(signal);
      return { value: context.value + 1 };
    },
    id,
    retryPolicy: noRetryPolicy,
    version: "1.0.0",
  }));

  return {
    buildResult: async (context) => ({ value: context.value }),
    contextSchema,
    createContext: async (input) => ({ value: input.seed - 1 }),
    id: "fixture",
    inputSchema,
    outputSchema,
    steps,
    version: "1.0.0",
  };
}

function createRunner(events: PipelineEventV1[] = []): PipelineRunner {
  return new PipelineRunner({
    checkpointStore: {
      load: async () => undefined,
      remove: async () => undefined,
      save: async () => undefined,
    },
    clock: { now: () => new Date("2026-07-15T12:00:00.000Z") },
    pipelineEventSink: { emit: async (event) => void events.push(event) },
    requestHasher: { hash: async () => "a".repeat(64) },
    sleeper: { sleep: async () => undefined },
    traceSink: { emit: async () => undefined },
  });
}

function createServices(): FixtureServices {
  return { calls: [], signals: [] };
}

it("records a provider timeout with its stage and correlation without retrying the stage", async () => {
  const events: PipelineEventV1[] = [];
  const definition = createDefinition();
  const failure = new ProviderOperationError({
    adapter: { id: "openai-image", version: "1.0.0" },
    code: "TIMEOUT",
    correlation_id: `correlation_${"a".repeat(26)}`,
    detail: "upstream detail stays private",
    phase: "submit",
    provider_id: "openai-image",
    retryable: true,
  });
  let attempts = 0;
  const steps = definition.steps.map(step => step.id !== "produce_assets" ? step : {
    ...step,
    async execute() { attempts += 1; throw failure; },
    retryPolicy: { decide: (error: { retryable: boolean }) => attempts === 1 && error.retryable ? { retry: true as const, delay_ms: 1 } : { retry: false as const } },
  });

  await expect(createRunner(events).run({
    definition: { ...definition, steps }, input: { seed: 1 }, services: createServices(),
    signal: new AbortController().signal, taskId: "task_provider_timeout",
  })).rejects.toBe(failure);

  expect(attempts).toBe(1);
  expect(events.at(-1)).toMatchObject({ type: "pipeline.failed", error: {
    code: "PROVIDER_TRANSIENT", message: "Provider request timed out", retryable: false,
    diagnostic: { stage: "produce_assets", provider: {
      code: "TIMEOUT", phase: "submit", provider_id: "openai-image", correlation_id: `correlation_${"a".repeat(26)}`,
    } },
  } });
  expect(JSON.stringify(events)).not.toContain("upstream detail stays private");
});

it.each([
  ["provider_endpoint_rejected", "provider_endpoint_rejected"],
  ["provider_target_dns_rejected", "provider_target_dns_rejected"],
  ["provider_proxy_dns_rejected", "provider_proxy_dns_rejected"],
  ["provider_credential_unavailable", "provider_credential_unavailable"],
  ["private provider response text", undefined],
] as const)("keeps only a bounded configuration issue in the provider failure record for %s", async (detail, expected) => {
  const events: PipelineEventV1[] = [];
  const definition = createDefinition();
  const failure = new ProviderOperationError({
    adapter: { id: "llm-text", version: "1.0.0" },
    code: "CONFIG_INVALID",
    correlation_id: `correlation_${"c".repeat(26)}`,
    detail,
    phase: "connect",
    provider_id: "openai",
    retryable: false,
  });
  const steps = definition.steps.map(step => step.id === "generate_content" ? { ...step, async execute() { throw failure; } } : step);

  await expect(createRunner(events).run({
    definition: { ...definition, steps }, input: { seed: 1 }, services: createServices(),
    signal: new AbortController().signal, taskId: "task_provider_config",
  })).rejects.toBe(failure);

  const terminal = events.at(-1);
  expect(terminal).toMatchObject({ type: "pipeline.failed", error: {
    code: "CONFIG_MISSING", retryable: false,
    diagnostic: { stage: "generate_content", provider: { code: "CONFIG_INVALID", phase: "connect" } },
  } });
  expect(terminal?.type === "pipeline.failed" && terminal.error.diagnostic?.provider?.configuration_issue).toBe(expected);
  expect(JSON.stringify(terminal)).not.toContain("private provider response text");
});

it("retains an already normalized provider diagnostic at the failed stage", async () => {
  const events: PipelineEventV1[] = [];
  const definition = createDefinition();
  const provider = { code: "SUBMISSION_UNKNOWN", phase: "submit", provider_id: "openai-image", correlation_id: `correlation_${"b".repeat(26)}` };
  const error = { code: "PROVIDER_REJECTED", message: "Image request outcome is unknown", retryable: false, diagnostic: { provider } };
  const steps = definition.steps.map(step => step.id === "produce_assets" ? { ...step, async execute() { throw error; } } : step);

  await expect(createRunner(events).run({
    definition: { ...definition, steps }, input: { seed: 1 }, services: createServices(),
    signal: new AbortController().signal, taskId: "task_provider_unknown",
  })).rejects.toMatchObject(error);

  expect(events.at(-1)).toMatchObject({ type: "pipeline.failed", error: {
    ...error, diagnostic: { stage: "produce_assets", provider },
  } });
});

it("retains the final checkpoint and withholds completed when original terminal capture fails", async () => {
  const events: PipelineEventV1[] = [];
  let saved: PipelineCheckpointV1 | undefined;
  let removed = false;
  let refuseCapture = true;
  const dependencies: ConstructorParameters<typeof PipelineRunner>[0] = {
    checkpointStore: { load: async () => saved, save: async checkpoint => { saved = checkpoint; }, remove: async () => { removed = true; } },
    clock: { now: () => new Date("2026-07-15T12:00:00.000Z") },
    pipelineEventSink: { emit: async event => { events.push(event); } },
    requestHasher: { hash: async () => "a".repeat(64) }, sleeper: { sleep: async () => undefined }, traceSink: { emit: async () => undefined },
    terminalCapture: { capture: async capture => {
      expect(capture.request.input).toEqual({ seed: 7 });
      expect(capture.request_digest).toBe("a".repeat(64));
      expect(capture.checkpoint.next_stage).toBeNull();
      expect(capture.output).toEqual({ value: 15 });
      if (refuseCapture) throw Error("durable capture unavailable");
    } },
  };
  const runner = new PipelineRunner(dependencies);
  await expect(runner.run({ definition: createDefinition(), input: { seed: 7 }, services: createServices(), signal: new AbortController().signal, taskId: "task_capture" })).rejects.toBeDefined();
  expect(removed).toBe(false);
  expect(saved?.next_stage).toBeNull();
  expect(saved?.original_request?.input).toEqual({ seed: 7 });
  expect(events.some(event => event.type === "pipeline.completed")).toBe(false);
  refuseCapture = false;
  const resumedServices = createServices();
  expect(await new PipelineRunner(dependencies).resume({ definition: createDefinition(), services: resumedServices, signal: new AbortController().signal, taskId: "task_capture" })).toMatchObject({ status: "completed", output: { value: 15 } });
  expect(resumedServices.calls).toEqual([]);
  expect(removed).toBe(true);
});

function runDefinition(
  definition: FixtureDefinition,
  options: { input?: unknown; services?: FixtureServices; signal?: AbortSignal } = {},
) {
  return createRunner().run({
    definition,
    input: options.input ?? { seed: 1 },
    services: options.services ?? createServices(),
    signal: options.signal ?? new AbortController().signal,
    taskId: "task_fixture",
  });
}

describe("PipelineRunner", () => {
  it("runs every canonical stage serially with strict schemas and monotonic events", async () => {
    const events: PipelineEventV1[] = [];
    const services = createServices();
    const signal = new AbortController().signal;
    const runner = createRunner(events);

    const result = await runner.run({
      definition: createDefinition(),
      input: { seed: 1 },
      services,
      signal,
      taskId: "task_fixture",
    });

    expect(services.calls).toEqual(pipelineStages);
    expect(services.signals).toHaveLength(pipelineStages.length);
    for (const receivedSignal of services.signals) {
      expect(receivedSignal).toBe(signal);
    }
    expect(result).toEqual({
      completed_stages: [...pipelineStages],
      output: { value: 9 },
      schema_version: 1,
      status: "completed",
      task_id: "task_fixture",
    });
    expect(events.map(({ type }) => type)).toEqual([
      "pipeline.started",
      ...pipelineStages.flatMap(() => ["stage.started", "stage.completed"]),
      "pipeline.completed",
    ]);
    expect(events.map(({ sequence }) => sequence)).toEqual(
      Array.from({ length: 20 }, (_value, index) => index),
    );
  });

  it("rejects a partial definition passed directly to run", async () => {
    const definition = createDefinition();
    const partial = { ...definition, steps: definition.steps.slice(0, -1) };

    await expect(runDefinition(partial)).rejects.toThrow("exactly 9 steps");
  });

  it("runs a definition-owned alternate lifecycle order", async () => {
    const definition = createDefinition();
    const steps = [...definition.steps];
    [steps[0], steps[1]] = [steps[1]!, steps[0]!];

    const result = await runDefinition({ ...definition, steps });

    expect(result.completed_stages).toEqual(steps.map(({ id }) => id));
  });

  it("rejects duplicate lifecycle stages before executing", async () => {
    const definition = createDefinition();
    const steps = [...definition.steps];
    steps[1] = { ...steps[0]! };

    await expect(runDefinition({ ...definition, steps })).rejects.toThrow(
      "each pipeline stage exactly once",
    );
  });

  it("validates semantic versions before creating context", async () => {
    let contextCreated = false;
    const definition = {
      ...createDefinition(),
      createContext: async (input: FixtureInput) => {
        contextCreated = true;
        return { value: input.seed - 1 };
      },
      version: "1" as "1.0.0",
    };

    await expect(runDefinition(definition)).rejects.toThrow();
    expect(contextCreated).toBe(false);
  });

  it("rejects an invalid step semantic version", async () => {
    const definition = createDefinition();
    const steps = [...definition.steps];
    steps[3] = { ...steps[3]!, version: "1" as "1.0.0" };

    await expect(runDefinition({ ...definition, steps })).rejects.toThrow();
  });

  it("rejects a missing retry policy before executing steps", async () => {
    const definition = createDefinition();
    const steps = [...definition.steps];
    steps[0] = { ...steps[0]!, retryPolicy: undefined as never };
    const services = createServices();

    await expect(runDefinition({ ...definition, steps }, { services })).rejects.toThrow(
      "must define a retry policy",
    );
    expect(services.calls).toEqual([]);
  });

  it("rejects strict input through run", async () => {
    await expect(
      runDefinition(createDefinition(), { input: { seed: 1, unreviewed: true } }),
    ).rejects.toThrow();
  });

  it("parses the versioned Domain request before the definition input schema", async () => {
    const definition: FixtureDefinition = {
      ...createDefinition(),
      inputSchema: z.custom<FixtureInput>(() => true),
    };

    await expect(
      runDefinition(definition, {
        input: { payload: new Date("2026-07-15T12:00:00.000Z"), seed: 1 },
      }),
    ).rejects.toThrow();
  });

  it("rejects an invalid context returned by createContext", async () => {
    const definition: FixtureDefinition = {
      ...createDefinition(),
      createContext: async (input) => ({ value: input.seed - 1, unreviewed: true }),
    };

    await expect(runDefinition(definition)).rejects.toThrow();
  });

  it("rejects an invalid context returned by a step", async () => {
    const definition = createDefinition();
    const steps = [...definition.steps];
    steps[0] = {
      ...steps[0]!,
      execute: async (context) => ({ value: context.value + 1, unreviewed: true }),
    };

    await expect(runDefinition({ ...definition, steps })).rejects.toThrow();
  });

  it("rejects an invalid output returned by buildResult", async () => {
    const definition: FixtureDefinition = {
      ...createDefinition(),
      buildResult: async (context) => ({ value: context.value, unreviewed: true }),
    };

    await expect(runDefinition(definition)).rejects.toThrow();
  });

  it("applies a non-idempotent output transform once and shares its value with the event", async () => {
    let transformCalls = 0;
    const events: PipelineEventV1[] = [];
    const definition: FixtureDefinition = {
      ...createDefinition(),
      outputSchema: z
        .object({ value: z.number().int() })
        .strict()
        .transform(({ value }) => {
          transformCalls += 1;
          return { value: value + 1 };
        }),
    };

    const result = await createRunner(events).run({
      definition,
      input: { seed: 1 },
      services: createServices(),
      signal: new AbortController().signal,
      taskId: "task_fixture",
    });
    const completedEvent = events.find(
      (event): event is Extract<PipelineEventV1, { type: "pipeline.completed" }> =>
        event.type === "pipeline.completed",
    );

    expect(transformCalls).toBe(1);
    if (result.status !== "completed") throw Error("Expected completed pipeline");
    expect(result.output).toEqual({ value: 10 });
    expect(completedEvent?.output).toEqual(result.output);
  });

  it("exports a strict versioned result schema", () => {
    const validResult = {
      completed_stages: [...pipelineStages],
      output: { value: 8 },
      schema_version: 1 as const,
      status: "completed" as const,
      task_id: "task_fixture",
    };

    expect(pipelineRunResultSchema).toBeDefined();
    expect(pipelineRunResultSchema.parse(validResult)).toEqual(validResult);
    expect(() =>
      pipelineRunResultSchema.parse({
        ...validResult,
        unreviewed: true,
      }),
    ).toThrow();
  });

  it("accepts a complete alternate stage order", () => {
    const completedStages = [
      pipelineStages[1],
      pipelineStages[0],
      ...pipelineStages.slice(2),
    ];

    expect(pipelineRunResultSchema.parse({
      completed_stages: completedStages,
      output: { value: 8 },
      schema_version: 1,
      status: "completed",
      task_id: "task_fixture",
    }).completed_stages).toEqual(completedStages);
  });

  it("accepts the complete Digital Human six-stage lifecycle", () => {
    expect(pipelineRunResultSchema.parse({
      completed_stages: [...digitalHumanPipelineStages],
      output: { pipeline: "digital-human@1.0.0" },
      schema_version: 1,
      status: "completed",
      task_id: "task_fixture",
    }).completed_stages).toEqual(digitalHumanPipelineStages);
  });

  it("accepts the complete Image-to-Video five-stage lifecycle", () => {
    expect(pipelineRunResultSchema.parse({
      completed_stages: [...imageToVideoPipelineStages],
      output: { pipeline: "image-to-video@1.0.0" },
      schema_version: 1,
      status: "completed",
      task_id: "task_fixture",
    }).completed_stages).toEqual(imageToVideoPipelineStages);
  });

  it.each([
    ["partial", pipelineStages.slice(0, -1)],
    [
      "duplicate",
      [pipelineStages[0], pipelineStages[0], ...pipelineStages.slice(2)],
    ],
  ])("rejects a %s completed stage list", (_case, completedStages) => {
    expect(() =>
      pipelineRunResultSchema.parse({
        completed_stages: completedStages,
        output: { value: 8 },
        schema_version: 1,
        status: "completed",
        task_id: "task_fixture",
      }),
    ).toThrow();
  });
});

describe("PipelineRegistry", () => {
  it("rejects duplicate and incomplete definitions", () => {
    const definition = createDefinition();
    const incompleteDefinition = { ...definition, steps: definition.steps.slice(0, -1) };

    expect(() => new PipelineRegistry([definition, definition])).toThrow("Duplicate pipeline");
    expect(() => new PipelineRegistry([incompleteDefinition])).toThrow("exactly 9 steps");
  });

  it("stores copied frozen definitions and resolves them by id and version", () => {
    const definition = createDefinition();
    const registry = new PipelineRegistry([definition]);
    const registered = registry.get("fixture", "1.0.0");

    expect(registered).toBeDefined();
    expect(registered).not.toBe(definition);
    expect(registered?.steps).not.toBe(definition.steps);
    expect(Object.isFrozen(registered)).toBe(true);
    expect(Object.isFrozen(registered?.steps)).toBe(true);
    expect(registered?.steps.every((step) => Object.isFrozen(step))).toBe(true);
    expect(registry.get("fixture", "2.0.0")).toBeUndefined();
  });
});
