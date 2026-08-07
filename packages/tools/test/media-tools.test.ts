import { describe, expect, test } from "vitest";
import { z } from "zod";

import { artifactRefSchema, previewRefSchema } from "@onepix/domain";

import {
  ToolExecutor,
  ToolRegistry,
  createMediaToolDefinitions,
  mediaProcessToolInputSchema,
  mediaToolLimits,
  renderToolInputSchema,
  speechSynthesizeToolInputSchema,
  type ToolExecutionRequest,
} from "@onepix/tools";

const taskId = "task_media" as const;
const otherTaskId = "task_other" as const;
const digest = "a".repeat(64);
const resource = {
  digest,
  id: `res_${"b".repeat(26)}`,
  schema_version: 1,
  task_id: taskId,
} as const;
const bundle = {
  digest,
  id: "onepix.320x180.test-card",
  version: "1.0.0",
} as const;
const preview = previewRefSchema.parse({
  digest,
  expires_at: "2026-07-22T12:00:00.000Z",
  id: `preview_${"c".repeat(26)}`,
  schema_version: 1,
  task_id: taskId,
});
const imageArtifact = artifactRefSchema.parse({
  digest,
  id: `art_${"d".repeat(26)}`,
  kind: "image",
  schema_version: 1,
  task_id: taskId,
});
const audioArtifact = artifactRefSchema.parse({
  digest,
  id: `art_${"e".repeat(26)}`,
  kind: "audio",
  schema_version: 1,
  task_id: taskId,
});

const budget = {
  max_bytes: 8_000_000,
  max_duration_ms: 10_000,
  timeout_ms: 5_000,
} as const;

const renderInput = {
  budget,
  bundle,
  expected_canvas: { height: 180, width: 320 },
  parameters: {
    booleans: [],
    numbers: [],
    strings: [
      { id: "access_token", value: "Bearer render-secret" },
      { id: "title", value: "private storyboard line" },
    ],
  },
  purpose: "preview",
  resource_grants: [{ id: "image", resource }],
  schema_version: 1,
  task_id: taskId,
} as const;

const mediaInput = {
  budget,
  options: { format: "png", operation: "thumbnail" },
  schema_version: 1,
  source: resource,
  task_id: taskId,
} as const;

const speechInput = {
  budget,
  options: { format: "wav", speed: 1, voice_id: "voice.default" },
  schema_version: 1,
  task_id: taskId,
  text: "Hello from OnePix",
} as const;

const model = {
  id: "local-model",
  prompt_hash: "f".repeat(64),
  prompt_version: "1.0.0",
} as const;
const skill = { id: "media.skill", version: "1.0.0" } as const;

function planFor(tool: { readonly id: string; readonly version: string }) {
  const approvalPoint = {
    checkpoint_id: "review-media",
    description: "Review the bounded media operation.",
    stage: "produce_assets",
  } as const;
  const plan = {
    approval_points: [approvalPoint],
    budget: {
      max_approval_points: 1,
      max_cost_microunits: 100_000,
      max_time_ms: 60_000,
      max_tool_calls: 1,
    },
    capability_requirements: ["media-processing"],
    constraints: {},
    estimates: {
      approval_points: 1,
      cost_microunits: 0,
      time_ms: 5_000,
      tool_calls: 1,
    },
    max_steps: 1,
    pipeline: { id: "media.pipeline", version: "1.0.0" },
    schema_version: 1,
    steps: [{
      description: "Run one bounded media operation.",
      id: "run-media",
      stage: "produce_assets",
      tools: [tool],
      version: "1.0.0",
    }],
    target_artifacts: [{ kind: "media.output", path: "artifacts/media-output.bin" }],
  } as const;
  return { approval_point: approvalPoint, plan };
}

function executionRequest(
  tool: { readonly id: string; readonly version: "1.0.0" },
  input: unknown,
  overrides: Partial<ToolExecutionRequest> = {},
): ToolExecutionRequest {
  return {
    approval: planFor(tool),
    budget: {
      consumption: {
        approval_requests: 1,
        cost_microunits: 0,
        time_ms: 5_000,
        tool_calls: 1,
      },
      policy: {
        max_approval_points: 1,
        max_cost_microunits: 100_000,
        max_time_ms: 60_000,
        max_tool_calls: 1,
      },
    },
    idempotency_key: "media-call-1",
    input,
    model,
    pipeline_task_id: taskId,
    replay: "none",
    schema_version: 1,
    signal: new AbortController().signal,
    skill,
    tool,
    ...overrides,
  } as ToolExecutionRequest;
}

function createFixture(mediaResult = imageArtifact) {
  const order: string[] = [];
  const traces: unknown[] = [];
  const signals: AbortSignal[] = [];
  const requests: unknown[] = [];
  const registry = new ToolRegistry(createMediaToolDefinitions());
  const executor = new ToolExecutor({
    approvalPolicy: {
      async evaluate() {
        order.push("approval");
        return { approval_id: "approval-media", decision: "approved" };
      },
    },
    budgetAccount: { account_id: "media-budget" },
    budgetConsumer: {
      async consume() {
        order.push("budget");
      },
    },
    registry,
    traceSink: {
      async emit(event) {
        order.push("trace");
        traces.push(event);
      },
    },
    useCases: {
      media: {
        async process(input, signal) {
          order.push("media");
          requests.push(input);
          signals.push(signal);
          return mediaResult;
        },
      },
      render: {
        async render(input, signal) {
          order.push("render");
          requests.push(input);
          signals.push(signal);
          return preview;
        },
      },
      speech: {
        async synthesize(input, signal) {
          order.push("speech");
          requests.push(input);
          signals.push(signal);
          return audioArtifact;
        },
      },
    },
  });
  return { executor, order, requests, signals, traces };
}

describe("Agent-safe media Tool definitions", () => {
  test.each(createMediaToolDefinitions())("registers the owned schema for $id", (definition) => {
    expect(() => new ToolRegistry([definition])).not.toThrow();
  });

  test("owns the render input and output schemas independently", () => {
    const definition = createMediaToolDefinitions()[1];
    expect(() => new ToolRegistry([{
      ...definition,
      outputSchema: z.strictObject({ ok: z.literal(true) }),
    } as never])).not.toThrow();
    expect(() => new ToolRegistry([{
      ...definition,
      inputSchema: z.strictObject({}),
    } as never])).not.toThrow();
  });

  test.each(Object.entries(renderToolInputSchema.shape))(
    "owns the isolated render input field %s",
    (_field, schema) => {
      const definition = createMediaToolDefinitions()[1];
      expect(() => new ToolRegistry([{
        ...definition,
        inputSchema: z.strictObject({ value: schema }),
        outputSchema: z.strictObject({ ok: z.literal(true) }),
      } as never])).not.toThrow();
    },
  );

  test("publish exact versioned policies and closed portable schemas", () => {
    expect(mediaProcessToolInputSchema.safeParse(mediaInput)).toMatchObject({ success: true });
    expect(renderToolInputSchema.safeParse(renderInput)).toMatchObject({ success: true });
    expect(speechSynthesizeToolInputSchema.safeParse(speechInput)).toMatchObject({ success: true });
    expect(createMediaToolDefinitions().map((definition) => ({
      approval: definition.approval,
      id: definition.id,
      idempotency: definition.idempotency,
      sideEffect: definition.sideEffect,
      trace: definition.trace,
      version: definition.version,
    }))).toEqual([
      {
        approval: "conditional",
        id: "media.process",
        idempotency: "keyed",
        sideEffect: "local-write",
        trace: "summary-only",
        version: "1.0.0",
      },
      {
        approval: "conditional",
        id: "media.render",
        idempotency: "keyed",
        sideEffect: "local-write",
        trace: "summary-only",
        version: "1.0.0",
      },
      {
        approval: "always",
        id: "speech.synthesize",
        idempotency: "unsafe",
        sideEffect: "external-cost",
        trace: "summary-only",
        version: "1.0.0",
      },
    ]);

    for (const forbidden of ["argv", "path", "root", "timeout", "url"] as const) {
      expect(mediaProcessToolInputSchema.safeParse({ ...mediaInput, [forbidden]: "untrusted" }).success).toBe(false);
      expect(renderToolInputSchema.safeParse({ ...renderInput, [forbidden]: "untrusted" }).success).toBe(false);
      expect(speechSynthesizeToolInputSchema.safeParse({ ...speechInput, [forbidden]: "untrusted" }).success).toBe(false);
    }
  });

  test.each([
    [{ id: "media.process", version: "1.0.0" }, mediaInput],
    [{ id: "media.render", version: "1.0.0" }, renderInput],
    [{ id: "speech.synthesize", version: "1.0.0" }, speechInput],
  ] as const)("round-trips the admitted input for $0.id", (reference, input) => {
    const registered = new ToolRegistry(createMediaToolDefinitions()).resolve(reference);
    expect(() => registered?.inputSchema.parse(input)).not.toThrow();
  });

  test("rejects byte and duration elevation before approval or charging", async () => {
    const fixture = createFixture();
    const tool = { id: "media.process", version: "1.0.0" } as const;
    await expect(fixture.executor.execute(executionRequest(tool, {
      ...mediaInput,
      budget: { ...budget, max_bytes: mediaToolLimits.media.max_bytes + 1 },
    }))).rejects.toMatchObject({ message: "Tool boundary validation failed" });
    await expect(fixture.executor.execute(executionRequest(tool, {
      ...mediaInput,
      budget: { ...budget, max_duration_ms: mediaToolLimits.media.max_duration_ms + 1 },
    }))).rejects.toMatchObject({ message: "Tool boundary validation failed" });
    expect(fixture.order).toEqual([]);
  });

  test("rejects timeout and task elevation after one call charge but before effects", async () => {
    const timeoutFixture = createFixture();
    const tool = { id: "media.process", version: "1.0.0" } as const;
    await expect(timeoutFixture.executor.execute(executionRequest(tool, {
      ...mediaInput,
      budget: { ...budget, timeout_ms: 5_001 },
    }))).rejects.toMatchObject({ message: "Tool requested budget exceeds the admitted budget" });
    expect(timeoutFixture.order).toEqual(["approval", "budget"]);

    const taskFixture = createFixture();
    await expect(taskFixture.executor.execute(executionRequest(tool, {
      ...mediaInput,
      task_id: otherTaskId,
    }))).rejects.toMatchObject({ message: "Tool input is not owned by the pipeline task" });
    expect(taskFixture.order).toEqual(["approval", "budget"]);
  });

  test("rejects an execution budget policy above the approved CreativePlan", async () => {
    const fixture = createFixture();
    const tool = { id: "media.process", version: "1.0.0" } as const;
    const admitted = executionRequest(tool, mediaInput);
    await expect(fixture.executor.execute({
      ...admitted,
      budget: {
        ...admitted.budget,
        policy: {
          ...admitted.budget.policy,
          max_time_ms: admitted.budget.policy.max_time_ms + 1,
        },
      },
    })).rejects.toMatchObject({
      message: "Tool budget policy exceeds the approved plan budget",
    });
    expect(fixture.order).toEqual([]);
  });

  test("charges one call before a cloned frozen render capability and emits only redacted traces", async () => {
    const fixture = createFixture();
    const controller = new AbortController();
    const tool = { id: "media.render", version: "1.0.0" } as const;
    const result = await fixture.executor.execute(executionRequest(tool, renderInput, {
      signal: controller.signal,
    }));

    expect(result).toEqual({
      preview,
      summary: { kind: "preview", purpose: "preview" },
    });
    expect(fixture.order).toEqual(["approval", "budget", "render", "trace"]);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]).not.toBe(renderInput);
    expect(Object.isFrozen(fixture.requests[0])).toBe(true);
    expect(Object.isFrozen((fixture.requests[0] as { parameters: unknown }).parameters)).toBe(true);
    expect(fixture.signals[0]).toBeInstanceOf(AbortSignal);
    expect(fixture.signals[0]).not.toBe(controller.signal);
    expect(JSON.stringify(fixture.traces)).not.toContain("render-secret");
    expect(JSON.stringify(fixture.traces)).not.toContain("private storyboard line");
  });

  test("executes media and speech through only their injected Application use cases", async () => {
    const mediaFixture = createFixture();
    const mediaTool = { id: "media.process", version: "1.0.0" } as const;
    await expect(mediaFixture.executor.execute(executionRequest(mediaTool, mediaInput))).resolves.toEqual({
      artifact: imageArtifact,
      summary: { format: "png", kind: "image", operation: "thumbnail" },
    });
    expect(mediaFixture.order).toEqual(["approval", "budget", "media", "trace"]);

    const speechFixture = createFixture();
    const speechTool = { id: "speech.synthesize", version: "1.0.0" } as const;
    await expect(speechFixture.executor.execute(executionRequest(speechTool, speechInput, {
      approval_id: "approval-media",
      idempotency_key: undefined,
    }))).resolves.toEqual({
      artifact: audioArtifact,
      summary: { characters: speechInput.text.length, format: "wav", kind: "audio" },
    });
    expect(speechFixture.order).toEqual(["approval", "budget", "speech", "trace"]);
    expect(JSON.stringify(speechFixture.traces)).not.toContain(speechInput.text);
  });

  test("rejects invalid media operation and format combinations before capability effects", async () => {
    const fixture = createFixture();
    const tool = { id: "media.process", version: "1.0.0" } as const;
    await expect(fixture.executor.execute(executionRequest(tool, {
      ...mediaInput,
      options: { format: "mp3", operation: "thumbnail" },
    }))).rejects.toMatchObject({
      message: "Media Tool operation and format are incompatible",
    });
    expect(fixture.order).toEqual(["approval", "budget"]);
  });

  test("rejects an artifact kind that contradicts the admitted media format", async () => {
    const fixture = createFixture(audioArtifact);
    const tool = { id: "media.process", version: "1.0.0" } as const;
    await expect(fixture.executor.execute(executionRequest(tool, mediaInput))).rejects.toMatchObject({
      message: "Media Tool artifact kind does not match its format",
    });
    expect(fixture.order).toEqual(["approval", "budget", "media"]);
  });

  test("forwards cancellation and rejects foreign output ownership", async () => {
    const controller = new AbortController();
    let forwardedSignal: AbortSignal | undefined;
    const registry = new ToolRegistry(createMediaToolDefinitions());
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-media", decision: "approved" }; } },
      budgetAccount: { account_id: "media-budget" },
      budgetConsumer: { async consume() {} },
      registry,
      traceSink: { async emit() {} },
      useCases: {
        media: {
          async process(_input, signal) {
            forwardedSignal = signal;
            await new Promise<void>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
            });
            return imageArtifact;
          },
        },
      },
    });
    const tool = { id: "media.process", version: "1.0.0" } as const;
    const pending = executor.execute(executionRequest(tool, mediaInput, { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ message: "Tool execution failed" });
    expect(forwardedSignal?.aborted).toBe(true);

    const foreignExecutor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-media", decision: "approved" }; } },
      budgetAccount: { account_id: "media-budget" },
      budgetConsumer: { async consume() {} },
      registry,
      traceSink: { async emit() {} },
      useCases: {
        media: {
          async process() {
            return artifactRefSchema.parse({ ...imageArtifact, task_id: otherTaskId });
          },
        },
      },
    });
    await expect(foreignExecutor.execute(executionRequest(tool, mediaInput))).rejects.toMatchObject({
      message: "Tool output is not owned by the pipeline task",
    });
  });

  test("aborts a media capability when its admitted Tool time budget expires", async () => {
    let forwardedSignal: AbortSignal | undefined;
    const registry = new ToolRegistry(createMediaToolDefinitions());
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-media", decision: "approved" }; } },
      budgetAccount: { account_id: "media-budget" },
      budgetConsumer: { async consume() {} },
      registry,
      traceSink: { async emit() {} },
      useCases: {
        media: {
          async process(_input, signal) {
            forwardedSignal = signal;
            return await new Promise((resolve, reject) => {
              setTimeout(() => resolve(imageArtifact), 100);
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          },
        },
      },
    });
    const tool = { id: "media.process", version: "1.0.0" } as const;
    const admitted = executionRequest(tool, {
      ...mediaInput,
      budget: { ...mediaInput.budget, timeout_ms: 20 },
    });

    await expect(executor.execute({
      ...admitted,
      budget: {
        ...admitted.budget,
        consumption: { ...admitted.budget.consumption, time_ms: 20 },
      },
    })).rejects.toMatchObject({ message: "Tool execution timed out" });
    expect(forwardedSignal?.aborted).toBe(true);
  });

  test("rejects unknown and accessor-backed injected capabilities", () => {
    const common = {
      approvalPolicy: { async evaluate() { return { approval_id: "approval-media", decision: "approved" as const }; } },
      budgetAccount: { account_id: "media-budget" },
      budgetConsumer: { async consume() {} },
      registry: new ToolRegistry(createMediaToolDefinitions()),
      traceSink: { async emit() {} },
    };
    expect(() => new ToolExecutor({ ...common, useCases: { media: { process: async () => imageArtifact }, shell: {} } as never })).toThrow(
      "Invalid Tool executor dependencies",
    );
    const media = {};
    Object.defineProperty(media, "process", { get: () => async () => imageArtifact });
    expect(() => new ToolExecutor({ ...common, useCases: { media } as never })).toThrow(
      "Invalid Tool executor dependencies",
    );
  });
});
