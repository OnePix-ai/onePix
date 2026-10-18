import { describe, expect, it } from "vitest";

import {
  ipcContract,
  taskSessionCreateAgentRequestSchema,
  taskSessionCreateManualRequestSchema,
  taskSessionCreationConfirmReviewRequestSchema,
  taskSessionCreationContinueRequestSchema,
  taskSessionCreationEditRequestSchema,
  taskSessionCreationPolicyRequestSchema,
  taskSessionCreationRedoRequestSchema,
  taskSessionCreationUndoRequestSchema,
  taskSessionDetailViewSchema,
  taskSessionIpcChannels,
  taskSessionListRequestSchema,
  taskSessionSendRequestSchema,
  taskSessionSubscriptionEventSchema,
  taskSessionUpdateRequestSchema,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;

describe("task session desktop contracts", () => {
  it("carries explicit task configuration into manual one-click creation", () => {
    expect(taskSessionCreateManualRequestSchema.parse({schema_version:1,task_session_id:taskSessionId,
      display_title:"Manual",output_policy:"global",idempotency_key:`task_session_operation_${"b".repeat(26)}`,
      draft:{kind:"motion",prompt:"Animate"},creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["image-to-video"],budget:{max_calls:null,cost_policy:{kind:"bounded",max_cost_microunits:5}}},
    })).toMatchObject({creation_authorization:{budget:{max_calls:null,cost_policy:{kind:"bounded",max_cost_microunits:5}}}});
  });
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

    const manualInteractive = taskSessionDetailViewSchema.parse({
      ...detail,
      creation: {
        aggregate_revision: 7,
        artifact_previews: { items: [], offset: 0, total_count: 0 },
        confirmations: { items: [], offset: 0, total_count: 0 },
        creation_id: "work_1",
        current_mode: "direct",
        current_stage: "brief",
        document_revision: 4,
        phase: "working",
        recoverable_status: {
          code: "ready_to_continue",
          label: "Ready to continue",
        },
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      kind: "manual",
    });
    expect(manualInteractive).toMatchObject({
      creation: { task_session_id: taskSessionId },
      kind: "manual",
      task_session_id: taskSessionId,
    });
    expect(() => taskSessionDetailViewSchema.parse({
      ...manualInteractive,
      creation: {
        ...manualInteractive.creation,
        task_session_id: `task_session_${"z".repeat(26)}`,
      },
    })).toThrow(/ownership/i);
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

  it("accepts exact creation commands and rejects fake authority or conflicting edit revisions", () => {
    const common = {
      expected_revision: 7,
      operation_id: `task_session_operation_${"b".repeat(26)}`,
      schema_version: 1 as const,
      task_session_id: taskSessionId,
    };
    expect(taskSessionCreationPolicyRequestSchema.parse({
      ...common,
      requested_policy: {
        auto_advance_through: "script",
        mode: "interactive",
      },
    })).toMatchObject({ requested_policy: { mode: "interactive" } });
    for (const field of ["actor", "authorization", "grant", "provider_id"] as const) {
      expect(() => taskSessionCreationPolicyRequestSchema.parse({
        ...common,
        requested_policy: { mode: "plan_review" },
        [field]: "forged",
      })).toThrow();
    }
    expect(() => taskSessionCreationPolicyRequestSchema.parse({
      ...common,
      requested_policy: { approved_plan_revision: 3, mode: "plan_review" },
    })).toThrow();
    expect(() => taskSessionCreationPolicyRequestSchema.parse({
      ...common,
      requested_policy: { mode: "direct", submitted_input_revision: 3 },
    })).toThrow();

    expect(taskSessionCreationContinueRequestSchema.parse({
      ...common,
      document_revision: 4,
    })).toMatchObject({ document_revision: 4 });
    expect(taskSessionCreationUndoRequestSchema.parse({
      ...common,
      document_revision: 4,
    })).toMatchObject({ document_revision: 4 });
    expect(taskSessionCreationRedoRequestSchema.parse({
      ...common,
      document_revision: 4,
    })).toMatchObject({ document_revision: 4 });
    expect(taskSessionCreationConfirmReviewRequestSchema.parse({
      ...common,
      document_revision: 4,
      review_id: "review_brief_4",
      stage: "brief",
    })).toMatchObject({ review_id: "review_brief_4", stage: "brief" });
    expect(() => taskSessionCreationConfirmReviewRequestSchema.parse({
      ...common,
      document_revision: 4,
      review_id: "review:brief:4",
      stage: "brief",
    })).toThrow();
    expect(taskSessionCreationEditRequestSchema.parse({
      ...common,
      document_revision: 4,
      edit: {
        caption: "保留用户写的 /Users/me/reference.md",
        expected_revision: 4,
        shot_id: "shot-1",
        type: "set_caption",
      },
    })).toMatchObject({ document_revision: 4, edit: { expected_revision: 4 } });
    expect(() => taskSessionCreationEditRequestSchema.parse({
      ...common,
      document_revision: 4,
      edit: {
        caption: "冲突",
        expected_revision: 3,
        shot_id: "shot-1",
        type: "set_caption",
      },
    })).toThrow(/revision/i);
  });
});
