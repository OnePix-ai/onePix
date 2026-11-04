import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  agentContextSchema,
  agentPlanRequestSchema,
  agentTraceSchema,
  approvalDecisionSchema,
  approvalRequestSchema,
  budgetConsumptionSchema,
  budgetPolicySchema,
  creativePlanSchema,
  NullAgentRuntime,
  preflightSafeJsonValue,
  validateAgentPlanResultForContext,
  validateBudgetConsumptionAgainstPolicy,
  portableJsonSchemaSchema,
} from "@onepix/agent-contracts";

const composedSafetyOptions = {
  maxArrayItems: 64,
  maxDepth: 32,
  maxNodes: 512,
  maxObjectKeys: 64,
  maxSerializedBytes: 65_536,
  maxStringBytes: 65_536,
} as const;

const packageJsonPath = fileURLToPath(new URL("../package.json", import.meta.url));
const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
  dependencies?: Record<string, string>;
};

const validPlan = {
  approval_points: [
    {
      checkpoint_id: "review-assets",
      description: "Review produced assets before post-production.",
      stage: "produce_assets",
    },
  ],
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 25_000,
    max_time_ms: 60_000,
    max_tool_calls: 2,
  },
  capability_requirements: ["image-generation", "voiceover"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  estimates: {
    approval_points: 1,
    cost_microunits: 10_000,
    time_ms: 30_000,
    tool_calls: 2,
  },
  max_steps: 2,
  pipeline: { id: "short.video", version: "1.0.0" },
  schema_version: 1,
  steps: [
    {
      description: "Generate the first storyboard image.",
      id: "generate-image",
      stage: "generate_content",
      tools: [{ id: "image.generate", version: "1.0.0" }],
      version: "1.0.0",
    },
    {
      description: "Produce the narration asset.",
      id: "generate-audio",
      stage: "produce_assets",
      tools: [{ id: "audio.synthesize", version: "1.0.0" }],
      version: "1.0.0",
    },
  ],
  target_artifacts: [
    { kind: "image", path: "frames/01.png" },
    { kind: "audio", path: "audio/01.wav" },
  ],
} as const;

const validTrace = {
  approval: { approval_id: "approval-1", decision: "approved" },
  arguments: {
    topic: "launch",
  },
  budget_consumption: { approval_requests: 1, cost_microunits: 4_000, time_ms: 1_000, tool_calls: 1 },
  model: { id: "local-model", prompt_hash: "a".repeat(64), prompt_version: "1.0.0" },
  pipeline_task_id: "task_fixture",
  schema_version: 1,
  skill: { id: "storyboard.skill", version: "1.0.0" },
  tool: { id: "image.generate", version: "1.0.0" },
} as const;

const validRequest = {
  pipeline: validPlan.pipeline,
  prompt_version: "1.0.0",
  schema_version: 1,
  target_artifacts: validPlan.target_artifacts,
} as const;

const validContext = {
  available_pipelines: [validPlan.pipeline],
  pipeline_task_id: "task_fixture",
  schema_version: 1,
} as const;

function schemaWithNestedItems(depth: number): Record<string, unknown> {
  let schema: Record<string, unknown> = { type: "string" };
  for (let index = 0; index < depth; index += 1) {
    schema = { items: schema, type: "array" };
  }
  return schema;
}

function schemaWithNestedProperties(depth: number): Record<string, unknown> {
  let schema: Record<string, unknown> = { type: "string" };
  for (let index = 0; index < depth; index += 1) {
    schema = { properties: { child: schema }, type: "object" };
  }
  return schema;
}

function schemaNearByteLimit(targetBytes: number): Record<string, unknown> {
  const base = { description: "", type: "string" };
  const baseBytes = new TextEncoder().encode(JSON.stringify(base)).byteLength;
  return { ...base, description: "a".repeat(targetBytes - baseBytes) };
}

function untouchedProxy(onTouch: () => void): Record<string, unknown> {
  return new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        onTouch();
        return undefined;
      },
      getPrototypeOf() {
        onTouch();
        return Object.prototype;
      },
      ownKeys() {
        onTouch();
        return [];
      },
    },
  );
}

function utf8JsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function traceWithFinalSerializedBytes(
  targetBytes: number,
): Omit<typeof validTrace, "arguments"> & { arguments: Record<string, string> } {
  const argumentsBag: Record<string, string> = {
    chunk_0: "a".repeat(15_000),
    chunk_1: "b".repeat(15_000),
    chunk_2: "c".repeat(15_000),
    chunk_3: "d".repeat(15_000),
    final: "",
  };
  const emptyFinalBytes = utf8JsonByteLength({ ...validTrace, arguments: argumentsBag });
  const payloadBytes = targetBytes - emptyFinalBytes;
  if (payloadBytes < 0) {
    throw new Error("Trace fixture metadata exceeds requested target size");
  }
  argumentsBag.final = "e".repeat(payloadBytes);
  return { ...validTrace, arguments: argumentsBag };
}

function arrayProxyWithOutOfRangeNumericKey(): unknown[] {
  return new Proxy([] as unknown[], {
    getOwnPropertyDescriptor(target, key) {
      if (key === "length") {
        return Reflect.getOwnPropertyDescriptor(target, key);
      }
      if (key === "1") {
        return { configurable: true, enumerable: true, value: "secret-value", writable: true };
      }
      return undefined;
    },
    ownKeys() {
      return ["length", "1"];
    },
  });
}

describe("Agent-ready planning contracts", () => {
  test("composes one owned descriptor-safe and credential-safe JSON snapshot", () => {
    const source = { nested: ["safe", { count: 1 }] };
    const result = preflightSafeJsonValue(source, composedSafetyOptions);
    expect(result).toMatchObject({ ok: true, value: source });
    if (!result.ok) throw new Error("Expected a safe snapshot");
    source.nested[0] = "mutated";
    expect(result.value).toEqual({ nested: ["safe", { count: 1 }] });

    let getterCalls = 0;
    const accessor = {};
    Object.defineProperty(accessor, "note", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "unsafe";
      },
    });
    expect(preflightSafeJsonValue(accessor, composedSafetyOptions).ok).toBe(false);
    expect(getterCalls).toBe(0);
    expect(preflightSafeJsonValue({ nested: { api_key: "value" } }, composedSafetyOptions).ok).toBe(false);
    expect(preflightSafeJsonValue({ note: "raw provider response: private" }, composedSafetyOptions).ok).toBe(false);
  });

  test.each([
    "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
    "https://customer-storage.regional-results.cloudassets.example/preview.png",
    "Source: https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png",
  ])("retains public URL hostnames with long labels in safe JSON: %s", url => {
    expect(preflightSafeJsonValue({ result_origin: url }, composedSafetyOptions)).toMatchObject({ ok: true, value: { result_origin: url } });
  });

  test("keeps compact JWTs and provider credentials blocked across URL components", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.dGVzdHNpZ25hdHVyZQ";
    for (const secret of [
      jwt,
      "aaaaaaaa.bbbbbbbb.cccccccc",
      `https://public.example/${jwt}`,
      `https://public.example/?download=${jwt}`,
      `https://public.example/#${jwt}`,
      `https://${jwt}.example/reference`,
      `https://public-server.${jwt}.example/reference`,
      `https://${jwt}@public.example/reference`,
      `https://sk-${"a".repeat(20)}.example/reference`,
      "https://user:private-password@public.example/reference",
      "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image?token=private-value",
      `https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image ${jwt}`,
    ]) {
      expect(preflightSafeJsonValue({ source: secret }, composedSafetyOptions).ok, secret).toBe(false);
    }
  });

  test.each(["a".repeat(64), `${"a-".repeat(512)}aaaaaaaa`])("does not exempt oversized DNS labels from compact-token checks", label => {
    expect(preflightSafeJsonValue({ source: `https://${label}.bbbbbbbb.cccccccc` }, composedSafetyOptions).ok).toBe(false);
  });

  test("rejects prototype-pollution keys in the composed snapshot", () => {
    const value = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(value, "__proto__", { enumerable: true, value: "pollute" });
    expect(preflightSafeJsonValue(value, composedSafetyOptions).ok).toBe(false);
  });
  test("depends only on framework-neutral lower-level contracts and zod", () => {
    expect(packageJson.dependencies).toEqual({
      "@onepix/domain": "workspace:*",
      "@onepix/model-ports": "workspace:*",
      zod: "4.4.3",
    });
  });

  test("accepts a complete, strict, bounded creative plan", () => {
    expect(creativePlanSchema.parse(validPlan)).toEqual(validPlan);
  });

  test.each(["short-drama", "asset-preparation", "series-production"])("accepts native %s stages without inventing Tool references", id => {
    const plan = { ...validPlan, pipeline: { id, version: "1.0.0" }, approval_points: [],
      budget: { ...validPlan.budget, max_tool_calls: 0, max_approval_points: 0 },
      estimates: { ...validPlan.estimates, tool_calls: 0, approval_points: 0 },
      steps: [{ ...validPlan.steps[0], stage: "setup_environment", tools: [] }] };
    expect(creativePlanSchema.parse(plan)).toEqual(plan);
  });

  test.each(["standard", "asset-based", "digital-human", "image-to-video", "action-transfer", "audio-transcription"])("still requires registered Tool references for %s plan stages", id => {
    const plan = { ...validPlan, pipeline: { id, version: "1.0.0" }, approval_points: [],
      estimates: { ...validPlan.estimates, tool_calls: 0, approval_points: 0 },
      steps: [{ ...validPlan.steps[0], stage: "setup_environment", tools: [] }] };
    expect(creativePlanSchema.safeParse(plan).success).toBe(false);
  });

  test("uses the Digital Human lifecycle when planning that pipeline", () => {
    const digitalPlan = {
      ...validPlan,
      approval_points: [],
      budget: { ...validPlan.budget, max_approval_points: 0 },
      estimates: { ...validPlan.estimates, approval_points: 0 },
      pipeline: { id: "digital-human", version: "1.0.0" },
      steps: [
        { ...validPlan.steps[0], stage: "resolve_script" },
        { ...validPlan.steps[1], stage: "compose_presenter" },
      ],
    } as const;

    expect(creativePlanSchema.parse(digitalPlan)).toEqual(digitalPlan);
    expect(() => creativePlanSchema.parse({
      ...digitalPlan,
      steps: [...digitalPlan.steps].reverse(),
    })).toThrow(/stage order/i);
    expect(() => creativePlanSchema.parse({
      ...validPlan,
      steps: [{ ...validPlan.steps[0], stage: "compose_presenter" }],
    })).toThrow(/incompatible/i);
    expect(() => creativePlanSchema.parse({
      ...digitalPlan,
      approval_points: validPlan.approval_points,
      budget: { ...digitalPlan.budget, max_approval_points: 1 },
      estimates: { ...digitalPlan.estimates, approval_points: 1 },
    })).toThrow(/incompatible/i);
  });

  test.each([
    ["action-transfer", "resolve_capability", "generate_video"],
    ["audio-transcription", "resolve_capability", "transcribe_audio"],
    ["image-to-video", "resolve_capability", "verify_and_publish"],
  ] as const)(
    "uses the %s lifecycle when planning that pipeline",
    (pipelineId, firstStage, secondStage) => {
      const specializedPlan = {
        ...validPlan,
        approval_points: [],
        budget: { ...validPlan.budget, max_approval_points: 0 },
        estimates: { ...validPlan.estimates, approval_points: 0 },
        pipeline: { id: pipelineId, version: "1.0.0" },
        steps: [
          { ...validPlan.steps[0], stage: firstStage },
          { ...validPlan.steps[1], stage: secondStage },
        ],
      } as const;

      expect(creativePlanSchema.parse(specializedPlan)).toEqual(specializedPlan);
    },
  );

  test("rejects unsafe creative plan shapes and limits", () => {
    expect(() => creativePlanSchema.parse({ ...validPlan, unexpected: true })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, max_steps: 999 })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, budget: { ...validPlan.budget, max_cost_microunits: -1 } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, budget: { ...validPlan.budget, max_time_ms: Number.POSITIVE_INFINITY } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, budget: { max_cost_microunits: 25_000, max_time_ms: 60_000, max_tool_calls: 2 } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], stage: "made_up_stage" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0] }, { ...validPlan.steps[0], id: "second-step" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], tools: [validPlan.steps[0].tools[0], validPlan.steps[0].tools[0]] }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [validPlan.steps[0]], max_steps: 1, budget: { ...validPlan.budget, max_tool_calls: 0 } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, approval_points: [...validPlan.approval_points, { ...validPlan.approval_points[0], checkpoint_id: "later" }, { ...validPlan.approval_points[0], checkpoint_id: "last" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, max_steps: 0, steps: [] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: { authorization: "Bearer secret-value" } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: { callback: "https://example.test/file?X-Amz-Signature=secret-value" } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: { raw_model_response: { text: "secret-value" } } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], version: "1" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: "Authorization: Bearer secret-value" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: "Bearer secret-value" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: "password=secret-value" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: "api_key: secret-value" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, approval_points: [{ ...validPlan.approval_points[0], description: "raw model response: secret-value" }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, approval_points: [{ ...validPlan.approval_points[0], description: "provider response: secret-value" }] })).toThrow();
    expect(creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: "Use concise prose without secrets." }] })).toMatchObject({
      steps: [{ description: "Use concise prose without secrets." }],
    });

    let getterExecuted = false;
    const constraintsWithGetter: Record<string, unknown> = {};
    Object.defineProperty(constraintsWithGetter, "safe", {
      enumerable: true,
      get() {
        getterExecuted = true;
        return "secret-value";
      },
    });
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: constraintsWithGetter })).toThrow();
    expect(getterExecuted).toBe(false);

    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: new (class ConstraintBag { readonly safe = "value"; })() })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints: schemaWithNestedItems(65) })).toThrow();
  });

  test("rejects secret-bearing constraint strings under neutral keys", () => {
    for (const secretText of [
      "Basic c2VjcmV0LXZhbHVl",
      "Bearer secret-value",
      "password=secret-value",
      "api_key: secret-value",
      "https://example.test/file?sig=secret-value",
      "raw model response: secret-value",
      "provider response: secret-value",
    ]) {
      expect(() => creativePlanSchema.parse({
        ...validPlan,
        constraints: { note: secretText },
      })).toThrow();
    }
  });

  test("enforces Agent-facing task ID and artifact path byte boundaries after Domain validation", () => {
    const taskId128 = `t${"a".repeat(127)}`;
    const taskId129 = `t${"a".repeat(128)}`;
    expect(agentContextSchema.parse({
      ...validContext,
      pipeline_task_id: taskId128,
    })).toMatchObject({ pipeline_task_id: taskId128 });
    expect(() => agentContextSchema.parse({
      ...validContext,
      pipeline_task_id: taskId129,
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...validTrace,
      pipeline_task_id: taskId129,
    })).toThrow();

    const artifactPath4096 = `${"a".repeat(4_090)}.png`;
    const artifactPath4097 = `${"a".repeat(4_091)}.png`;
    expect(utf8JsonByteLength(artifactPath4096)).toBe(4_096);
    expect(utf8JsonByteLength(artifactPath4097)).toBe(4_097);
    expect(creativePlanSchema.parse({
      ...validPlan,
      target_artifacts: [{ ...validPlan.target_artifacts[0], path: artifactPath4096 }],
    })).toMatchObject({ target_artifacts: [{ path: artifactPath4096 }] });
    expect(() => creativePlanSchema.parse({
      ...validPlan,
      target_artifacts: [{ ...validPlan.target_artifacts[0], path: artifactPath4097 }],
    })).toThrow();
    expect(() => agentPlanRequestSchema.parse({
      ...validRequest,
      target_artifacts: [{ ...validPlan.target_artifacts[0], path: artifactPath4097 }],
    })).toThrow();
  });

  test("recognizes bounded credential syntax through shared ingress paths", () => {
    const credentialTexts = [
      "auth=secret-value",
      "auth: secret-value",
      "token=secret-value",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.dGVzdHNpZ25hdHVyZQ",
      "sk-abcdefghijklmnopqrstuvwxyz1234567890",
      "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890",
      "ghp_abcdefghijklmnopqrstuvwxyz1234567890",
      "github_pat_11AAABBBB0abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz",
      "xoxb-123456789012-123456789012-abcdefghijklmnopqrstuvwx",
      "AKIAIOSFODNN7EXAMPLE",
      "AIzaSyDabcdefghijklmnopqrstuvwxyz1234567",
      "https://user:password@example.test/callback",
      "https://example.test/callback?key=secret-value",
    ];

    for (const credentialText of credentialTexts) {
      expect(() => creativePlanSchema.parse({
        ...validPlan,
        constraints: { note: credentialText },
      })).toThrow();
      expect(() => creativePlanSchema.parse({
        ...validPlan,
        steps: [{ ...validPlan.steps[0], description: `Use ${credentialText}` }],
      })).toThrow();
      expect(() => approvalDecisionSchema.parse({
        decision: "denied",
        reason: `Denied because ${credentialText}`,
      })).toThrow();
      expect(() => agentTraceSchema.parse({
        ...validTrace,
        arguments: { note: credentialText },
      })).not.toThrow();
      expect(JSON.stringify(agentTraceSchema.parse({
        ...validTrace,
        arguments: { note: credentialText },
      }))).not.toContain(credentialText);
    }

    expect(() => creativePlanSchema.parse({
      ...validPlan,
      constraints: { auth: "secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...validTrace,
      model: { ...validTrace.model, id: "sk-abcdefghijklmnopqrstuvwxyz1234567890" },
    })).toThrow();
  });

  test("uses one normalized snapshot for descriptor-safe JSON boundaries", () => {
    let schemaRefReads = 0;
    const schemaProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          return Object.prototype;
        },
        getOwnPropertyDescriptor(_target, key) {
          if (key === "type") {
            return { configurable: true, enumerable: true, value: "string", writable: true };
          }
          if (key === "$ref") {
            schemaRefReads += 1;
            return schemaRefReads === 1
              ? undefined
              : { configurable: true, enumerable: true, value: "#/$defs/secret", writable: true };
          }
          return undefined;
        },
        ownKeys() {
          return ["type", "$ref"];
        },
      },
    );

    expect(portableJsonSchemaSchema.parse(schemaProxy)).toEqual({ type: "string" });
    expect(schemaRefReads).toBe(1);

    let constraintSecretReads = 0;
    const constraintsProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          return Object.prototype;
        },
        getOwnPropertyDescriptor(_target, key) {
          if (key === "visible") {
            return { configurable: true, enumerable: true, value: "kept", writable: true };
          }
          if (key === "note") {
            constraintSecretReads += 1;
            return constraintSecretReads === 1
              ? undefined
              : { configurable: true, enumerable: true, value: "access_token=secret-value", writable: true };
          }
          return undefined;
        },
        ownKeys() {
          return ["visible", "note"];
        },
      },
    );

    expect(creativePlanSchema.parse({ ...validPlan, constraints: constraintsProxy }).constraints).toEqual({ visible: "kept" });
    expect(constraintSecretReads).toBe(1);
  });

  test("rejects recognized secret syntax through all Agent string ingress boundaries", () => {
    const tokenLikeId = "sk-proj-abcdefghijklmnop";
    const secretPath = "frames/access_token=secret-value.png";

    expect(() => creativePlanSchema.parse({ ...validPlan, pipeline: { id: tokenLikeId, version: "1.0.0" } })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, target_artifacts: [{ ...validPlan.target_artifacts[0], kind: tokenLikeId }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, target_artifacts: [{ ...validPlan.target_artifacts[0], path: secretPath }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, capability_requirements: [tokenLikeId] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], id: tokenLikeId }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], tools: [{ id: tokenLikeId, version: "1.0.0" }] }] })).toThrow();
    expect(() => creativePlanSchema.parse({ ...validPlan, approval_points: [{ ...validPlan.approval_points[0], checkpoint_id: tokenLikeId }] })).toThrow();

    expect(() => agentPlanRequestSchema.parse({ ...validRequest, pipeline: { id: tokenLikeId, version: "1.0.0" } })).toThrow();
    expect(() => agentPlanRequestSchema.parse({ ...validRequest, target_artifacts: [{ ...validPlan.target_artifacts[0], path: secretPath }] })).toThrow();
    expect(() => agentContextSchema.parse({ ...validContext, available_pipelines: [{ id: tokenLikeId, version: "1.0.0" }] })).toThrow();
    expect(() => agentContextSchema.parse({ ...validContext, pipeline_task_id: tokenLikeId })).toThrow();

    expect(() => approvalRequestSchema.parse({ approval_point: validPlan.approval_points[0], pipeline_task_id: tokenLikeId, plan: validPlan, schema_version: 1 })).toThrow();
    expect(() => approvalDecisionSchema.parse({ approval_id: tokenLikeId, decision: "approved" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ checkpoint_id: tokenLikeId, decision: "required" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: "private_key: secret-value" })).toThrow();

    expect(() => agentTraceSchema.parse({ ...validTrace, pipeline_task_id: tokenLikeId })).toThrow();
    expect(() => agentTraceSchema.parse({ ...validTrace, model: { ...validTrace.model, id: tokenLikeId } })).toThrow();
    expect(() => agentTraceSchema.parse({ ...validTrace, skill: { id: tokenLikeId, version: "1.0.0" } })).toThrow();
    expect(() => agentTraceSchema.parse({ ...validTrace, tool: { id: tokenLikeId, version: "1.0.0" } })).toThrow();

    for (const secretText of [
      "raw_model_response: secret-value",
      "raw-response: secret-value",
      "access_token=secret-value",
      "private_key: secret-value",
    ]) {
      expect(() => creativePlanSchema.parse({ ...validPlan, steps: [{ ...validPlan.steps[0], description: secretText }] })).toThrow();
      expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: secretText })).toThrow();
      const parsedTrace = agentTraceSchema.parse({ ...validTrace, arguments: { note: secretText } });
      expect(JSON.stringify(parsedTrace)).not.toContain(secretText);
      expect(JSON.stringify(parsedTrace)).not.toContain("secret-value");
    }
  });

  test("normalizes JSON-parsed __proto__ without inherited attacker data", () => {
    const constraints = JSON.parse('{"__proto__":{"password":"secret-value"},"visible":"kept"}') as Record<string, unknown>;
    expect(() => creativePlanSchema.parse({ ...validPlan, constraints })).toThrow();
    expect(Object.prototype.hasOwnProperty.call(constraints, "__proto__")).toBe(true);
    expect((constraints as { password?: string }).password).toBeUndefined();

    const schema = JSON.parse(
      '{"const":{"__proto__":{"hidden":"attacker-controlled"},"visible":"kept"},"enum":[{"__proto__":{"hidden":"enum-controlled"},"visible":"kept"}],"type":"object"}',
    ) as Record<string, unknown>;
    const parsedSchema = portableJsonSchemaSchema.parse(schema);
    const parsedConst = parsedSchema.const as Record<string, unknown>;
    const parsedEnumValue = (parsedSchema.enum as Record<string, unknown>[])[0];
    expect(Object.prototype.hasOwnProperty.call(parsedConst, "__proto__")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(parsedEnumValue, "__proto__")).toBe(true);
    expect((parsedConst as { hidden?: string }).hidden).toBeUndefined();
    expect((parsedEnumValue as { hidden?: string }).hidden).toBeUndefined();
    expect(JSON.stringify(parsedSchema)).toContain("__proto__");

    const traceArguments = JSON.parse('{"__proto__":{"hidden":"trace-controlled"},"nested":{"__proto__":{"hidden":"nested-controlled"},"visible":"kept"}}') as Record<string, unknown>;
    const parsedTrace = agentTraceSchema.parse({ ...validTrace, arguments: traceArguments });
    const parsedTraceArguments = parsedTrace.arguments as { hidden?: string; nested: { hidden?: string } };
    expect(Object.prototype.hasOwnProperty.call(parsedTrace.arguments, "__proto__")).toBe(true);
    expect(parsedTraceArguments.hidden).toBeUndefined();
    expect(parsedTraceArguments.nested.hidden).toBeUndefined();
    expect(JSON.stringify(parsedTrace)).toContain("__proto__");
  });

  test("parses only the declarative portable JSON Schema subset", () => {
    expect(portableJsonSchemaSchema.parse({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      additionalProperties: false,
      properties: {
        created_at: { format: "date-time", type: "string" },
        label: { maxLength: 80, minLength: 1, pattern: "^[a-z]+$", type: "string" },
      },
      required: ["label"],
      title: "Example",
      type: "object",
    })).toMatchObject({ type: "object" });

    for (const schema of [
      true,
      { $ref: "https://example.test/schema" },
      { format: "email", type: "string" },
      { pattern: "[", type: "string" },
      { maxLength: 2, minLength: 3, type: "string" },
      { required: ["x", "x"], type: "object" },
      { enum: [{ a: 1, b: 2 }, { b: 2, a: 1 }], type: "object" },
      { properties: { nested: { markdownDescription: "unsupported", type: "string" } }, type: "object" },
    ]) {
      expect(() => portableJsonSchemaSchema.parse(schema)).toThrow();
    }

    expect(portableJsonSchemaSchema.parse({
      additionalProperties: true,
      properties: { known: { type: "string" } },
      required: ["undeclared"],
      type: "object",
    })).toMatchObject({ required: ["undeclared"] });
  });

  test("preserves bounded alternatives in the portable JSON Schema subset", () => {
    const union = {
      oneOf: [
        {
          additionalProperties: false,
          properties: { mode: { const: "a" } },
          required: ["mode"],
          type: "object",
        },
        {
          additionalProperties: false,
          properties: { mode: { const: "b" } },
          required: ["mode"],
          type: "object",
        },
      ],
    };

    expect(portableJsonSchemaSchema.parse(union)).toEqual(union);
    expect(() => portableJsonSchemaSchema.parse({ oneOf: [] })).toThrow();
    expect(() => portableJsonSchemaSchema.parse({
      anyOf: [{ $ref: "#/unsafe" }],
    })).toThrow();
  });

  test("preflights portable JSON Schema without executing unsafe values and enforces exact bounds", () => {
    expect(portableJsonSchemaSchema.parse(schemaWithNestedItems(64))).toMatchObject({ type: "array" });
    expect(() => portableJsonSchemaSchema.parse(schemaWithNestedItems(65))).toThrow();
    expect(portableJsonSchemaSchema.parse(schemaWithNestedProperties(64))).toMatchObject({ type: "object" });
    expect(() => portableJsonSchemaSchema.parse(schemaWithNestedProperties(65))).toThrow();
    expect(portableJsonSchemaSchema.parse(schemaNearByteLimit(256 * 1_024))).toMatchObject({ type: "string" });
    expect(() => portableJsonSchemaSchema.parse(schemaNearByteLimit(256 * 1_024 + 1))).toThrow();

    let getterExecuted = false;
    const accessorSchema: Record<string, unknown> = { type: "object" };
    Object.defineProperty(accessorSchema, "properties", {
      enumerable: true,
      get() {
        getterExecuted = true;
        return { safe: { type: "string" } };
      },
    });
    expect(() => portableJsonSchemaSchema.parse(accessorSchema)).toThrow();
    expect(getterExecuted).toBe(false);

    const nonEnumerableSchema: Record<string, unknown> = { type: "object" };
    Object.defineProperty(nonEnumerableSchema, "properties", {
      enumerable: false,
      value: { hidden: { type: "string" } },
    });
    expect(() => portableJsonSchemaSchema.parse(nonEnumerableSchema)).toThrow();

    const symbolSchema: Record<string | symbol, unknown> = { type: "object" };
    symbolSchema[Symbol("hidden")] = "secret-value";
    expect(() => portableJsonSchemaSchema.parse(symbolSchema)).toThrow();

    const cyclicSchema: Record<string, unknown> = { type: "object" };
    cyclicSchema.properties = { self: cyclicSchema };
    expect(() => portableJsonSchemaSchema.parse(cyclicSchema)).toThrow();
    expect(() => portableJsonSchemaSchema.parse({ enum: [undefined], type: "string" })).toThrow();
    expect(() => portableJsonSchemaSchema.parse({ const: BigInt(1), type: "integer" })).toThrow();
  });

  test("preflights arrays by descriptor without reading indexed getters", () => {
    let getterExecuted = false;
    const accessorEnum = ["safe"];
    Object.defineProperty(accessorEnum, "1", {
      enumerable: true,
      get() {
        getterExecuted = true;
        return "secret-value";
      },
    });
    expect(() => portableJsonSchemaSchema.parse({ enum: accessorEnum, type: "string" })).toThrow();
    expect(getterExecuted).toBe(false);

    const symbolEnum = ["safe"] as unknown[];
    Object.defineProperty(symbolEnum, Symbol("hidden"), {
      enumerable: true,
      value: "secret-value",
    });
    expect(() => portableJsonSchemaSchema.parse({ enum: symbolEnum, type: "string" })).toThrow();

    const extraPropertyEnum = ["safe"] as unknown[];
    Object.defineProperty(extraPropertyEnum, "extra", {
      enumerable: true,
      value: "secret-value",
    });
    expect(() => portableJsonSchemaSchema.parse({ enum: extraPropertyEnum, type: "string" })).toThrow();

    const nonEnumerableEnum = ["safe"];
    Object.defineProperty(nonEnumerableEnum, "0", {
      enumerable: false,
      value: "safe",
    });
    expect(() => portableJsonSchemaSchema.parse({ enum: nonEnumerableEnum, type: "string" })).toThrow();

    const holeyEnum = ["safe", , "later"];
    expect(() => portableJsonSchemaSchema.parse({ enum: holeyEnum, type: "string" })).toThrow();
  });

  test("rejects canonical numeric array keys outside snapshotted length", () => {
    expect(() => portableJsonSchemaSchema.parse({
      const: arrayProxyWithOutOfRangeNumericKey(),
      type: "array",
    })).toThrow();
    expect(() => creativePlanSchema.parse({
      ...validPlan,
      constraints: { samples: arrayProxyWithOutOfRangeNumericKey() },
    })).toThrow();
    expect(agentTraceSchema.parse({
      ...validTrace,
      arguments: { samples: arrayProxyWithOutOfRangeNumericKey() },
    }).arguments).toEqual({ samples: "[redacted]" });
  });

  test("stops portable JSON Schema traversal when serialized byte budget is exceeded", () => {
    let lateValueTouched = false;
    const properties: Record<string, unknown> = {};
    for (let index = 0; index < 70; index += 1) {
      properties[`field_${index}`] = {
        description: "a".repeat(4_000),
        type: "string",
      };
    }
    properties.late = untouchedProxy(() => {
      lateValueTouched = true;
    });

    expect(() => portableJsonSchemaSchema.parse({ properties, type: "object" })).toThrow();
    expect(lateValueTouched).toBe(false);
  });

  test("shares one serialized byte budget across nested portable JSON Schema traversal", () => {
    let lateValueTouched = false;
    const branch: Record<string, unknown> = {};
    for (let index = 0; index < 8; index += 1) {
      branch[`child_${index}`] = {
        description: "b".repeat(2_000),
        type: "string",
      };
    }
    branch.late = untouchedProxy(() => {
      lateValueTouched = true;
    });

    expect(() => portableJsonSchemaSchema.parse({
      description: "a".repeat(249_000),
      properties: { branch },
      type: "object",
    })).toThrow();
    expect(lateValueTouched).toBe(false);
  });

  test("enforces bounded integer budget policy and consumption", () => {
    expect(budgetPolicySchema.parse(validPlan.budget)).toEqual(validPlan.budget);
    expect(budgetConsumptionSchema.parse({ approval_requests: 1, cost_microunits: 10_000, time_ms: 3_000, tool_calls: 1 })).toEqual({
      approval_requests: 1,
      cost_microunits: 10_000,
      time_ms: 3_000,
      tool_calls: 1,
    });
    expect(() => budgetConsumptionSchema.parse({ approval_requests: 0, cost_microunits: 1.5, time_ms: 0, tool_calls: 0 })).toThrow();
    expect(() => budgetPolicySchema.parse({ max_approval_points: 0, max_cost_microunits: 1, max_time_ms: -1, max_tool_calls: 0 })).toThrow();
    expect(validateBudgetConsumptionAgainstPolicy(validPlan.budget, {
      approval_requests: 1,
      cost_microunits: 10_000,
      time_ms: 3_000,
      tool_calls: 1,
    })).toEqual({
      approval_requests: 1,
      cost_microunits: 10_000,
      time_ms: 3_000,
      tool_calls: 1,
    });
    expect(() => validateBudgetConsumptionAgainstPolicy(validPlan.budget, { approval_requests: 2, cost_microunits: 0, time_ms: 0, tool_calls: 0 })).toThrow();
    expect(() => validateBudgetConsumptionAgainstPolicy(validPlan.budget, { approval_requests: 0, cost_microunits: 25_001, time_ms: 0, tool_calls: 0 })).toThrow();
    expect(() => validateBudgetConsumptionAgainstPolicy(validPlan.budget, { approval_requests: 0, cost_microunits: 0, time_ms: 60_001, tool_calls: 0 })).toThrow();
    expect(() => validateBudgetConsumptionAgainstPolicy(validPlan.budget, { approval_requests: 0, cost_microunits: 0, time_ms: 0, tool_calls: 3 })).toThrow();
  });

  test("keeps approvals strict and discriminated", () => {
    expect(approvalRequestSchema.parse({
      approval_point: validPlan.approval_points[0],
      pipeline_task_id: "task_fixture",
      plan: validPlan,
      schema_version: 1,
    })).toMatchObject({ pipeline_task_id: "task_fixture" });
    expect(() => approvalRequestSchema.parse({
      approval_point: { ...validPlan.approval_points[0], checkpoint_id: "detached-review" },
      pipeline_task_id: "task_fixture",
      plan: validPlan,
      schema_version: 1,
    })).toThrow();
    expect(approvalDecisionSchema.parse({ approval_id: "approval-1", decision: "approved" })).toEqual({
      approval_id: "approval-1",
      decision: "approved",
    });
    expect(() => approvalDecisionSchema.parse({ decision: "approved", reason: "extra" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ approval_id: "Bearer secret-value", decision: "approved" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: "Authorization: Bearer secret-value" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: "Basic secret-value" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: "https://example.test/file?sig=secret-value" })).toThrow();
    expect(() => approvalDecisionSchema.parse({ decision: "denied", reason: "raw provider response: secret-value" })).toThrow();
  });

  test("validates planned results against the request pipeline and registered context", () => {
    expect(agentContextSchema.parse(validContext)).toEqual(validContext);
    expect(() => agentPlanRequestSchema.parse({
      ...validRequest,
      target_artifacts: [validPlan.target_artifacts[0], { ...validPlan.target_artifacts[0], kind: "thumbnail" }],
    })).toThrow();
    expect(() => agentContextSchema.parse({
      ...validContext,
      available_pipelines: [validPlan.pipeline, validPlan.pipeline],
    })).toThrow();

    expect(validateAgentPlanResultForContext({ plan: validPlan, status: "planned" }, validRequest, validContext)).toEqual({
      plan: validPlan,
      status: "planned",
    });
    expect(() => validateAgentPlanResultForContext(
      { plan: { ...validPlan, pipeline: { id: "other.pipeline", version: "1.0.0" } }, status: "planned" },
      validRequest,
      { ...validContext, available_pipelines: [{ id: "other.pipeline", version: "1.0.0" }] },
    )).toThrow();
    expect(() => validateAgentPlanResultForContext(
      { plan: validPlan, status: "planned" },
      validRequest,
      { ...validContext, available_pipelines: [{ ...validPlan.pipeline, version: "2.0.0" }] },
    )).toThrow();
    expect(validateAgentPlanResultForContext(
      { plan: { ...validPlan, target_artifacts: [...validPlan.target_artifacts].reverse() }, status: "planned" },
      validRequest,
      validContext,
    )).toMatchObject({ status: "planned" });
    expect(() => validateAgentPlanResultForContext(
      { plan: { ...validPlan, target_artifacts: [validPlan.target_artifacts[0]] }, status: "planned" },
      validRequest,
      validContext,
    )).toThrow();
    expect(() => validateAgentPlanResultForContext(
      { plan: { ...validPlan, target_artifacts: [...validPlan.target_artifacts, { kind: "video", path: "video/final.mp4" }] }, status: "planned" },
      validRequest,
      validContext,
    )).toThrow();
    expect(() => validateAgentPlanResultForContext(
      { plan: { ...validPlan, target_artifacts: [{ ...validPlan.target_artifacts[0], kind: "thumbnail" }, validPlan.target_artifacts[1]] }, status: "planned" },
      validRequest,
      validContext,
    )).toThrow();
    expect(validateAgentPlanResultForContext({ reason: "agent_disabled", status: "disabled" }, validRequest, {
      ...validContext,
      available_pipelines: [],
    })).toEqual({ reason: "agent_disabled", status: "disabled" });
    expect(() => agentPlanRequestSchema.parse({
      ...validRequest,
      prompt_version: "1",
    })).toThrow();
  });

  test("returns the disabled discriminant without Agent configuration", async () => {
    const request = agentPlanRequestSchema.parse(validRequest);
    const context = agentContextSchema.parse(validContext);

    await expect(new NullAgentRuntime().plan(request, context)).resolves.toEqual({
      reason: "agent_disabled",
      status: "disabled",
    });
  });

  test("sanitizes trace payloads while retaining bounded trace metadata", () => {
    const trace = {
      approval: { approval_id: "approval-1", decision: "approved" },
      arguments: {
        api_key: "secret-value",
        nested: { token: "secret-value", visible: "kept" },
        raw_model_response: { content: "raw-response-secret" },
        signed_url: "https://example.test/file?X-Amz-Signature=secret-value&safe=yes",
      },
      budget_consumption: { approval_requests: 1, cost_microunits: 4_000, time_ms: 1_000, tool_calls: 1 },
      model: { id: "local-model", prompt_hash: "a".repeat(64), prompt_version: "1.0.0" },
      pipeline_task_id: "task_fixture",
      schema_version: 1,
      skill: { id: "storyboard.skill", version: "1.0.0" },
      tool: { id: "image.generate", version: "1.0.0" },
    };
    const parsed = agentTraceSchema.parse(trace);

    expect(JSON.stringify(parsed)).not.toContain("secret-value");
    expect(JSON.stringify(parsed)).not.toContain("raw-response-secret");
    expect(parsed.arguments).toMatchObject({ nested: { visible: "kept" } });
    expect(() => agentTraceSchema.parse({ ...trace, raw_provider_response: { text: "no" } })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      approval: { decision: "denied", reason: "Authorization: Bearer secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      model: { ...trace.model, id: "Authorization: Bearer secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      model: { ...trace.model, id: "Bearer secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      model: { ...trace.model, id: "api_key: secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      model: { ...trace.model, id: "raw provider response: secret-value" },
    })).toThrow();
    expect(() => agentTraceSchema.parse({
      ...trace,
      approval: { decision: "denied", reason: "password=secret-value" },
    })).toThrow();
  });

  test("sanitizes nested trace arrays and unsafe deep or huge argument structures without invoking accessors", () => {
    const cyclicArguments: Record<string, unknown> = {
      events: [
        { visible: "kept", token: "secret-value" },
        ["Authorization: Bearer secret-value", "safe"],
      ],
      long_value: "a".repeat(70_000),
    };
    cyclicArguments.self = cyclicArguments;

    let getterExecuted = false;
    Object.defineProperty(cyclicArguments, "from_getter", {
      enumerable: true,
      get() {
        getterExecuted = true;
        return "secret-value";
      },
    });

    const trace = {
      approval: { approval_id: "approval-1", decision: "approved" },
      arguments: cyclicArguments,
      budget_consumption: { approval_requests: 1, cost_microunits: 4_000, time_ms: 1_000, tool_calls: 1 },
      model: { id: "local-model", prompt_hash: "a".repeat(64), prompt_version: "1.0.0" },
      pipeline_task_id: "task_fixture",
      schema_version: 1,
      skill: { id: "storyboard.skill", version: "1.0.0" },
      tool: { id: "image.generate", version: "1.0.0" },
    };

    const parsed = agentTraceSchema.parse(trace);

    expect(getterExecuted).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain("secret-value");
    expect(JSON.stringify(parsed).length).toBeLessThanOrEqual(64 * 1_024);
    expect(parsed.arguments).toMatchObject({ events: [{ visible: "kept" }, ["[redacted]", "safe"]] });

    let arrayGetterExecuted = false;
    const unsafeArray = ["safe", , "kept"] as unknown[];
    Object.defineProperty(unsafeArray, "1", {
      enumerable: true,
      get() {
        arrayGetterExecuted = true;
        return "secret-value";
      },
    });
    const withUnsafeArray = agentTraceSchema.parse({
      ...trace,
      arguments: { events: unsafeArray },
    });
    expect(arrayGetterExecuted).toBe(false);
    expect(withUnsafeArray.arguments).toEqual({ events: ["safe", "[redacted]", "kept"] });

    const arrayWithExtraProperty = ["safe"] as unknown[];
    Object.defineProperty(arrayWithExtraProperty, "extra", {
      enumerable: true,
      value: "secret-value",
    });
    expect(agentTraceSchema.parse({
      ...trace,
      arguments: { events: arrayWithExtraProperty },
    }).arguments).toEqual({ events: "[redacted]" });
  });

  test("stops trace argument materialization when serialized byte budget is exceeded", () => {
    let lateValueTouched = false;
    const argumentsBag: Record<string, unknown> = {};
    for (let index = 0; index < 20; index += 1) {
      argumentsBag[`field_${index}`] = "a".repeat(4_000);
    }
    argumentsBag.late = untouchedProxy(() => {
      lateValueTouched = true;
    });

    expect(agentTraceSchema.parse({
      ...validTrace,
      arguments: argumentsBag,
    }).arguments).toEqual({ redacted: "[redacted]" });
    expect(lateValueTouched).toBe(false);
  });

  test("enforces the trace byte cap over the complete normalized event", () => {
    const exactLimitTrace = traceWithFinalSerializedBytes(64 * 1_024);
    const parsedExactLimitTrace = agentTraceSchema.parse(exactLimitTrace);
    expect(utf8JsonByteLength(parsedExactLimitTrace)).toBe(64 * 1_024);
    expect(parsedExactLimitTrace.arguments).toMatchObject(exactLimitTrace.arguments);

    const overLimitTrace = traceWithFinalSerializedBytes(64 * 1_024 + 1);
    const parsedOverLimitTrace = agentTraceSchema.parse(overLimitTrace);
    expect(parsedOverLimitTrace.arguments).toEqual({ redacted: "[redacted]" });
    expect(utf8JsonByteLength(parsedOverLimitTrace)).toBeLessThanOrEqual(64 * 1_024);
  });

  test("shares one serialized byte budget across nested constraints and trace arguments", () => {
    let lateConstraintTouched = false;
    const constraintBranch: Record<string, unknown> = {};
    for (let index = 0; index < 4; index += 1) {
      constraintBranch[`child_${index}`] = "b".repeat(3_000);
    }
    constraintBranch.late = untouchedProxy(() => {
      lateConstraintTouched = true;
    });
    const constraints: Record<string, unknown> = {};
    for (let index = 0; index < 14; index += 1) {
      constraints[`field_${index}`] = "a".repeat(4_000);
    }
    constraints.branch = constraintBranch;

    expect(() => creativePlanSchema.parse({ ...validPlan, constraints })).toThrow();
    expect(lateConstraintTouched).toBe(false);

    let lateTraceTouched = false;
    const traceBranch: Record<string, unknown> = {};
    for (let index = 0; index < 4; index += 1) {
      traceBranch[`child_${index}`] = "b".repeat(3_000);
    }
    traceBranch.late = untouchedProxy(() => {
      lateTraceTouched = true;
    });
    const argumentsBagWithBranch: Record<string, unknown> = {};
    for (let index = 0; index < 14; index += 1) {
      argumentsBagWithBranch[`field_${index}`] = "a".repeat(4_000);
    }
    argumentsBagWithBranch.branch = traceBranch;

    expect(agentTraceSchema.parse({
      ...validTrace,
      arguments: argumentsBagWithBranch,
    }).arguments).toEqual({ redacted: "[redacted]" });
    expect(lateTraceTouched).toBe(false);
  });

  test("allows repeated canonical stages in ordered plan steps", () => {
    expect(creativePlanSchema.parse({
      ...validPlan,
      steps: [
        validPlan.steps[0],
        { ...validPlan.steps[0], id: "generate-image-alt", tools: [{ id: "image.upscale", version: "1.0.0" }] },
      ],
    })).toMatchObject({ steps: [{ stage: "generate_content" }, { stage: "generate_content" }] });
  });
});
