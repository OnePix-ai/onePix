import {
  taskConversationEventSchema,
  taskSessionSchema,
  type TaskConversationEventV1,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";
import type {
  TaskConversationAppendResult,
  TaskConversationPage,
  TaskConversationPageQuery,
  TaskConversationStore,
  TaskSessionListQuery,
  TaskSessionPage,
  TaskSessionStore,
} from "@onepix/application";
import { describe, expect, it, vi } from "vitest";
import type { AgentConversationDecisionPort } from "@onepix/agent-runtime";

import { UtilityTaskSessionService } from "../../src/utility/task-session/service.js";

const taskSessionId = `task_session_${"a".repeat(26)}` as TaskSessionId;
const operationId = `task_session_operation_${"b".repeat(26)}`;

class MemorySessions implements TaskSessionStore {
  readonly values = new Map<TaskSessionId, TaskSessionV1>();
  async get(id: TaskSessionId) { return this.values.get(id); }
  async list(_query?: TaskSessionListQuery): Promise<TaskSessionPage> {
    return { items: [...this.values.values()] };
  }
  async remove(id: TaskSessionId, revision: number) {
    if (this.values.get(id)?.revision !== revision) return false;
    return this.values.delete(id);
  }
  async save(value: TaskSessionV1, revision: number | null) {
    const current = this.values.get(value.task_session_id);
    if (revision === null) {
      if (current !== undefined || value.revision !== 0) return false;
    } else if (current?.revision !== revision || value.revision !== revision + 1) {
      return false;
    }
    this.values.set(value.task_session_id, taskSessionSchema.parse(value));
    return true;
  }
  async updateLatestUserMessage(): Promise<void> {}
}

class MemoryConversation implements TaskConversationStore {
  readonly values = new Map<TaskSessionId, TaskConversationEventV1[]>();
  async append(
    raw: TaskConversationEventV1,
    expected: number | null,
  ): Promise<TaskConversationAppendResult> {
    const event = taskConversationEventSchema.parse(raw);
    const values = this.values.get(event.task_session_id) ?? [];
    const prior = values.find((candidate) => candidate.event_id === event.event_id);
    if (prior !== undefined) return { appended: false, event: prior };
    if ((values.at(-1)?.sequence ?? null) !== expected) throw new Error("sequence conflict");
    values.push(event);
    this.values.set(event.task_session_id, values);
    return { appended: true, event };
  }
  async page(
    id: TaskSessionId,
    query: TaskConversationPageQuery = {},
  ): Promise<TaskConversationPage> {
    const all = this.values.get(id) ?? [];
    const remaining = all.filter((event) => event.sequence > (query.after_sequence ?? -1));
    const items = remaining.slice(0, query.limit ?? 50);
    return {
      items,
      ...(remaining.length > items.length ? { next_cursor: items.at(-1)!.sequence } : {}),
    };
  }
  async remove(id: TaskSessionId) { return this.values.delete(id); }
}

function createRequest(initialMessage?: string) {
  return {
    display_title: "兔子短片",
    idempotency_key: operationId,
    ...(initialMessage === undefined ? {} : { initial_message: initialMessage }),
    output_policy: "global" as const,
    schema_version: 1 as const,
    task_session_id: taskSessionId,
  };
}

function harness() {
  const sessions = new MemorySessions();
  const conversations = new MemoryConversation();
  const decide = vi.fn<AgentConversationDecisionPort["decide"]>(async () => ({
    assistant_message: "你希望视频更偏写实还是卡通？",
    decision: "continue" as const,
    rolling_summary: "用户希望制作兔子短片，画风未确定。",
    schema_version: 1 as const,
  }));
  const plan = vi.fn(async () => ({
    agent_session_id: `agt_${"c".repeat(32)}`,
  }));
  const approve = vi.fn(async () => ({
    agent_session_id: `agt_${"c".repeat(32)}`,
    pipeline_task_id: "task_rabbit_run",
  }));
  const cancel = vi.fn(async () => ({
    agent_session_id: `agt_${"c".repeat(32)}`,
  }));
  const cancelRun = vi.fn(async () => undefined);
  const deleteHistory = vi.fn(async () => undefined);
  return {
    conversations,
    decide,
    plan,
    service: new UtilityTaskSessionService({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      context: {
        async load() {
          return {
            context: [{
              content: "品牌风格偏清新",
              content_digest: "d".repeat(64),
              kind: "memory" as const,
              label: "品牌偏好",
            }],
            skills: [{ id: "video.storyboard", summary: "生成分镜", version: "1.0.0" }],
          };
        },
      },
      conversation: { decide },
      conversations,
      histories: { delete: deleteHistory },
      planner: {
        approve,
        cancel,
        get: vi.fn(async () => undefined),
        plan,
        reject: vi.fn(),
      },
      runs: { cancel: cancelRun },
      sessions,
    }),
    approve,
    cancelRun,
    deleteHistory,
    sessions,
  };
}

describe("UtilityTaskSessionService", () => {
  it("persists an ordinary message and continues conversation without planning", async () => {
    const { conversations, decide, plan, service } = harness();
    await service.createAgent(createRequest());
    const result = await service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "先做卡通风格",
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    expect(result.phase).toBe("conversing");
    expect(plan).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({
      latest_user_message: "先做卡通风格",
      planning_intent: "auto",
    }), expect.anything());
    expect(conversations.values.get(taskSessionId)?.map(({ payload }) => payload.type))
      .toEqual([
        "user.message",
        "process.activity",
        "process.activity",
        "process.activity",
        "process.activity",
        "assistant.reply",
      ]);
    expect(conversations.values.get(taskSessionId)?.filter(({ payload }) =>
      payload.type === "process.activity"
    ).map(({ payload }) => payload.type === "process.activity"
      ? [payload.kind, payload.item_count]
      : null)).toEqual([
        ["memory", 1],
        ["knowledge", 0],
        ["skills", 1],
        ["decision", 1],
      ]);
  });

  it("uses the explicit Generate intent, plans once, and restores awaiting approval", async () => {
    const { decide, plan, service } = harness();
    await service.createAgent(createRequest());
    await service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "做成卡通风格",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    decide.mockResolvedValueOnce({
      assistant_message: "方案已准备好，请确认后执行。",
      decision: "plan",
      rolling_summary: "用户明确要求生成卡通兔子短片。",
      schema_version: 1,
    });

    const generated = await service.generate({
      expected_revision: 1,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({
      planning_intent: "user_requested",
    }), expect.anything());
    expect(plan).toHaveBeenCalledTimes(1);
    expect(generated).toMatchObject({
      agent_attempt_ids: [`agt_${"c".repeat(32)}`],
      current_agent_attempt_id: `agt_${"c".repeat(32)}`,
      phase: "awaiting_approval",
    });
    await expect(service.get({ schema_version: 1, task_session_id: taskSessionId }))
      .resolves.toMatchObject({ phase: "awaiting_approval" });
  });

  it("does not invoke the model twice for the same persisted send idempotency key", async () => {
    const { decide, service } = harness();
    await service.createAgent(createRequest());
    const request = {
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "先做卡通风格",
      schema_version: 1 as const,
      task_session_id: taskSessionId,
    };
    await service.send(request);
    await service.send(request);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("keeps the task and user message readable when conversation inference fails", async () => {
    const { conversations, decide, service, sessions } = harness();
    await service.createAgent(createRequest());
    decide.mockRejectedValueOnce(new Error("provider failed"));
    await expect(service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "先做卡通风格",
      schema_version: 1,
      task_session_id: taskSessionId,
    })).rejects.toThrow("provider failed");
    expect(await sessions.get(taskSessionId)).toBeDefined();
    expect(conversations.values.get(taskSessionId)?.at(0)?.payload.type).toBe("user.message");
  });

  it("cancels the linked Pipeline run after an approved Agent task starts", async () => {
    const { cancelRun, decide, service } = harness();
    await service.createAgent(createRequest());
    await service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "做成卡通风格",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    decide.mockResolvedValueOnce({
      assistant_message: "方案已准备好。",
      decision: "plan",
      rolling_summary: "生成卡通兔子短片。",
      schema_version: 1,
    });
    const planned = await service.generate({
      expected_revision: 1,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    const running = await service.approve({
      expected_revision: planned.revision,
      idempotency_key: `task_session_operation_${"1".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await service.cancel({
      expected_revision: running.revision,
      idempotency_key: `task_session_operation_${"2".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    expect(cancelRun).toHaveBeenCalledWith("task_rabbit_run");
  });

  it("projects a linked run terminal outcome back onto its stable task", async () => {
    const { service } = harness();
    const manualId = `task_session_${"9".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "手动兔子短片",
      draft: {
        kind: "motion",
        prompt: "兔子跳舞",
      },
      idempotency_key: `task_session_operation_${"8".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    const running = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"7".repeat(26)}`,
      run_task_id: "task_manual_run",
      schema_version: 1,
      task_session_id: manualId,
    });
    expect(running.phase).toBe("running");
    await service.observeRunOutcome("task_manual_run", "completed");
    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({
        last_outcome: "completed",
        phase: "idle",
        runs: [expect.objectContaining({
          artifact_available: true,
          status: "completed",
          task_id: "task_manual_run",
        })],
      });
  });

  it("retains a persistence warning when linked run deletion only partially succeeds", async () => {
    const { deleteHistory, service } = harness();
    const manualId = `task_session_${"6".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "可删除任务",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"5".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    const running = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"4".repeat(26)}`,
      run_task_id: "task_delete_run",
      schema_version: 1,
      task_session_id: manualId,
    });
    await service.observeRunOutcome("task_delete_run", "failed");
    const terminal = await service.get({ schema_version: 1, task_session_id: manualId });
    expect(terminal.revision).toBeGreaterThan(running.revision);
    deleteHistory.mockRejectedValueOnce(new Error("disk busy"));
    await expect(service.delete({
      expected_revision: terminal.revision,
      schema_version: 1,
      task_session_id: manualId,
    })).rejects.toThrow("disk busy");
    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({ persistence_warning: true });
  });
});
