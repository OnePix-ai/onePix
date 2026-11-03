import { describe, expect, test } from "vitest";

import {
  defaultTaskCreationDraft,
  taskAgentCompositionSchema,
  taskConversationEventSchema,
  taskSessionSchema,
  taskSourceSelectionsSchema,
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
  test("retains exact attachment grouping and rejects foreign or duplicate attachment markers",()=>{
    const ref={kind:"knowledge",scope:{kind:"global"},id:"knowledge_attachment",revision:0,digest:"a".repeat(64)};
    const selected={knowledge:[ref],skills:[],context_attachments:[ref]};
    expect(taskSourceSelectionsSchema.parse(selected)).toEqual(selected);
    expect(taskSourceSelectionsSchema.safeParse({...selected,knowledge:[]}).success).toBe(false);
    expect(taskSourceSelectionsSchema.safeParse({...selected,context_attachments:[ref,ref]}).success).toBe(false);
    expect(taskSourceSelectionsSchema.safeParse({...selected,context_attachments:[{...ref,digest:"b".repeat(64)}]}).success).toBe(false);
  });
  test("accepts a project-less Agent task before planning or execution", () => {
    expect(taskSessionSchema.parse(agentTask)).toEqual(agentTask);
  });

  test("persists bounded automatic Agent composition while accepting existing tasks", () => {
    const automatic = {
      context_documents: [],
      model_overrides: {
        execution: { video: null },
        planning: null,
        schema_version: 2 as const,
      },
      selected_skills: [],
    };
    expect(taskAgentCompositionSchema.parse(automatic)).toEqual(automatic);
    expect(taskSessionSchema.parse({ ...agentTask, agent_composition: automatic }))
      .toMatchObject({ agent_composition: automatic });
    expect(taskSessionSchema.parse(agentTask)).not.toHaveProperty("agent_composition");
  });

  test("rejects duplicate, unsafe, or oversized Agent composition", () => {
    const document = { display_label: "brief.md", document_id: "project-brief" };
    const skill = { id: "image-to-video", version: "1.0.0" };
    expect(taskAgentCompositionSchema.safeParse({
      context_documents: [document, document],
      selected_skills: [],
    }).success).toBe(false);
    expect(taskAgentCompositionSchema.safeParse({
      context_documents: [{ ...document, display_label: "bad\u0000label" }],
      selected_skills: [],
    }).success).toBe(false);
    expect(taskAgentCompositionSchema.safeParse({
      context_documents: Array.from({ length: 33 }, (_, index) => ({
        display_label: `brief-${String(index)}.md`,
        document_id: `brief-${String(index)}`,
      })),
      selected_skills: [],
    }).success).toBe(false);
    expect(taskAgentCompositionSchema.safeParse({
      context_documents: [],
      selected_skills: [skill, skill],
    }).success).toBe(false);
  });

  test("keeps a manual-origin task identity when it later gains interactive Agent state", () => {
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      manual_draft: defaultTaskCreationDraft("script"),
    })).toThrow(/Agent task/i);

    const interactive = taskSessionSchema.parse({
      ...agentTask,
      agent_composition: { context_documents: [], selected_skills: [] },
      agent_session_ids: [AGENT_SESSION_ID],
      current_agent_session_id: AGENT_SESSION_ID,
      kind: "manual",
      manual_draft: defaultTaskCreationDraft("script"),
      phase: "conversing",
    });
    expect(interactive).toMatchObject({
      agent_composition: { context_documents: [], selected_skills: [] },
      current_agent_session_id: AGENT_SESSION_ID,
      kind: "manual",
      task_session_id: TASK_SESSION_ID,
    });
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
    expect(taskSessionSchema.parse({
      ...agentTask,
      phase: "planning",
    })).toMatchObject({ phase: "planning" });
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      phase: "awaiting_approval",
    })).toThrow(/approval phase/i);
    expect(() => taskSessionSchema.parse({
      ...agentTask,
      phase: "running",
    })).toThrow(/running phase/i);
    expect(taskSessionSchema.parse({
      ...agentTask,
      kind: "manual",
      manual_draft: defaultTaskCreationDraft("script"),
      phase: "conversing",
    })).toMatchObject({ kind: "manual", phase: "conversing" });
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

  test("rejects an exact Style source from another project", () => {
    const foreignStyle = { id: "style.documentary", kind: "style", scope: { kind: "project", project_id: `project_${"d".repeat(26)}` }, revision: 2, digest: "a".repeat(64) };
    expect(taskSessionSchema.safeParse({
      ...agentTask,
      agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [], styles: [foreignStyle] } },
    }).success).toBe(false);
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
    expect(taskConversationEventSchema.parse({
      ...userMessage,
      event_id: `task_session_event_${"2".repeat(26)}`,
      payload: {
        code: "PROVIDER_TRANSIENT",
        reason: "provider_timeout",
        retryable: true,
        stage: "conversation",
        type: "assistant.failure",
      },
      sequence: 5,
    })).toMatchObject({ payload: { stage: "conversation", type: "assistant.failure" } });
  });

  test("rejects empty, oversized, control-bearing, or unrecognized event content", () => {
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      payload: { message: "", type: "user.message" },
    })).toThrow();
    expect(() => taskConversationEventSchema.parse({
      ...userMessage,
      payload: {
        code: "PROVIDER_TRANSIENT",
        reason: "unsafe reason",
        retryable: true,
        stage: "conversation",
        type: "assistant.failure",
      },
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
