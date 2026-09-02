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
});
