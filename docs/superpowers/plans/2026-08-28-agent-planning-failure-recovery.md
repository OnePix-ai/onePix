# Agent Planning Failure Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make production Agent planning generate a validator-compatible Pipeline request and render every planning failure as a safe, localized, actionable conversation reply.

**Architecture:** Desktop composition supplies portable draft schemas to the isolated Agent Runtime. The model returns a typed draft, a deterministic planning-layer normalizer converts it with existing application factories, and the existing Plan Validator remains authoritative. A versioned enum-only diagnostic crosses Runtime, Coordinator, persistence, IPC, and Renderer without exposing arbitrary exception text.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4 JSON Schema generation, @openai/agents Runner, Vitest, React Testing Library, Electron Utility process contracts.

**Spec:** docs/superpowers/specs/2026-08-28-agent-planning-failure-recovery-design.md

## Global Constraints

- Product-facing copy must use onePix and 一素; do not introduce alternate spellings.
- The legacy source implementation remains read-only and must not be bundled or invoked.
- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, Provider SDKs, or concrete storage.
- Renderer must not receive raw Provider payloads, credentials, endpoints, local paths, stack traces, or arbitrary exception messages.
- Agent planning gains no executable Tools, MCP, handoffs, sessions, storage, or external authority.
- Runtime behavior is test-first: run the smallest failing test, confirm the expected failure, implement the minimum, then run its direct regression set.
- After the final source change, run pnpm verify:task exactly once. Do not run full E2E, packaging, Release Hardening, Agent Creation, performance, stability, or supply-chain gates unless the task verifier escalates.

---

## File Structure

### New files

- packages/agent-contracts/src/planning-failure.ts — closed diagnostic schemas and cross-package typed failure.
- packages/agent-runtime/src/portable-json-schema.ts — authoritative Zod-to-portable-schema converter.
- packages/agent-runtime/test/openai-agents-production-bridge.test.ts — real Runner/model-bridge test without SDK mocking.
- packages/agent-planning/src/execution-request-normalizer.ts — deterministic model-draft normalization.
- packages/agent-planning/test/execution-request-normalizer.test.ts — normalizer behavior and safe failures.
- apps/desktop/src/utility/agent/planning-schemas.ts — trusted seven-Pipeline draft schema catalog.
- apps/desktop/test/utility/agent-planning-production-bridge.test.ts — reported Chinese Standard request regression.

### Modified areas

- agent-contracts session/json-schema exports and tests.
- model-ports text request bound and tests.
- agent-runtime adapter/model bridge/converter and tests.
- agent-planning ports/coordinator and tests.
- desktop Runtime factory/Utility composition and tests.
- Renderer conversation formatter/localization and tests.

---

### Task 1: Add the enum-only public planning diagnostic

**Files:**
- Create: packages/agent-contracts/src/planning-failure.ts
- Modify: packages/agent-contracts/src/session.ts
- Modify: packages/agent-contracts/src/index.ts
- Test: packages/agent-contracts/test/agent-session.test.ts

**Interfaces:**
- Produces: agentPlanningFailureStageSchema, agentPlanningFailureReasonSchema, agentPublicDiagnosticV1Schema, agentPublicErrorCodeSchema, AgentPlanningFailure, and inferred types.
- Consumed by: Runtime, Coordinator, persisted sessions, IPC projection, and Renderer.

- [ ] **Step 1: Write the failing contract tests**

Add literal new/legacy assertions:

~~~ts
const diagnostic = {
  reason: "model_output_schema_mismatch",
  schema_version: 1,
  stage: "plan_validation",
} as const;

expect(agentPublicErrorSchema.parse({
  code: "invalid_model_output",
  diagnostic,
  retryable: true,
})).toEqual({
  code: "invalid_model_output",
  diagnostic,
  retryable: true,
});

expect(agentPublicErrorSchema.parse({
  code: "provider_error",
  retryable: true,
})).toEqual({ code: "provider_error", retryable: true });

expect(() => agentPublicErrorSchema.parse({
  code: "provider_error",
  diagnostic: { ...diagnostic, detail: "Authorization: Bearer secret" },
  retryable: true,
})).toThrow();

expect(() => agentPublicErrorSchema.parse({
  code: "provider_error",
  diagnostic: { ...diagnostic, reason: "raw_provider_message" },
  retryable: true,
})).toThrow();
~~~

Add one failed-session round trip containing the diagnostic. Keep the existing capability-only refinement for execution_model_unavailable.

- [ ] **Step 2: Run the test and verify RED**

~~~bash
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts
~~~

Expected: FAIL because the strict public error schema rejects diagnostic and the exports do not exist.

- [ ] **Step 3: Implement the strict schemas and typed failure**

Create planning-failure.ts:

~~~ts
import { z } from "zod";

export const agentPlanningFailureStageSchema = z.enum([
  "context_assembly",
  "model_planning",
  "plan_validation",
  "task_start",
  "session_recovery",
]);

export const agentPlanningFailureReasonSchema = z.enum([
  "agent_unavailable",
  "execution_model_unavailable",
  "invalid_planning_input",
  "model_output_invalid_json",
  "model_output_schema_mismatch",
  "prompt_too_large",
  "provider_request_failed",
  "stale_context",
  "unexpected_internal_failure",
]);

export const agentPublicErrorCodeSchema = z.enum([
  "agent_disabled", "cancelled", "denied", "execution_model_unavailable",
  "internal_error", "interrupted", "invalid_model_output", "invalid_request",
  "over_budget", "provider_error", "stale_context", "unavailable",
]);

export const agentPublicDiagnosticV1Schema = z.object({
  reason: agentPlanningFailureReasonSchema,
  schema_version: z.literal(1),
  stage: agentPlanningFailureStageSchema,
}).strict();

const planningFailureDataSchema = z.object({
  code: agentPublicErrorCodeSchema,
  diagnostic: agentPublicDiagnosticV1Schema,
  retryable: z.boolean(),
}).strict();

export class AgentPlanningFailure extends Error {
  readonly code;
  readonly diagnostic;
  readonly retryable;

  constructor(value: z.input<typeof planningFailureDataSchema>) {
    const parsed = planningFailureDataSchema.parse(value);
    super("agent_planning_failure:" + parsed.diagnostic.reason);
    this.name = "AgentPlanningFailure";
    this.code = parsed.code;
    this.diagnostic = parsed.diagnostic;
    this.retryable = parsed.retryable;
    this.stack = this.name + ": " + this.message;
    Object.freeze(this);
  }
}

export type AgentPlanningFailureStage =
  z.infer<typeof agentPlanningFailureStageSchema>;
export type AgentPlanningFailureReason =
  z.infer<typeof agentPlanningFailureReasonSchema>;
export type AgentPublicDiagnosticV1 =
  z.infer<typeof agentPublicDiagnosticV1Schema>;
export type AgentPublicErrorCode =
  z.infer<typeof agentPublicErrorCodeSchema>;
~~~

In session.ts, replace the inline code enum with agentPublicErrorCodeSchema and add:

~~~ts
diagnostic: agentPublicDiagnosticV1Schema.optional(),
~~~

Keep diagnostic optional for legacy data. Re-export all new symbols from index.ts.

- [ ] **Step 4: Run direct contract regressions**

~~~bash
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts packages/agent-planning/test/session-machine.test.ts
~~~

Expected: PASS, including legacy errors and secret-field rejection.

- [ ] **Step 5: Commit**

~~~bash
git add packages/agent-contracts/src/planning-failure.ts packages/agent-contracts/src/session.ts packages/agent-contracts/src/index.ts packages/agent-contracts/test/agent-session.test.ts
git commit -m "feat: add safe agent planning diagnostics"
~~~

---

### Task 2: Preserve typed failures through Runtime and Coordinator

**Files:**
- Modify: packages/agent-runtime/src/openai-agents-planning-adapter.ts
- Modify: packages/agent-planning/src/coordinator.ts
- Modify: apps/desktop/src/utility/agent/service.ts
- Test: packages/agent-runtime/test/openai-agents-planning-adapter.test.ts
- Test: packages/agent-planning/test/coordinator.test.ts
- Test: apps/desktop/test/utility/agent-service.test.ts

**Interfaces:**
- Consumes: AgentPlanningFailure and AgentPublicErrorV1.
- Produces: every newly failed planning/start session carries a bounded diagnostic.

- [ ] **Step 1: Write failing Runtime and Coordinator tests**

Change the Provider exception assertion to:

~~~ts
await expect(adapter.plan(reviewed.request, reviewed.context, { signal }))
  .rejects.toMatchObject({
    code: "provider_error",
    diagnostic: {
      reason: "provider_request_failed",
      schema_version: 1,
      stage: "model_planning",
    },
    retryable: true,
  });
~~~

Add Coordinator cases for assembly, Provider, invalid candidate, unavailable execution model, and task start. The Provider literal is:

~~~ts
expect((await fixture.coordinator.plan(goal)).error).toEqual({
  code: "provider_error",
  diagnostic: {
    reason: "provider_request_failed",
    schema_version: 1,
    stage: "model_planning",
  },
  retryable: true,
});
~~~

Use a secret-like Error message and assert JSON.stringify(session) excludes it.

- [ ] **Step 2: Run focused tests and verify RED**

~~~bash
pnpm exec vitest run packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-planning/test/coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts
~~~

Expected: FAIL because Runtime emits private planning_failed and Coordinator drops detail.

- [ ] **Step 3: Replace private Runtime errors**

Remove AgentPlanningRuntimeError. Throw AgentPlanningFailure for invalid input and invalid candidate. Preserve AbortError. Map any unknown SDK/Provider error once:

~~~ts
if (error instanceof AgentPlanningFailure) {
  await this.#recordTrace(traceStatus(error), startedAt, usage, managedTrace);
  throw error;
}
throw new AgentPlanningFailure({
  code: "provider_error",
  diagnostic: {
    reason: "provider_request_failed",
    schema_version: 1,
    stage: "model_planning",
  },
  retryable: true,
});
~~~

Trace status remains a bounded enum derived from the safe failure; never record exception messages.

Import ProviderOperationError from model-ports. Map only its closed
OUTPUT_INVALID code to
invalid_model_output/model_planning/model_output_invalid_json, preserving the
bounded retryable flag. All other ProviderOperationError codes use
provider_error/model_planning/provider_request_failed. Never inspect or copy
failure.detail.

- [ ] **Step 4: Make Coordinator accept a complete public error**

Change #fail to:

~~~ts
async #fail(
  session: AgentSessionV1,
  error: AgentPublicErrorV1,
): Promise<AgentSessionV1> {
  return this.#transition(session, {
    error,
    timestamp: this.#dependencies.clock.now(),
    type: "session.failed",
  });
}
~~~

Add:

~~~ts
function publicPlanningFailure(
  error: unknown,
  fallback: AgentPublicErrorV1,
): AgentPublicErrorV1 {
  return error instanceof AgentPlanningFailure
    ? { code: error.code, diagnostic: error.diagnostic, retryable: error.retryable }
    : fallback;
}
~~~

Use closed fallbacks:
- prepare: internal_error/context_assembly/unexpected_internal_failure/retryable true;
- Runtime: provider_error/model_planning/provider_request_failed/retryable true;
- disabled Runtime: agent_disabled/model_planning/agent_unavailable/retryable false;
- validator: invalid_model_output/plan_validation/model_output_schema_mismatch/retryable true;
- execution capability: execution_model_unavailable/plan_validation plus capability/retryable false;
- start: internal_error/task_start/unexpected_internal_failure/retryable true.

In DesktopAgentPlanningPreparer, replace agent_provider_unavailable with AgentPlanningFailure carrying unavailable/model_planning/agent_unavailable/retryable true. Do not match exception message text.

- [ ] **Step 5: Run propagation regressions**

~~~bash
pnpm exec vitest run packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-planning/test/coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts packages/persistence/test/agent-record-file.test.ts
~~~

Expected: PASS; public records contain only closed diagnostic data.

- [ ] **Step 6: Commit**

~~~bash
git add packages/agent-runtime/src/openai-agents-planning-adapter.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-planning/src/coordinator.ts packages/agent-planning/test/coordinator.test.ts apps/desktop/src/utility/agent/service.ts apps/desktop/test/utility/agent-service.test.ts
git commit -m "fix: preserve safe agent planning failures"
~~~

---

### Task 3: Render actionable failure replies in both locales

**Files:**
- Modify: apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx
- Modify: apps/desktop/src/renderer/src/localization/catalogs.ts
- Test: apps/desktop/test/renderer/agent-planning-workspace.test.tsx

**Interfaces:**
- Consumes: AgentPublicErrorV1.diagnostic.
- Produces: agentFailureStatusLabel(error, t), the single session failure formatter.

- [ ] **Step 1: Write failing conversation tests**

Create a literal failed plan-validation fixture:

~~~ts
const FAILED_SCHEMA = agentSessionViewSchema.parse({
  ...PLANNING,
  error: {
    code: "invalid_model_output",
    diagnostic: {
      reason: "model_output_schema_mismatch",
      schema_version: 1,
      stage: "plan_validation",
    },
    retryable: true,
  },
  revision: 2,
  status: "failed",
});
~~~

Assert the English alert contains:
- Plan validation failed
- does not match the onePix plan format
- Retry or choose another planning model
- model_output_schema_mismatch

Add the Chinese Provider case and assert:
- 模型规划失败
- 检查网络、Agent 模型配置和服务商状态
- provider_request_failed

Keep a legacy provider_error without diagnostic and assert it displays the existing specific Provider label, not Agent planning failed. Assert secret fixture text is absent.

- [ ] **Step 2: Run Renderer test and verify RED**

~~~bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx
~~~

Expected: FAIL because failed-session codes are ignored.

- [ ] **Step 3: Add paired localization keys**

Add exact English and Simplified Chinese pairs for:
- agent.failure.stage.contextAssembly/modelPlanning/planValidation/taskStart/sessionRecovery
- agent.failure.reason.agentUnavailable/executionModelUnavailable/invalidPlanningInput/modelOutputInvalidJson/modelOutputSchemaMismatch/promptTooLarge/providerRequestFailed/staleContext/unexpectedInternalFailure
- agent.failure.action.retry/checkSettings/checkProvider/changeModel/reduceContext
- agent.failure.message

The message template accepts only stage, reason, action, and code.

- [ ] **Step 4: Implement one safe formatter**

~~~ts
export function agentFailureStatusLabel(
  error: AgentPublicErrorV1,
  t: Translate,
): string {
  if (error.diagnostic === undefined) {
    return legacyAgentErrorStatusLabel(error, t);
  }
  return t("agent.failure.message", {
    action: t(actionKey(error.diagnostic.reason, error.retryable)),
    code: error.diagnostic.reason,
    reason: t(reasonKey(error.diagnostic.reason)),
    stage: t(stageKey(error.diagnostic.stage)),
  });
}
~~~

Use it for session.status failed. Retain role="alert". Do not add modal, card, details toggle, or raw message surface. Pre-session controller failures use only the existing safe whitelist and a synthetic public error.

- [ ] **Step 5: Run Renderer/localization regressions**

~~~bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/localization.test.ts
~~~

Expected: PASS with locale parity and no secret text.

- [ ] **Step 6: Commit**

~~~bash
git add apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx
git commit -m "fix: show actionable agent failure replies"
~~~

---

### Task 4: Preserve discriminated unions in portable JSON Schema

**Files:**
- Modify: packages/agent-contracts/src/json-schema.ts
- Test: packages/agent-contracts/test/agent-contracts.test.ts
- Create: packages/agent-runtime/src/portable-json-schema.ts
- Modify: packages/agent-runtime/src/configuration-planning-adapter.ts
- Modify: packages/agent-runtime/src/index.ts
- Test: packages/agent-runtime/test/configuration-planning-adapter.test.ts

**Interfaces:**
- Produces: portableJsonSchemaFromZod(schema: ZodType): PortableJsonSchema.
- Consumed by: configuration planning, Pipeline schema catalog, and planning adapter.

- [ ] **Step 1: Write failing union tests**

~~~ts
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
~~~

Add a real Zod discriminated union converter test and assert each branch retains only its own required properties. This test catches the current branch merge.

- [ ] **Step 2: Run tests and verify RED**

~~~bash
pnpm exec vitest run packages/agent-contracts/test/agent-contracts.test.ts packages/agent-runtime/test/configuration-planning-adapter.test.ts
~~~

Expected: FAIL because oneOf is unsupported and the converter collapses unions.

- [ ] **Step 3: Add bounded union validation**

Add oneOf and anyOf to allowedKeywords. Validate recursively:

~~~ts
for (const keyword of ["oneOf", "anyOf"] as const) {
  const alternatives = value[keyword];
  if (alternatives === undefined) continue;
  if (
    !Array.isArray(alternatives) ||
    alternatives.length === 0 ||
    alternatives.length > 64
  ) {
    addIssue(
      issues,
      keyword + " must contain 1 to 64 schemas",
      [...path, keyword],
    );
    continue;
  }
  alternatives.forEach((alternative, index) =>
    validateSchema(
      alternative,
      depth + 1,
      [...path, keyword, index],
      issues,
    ));
}
~~~

Keep $ref, allOf, conditional schemas, unevaluated properties, and boolean schemas unsupported.

- [ ] **Step 4: Extract and correct the converter**

Move converter helpers to portable-json-schema.ts. Delete the special anyOf object merge. Recursively project unions:

~~~ts
if ((key === "oneOf" || key === "anyOf") && Array.isArray(nested)) {
  output[key] = nested.map((entry) => projectPortableSchema(entry));
}
~~~

Finish with portableJsonSchemaSchema.parse(output). Update configuration adapter imports and preserve the public export.

- [ ] **Step 5: Run contract/converter regressions**

~~~bash
pnpm exec vitest run packages/agent-contracts/test/agent-contracts.test.ts packages/agent-runtime/test/configuration-planning-adapter.test.ts packages/agent-runtime/test/boundary.test.ts
~~~

Expected: PASS with branch-local required fields and unsupported keywords rejected.

- [ ] **Step 6: Commit**

~~~bash
git add packages/agent-contracts/src/json-schema.ts packages/agent-contracts/test/agent-contracts.test.ts packages/agent-runtime/src/portable-json-schema.ts packages/agent-runtime/src/configuration-planning-adapter.ts packages/agent-runtime/src/index.ts packages/agent-runtime/test/configuration-planning-adapter.test.ts
git commit -m "fix: preserve portable schema unions"
~~~

---

### Task 5: Give the real Agent bridge the selected draft and plan schemas

**Files:**
- Modify: packages/model-ports/src/generation/text.ts
- Test: packages/model-ports/test/generation.test.ts
- Modify: packages/agent-runtime/src/model-bridge.ts
- Modify: packages/agent-runtime/src/openai-agents-planning-adapter.ts
- Test: packages/agent-runtime/test/model-bridge.test.ts
- Test: packages/agent-runtime/test/openai-agents-planning-adapter.test.ts
- Create: packages/agent-runtime/test/openai-agents-production-bridge.test.ts

**Interfaces:**
- Extends OpenAiAgentsPlanningAdapterConfig with execution_request_schemas.
- Produces AgentPlanningExecutionSchemaCatalog and a per-request output schema.
- Keeps TextGenerationPort signature unchanged.

- [ ] **Step 1: Write failing prompt-bound tests**

Change model-port tests to accept exactly 512 * 1_024 ASCII characters and reject one more. Add a multibyte model-bridge case that exceeds 512 KiB UTF-8 and asserts zero Provider calls:

~~~ts
await expect(model.getResponse(request({
  systemInstructions: oversized,
}))).rejects.toMatchObject({
  code: "invalid_request",
  diagnostic: {
    reason: "prompt_too_large",
    schema_version: 1,
    stage: "model_planning",
  },
  retryable: false,
});
expect(textPort.calls).toHaveLength(0);
~~~

- [ ] **Step 2: Write dynamic-schema and real Runner tests**

In the mocked adapter test, configure a two-branch Standard schema and assert execution_request.input equals it, kind.const is standard, and plan has concrete properties/required fields.

Create openai-agents-production-bridge.test.ts without vi.mock. Use a fake TextGenerationPort that captures the request and returns the reviewed candidate. Assert:

~~~ts
expect(port.calls).toHaveLength(1);
expect(port.calls[0]!.prompt).toContain("\"oneOf\"");
expect(port.calls[0]!.prompt).toContain("\"n_scenes\"");
expect(port.calls[0]!.prompt).toContain("\"approval_points\"");
expect(result).toEqual({
  candidate: reviewed.candidate,
  status: "candidate",
});
~~~

- [ ] **Step 3: Run tests and verify RED**

~~~bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/openai-agents-production-bridge.test.ts
~~~

Expected: FAIL because the 20,000-character bound and opaque output schema remain.

- [ ] **Step 4: Align prompt bounds**

Export and use:

~~~ts
export const MAX_TEXT_GENERATION_PROMPT_CHARACTERS = 512 * 1_024;
~~~

Keep model-bridge MAX_PROMPT_BYTES byte-based at 512 * 1_024. Throw AgentPlanningFailure with invalid_request/model_planning/prompt_too_large/retryable false before TextGenerationPort is called.

- [ ] **Step 5: Capture a strict seven-key schema catalog**

Add:

~~~ts
export type AgentPlanningExecutionKind =
  | "standard"
  | "asset-based"
  | "digital-human"
  | "image-to-video"
  | "action-transfer"
  | "audio-transcription"
  | "batch";

export type AgentPlanningExecutionSchemaCatalog = Readonly<
  Record<AgentPlanningExecutionKind, PortableJsonSchema>
>;
~~~

Define the matching runtime parser rather than casting strings:

~~~ts
const agentPlanningExecutionKindSchema = z.enum([
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
  "audio-transcription",
  "batch",
]);
~~~

parseConfig requires exactly all seven keys and parses each with portableJsonSchemaSchema. Clone and freeze each value.

Select batch only when capability_requirements includes batch; otherwise parse request.pipeline.id as an execution kind.

- [ ] **Step 6: Build one per-request output schema**

Retain the current safe top-level citation, skill, and digest fields. Replace opaque members with:

~~~ts
execution_request: {
  additionalProperties: false,
  properties: {
    input: executionSchema,
    kind: { const: executionKind, type: "string" },
  },
  required: ["input", "kind"],
  type: "object",
},
plan: portableJsonSchemaFromZod(creativePlanSchema),
~~~

Construct Agent only after request/context validation and selection. Do not include the other six schemas.

- [ ] **Step 7: Run Runtime/model-port/Provider regressions**

~~~bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/openai-agents-production-bridge.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts packages/provider-adapters/test/token-plan-text.test.ts
~~~

Expected: PASS; real Runner calls the fake port once and over-bound UTF-8 calls it zero times.

- [ ] **Step 8: Commit**

~~~bash
git add packages/model-ports/src/generation/text.ts packages/model-ports/test/generation.test.ts packages/agent-runtime/src/model-bridge.ts packages/agent-runtime/src/openai-agents-planning-adapter.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/openai-agents-production-bridge.test.ts
git commit -m "fix: expose typed schemas to agent planning"
~~~

---

### Task 6: Normalize model drafts before Plan Validator

**Files:**
- Create: packages/agent-planning/src/execution-request-normalizer.ts
- Modify: packages/agent-planning/src/ports.ts
- Modify: packages/agent-planning/src/coordinator.ts
- Modify: packages/agent-planning/src/index.ts
- Create: packages/agent-planning/test/execution-request-normalizer.test.ts
- Modify: packages/agent-planning/test/coordinator.test.ts

**Interfaces:**
- Produces: AgentExecutionRequestNormalizerPort.normalize(candidate, validation).
- Produces: DeterministicAgentExecutionRequestNormalizer.
- Requires: resolveDefaultTemplate(kind) for standard and asset-based.
- Coordinator invokes it exactly once before Validator.

- [ ] **Step 1: Write failing Standard normalization tests**

Use a literal Standard draft omitting template, concurrency, FPS, speech speed/voice, prompt bounds, narration bounds, and nullable resources. Assert hand-derived defaults:

~~~ts
expect(normalized.execution_request).toMatchObject({
  kind: "standard",
  input: {
    bgm: { mode: "none", music: null, volume: 0 },
    execution: { runninghub_concurrency: 1 },
    n_scenes: 5,
    narration_max_words: 20,
    narration_min_words: 5,
    schema_version: 2,
    speech: {
      reference_audio: null,
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    },
    template: DEFAULT_TEMPLATE,
    template_params: null,
    video_fps: 30,
    visual: { max_prompt_words: 60, min_prompt_words: 30 },
  },
});
~~~

Add wrong-kind and invalid-draft cases. Both must throw AgentPlanningFailure with invalid_model_output/plan_validation/model_output_schema_mismatch and no Zod issue text.

- [ ] **Step 2: Run new test and verify RED**

~~~bash
pnpm exec vitest run packages/agent-planning/test/execution-request-normalizer.test.ts
~~~

Expected: FAIL because the normalizer/port do not exist.

- [ ] **Step 3: Define the port**

~~~ts
export interface AgentExecutionRequestNormalizerPort {
  normalize(
    candidate: AgentPlanCandidateV2,
    validation: PlanValidationContext,
  ): Promise<AgentPlanCandidateV2>;
}
~~~

Add normalizer to AgentPlanningCoordinatorDependencies.

The production class captures this narrow dependency:

~~~ts
export interface AgentExecutionRequestNormalizerDependencies {
  resolveDefaultTemplate(
    kind: "standard" | "asset-based",
  ): Promise<TemplateBundleRef>;
}

export class DeterministicAgentExecutionRequestNormalizer
  implements AgentExecutionRequestNormalizerPort {
  constructor(
    private readonly dependencies:
      AgentExecutionRequestNormalizerDependencies,
  ) {}
}
~~~

- [ ] **Step 4: Implement deterministic dispatch**

Parse candidate, derive expected kind from validation.request using the same batch rule, require matching candidate kind, and dispatch:

~~~ts
switch (kind) {
  case "standard":
    input = createStandardInput(rawInput, {
      defaultTemplate:
        await dependencies.resolveDefaultTemplate("standard"),
    });
    break;
  case "asset-based":
    input = createAssetBasedInput(rawInput, {
      defaultTemplate:
        await dependencies.resolveDefaultTemplate("asset-based"),
    });
    break;
  case "digital-human":
    input = createDigitalHumanInput(rawInput);
    break;
  case "image-to-video":
    input = createImageToVideoInput(rawInput);
    break;
  case "action-transfer":
    input = createActionTransferInput(rawInput);
    break;
  case "audio-transcription":
    input = audioTranscriptionInputSchema.parse(rawInput);
    break;
  case "batch":
    input = desktopBatchCreateInputSchema.parse(rawInput);
    break;
}
~~~

Return a fresh agentPlanCandidateV2Schema.parse value. Re-throw an existing
AgentPlanningFailure unchanged so an authoritative missing-default failure keeps
its invalid_planning_input reason. Map every other validation/default-resolution
error to the safe typed schema mismatch; do not copy Zod issues.

- [ ] **Step 5: Insert normalization before validation**

~~~ts
const normalized =
  await this.#dependencies.normalizer.normalize(
    result.candidate,
    prepared.validation,
  );
bundle = await this.#dependencies.validator.validate(
  normalized,
  prepared.validation,
);
~~~

Coordinator fixtures get an identity normalizer for unrelated tests. Preserve the ExecutionModelUnavailable special branch.

- [ ] **Step 6: Add one test for each other execution kind**

Use existing application fixtures/schemas and assert output is accepted by parseAgentExecutionRequest. The batch case uses request Pipeline standard plus capability requirement batch, proving the special mapping. Do not duplicate application packages' field-by-field tests.

- [ ] **Step 7: Run planning/application regressions**

~~~bash
pnpm exec vitest run packages/agent-planning/test/execution-request-normalizer.test.ts packages/agent-planning/test/coordinator.test.ts packages/agent-planning/test/plan-validator.test.ts packages/application/test
~~~

Expected: PASS; Validator receives normalized input and raw draft is never persisted.

- [ ] **Step 8: Commit**

~~~bash
git add packages/agent-planning/src/execution-request-normalizer.ts packages/agent-planning/src/ports.ts packages/agent-planning/src/coordinator.ts packages/agent-planning/src/index.ts packages/agent-planning/test/execution-request-normalizer.test.ts packages/agent-planning/test/coordinator.test.ts
git commit -m "fix: normalize agent execution drafts"
~~~

---

### Task 7: Wire trusted schemas/defaults and reproduce the report

**Files:**
- Create: apps/desktop/src/utility/agent/planning-schemas.ts
- Modify: apps/desktop/src/utility/agent/runtime-factory.ts
- Modify: apps/desktop/src/utility/index.ts
- Test: apps/desktop/test/utility/agent-service.test.ts
- Create: apps/desktop/test/utility/agent-planning-production-bridge.test.ts

**Interfaces:**
- Produces: desktopAgentPlanningExecutionSchemas with seven exact keys.
- Extends: AgentRuntimeBuilderInput.execution_request_schemas.
- Supplies: Coordinator normalizer and authoritative Standard/Asset template resolver.

- [ ] **Step 1: Write failing schema-catalog test**

~~~ts
expect(
  Object.keys(desktopAgentPlanningExecutionSchemas).sort(),
).toEqual([
  "action-transfer",
  "asset-based",
  "audio-transcription",
  "batch",
  "digital-human",
  "image-to-video",
  "standard",
]);
expect(
  desktopAgentPlanningExecutionSchemas.standard,
).toMatchObject({ oneOf: expect.any(Array) });
expect(
  desktopAgentPlanningExecutionSchemas["asset-based"],
).toMatchObject({
  properties: expect.objectContaining({
    assets: expect.any(Object),
  }),
  type: "object",
});
~~~

This catches an empty or transform-collapsed production schema.

- [ ] **Step 2: Write the reported production-bridge test**

Use the literal goal:

~~~text
根据苏轼的《赤壁赋》，给我生成一段视频，表达其中最著名核心的部分句子的意境。
~~~

Compose real OpenAiAgentsPlanningAdapter, OnePixAgentsModelProvider, DeterministicAgentExecutionRequestNormalizer, and PlanValidator. Fake only TextGenerationPort. Its response contains a valid Standard draft without template, execution, FPS, speech defaults, or narration/prompt bounds.

Assert:

~~~ts
expect(request.constraints).not.toHaveProperty(
  "task_creation_defaults",
);
expect(textPort.calls).toHaveLength(1);
expect(textPort.calls[0]!.prompt).toContain("\"n_scenes\"");
expect(validated.execution_request.kind).toBe("standard");
expect(validated.execution_request.input).toMatchObject({
  execution: { runninghub_concurrency: 1 },
  template: DEFAULT_TEMPLATE,
  video_fps: 30,
});
~~~

- [ ] **Step 3: Run tests and verify RED**

~~~bash
pnpm exec vitest run apps/desktop/test/utility/agent-planning-production-bridge.test.ts apps/desktop/test/utility/agent-service.test.ts
~~~

Expected: FAIL because the desktop catalog/builder/normalizer wiring does not exist.

- [ ] **Step 4: Build the desktop schema catalog**

~~~ts
export const desktopAgentPlanningExecutionSchemas =
  Object.freeze({
    "action-transfer":
      portableJsonSchemaFromZod(actionTransferDraftInputSchema),
    "asset-based":
      portableJsonSchemaFromZod(assetBasedDraftInputSchema),
    "audio-transcription":
      portableJsonSchemaFromZod(audioTranscriptionInputSchema),
    batch:
      portableJsonSchemaFromZod(desktopBatchCreateInputSchema),
    "digital-human":
      portableJsonSchemaFromZod(digitalHumanDraftInputSchema),
    "image-to-video":
      portableJsonSchemaFromZod(imageToVideoDraftInputSchema),
    standard:
      portableJsonSchemaFromZod(standardDraftInputSchema),
  }) satisfies AgentPlanningExecutionSchemaCatalog;
~~~

- [ ] **Step 5: Pass the catalog through production Runtime builders**

Add execution_request_schemas to AgentRuntimeBuilderInput, include the desktop catalog in every runtimeBuilder call, and pass it to OpenAiAgentsPlanningAdapter. Runtime-factory tests assert a custom builder receives the frozen catalog and later mutation cannot alter retained schemas.

- [ ] **Step 6: Wire authoritative defaults and normalizer**

At Utility composition create DeterministicAgentExecutionRequestNormalizer.
For Standard, call selectStandardDefaultTemplate on the authoritative catalog.
For Asset-based, match the first visible catalog entry with the same exact ID
used by the direct Asset form:
- standard: onepix.1080x1920.image-default
- asset-based: onepix.1080x1920.asset-default

Return only the bounded reference fields, not the full catalog entry:

~~~ts
return templateBundleRefSchema.parse({
  digest: candidate.digest,
  id: candidate.id,
  version: candidate.version,
});
~~~

If no matching visible template exists, throw:

~~~ts
throw new AgentPlanningFailure({
  code: "invalid_request",
  diagnostic: {
    reason: "invalid_planning_input",
    schema_version: 1,
    stage: "plan_validation",
  },
  retryable: false,
});
~~~

Pass the normalizer to AgentPlanningCoordinator. Do not mount hidden direct forms and do not expose template catalogs to Renderer.

- [ ] **Step 7: Run desktop regressions**

~~~bash
pnpm exec vitest run apps/desktop/test/utility/agent-planning-production-bridge.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx
~~~

Expected: PASS. The reported request reaches a validator-approved Standard bundle in the test composition.

- [ ] **Step 8: Commit**

~~~bash
git add apps/desktop/src/utility/agent/planning-schemas.ts apps/desktop/src/utility/agent/runtime-factory.ts apps/desktop/src/utility/index.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts
git commit -m "fix: connect agent planning schemas and defaults"
~~~

---

### Task 8: Final regression and task verification

**Files:**
- Review only. Do not change source after successful task verification.

**Interfaces:**
- Consumes all prior tasks.
- Produces fresh evidence for handoff.

- [ ] **Step 1: Run the complete focused regression set**

~~~bash
pnpm exec vitest run \
  packages/agent-contracts/test/agent-contracts.test.ts \
  packages/agent-contracts/test/agent-session.test.ts \
  packages/contracts/test/agent.test.ts \
  packages/model-ports/test/generation.test.ts \
  packages/agent-runtime/test/model-bridge.test.ts \
  packages/agent-runtime/test/configuration-planning-adapter.test.ts \
  packages/agent-runtime/test/openai-agents-planning-adapter.test.ts \
  packages/agent-runtime/test/openai-agents-production-bridge.test.ts \
  packages/agent-planning/test/execution-request-normalizer.test.ts \
  packages/agent-planning/test/coordinator.test.ts \
  packages/agent-planning/test/plan-validator.test.ts \
  apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/utility/agent-planning-production-bridge.test.ts \
  apps/desktop/test/renderer/agent-planning-workspace.test.tsx \
  apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx
~~~

Expected: every listed file PASS with no warning or unhandled rejection.

- [ ] **Step 2: Inspect the full change before repository verification**

~~~bash
git status --short
git diff --check
git diff 11141ecd --stat
~~~

Confirm only planned Agent contracts, Runtime, Planning, Desktop wiring, Renderer copy, tests, spec, and plan changed. If code changes are needed, make them now and rerun the focused set.

- [ ] **Step 3: Run the required verifier exactly once after the last change**

~~~bash
pnpm verify:task
~~~

Expected: exit 0. Record executed and explicitly omitted checks. Do not rerun unless a later code change invalidates the result.

- [ ] **Step 4: Review fresh evidence**

~~~bash
git status --short
git log --oneline -8
~~~

Confirm no unstaged/uncommitted implementation changes and verification belongs to current HEAD.

- [ ] **Step 5: Prepare final handoff**

Report:
- production root cause and normalized-schema fix;
- failure reply content and safety boundary;
- focused test results;
- pnpm verify:task result;
- omitted full E2E, packaging, Release Hardening, Agent Creation, performance, stability, and supply-chain gates with repository-guide reason.
