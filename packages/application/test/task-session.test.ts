import { describe, expect, it } from "vitest";

import {
  taskSessionSchema,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";
import {
  TaskSessionService,
  type TaskSessionListQuery,
  type TaskSessionPage,
  type TaskSessionStore,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}` as TaskSessionId;
const createdAt = "2026-09-02T00:00:00.000Z";

function agentTask(): TaskSessionV1 {
  return taskSessionSchema.parse({
    agent_session_ids: [],
    created_at: createdAt,
    display_title: "兔子短片",
    kind: "agent",
    output_policy: "global",
    phase: "draft",
    revision: 0,
    run_task_ids: [],
    schema_version: 1,
    task_session_id: taskSessionId,
    updated_at: createdAt,
  });
}

class MemoryTaskSessionStore implements TaskSessionStore {
  readonly records = new Map<TaskSessionId, TaskSessionV1>();

  async get(id: TaskSessionId) {
    return this.records.get(id);
  }

  async list(_query?: TaskSessionListQuery): Promise<TaskSessionPage> {
    return { items: Object.freeze([...this.records.values()]) };
  }

  async remove(id: TaskSessionId, expectedRevision: number) {
    const current = this.records.get(id);
    if (current?.revision !== expectedRevision) return false;
    return this.records.delete(id);
  }

  async save(value: TaskSessionV1, expectedRevision: number | null) {
    const current = this.records.get(value.task_session_id);
    if (expectedRevision === null) {
      if (current !== undefined || value.revision !== 0) return false;
    } else if (
      current?.revision !== expectedRevision ||
      value.revision !== expectedRevision + 1
    ) {
      return false;
    }
    this.records.set(value.task_session_id, value);
    return true;
  }

  async updateLatestUserMessage(): Promise<void> {}
}

describe("TaskSessionService", () => {
  it("creates a durable task and links a Pipeline run idempotently", async () => {
    const sessions = new MemoryTaskSessionStore();
    const service = new TaskSessionService({
      clock: { now: () => new Date("2026-09-02T00:00:01.000Z") },
      sessions,
    });

    await expect(service.create(agentTask())).resolves.toEqual(agentTask());
    await expect(service.linkRun(taskSessionId, "task_run_a", 0)).resolves
      .toMatchObject({
        phase: "running",
        revision: 1,
        run_task_ids: ["task_run_a"],
      });
    await expect(service.linkRun(taskSessionId, "task_run_a", 1)).resolves
      .toMatchObject({ revision: 1, run_task_ids: ["task_run_a"] });
  });

  it("fails closed when a create or update loses compare-and-swap", async () => {
    const sessions = new MemoryTaskSessionStore();
    const service = new TaskSessionService({
      clock: { now: () => new Date("2026-09-02T00:00:01.000Z") },
      sessions,
    });
    await service.create(agentTask());

    await expect(service.create(agentTask())).rejects.toMatchObject({
      code: "TASK_SESSION_CONFLICT",
    });
    await expect(service.linkRun(taskSessionId, "task_run_b", 4)).rejects
      .toMatchObject({ code: "TASK_SESSION_CONFLICT" });
  });
});
