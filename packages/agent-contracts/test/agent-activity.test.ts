import { describe, expect, test } from "vitest";

import {
  agentActivityEventSchema,
  agentActivitySnapshotSchema,
  agentPlanningFailureReasonSchema,
  MAX_AGENT_ACTIVITIES,
} from "@onepix/agent-contracts";

const SESSION_ID = `agt_${"1".repeat(32)}`;
const NOW = "2026-08-28T00:00:00.000Z";
const DIGEST = "a".repeat(64);

function event(overrides: Record<string, unknown> = {}) {
  return {
    activity_id: "activity_knowledge_retrieval",
    agent_session_id: SESSION_ID,
    detail: {
      citations: [],
      cited_count: 0,
      retained_count: 1,
      retrieved_count: 2,
    },
    kind: "knowledge_retrieval",
    schema_version: 1,
    sequence: 1,
    status: "completed",
    timestamp: NOW,
    ...overrides,
  };
}

describe("Agent activity contracts", () => {
  test("reads original retired telemetry without accepting a new event of that kind", () => {
    const retired = event({
      activity_id: "activity_memory_loading",
      kind: "memory_loading",
      detail: { item_count: 0, scopes: [{ id: "launch", kind: "project" }] },
    });
    const current = event({ sequence: 2 });
    const snapshot = {
      activities: [retired, current],
      agent_session_id: SESSION_ID,
      last_sequence: 2,
      schema_version: 1,
    };
    expect(agentActivitySnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(agentActivityEventSchema.safeParse(retired).success).toBe(false);
    expect(agentActivitySnapshotSchema.safeParse({
      ...snapshot,
      activities: [{ ...retired, detail: { item_count: -1, scopes: [] } }, current],
    }).success).toBe(false);
  });

  test("accepts bounded provider planning failure reasons", () => {
    const reasons = [
      "provider_authentication_failed",
      "provider_configuration_invalid",
      "provider_network_unavailable",
      "provider_permission_denied",
      "provider_quota_exceeded",
      "provider_rate_limited",
      "provider_request_rejected",
      "provider_timeout",
      "provider_unavailable",
    ] as const;

    expect(reasons.map((reason) => agentPlanningFailureReasonSchema.parse(reason)))
      .toEqual(reasons);
  });

  test("accepts every bounded observable activity kind", () => {
    const values = [
      event({
        activity_id: "activity_request_resolution",
        detail: {
          pipeline: { id: "standard", version: "1.0.0" },
          target_artifact_count: 1,
        },
        kind: "request_resolution",
      }),
      event({
        activity_id: "activity_model_selection",
        detail: {
          model_display_name: "Planning model",
          provider_display_name: "Reviewed provider",
        },
        kind: "model_selection",
      }),
      event({
        activity_id: "activity_skill_resolution",
        detail: { skills: [{ id: "script-to-video", version: "1.0.0" }] },
        kind: "skill_resolution",
      }),
      event({
        activity_id: "activity_knowledge_retrieval",
        detail: {
          citations: [{
            chunk_id: "chunk-1",
            content_digest: DIGEST,
            display_label: "Launch brief",
            document_id: "document-1",
            scope: { id: "launch", kind: "project" },
          }],
          cited_count: 1,
          retained_count: 1,
          retrieved_count: 2,
        },
        kind: "knowledge_retrieval",
      }),
      event({
        activity_id: "activity_tool_validation",
        detail: { tools: [{ id: "media.render", version: "1.0.0" }] },
        kind: "tool_validation",
      }),
      event({
        activity_id: "activity_plan_generation",
        detail: { request_count: 1 },
        kind: "plan_generation",
      }),
      event({
        activity_id: "activity_managed_tool_invocation",
        detail: {
          citations: [{ title: "Public source", url: "https://example.com/source" }],
          elapsed_ms: 120,
          result_count: 3,
          tool: "web_search",
        },
        kind: "managed_tool_invocation",
      }),
      event({
        activity_id: "activity_plan_validation",
        detail: { step_count: 4 },
        kind: "plan_validation",
      }),
      event({
        activity_id: "activity_task_start",
        detail: { pipeline_task_id: `task_${"2".repeat(26)}` },
        kind: "task_start",
      }),
    ];

    expect(values.map((value) => agentActivityEventSchema.parse(value).kind)).toEqual([
      "request_resolution",
      "model_selection",
      "skill_resolution",
      "knowledge_retrieval",
      "tool_validation",
      "plan_generation",
      "managed_tool_invocation",
      "plan_validation",
      "task_start",
    ]);
  });

  test("binds failure details to failed activities only", () => {
    const error = {
      code: "provider_error",
      diagnostic: {
        reason: "provider_request_failed",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    } as const;
    expect(agentActivityEventSchema.parse(event({ error, status: "failed" }))).toMatchObject({
      error,
      status: "failed",
    });
    expect(agentActivityEventSchema.safeParse(event({ error, status: "completed" })).success)
      .toBe(false);
    expect(agentActivityEventSchema.safeParse(event({ status: "failed" })).success).toBe(false);
    expect(agentActivityEventSchema.safeParse(event({ duration_ms: 2, status: "running" })).success)
      .toBe(false);
  });

  test("rejects unsafe labels, URLs, extra fields, and inconsistent counts", () => {
    expect(agentActivityEventSchema.safeParse(event({
      detail: {
        model_display_name: "sk-proj-1234567890abcdefghijklmnop",
        provider_display_name: "Reviewed provider",
      },
      kind: "model_selection",
    })).success).toBe(false);
    for (const unsafeLabel of ["org/model", "C:\\models\\planning"]) {
      expect(agentActivityEventSchema.safeParse(event({
        detail: {
          model_display_name: unsafeLabel,
          provider_display_name: "Reviewed provider",
        },
        kind: "model_selection",
      })).success).toBe(false);
    }
    expect(agentActivityEventSchema.safeParse(event({
      detail: {
        citations: [{
          chunk_id: "chunk-1",
          content_digest: DIGEST,
          display_label: "/private/brief.md",
          document_id: "document-1",
          scope: { id: "launch", kind: "project" },
        }],
        cited_count: 1,
        retained_count: 1,
        retrieved_count: 1,
      },
      kind: "knowledge_retrieval",
    })).success).toBe(false);
    expect(agentActivityEventSchema.safeParse(event({
      detail: {
        citations: [{ title: "C:\\sources\\brief.md", url: "https://example.com/source" }],
        elapsed_ms: 1,
        result_count: 1,
        tool: "web_search",
      },
      kind: "managed_tool_invocation",
    })).success).toBe(false);
    expect(agentActivityEventSchema.safeParse(event({
      detail: {
        citations: [{ title: "Unsafe", url: "http://example.com/source" }],
        elapsed_ms: 1,
        result_count: 1,
        tool: "web_search",
      },
      kind: "managed_tool_invocation",
    })).success).toBe(false);
    expect(agentActivityEventSchema.safeParse({ ...event(), raw_content: "hidden" }).success)
      .toBe(false);
    expect(agentActivityEventSchema.safeParse(event({
      detail: {
        citations: [],
        cited_count: 0,
        retained_count: 2,
        retrieved_count: 1,
      },
      kind: "knowledge_retrieval",
    })).success).toBe(false);
  });

  test("requires a unique ordered bounded snapshot", () => {
    const first = agentActivityEventSchema.parse(event());
    const second = agentActivityEventSchema.parse(event({
      activity_id: "activity_plan_generation",
      detail: { request_count: 1 },
      kind: "plan_generation",
      sequence: 2,
    }));
    expect(agentActivitySnapshotSchema.parse({
      activities: [first, second],
      agent_session_id: SESSION_ID,
      last_sequence: 2,
      schema_version: 1,
    }).activities).toHaveLength(2);
    expect(agentActivitySnapshotSchema.safeParse({
      activities: [second, first],
      agent_session_id: SESSION_ID,
      last_sequence: 2,
      schema_version: 1,
    }).success).toBe(false);
    expect(agentActivitySnapshotSchema.safeParse({
      activities: [first, { ...second, activity_id: first.activity_id }],
      agent_session_id: SESSION_ID,
      last_sequence: 2,
      schema_version: 1,
    }).success).toBe(false);
    expect(agentActivitySnapshotSchema.safeParse({
      activities: Array.from({ length: MAX_AGENT_ACTIVITIES + 1 }, (_, index) => ({
        ...first,
        activity_id: `activity_${String(index)}`,
        sequence: index + 1,
      })),
      agent_session_id: SESSION_ID,
      last_sequence: MAX_AGENT_ACTIVITIES + 1,
      schema_version: 1,
    }).success).toBe(false);
  });
});
