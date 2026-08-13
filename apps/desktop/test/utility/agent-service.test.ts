import {
  agentGoalRequestSchema,
  agentSessionSchema,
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
import {
  templateBundleRefSchema,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import type { TaskWorkspaceOwnership } from "@onepix/persistence";
import { describe, expect, it } from "vitest";

import {
  AgentWorkspaceBindingStore,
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
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../../src/utility/runtime.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;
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

function workspaceRecorder(
  saved: unknown[],
  hooks: { readonly created?: (record: TaskWorkspaceRecordV1) => void } = {},
) {
  return {
    async createOwned(record: TaskWorkspaceRecordV1) {
      saved.push(record);
      hooks.created?.(record);
      return { ownership: {} as TaskWorkspaceOwnership, status: "created" as const };
    },
    async deleteIfOwned() {
      return true;
    },
  };
}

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

function plannedSession() {
  return agentSessionSchema.parse({
    ...internalSession(),
    bundle: {
      agent_session_id: SESSION_ID,
      bundle_digest: "d".repeat(64),
      citations: [],
      context_digest: "c".repeat(64),
      execution_request: { input: {}, kind: "standard" },
      model_digest: "e".repeat(64),
      plan: {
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
          path: `agent/${SESSION_ID}/output-01.mp4`,
        }],
      },
      plan_id: `pln_${"f".repeat(32)}`,
      prompt_digest: "a".repeat(64),
      registry_digest: "b".repeat(64),
      schema_version: 1,
      skill: { id: "script-to-video", version: "1.0.0" },
      skill_set_digest: "9".repeat(64),
      status: "awaiting_approval",
    },
    revision: 3,
    status: "awaiting_approval",
  });
}

describe("Agent runtime factory", () => {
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
      provider_profile_id: "provider_profile_00000000000000000000000000",
    });
    expect(await packaged.availability()).toEqual({
      available: false,
      reason: "provider_unavailable",
    });
    expect(fixtureCalls).toHaveLength(0);
  });
});

describe("DesktopAgentExecutionStartPort", () => {
  it("creates one immutable workspace for the captured bundle digest", async () => {
    const saved: unknown[] = [];
    const key = "8".repeat(64);
    const session = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: { ...plannedSession().bundle!, bundle_digest: key },
    });
    const binding = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: workspaceRecorder(saved),
    });
    const taskId = `task_${"7".repeat(26)}` as const;
    binding.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: {
        display_title: "春季新品短片",
        output_policy: "project",
        project_id: `project_${"6".repeat(26)}`,
      },
    });

    await binding.bindBeforeStart(key, taskId);
    await binding.bindBeforeStart(key, taskId);

    expect(saved).toEqual([{
      created_at: NOW,
      display_title: "春季新品短片",
      output_policy: "project",
      project_id: `project_${"6".repeat(26)}`,
      schema_version: 1,
      task_id: taskId,
      updated_at: NOW,
    }]);
    await expect(binding.bindBeforeStart("9".repeat(64), taskId))
      .rejects.toThrow("agent_workspace_binding_missing");
    await expect(binding.bindBeforeStart(key, `task_${"5".repeat(26)}`))
      .rejects.toThrow("agent_workspace_binding_changed");
  });

  it("binds the Batch root and deterministic children before Batch execution", async () => {
    const effects: string[] = [];
    const saved: unknown[] = [];
    const key = "4".repeat(64);
    const batchSession = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: {
        ...plannedSession().bundle!,
        bundle_digest: key,
        execution_request: {
          input: {
            configuration: {
              n_scenes: 3,
              visual: { max_prompt_words: 60, min_prompt_words: 30 },
            },
            schema_version: 1,
            topics: ["first", "second"],
          },
          kind: "batch",
        },
      },
    });
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return batchSession; } },
      workspaces: workspaceRecorder(saved, {
        created(record) {
          effects.push(`workspace:${record.task_id}`);
        },
      }),
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        async start(request) {
          effects.push(`batch:${request.batch_id}`);
          expect(saved.map((record) => (record as { task_id: string }).task_id))
            .toEqual([request.batch_id, ...request.child_task_ids]);
        },
      },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const request = {
      input: {
        configuration: {
          n_scenes: 3,
          visual: { max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 1,
        topics: ["first", "second"],
      },
      kind: "batch",
    } as const satisfies AgentExecutionRequestV1;

    const started = await start.start(request, { idempotency_key: key });

    expect(saved).toHaveLength(3);
    expect(effects.at(-1)).toBe(`batch:${started.pipeline_task_id}`);
  });

  it("rolls back only owned workspace records when a Batch binding partially fails", async () => {
    const key = "3".repeat(64);
    const batchSession = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: {
        ...plannedSession().bundle!,
        bundle_digest: key,
        execution_request: {
          input: {
            configuration: {
              n_scenes: 3,
              visual: { max_prompt_words: 60, min_prompt_words: 30 },
            },
            schema_version: 1,
            topics: ["first", "second"],
          },
          kind: "batch",
        },
      },
    });
    const created: unknown[] = [];
    const deleted: TaskWorkspaceOwnership[] = [];
    const receipts: TaskWorkspaceOwnership[] = [];
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return batchSession; } },
      workspaces: {
        async createOwned(record) {
          created.push(record);
          const ownership = {} as TaskWorkspaceOwnership;
          receipts.push(ownership);
          return created.length === 3
            ? { error: new Error("workspace_write_failed"), ownership, status: "failed" as const }
            : { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          deleted.push(ownership);
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    await expect(workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`))
      .rejects.toThrow("workspace_write_failed");

    expect(created).toHaveLength(3);
    expect(deleted).toEqual([...receipts].reverse());
  });

  it("binds the captured workspace to the deterministic task before execution", async () => {
    const effects: string[] = [];
    const bound: Array<{ key: string; taskId: string }> = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() { effects.push("batch:start"); } },
      tasks: {
        async cancel() {},
        async start(taskId) { effects.push(`task:start:${taskId}`); },
      },
      workspace: {
        async bindBeforeStart(key, taskId) {
          bound.push({ key, taskId });
          effects.push(`workspace:bind:${taskId}`);
        },
      },
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Create one concise scene.",
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const key = "d".repeat(64);

    const first = await start.start({ input, kind: "standard" }, {
      idempotency_key: key,
    });
    const replay = await start.start({ input, kind: "standard" }, {
      idempotency_key: key,
    });

    expect(replay).toEqual(first);
    expect(bound).toEqual([{ key, taskId: first.pipeline_task_id }]);
    expect(effects).toEqual([
      `workspace:bind:${first.pipeline_task_id}`,
      `task:start:${first.pipeline_task_id}`,
    ]);
  });

  it("maps a single request to exactly one ordinary Task start", async () => {
    const taskCalls: unknown[] = [];
    const batchCalls: unknown[] = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start(request) { batchCalls.push(request); } },
      tasks: {
        async cancel() {},
        async start(taskId, request) { taskCalls.push({ request, taskId }); },
      },
      workspace: { async bindBeforeStart() {} },
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Create one concise scene.",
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
      workspace: { async bindBeforeStart() {} },
    });
    const request = {
      input: {
        configuration: {
          n_scenes: 3,
          visual: { max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 1,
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
      workspace: { async bindBeforeStart() {} },
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Create one concise scene.",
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
          visual: { max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 1,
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
  it("captures the immutable workspace beside the successful plan bundle", async () => {
    const captures: unknown[] = [];
    const events: UtilityEvent[] = [];
    const session = plannedSession();
    const workspace = {
      display_title: "春季新品短片",
      output_policy: "project" as const,
      project_id: `project_${"a".repeat(26)}`,
    };
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return session; },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan(request) {
          expect(request).toEqual(GOAL);
          return session;
        },
        async reject() { return internalSession("rejected"); },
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
            provider_profile_id: "provider_profile_01j00000000000000000000000",
          } as const;
        },
      },
      sessions: {
        async get() { return session; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: {
        capturePlan(binding) { captures.push(binding); },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      request: { request: GOAL, workspace },
      request_id: "agent_request_plan_project",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    }));

    expect(captures).toEqual([{
      agent_session_id: SESSION_ID,
      bundle_digest: "d".repeat(64),
      workspace,
    }]);
    expect(events.at(-1)).toMatchObject({ type: "agent.status" });
  });

  it("marks a recovered approvable plan stale when its workspace binding is unavailable", async () => {
    const session = plannedSession();
    const saved: AgentSessionV1[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return session; },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { return session; },
        async reject() { return internalSession("rejected"); },
        async replay() { return session.bundle! as never; },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish() {},
      runtime: {
        async availability() {
          return {
            available: true,
            provider_profile_id: "provider_profile_01j00000000000000000000000",
          } as const;
        },
      },
      sessions: {
        async get() { return session; },
        async list() { return [session]; },
        async save(next) { saved.push(next); return true; },
      },
      workspace: { capturePlan() {} },
    });

    const recovered = await service.initialize();

    expect(recovered[0]).toMatchObject({ retryable: true, status: "stale" });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.status).toBe("stale");
  });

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
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      request: {
        request: GOAL,
        workspace: { display_title: "新任务", output_policy: "global" },
      },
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
            provider_profile_id: "provider_profile_01j00000000000000000000000",
          } as const;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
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
