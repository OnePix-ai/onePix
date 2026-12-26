import {
  taskConversationEventSchema,
  taskSessionSchema,
  type TaskConversationEventV1,
  type TaskId,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";
import type {
  TaskSessionDetailViewV1,
  TaskSessionSubscriptionEventV1,
} from "@onepix/contracts";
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

import {
  UtilityTaskSessionService,
  type TaskSessionConversationContextPort,
  type TaskSessionPlanningResult,
} from "../../src/utility/task-session/service.js";

const taskSessionId = `task_session_${"a".repeat(26)}` as TaskSessionId;
const operationId = `task_session_operation_${"b".repeat(26)}`;

class MemorySessions implements TaskSessionStore {
  readonly values = new Map<TaskSessionId, TaskSessionV1>();
  async get(id: TaskSessionId) { return this.values.get(id); }
  async list(query?: TaskSessionListQuery): Promise<TaskSessionPage> {
    return { items: [...this.values.values()].filter(row => query?.archived === undefined ||
      (row.archived_at !== undefined) === query.archived) };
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
  const plan = vi.fn<() => Promise<TaskSessionPlanningResult>>(async () => ({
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
  const statusRun = vi.fn<(_: TaskId) => Promise<
    | "cancelled"
    | "completed"
    | "failed"
    | "running"
    | undefined>>(async () => undefined);
  const deleteHistory = vi.fn(async () => undefined);
  const loadContext = vi.fn<TaskSessionConversationContextPort["load"]>(async () => ({
    context: [{
      content: "品牌风格偏清新",
      content_digest: "d".repeat(64),
      kind: "knowledge" as const,
      label: "品牌偏好",
    }],
    skills: [{ id: "video.storyboard", summary: "生成分镜", version: "1.0.0" }],
  }));
  return {
    conversations,
    decide,
    plan,
    service: new UtilityTaskSessionService({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      context: {
        load: loadContext,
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
      runs: { cancel: cancelRun, status: statusRun },
      sessions,
    }),
    approve,
    cancel,
    cancelRun,
    deleteHistory,
    loadContext,
    sessions,
    statusRun,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

describe("UtilityTaskSessionService", () => {
  it("restores an archived task to the original conversation before accepting new work", async () => {
    const {service, sessions, decide} = harness();
    await service.createAgent(createRequest());
    const base = (await sessions.get(taskSessionId))!;
    const request = {schema_version:1 as const, task_session_id:taskSessionId, expected_revision:base.revision,
      idempotency_key:operationId, archived:true};
    await expect(service.update(request)).rejects.toMatchObject({code:"EXECUTION_BUSY"});
    sessions.values.set(taskSessionId, {...base, phase:"idle", last_outcome:"completed"});
    const hidden = await service.update(request);
    expect((await service.list({schema_version:1})).items).toEqual([]);
    expect((await service.list({schema_version:1, archived:true})).items).toMatchObject([{task_session_id:taskSessionId}]);
    const message = {schema_version:1 as const, task_session_id:taskSessionId, expected_revision:hidden.revision,
      message:"请继续", idempotency_key:`task_session_operation_${"v".repeat(26)}`};
    await expect(service.send(message)).rejects.toMatchObject({code:"TASK_SESSION_CONFLICT"});
    expect(decide).not.toHaveBeenCalled();
    const restored = await service.update({...request, archived:false, expected_revision:hidden.revision,
      idempotency_key:`task_session_operation_${"w".repeat(26)}`});
    expect(restored.archived_at).toBeUndefined();
    await service.send({...message, expected_revision:restored.revision});
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("persists Agent composition updates and forwards model and Skill choices to planning", async () => {
    const { decide, plan, service } = harness();
    const composition = {
      context_documents: [{ display_label: "品牌说明.md", document_id: "brand-guide" }],
      model_overrides: {
        planning: null,
        schema_version: 2 as const,
      },
      selected_skills: [{ id: "video.storyboard", version: "1.0.0" }],
    };
    const created = await service.createAgent({
      ...createRequest(),
      agent_composition: composition,
    });
    expect(created.agent_composition).toEqual(composition);
    const updatedComposition = {
      ...composition,
      context_documents: [
        ...composition.context_documents,
        { display_label: "画面参考.png", document_id: "visual-reference" },
      ],
    };
    const updated = await service.update({
      agent_composition: updatedComposition,
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"d".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    expect(updated.agent_composition).toEqual(updatedComposition);
    decide.mockResolvedValueOnce({
      assistant_message: "方案已准备好。",
      decision: "plan",
      rolling_summary: "使用已选模型和技能生成视频。",
      schema_version: 1,
    });

    await service.send({
      expected_revision: updated.revision,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "生成视频",
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    expect(decide).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      modelOverrides: { planning: null, schema_version: 2 },
    }));
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        model_overrides: { planning: null, schema_version: 2 },
        budget: expect.objectContaining({max_time_ms:1830000}),
        selected_skills: [{ id: "video.storyboard", version: "1.0.0" }],
      }),
    }), expect.any(AbortSignal));
  });

  it("retries an initial durable message without duplicating it after inference fails", async () => {
    const { conversations, decide, service } = harness();
    decide.mockRejectedValueOnce(new Error("provider failed"));
    const request = createRequest("先做卡通风格");

    await expect(service.createAgent(request)).rejects.toThrow("provider failed");
    const recovered = await service.createAgent(request);

    expect(recovered.phase).toBe("conversing");
    expect(decide).toHaveBeenCalledTimes(2);
    expect(conversations.values.get(taskSessionId)?.filter(({ payload }) =>
      payload.type === "user.message"
    )).toHaveLength(1);
    expect(conversations.values.get(taskSessionId)?.some(({ payload }) =>
      payload.type === "assistant.failure" && payload.stage === "conversation"
    )).toBe(true);
  });

  it("continues the initial message when a concurrent creator wins the session save", async () => {
    const { conversations, decide, service, sessions } = harness();
    const originalSave = sessions.save.bind(sessions);
    vi.spyOn(sessions, "save").mockImplementationOnce(async (value, revision) => {
      expect(revision).toBeNull();
      await originalSave(value, revision);
      return false;
    });

    const recovered = await service.createAgent(createRequest("先做卡通风格"));

    expect(recovered.phase).toBe("conversing");
    expect(decide).toHaveBeenCalledTimes(1);
    expect(conversations.values.get(taskSessionId)?.filter(({ payload }) =>
      payload.type === "user.message"
    )).toHaveLength(1);
  });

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
        "process.activity",
        "process.activity",
        "assistant.reply",
      ]);
    expect(conversations.values.get(taskSessionId)?.filter(({ payload }) =>
      payload.type === "process.activity"
    ).map(({ payload }) => payload.type === "process.activity"
      ? [payload.kind, payload.status, payload.item_count]
      : null)).toEqual([
        ["knowledge", "running", 0],
        ["skills", "running", 0],
        ["knowledge", "completed", 1],
        ["skills", "completed", 1],
        ["decision", "running", 0],
        ["decision", "completed", 1],
      ]);
  });

  it("publishes the user event and every persisted process transition", async () => {
    const { service } = harness();
    await service.createAgent(createRequest());
    const published: TaskSessionDetailViewV1[] = [];
    service.subscribe((event) => {
      if ("detail" in event) published.push(event.detail);
    });

    await service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "先做卡通风格",
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    expect(published.some(({ conversation }) =>
      conversation.at(-1)?.payload.type === "user.message"
    )).toBe(true);
    const transitions = published.flatMap(({ conversation }) => {
      const payload = conversation.at(-1)?.payload;
      return payload?.type === "process.activity"
        ? [`${payload.kind}:${payload.status}`]
        : [];
    });
    expect(transitions).toEqual([
      "knowledge:running",
      "skills:running",
      "knowledge:completed",
      "skills:completed",
      "decision:running",
      "decision:completed",
    ]);
  });

  it("publishes transient reply deltas before completion without persisting them", async () => {
    const { conversations, decide, service } = harness();
    await service.createAgent(createRequest());
    const release = deferred<void>();
    const streamed = deferred<void>();
    decide.mockImplementationOnce(async (_request, options) => {
      await options.onAssistantDelta?.("正在整理");
      streamed.resolve();
      await release.promise;
      await options.onAssistantDelta?.("你的要求。");
      return {
        assistant_message: "正在整理你的要求。",
        decision: "continue",
        rolling_summary: "用户要求制作视频。",
        schema_version: 1,
      };
    });
    const published: TaskSessionSubscriptionEventV1[] = [];
    service.subscribe((event) => published.push(event));

    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "开始生成",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await streamed.promise;

    expect(published).toContainEqual(expect.objectContaining({
      delta_sequence: 0,
      operation_id: `task_session_operation_${"e".repeat(26)}`,
      text: "正在整理",
      turn_sequence: 0,
      type: "reply.delta",
    }));
    expect(conversations.values.get(taskSessionId)?.some((event) =>
      "type" in event && event.type === "reply.delta"
    )).toBe(false);

    release.resolve();
    await sending;
    expect(published).toContainEqual(expect.objectContaining({
      delta_sequence: 1,
      text: "你的要求。",
      type: "reply.delta",
    }));
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toMatchObject({
      message: "正在整理你的要求。",
      type: "assistant.reply",
    });
  });

  it("rejects a concurrent message before persisting a second user turn", async () => {
    const { conversations, decide, service } = harness();
    await service.createAgent(createRequest());
    const started = deferred<void>();
    const blocked = deferred<Awaited<ReturnType<AgentConversationDecisionPort["decide"]>>>();
    decide.mockImplementationOnce(async () => {
      started.resolve();
      return blocked.promise;
    });
    const first = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "第一条消息",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await started.promise;

    await expect(service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      message: "第二条消息",
      schema_version: 1,
      task_session_id: taskSessionId,
    })).rejects.toMatchObject({ code: "TASK_ACTIVE" });
    expect(conversations.values.get(taskSessionId)?.filter(({ payload }) =>
      payload.type === "user.message"
    )).toHaveLength(1);

    blocked.resolve({
      assistant_message: "收到第一条消息",
      decision: "continue",
      rolling_summary: "已收到第一条消息。",
      schema_version: 1,
    });
    await first;
  });

  it("cancels a blocked conversation and persists the failure in its assistant turn", async () => {
    const { conversations, decide, service } = harness();
    await service.createAgent(createRequest());
    const started = deferred<void>();
    decide.mockImplementationOnce((_request, { signal }) => new Promise((_, reject) => {
      started.resolve();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "开始生成",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await started.promise;

    const cancelled = await service.cancel({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    await expect(sending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(cancelled).toMatchObject({ last_outcome: "cancelled", phase: "conversing" });
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toEqual({
      code: "TASK_CANCELLED",
      reason: "user_cancelled",
      retryable: true,
      stage: "cancellation",
      type: "assistant.failure",
    });
    const latestActivities = new Map(conversations.values.get(taskSessionId)?.flatMap(({ payload }) =>
      payload.type === "process.activity" ? [[payload.kind, payload.status] as const] : []
    ));
    expect([...latestActivities.values()]).not.toContain("running");
  });

  it("assigns one cleanup owner when cancellation interrupts context loading", async () => {
    const { conversations, loadContext, service } = harness();
    await service.createAgent(createRequest());
    const contextStarted = deferred<void>();
    loadContext.mockImplementationOnce((_session, signal) => new Promise<never>((_, reject) => {
      contextStarted.resolve();
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const originalAppend = conversations.append.bind(conversations);
    let failedActivityAppends = 0;
    vi.spyOn(conversations, "append").mockImplementation(async (...args) => {
      if (args[0].payload.type === "process.activity" && args[0].payload.status === "failed") {
        failedActivityAppends += 1;
        await Promise.resolve();
      }
      return originalAppend(...args);
    });
    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "开始生成",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await contextStarted.promise;

    await service.cancel({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await expect(sending).rejects.toMatchObject({ code: "TASK_CANCELLED" });

    expect(failedActivityAppends).toBe(2);
    const latestActivities = new Map(conversations.values.get(taskSessionId)?.flatMap(({ payload }) =>
      payload.type === "process.activity" ? [[payload.kind, payload.status] as const] : []
    ));
    expect([...latestActivities.values()]).not.toContain("running");
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload)
      .toMatchObject({ stage: "cancellation", type: "assistant.failure" });
  });

  it("treats repeated cancellation without active work as an idempotent read", async () => {
    const { cancel, service } = harness();
    const created = await service.createAgent(createRequest());
    const request = {
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1 as const,
      task_session_id: taskSessionId,
    };

    const first = await service.cancel(request);
    const second = await service.cancel(request);

    expect(first).toMatchObject({ phase: "draft", revision: created.revision });
    expect(second).toMatchObject({ phase: "draft", revision: created.revision });
    expect(cancel).not.toHaveBeenCalled();
  });

  it("does not persist an orphan failure when cancellation wins before the user message", async () => {
    const { conversations, service } = harness();
    await service.createAgent(createRequest());
    const originalPage = conversations.page.bind(conversations);
    const pageStarted = deferred<void>();
    const releasePage = deferred<void>();
    vi.spyOn(conversations, "page").mockImplementationOnce(async (...args) => {
      pageStarted.resolve();
      await releasePage.promise;
      return originalPage(...args);
    });

    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "开始生成",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await pageStarted.promise;

    const cancelled = await service.cancel({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    releasePage.resolve();

    await expect(sending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(cancelled).toMatchObject({ phase: "draft", revision: 0 });
    expect(conversations.values.get(taskSessionId) ?? []).toEqual([]);
  });

  it("discards a successful conversation response that resolves after cancellation", async () => {
    const { conversations, decide, service } = harness();
    await service.createAgent(createRequest());
    const started = deferred<void>();
    const blocked = deferred<Awaited<ReturnType<AgentConversationDecisionPort["decide"]>>>();
    decide.mockImplementationOnce(async () => {
      started.resolve();
      return blocked.promise;
    });
    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "开始生成",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await started.promise;
    await service.cancel({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    blocked.resolve({
      assistant_message: "这个迟到的回复不应被保存",
      decision: "continue",
      rolling_summary: "迟到",
      schema_version: 1,
    });

    await expect(sending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(conversations.values.get(taskSessionId)?.some(({ payload }) =>
      payload.type === "assistant.reply"
    )).toBe(false);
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

  it("preserves the safe diagnostic and retryability of a failed planning attempt", async () => {
    const { conversations, decide, plan, service } = harness();
    decide.mockResolvedValueOnce({
      assistant_message: "方案已准备好，请确认后执行。",
      decision: "plan",
      rolling_summary: "用户要求生成诊断视频。",
      schema_version: 1,
    });
    plan.mockResolvedValueOnce({
      agent_session_id: `agt_${"d".repeat(32)}`,
      failure_code: "provider_endpoint_rejected",
      error:{code:"provider_error",retryable:false,diagnostic:{schema_version:1,stage:"model_planning",reason:"provider_endpoint_rejected"}},
      status: "failed",
    });
    await service.createAgent(createRequest());

    const result = await service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"g".repeat(26)}`,
      message: "生成诊断视频",
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    expect(result.phase).toBe("conversing");
    expect(result.plan).toBeUndefined();
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toEqual({
      code: "WORKFLOW_FAILED",
      reason: "provider_endpoint_rejected",
      retryable: false,
      stage: "planning",
      type: "assistant.failure",
    });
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
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toMatchObject({
      code: "WORKFLOW_FAILED",
      retryable: true,
      stage: "conversation",
      type: "assistant.failure",
    });
  });

  it("persists planning exceptions inside the owning assistant turn", async () => {
    const { conversations, decide, plan, service } = harness();
    const published: TaskSessionDetailViewV1[] = [];
    service.subscribe((event) => {
      if ("detail" in event) published.push(event.detail);
    });
    await service.createAgent(createRequest());
    decide.mockResolvedValueOnce({
      assistant_message: "正在制定方案。",
      decision: "plan",
      rolling_summary: "用户要求制定视频方案。",
      schema_version: 1,
    });
    plan.mockRejectedValueOnce(Object.assign(new Error("provider unavailable"), {
      code: "PROVIDER_TRANSIENT",
      retryable: true,
    }));

    await expect(service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "生成视频",
      schema_version: 1,
      task_session_id: taskSessionId,
    })).rejects.toThrow("provider unavailable");

    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toEqual({
      code: "PROVIDER_TRANSIENT",
      retryable: true,
      stage: "planning",
      type: "assistant.failure",
    });
    expect(published.at(-1)).toMatchObject({ phase: "conversing" });
  });

  it("persists the planning phase and activity while plan generation is pending", async () => {
    const { conversations, decide, plan, service } = harness();
    await service.createAgent(createRequest());
    const published: TaskSessionDetailViewV1[] = [];
    service.subscribe((event) => {
      if ("detail" in event) published.push(event.detail);
    });
    decide.mockResolvedValueOnce({
      assistant_message: "正在制定方案。",
      decision: "plan",
      rolling_summary: "用户要求制定视频方案。",
      schema_version: 1,
    });
    const planningStarted = deferred<void>();
    const releasePlan = deferred<TaskSessionPlanningResult>();
    plan.mockImplementationOnce(async () => {
      planningStarted.resolve();
      return releasePlan.promise;
    });

    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "生成视频",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await planningStarted.promise;

    await expect(service.get({ schema_version: 1, task_session_id: taskSessionId }))
      .resolves.toMatchObject({ phase: "planning" });
    expect(published.at(-1)).toMatchObject({ phase: "planning", revision: 1 });
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toEqual({
      item_count: 0,
      kind: "planning",
      status: "running",
      type: "process.activity",
    });

    releasePlan.resolve({ agent_session_id: `agt_${"c".repeat(32)}` });
    await expect(sending).resolves.toMatchObject({ phase: "awaiting_approval" });
    expect(conversations.values.get(taskSessionId)?.some(({ payload }) =>
      payload.type === "process.activity" && payload.kind === "planning" &&
      payload.status === "completed"
    )).toBe(true);
  });

  it("returns a pending plan to conversation state immediately when cancelled", async () => {
    const { conversations, decide, plan, service } = harness();
    await service.createAgent(createRequest());
    decide.mockResolvedValueOnce({
      assistant_message: "正在制定方案。",
      decision: "plan",
      rolling_summary: "用户要求制定视频方案。",
      schema_version: 1,
    });
    const planningStarted = deferred<void>();
    const releasePlan = deferred<TaskSessionPlanningResult>();
    plan.mockImplementationOnce(async () => {
      planningStarted.resolve();
      return releasePlan.promise;
    });
    const sending = service.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"e".repeat(26)}`,
      message: "生成视频",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    await planningStarted.promise;
    const planning = await service.get({ schema_version: 1, task_session_id: taskSessionId });

    const cancelled = await service.cancel({
      expected_revision: planning.revision,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    });

    expect(cancelled).toMatchObject({ last_outcome: "cancelled", phase: "conversing" });
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload).toMatchObject({
      code: "TASK_CANCELLED",
      stage: "cancellation",
      type: "assistant.failure",
    });
    const latestActivities = new Map(conversations.values.get(taskSessionId)?.flatMap(({ payload }) =>
      payload.type === "process.activity" ? [[payload.kind, payload.status] as const] : []
    ));
    expect(latestActivities.get("planning")).toBe("failed");
    releasePlan.resolve({ agent_session_id: `agt_${"c".repeat(32)}` });
    await expect(sending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });

  it("seals a recovered planning activity when no local operation survives", async () => {
    const { conversations, service, sessions } = harness();
    await service.createAgent(createRequest());
    sessions.values.set(taskSessionId, taskSessionSchema.parse({
      ...(await sessions.get(taskSessionId)),
      phase: "planning",
      revision: 1,
    }));
    await conversations.append(taskConversationEventSchema.parse({
      event_id: `task_session_event_${"1".repeat(26)}`,
      payload: { message: "生成视频", type: "user.message" },
      schema_version: 1,
      sequence: 0,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:00.000Z",
    }), null);
    await conversations.append(taskConversationEventSchema.parse({
      event_id: `task_session_event_${"2".repeat(26)}`,
      payload: {
        item_count: 0,
        kind: "planning",
        status: "running",
        type: "process.activity",
      },
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:00.000Z",
    }), 0);

    await expect(service.cancel({
      expected_revision: 1,
      idempotency_key: `task_session_operation_${"f".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    })).resolves.toMatchObject({ last_outcome: "cancelled", phase: "conversing" });

    const latestActivities = new Map(conversations.values.get(taskSessionId)?.flatMap(({ payload }) =>
      payload.type === "process.activity" ? [[payload.kind, payload.status] as const] : []
    ));
    expect(latestActivities.get("planning")).toBe("failed");
    expect(conversations.values.get(taskSessionId)?.at(-1)?.payload)
      .toMatchObject({ stage: "cancellation", type: "assistant.failure" });
  });

  it("treats repeated manual cancellation after settlement as an idempotent read", async () => {
    const { service } = harness();
    const manualId = `task_session_${"9".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "手动兔子短片",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"8".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    const request = {
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"7".repeat(26)}`,
      schema_version: 1 as const,
      task_session_id: manualId,
    };

    await expect(service.cancel(request)).resolves.toEqual(created);
    await expect(service.cancel(request)).resolves.toEqual(created);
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

  it("retries terminal projection after a concurrent draft update wins the revision", async () => {
    const { service, sessions } = harness();
    const manualId = `task_session_${"4".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "并发保存任务",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"3".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    const running = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"4".repeat(26)}`,
      run_task_id: "task_concurrent_save",
      schema_version: 1,
      task_session_id: manualId,
    });
    const originalSave = sessions.save.bind(sessions);
    let releaseTerminalSave = (): void => undefined;
    let terminalSaveStarted = (): void => undefined;
    const started = new Promise<void>((resolve) => { terminalSaveStarted = resolve; });
    const release = new Promise<void>((resolve) => { releaseTerminalSave = resolve; });
    let delayed = false;
    vi.spyOn(sessions, "save").mockImplementation(async (value, revision) => {
      if (!delayed && value.phase === "idle" && value.last_outcome === "completed") {
        delayed = true;
        terminalSaveStarted();
        await release;
      }
      return originalSave(value, revision);
    });

    const observing = service.observeRunOutcome("task_concurrent_save", "completed");
    await started;
    await service.update({
      draft: { kind: "motion", prompt: "兔子在森林里跳舞" },
      expected_revision: running.revision,
      idempotency_key: `task_session_operation_${"5".repeat(26)}`,
      schema_version: 1,
      task_session_id: manualId,
    });
    releaseTerminalSave();
    await observing;

    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({
        last_outcome: "completed",
        manual_draft: { kind: "motion", prompt: "兔子在森林里跳舞" },
        phase: "idle",
      });
  });

  it("reconciles a terminal outcome that arrives before a manual run is linked", async () => {
    const { service } = harness();
    const manualId = `task_session_${"6".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "极速完成任务",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"4".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });

    await service.observeRunOutcome("task_fast_run", "completed");
    const linked = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"5".repeat(26)}`,
      run_task_id: "task_fast_run",
      schema_version: 1,
      task_session_id: manualId,
    });

    expect(linked).toMatchObject({ last_outcome: "completed", phase: "idle" });
    expect(linked.runs).toEqual([
      expect.objectContaining({
        artifact_available: true,
        status: "completed",
        task_id: "task_fast_run",
      }),
    ]);
  });

  it("rechecks a run link after an overlapping terminal scan publishes pending", async () => {
    const { service, sessions } = harness();
    const manualId = `task_session_${"7".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "并发完成任务",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"6".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    let releaseFirstScan = (): void => undefined;
    let firstScanStarted = (): void => undefined;
    const started = new Promise<void>((resolve) => { firstScanStarted = resolve; });
    const release = new Promise<void>((resolve) => { releaseFirstScan = resolve; });
    const list = vi.spyOn(sessions, "list");
    list.mockImplementationOnce(async () => {
      const snapshot = [...sessions.values.values()];
      firstScanStarted();
      await release;
      return { items: snapshot };
    });
    list.mockImplementation(async () => ({ items: [...sessions.values.values()] }));

    const observing = service.observeRunOutcome("task_overlapping_run", "completed");
    await started;
    const linked = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"7".repeat(26)}`,
      run_task_id: "task_overlapping_run",
      schema_version: 1,
      task_session_id: manualId,
    });
    expect(linked).toMatchObject({ last_outcome: "completed", phase: "idle" });
    releaseFirstScan();
    await observing;

    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({ last_outcome: "completed", phase: "idle" });
  });

  it("projects each linked run from its own persisted status", async () => {
    const { service, statusRun } = harness();
    const manualId = `task_session_${"5".repeat(26)}` as TaskSessionId;
    const created = await service.createManual({
      display_title: "多版本任务",
      draft: { kind: "motion", prompt: "兔子跳舞" },
      idempotency_key: `task_session_operation_${"1".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: manualId,
    });
    const first = await service.update({
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"2".repeat(26)}`,
      run_task_id: "task_first_run",
      schema_version: 1,
      task_session_id: manualId,
    });
    await service.observeRunOutcome("task_first_run", "completed");
    const afterFirst = await service.get({ schema_version: 1, task_session_id: manualId });
    await service.update({
      expected_revision: afterFirst.revision,
      idempotency_key: `task_session_operation_${"3".repeat(26)}`,
      run_task_id: "task_second_run",
      schema_version: 1,
      task_session_id: manualId,
    });
    await service.observeRunOutcome("task_second_run", "failed");
    statusRun.mockImplementation(async (taskId) =>
      taskId === "task_first_run" ? "completed" : "failed"
    );

    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({
        runs: [
          { artifact_available: true, status: "completed", task_id: "task_first_run" },
          { artifact_available: false, status: "failed", task_id: "task_second_run" },
        ],
      });
    expect(first.phase).toBe("running");
  });

  it("reconciles a persisted running session when its latest run is terminal", async () => {
    const { service, sessions, statusRun } = harness();
    const manualId = `task_session_${"4".repeat(26)}` as TaskSessionId;
    sessions.values.set(manualId, taskSessionSchema.parse({
      agent_session_ids: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "中断任务",
      kind: "manual",
      manual_draft: { kind: "motion", prompt: "兔子跳舞" },
      output_policy: "global",
      phase: "running",
      revision: 0,
      run_task_ids: ["task_interrupted_run"],
      schema_version: 1,
      task_session_id: manualId,
      updated_at: "2026-09-02T00:00:00.000Z",
    }));
    statusRun.mockResolvedValueOnce("failed");

    await service.initialize();

    await expect(service.get({ schema_version: 1, task_session_id: manualId }))
      .resolves.toMatchObject({ last_outcome: "failed", phase: "idle" });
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
