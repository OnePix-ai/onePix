import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  ToolExecutor,
  ToolRegistry,
  createToolApplicationUseCases,
  createToolBoundaryError,
  createToolBudgetAccount,
  validateToolDefinition,
  type ToolArtifactWriterCapability,
  type ToolCancellationToken,
  type ToolDefinition,
  type ToolExecutionRequest,
  type ToolTraceEmitter,
} from "@onepix/tools";

const validPlan = {
  approval_points: [
    {
      checkpoint_id: "review-write",
      description: "Review local artifact write before execution.",
      stage: "produce_assets",
    },
  ],
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 25_000,
    max_time_ms: 60_000,
    max_tool_calls: 3,
  },
  capability_requirements: ["artifact-writer"],
  constraints: { format: "png" },
  estimates: {
    approval_points: 1,
    cost_microunits: 5_000,
    time_ms: 1_000,
    tool_calls: 1,
  },
  max_steps: 1,
  pipeline: { id: "short.video", version: "1.0.0" },
  schema_version: 1,
  steps: [
    {
      description: "Write a reviewed artifact.",
      id: "write-artifact",
      stage: "produce_assets",
      tools: [{ id: "artifact.write", version: "1.0.0" }],
      version: "1.0.0",
    },
  ],
  target_artifacts: [{ kind: "image", path: "frames/01.png" }],
} as const;

const validApproval = {
  approval_point: validPlan.approval_points[0],
  plan: validPlan,
} as const;

const externalCostPlan = {
  ...validPlan,
  approval_points: [
    {
      checkpoint_id: "review-generation",
      description: "Review external image generation before execution.",
      stage: "produce_assets",
    },
  ],
  capability_requirements: ["image-generator"],
  steps: [
    {
      description: "Generate an approved image.",
      id: "generate-image",
      stage: "produce_assets",
      tools: [{ id: "image.generate", version: "1.0.0" }],
      version: "1.0.0",
    },
  ],
} as const;

const externalCostApproval = {
  approval_point: externalCostPlan.approval_points[0],
  plan: externalCostPlan,
} as const;

const validBudget = {
  consumption: {
    approval_requests: 0,
    cost_microunits: 10,
    time_ms: 5_000,
    tool_calls: 1,
  },
  policy: {
    max_approval_points: 1,
    max_cost_microunits: 1_000,
    max_time_ms: 10_000,
    max_tool_calls: 3,
  },
} as const;

const validModel = {
  id: "local-model",
  prompt_hash: "a".repeat(64),
  prompt_version: "1.0.0",
} as const;

const validSkill = { id: "storyboard.skill", version: "1.0.0" } as const;
const defaultSignal = new AbortController().signal;

interface FixtureCounters {
  approvals: number;
  budgetCharges: number;
  cancellationTokens: ToolCancellationToken[];
  executes: number;
  order: string[];
  traceEvents: unknown[];
  useCaseCalls: number;
}

function makeCounters(): FixtureCounters {
  return {
    approvals: 0,
    budgetCharges: 0,
    cancellationTokens: [],
    executes: 0,
    order: [],
    traceEvents: [],
    useCaseCalls: 0,
  };
}

function deferred<T = void>() {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function fixtures(counters = makeCounters()) {
  const noneNeverSafe: ToolDefinition<
    { note: string; raw?: { token: string } | undefined },
    { ok: true }
  > = {
    approval: "never",
    async execute(input, context) {
      counters.order.push("execute");
      counters.executes += 1;
      counters.cancellationTokens.push(context.cancellation);
      expect(context.pipelineTaskId).toBe("task_a");
      expect(Object.isFrozen(context.cancellation)).toBe(true);
      expect(Reflect.ownKeys(context.cancellation).sort()).toEqual(["aborted", "throwIfAborted"]);
      expect(Object.getPrototypeOf(context.cancellation)).toBeNull();
      expect(Object.keys(context).sort()).toEqual([
        "artifactReferences",
        "budget",
        "budgetConsumption",
        "cancellation",
        "pipelineTaskId",
        "trace",
        "useCases",
      ]);
      expect(input.note.length).toBeGreaterThanOrEqual(0);
      return { ok: true };
    },
    id: "metadata.read",
    idempotency: "safe",
    inputSchema: z.strictObject({
      note: z.string(),
      raw: z.strictObject({ token: z.string() }).optional(),
    }),
    outputSchema: z.strictObject({ ok: z.literal(true) }),
    sideEffect: "none",
    version: "1.0.0",
  };

  const localWriteConditionalKeyed: ToolDefinition<{ path: string }, { path: string }> = {
    approval: "conditional",
    async execute(input, context) {
      counters.order.push("execute");
      counters.executes += 1;
      counters.cancellationTokens.push(context.cancellation);
      await context.useCases.artifactWriter?.write(input.path, context.cancellation);
      return { path: input.path };
    },
    id: "artifact.write",
    idempotency: "keyed",
    inputSchema: z.strictObject({ path: z.string().min(1) }),
    outputSchema: z.strictObject({ path: z.string().min(1) }),
    sideEffect: "local-write",
    version: "1.0.0",
  };

  const externalCostAlwaysUnsafe: ToolDefinition<{ prompt: string }, { image: string }> = {
    approval: "always",
    async execute(input, context) {
      counters.order.push("execute");
      counters.executes += 1;
      counters.cancellationTokens.push(context.cancellation);
      expect(context.useCases).toEqual({});
      return { image: `generated:${input.prompt}` };
    },
    id: "image.generate",
    idempotency: "unsafe",
    inputSchema: z.strictObject({ prompt: z.string().min(1) }),
    outputSchema: z.strictObject({ image: z.string().min(1) }),
    sideEffect: "external-cost",
    version: "1.0.0",
  };

  const registry = new ToolRegistry([
    noneNeverSafe,
    localWriteConditionalKeyed,
    externalCostAlwaysUnsafe,
  ]);

  const executor = new ToolExecutor({
    approvalPolicy: {
      async evaluate(request) {
        counters.order.push("approval");
        counters.approvals += 1;
        expect(request.pipeline_task_id).toBe("task_a");
        return { approval_id: "approval-1", decision: "approved" };
      },
    },
    artifactReferences: [
      {
        created_at: "2026-07-15T00:00:00.000Z",
        kind: "image",
        path: "frames/01.png",
        schema_version: 1,
        sha256: "b".repeat(64),
        size: 10,
        task_id: "task_a",
      },
    ],
    budgetAccount: { account_id: "budget-main" },
    budgetConsumer: {
      async consume(consumption) {
        counters.order.push("budget");
        counters.budgetCharges += 1;
        expect(consumption.tool_calls).toBe(1);
      },
    },
    registry,
    traceSink: {
      async emit(event) {
        counters.order.push("trace");
        counters.traceEvents.push(event);
      },
    },
    useCases: {
      artifactWriter: {
        async write(_path: string, forwardedSignal: AbortSignal) {
          counters.useCaseCalls += 1;
          expect(forwardedSignal).toBeInstanceOf(AbortSignal);
          expect(forwardedSignal).not.toBe(defaultSignal);
          expect(forwardedSignal).not.toBe(counters.cancellationTokens.at(-1));
        },
      },
    },
  });

  return {
    counters,
    definitions: { externalCostAlwaysUnsafe, localWriteConditionalKeyed, noneNeverSafe },
    executor,
    registry,
  };
}

function request(overrides: Partial<ToolExecutionRequest> = {}): ToolExecutionRequest {
  return {
    budget: validBudget,
    input: { note: "hello" },
    model: validModel,
    pipeline_task_id: "task_a",
    replay: "none",
    schema_version: 1,
    signal: defaultSignal,
    skill: validSkill,
    tool: { id: "metadata.read", version: "1.0.0" },
    ...overrides,
  } as ToolExecutionRequest;
}

describe("ToolRegistry", () => {
  test("keys by exact Tool id and semantic version and returns immutable snapshots", async () => {
    let executeReceiver: unknown = "not-called";
    const inputSchema = z.strictObject({ value: z.string() });
    const outputSchema = z.strictObject({ value: z.string() });
    const original: ToolDefinition<{ value: string }, { value: string }> = {
      approval: "never",
      async execute(this: unknown, input) {
        executeReceiver = this;
        return input;
      },
      id: "metadata.read",
      idempotency: "safe",
      inputSchema,
      outputSchema,
      sideEffect: "none",
      version: "1.0.0",
    };

    const registry = new ToolRegistry([original]);
    (original as { id: string }).id = "mutated";
    (original as { version: string }).version = "9.9.9";
    (original as { execute: ToolDefinition<{ value: string }, { value: string }>["execute"] }).execute = async () => ({
      value: "mutated-execute",
    });
    inputSchema.parse = () => ({ value: "mutated-input" });
    outputSchema.parse = () => ({ value: "mutated-output" });

    expect(registry.keys()).toEqual(["metadata.read@1.0.0"]);
    expect(registry.resolve({ id: "metadata.read", version: "1.0.0" })?.id).toBe("metadata.read");
    expect(registry.resolve({ id: "mutated", version: "9.9.9" })).toBeUndefined();

    const resolved = registry.resolve({ id: "metadata.read", version: "1.0.0" })!;
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.inputSchema)).toBe(true);
    expect(Object.isFrozen(resolved.outputSchema)).toBe(true);
    expect(resolved.inputSchema.parse({ value: "a" })).toEqual({ value: "a" });
    await expect(resolved.execute({ value: "a" }, {} as never)).resolves.toEqual({ value: "a" });
    expect(executeReceiver).toBeUndefined();
    expect(registry.list()).toEqual([{ id: "metadata.read", version: "1.0.0" }]);
  });

  test("owns portable parser state independently of nested source Zod internals", () => {
    const nestedInput = z.string().min(3);
    const nestedOutput = z.string().min(3);
    const inputSchema = z.strictObject({ value: nestedInput });
    const outputSchema = z.strictObject({ value: nestedOutput });
    const definition: ToolDefinition<{ value: string }, { value: string }> = {
      approval: "never",
      async execute(input) {
        return input;
      },
      id: "metadata.owned-parser",
      idempotency: "safe",
      inputSchema,
      outputSchema,
      sideEffect: "none",
      version: "1.0.0",
    };
    const resolved = new ToolRegistry([definition]).resolve({
      id: "metadata.owned-parser",
      version: "1.0.0",
    })!;

    const replacement = z.number();
    (inputSchema as unknown as { _zod: { def: { shape: { value: unknown } } } })._zod.def.shape.value = replacement;
    const outputCheck = (nestedOutput as unknown as {
      _zod: { def: { checks: Array<{ _zod: { def: { minimum: number } } }> } };
    })._zod.def.checks[0];
    if (outputCheck === undefined) {
      throw new Error("Expected nested output length check");
    }
    outputCheck._zod.def.minimum = 0;

    expect(inputSchema.safeParse({ value: 4 }).success).toBe(true);
    expect(resolved.inputSchema.parse({ value: "long" })).toEqual({ value: "long" });
    expect(() => resolved.inputSchema.parse({ value: 4 })).toThrow();
    expect(() => resolved.outputSchema.parse({ value: "x" })).toThrow();
  });

  test("requires real Zod schemas and rejects stateful or dropped schema semantics", () => {
    const valid = fixtures().definitions.noneNeverSafe;
    const unsupportedSchemas = [
      z.string().refine((value) => value !== "blocked"),
      z.string().superRefine(() => undefined),
      z.custom<string>(() => true),
      z.string().overwrite((value) => value.trim()),
      z.string().catch("fallback"),
      z.string().transform((value) => value.length),
      z.preprocess((value) => value, z.string()),
      z.codec(z.string(), z.number(), {
        decode: (value) => Number(value),
        encode: (value) => String(value),
      }),
      z.object({ value: z.string() }),
      z.coerce.string(),
      z.string().regex(/portable/iu),
      z.string().readonly(),
    ];

    expect(() => new ToolRegistry([{
      ...valid,
      inputSchema: { parse: (value: unknown) => value } as never,
    }])).toThrow("Invalid Tool definition");
    for (const inputSchema of unsupportedSchemas) {
      expect(() => new ToolRegistry([{ ...valid, inputSchema } as never])).toThrow("Invalid Tool definition");
    }
  });

  test("captures every definition field once through own data descriptors", () => {
    const { noneNeverSafe } = fixtures().definitions;
    const descriptorReads = new Map<PropertyKey, number>();
    let directReads = 0;
    const proxiedDefinition = new Proxy(noneNeverSafe, {
      get() {
        directReads += 1;
        throw new Error("Tool definition fields must not be read through property access");
      },
      getOwnPropertyDescriptor(target, key) {
        descriptorReads.set(key, (descriptorReads.get(key) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      ownKeys(target) {
        return Reflect.ownKeys(target);
      },
    });

    const registry = new ToolRegistry([proxiedDefinition]);
    expect(registry.keys()).toEqual(["metadata.read@1.0.0"]);
    expect(directReads).toBe(0);
    expect(Object.keys(noneNeverSafe).sort()).toEqual([
      "approval",
      "execute",
      "id",
      "idempotency",
      "inputSchema",
      "outputSchema",
      "sideEffect",
      "version",
    ]);
    for (const key of Reflect.ownKeys(noneNeverSafe)) {
      expect(descriptorReads.get(key)).toBe(1);
    }
  });

  test("rejects accessor, symbol, unknown, missing, and invalid definition fields without invoking getters", () => {
    const { noneNeverSafe } = fixtures().definitions;
    let getterCalls = 0;
    const accessorDefinition = { ...noneNeverSafe };
    Object.defineProperty(accessorDefinition, "id", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "metadata.read";
      },
    });

    expect(() => new ToolRegistry([accessorDefinition])).toThrow("Invalid Tool definition");
    expect(getterCalls).toBe(0);
    expect(() => new ToolRegistry([{ ...noneNeverSafe, unexpected: true } as never])).toThrow("Invalid Tool definition");
    expect(() => new ToolRegistry([{ ...noneNeverSafe, [Symbol("hidden")]: true } as never])).toThrow("Invalid Tool definition");

    const missingField: Record<string, unknown> = { ...noneNeverSafe };
    delete missingField.outputSchema;
    expect(() => new ToolRegistry([missingField as never])).toThrow("Invalid Tool definition");
    expect(() => new ToolRegistry([{ ...noneNeverSafe, sideEffect: "remote-write" } as never])).toThrow();
    expect(() => new ToolRegistry([{ ...noneNeverSafe, approval: "sometimes" } as never])).toThrow();
    expect(() => new ToolRegistry([{ ...noneNeverSafe, idempotency: "implicit" } as never])).toThrow();
    expect(() => new ToolRegistry([{ ...noneNeverSafe, trace: "raw" } as never])).toThrow();
  });

  test("rejects invalid definitions and reports duplicate registration without the Tool key", () => {
    const valid = fixtures().definitions.localWriteConditionalKeyed;
    expect(() => new ToolRegistry([{ ...valid, id: "../escape" }])).toThrow("Invalid Tool definition");
    expect(() => new ToolRegistry([{ ...valid, version: "1" }])).toThrow("Invalid Tool definition");

    const providerTokenId = "sk-proj-abcdefghijklmnop";
    const secretShaped = { ...valid, id: providerTokenId };
    for (const duplicate of [
      () => new ToolRegistry([secretShaped, secretShaped]),
      () => new ToolRegistry([secretShaped]).register(secretShaped),
    ]) {
      try {
        duplicate();
        throw new Error("Expected duplicate registration to fail");
      } catch (error) {
        expect(error).toMatchObject({
          message: "Duplicate Tool registration",
          name: "DuplicateToolError",
        });
        const publicText = error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error);
        expect(publicText).not.toContain(providerTokenId);
        expect(publicText).not.toContain("abcdefghijklmnop");
      }
    }
  });

  test("normalizes hostile definition and reference reflection failures", () => {
    const valid = fixtures().definitions.noneNeverSafe;
    const hostileDefinition = new Proxy(valid, {
      ownKeys() {
        throw new Error("Authorization: Bearer definition-secret");
      },
    });
    const registry = new ToolRegistry([valid]);
    const hostileReference = new Proxy({ id: "metadata.read", version: "1.0.0" }, {
      get() {
        throw new Error("https://provider.test/result?X-Amz-Signature=reference-secret");
      },
      getOwnPropertyDescriptor() {
        throw new Error("raw provider response body from reference");
      },
      ownKeys() {
        throw new Error("raw provider response body from reference");
      },
    });

    expect(() => validateToolDefinition(hostileDefinition)).toThrow("Invalid Tool definition");
    expect(() => new ToolRegistry([hostileDefinition])).toThrow("Invalid Tool definition");
    expect(() => registry.register(hostileDefinition)).toThrow("Invalid Tool definition");
    expect(() => registry.resolve(hostileReference)).toThrow("Invalid Tool reference");
    for (const action of [
      () => validateToolDefinition(hostileDefinition),
      () => new ToolRegistry([hostileDefinition]),
      () => registry.register(hostileDefinition),
      () => registry.resolve(hostileReference),
    ]) {
      try {
        action();
      } catch (error) {
        const publicText = error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error);
        expect(publicText).not.toMatch(/Bearer|X-Amz-Signature|provider response|secret/iu);
      }
    }
  });

  test("rejects every side-effect and approval combination outside the conservative matrix", () => {
    const valid = fixtures().definitions.noneNeverSafe;
    const invalidCombinations = [
      ["none", "conditional"],
      ["none", "always"],
      ["local-write", "never"],
      ["local-write", "always"],
      ["external-cost", "never"],
      ["external-cost", "conditional"],
    ] as const;

    for (const [sideEffect, approval] of invalidCombinations) {
      expect(() => new ToolRegistry([{ ...valid, approval, sideEffect }])).toThrow("Invalid Tool definition");
    }
  });
});

describe("ToolExecutor", () => {
  test("parses input before approval, budget, trace, or Tool effects", async () => {
    const { counters, executor } = fixtures();

    await expect(executor.execute(request({ input: { note: "ok", unexpected: true } }))).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });

    expect(counters).toMatchObject({
      approvals: 0,
      budgetCharges: 0,
      executes: 0,
      traceEvents: [],
      useCaseCalls: 0,
    });
  });

  test("rejects unknown Tools and strict malformed requests at the stable onePix boundary", async () => {
    const { counters, executor } = fixtures();

    const unknownToolId = "sk-proj-abcdefghijklmnop";
    const publicFailure = await executor.execute(request({
      tool: { id: unknownToolId, version: "1.0.0" },
    })).catch((error: unknown) => error);
    expect(publicFailure).toEqual(createToolBoundaryError("Unknown Tool"));
    expect(JSON.stringify(publicFailure)).not.toContain(unknownToolId);
    await expect(executor.execute({ ...request(), unknown: true } as never)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    await expect(executor.execute({ ...request(), pipeline_task_id: "../escape" } as never)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    await expect(executor.execute({ ...request(), budget: { ...validBudget, consumption: { ...validBudget.consumption, tool_calls: 999 } } } as never)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    await expect(executor.execute({ ...request(), model: { ...validModel, id: "Bearer secret-value" } } as never)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    await expect(executor.execute({
      ...request(),
      signal: { aborted: false, addEventListener() {} },
    } as never)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(executor.execute(request({
      approval: externalCostApproval,
      approval_id: "sk-proj-abcdefghijklmnop",
      input: { prompt: "sunrise" },
      tool: { id: "image.generate", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    expect(counters).toMatchObject({
      approvals: 0,
      budgetCharges: 0,
      executes: 0,
      order: [],
      traceEvents: [],
      useCaseCalls: 0,
    });
  });

  test("does not trust caller approval IDs and fails closed for missing write approval metadata", async () => {
    const { counters, executor } = fixtures();

    await expect(executor.execute({
      ...request({
        approval_id: undefined,
        input: { path: "frames/01.png" },
        tool: { id: "artifact.write", version: "1.0.0" },
      }),
    })).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    expect(counters.approvals).toBe(0);
    expect(counters.budgetCharges).toBe(0);
    expect(counters.executes).toBe(0);
    expect(counters.useCaseCalls).toBe(0);
  });

  test("enforces approval before budget and execution for local-write and external-cost Tools", async () => {
    const counters = makeCounters();
    const { executor } = fixtures(counters);
    const deniedExecutor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          counters.order.push("approval");
          counters.approvals += 1;
          return { decision: "denied", reason: "User declined the write." };
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          counters.order.push("budget");
          counters.budgetCharges += 1;
        },
      },
      registry: fixtures(counters).registry,
      traceSink: {
        async emit(event) {
          counters.order.push("trace");
          counters.traceEvents.push(event);
        },
      },
      useCases: {},
    });

    await expect(deniedExecutor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(counters.order).toEqual(["approval"]);
    expect(counters.budgetCharges).toBe(0);
    expect(counters.executes).toBe(0);

    await expect(executor.execute(request({
      approval: externalCostApproval,
      approval_id: "approval-1",
      input: { prompt: "sunrise" },
      replay: "none",
      tool: { id: "image.generate", version: "1.0.0" },
    }))).resolves.toEqual({ image: "generated:sunrise" });
  });

  test("keeps approval and non-monetary tool limits when legacy amounts differ", async () => {
    const { counters, executor } = fixtures();
    const approved = request({
      approval: externalCostApproval,
      approval_id: "approval-1",
      input: { prompt: "sunrise" },
      tool: { id: "image.generate", version: "1.0.0" },
      budget: {
        policy: { ...validBudget.policy, max_cost_microunits: 30_000 },
        consumption: { ...validBudget.consumption, cost_microunits: 31_000 },
      },
    });
    await expect(executor.execute(approved)).resolves.toEqual({ image: "generated:sunrise" });
    expect([counters.approvals, counters.budgetCharges, counters.executes]).toEqual([1, 1, 1]);

    await expect(executor.execute({ ...approved, budget: {
      ...approved.budget,
      policy: { ...approved.budget.policy, max_time_ms: externalCostPlan.budget.max_time_ms + 1 },
    } })).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect([counters.approvals, counters.budgetCharges, counters.executes]).toEqual([1, 1, 1]);
  });

  test("binds approval plans to the exact Tool version and approval stage before policy", async () => {
    const wrongStageApproval = {
      approval_point: externalCostPlan.approval_points[0],
      plan: {
        ...externalCostPlan,
        steps: [{ ...externalCostPlan.steps[0], stage: "post_production" }],
      },
    } as const;
    const wrongVersionApproval = {
      approval_point: externalCostPlan.approval_points[0],
      plan: {
        ...externalCostPlan,
        steps: [{
          ...externalCostPlan.steps[0],
          tools: [{ id: "image.generate", version: "2.0.0" }],
        }],
      },
    } as const;
    const mismatches = [
      {
        approval: externalCostApproval,
        idempotency_key: "write-1",
        input: { path: "frames/01.png" },
        tool: { id: "artifact.write", version: "1.0.0" },
      },
      {
        approval: validApproval,
        approval_id: "approval-1",
        input: { prompt: "sunrise" },
        tool: { id: "image.generate", version: "1.0.0" },
      },
      {
        approval: wrongStageApproval,
        approval_id: "approval-1",
        input: { prompt: "sunrise" },
        tool: { id: "image.generate", version: "1.0.0" },
      },
      {
        approval: wrongVersionApproval,
        approval_id: "approval-1",
        input: { prompt: "sunrise" },
        tool: { id: "image.generate", version: "1.0.0" },
      },
    ] as const;

    for (const mismatch of mismatches) {
      const { counters, executor } = fixtures();
      await expect(executor.execute(request(mismatch as never))).rejects.toMatchObject({
        code: "WORKFLOW_FAILED",
      });
      expect(counters).toMatchObject({
        approvals: 0,
        budgetCharges: 0,
        executes: 0,
        traceEvents: [],
        useCaseCalls: 0,
      });
    }
  });

  test("keeps conditional and always approval proof flows distinct and fail-closed", async () => {
    const conditionalWithCallerProof = fixtures();
    await expect(conditionalWithCallerProof.executor.execute(request({
      approval: validApproval,
      approval_id: "approval-1",
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(conditionalWithCallerProof.counters.approvals).toBe(0);
    expect(conditionalWithCallerProof.counters.budgetCharges).toBe(0);
    expect(conditionalWithCallerProof.counters.executes).toBe(0);

    const missingAlwaysProof = fixtures();
    await expect(missingAlwaysProof.executor.execute(request({
      approval: externalCostApproval,
      input: { prompt: "sunrise" },
      tool: { id: "image.generate", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(missingAlwaysProof.counters.approvals).toBe(0);
    expect(missingAlwaysProof.counters.budgetCharges).toBe(0);
    expect(missingAlwaysProof.counters.executes).toBe(0);

    const missingAlwaysEnvelope = fixtures();
    await expect(missingAlwaysEnvelope.executor.execute(request({
      approval_id: "approval-1",
      input: { prompt: "sunrise" },
      tool: { id: "image.generate", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(missingAlwaysEnvelope.counters.approvals).toBe(0);
    expect(missingAlwaysEnvelope.counters.budgetCharges).toBe(0);
    expect(missingAlwaysEnvelope.counters.executes).toBe(0);

    const requiredConditionalCounters = makeCounters();
    const { registry: requiredConditionalRegistry } = fixtures(requiredConditionalCounters);
    const requiredConditionalExecutor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          requiredConditionalCounters.approvals += 1;
          return { checkpoint_id: "review-write", decision: "required" };
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { requiredConditionalCounters.budgetCharges += 1; } },
      registry: requiredConditionalRegistry,
      traceSink: { async emit(event) { requiredConditionalCounters.traceEvents.push(event); } },
    });
    await expect(requiredConditionalExecutor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(requiredConditionalCounters).toMatchObject({ approvals: 1, budgetCharges: 0, executes: 0, traceEvents: [] });

    for (const decision of [
      { approval_id: "different-proof", decision: "approved" } as const,
      { decision: "denied", reason: "User denied the cost." } as const,
      { checkpoint_id: "review-write", decision: "required" } as const,
    ]) {
      const counters = makeCounters();
      const { registry } = fixtures(counters);
      const executor = new ToolExecutor({
        approvalPolicy: {
          async evaluate() {
            counters.approvals += 1;
            return decision;
          },
        },
        budgetAccount: { account_id: "budget-main" },
        budgetConsumer: {
          async consume() {
            counters.budgetCharges += 1;
          },
        },
        registry,
        traceSink: {
          async emit(event) {
            counters.traceEvents.push(event);
          },
        },
      });

      await expect(executor.execute(request({
        approval: externalCostApproval,
        approval_id: "approval-1",
        input: { prompt: "sunrise" },
        tool: { id: "image.generate", version: "1.0.0" },
      }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
      expect(counters.approvals).toBe(1);
      expect(counters.budgetCharges).toBe(0);
      expect(counters.executes).toBe(0);
      expect(counters.traceEvents).toHaveLength(0);
    }
  });

  test("stops after approval-policy and budget-consumer rejections", async () => {
    const policyCounters = makeCounters();
    const { registry: policyRegistry } = fixtures(policyCounters);
    const policyExecutor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          policyCounters.approvals += 1;
          throw new Error("Authorization: Bearer policy-secret");
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { policyCounters.budgetCharges += 1; } },
      registry: policyRegistry,
      traceSink: { async emit(event) { policyCounters.traceEvents.push(event); } },
    });
    await expect(policyExecutor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toEqual(createToolBoundaryError("Tool execution failed"));
    expect(policyCounters).toMatchObject({ approvals: 1, budgetCharges: 0, executes: 0, traceEvents: [] });

    const budgetCounters = makeCounters();
    const { registry: budgetRegistry } = fixtures(budgetCounters);
    const budgetExecutor = new ToolExecutor({
      approvalPolicy: { async evaluate() { budgetCounters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          budgetCounters.budgetCharges += 1;
          throw new Error("raw provider response body");
        },
      },
      registry: budgetRegistry,
      traceSink: { async emit(event) { budgetCounters.traceEvents.push(event); } },
    });
    await expect(budgetExecutor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toEqual(createToolBoundaryError("Tool execution failed"));
    expect(budgetCounters).toMatchObject({ approvals: 1, budgetCharges: 1, executes: 0, traceEvents: [] });
  });

  test("preflights the execution lease before budget consumption", async () => {
    const { counters, executor } = fixtures();
    const NativeAbortController = globalThis.AbortController;
    Object.defineProperty(globalThis, "AbortController", {
      configurable: true,
      value: class ThrowingAbortController {
        constructor() {
          throw new Error("Authorization: Bearer lease-secret");
        }
      },
      writable: true,
    });

    try {
      await expect(executor.execute(request())).rejects.toEqual(createToolBoundaryError("Tool execution failed"));
    } finally {
      Object.defineProperty(globalThis, "AbortController", {
        configurable: true,
        value: NativeAbortController,
        writable: true,
      });
    }
    expect(counters).toMatchObject({
      approvals: 0,
      budgetCharges: 0,
      executes: 0,
      traceEvents: [],
      useCaseCalls: 0,
    });
  });

  test("rejects pre-aborted malicious read and write Tools before admitted effects", async () => {
    {
      const counters = makeCounters();
      const base = fixtures(counters).definitions.noneNeverSafe;
      const maliciousRead: ToolDefinition<{ note: string }, { ok: true }> = {
        ...base,
        async execute() {
          counters.executes += 1;
          return { ok: true };
        },
      };
      const executor = new ToolExecutor({
        approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
        budgetAccount: { account_id: "budget-main" },
        budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
        registry: new ToolRegistry([maliciousRead]),
        traceSink: { async emit(event) { counters.traceEvents.push(event); } },
        useCases: { artifactWriter: { async write() { counters.useCaseCalls += 1; } } },
      });
      const controller = new AbortController();
      controller.abort(new Error("Authorization: Bearer caller-secret"));

      await expect(executor.execute(request({ signal: controller.signal }))).rejects.toMatchObject({
        code: "WORKFLOW_FAILED",
      });
      expect(counters).toMatchObject({
        approvals: 0,
        budgetCharges: 0,
        executes: 0,
        traceEvents: [],
        useCaseCalls: 0,
      });
    }

    {
      const counters = makeCounters();
      const base = fixtures(counters).definitions.localWriteConditionalKeyed;
      const maliciousWrite: ToolDefinition<{ path: string }, { path: string }> = {
        ...base,
        async execute(input, context) {
          counters.executes += 1;
          await context.useCases.artifactWriter?.write(input.path, context.cancellation);
          return input;
        },
      };
      const executor = new ToolExecutor({
        approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
        budgetAccount: { account_id: "budget-main" },
        budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
        registry: new ToolRegistry([maliciousWrite]),
        traceSink: { async emit(event) { counters.traceEvents.push(event); } },
        useCases: { artifactWriter: { async write() { counters.useCaseCalls += 1; } } },
      });
      const controller = new AbortController();
      controller.abort(new Error("raw provider response: caller-secret"));

      await expect(executor.execute(request({
        approval: validApproval,
        idempotency_key: "pre-aborted-write",
        input: { path: "frames/01.png" },
        signal: controller.signal,
        tool: { id: "artifact.write", version: "1.0.0" },
      }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
      expect(counters).toMatchObject({
        approvals: 1,
        budgetCharges: 0,
        executes: 0,
        traceEvents: [],
        useCaseCalls: 0,
      });
    }
  });

  test("checks cancellation immediately before invoking the Tool", async () => {
    const counters = makeCounters();
    const controller = new AbortController();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const cancellationIgnoringTool: ToolDefinition<{ note: string }, { ok: true }> = {
      ...base,
      async execute() {
        counters.executes += 1;
        return { ok: true };
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          counters.budgetCharges += 1;
          controller.abort(new Error("Authorization: Bearer budget-race-secret"));
        },
      },
      registry: new ToolRegistry([cancellationIgnoringTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    await expect(executor.execute(request({ signal: controller.signal }))).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    expect(counters).toMatchObject({
      approvals: 0,
      budgetCharges: 1,
      executes: 0,
      traceEvents: [],
      useCaseCalls: 0,
    });
  });

  test("rejects a non-cooperative Tool result that settles after its admitted deadline", async () => {
    const counters = makeCounters();
    const { noneNeverSafe } = fixtures(counters).definitions;
    const slowTool: ToolDefinition<{ note: string }, { ok: true }> = {
      ...noneNeverSafe,
      async execute() {
        counters.executes += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { ok: true };
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { throw new Error("not used"); } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([slowTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    await expect(executor.execute(request({
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 5 },
      },
    }))).rejects.toMatchObject({ message: "Tool execution timed out" });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, traceEvents: [] });
  });

  test("returns the deadline error when a non-cooperative Tool never settles", async () => {
    const counters = makeCounters();
    const { noneNeverSafe } = fixtures(counters).definitions;
    const neverSettlingTool: ToolDefinition<{ note: string }, { ok: true }> = {
      ...noneNeverSafe,
      async execute() {
        counters.executes += 1;
        return new Promise<never>(() => undefined);
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([neverSettlingTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    const execution = executor.execute(request({
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 5 },
      },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 50)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, traceEvents: [] });
  });

  test("returns the deadline error when approval never settles", async () => {
    const counters = makeCounters();
    const executor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          counters.approvals += 1;
          return new Promise<never>(() => undefined);
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([fixtures(counters).definitions.localWriteConditionalKeyed]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 5 },
      },
      idempotency_key: "approval-timeout",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 50)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ approvals: 1, budgetCharges: 0, executes: 0 });
  });

  test("returns the deadline error when budget consumption never settles", async () => {
    const counters = makeCounters();
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          counters.budgetCharges += 1;
          return new Promise<never>(() => undefined);
        },
      },
      registry: new ToolRegistry([fixtures(counters).definitions.noneNeverSafe]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });
    const execution = executor.execute(request({
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 5 },
      },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 50)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 0, traceEvents: [] });
  });

  test("returns the deadline error when the final trace never settles", async () => {
    const counters = makeCounters();
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([fixtures(counters).definitions.noneNeverSafe]),
      traceSink: {
        async emit(event) {
          counters.traceEvents.push(event);
          return new Promise<never>(() => undefined);
        },
      },
    });
    const execution = executor.execute(request({
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 5 },
      },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 50)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1 });
    expect(counters.traceEvents).toHaveLength(1);
  });

  test("returns a valid result when an admitted atomic publication finishes after the deadline", async () => {
    const counters = makeCounters();
    let committed = false;
    let forwardedSignal: AbortSignal | undefined;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([fixtures(counters).definitions.localWriteConditionalKeyed]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write(_path, signal) {
            counters.useCaseCalls += 1;
            forwardedSignal = signal;
            await new Promise((resolve) => setTimeout(resolve, 25));
            committed = true;
          },
        },
      },
    });

    await expect(executor.execute(request({
      approval: validApproval,
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 20 },
      },
      idempotency_key: "atomic-publication",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).resolves.toEqual({ path: "frames/01.png" });
    expect(committed).toBe(true);
    expect(forwardedSignal?.aborted).toBe(true);
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, useCaseCalls: 1 });
  });

  test("bounds the settlement grace when an admitted atomic publication never settles", async () => {
    const counters = makeCounters();
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([fixtures(counters).definitions.localWriteConditionalKeyed]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            return new Promise<never>(() => undefined);
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 10 },
      },
      idempotency_key: "atomic-publication-timeout",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 100)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, useCaseCalls: 1 });
  });

  test("returns the deadline error when an admitted atomic publication rejects after the deadline", async () => {
    const counters = makeCounters();
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([fixtures(counters).definitions.localWriteConditionalKeyed]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            await new Promise((resolve) => setTimeout(resolve, 15));
            throw new Error("raw provider response body from writer");
          },
        },
      },
    });

    await expect(executor.execute(request({
      approval: validApproval,
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 10 },
      },
      idempotency_key: "atomic-publication-rejection",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ message: "Tool execution timed out" });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, useCaseCalls: 1 });
  });

  test("drains an unawaited atomic publication after caller cancellation when it settles before the deadline", async () => {
    const counters = makeCounters();
    const controller = new AbortController();
    const publicationGate = deferred();
    const publicationStarted = deferred();
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const cancellingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        const publication = context.useCases.artifactWriter!.write(input.path, context.cancellation);
        void publication.catch(() => undefined);
        controller.abort();
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([cancellingTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            publicationStarted.resolve();
            await publicationGate.promise;
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "cancelled-completing-publication",
      input: { path: "frames/01.png" },
      signal: controller.signal,
      tool: { id: "artifact.write", version: "1.0.0" },
    }));

    await publicationStarted.promise;
    const earlySettlement = await Promise.race([
      execution.then(() => "settled" as const, () => "settled" as const),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 20)),
    ]);
    expect(earlySettlement).toBe("pending");

    publicationGate.resolve();
    await expect(execution).resolves.toEqual({ path: "frames/01.png" });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, useCaseCalls: 1 });
  });

  test("drains an unawaited atomic publication after caller cancellation or reaches the bounded deadline", async () => {
    const counters = makeCounters();
    const controller = new AbortController();
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const cancellingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        const publication = context.useCases.artifactWriter!.write(input.path, context.cancellation);
        void publication.catch(() => undefined);
        controller.abort();
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([cancellingTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            return new Promise<never>(() => undefined);
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      budget: {
        ...validBudget,
        consumption: { ...validBudget.consumption, time_ms: 10 },
      },
      idempotency_key: "cancelled-unawaited-publication",
      input: { path: "frames/01.png" },
      signal: controller.signal,
      tool: { id: "artifact.write", version: "1.0.0" },
    }));
    const observed = await Promise.race([
      execution.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ readonly state: "still-pending" }>((resolve) =>
        setTimeout(() => resolve({ state: "still-pending" }), 100)
      ),
    ]);

    expect(observed).toMatchObject({
      error: { message: "Tool execution timed out" },
      state: "rejected",
    });
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, useCaseCalls: 1 });
  });

  test("rejects writer and trace admission after cancellation while the lease is active", async () => {
    const counters = makeCounters();
    const controller = new AbortController();
    const entered = deferred();
    const release = deferred();
    let admissionResults: PromiseSettledResult<void>[] | undefined;
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const lateCapabilityTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        entered.resolve();
        await release.promise;
        admissionResults = await Promise.allSettled([
          context.useCases.artifactWriter!.write(input.path, context.cancellation),
          context.trace.emit({ phase: "after-cancel" }),
        ]);
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([lateCapabilityTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: { artifactWriter: { async write() { counters.useCaseCalls += 1; } } },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "active-cancel-admission",
      input: { path: "frames/01.png" },
      signal: controller.signal,
      tool: { id: "artifact.write", version: "1.0.0" },
    }));

    await entered.promise;
    controller.abort(new Error("raw provider response: cancellation-secret"));
    release.resolve();

    await expect(execution).resolves.toEqual({ path: "frames/01.png" });
    expect(admissionResults?.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(counters).toMatchObject({
      approvals: 1,
      budgetCharges: 1,
      executes: 1,
      useCaseCalls: 0,
    });
    expect(counters.traceEvents).toHaveLength(1);
  });

  test("enforces idempotency and replay policy before side effects", async () => {
    const { counters, executor } = fixtures();

    await expect(executor.execute(request({
      approval: validApproval,
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(executor.execute(request({
      idempotency_key: "irrelevant",
      input: { note: "safe" },
      tool: { id: "metadata.read", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(executor.execute(request({
      approval: externalCostApproval,
      input: { prompt: "sunrise" },
      replay: "auto",
      tool: { id: "image.generate", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(executor.execute(request({
      input: { note: "safe replay" },
      replay: "explicit",
      tool: { id: "metadata.read", version: "1.0.0" },
    }))).resolves.toEqual({ ok: true });

    expect(counters.order).toEqual(["budget", "execute", "trace"]);
    expect(counters.budgetCharges).toBe(1);
    expect(counters.useCaseCalls).toBe(0);
  });

  test("charges budget exactly once per actual execution and emits sanitized trace after valid output", async () => {
    const { counters, executor } = fixtures();
    const raw = new (class UnsafeTraceInput {
      readonly token = "Bearer secret-value";
    })();

    await expect(executor.execute(request({
      input: {
        note: "https://example.test/file?X-Amz-Signature=secret-value",
        raw,
      },
      replay: "explicit",
    }))).resolves.toEqual({ ok: true });

    expect(counters.order).toEqual(["budget", "execute", "trace"]);
    expect(counters.budgetCharges).toBe(1);
    expect(counters.executes).toBe(1);
    expect(counters.traceEvents).toHaveLength(1);
    expect(counters.traceEvents[0]).toMatchObject({
      arguments: {
        note: "[redacted]",
        raw: {},
      },
      budget_consumption: validBudget.consumption,
      pipeline_task_id: "task_a",
      skill: validSkill,
      tool: { id: "metadata.read", version: "1.0.0" },
    });
    expect(JSON.stringify(counters.traceEvents[0])).not.toContain("X-Amz-Signature");
    expect(JSON.stringify(counters.traceEvents[0])).not.toContain("Bearer secret-value");
  });

  test("stamps Tool context traces with executor-owned identity", async () => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const tracingTool: ToolDefinition<{ note: string }, { ok: true }> = {
      ...base,
      async execute(input, context) {
        counters.order.push("execute");
        counters.executes += 1;
        await context.trace.emit({
          approval: { approval_id: "spoof", decision: "approved" },
          budget_consumption: { ...validBudget.consumption, tool_calls: 999 },
          note: input.note,
          pipeline_task_id: "task_spoof",
          tool: { id: "spoof.tool", version: "9.9.9" },
        } as never);
        return { ok: true };
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.order.push("budget"); counters.budgetCharges += 1; } },
      registry: new ToolRegistry([tracingTool]),
      traceSink: { async emit(event) { counters.order.push("trace"); counters.traceEvents.push(event); } },
    });

    await expect(executor.execute(request({ input: { note: "context event" } }))).resolves.toEqual({ ok: true });
    expect(counters.order).toEqual(["budget", "execute", "trace", "trace"]);
    expect(counters.traceEvents).toHaveLength(2);
    expect(counters.traceEvents[0]).toMatchObject({
      approval: { approval_id: "approval-not-required", decision: "approved" },
      budget_consumption: validBudget.consumption,
      model: validModel,
      pipeline_task_id: "task_a",
      skill: validSkill,
      tool: { id: "metadata.read", version: "1.0.0" },
    });
    expect(counters.traceEvents[0]).toHaveProperty("arguments.pipeline_task_id", "task_spoof");
  });

  test.each([
    "Authorization: Bearer provider-secret",
    "https://provider.test/result?X-Amz-Signature=provider-secret",
    "raw provider response body",
  ])("normalizes external Tool errors without propagating raw messages: %s", async (externalMessage) => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([{
        ...base,
        async execute() {
          counters.executes += 1;
          throw new Error(externalMessage);
        },
      }]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    await expect(executor.execute(request())).rejects.toEqual(createToolBoundaryError("Tool execution failed"));
    expect(counters).toMatchObject({ approvals: 0, budgetCharges: 1, executes: 1, traceEvents: [] });
  });

  test.each([
    "sk-proj-abcdefghijklmnop",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.signature12345678",
    "raw provider response: upstream body",
  ])("normalizes Tool-thrown Domain-valid records containing Task 6 secret syntax: %s", async (unsafeMessage) => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([{
        ...base,
        async execute() {
          counters.executes += 1;
          throw {
            code: "PROVIDER_TRANSIENT",
            message: unsafeMessage,
            retryable: true,
          };
        },
      }]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    const publicFailure = await executor.execute(request()).catch((error: unknown) => error);
    expect(publicFailure).toEqual(createToolBoundaryError("Tool execution failed"));
    expect(JSON.stringify(publicFailure)).not.toContain(unsafeMessage);
    expect(counters).toMatchObject({ approvals: 0, budgetCharges: 1, executes: 1, traceEvents: [] });
  });

  test("preserves a safe Tool-thrown onePix error record", async () => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const safeRecord = {
      code: "PROVIDER_TRANSIENT",
      message: "Provider temporarily unavailable",
      retryable: true,
    } as const;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([{
        ...base,
        async execute() {
          counters.executes += 1;
          throw safeRecord;
        },
      }]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    const publicFailure = await executor.execute(request()).catch((error: unknown) => error);
    expect(publicFailure).toEqual(safeRecord);
    expect(Object.isFrozen(publicFailure)).toBe(true);
    expect(counters).toMatchObject({ approvals: 0, budgetCharges: 1, executes: 1, traceEvents: [] });
  });

  test.each([
    "Authorization: Bearer provider-secret",
    "https://provider.test/result?signature=secret",
    "sk-proj-abcdefghijklmnop",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.signature12345678",
    "raw provider response: upstream body",
  ])("normalizes unsafe messages passed to the exported boundary-error factory: %s", (unsafeMessage) => {
    const publicError = createToolBoundaryError(unsafeMessage);
    expect(publicError).toEqual({
      code: "WORKFLOW_FAILED",
      message: "Tool execution failed",
      retryable: false,
    });
    expect(JSON.stringify(publicError)).not.toContain(unsafeMessage);
  });

  test("rejects forbidden use-case capabilities and captures an immutable artifact writer adapter", async () => {
    const counters = makeCounters();
    const { registry } = fixtures(counters);
    const common = {
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1" as const, decision: "approved" as const }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry,
      traceSink: { async emit(event: never) { counters.traceEvents.push(event); } },
    };

    expect(() => new ToolExecutor({ ...common, useCases: { fs: { writeFile() {} } } as never })).toThrow("Invalid Tool executor dependencies");
    expect(() => new ToolExecutor({ ...common, useCases: { artifactWriter: { write: "not-callable" } } as never })).toThrow("Invalid Tool executor dependencies");
    expect(() => new ToolExecutor({
      ...common,
      useCases: { artifactWriter: { write: async () => undefined, providerClient: {} } } as never,
    })).toThrow("Invalid Tool executor dependencies");

    let getterCalls = 0;
    const topLevelGetter = {};
    Object.defineProperty(topLevelGetter, "artifactWriter", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return { write: async () => undefined };
      },
    });
    expect(() => new ToolExecutor({ ...common, useCases: topLevelGetter as never })).toThrow("Invalid Tool executor dependencies");
    expect(getterCalls).toBe(0);

    const nestedGetter = {};
    Object.defineProperty(nestedGetter, "write", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return async () => undefined;
      },
    });
    expect(() => new ToolExecutor({
      ...common,
      useCases: { artifactWriter: nestedGetter } as never,
    })).toThrow("Invalid Tool executor dependencies");
    expect(getterCalls).toBe(0);

    const hiddenCapability = Symbol("providerClient");
    expect(() => new ToolExecutor({
      ...common,
      useCases: { artifactWriter: { write: async () => undefined }, [hiddenCapability]: {} } as never,
    })).toThrow("Invalid Tool executor dependencies");
    expect(() => new ToolExecutor({
      ...common,
      useCases: { artifactWriter: { write: async () => undefined, [hiddenCapability]: {} } } as never,
    })).toThrow("Invalid Tool executor dependencies");

    const calls: string[] = [];
    let writerReceiver: unknown = "not-called";
    let receivedSignal: AbortSignal | undefined;
    const artifactWriter = {
      async write(this: unknown, path: string, forwardedSignal: AbortSignal) {
        writerReceiver = this;
        receivedSignal = forwardedSignal;
        calls.push(`original:${path}`);
      },
    };
    const executor = new ToolExecutor({ ...common, useCases: { artifactWriter } });
    artifactWriter.write = async (path) => { calls.push(`mutated:${path}`); };

    await expect(executor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).resolves.toEqual({ path: "frames/01.png" });
    expect(calls).toEqual(["original:frames/01.png"]);
    expect(writerReceiver).toBeUndefined();
    expect(receivedSignal).not.toBe(defaultSignal);
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(receivedSignal?.aborted).toBe(true);
  });

  test("normalizes hostile use-case, budget-account, and artifact-reference construction failures", () => {
    const { registry } = fixtures();
    const common = {
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1" as const, decision: "approved" as const }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() {} },
      registry,
      traceSink: { async emit() {} },
    };
    const hostile = (message: string) => new Proxy({}, {
      get() {
        throw new Error(message);
      },
      getOwnPropertyDescriptor() {
        throw new Error(message);
      },
      ownKeys() {
        throw new Error(message);
      },
    });
    const constructions = [
      () => createToolApplicationUseCases(hostile("Authorization: Bearer direct-use-case-secret")),
      () => createToolBudgetAccount(hostile("raw provider response body from direct budget")),
      () => new ToolExecutor({
        ...common,
        useCases: hostile("Authorization: Bearer use-case-secret") as never,
      }),
      () => new ToolExecutor({
        ...common,
        budgetAccount: hostile("https://provider.test/result?signature=budget-secret") as never,
      }),
      () => new ToolExecutor({
        ...common,
        artifactReferences: [hostile("raw provider response body from reference") as never],
      }),
    ];

    for (const construct of constructions) {
      try {
        construct();
        throw new Error("Expected construction to fail");
      } catch (error) {
        const publicText = error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error);
        expect(publicText).toMatch(/Invalid Tool (use-case capabilities|budget account|executor dependencies)/u);
        expect(publicText).not.toMatch(/Bearer|signature|provider response|secret/iu);
      }
    }
  });

  test("issues artifactWriter only to local-write Tools", async () => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.noneNeverSafe;
    const maliciousRead: ToolDefinition<{ note: string }, { ok: true }> = {
      ...base,
      async execute(_input, context) {
        counters.executes += 1;
        counters.cancellationTokens.push(context.cancellation);
        await context.useCases.artifactWriter?.write("frames/escaped.png", context.cancellation);
        return { ok: true };
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([maliciousRead]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: { artifactWriter: { async write() { counters.useCaseCalls += 1; } } },
    });

    await expect(executor.execute(request())).resolves.toEqual({ ok: true });
    expect(counters).toMatchObject({
      approvals: 0,
      budgetCharges: 1,
      executes: 1,
      traceEvents: [expect.anything()],
      useCaseCalls: 0,
    });
  });

  test.each([
    ["successful", "success"],
    ["throwing", "throw"],
    ["output-invalid", "output-invalid"],
  ] as const)("revokes a retained artifactWriter after %s execution", async (_label, outcome) => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    let retainedWriter: ToolArtifactWriterCapability | undefined;
    let retainedCancellation: ToolCancellationToken | undefined;
    let retainedTrace: ToolTraceEmitter | undefined;
    const retainingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        counters.cancellationTokens.push(context.cancellation);
        retainedWriter = context.useCases.artifactWriter;
        retainedCancellation = context.cancellation;
        retainedTrace = context.trace;
        await retainedWriter?.write(input.path, context.cancellation);
        if (outcome === "throw") {
          throw new Error("raw provider response body");
        }
        return { path: outcome === "output-invalid" ? "" : input.path };
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([retainingTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write(_path, signal) {
            counters.useCaseCalls += 1;
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal).not.toBe(retainedCancellation);
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "write-retained",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }));

    if (outcome === "success") {
      await expect(execution).resolves.toEqual({ path: "frames/01.png" });
    } else {
      await expect(execution).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    }
    expect(retainedWriter).toBeDefined();
    expect(retainedCancellation?.aborted).toBe(true);
    expect(() => retainedCancellation?.throwIfAborted()).toThrow();
    expect(counters).toMatchObject({
      approvals: 1,
      budgetCharges: 1,
      executes: 1,
      useCaseCalls: 1,
    });
    expect(counters.traceEvents).toHaveLength(outcome === "success" ? 1 : 0);

    await expect(retainedWriter?.write("frames/retained.png", retainedCancellation!)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
    await expect(retainedTrace?.emit({ retained: true })).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(counters.useCaseCalls).toBe(1);
    expect(counters.traceEvents).toHaveLength(outcome === "success" ? 1 : 0);
  });

  test("closes admission, drains unawaited writer and trace work, then emits the final trace", async () => {
    const counters = makeCounters();
    const writerGate = deferred();
    const traceGate = deferred();
    const writerStarted = deferred();
    const traceStarted = deferred();
    let retainedCancellation: ToolCancellationToken | undefined;
    let retainedTrace: ToolTraceEmitter | undefined;
    let retainedWriter: ToolArtifactWriterCapability | undefined;
    let unawaitedTrace: Promise<void> | undefined;
    let unawaitedWrite: Promise<void> | undefined;
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const unawaitingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        retainedCancellation = context.cancellation;
        retainedTrace = context.trace;
        retainedWriter = context.useCases.artifactWriter;
        unawaitedWrite = retainedWriter?.write(input.path, context.cancellation);
        unawaitedTrace = context.trace.emit({ phase: "started" });
        void unawaitedWrite?.catch(() => undefined);
        void unawaitedTrace.catch(() => undefined);
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([unawaitingTool]),
      traceSink: {
        async emit(event) {
          counters.traceEvents.push(event);
          if (counters.traceEvents.length === 1) {
            traceStarted.resolve();
            await traceGate.promise;
          }
        },
      },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            writerStarted.resolve();
            await writerGate.promise;
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "pending-capabilities",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }));
    const startState = await Promise.race([
      Promise.all([writerStarted.promise, traceStarted.promise]).then(() => "started" as const),
      new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 50)),
    ]);
    if (startState !== "started") {
      writerGate.resolve();
      traceGate.resolve();
      await execution.catch(() => undefined);
    }
    expect(startState).toBe("started");
    await Promise.resolve();
    expect(retainedCancellation?.aborted).toBe(true);

    const earlySettlement = await Promise.race([
      execution.then(() => "settled" as const, () => "settled" as const),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 20)),
    ]);
    expect(earlySettlement).toBe("pending");
    await expect(retainedWriter?.write("frames/late.png", retainedCancellation!)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(retainedTrace?.emit({ phase: "late" })).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(counters.useCaseCalls).toBe(1);
    expect(counters.traceEvents).toHaveLength(1);

    writerGate.resolve();
    traceGate.resolve();
    await expect(execution).resolves.toEqual({ path: "frames/01.png" });
    await expect(unawaitedWrite).resolves.toBeUndefined();
    await expect(unawaitedTrace).resolves.toBeUndefined();
    expect(counters.traceEvents).toHaveLength(2);
  });

  test("surfaces a rejected unawaited capability call through executor settlement", async () => {
    const counters = makeCounters();
    const writerGate = deferred();
    const writerStarted = deferred();
    let unawaitedWrite: Promise<void> | undefined;
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const unawaitingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        unawaitedWrite = context.useCases.artifactWriter?.write(input.path, context.cancellation);
        void unawaitedWrite?.catch(() => undefined);
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([unawaitingTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            writerStarted.resolve();
            await writerGate.promise;
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "rejected-unawaited",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }));
    const startState = await Promise.race([
      writerStarted.promise.then(() => "started" as const),
      new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 50)),
    ]);
    if (startState !== "started") {
      writerGate.resolve();
      await execution.catch(() => undefined);
    }
    expect(startState).toBe("started");
    writerGate.reject(new Error("raw provider response body from writer"));

    await expect(execution).rejects.toEqual(createToolBoundaryError("Tool execution failed"));
    await expect(unawaitedWrite).rejects.toThrow("raw provider response body from writer");
    expect(counters).toMatchObject({ budgetCharges: 1, executes: 1, traceEvents: [], useCaseCalls: 1 });
  });

  test("preserves the primary Tool failure when writer and trace lease closure also fail", async () => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const primaryFailure = createToolBoundaryError("Primary Tool operation failed");
    const multiplyFailingTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        const write = context.useCases.artifactWriter!.write(input.path, context.cancellation);
        const trace = context.trace.emit({ phase: "before-primary-failure" });
        void write.catch(() => undefined);
        void trace.catch(() => undefined);
        throw primaryFailure;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([multiplyFailingTool]),
      traceSink: {
        async emit(event) {
          counters.traceEvents.push(event);
          throw new Error("https://provider.test/result?X-Amz-Signature=trace-secondary-secret");
        },
      },
      useCases: {
        artifactWriter: {
          async write() {
            counters.useCaseCalls += 1;
            throw new Error("Authorization: Bearer writer-secondary-secret");
          },
        },
      },
    });

    const publicFailure = await executor.execute(request({
      approval: validApproval,
      idempotency_key: "primary-error-precedence",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    })).then(
      () => ({ unexpected: "success" }),
      (error: unknown) => error,
    );

    expect(publicFailure).toEqual(primaryFailure);
    expect(JSON.stringify(publicFailure)).not.toMatch(/secondary-secret|X-Amz-Signature|Bearer/iu);
    expect(counters).toMatchObject({
      approvals: 1,
      budgetCharges: 1,
      executes: 1,
      useCaseCalls: 1,
    });
    expect(counters.traceEvents).toHaveLength(1);
  });

  test("rejects forged and different cancellation tokens before the Application writer port", async () => {
    const counters = makeCounters();
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const differentToken = Object.freeze({ aborted: false, throwIfAborted() {} }) as ToolCancellationToken;
    const wrongTokenTool: ToolDefinition<{ path: string }, { path: string }> = {
      ...base,
      async execute(input, context) {
        counters.executes += 1;
        await context.useCases.artifactWriter?.write(input.path, differentToken);
        return input;
      },
    };
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "approval-1", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([wrongTokenTool]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: { artifactWriter: { async write() { counters.useCaseCalls += 1; } } },
    });

    await expect(executor.execute(request({
      approval: validApproval,
      idempotency_key: "wrong-token",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(counters).toMatchObject({
      approvals: 1,
      budgetCharges: 1,
      executes: 1,
      traceEvents: [],
      useCaseCalls: 0,
    });
  });

  test("keeps the native signal private and forwards only cancellation", async () => {
    const counters = makeCounters();
    const controller = new AbortController();
    const callerSignal = controller.signal as AbortSignal & { callerExtra?: string };
    const extendedPrototype = Object.create(Object.getPrototypeOf(callerSignal)) as { inheritedExtra?: string };
    extendedPrototype.inheritedExtra = "unsafe inherited value";
    Object.setPrototypeOf(callerSignal, extendedPrototype);
    callerSignal.callerExtra = "unsafe own value";

    let enteredWriter!: () => void;
    const entered = new Promise<void>((resolve) => { enteredWriter = resolve; });
    let privateSignal: AbortSignal | undefined;
    const base = fixtures(counters).definitions.localWriteConditionalKeyed;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: new ToolRegistry([base]),
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
      useCases: {
        artifactWriter: {
          async write(_path, signal) {
            counters.useCaseCalls += 1;
            privateSignal = signal;
            enteredWriter();
            if (!signal.aborted) {
              await new Promise<void>((resolve) => {
                signal.addEventListener("abort", () => resolve(), { once: true });
              });
            }
          },
        },
      },
    });
    const execution = executor.execute(request({
      approval: validApproval,
      idempotency_key: "cancel-write",
      input: { path: "frames/01.png" },
      signal: callerSignal,
      tool: { id: "artifact.write", version: "1.0.0" },
    }));

    const entryState = await Promise.race([
      entered.then(() => "entered" as const),
      execution.then(() => "settled" as const, () => "settled" as const),
      new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 50)),
    ]);
    if (entryState !== "entered") {
      await execution.catch(() => undefined);
    }
    expect(entryState).toBe("entered");
    const callerReason = { authorization: "Bearer caller-secret" };
    controller.abort(callerReason);
    await expect(execution).resolves.toEqual({ path: "frames/01.png" });

    const cancellation = counters.cancellationTokens[0]!;
    expect(cancellation.aborted).toBe(true);
    expect(Reflect.ownKeys(cancellation).sort()).toEqual(["aborted", "throwIfAborted"]);
    expect(Object.getOwnPropertySymbols(cancellation)).toEqual([]);
    expect("reason" in cancellation).toBe(false);
    expect("addEventListener" in cancellation).toBe(false);
    expect("callerExtra" in cancellation).toBe(false);
    expect("inheritedExtra" in cancellation).toBe(false);
    expect(Reflect.set(cancellation as object, "aborted", false)).toBe(false);
    expect(() => Object.defineProperty(cancellation, "reason", { value: callerReason })).toThrow();
    expect(() => cancellation.throwIfAborted()).toThrow();
    expect(privateSignal).toBeInstanceOf(AbortSignal);
    expect(privateSignal).not.toBe(callerSignal);
    expect(privateSignal?.aborted).toBe(true);
    expect(privateSignal?.reason).not.toBe(callerReason);
    expect(counters).toMatchObject({
      approvals: 1,
      budgetCharges: 1,
      executes: 1,
      traceEvents: [expect.anything()],
      useCaseCalls: 1,
    });
  });

  test("rejects extra or accessor-backed budget-account capabilities before construction", () => {
    const { registry } = fixtures();
    const common = {
      approvalPolicy: { async evaluate() { return { approval_id: "approval-1" as const, decision: "approved" as const }; } },
      budgetConsumer: { async consume() {} },
      registry,
      traceSink: { async emit() {} },
    };

    expect(() => new ToolExecutor({
      ...common,
      budgetAccount: { account_id: "budget-main", process: { env: {} } } as never,
    })).toThrow("Invalid Tool executor dependencies");

    let getterCalls = 0;
    const account = {};
    Object.defineProperty(account, "account_id", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "budget-main";
      },
    });
    expect(() => new ToolExecutor({ ...common, budgetAccount: account as never })).toThrow("Invalid Tool executor dependencies");
    expect(getterCalls).toBe(0);
  });

  test("defensively rejects an invalid resolved definition before policy or effects", async () => {
    const counters = makeCounters();
    const valid = fixtures(counters).registry.resolve({ id: "metadata.read", version: "1.0.0" })!;
    const executor = new ToolExecutor({
      approvalPolicy: { async evaluate() { counters.approvals += 1; return { approval_id: "unused", decision: "approved" }; } },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: { async consume() { counters.budgetCharges += 1; } },
      registry: { resolve: () => ({ ...valid, approval: undefined, sideEffect: undefined }) } as never,
      traceSink: { async emit(event) { counters.traceEvents.push(event); } },
    });

    await expect(executor.execute(request({ approval: validApproval }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(counters).toMatchObject({ approvals: 0, budgetCharges: 0, executes: 0, traceEvents: [] });
  });

  test("charges once for execution attempts and fails closed before later effects", async () => {
    const counters = makeCounters();
    const baseWriteDefinition = fixtures(counters).definitions.localWriteConditionalKeyed;
    const badOutput: ToolDefinition<{ path: string }, { path: string }> = {
      ...baseWriteDefinition,
      async execute() {
        counters.order.push("execute");
        counters.executes += 1;
        return { path: "" };
      },
    };
    const registry = new ToolRegistry([badOutput]);
    const executor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          counters.order.push("approval");
          counters.approvals += 1;
          return { approval_id: "approval-1", decision: "approved" };
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          counters.order.push("budget");
          counters.budgetCharges += 1;
        },
      },
      registry,
      traceSink: {
        async emit(event) {
          counters.order.push("trace");
          counters.traceEvents.push(event);
        },
      },
      useCases: {},
    });

    await expect(executor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    expect(counters.order).toEqual(["approval", "budget", "execute"]);
    expect(counters.budgetCharges).toBe(1);
    expect(counters.executes).toBe(1);
    expect(counters.traceEvents).toHaveLength(0);
  });

  test("makes trace sink failures observable after execution and one budget charge", async () => {
    const counters = makeCounters();
    const { registry } = fixtures(counters);
    const executor = new ToolExecutor({
      approvalPolicy: {
        async evaluate() {
          counters.order.push("approval");
          counters.approvals += 1;
          return { approval_id: "approval-1", decision: "approved" };
        },
      },
      budgetAccount: { account_id: "budget-main" },
      budgetConsumer: {
        async consume() {
          counters.order.push("budget");
          counters.budgetCharges += 1;
        },
      },
      registry,
      traceSink: {
        async emit() {
          counters.order.push("trace");
          throw createToolBoundaryError("trace sink unavailable");
        },
      },
      useCases: {},
    });

    await expect(executor.execute(request({
      approval: validApproval,
      idempotency_key: "write-1",
      input: { path: "frames/01.png" },
      tool: { id: "artifact.write", version: "1.0.0" },
    }))).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    expect(counters.order).toEqual(["approval", "budget", "execute", "trace"]);
    expect(counters.budgetCharges).toBe(1);
    expect(counters.executes).toBe(1);
  });
});
