import { describe, expect, it } from "vitest";

import {
  ipcContract,
  taskSessionCreateAgentRequestSchema,
  taskSessionDetailViewSchema,
  taskSessionIpcChannels,
  taskSessionListRequestSchema,
  taskSessionSendRequestSchema,
  taskSessionSubscriptionEventSchema,
  taskSessionUpdateRequestSchema,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;

describe("task session desktop contracts", () => {
  const composition = {
    context_documents: [{ display_label: "brief.md", document_id: "project-brief" }],
    model_overrides: {
      planning: {
        model_id: "qwen3.8-max",
        profile_id: `provider_profile_${"d".repeat(26)}`,
        provider_id: "aliyun",
      },
      schema_version: 2 as const,
    },
    selected_skills: [{ id: "image-to-video", version: "1.0.0" }],
  };

  it("accepts safe Agent composition on create, update, and detail projections", () => {
    expect(taskSessionCreateAgentRequestSchema.parse({
      agent_composition: composition,
      display_title: "兔子短片",
      idempotency_key: `task_session_operation_${"b".repeat(26)}`,
      output_policy: "global",
      schema_version: 1,
      task_session_id: taskSessionId,
    })).toMatchObject({ agent_composition: composition });
    expect(taskSessionUpdateRequestSchema.parse({
      agent_composition: composition,
      expected_revision: 1,
      idempotency_key: `task_session_operation_${"c".repeat(26)}`,
      schema_version: 1,
      task_session_id: taskSessionId,
    })).toMatchObject({ agent_composition: composition });
  });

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
      agent_composition: composition,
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
    expect(detail.agent_composition).toEqual(composition);
    expect(() => taskSessionDetailViewSchema.parse({
      ...detail,
      owner_token: `agt_owner_${"c".repeat(64)}`,
    })).toThrow();
  });

  it("accepts strict transient reply deltas and rejects unsafe text", () => {
    expect(taskSessionSubscriptionEventSchema.parse({
      delta_sequence: 0,
      operation_id: `task_session_operation_${"b".repeat(26)}`,
      schema_version: 1,
      sequence: 3,
      task_session_id: taskSessionId,
      text: "正在整理你的要求……",
      timestamp: "2026-09-02T00:00:01.000Z",
      turn_sequence: 4,
      type: "reply.delta",
    })).toMatchObject({ text: "正在整理你的要求……", type: "reply.delta" });
    expect(() => taskSessionSubscriptionEventSchema.parse({
      delta_sequence: 1,
      operation_id: `task_session_operation_${"b".repeat(26)}`,
      schema_version: 1,
      sequence: 4,
      task_session_id: taskSessionId,
      text: "读取 /Users/example/.env",
      timestamp: "2026-09-02T00:00:02.000Z",
      turn_sequence: 4,
      type: "reply.delta",
    })).toThrow();
  });
});
