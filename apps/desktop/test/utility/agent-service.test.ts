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
import {
  TaskWorkspaceRetryableDeleteError,
  type TaskWorkspaceOwnership,
} from "@onepix/persistence";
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

function batchPlannedSession(
  bundleDigest: string,
  topics: readonly string[] = ["first", "second"],
) {
  return agentSessionSchema.parse({
    ...plannedSession(),
    bundle: {
      ...plannedSession().bundle!,
      bundle_digest: bundleDigest,
      execution_request: {
        input: {
          configuration: {
            n_scenes: 3,
            visual: { max_prompt_words: 60, min_prompt_words: 30 },
          },
          schema_version: 1,
          topics,
        },
        kind: "batch",
      },
    },
  });
}

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error("expected Error rejection");
  }
  throw new Error("expected promise rejection");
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

  it("wraps the selected planning model by Agent session and closes planning", async () => {
    const effects: string[] = [];
    const rawText = { async generate() { throw new Error("not used"); } };
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainCurrent() {
          return {
            defaults: {
              text: { model_id: "agent-model", provider_id: "fixture-provider" },
            },
            release() { effects.push("lease:release"); },
            resolveText() { return rawText; },
            snapshot: {
              profiles: [{
                enabled: true,
                models: [{
                  capabilities: ["text"],
                  model_id: "agent-model",
                  verified: true,
                }],
                profile_id: "provider_profile_01j00000000000000000000000",
                provider_id: "fixture-provider",
              }],
            },
            snapshot_id: "provider_snapshot_fixture",
          } as never;
        },
      },
      resourceUsage: {
        wrapText(sessionId, text) {
          expect(text).toBe(rawText);
          effects.push(`usage:wrap:${sessionId}`);
          return text;
        },
      },
      runtimeBuilder() {
        return {
          async plan() {
            effects.push("runtime:plan");
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });

    expect(effects).toEqual([
      `usage:wrap:${SESSION_ID}`,
      "runtime:plan",
      "lease:release",
    ]);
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
      .rejects.toThrow("agent_workspace_binding_failed");

    expect(created).toHaveLength(3);
    expect(deleted).toEqual([...receipts].reverse());
  });

  it.each([0, 1, 2] as const)(
    "sanitizes a Batch workspace failure at index %i and rolls back through that index",
    async (failureIndex) => {
      const key = (failureIndex + 1).toString().repeat(64);
      const session = batchPlannedSession(key);
      const primary = new Error(`/private/tasks/child-${failureIndex}/workspace.json failed`);
      const ownershipLabels = new Map<TaskWorkspaceOwnership, string>();
      const createdTaskIds: string[] = [];
      const deleted: string[] = [];
      const workspace = new AgentWorkspaceBindingStore({
        clock: { now: () => NOW },
        sessions: { async get() { return session; } },
        workspaces: {
          async createOwned(record) {
            createdTaskIds.push(record.task_id);
            const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
            ownershipLabels.set(ownership, record.task_id);
            return createdTaskIds.length - 1 === failureIndex
              ? { error: primary, ownership, status: "failed" as const }
              : { ownership, status: "created" as const };
          },
          async deleteIfOwned(ownership) {
            deleted.push(ownershipLabels.get(ownership)!);
            return true;
          },
        },
      });
      workspace.capturePlan({
        agent_session_id: SESSION_ID,
        bundle_digest: key,
        workspace: { display_title: "批量短片", output_policy: "global" },
      });

      const failure = await captureFailure(
        workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
      );

      expect(failure).toMatchObject({
        cause: primary,
        message: "agent_workspace_binding_failed",
      });
      expect(failure.message).not.toContain("/private/tasks");
      expect(failure.stack).toBe("Error: agent_workspace_binding_failed");
      expect(JSON.stringify(failure)).not.toContain("/private/tasks");
      expect(createdTaskIds).toHaveLength(failureIndex + 1);
      expect(deleted).toEqual(createdTaskIds.slice().reverse());
      expect(workspace.ownsRollback(failure)).toBe(false);
    },
  );

  it("rolls back earlier ownerships when a later child fails without ownership", async () => {
    const key = "a".repeat(64);
    const session = batchPlannedSession(key);
    const primary = new Error("preexisting child workspace");
    const labels = new Map<TaskWorkspaceOwnership, string>();
    const attempts: string[] = [];
    const ownedTaskIds: string[] = [];
    let created = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned(record) {
          created += 1;
          if (created === 3) {
            return { error: primary, status: "failed" as const };
          }
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          labels.set(ownership, record.task_id);
          ownedTaskIds.push(record.task_id);
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          attempts.push(labels.get(ownership)!);
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    const failure = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    expect(failure).toMatchObject({
      cause: primary,
      message: "agent_workspace_binding_failed",
    });
    expect(attempts).toHaveLength(2);
    expect(attempts).toEqual(ownedTaskIds.slice().reverse());
    expect(workspace.ownsRollback(failure)).toBe(false);
  });

  it("retains only retryable cleanup failures and retries the reduced aggregate in reverse", async () => {
    const key = "7".repeat(64);
    const session = batchPlannedSession(key);
    const primary = new Error("workspace create failed");
    const labels = new Map<TaskWorkspaceOwnership, string>();
    const attempts: string[] = [];
    const failures = new Map<string, number>([
      ["root", 1],
      ["child", 2],
      ["leaf", 1],
    ]);
    let created = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          const label = ["root", "child", "leaf"][created]!;
          created += 1;
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          labels.set(ownership, label);
          return label === "leaf"
            ? { error: primary, ownership, status: "failed" as const }
            : { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          const label = labels.get(ownership)!;
          attempts.push(label);
          const remaining = failures.get(label) ?? 0;
          if (remaining === 0) return true;
          failures.set(label, remaining - 1);
          if (label === "leaf") throw new Error("terminal store failure");
          throw new TaskWorkspaceRetryableDeleteError();
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    const rollback = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    expect(rollback).toMatchObject({
      cause: primary,
      message: "agent_workspace_rollback_failed",
    });
    expect(workspace.ownsRollback(rollback)).toBe(true);
    expect(attempts).toEqual(["leaf", "child", "root"]);

    await expect(workspace.retryRollback(rollback)).rejects.toBe(rollback);
    expect(workspace.ownsRollback(rollback)).toBe(true);
    expect(attempts).toEqual(["leaf", "child", "root", "child", "root"]);

    await expect(workspace.retryRollback(rollback)).resolves.toBeUndefined();
    expect(workspace.ownsRollback(rollback)).toBe(false);
    expect(attempts).toEqual([
      "leaf",
      "child",
      "root",
      "child",
      "root",
      "child",
    ]);
    await expect(workspace.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
  });

  it("rejects cloned, forged, foreign, and overlapping aggregate rollback use", async () => {
    const key = "6".repeat(64);
    const session = batchPlannedSession(key, ["only"]);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
    let deletion = 0;
    let pauseRetry = false;
    const dependencies = {
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          return {
            error: new Error("create failed"),
            ownership,
            status: "failed" as const,
          };
        },
        async deleteIfOwned() {
          deletion += 1;
          if (deletion === 1) throw new TaskWorkspaceRetryableDeleteError();
          if (pauseRetry) {
            entered.resolve();
            await release.promise;
          }
          return true;
        },
      },
    };
    const workspace = new AgentWorkspaceBindingStore(dependencies);
    const foreign = new AgentWorkspaceBindingStore(dependencies);
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const rollback = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    await expect(workspace.retryRollback(structuredClone(rollback)))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(workspace.retryRollback(new Error("forged")))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(foreign.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");

    pauseRetry = true;
    const first = workspace.retryRollback(rollback);
    await entered.promise;
    let overlapStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const overlap = workspace.retryRollback(rollback);
    void overlap.then(
      () => { overlapStatus = "fulfilled"; },
      () => { overlapStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(overlapStatus).toBe("rejected");
      expect(deletion).toBe(2);
    } finally {
      release.resolve();
    }

    await expect(first).resolves.toBeUndefined();
    await expect(overlap).rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(workspace.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    expect(deletion).toBe(2);
  });

  it("discards deletion authority after a binding is fully accepted", async () => {
    const key = "5".repeat(64);
    const session = batchPlannedSession(key, ["only"]);
    const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
    let creates = 0;
    let deletes = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          creates += 1;
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned() {
          deletes += 1;
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const taskId = `task_${"2".repeat(26)}` as const;

    await workspace.bindBeforeStart(key, taskId);
    await workspace.bindBeforeStart(key, taskId);

    expect(creates).toBe(2);
    expect(deletes).toBe(0);
    expect(workspace.ownsRollback(ownership)).toBe(false);
    await expect(workspace.retryRollback(ownership))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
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
      resourceUsage: {
        async bindBeforeStart(key, taskId) {
          bound.push({ key, taskId });
          effects.push(`usage:bind:${taskId}`);
        },
      },
      workspace: executionWorkspace(
        async (key, taskId) => {
          bound.push({ key, taskId });
          effects.push(`workspace:bind:${taskId}`);
        },
      ),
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
    expect(bound).toEqual([
      { key, taskId: first.pipeline_task_id },
      { key, taskId: first.pipeline_task_id },
    ]);
    expect(effects).toEqual([
      `workspace:bind:${first.pipeline_task_id}`,
      `usage:bind:${first.pipeline_task_id}`,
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
      workspace: executionWorkspace(),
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
      workspace: executionWorkspace(),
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
      workspace: executionWorkspace(),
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
    const usageCaptures: unknown[] = [];
    const usageEffects: string[] = [];
    const events: UtilityEvent[] = [];
    const session = plannedSession();
    const workspace = {
      display_title: "春季新品短片",
      output_policy: "project" as const,
      project_id: `project_${"a".repeat(26)}`,
    };
    let service: AgentUtilityService;
    service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return session; },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan(request) {
          expect(request).toEqual(GOAL);
          service.publishTransition(session);
          return session;
        },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      resourceUsage: {
        capturePlan(agentSessionId, bundleDigest) {
          usageEffects.push("capture");
          usageCaptures.push({ agentSessionId, bundleDigest });
        },
        discard() {},
        dispose() {},
        finishPlanning(agentSessionId) {
          expect(agentSessionId).toBe(SESSION_ID);
          usageEffects.push("finish");
        },
      },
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
    expect(usageCaptures).toEqual([{
      agentSessionId: SESSION_ID,
      bundleDigest: "d".repeat(64),
    }]);
    expect(usageEffects).toEqual(["finish", "capture"]);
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
    const planningSessions: string[] = [];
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
      resourceUsage: {
        beginPlanning(sessionId) { planningSessions.push(sessionId); },
        finishPlanning() {},
      },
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
    expect(planningSessions).toEqual([SESSION_ID]);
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

function executionWorkspace(
  bindBeforeStart: (idempotencyKey: string, taskId: string) => Promise<void> =
    async () => undefined,
) {
  return {
    bindBeforeStart,
    ownsRollback(_value: unknown): _value is object {
      return false;
    },
    retryRollback(): Promise<void> {
      return Promise.reject(new Error("unexpected rollback"));
    },
  };
}
