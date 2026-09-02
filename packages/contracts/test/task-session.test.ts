import { describe, expect, it } from "vitest";

import {
  ipcContract,
  taskSessionDetailViewSchema,
  taskSessionIpcChannels,
  taskSessionListRequestSchema,
  taskSessionSendRequestSchema,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;

describe("task session desktop contracts", () => {
  it("accepts bounded list/search requests and rejects ambient authority", () => {
    expect(taskSessionListRequestSchema.parse({
      page_size: 20,
      schema_version: 1,
      search: "兔子",
    })).toMatchObject({ search: "兔子" });
    expect(() => taskSessionSendRequestSchema.parse({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"b".repeat(26)}`,
      message: "继续",
      path: "/tmp/secret",
      schema_version: 1,
      task_session_id: taskSessionId,
    })).toThrow();
  });

  it("exposes named, task-scoped channels through the shared IPC contract", () => {
    expect(Object.values(taskSessionIpcChannels)).toEqual(expect.arrayContaining([
      "task-session:create-agent",
      "task-session:list",
      "task-session:get",
      "task-session:send",
      "task-session:subscribe",
    ]));
    for (const channel of Object.values(taskSessionIpcChannels)) {
      expect(ipcContract[channel]).toBeDefined();
    }
  });

  it("projects safe detail data without owner tokens, credentials, or paths", () => {
    const detail = taskSessionDetailViewSchema.parse({
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "兔子短片",
      kind: "agent",
      output_policy: "global",
      phase: "conversing",
      revision: 1,
      runs: [],
      schema_version: 1,
      task_session_id: taskSessionId,
      updated_at: "2026-09-02T00:00:01.000Z",
    });
    expect(JSON.stringify(detail)).not.toMatch(/owner_token|api_key|\/tmp\//u);
    expect(() => taskSessionDetailViewSchema.parse({
      ...detail,
      owner_token: `agt_owner_${"c".repeat(64)}`,
    })).toThrow();
  });
});
