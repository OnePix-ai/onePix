import {
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentSessionSchema,
  MAX_AGENT_CONTEXT_BYTES,
  type AgentRuntimePortV2,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import type { AgentExecutionRequestV1 } from "@onepix/agent-planning";
import { createStandardInput } from "@onepix/application";
import {
  agentStatusEventSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityEvent,
} from "@onepix/contracts";
import { templateBundleRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import {
  AgentUtilityService,
  DesktopAgentPlanningPreparer,
  projectAgentSessionView,
} from "../../src/utility/agent/service.js";
import {
  DesktopAgentExecutionStartPort,
} from "../../src/utility/agent/execution-start-port.js";
import {
  createAgentRuntimeFactory,
} from "../../src/utility/agent/runtime-factory.js";
import { createE2eAgentRuntime } from "../../src/utility/agent/e2e-fixture-runtime.js";
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../../src/utility/runtime.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;
const FIXTURE_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;
const FIXTURE_CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}] as const;
const BUDGET = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 8,
} as const;
const GOAL = agentGoalRequestSchema.parse({
  budget: BUDGET,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Create a deterministic fixture video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});

function internalSession(status: AgentSessionV1["status"] = "planning") {
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    created_at: NOW,
    goal_request: GOAL,
    revision: status === "idle" ? 0 : 1,
    schema_version: 1,
    status,
    updated_at: NOW,
  });
}

function reviewedSession(modelId: string): AgentSessionV1 {
  const selection = { ...FIXTURE_SELECTION, model_id: modelId };
  const input = createStandardInput({
    mode: "fixed",
    schema_version: 2,
    speech: { mode: "direct", selection },
    text: "Create one concise scene.",
    text_selection: selection,
    visual: selection,
  }, {
    defaultTemplate: templateBundleRefSchema.parse({
      digest: "c".repeat(64),
      id: "onepix.1080x1920.agent",
      version: "1.0.0",
    }),
  });
  const plan = {
    approval_points: [],
    budget: BUDGET,
    capability_requirements: [],
    constraints: {},
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 100,
      tool_calls: 1,
    },
    max_steps: 1,
    pipeline: { id: "standard", version: "1.0.0" },
    schema_version: 1,
    steps: [{
      description: "Prepare the deterministic request.",
      id: "prepare-request",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
      version: "1.0.0",
    }],
    target_artifacts: [{
      kind: "video",
      path: `agent/${SESSION_ID}/output.mp4`,
    }],
  } as const;
  const bundle = agentPlanBundleSchema.parse({
    agent_session_id: SESSION_ID,
    bundle_digest: "c".repeat(64),
    citations: [],
    context_digest: "d".repeat(64),
    execution_request: { input, kind: "standard" },
    model_digest: "e".repeat(64),
    plan,
    plan_id: `pln_${"f".repeat(32)}`,
    prompt_digest: "1".repeat(64),
    registry_digest: "2".repeat(64),
    schema_version: 1,
    skill: { id: "script-to-video", version: "1.0.0" },
    skill_set_digest: "3".repeat(64),
    status: "awaiting_approval",
  });
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    bundle,
    created_at: NOW,
    goal_request: GOAL,
    revision: 2,
    schema_version: 1,
    status: "awaiting_approval",
    updated_at: NOW,
  });
}

describe("Agent runtime factory", () => {
  it("freezes exact fixture selections into its Standard V2 execution request", async () => {
    const runtime = createE2eAgentRuntime(templateBundleRefSchema.parse({
      digest: "c".repeat(64),
      id: "onepix.1080x1920.agent",
      version: "1.0.0",
    }));
    const result = await runtime.plan({
      ...GOAL,
      agent_session_id: SESSION_ID,
      budget: { ...BUDGET, max_approval_points: 1 },
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 2,
      target_artifacts: [{ kind: "video", path: `agent/${SESSION_ID}/output.mp4` }],
    } as never, {
      available_skills: [{ id: "script-to-video", version: "1.0.0" }],
      available_tools: [{ id: "media.render", version: "1.0.0" }],
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      context_items: [],
      skill_manifests: [{
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        id: "script-to-video",
        version: "1.0.0",
      }],
    } as never, { signal: new AbortController().signal });

    expect(result).toMatchObject({
      candidate: {
        execution_request: {
          input: {
            schema_version: 2,
            speech: { selection: FIXTURE_SELECTION },
            text_selection: FIXTURE_SELECTION,
            visual: expect.objectContaining(FIXTURE_SELECTION),
          },
          kind: "standard",
        },
      },
      status: "candidate",
    });
  });

  it("fails the fixture planner closed when a direct capability selection is ambiguous", async () => {
    const runtime = createE2eAgentRuntime(templateBundleRefSchema.parse({
      digest: "c".repeat(64),
      id: "onepix.1080x1920.agent",
      version: "1.0.0",
    }));
    const result = await runtime.plan({
      ...GOAL,
      agent_session_id: SESSION_ID,
      budget: { ...BUDGET, max_approval_points: 1 },
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 2,
      target_artifacts: [{ kind: "video", path: `agent/${SESSION_ID}/output.mp4` }],
    } as never, {
      available_skills: [{ id: "script-to-video", version: "1.0.0" }],
      available_tools: [{ id: "media.render", version: "1.0.0" }],
      capability_catalog: [
        ...FIXTURE_CAPABILITY_CATALOG,
        {
          alias: "Alternate",
          capabilities: ["text"],
          model_display_name: "Alternate Agent Model",
          model_id: "alternate-agent-model",
          profile_id: "provider_profile_00000000000000000000000001",
          provider_display_name: "Alternate",
          provider_id: "alternate",
        },
      ],
      context_items: [],
      skill_manifests: [{
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        id: "script-to-video",
        version: "1.0.0",
      }],
    } as never, { signal: new AbortController().signal });

    expect(result).toEqual({ reason: "agent_disabled", status: "disabled" });
  });

  it("reports provider_unavailable without resolving Text or invoking a runtime", async () => {
    let resolvedText = 0;
    let runtimeCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainCurrent() {
          return {
            defaults: {},
            release() {},
            resolveText() {
              resolvedText += 1;
              throw new Error("must not resolve");
            },
            snapshot: { profiles: [] },
          } as never;
        },
      },
      runtimeBuilder() {
        runtimeCalls += 1;
        throw new Error("must not build");
      },
    });

    expect(await factory.availability()).toEqual({
      available: false,
      reason: "provider_unavailable",
    });
    expect(resolvedText).toBe(0);
    expect(runtimeCalls).toBe(0);
  });

  it("uses an explicit development fixture but never enables it in packaged mode", async () => {
    const fixtureCalls: unknown[] = [];
    const fixture: AgentRuntimePortV2 = {
      async plan(request, context) {
        fixtureCalls.push({ context, request });
        return { reason: "agent_disabled", status: "disabled" };
      },
    };
    const development = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });
    const packaged = createAgentRuntimeFactory({
      executionMode: "packaged",
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    expect(await development.availability()).toEqual({
      available: true,
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      provider_profile_id: "provider_profile_00000000000000000000000000",
    });
    expect(await packaged.availability()).toEqual({
      available: false,
      reason: "provider_unavailable",
    });
    expect(fixtureCalls).toHaveLength(0);
  });

  it("projects a distinct exact fixture profile when the E2E catalog drifts", async () => {
    let drifted = false;
    const fixture: AgentRuntimePortV2 = {
      async plan() {
        return { reason: "agent_disabled", status: "disabled" };
      },
    };
    const factory = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureCatalogDrifted: () => drifted,
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    await expect(factory.availability()).resolves.toEqual({
      available: true,
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      provider_profile_id: "provider_profile_00000000000000000000000000",
    });
    const executionSelection = await factory.selection();

    drifted = true;
    await expect(factory.availability()).resolves.toEqual({
      available: true,
      capability_catalog: [{
        alias: "Staging",
        capabilities: ["image", "speech", "text", "video", "vision"],
        model_display_name: "fixture",
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000005",
        provider_display_name: "Deterministic",
        provider_id: "deterministic",
      }],
      provider_profile_id: "provider_profile_00000000000000000000000005",
    });
    await expect(factory.selection()).resolves.toEqual(executionSelection);
  });

  it("projects every enabled verified model and workflow from one retained lease", async () => {
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainCurrent() {
          return providerLeaseFixture(() => { releases += 1; });
        },
      },
    });

    const availability = await factory.availability();

    expect(availability).toEqual({
      available: true,
      capability_catalog: [
        {
          alias: "Production",
          capabilities: ["image", "text"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
        },
        {
          alias: "Production",
          capabilities: ["speech"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
          workflow: {
            display_name: "Reviewed speech workflow",
            workflow_id: "speech-reviewed",
          },
        },
        {
          alias: "Staging",
          capabilities: ["image", "text"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
        },
      ],
      provider_profile_id: "provider_profile_01j00000000000000000000000",
    });
    expect(releases).toBe(1);
    const serialized = JSON.stringify(availability);
    for (const forbidden of [
      "credential_ref",
      "secret-value",
      "https://provider.example",
      "provider_snapshot_",
      "/private/",
      "task_inventory",
      "parameter_schema",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("fails availability closed when safe catalog projection rejects a display identity", async () => {
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainCurrent() {
          const lease = providerLeaseFixture(() => { releases += 1; }) as never;
          (lease as { snapshot: { profiles: Array<{ alias: string }> } }).snapshot.profiles[0]!.alias =
            "/private/provider.json";
          return lease;
        },
      },
    });

    await expect(factory.availability()).resolves.toEqual({
      available: false,
      reason: "registry_invalid",
    });
    expect(releases).toBe(1);
  });
});

describe("DesktopAgentExecutionStartPort", () => {
  it("maps a single request to exactly one ordinary Task start", async () => {
    const taskCalls: unknown[] = [];
    const batchCalls: unknown[] = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start(request) { batchCalls.push(request); } },
      tasks: {
        async cancel() {},
        async start(taskId, request) { taskCalls.push({ request, taskId }); },
      },
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const request = {
      input,
      kind: "standard",
    } as const satisfies AgentExecutionRequestV1;

    const first = await start.start(request, { idempotency_key: "d".repeat(64) });
    const replay = await start.start(request, { idempotency_key: "d".repeat(64) });

    expect(first).toEqual(replay);
    expect(taskCalls).toHaveLength(1);
    expect(batchCalls).toHaveLength(0);
    expect(taskCalls[0]).toMatchObject({
      request: { pipeline_id: "standard", pipeline_version: "1.0.0" },
      taskId: first.pipeline_task_id,
    });
  });

  it("maps a Batch request to exactly one bounded Batch start", async () => {
    const taskCalls: unknown[] = [];
    const batchCalls: unknown[] = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start(request) { batchCalls.push(request); } },
      tasks: {
        async cancel() {},
        async start(taskId, request) { taskCalls.push({ request, taskId }); },
      },
    });
    const request = {
      input: {
        configuration: {
          n_scenes: 3,
          speech: { mode: "direct", selection: FIXTURE_SELECTION },
          text_selection: FIXTURE_SELECTION,
          visual: { ...FIXTURE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 2,
        topics: ["first", "second"],
      },
      kind: "batch",
    } as const satisfies AgentExecutionRequestV1;

    const started = await start.start(request, { idempotency_key: "e".repeat(64) });

    expect(taskCalls).toHaveLength(0);
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]).toMatchObject({
      batch_id: started.pipeline_task_id,
      child_task_ids: expect.arrayContaining([expect.stringMatching(/^task_/u)]),
      input: request.input,
    });
  });

  it("aborts owned Batch work and cancels owned Tasks when disposed", async () => {
    let batchSignal: AbortSignal | undefined;
    const cancelledTaskIds: string[] = [];
    const pending = new Promise<void>(() => undefined);
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        start(_request, signal) {
          batchSignal = signal;
          return pending;
        },
      },
      tasks: {
        async cancel(taskId) { cancelledTaskIds.push(taskId); },
        start() { return pending; },
      },
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const taskStart = start.start({ input: standard, kind: "standard" }, {
      idempotency_key: "a".repeat(64),
    });
    const batchStart = start.start({
      input: {
        configuration: {
          n_scenes: 3,
          speech: { mode: "direct", selection: FIXTURE_SELECTION },
          text_selection: FIXTURE_SELECTION,
          visual: { ...FIXTURE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 2,
        topics: ["first"],
      },
      kind: "batch",
    }, { idempotency_key: "b".repeat(64) });
    await Promise.resolve();

    start.dispose();

    const task = await taskStart;
    await batchStart;
    expect(batchSignal?.aborted).toBe(true);
    expect(cancelledTaskIds).toEqual([task.pipeline_task_id]);
    await expect(start.start({ input: standard, kind: "standard" }, {
      idempotency_key: "f".repeat(64),
    })).rejects.toThrow("agent_start_disposed");
  });
});

describe("AgentUtilityService", () => {
  it("fails closed before planning when the Provider is unavailable", async () => {
    let planCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return internalSession(); },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { planCalls += 1; return internalSession(); },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return { available: false, reason: "provider_unavailable" } as const;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      request: GOAL,
      request_id: "agent_request_plan",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    }));

    expect(planCalls).toBe(0);
    expect(events).toEqual([expect.objectContaining({
      error: { code: "unavailable", retryable: true },
      type: "agent.failed",
    })]);
  });

  it("rejects approval server-side when the reviewed exact profiles leave the catalog", async () => {
    const reviewed = reviewedSession("fixture");
    const summary = projectAgentSessionView(reviewed, OWNER_TOKEN).plan!;
    let approvalCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { approvalCalls += 1; return reviewed; },
        async cancel() { return reviewed; },
        dispose() {},
        async plan() { return reviewed; },
        async reject() { return reviewed; },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_catalog: [{
              ...FIXTURE_CAPABILITY_CATALOG[0],
              alias: "Staging",
              profile_id: "provider_profile_00000000000000000000000005",
            }],
            provider_profile_id: "provider_profile_00000000000000000000000005",
          } as const;
        },
      },
      sessions: {
        async get() { return reviewed; },
        async list() { return [reviewed]; },
        async save() { return true; },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      decision: {
        agent_session_id: reviewed.agent_session_id,
        approval_id: `approval-${summary.plan_id}-${String(reviewed.revision)}`,
        budget: summary.budget,
        bundle_digest: summary.bundle_digest,
        context_digest: summary.context_digest,
        decision: "approved",
        owner_token: OWNER_TOKEN,
        plan_id: summary.plan_id,
        schema_version: 1,
      },
      request_id: "agent_request_approve_drifted",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.approve-and-start",
    }));

    expect(approvalCalls).toBe(0);
    expect(events).toEqual([expect.objectContaining({
      error: { code: "unavailable", retryable: true },
      type: "agent.failed",
    })]);
  });

  it("projects an internal session without goal, execution request, paths, or raw output", () => {
    const projected = projectAgentSessionView(internalSession(), OWNER_TOKEN);
    expect(agentStatusEventSchema.parse({
      schema_version: 1,
      sequence: 0,
      session: projected,
      timestamp: NOW,
    }).session).toEqual(projected);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("goal_request");
    expect(serialized).not.toContain("execution_request");
    expect(serialized).not.toContain("raw_model_output");
  });

  it("projects a reviewed slash-delimited model identity without exposing the request", () => {
    const projected = projectAgentSessionView(reviewedSession("org/model-name"), OWNER_TOKEN);

    expect(projected.plan?.capability_selections).toEqual([
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "text" },
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "speech" },
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "visual" },
    ]);
    expect(JSON.stringify(projected)).not.toContain("execution_request");
  });

  it("removes every chunk through the document-level store contract", async () => {
    const removed: string[] = [];
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return internalSession(); },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { return internalSession(); },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: {
        async deleteDocument(documentId: string) {
          removed.push(documentId);
          return true;
        },
      },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            provider_profile_id: "provider_profile_00000000000000000000000000",
          } as const;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      request: { document_id: "agent-document" },
      request_id: "agent_request_remove_document",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.document-remove",
    }));

    expect(removed).toEqual(["agent-document"]);
    expect(events).toEqual([expect.objectContaining({
      document_id: "agent-document",
      type: "agent.document-removed",
    })]);
  });
});

describe("DesktopAgentPlanningPreparer", () => {
  it("allocates confined targets and binds the selected Pipeline, Skill, and model digest", async () => {
    const assemblyInputs: unknown[] = [];
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          assemblyInputs.push(input);
          return {
            context: { agent_session_id: SESSION_ID } as never,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [
        { id: "standard", version: "1.0.0" },
        { id: "image-to-video", version: "1.0.0" },
      ],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });
    const preferred = agentGoalRequestSchema.parse({
      ...GOAL,
      preferred_pipeline: { id: "image-to-video", version: "1.0.0" },
    });

    const prepared = await preparer.prepare(preferred, SESSION_ID);

    expect(prepared.request).toMatchObject({
      agent_session_id: SESSION_ID,
      pipeline: { id: "image-to-video", version: "1.0.0" },
      target_artifacts: [{
        kind: "video",
        path: `agent/${SESSION_ID}/output-01.mp4`,
      }],
    });
    expect(prepared.expected_model_digest).toBe("d".repeat(64));
    expect(assemblyInputs).toEqual([expect.objectContaining({
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
      selected_skills: [{ id: "image-to-video", version: "1.0.0" }],
    })]);
    expect(JSON.stringify(prepared)).not.toContain("/tmp/");
  });
});

describe("Utility Agent routing", () => {
  it("initializes, routes closed Agent commands, and disposes the service", async () => {
    let listener: ((value: unknown) => void) | undefined;
    const posted: UtilityEvent[] = [];
    const port: UtilityPort = {
      onMessage(next) {
        listener = next;
        return () => { listener = undefined; };
      },
      postMessage(event) { posted.push(event); },
    };
    const calls: string[] = [];
    const runtime = createUtilityRuntime(
      port,
      { now: () => new Date(NOW) },
      {
        agentService: {
          dispose() { calls.push("dispose"); },
          async handle(command) { calls.push(`handle:${command.type}`); },
          async initialize() { calls.push("initialize"); },
        },
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual(["initialize"]);
    expect(posted.at(-1)).toMatchObject({ type: "health.ready" });
    listener?.({
      request_id: "agent_request_current",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.current",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toContain("handle:agent.current");

    runtime.dispose();
    expect(calls.at(-1)).toBe("dispose");
  });
});

function unavailableProviderHost() {
  return {
    retainCurrent() {
      return {
        defaults: {},
        release() {},
        snapshot: { profiles: [] },
      } as never;
    },
  };
}

function providerLeaseFixture(onRelease: () => void) {
  const adapter = { id: "reviewed-adapter", version: "1.0.0" } as const;
  const model = {
    adapter,
    capabilities: ["text", "image", "workflow"],
    input_modalities: ["text"],
    model_id: "shared-model",
    output_modalities: ["text"],
    parameter_schema: { hidden: { type: "string" } },
    provider_id: "reviewed-provider",
    verified: true,
    version: "1.0.0",
  } as const;
  const unverified = { ...model, model_id: "unverified-model", verified: false } as const;
  const production = {
    alias: "Production",
    config: { private_setting: "secret-value" },
    credential_ref: "cred_secret_value",
    display_name: "Reviewed Provider",
    enabled: true,
    endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
    models: [model, unverified],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "reviewed-provider",
  } as const;
  const staging = {
    ...production,
    alias: "Staging",
    credential_ref: "cred_staging_secret_value",
    models: [model],
    profile_id: "provider_profile_01j00000000000000000000001",
  } as const;
  const disabled = {
    ...production,
    alias: "Disabled",
    enabled: false,
    models: [model],
    profile_id: "provider_profile_01j00000000000000000000002",
  } as const;
  return {
    catalog: [
      { alias: production.alias, model, profile_id: production.profile_id },
      { alias: production.alias, model: unverified, profile_id: production.profile_id },
      { alias: staging.alias, model, profile_id: staging.profile_id },
      { alias: disabled.alias, model, profile_id: disabled.profile_id },
    ],
    defaults: {
      text: {
        model_id: model.model_id,
        profile_id: production.profile_id,
        provider_id: production.provider_id,
      },
    },
    release: onRelease,
    resolveText() { throw new Error("not used"); },
    snapshot: {
      profiles: [production, staging, disabled],
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    },
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    workflow_catalog: [{
      alias: production.alias,
      profile_id: production.profile_id,
      workflow: {
        adapter,
        capabilities: ["speech"],
        digest: "b".repeat(64),
        display_name: "Reviewed speech workflow",
        model_id: model.model_id,
        parameter_schema: { hidden: { type: "string" } },
        provider_id: production.provider_id,
        supports_cancel: false,
        version: "1.0.0",
        workflow_id: "speech-reviewed",
      },
    }],
  } as never;
}
