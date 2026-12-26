import { describe, expect, it } from "vitest";

import {
  ipcContract,
  taskSessionCancelRequestSchema,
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
  it("accepts scoped archive searches and isolates archive changes from production edits", () => {
    const base = {schema_version: 1, task_session_id: taskSessionId, expected_revision: 4,
      idempotency_key: `task_session_operation_${"a".repeat(26)}`};
    for (const archived of [true, false]) {
      expect(taskSessionUpdateRequestSchema.parse({...base, archived})).toEqual({...base, archived});
      expect(taskSessionListRequestSchema.parse({schema_version: 1, project_id: null, search: "木木", archived})).toMatchObject({archived});
      expect(taskSessionUpdateRequestSchema.safeParse({...base, archived, display_title: "Other"}).success).toBe(false);
      expect(taskSessionUpdateRequestSchema.safeParse({...base, archived, run_task_id: "task_new"}).success).toBe(false);
    }
    expect(taskSessionUpdateRequestSchema.safeParse({...base, archived_at: "2026-12-11T00:00:00Z"}).success).toBe(false);
  });
  it("limits progress subscriptions to public process receipts for the same task", () => {
    const base = {schema_version:1, task_session_id:taskSessionId, sequence:5, timestamp:"2026-12-01T00:00:00.000Z"};
    const progress = {...base, event_id:`task_session_event_${"b".repeat(26)}`,
      creation:{event_id:"req1", request_event_id:"req1", stage:"brief", document_revision:0},
      payload:{type:"creation.stage", status:"running", label:"Model request started", review:false, summary:{operation:"model",facts:[]}}};
    expect(taskSessionSubscriptionEventSchema.parse({...base, progress})).toEqual({...base, progress});
    const reply = {type:"assistant.reply", message:"Found the clip", decision:"continue", rolling_summary:"Found the clip", rolling_summary_revision:6};
    expect(taskSessionSubscriptionEventSchema.safeParse({...base, progress:{...progress,payload:reply}}).success).toBe(true);
    for (const patch of [{task_session_id:`task_session_${"c".repeat(26)}`}, {creation:undefined},
      {payload:{...reply,decision:"plan"}},{payload:{...reply,rolling_summary:"private"}},
      {payload:{type:"user.message",message:"private"}}, {payload:{...progress.payload,summary:{...progress.payload.summary,prompt:"private"}}}]) {
      expect(taskSessionSubscriptionEventSchema.safeParse({...base, progress:{...progress,...patch}}).success).toBe(false);
    }
  });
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

  it("scopes queued message cancellation separately from conversation cancellation", () => {
    const request = {schema_version:1,task_session_id:taskSessionId,expected_revision:1,
      idempotency_key:`task_session_operation_${"a".repeat(26)}`,queued_message_id:`task_session_operation_${"b".repeat(26)}`};
    expect(taskSessionCancelRequestSchema.parse(request)).toEqual(request);
    expect(() => taskSessionCancelRequestSchema.parse({...request,conversation_only:true})).toThrow();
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
        schema_version: 2,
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

it("accepts only sanitized planning failures belonging to the exact task and attempt history",()=>{
 const original={schema_version:1 as const,task_session_id:taskSessionId,expected_revision:1,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const failure={schema_version:1 as const,agent_session_id:`agt_${"c".repeat(32)}`,original_request:original,error:{code:"internal_error" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"context_assembly" as const,reason:"unexpected_internal_failure" as const}}};
 const detail={schema_version:1,task_session_id:taskSessionId,agent_attempt_ids:[failure.agent_session_id],conversation:[],created_at:"2026-09-02T00:00:00.000Z",updated_at:"2026-09-02T00:00:00.000Z",display_title:"Film",kind:"agent",output_policy:"global",phase:"conversing",revision:2,runs:[],planning_failure:failure};
 expect(taskSessionDetailViewSchema.parse(detail).planning_failure).toEqual(failure);
 expect(taskSessionDetailViewSchema.safeParse({...detail,planning_failure:{...failure,original_request:{...original,task_session_id:`task_session_${"d".repeat(26)}`}}}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...detail,agent_attempt_ids:[]}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...detail,planning_failure:{...failure,error:{...failure.error,raw_detail:"secret"}}}).success).toBe(false);
});

it("binds a pending planning claim to its exact task and planning phase without host authority",()=>{
 const request={schema_version:1,task_session_id:taskSessionId,expected_revision:2,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const detail={schema_version:1,task_session_id:taskSessionId,agent_attempt_ids:[],conversation:[],created_at:"2026-09-02T00:00:00.000Z",updated_at:"2026-09-02T00:00:00.000Z",display_title:"Planning",kind:"agent",output_policy:"global",phase:"planning",revision:3,runs:[],planning_request:request};
 expect(taskSessionDetailViewSchema.parse(detail).planning_request).toEqual(request);
 expect(taskSessionDetailViewSchema.safeParse({...detail,phase:"conversing"}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...detail,planning_request:{...request,task_session_id:`task_session_${"d".repeat(26)}`}}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...detail,planning_request:{...request,owner_token:"foreign"}}).success).toBe(false);
});


it.each(["running","recovery_required"] as const)("binds finite planning status %s to its original pending request",status=>{
 const base={schema_version:1,task_session_id:taskSessionId,kind:"agent",phase:"planning",revision:3,display_title:"Film",output_policy:"global",created_at:"2026-10-26T00:00:00Z",updated_at:"2026-10-26T00:00:00Z",agent_attempt_ids:[],conversation:[],runs:[]};
 const request={schema_version:1,task_session_id:taskSessionId,expected_revision:2,idempotency_key:`task_session_operation_${"p".repeat(26)}`};
 expect(taskSessionDetailViewSchema.parse({...base,planning_request:request,planning_status:status}).planning_status).toBe(status);
 expect(taskSessionDetailViewSchema.safeParse({...base,planning_status:status}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...base,phase:"conversing",planning_request:request,planning_status:status}).success).toBe(false);
 expect(taskSessionDetailViewSchema.safeParse({...base,planning_request:{...request,task_session_id:`task_session_${"b".repeat(26)}`},planning_status:status}).success).toBe(false);
});
