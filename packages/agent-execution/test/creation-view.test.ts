import { creationJournalEventSchema, creationJournalHeadSchema, reduceCreationJournal } from "@onepix/agent-contracts";
import { creationStateSchema, type CreationStateV2 } from "@onepix/application";
import { artifactRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import {
  CreationRequestPreconditionError,
  assertCreationDocumentRequestPreconditions,
  assertCreationEditRequestPreconditions,
  assertCreationPolicyRequestPreconditions,
  assertCreationReviewRequestPreconditions,
  projectCreationCurrentWork,
  projectCreationJournalPage,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;
const otherTaskSessionId = `task_session_${"z".repeat(26)}`;
const preview = {
  digest: "a".repeat(64),
  id: `art_${"b".repeat(26)}`,
  kind: "image" as const,
  schema_version: 1 as const,
  task_id: "task_fixture",
};
const now = "2026-09-07T00:00:00.000Z";

function state(): CreationStateV2 {
  return creationStateSchema.parse({
    document: {
      artifacts: [{
        content: preview,
        dependencies: [],
        digest: "a".repeat(64),
        id: "image_a",
        kind: "image",
        revision: 2,
      }, {
        content: "Internal text at /private/tmp/secret",
        dependencies: [],
        digest: "c".repeat(64),
        id: "script_a",
        kind: "text",
        revision: 4,
      }],
      audio_tracks: [],
      brief: {
        language: "zh-CN",
        objective: "Create a short video",
        output: {
          duration_frames: 30,
          duration_tolerance_frames: 0,
          fps: { denominator: 1, numerator: 30 },
          height: 360,
          schema_version: 1,
          width: 640,
        },
        title: "Demo",
      },
      id: "work_1",
      resource_bindings: [],
      revision: 4,
      schema_version: 2, work_kind: "video",
      shots: [],
      timeline: { clips: [] },
    },
    operations: [],
    receipts: [],
    redo_stack: [],
    revision: 7,
    schema_version: 2,
    session: {
      confirmations: [{
        artifacts: [{ id: "image_a", revision: 2 }],
        confirmed_at: now,
        document_revision: 3,
        id: "review_brief_3",
        stage: "brief",
        summary: "Previously reviewed",
      }],
      created_at: now,
      current_stage: "script",
      execution_policy: { mode: "interactive", schema_version: 1 },
      pending_review: {
        artifacts: [{ id: "image_a", revision: 2 }],
        document_revision: 4,
        id: "review_script_4",
        stage: "script",
        summary: "Review /private/tmp/secret",
      },
      phase: "awaiting_review",
      resource_catalog_revision: 2,
      scope: "global",
      task_session_id: taskSessionId,
      updated_at: now,
    },
    undo_stack: [3],
  });
}

function event(sequence: number, payload: unknown, owner = taskSessionId) {
  return creationJournalEventSchema.parse({
    document_revision: sequence + 1,
    event_id: `event:${sequence}`,
    payload,
    schema_version: 2,
    sequence,
    stage: sequence < 2 ? "research" : "script",
    task_session_id: owner,
    timestamp: now,
  });
}

describe("creation current-work projection", () => {
  it("projects available work actions from retained history and a saved continuation", () => {
    const current = state();
    expect(projectCreationCurrentWork(current).work_actions).toEqual({ undo: true, redo: false, continue: false });

    current.session.phase = "working";
    delete current.session.pending_review;
    current.undo_stack = [];
    current.redo_stack = [3];
    expect(projectCreationCurrentWork(current).work_actions).toEqual({ undo: false, redo: true, continue: true });

    current.document.revision = 0;
    current.redo_stack = [];
    expect(projectCreationCurrentWork(current).work_actions).toEqual({ undo: false, redo: false, continue: false });
    const journal_head = reduceCreationJournal(undefined, event(0, {
      type: "continuation.start", continuation_id: "saved_turn", model_call_limit: 2, tool_call_limit: 1,
    }));
    expect(projectCreationCurrentWork(current, { journal_head }).work_actions).toEqual({ undo: false, redo: false, continue: true });
  });

  it("projects safe current state and keeps plan, review, execution, and model recovery distinct", () => {
    const current = state();
    expect(projectCreationCurrentWork(current, { requested_mode: "interactive" })).toMatchObject({
      aggregate_revision: 7,
      artifact_previews: {
        items: [{ artifact: { id: "image_a", revision: 2 }, preview }],
        offset: 0,
        total_count: 1,
      },
      creation_id: "work_1",
      current_mode: "interactive",
      document_revision: 4,
      pending_review: { id: "review_script_4" },
      recoverable_status: {
        code: "awaiting_stage_review",
        label: "Stage review required",
      },
      requested_mode: "interactive",
    });
    const projected = JSON.stringify(projectCreationCurrentWork(current));
    expect(projected).not.toMatch(/Internal text|Previously reviewed|Review \/private|summary/u);

    const plan = state();
    plan.session.phase = "working";
    delete plan.session.pending_review;
    plan.session.execution_policy = {
      approved_plan_revision: null,
      mode: "plan_review",
      schema_version: 1,
    };
    expect(projectCreationCurrentWork(plan).recoverable_status).toEqual({
      code: "awaiting_plan_approval",
      label: "Plan approval required",
    });

    const execution = state();
    execution.session.phase = "working";
    delete execution.session.pending_review;
    execution.operations = [{
      authorization: {
        approved_plan_revision: 5,
        input_revision: 1,
        max_calls: 1,
        max_cost_microunits: 100,
      },
      capability: "video.generate",
      created_at: now,
      dispatched_at: now,
      document_revision: 4,
      estimated_cost: { kind: "unknown" },
      id: "provider-operation",
      input_digest: "d".repeat(64),
      input_revision: 1,
      outcome: { provider_receipt: "SENTINEL_PROVIDER_RECEIPT", status: "unknown" },
      provider_id: "provider",
      provider_receipt: "SENTINEL_PROVIDER_RECEIPT",
      resource_versions: [],
      stage: "script",
      status: "unknown",
      updated_at: now,
    }];
    const executionView = projectCreationCurrentWork(creationStateSchema.parse(execution));
    expect(executionView.recoverable_status).toEqual({
      code: "execution_result_unknown",
      label: "Execution result unknown",
    });
    expect(JSON.stringify(executionView)).not.toMatch(/SENTINEL_PROVIDER_RECEIPT|authorization|provider_id/u);

    const providerCall = {
      id: "image-call",
      provider_task_id: "task_fixture",
      capability: "image",
      estimated_cost: { kind: "unknown" },
      request_digest: "a".repeat(64),
      provider_snapshot_digest: "b".repeat(64),
      status: "unknown",
      created_at: now,
      updated_at: now,
    };
    for (const [operationStatus, callStatus, expected] of [
      ["failed", "unknown", "execution_result_unknown"],
      ["failed", "dispatched", "execution_result_unknown"],
      ["failed", "failed", "ready_to_continue"],
      ["running", "dispatched", "ready_to_continue"],
    ]) {
      const withProviderCall = creationStateSchema.parse({
        ...execution,
        operations: [{
          ...execution.operations[0],
          status: operationStatus,
          outcome: { status: operationStatus, provider_receipt: "SENTINEL_PROVIDER_RECEIPT" },
          provider_calls: [{ ...providerCall, status: callStatus }],
        }],
      });
      expect(projectCreationCurrentWork(withProviderCall).recoverable_status.code).toBe(expected);
    }

    const model = state();
    model.session.phase = "working";
    delete model.session.pending_review;
    const head = creationJournalHeadSchema.parse({
      continuation: {
        active_request: {
          document_revision: 4,
          event_id: "event:model-request",
          stage: "script",
          status: "unknown",
        },
        continuation_id: "continuation:1",
        model_call_limit: 2,
        model_calls: 1,
        status: "active",
        tool_call_limit: 2,
        tool_calls: 0,
      },
      event_count: 3,
      revision: 3,
      schema_version: 2,
      task_session_id: taskSessionId,
    });
    expect(projectCreationCurrentWork(model, { journal_head: head }).recoverable_status)
      .toEqual({ code: "model_result_unknown", label: "Model result unknown" });
  });

  it("rejects a journal head owned by another task", () => {
    const head = creationJournalHeadSchema.parse({
      event_count: 1,
      revision: 1,
      schema_version: 2,
      task_session_id: otherTaskSessionId,
    });
    expect(() => projectCreationCurrentWork(state(), { journal_head: head }))
      .toThrow(/ownership/i);
  });

  it("pages every unbounded authoritative list with revision-bound cursors", () => {
    const large = state();
    large.document.id = "work:1";
    large.document.artifacts = Array.from({ length: 4_097 }, (_, index) => ({
      content: artifactRefSchema.parse({
        ...preview,
        id: `art_${index.toString(36).padStart(26, "0")}`,
      }),
      dependencies: [],
      digest: "a".repeat(64),
      id: `media:${index}`,
      kind: "image" as const,
      revision: 0,
    }));
    const reviewArtifacts = large.document.artifacts.map(({ id, revision }) => ({ id, revision }));
    large.session.pending_review = {
      artifacts: reviewArtifacts,
      document_revision: 4,
      id: "review_script_4",
      stage: "script",
      summary: "Large exact review",
    };
    large.session.confirmations = Array.from({ length: 101 }, (_, index) => ({
      artifacts: reviewArtifacts.slice(0, 101),
      confirmed_at: now,
      document_revision: 3,
      id: `confirmation_${index}`,
      stage: "brief" as const,
      summary: `Confirmation ${index}`,
    }));
    const valid = creationStateSchema.parse(large);

    const first = projectCreationCurrentWork(valid);
    expect(first.creation_id).toBe("work:1");
    expect(first.artifact_previews).toMatchObject({ offset: 0, total_count: 4_097 });
    expect(first.artifact_previews.items).toHaveLength(64);
    expect(first.artifact_previews.next_cursor).toMatchObject({
      aggregate_revision: 7,
      document_revision: 4,
      next_index: 64,
      schema_version: 2,
      task_session_id: taskSessionId,
    });
    expect(first.confirmations).toMatchObject({ offset: 0, total_count: 101 });
    expect(first.confirmations.items).toHaveLength(64);
    expect(first.confirmations.items[0]?.artifacts).toMatchObject({
      offset: 0,
      total_count: 101,
    });
    expect(first.confirmations.items[0]?.artifacts.items).toHaveLength(64);
    expect(first.confirmations.items[0]?.artifacts.next_cursor).toMatchObject({
      review_id: "confirmation_0",
      next_index: 64,
    });
    expect(first.pending_review?.artifacts).toMatchObject({
      offset: 0,
      total_count: 4_097,
    });
    expect(first.pending_review?.artifacts.items).toHaveLength(64);

    const second = projectCreationCurrentWork(valid, {
      artifact_preview_cursor: first.artifact_previews.next_cursor!,
      confirmation_cursor: first.confirmations.next_cursor!,
      review_artifact_cursors: [
        first.pending_review!.artifacts.next_cursor!,
      ],
    });
    expect(second.artifact_previews.items[0]?.artifact.id).toBe("media:64");
    expect(second.confirmations.items[0]?.id).toBe("confirmation_64");
    expect(second.pending_review?.artifacts.items[0]?.id).toBe("media:64");

    const nested = projectCreationCurrentWork(valid, {
      review_artifact_cursors: [
        first.confirmations.items[0]!.artifacts.next_cursor!,
      ],
    });
    expect(nested.confirmations.items[0]?.artifacts.items[0]?.id).toBe("media:64");

    const staleCursor = {
      ...first.artifact_previews.next_cursor!,
      aggregate_revision: 6,
    };
    expect(() => projectCreationCurrentWork(valid, {
      artifact_preview_cursor: staleCursor,
    })).toThrow(/cursor.*revision/i);
    expect(() => projectCreationCurrentWork(valid, {
      artifact_preview_cursor: {
        ...first.artifact_previews.next_cursor!,
        next_index: 5_000,
      },
    })).toThrow(/cursor.*outside/i);
    expect(() => projectCreationCurrentWork(valid, {
      review_artifact_cursors: [{
        ...first.pending_review!.artifacts.next_cursor!,
        review_id: "another_review",
      }],
    })).toThrow(/cursor.*review/i);
  });
});

describe("creation request preconditions", () => {
  const base = {
    expected_revision: 7,
    operation_id: `task_session_operation_${"b".repeat(26)}`,
    schema_version: 1 as const,
    task_session_id: taskSessionId,
  };

  it("rejects stale policy and document requests without mutating or issuing authority", () => {
    const current = state();
    const before = JSON.stringify(current);
    expect(() => assertCreationPolicyRequestPreconditions(current, {
      ...base,
      expected_revision: 6,
      requested_policy: { mode: "plan_review" },
    })).toThrowError(expect.objectContaining({ code: "REVISION_CONFLICT" }));
    expect(() => assertCreationDocumentRequestPreconditions(current, {
      ...base,
      document_revision: 3,
    })).toThrowError(expect.objectContaining({ code: "DOCUMENT_REVISION_CONFLICT" }));
    expect(() => assertCreationPolicyRequestPreconditions(current, {
      ...base,
      requested_policy: { mode: "plan_review" },
    })).not.toThrow();
    expect(JSON.stringify(current)).toBe(before);
    expect(current.session.execution_policy).toEqual({ mode: "interactive", schema_version: 1 });
  });

  it("rejects conflicting edit revisions and a stale review ID at the current document revision", () => {
    const current = state();
    expect(() => assertCreationEditRequestPreconditions(current, {
      ...base,
      document_revision: 4,
      edit: {
        caption: "New caption",
        expected_revision: 3,
        shot_id: "shot-1",
        type: "set_caption",
      },
    })).toThrowError(expect.objectContaining({ code: "EDIT_REVISION_CONFLICT" }));
    expect(() => assertCreationReviewRequestPreconditions(current, {
      ...base,
      document_revision: 4,
      review_id: "review_stale_4",
      stage: "script",
    })).toThrowError(expect.objectContaining({ code: "REVIEW_CONFLICT" }));
    expect(() => assertCreationReviewRequestPreconditions(current, {
      ...base,
      document_revision: 4,
      review_id: "review_script_4",
      stage: "script",
    })).not.toThrow();
    expect(() => assertCreationPolicyRequestPreconditions(current, {
      ...base,
      requested_policy: { mode: "interactive" },
      task_session_id: otherTaskSessionId,
    })).toThrowError(expect.objectContaining({ code: "TASK_SESSION_MISMATCH" }));
    expect(CreationRequestPreconditionError).toBeTypeOf("function");
  });
});

describe("creation journal projection", () => {
  it("shows collaboration details only through the text display policy and never from tool output", () => {
    const progress = {role:"director",round:1,status:"succeeded",task:"Check timing",tools:["creation.read"],
      advice:"private advice",sources:["private evidence","shot-2"]};
    const action = {continuation_id:"continuation:1",action_event_id:"event:intent",operation_id:"operation:1"};
    const items = [event(0,{type:"collaboration.progress",...action,progress}),
      event(1,{type:"action.observation",...action,status:"succeeded",output:{type:"collaboration.progress",progress}})];
    expect(JSON.stringify(projectCreationJournalPage(taskSessionId,{items}))).not.toMatch(/Check timing|private/u);
    const filtered = projectCreationJournalPage(taskSessionId,{items},{display_text:text=>text.includes("private") ? undefined : text});
    expect(filtered.items[0]).toMatchObject({kind:"process",status:"completed",action_event_id:"event:intent",
      collaboration:{role:"director",task:"Check timing",sources:["shot-2"]}});
    expect(filtered.items[1]).not.toHaveProperty("collaboration");
    expect(JSON.stringify(filtered)).not.toContain("private");
  });
  it.each(["succeeded","unknown"] as const)("shows an unapplied owner rejection honestly while preserving %s authority",status=>{
    const page=projectCreationJournalPage(taskSessionId,{items:[event(0,{type:"action.observation",continuation_id:"continuation:1",action_event_id:"event:intent",operation_id:"operation:1",status,output:{saved:false,applied:false,rejection:{code:"scope_denied",reason:"private internal reason"}}})]});
    expect(page.items[0]).toMatchObject({kind:"process",status:status==="succeeded"?"failed":"unknown",label:status==="succeeded"?"Action failed":"Action result unknown"});
    expect(JSON.stringify(page)).not.toContain("private internal reason");
  });
  it("uses verified previews, omits internal payloads, and preserves historical bindings and pagination", () => {
    const rawPath = "/private/tmp/raw-provider-output";
    const credential = "SENTINEL_API_KEY";
    const page = projectCreationJournalPage(taskSessionId, {
      items: [
        event(0, { type: "user.message", text: "Use /Users/me/reference.md" }),
        event(1, {
          action_event_id: "event:intent",
          continuation_id: "continuation:1",
          operation_id: "operation:1",
          output: { api_key: credential, provider_receipt: "receipt", url: `file://${rawPath}` },
          status: "succeeded",
          type: "action.observation",
        }),
        event(2, {
          continuation_id: "continuation:1",
          decision_event_id: "event:decision",
          text: `Preview generated from ${rawPath}`,
          type: "assistant.response",
          verified_previews: [preview],
        }),
        event(3, {
          continuation_id: "continuation:1",
          decision: {
            artifacts: [{ id: "image_a", revision: 2 }],
            assistant_message: "Review ready",
            document_revision: 3,
            schema_version: 2,
            stage: "research",
            summary: "Historical review",
            type: "submit_review",
          },
          request_event_id: "event:request",
          type: "model.decision",
        }),
        event(4, {
          action_event_id: "event:intent",
          continuation_id: "continuation:1",
          operation_id: "operation:1",
          receipt_revision: 9,
          type: "application.receipt",
        }),
      ],
      next_cursor: 4,
    }, {
      display_text: (text) => text.includes(rawPath) ? undefined : text,
    });
    expect(page.next_cursor).toBe(4);
    expect(page.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        document_revision: 1,
        event_id: "event:0",
        kind: "message",
        sequence: 0,
        stage: "research",
        text: "Use /Users/me/reference.md",
      }),
      expect.objectContaining({
        document_revision: 3,
        event_id: "event:2",
        kind: "artifact",
        previews: [preview],
        sequence: 2,
        stage: "script",
      }),
      expect.objectContaining({
        event_id: "event:3",
        review: { document_revision: 4, stage: "script", status: "historical" },
      }),
    ]));
    const projected = JSON.stringify(page);
    expect(projected).not.toMatch(new RegExp(`${credential}|provider_receipt|receipt_revision|${rawPath}`));
    expect(page.items.find((item) => item.event_id === "event:3")).not.toHaveProperty("confirmed");
  });

  it("rejects mixed ownership, oversized pages, and a false continuation cursor", () => {
    expect(() => projectCreationJournalPage(taskSessionId, {
      items: [event(0, { type: "control.notice", text: "notice" }, otherTaskSessionId)],
    })).toThrow(/ownership/i);
    expect(() => projectCreationJournalPage(taskSessionId, {
      items: Array.from({ length: 101 }, (_, sequence) =>
        event(sequence, { type: "control.notice", text: "notice" })),
    })).toThrow(/bounded/i);
    expect(() => projectCreationJournalPage(taskSessionId, {
      items: [event(0, { type: "control.notice", text: "notice" })],
      next_cursor: 9,
    })).toThrow(/cursor/i);
  });
});

it("projects typed nested feedback response into the existing artifact conversation card",()=>{
 const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:taskSessionId,event_id:"phase_response",sequence:1,timestamp:now,document_revision:2,stage:"rough_cut",payload:{type:"phase.feedback.response",continuation_id:"original",request_event_id:"feedback_request",decision_event_id:"feedback_decision",text:"Updated storyboard",verified_previews:[preview]}});
 expect(projectCreationJournalPage(taskSessionId,{items:[event]},{display_text:text=>text}).items).toMatchObject([{kind:"artifact",document_revision:2,text:"Updated storyboard",previews:[preview]}]);
});

it("projects only a verified exact current phase preview separately from authored media",()=>{
 const current=state(),proof={schema_version:1 as const,pipeline_operation_id:"op_original",task_id:"task_fixture",phase_id:"phase_original",request_digest:"a".repeat(64),checkpoint_digest:"b".repeat(64),original_document_revision:3,prepared_document_revision:4,prepared_document_digest:"c".repeat(64),owner_id:"storyboard_owner",owner_digest:"d".repeat(64)};
 current.session.current_stage="rough_cut";current.session.pending_review!.stage="rough_cut";
 current.production_phase={proof,publication_digest:"e".repeat(64),review:{...current.session.pending_review!,stage:"rough_cut"},preview:artifactRefSchema.parse({...preview,kind:"video"})};
 expect(projectCreationCurrentWork(current).phase_preview).toBeUndefined();
 const projected=projectCreationCurrentWork(current,{verified_phase_preview:current.production_phase!.preview!});
 expect(projected.phase_preview).toEqual({phase_id:"phase_original",document_revision:4,preview:{...preview,kind:"video"}});
 expect(projected.artifact_previews.total_count).toBe(1);
 expect(()=>projectCreationCurrentWork(current,{verified_phase_preview:artifactRefSchema.parse({...preview,kind:"video",digest:"f".repeat(64)})})).toThrow("phase_preview_projection_mismatch");
});

it("shows quality findings only from the exact verified report publication, including stale history",async()=>{
 const {creationQualityReportSchema}=await import("@onepix/domain"),current=state();
 const report=creationQualityReportSchema.parse({subject:"video",schema_version:2,id:"quality_original",task_session_id:taskSessionId,work:{id:current.document.id,revision:4,digest:"a".repeat(64),render_input_digest:"b".repeat(64)},stage:"rough_cut",policy_version:"quality-v2",created_at:now,origin:{operation_id:"original",admission_digest:"c".repeat(64),receipt:{schema_version:1,id:`res_${"r".repeat(26)}`,task_id:"task_fixture",digest:"d".repeat(64)}},artifacts:[{...preview,kind:"video"}],findings:[{id:"missing_semantics",category:"visual-content",source:"hard-check",status:"not-covered",targets:[{kind:"work",id:current.document.id}],evidence:[],coverage:{kind:"unavailable",reason:"No admitted vision review"},uncertainty:"unknown",explanation:"No semantic assessment",remedies:[]}]});
 const publication={report_id:report.id,report_digest:"e".repeat(64),document_revision:4,output:report.artifacts[0]!};current.current_quality=publication;current.quality_reports=[publication];
 expect(projectCreationCurrentWork(current).quality_report).toBeUndefined();
 const verified_quality={status:"stale" as const,report,publication};expect(projectCreationCurrentWork(current,{verified_quality}).quality_report).toEqual({status:"stale",report});
 expect(()=>projectCreationCurrentWork(current,{verified_quality:{...verified_quality,publication:{...publication,report_digest:"f".repeat(64)}}})).toThrow("quality_view_publication_mismatch");
});

it("projects remaining cumulative orchestration allowance without treating review idle as active time",()=>{
 const journal_head=creationJournalHeadSchema.parse({schema_version:2,task_session_id:taskSessionId,revision:8,event_count:8,continuation:{continuation_id:"original",status:"yielded",model_calls:4,model_call_limit:128,tool_calls:6,tool_call_limit:128,execution_time:{policy:{schema_version:1,max_active_ms:1800000,max_dispatch_ms:300000},charged_ms:123000,reservations:[{call_event_id:"original_model",kind:"model",reserved_ms:300000,elapsed_ms:123000,reserved_at:now}]}}});
 expect(projectCreationCurrentWork(state(),{journal_head}).orchestration_budget).toEqual({remaining_model_calls:124,remaining_tool_calls:122,remaining_active_ms:1677000});
});

it('projects an unresolved compaction reservation as an unknown model result rather than active work',()=>{
 const current=state();current.session.phase='working';delete current.session.pending_review;
 const head=creationJournalHeadSchema.parse({schema_version:2,task_session_id:taskSessionId,event_count:3,revision:3,continuation:{continuation_id:'context_run',status:'active',model_call_limit:2,model_calls:1,tool_call_limit:2,tool_calls:0,active_compaction:{event_id:'pending_summary',through_sequence:0,history_digest:'a'.repeat(64),source_count:1,document_revision:4,stage:'script'}}});
 expect(projectCreationCurrentWork(current,{journal_head:head}).recoverable_status.code).toBe('model_result_unknown');
});

it.each([true, false])("projects durable unknown compaction=%s after its active cursor has settled", unknown => {
 const current=state();current.session.phase="working";delete current.session.pending_review;
 let head: ReturnType<typeof reduceCreationJournal> | undefined;
 const add=(payload:unknown)=>{head=reduceCreationJournal(head,event(head?.event_count??0,payload));};
 add({type:"continuation.start",continuation_id:"context_run",model_call_limit:10,tool_call_limit:10});
 add({type:"context.compaction.request",continuation_id:"context_run",through_sequence:0,history_digest:"a".repeat(64),source_count:1});
 add({type:"context.compaction.failure",continuation_id:"context_run",request_event_id:"event:1",unknown,reason:"request_failed"});
 add({type:"continuation.yield",continuation_id:"context_run",reason:unknown?"context_compaction_unknown":"context_compaction_failed"});
 const durable=creationJournalHeadSchema.parse(JSON.parse(JSON.stringify(head)));
 expect(durable.continuation!.active_compaction).toBeUndefined();
 expect(projectCreationCurrentWork(current,{journal_head:durable}).recoverable_status.code).toBe(unknown?"model_result_unknown":"ready_to_continue");
 add({type:"control.notice",text:"Continue"});
 expect(projectCreationCurrentWork(current,{journal_head:head!}).recoverable_status.code).toBe(unknown?"model_result_unknown":"ready_to_continue");
 add({type:"continuation.start",continuation_id:"new_authorized_intent",model_call_limit:10,tool_call_limit:10});
 expect(projectCreationCurrentWork(current,{journal_head:head!}).recoverable_status.code).toBe("working");
});

it.each([["failed","failed","Creation failed"],["completed","completed","Creation finished"]] as const)("projects continuation finish %s without claiming a failed video completed",(reason,status,label)=>{
 const original={...event(0,{type:"continuation.finish",continuation_id:"original_native",reason}),stage:"final" as const,document_revision:4};
 expect(projectCreationJournalPage(taskSessionId,{items:[original]}).items).toEqual([{kind:"process",event_id:original.event_id,sequence:0,stage:"final",document_revision:4,label,status}]);
});
