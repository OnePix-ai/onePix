import { describe, expect, test } from "vitest";

import {
  defaultTaskCreationDraft,
  taskConversationEventSchema,
  taskSessionSchema,
} from "../src/index.js";

const TASK_SESSION_ID = `task_session_${"a".repeat(26)}`;
const AGENT_SESSION_ID = `agt_${"b".repeat(32)}`;
const CREATED_AT = "2026-09-02T00:00:00.000Z";

const agentTask = {
  agent_session_ids: [] as string[],
  created_at: CREATED_AT,
  display_title: "兔子短片",
  kind: "agent" as const,
  output_policy: "global" as const,
  phase: "conversing" as const,
  revision: 0,
  run_task_ids: [] as string[],
  schema_version: 1 as const,
  task_session_id: TASK_SESSION_ID,
  updated_at: CREATED_AT,
};

describe("TaskSessionV1", () => {
  test("accepts a project-less Agent task before planning or execution", () => {
    expect(taskSessionSchema.parse(agentTask)).toEqual(agentTask);
  });

  test("keeps Agent and manual task state mutually exclusive", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      manual_draft: defaultTaskCreationDraft("script"),
    })).toThrow(/Agent task/i);

    expect(() => taskSessionSchema.parse({
      ...agentTask,
      agent_session_ids: [AGENT_SESSION_ID],
      current_agent_session_id: AGENT_SESSION_ID,
      kind: "manual",
      manual_draft: defaultTaskCreationDraft("script"),
    })).toThrow(/manual task/i);
  });

  test("accepts a migrated manual history when no editable draft can be recovered", () => {
    expect(taskSessionSchema.parse({
      ...agentTask,
      kind: "manual",
      phase: "idle",
      run_task_ids: ["task_legacy_run"],
    })).toMatchObject({
      kind: "manual",
      run_task_ids: ["task_legacy_run"],
    });
  });

  test("requires the current Agent session to be present in attempt history", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      current_agent_session_id: AGENT_SESSION_ID,
    })).toThrow(/current Agent session/i);
  });

  test("requires operation phases to have their authoritative attempt identity", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      phase: "planning",
    })).toThrow(/planning phase/i);
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      phase: "running",
    })).toThrow(/running phase/i);
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      kind: "manual",
      manual_draft: defaultTaskCreationDraft("script"),
      phase: "conversing",
    })).toThrow(/manual task/i);
  });

  test("rejects duplicate Agent sessions and Pipeline run identities", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      agent_session_ids: [AGENT_SESSION_ID, AGENT_SESSION_ID],
    })).toThrow(/unique/i);
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      run_task_ids: ["task_run_a", "task_run_a"],
    })).toThrow(/unique/i);
  });

  test("requires a project binding for project output", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      output_policy: "project",
    })).toThrow(/project/i);
    expect(taskSessionSchema.parse({
      ...agentTask,
      output_policy: "project",
      project_id: `project_${"c".repeat(26)}`,
    })).toMatchObject({ output_policy: "project" });
  });

  test("rejects invalid identities, backwards timestamps, and unknown keys", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      task_session_id: "/Users/person/task",
    })).toThrow();
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      updated_at: "2026-09-01T23:59:59.999Z",
    })).toThrow(/timestamp/i);
    expect(() => taskSessionSchema.parse({ ...agentTask, root_path: "/tmp/task" })).toThrow();
  });
});

describe("TaskConversationEventV1", () => {
  const userMessage = {
    event_id: `task_session_event_${"d".repeat(26)}`,
    payload: {
      message: "做一条可爱的兔子短片",
      type: "user.message" as const,
    },
    schema_version: 1 as const,
    sequence: 0,
    task_session_id: TASK_SESSION_ID,
    timestamp: CREATED_AT,
  };

  test("accepts bounded user, assistant, plan, run, and system events", () => {
    expect(taskConversationEventSchema.parse(userMessage)).toEqual(userMessage);
    expect(taskConversationEventSchema.parse({
      ...userMessage,
      event_id: `task_session_event_${"e".repeat(26)}`,
      payload: {
        decision: "continue",
        message: "你希望画面偏卡通还是写实？",
        rolling_summary: "用户希望制作兔子视频，画风尚未确定。",
        rolling_summary_revision: 1,
        type: "assistant.reply",
      },
      sequence: 1,
    })).toMatchObject({ payload: { decision: "continue" } });
    expect(taskConversationEventSchema.parse({
      ...userMessage,
      event_id: `task_session_event_${"f".repeat(26)}`,
      payload: {
        agent_session_id: AGENT_SESSION_ID,
        request_sequence: 0,
        type: "plan.linked",
      },
      sequence: 2,
    })).toMatchObject({ payload: { agent_session_id: AGENT_SESSION_ID } });
    expect(taskConversationEventSchema.parse({
      ...userMessage,
      event_id: `task_session_event_${"0".repeat(26)}`,
      payload: {
        source: "agent",
        task_id: "task_run_a",
        type: "run.linked",
      },
      sequence: 3,
    })).toMatchObject({ payload: { task_id: "task_run_a" } });
    expect(taskConversationEventSchema.parse({
      ...userMessage,
      event_id: `task_session_event_${"1".repeat(26)}`,
      payload: {
        notice: "process_unavailable",
        type: "system.notice",
      },
      sequence: 4,
    })).toMatchObject({ payload: { notice: "process_unavailable" } });
  });

  test("rejects empty, oversized, control-bearing, or unrecognized event content", () => {
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      payload: { message: "", type: "user.message" },
    })).toThrow();
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      payload: { message: "x".repeat(65_537), type: "user.message" },
    })).toThrow();
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      payload: { message: "bad\u0000text", type: "user.message" },
    })).toThrow();
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      api_key: "secret",
    })).toThrow();
  });
});
