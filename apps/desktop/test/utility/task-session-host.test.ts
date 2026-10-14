import {
  taskSessionDetailViewSchema,
  utilityCommandSchema,
  type TaskSessionSubscriptionEventV1,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import { UtilityTaskSessionHost } from "../../src/utility/task-session/host.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;
const detail = taskSessionDetailViewSchema.parse({
  agent_attempt_ids: [],
  conversation: [],
  created_at: "2026-09-02T00:00:00.000Z",
  display_title: "兔子短片",
  kind: "agent",
  output_policy: "global",
  phase: "conversing",
  revision: 0,
  runs: [],
  schema_version: 1,
  task_session_id: taskSessionId,
  updated_at: "2026-09-02T00:00:00.000Z",
});

describe("UtilityTaskSessionHost", () => {
  it("forwards original Batch activity through the real desktop host", async () => {
    const observeBatchActivity = vi.fn(async () => undefined);
    const host = new UtilityTaskSessionHost({ clock: { now: () => new Date("2026-09-02T00:00:00.000Z") }, post: () => undefined,
      service: { observeBatchActivity } as never });
    const activity = { schema_version: 1 as const, batch_id: "task_batch", total: 1, completed: 0, active_index: 0,
      phase: "running" as const, items: [{ index: 0, task_id: "task_child", status: "running" as const }] };
    await host.observeBatchActivity(activity);
    expect(observeBatchActivity).toHaveBeenCalledExactlyOnceWith(activity);
  });
  it("correlates commands and forwards task-scoped subscription events", async () => {
    const posted: UtilityEvent[] = [];
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const service = {
      get: vi.fn(async () => detail),
      initialize: vi.fn(async () => undefined),
      subscribe(callback: (event: TaskSessionSubscriptionEventV1) => void) {
        listener = callback;
        return () => { listener = undefined; };
      },
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    await host.handle(utilityCommandSchema.parse({
      request: { schema_version: 1, task_session_id: taskSessionId },
      request_id: "task_session_request_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.get",
    }));
    expect(posted.at(-1)).toMatchObject({
      detail,
      request_id: "task_session_request_0001",
      type: "task-session.detail",
    });

    listener?.({
      detail,
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:01.000Z",
    });
    expect(posted.at(-1)).toMatchObject({ type: "task-session.changed" });
  });

  it("handles cancellation while a send command is still awaiting its provider", async () => {
    const posted: UtilityEvent[] = [];
    let resolveSend!: (value: typeof detail) => void;
    const pendingSend = new Promise<typeof detail>((resolve) => { resolveSend = resolve; });
    const service = {
      cancel: vi.fn(async () => detail),
      initialize: vi.fn(async () => undefined),
      send: vi.fn(async () => pendingSend),
      subscribe: vi.fn(() => () => undefined),
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    const sending = host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"b".repeat(26)}`,
        message: "开始生成",
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_send_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.send",
    }));
    await Promise.resolve();

    await host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"c".repeat(26)}`,
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_cancel_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.cancel",
    }));

    expect(service.cancel).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toMatchObject({
      request_id: "task_session_request_cancel_0001",
      type: "task-session.detail",
    });
    resolveSend(detail);
    await sending;
  });

  it("normalizes an aborted send response as cancelled", async () => {
    const posted: UtilityEvent[] = [];
    const service = {
      initialize: vi.fn(async () => undefined),
      send: vi.fn(async () => {
        throw Object.assign(new Error("task_cancelled"), { code: "TASK_CANCELLED" });
      }),
      subscribe: vi.fn(() => () => undefined),
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    await host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"b".repeat(26)}`,
        message: "开始生成",
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_send_0002",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.send",
    }));
    expect(posted.at(-1)).toMatchObject({
      error: { code: "cancelled", retryable: true },
      type: "task-session.failed",
    });
  });
});
