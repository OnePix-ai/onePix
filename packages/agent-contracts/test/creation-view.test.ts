import { describe, expect, it } from "vitest";

import {
  creationCurrentWorkViewSchema,
  creationJournalCardPageSchema,
  creationRecoverableStatusSchema,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;
const preview = {
  digest: "a".repeat(64),
  id: `art_${"b".repeat(26)}`,
  kind: "image" as const,
  schema_version: 1 as const,
  task_id: "task_fixture",
};

describe("creation presentation contracts", () => {
  it("exposes exact current-work identity, review history, policy and opaque previews", () => {
    const view = creationCurrentWorkViewSchema.parse({
      aggregate_revision: 7,
      artifact_previews: {
        items: [{
          artifact: { id: "image_a", revision: 2 },
          preview,
        }],
        offset: 0,
        total_count: 1,
      },
      automatic_interval: "script",
      confirmations: {
        items: [{
          artifacts: {
            items: [{ id: "image_a", revision: 1 }],
            offset: 0,
            total_count: 1,
          },
          confirmed_at: "2026-09-07T00:00:00.000Z",
          document_revision: 3,
          id: "review_brief_3",
          stage: "brief",
        }],
        offset: 0,
        total_count: 1,
      },
      creation_id: "work_1",
      current_mode: "interactive",
      current_stage: "script",
      document_revision: 4,
      pending_review: {
        artifacts: {
          items: [{ id: "image_a", revision: 2 }],
          offset: 0,
          total_count: 1,
        },
        document_revision: 4,
        id: "review_script_4",
        stage: "script",
      },
      phase: "awaiting_review",
      recoverable_status: {
        code: "awaiting_stage_review",
        label: "Stage review required",
      },
      requested_mode: "interactive",
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    expect(view).toMatchObject({
      aggregate_revision: 7,
      creation_id: "work_1",
      document_revision: 4,
      pending_review: { id: "review_script_4" },
    });
    expect(JSON.stringify(view)).not.toMatch(/provider_receipt|authorization|\/private\/tmp/u);
    expect(() => creationCurrentWorkViewSchema.parse({
      ...view,
      provider_receipt: "secret-receipt",
    })).toThrow();
    expect(() => creationCurrentWorkViewSchema.parse({
      ...view,
      schema_version: 2,
    })).toThrow();
    expect(() => creationCurrentWorkViewSchema.parse({
      ...view,
      pending_review: { ...view.pending_review, id: "review:script:4" },
    })).toThrow();
  });

  it.each([
    ["awaiting_plan_approval", "Plan approval required"],
    ["awaiting_stage_review", "Stage review required"],
    ["execution_result_unknown", "Execution result unknown"],
    ["model_result_unknown", "Model result unknown"],
  ] as const)("keeps %s distinct with its stable label", (code, label) => {
    expect(creationRecoverableStatusSchema.parse({ code, label })).toEqual({ code, label });
    expect(() => creationRecoverableStatusSchema.parse({ code, label: "Creation in progress" }))
      .toThrow();
  });

  it("accepts bounded historical cards without treating user paths as credentials", () => {
    const page = creationJournalCardPageSchema.parse({
      items: [{
        document_revision: 2,
        event_id: "event:user:2",
        kind: "message",
        role: "user",
        sequence: 2,
        stage: "research",
        text: "Use /Users/me/reference.md",
      }, {
        document_revision: 3,
        event_id: "event:preview:3",
        kind: "artifact",
        previews: [preview],
        sequence: 3,
        stage: "script",
      }, {
        document_revision: 3,
        event_id: "event:review:4",
        kind: "process",
        label: "Review submitted",
        review: {
          document_revision: 3,
          stage: "script",
          status: "historical",
        },
        sequence: 4,
        stage: "script",
        status: "completed",
      }],
      next_cursor: 4,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    expect(page.items[0]).toMatchObject({ text: "Use /Users/me/reference.md" });
    expect(page.items[2]).not.toHaveProperty("confirmed");
  });
});
