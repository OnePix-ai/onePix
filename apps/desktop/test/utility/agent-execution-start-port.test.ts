import {
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentSessionSchema,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  AgentExecutionStartRetryableError,
  AgentPlanningCoordinator,
  type AgentExecutionStartPort,
  type AgentExecutionRequestV1,
  type PlanValidationContext,
  type ValidatedAgentPlanBundleV1,
} from "@onepix/agent-planning";
import type { TaskId } from "@onepix/domain";
import {
  TaskWorkspaceRetryableDeleteError,
  type TaskWorkspaceOwnership,
} from "@onepix/persistence";
import { describe, expect, it } from "vitest";

import {
  DesktopAgentExecutionStartPort,
} from "../../src/utility/agent/execution-start-port.js";
import {
  AgentWorkspaceBindingStore,
} from "../../src/utility/agent/service.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const BUDGET = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 8,
} as const;
function startOptions(key: string) {
  return {
    approval: {
      agent_session_id: SESSION_ID,
      approval_id: "approval-desktop-rollback-test",
      budget: BUDGET,
      bundle_digest: key,
      context_digest: "c".repeat(64),
      plan_id: `pln_${"d".repeat(32)}`,
    },
    idempotency_key: key,
    provider_invocation_scope: "agent-interactive" as const,
  };
}
const FIXTURE_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;

describe("DesktopAgentExecutionStartPort workspace rollback", () => {
  it("retries retained cleanup before recreating the same deterministic Batch task IDs", async () => {
    const key = "4".repeat(64);
    const primary = new Error("/private/tasks/workspace.json final sync failed");
    const session = batchSession(key);
    const occupied = new Set<TaskId>();
    const ownerships = new WeakMap<object, {
      status: "available" | "consumed";
      taskId: TaskId;
    }>();
    const createAttempts: TaskId[] = [];
    const deleteAttempts: TaskId[] = [];
    let failedCreate = false;
    let childDeleteFailures = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned(record) {
          createAttempts.push(record.task_id);
          if (occupied.has(record.task_id)) {
            return { error: new Error("workspace exists"), status: "failed" as const };
          }
          occupied.add(record.task_id);
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          ownerships.set(ownership, { status: "available", taskId: record.task_id });
          if (!failedCreate && createAttempts.length === 2) {
            failedCreate = true;
            return { error: primary, ownership, status: "failed" as const };
          }
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          const state = ownerships.get(ownership);
          if (state === undefined || state.status !== "available") {
            throw new Error("invalid ownership");
          }
          deleteAttempts.push(state.taskId);
          if (state.taskId === createAttempts[1] && childDeleteFailures < 2) {
            childDeleteFailures += 1;
            throw new TaskWorkspaceRetryableDeleteError();
          }
          state.status = "consumed";
          occupied.delete(state.taskId);
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const batchStarts: Array<{
      batch_id: TaskId;
      child_task_ids: readonly TaskId[];
    }> = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        async start(request) {
          batchStarts.push(request);
        },
      },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const request = batchRequest();

    const first = await captureFailure(start.start(request, startOptions(key)));
    expect(first).toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(first.cause).toBeUndefined();
    expect(first.message).toBe("agent_execution_start_retryable");
    expect(first.message).not.toContain("/private/tasks");
    expect(first.stack).toBe(
      "AgentExecutionStartRetryableError: agent_execution_start_retryable",
    );
    expect(createAttempts).toHaveLength(2);
    expect(deleteAttempts).toEqual(createAttempts.slice().reverse());
    expect(batchStarts).toEqual([]);

    const second = await captureFailure(start.start(request, startOptions(key)));
    expect(second).toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(createAttempts).toHaveLength(2);
    expect(deleteAttempts).toEqual([
      createAttempts[1]!,
      createAttempts[0]!,
      createAttempts[1]!,
    ]);
    expect(batchStarts).toEqual([]);

    const accepted = await start.start(request, startOptions(key));
    const replay = await start.start(request, startOptions(key));

    expect(replay).toEqual(accepted);
    expect(createAttempts).toEqual([
      accepted.pipeline_task_id,
      createAttempts[1]!,
      accepted.pipeline_task_id,
      ...batchStarts[0]!.child_task_ids,
    ]);
    expect(new Set(createAttempts.slice(2)).size).toBe(3);
    expect(batchStarts).toMatchObject([{
      batch_id: accepted.pipeline_task_id,
      child_task_ids: createAttempts.slice(3),
    }]);
    expect(deleteAttempts).toHaveLength(4);
  });

  it("re-enters retained cleanup through the real coordinator and coalesces exact approvals", async () => {
    const key = "0".repeat(64);
    const primary = new Error("/private/tasks/workspace.json write failed");
    const sessionState = { current: batchSession(key) as AgentSessionV1 };
    const createAttempts: TaskId[] = [];
    const deleteAttempts: TaskWorkspaceOwnership[] = [];
    let deleteFailures = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return sessionState.current; } },
      workspaces: {
        async createOwned(record) {
          createAttempts.push(record.task_id);
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          if (createAttempts.length === 1) {
            return { error: primary, ownership, status: "failed" as const };
          }
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          deleteAttempts.push(ownership);
          if (deleteFailures === 0) {
            deleteFailures += 1;
            throw new TaskWorkspaceRetryableDeleteError();
          }
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const batchStarts: TaskId[] = [];
    const execution = new DesktopAgentExecutionStartPort({
      batches: {
        async start(request) {
          batchStarts.push(request.batch_id);
        },
      },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const { coordinator, traces, validation } = coordinatorHarness(sessionState, execution);

    const firstFailure = await captureFailure(
      coordinator.approveAndStart(approvalFor(sessionState.current)),
    );
    expect(firstFailure).toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(firstFailure.cause).toBeUndefined();
    expect(JSON.stringify(firstFailure)).not.toContain("/private/tasks");
    expect(sessionState.current).toMatchObject({ status: "starting" });
    expect(sessionState.current).not.toHaveProperty("error");
    expect(createAttempts).toHaveLength(1);
    expect(batchStarts).toEqual([]);

    validation.stale = true;
    await expect(coordinator.approveAndStart(approvalFor(sessionState.current)))
      .rejects.toThrow(/stale/i);
    expect(deleteAttempts).toHaveLength(2);
    expect(createAttempts).toHaveLength(1);
    expect(batchStarts).toEqual([]);
    expect(sessionState.current).toMatchObject({ status: "starting" });
    validation.stale = false;

    const firstRetry = coordinator.approveAndStart(approvalFor(sessionState.current));
    const concurrentRetry = coordinator.approveAndStart(approvalFor(sessionState.current));
    const completed = await Promise.all([firstRetry, concurrentRetry]);

    expect(completed).toEqual([
      expect.objectContaining({ status: "started" }),
      expect.objectContaining({ status: "started" }),
    ]);
    expect(createAttempts).toHaveLength(4);
    expect(deleteAttempts).toHaveLength(2);
    expect(batchStarts).toHaveLength(1);
    expect(traces).toHaveLength(1);
    expect(sessionState.current).toMatchObject({
      pipeline_task_id: batchStarts[0],
      status: "started",
    });
  });

  it("drains real retained cleanup before cancelling a starting session", async () => {
    const key = "6".repeat(64);
    const sessionState = { current: batchSession(key) as AgentSessionV1 };
    let createAttempts = 0;
    let deleteAttempts = 0;
    let batchStarts = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return sessionState.current; } },
      workspaces: {
        async createOwned() {
          createAttempts += 1;
          return {
            error: new Error("workspace create failed"),
            ownership: Object.freeze({}) as TaskWorkspaceOwnership,
            status: "failed" as const,
          };
        },
        async deleteIfOwned() {
          deleteAttempts += 1;
          if (deleteAttempts === 1) throw new TaskWorkspaceRetryableDeleteError();
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const execution = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const { coordinator, traces } = coordinatorHarness(sessionState, execution);

    await expect(coordinator.approveAndStart(approvalFor(sessionState.current)))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    await expect(coordinator.cancel(SESSION_ID)).resolves.toMatchObject({
      status: "cancelled",
    });

    expect(createAttempts).toBe(1);
    expect(deleteAttempts).toBe(2);
    expect(batchStarts).toBe(0);
    expect(traces).toEqual([]);
    await expect(coordinator.approveAndStart(approvalFor(sessionState.current)))
      .rejects.toThrow(/cannot start from cancelled/i);
  });

  it("terminalizes retained cleanup that becomes terminal without leaking its aggregate", async () => {
    const key = "8".repeat(64);
    const primary = new Error("/private/tasks/workspace.json write failed");
    const sessionState = { current: batchSession(key) as AgentSessionV1 };
    let createAttempts = 0;
    let deleteAttempts = 0;
    let rollbackAvailable = true;
    let batchStarts = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return sessionState.current; } },
      workspaces: {
        async createOwned() {
          createAttempts += 1;
          return {
            error: primary,
            ownership: Object.freeze({}) as TaskWorkspaceOwnership,
            status: "failed" as const,
          };
        },
        async deleteIfOwned() {
          deleteAttempts += 1;
          if (deleteAttempts === 1) throw new TaskWorkspaceRetryableDeleteError();
          rollbackAvailable = false;
          throw new Error("/private/tasks/workspace.json terminal delete failure");
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const execution = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const { coordinator } = coordinatorHarness(sessionState, execution);

    await expect(coordinator.approveAndStart(approvalFor(sessionState.current)))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    const failure = await captureFailure(
      coordinator.approveAndStart(approvalFor(sessionState.current)),
    );

    expect(failure.message).toBe("agent_execution_start_rollback_failed");
    expect(failure.stack).toBe("Error: agent_execution_start_rollback_failed");
    expect(failure.cause).toBeUndefined();
    expect(JSON.stringify(failure)).toBe("{}");
    expect(JSON.stringify(failure)).not.toContain("/private/tasks");
    expect(workspace.ownsRollback(failure)).toBe(false);
    expect(rollbackAvailable).toBe(false);
    expect(createAttempts).toBe(1);
    expect(deleteAttempts).toBe(2);
    expect(batchStarts).toBe(0);
    expect(sessionState.current).toMatchObject({
      error: { code: "internal_error", retryable: true },
      status: "failed",
    });
  });

  it("terminalizes a terminal-before-delete rollback without recreating in production", async () => {
    const key = "f".repeat(64);
    const sessionState = { current: batchSession(key) as AgentSessionV1 };
    const primary = new Error("workspace create failed");
    let occupied = false;
    let createAttempts = 0;
    let deleteAttempts = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return sessionState.current; } },
      workspaces: {
        async createOwned() {
          createAttempts += 1;
          if (occupied) {
            return { error: new Error("workspace exists"), status: "failed" as const };
          }
          occupied = true;
          return {
            error: primary,
            ownership: Object.freeze({}) as TaskWorkspaceOwnership,
            status: "failed" as const,
          };
        },
        async deleteIfOwned() {
          deleteAttempts += 1;
          throw new Error("terminal failure before deletion");
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    let batchStarts = 0;
    const execution = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const { coordinator } = coordinatorHarness(sessionState, execution);

    const failure = await captureFailure(
      coordinator.approveAndStart(approvalFor(sessionState.current)),
    );

    expect(failure).not.toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(failure).toMatchObject({
      cause: primary,
      message: "agent_workspace_rollback_failed",
    });
    expect(sessionState.current).toMatchObject({
      error: { code: "internal_error", retryable: true },
      status: "failed",
    });
    await expect(coordinator.approveAndStart(approvalFor(sessionState.current)))
      .rejects.toThrow(/cannot start from failed/i);
    expect(createAttempts).toBe(1);
    expect(deleteAttempts).toBe(1);
    expect(batchStarts).toBe(0);
  });

  it("reports terminal-after-delete cleanup before allowing direct deterministic recreation", async () => {
    const key = "3".repeat(64);
    const primary = new Error("/private/tasks/workspace.json write failed");
    const session = batchSession(key);
    const cleanupEntered = Promise.withResolvers<void>();
    const cleanupRelease = Promise.withResolvers<void>();
    const createAttempts: TaskId[] = [];
    const batchStarts: TaskId[] = [];
    let failedCreate = false;
    const occupied = new Set<TaskId>();
    const ownerships = new WeakMap<object, TaskId>();
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned(record) {
          createAttempts.push(record.task_id);
          if (occupied.has(record.task_id)) {
            return { error: new Error("workspace exists"), status: "failed" as const };
          }
          occupied.add(record.task_id);
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          ownerships.set(ownership, record.task_id);
          if (!failedCreate) {
            failedCreate = true;
            return { error: primary, ownership, status: "failed" as const };
          }
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          cleanupEntered.resolve();
          await cleanupRelease.promise;
          occupied.delete(ownerships.get(ownership)!);
          throw new Error("terminal cleanup failure");
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        async start(request) {
          batchStarts.push(request.batch_id);
        },
      },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });

    const firstStart = start.start(batchRequest(), startOptions(key));
    await cleanupEntered.promise;
    expect(createAttempts).toHaveLength(1);
    expect(batchStarts).toEqual([]);
    cleanupRelease.resolve();

    const failure = await captureFailure(firstStart);
    expect(failure).toMatchObject({
      cause: primary,
      message: "agent_workspace_rollback_failed",
    });
    expect(workspace.ownsRollback(failure)).toBe(false);
    expect(batchStarts).toEqual([]);

    const accepted = await start.start(batchRequest(), startOptions(key));
    expect(createAttempts).toHaveLength(4);
    expect(createAttempts[1]).toBe(accepted.pipeline_task_id);
    expect(batchStarts).toEqual([accepted.pipeline_task_id]);
  });

  it("does not bind or start after disposal while a retained rollback succeeds", async () => {
    const key = "2".repeat(64);
    const rollback = Object.freeze(new Error("agent_workspace_rollback_failed"));
    const retryEntered = Promise.withResolvers<void>();
    const retryRelease = Promise.withResolvers<void>();
    let rollbackStatus: "available" | "consumed" | "in_flight" = "available";
    let bindCalls = 0;
    let batchStarts = 0;
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace: {
        async bindBeforeStart() {
          bindCalls += 1;
          if (bindCalls === 1) throw rollback;
        },
        ownsRollback(value): value is object {
          return value === rollback && rollbackStatus === "available";
        },
        async retryRollback(value) {
          if (value !== rollback || rollbackStatus !== "available") {
            throw new Error("rollback unavailable");
          }
          rollbackStatus = "in_flight";
          retryEntered.resolve();
          await retryRelease.promise;
          rollbackStatus = "consumed";
        },
      },
    });

    await expect(start.start(batchRequest(), startOptions(key)))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    const retry = start.start(batchRequest(), startOptions(key));
    await retryEntered.promise;

    start.dispose();
    retryRelease.resolve();

    await expect(retry).rejects.toThrow("agent_start_disposed");
    expect(bindCalls).toBe(1);
    expect(batchStarts).toBe(0);
  });

  it("coalesces direct cleanup retries before lower-store entry", async () => {
    const key = "5".repeat(64);
    const rollback = Object.freeze(new Error("agent_workspace_rollback_failed"));
    const retryEntered = Promise.withResolvers<void>();
    const retryRelease = Promise.withResolvers<void>();
    let rollbackStatus: "available" | "consumed" | "in_flight" = "available";
    let rollbackAttempts = 0;
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() {} },
      tasks: { async cancel() {}, async start() {} },
      workspace: {
        async bindBeforeStart() {
          throw rollback;
        },
        ownsRollback(value): value is object {
          return value === rollback && rollbackStatus === "available";
        },
        async retryRollback(value) {
          if (value !== rollback || rollbackStatus !== "available") {
            throw new Error("rollback unavailable");
          }
          rollbackStatus = "in_flight";
          rollbackAttempts += 1;
          retryEntered.resolve();
          await retryRelease.promise;
          rollbackStatus = "consumed";
        },
      },
    });
    await expect(start.start(batchRequest(), startOptions(key)))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    const first = start.retryPending({ idempotency_key: key });
    const overlapping = start.retryPending({ idempotency_key: key });
    expect(overlapping).toBe(first);
    await retryEntered.promise;
    expect(rollbackAttempts).toBe(1);
    retryRelease.resolve();

    await expect(Promise.all([first, overlapping])).resolves.toEqual([undefined, undefined]);
    expect(rollbackAttempts).toBe(1);
  });

  it("hands a rollback captured after disposal to cleanup-only retry", async () => {
    const key = "1".repeat(64);
    const primary = new Error("/private/tasks/workspace.json cleanup failed");
    const rollback = Object.freeze(new Error("agent_workspace_rollback_failed", {
      cause: primary,
    }));
    const bindEntered = Promise.withResolvers<void>();
    const bindRelease = Promise.withResolvers<void>();
    let rollbackAvailable = true;
    let rollbackAttempts = 0;
    let retryFailures = 1;
    let batchStarts = 0;
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace: {
        async bindBeforeStart() {
          bindEntered.resolve();
          await bindRelease.promise;
          throw rollback;
        },
        ownsRollback(value): value is object {
          return value === rollback && rollbackAvailable;
        },
        async retryRollback(value) {
          if (value !== rollback || !rollbackAvailable) {
            throw new Error("rollback unavailable");
          }
          rollbackAttempts += 1;
          if (retryFailures > 0) {
            retryFailures -= 1;
            throw rollback;
          }
          rollbackAvailable = false;
        },
      },
    });

    const binding = start.start(batchRequest(), startOptions(key));
    await bindEntered.promise;
    start.dispose();
    bindRelease.resolve();
    await expect(binding).rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    const retryable = await captureFailure(
      start.start(batchRequest(), startOptions(key)),
    );
    expect(retryable).toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(retryable.cause).toBeUndefined();
    expect(JSON.stringify(retryable)).not.toContain("/private/tasks");
    expect(rollbackAttempts).toBe(1);

    await expect(start.start(batchRequest(), startOptions(key)))
      .rejects.toThrow("agent_start_disposed");
    expect(rollbackAttempts).toBe(2);
    expect(batchStarts).toBe(0);
  });

  it("sanitizes a retained rollback that becomes terminal after disposal", async () => {
    const key = "7".repeat(64);
    const primary = new Error("/private/tasks/workspace.json create failed");
    const rollback = Object.freeze(new Error("agent_workspace_rollback_failed", {
      cause: primary,
    }));
    let rollbackAvailable = true;
    let rollbackAttempts = 0;
    let batchStarts = 0;
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() { batchStarts += 1; } },
      tasks: { async cancel() {}, async start() {} },
      workspace: {
        async bindBeforeStart() {
          throw rollback;
        },
        ownsRollback(value): value is object {
          return value === rollback && rollbackAvailable;
        },
        async retryRollback(value) {
          if (value !== rollback || !rollbackAvailable) {
            throw new Error("rollback unavailable");
          }
          rollbackAttempts += 1;
          rollbackAvailable = false;
          throw rollback;
        },
      },
    });

    await expect(start.start(batchRequest(), startOptions(key)))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    start.dispose();

    const failure = await captureFailure(
      start.start(batchRequest(), startOptions(key)),
    );
    expect(failure).not.toBe(rollback);
    expect(failure.message).toBe("agent_execution_start_rollback_failed");
    expect(failure.stack).toBe("Error: agent_execution_start_rollback_failed");
    expect(failure.cause).toBeUndefined();
    expect(JSON.stringify(failure)).toBe("{}");
    expect(JSON.stringify(failure)).not.toContain("/private/tasks");
    expect(rollbackAttempts).toBe(1);
    expect(batchStarts).toBe(0);
  });
});

function batchSession(bundleDigest: string) {
  const goal = agentGoalRequestSchema.parse({
    budget: BUDGET,
    capability_requirements: [],
    constraints: {},
    context_scopes: [],
    desired_artifact_kinds: ["video"],
    goal: "Create deterministic fixture videos.",
    preferred_pipeline: { id: "standard", version: "1.0.0" },
    prompt_version: "1.0.0",
    schema_version: 1,
    skill_set_version: "1.0.0",
  });
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    bundle: {
      agent_session_id: SESSION_ID,
      bundle_digest: bundleDigest,
      citations: [],
      context_digest: "c".repeat(64),
      execution_request: batchRequest(),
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
          description: "Prepare deterministic requests.",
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
    created_at: NOW,
    goal_request: goal,
    revision: 3,
    schema_version: 1,
    status: "awaiting_approval",
    updated_at: NOW,
  });
}

function batchRequest() {
  return {
    input: {
      configuration: {
        n_scenes: 3,
        speech: { mode: "direct" as const, selection: FIXTURE_SELECTION },
        text_selection: FIXTURE_SELECTION,
        visual: {
          ...FIXTURE_SELECTION,
          max_prompt_words: 60,
          min_prompt_words: 30,
        },
      },
      schema_version: 2 as const,
      topics: ["first", "second"],
    },
    kind: "batch" as const,
  } satisfies AgentExecutionRequestV1;
}

function coordinatorHarness(
  state: { current: AgentSessionV1 },
  start: AgentExecutionStartPort,
) {
  const bundle = state.current.bundle!;
  const traces: unknown[] = [];
  const validation = { stale: false };
  const coordinator = new AgentPlanningCoordinator({
    clock: { now: () => NOW },
    ids: { nextSessionId: () => SESSION_ID },
    normalizer: { async normalize() { throw new Error("not used"); } },
    preparer: { async prepare() { throw new Error("not used"); } },
    runtime: {
      async plan() {
        return { reason: "agent_disabled", status: "disabled" as const };
      },
    },
    sessions: {
      async get(agentSessionId) {
        return agentSessionId === SESSION_ID ? state.current : undefined;
      },
      async save(next, expectedRevision) {
        if (expectedRevision !== state.current.revision) return false;
        state.current = agentSessionSchema.parse(next);
        return true;
      },
    },
    start: {
      retryPending: (options) => start.retryPending(options),
      start: (request, options) => {
        const scopedOptions = {
          ...options,
          provider_invocation_scope: "agent-interactive" as const,
        };
        return start.start(request, scopedOptions);
      },
    },
    trace: { async append(event) { traces.push(event); } },
    validation: {
      async current() {
        return {} as PlanValidationContext;
      },
    },
    validator: {
      async revalidateBundle() {
        if (validation.stale) throw new Error("stale validation");
        return bundle as ValidatedAgentPlanBundleV1;
      },
      async validate() {
        return bundle as ValidatedAgentPlanBundleV1;
      },
    },
  });
  return { coordinator, traces, validation };
}

function approvalFor(session: AgentSessionV1, approvalId = "approval-1") {
  const bundle = session.bundle!;
  return agentApprovalDecisionV1Schema.parse({
    agent_session_id: session.agent_session_id,
    approval_id: approvalId,
    budget: bundle.plan.budget,
    bundle_digest: bundle.bundle_digest,
    context_digest: bundle.context_digest,
    decision: "approved",
    plan_id: bundle.plan_id,
    schema_version: 1,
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
