import { describe, expect, expectTypeOf, it } from "vitest";

import {
  agentActivityForTaskRequestSchema,
  agentActivityRecordStatusEventSchema,
  agentActivitySnapshotViewSchema,
  agentActivityStatusEventSchema,
  agentApprovalDecisionIpcSchema,
  agentAvailabilitySchema,
  agentChannelNames,
  agentCurrentSessionValueSchema,
  agentDocumentRemoveRequestSchema,
  agentDocumentViewSchema,
  agentPlanRequestIpcSchema,
  agentRejectRequestSchema,
  agentSessionRequestSchema,
  agentSessionViewSchema,
  agentStatusEventSchema,
  agentSubscriptionEventSchema,
  MAX_AGENT_GOAL_BYTES,
  type AgentAvailabilityV1,
  type AgentSessionViewV1,
} from "../src/index.js";

const SESSION_ID = `agt_${"a".repeat(32)}`;
const PLAN_ID = `pln_${"b".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"c".repeat(64)}`;
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
  model_display_name: "Text model",
  model_id: "text-model",
  profile_id: PROFILE_ID,
  provider_display_name: "Reviewed provider",
  provider_id: "reviewed-provider",
}] as const;
const EXACT_TEXT_SELECTION = {
  model_id: "text-model",
  profile_id: PROFILE_ID,
  provider_id: "reviewed-provider",
} as const;
const NOW = "2026-08-05T09:00:00.000Z";
const BUDGET = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 8,
} as const;

const activityEvent = {
  activity_id: "activity_model_selection",
  agent_session_id: SESSION_ID,
  detail: {
    model_display_name: "Text model",
    provider_display_name: "Reviewed provider",
  },
  kind: "model_selection",
  schema_version: 1,
  sequence: 1,
  status: "completed",
  timestamp: NOW,
} as const;

const activitySnapshot = {
  activities: [activityEvent],
  agent_session_id: SESSION_ID,
  last_sequence: 1,
  schema_version: 1,
} as const;

const planRequest = {
  budget: BUDGET,
  capability_requirements: ["content.generate"],
  constraints: {},
  context_scopes: [{ id: "project-one", kind: "project" }],
  desired_artifact_kinds: ["video"],
  goal: "Create a concise product video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
} as const;
const planIpcRequest = {
  request: planRequest,
  workspace: { display_title: "春季新品短片", output_policy: "global" as const },
};

const sessionView = {
  agent_session_id: SESSION_ID,
  created_at: NOW,
  owner_token: OWNER_TOKEN,
  plan: {
    approval_points: [],
    budget: BUDGET,
    bundle_digest: "d".repeat(64),
    capability_selections: [{
      model_id: "text-model",
      profile_id: PROFILE_ID,
      provider_id: "reviewed-provider",
      purpose: "text",
    }],
    capability_requirements: ["content.generate"],
    citations: [{
      chunk_id: "doc-one.chunk-0001",
      content_digest: "e".repeat(64),
      display_label: "brief.md",
      document_id: "doc-one",
      scope: { id: "project-one", kind: "project" },
    }],
    context_digest: "f".repeat(64),
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 20_000,
      tool_calls: 2,
    },
    output_kinds: ["video"],
    pipeline: { id: "standard", version: "1.0.0" },
    plan_id: PLAN_ID,
    skill: { id: "script-to-video", version: "1.0.0" },
    steps: [{
      description: "Generate the script.",
      id: "generate-script",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
    }],
    warnings: [],
  },
  revision: 2,
  schema_version: 1,
  status: "awaiting_approval",
  updated_at: NOW,
} as const;

describe("closed Agent desktop contracts", () => {
  it.each(["asset-preparation", "series-production", "short-drama"] as const)(
    "accepts the %s approval summary with pipeline-owned steps",
    kind => {
      const view = {
        ...sessionView,
        plan: {
          ...sessionView.plan,
          execution: { kind },
          pipeline: { id: kind, version: "1.0.0" },
          steps: [{ ...sessionView.plan.steps[0], tools: [] }],
        },
      };
      expect(agentSessionViewSchema.parse(view).plan).toMatchObject({
        execution: { kind },
        steps: [{ tools: [] }],
      });
    },
  );

  it("exports the exact closed Agent channel surface", () => {
    expect(agentChannelNames).toEqual([
      "agent:activity-for-task",
      "agent:approve-and-start",
      "agent:cancel",
      "agent:document-import",
      "agent:document-remove",
      "agent:plan",
      "agent:reject",
      "agent:session-current",
      "agent:subscribe",
    ]);
  });

  it("publishes bounded activity snapshots without provider authority or raw context", () => {
    const view = {
      record_status: "available",
      snapshot: activitySnapshot,
    } as const;
    expect(agentActivitySnapshotViewSchema.parse(view)).toEqual(view);
    expect(agentActivityForTaskRequestSchema.parse({
      task_id: `task_${"1".repeat(26)}`,
    })).toEqual({ task_id: `task_${"1".repeat(26)}` });
    expect(agentActivityStatusEventSchema.parse({
      event: activityEvent,
      schema_version: 1,
    })).toMatchObject({ event: { sequence: 1 } });
    expect(agentSubscriptionEventSchema.parse({
      event: activityEvent,
      schema_version: 1,
    })).toMatchObject({ event: { kind: "model_selection" } });
    for (const detail of [
      { ...activityEvent.detail, provider_id: "reviewed-provider" },
      { ...activityEvent.detail, endpoint: "https://provider.example" },
      { ...activityEvent.detail, raw_content: "hidden context" },
    ]) {
      expect(agentActivityStatusEventSchema.safeParse({
        event: { ...activityEvent, detail },
        schema_version: 1,
      }).success).toBe(false);
    }
    expect(agentActivitySnapshotViewSchema.parse({
      agent_session_id: SESSION_ID,
      record_status: "missing",
    })).toEqual({
      agent_session_id: SESSION_ID,
      record_status: "missing",
    });
    expect(agentActivitySnapshotViewSchema.parse({
      agent_session_id: SESSION_ID,
      record_status: "unavailable",
    })).toEqual({
      agent_session_id: SESSION_ID,
      record_status: "unavailable",
    });
    expect(agentSubscriptionEventSchema.parse(
      agentActivityRecordStatusEventSchema.parse({
        activity: {
          agent_session_id: SESSION_ID,
          record_status: "unavailable",
        },
        schema_version: 1,
      }),
    )).toMatchObject({ activity: { record_status: "unavailable" } });
  });

  it("accepts bounded requests and rejects paths or Provider secrets", () => {
    expect(agentPlanRequestIpcSchema.parse(planIpcRequest)).toEqual(planIpcRequest);
    expect(agentSessionRequestSchema.parse({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
    })).toEqual({ agent_session_id: SESSION_ID, owner_token: OWNER_TOKEN });
    expect(() => agentPlanRequestIpcSchema.parse({ ...planIpcRequest, path: "/tmp/a.md" })).toThrow();
    expect(() => agentPlanRequestIpcSchema.parse({ ...planIpcRequest, api_key: "secret" })).toThrow();
    expect(() => agentSessionRequestSchema.parse({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
      endpoint: "https://provider.example",
    })).toThrow();
    expect(agentPlanRequestIpcSchema.parse({
      ...planIpcRequest,
      request: { ...planRequest, goal: "g".repeat(4_097) },
    }).request.goal).toHaveLength(4_097);
    expect(agentPlanRequestIpcSchema.parse({
      ...planIpcRequest,
      request: { ...planRequest, goal: "g".repeat(256 * 1_024) },
    }).request.goal).toHaveLength(256 * 1_024);
    expect(() => agentPlanRequestIpcSchema.parse({
      ...planIpcRequest,
      request: { ...planRequest, goal: "g".repeat((256 * 1_024) + 1) },
    })).toThrow(/byte/i);
  });

  it("round-trips exact model overrides without accepting Renderer-resolved policy", () => {
    const modelOverrides = {
      execution: { text: EXACT_TEXT_SELECTION },
      planning: EXACT_TEXT_SELECTION,
      schema_version: 1,
    } as const;
    expect(agentPlanRequestIpcSchema.parse({
      ...planIpcRequest,
      request: { ...planRequest, model_overrides: modelOverrides },
    }).request).toMatchObject({ model_overrides: modelOverrides });
    expect(() => agentPlanRequestIpcSchema.parse({
      ...planIpcRequest,
      request: {
        ...planRequest,
        resolved_model_policy: {
          execution: {},
          planning: EXACT_TEXT_SELECTION,
          schema_version: 1,
        },
      },
    })).toThrow();
  });

  it("validates task creation defaults at the desktop Agent IPC boundary", () => {
    const defaults = {
      capability_defaults: {},
      draft: { kind: "motion", prompt: "Move in slowly." },
      schema_version: 1,
    } as const;
    expect(agentPlanRequestIpcSchema.safeParse({
      ...planIpcRequest,
      request: {
        ...planRequest,
        constraints: { task_creation_defaults: defaults },
      },
    }).success).toBe(true);
    expect(agentPlanRequestIpcSchema.safeParse({
      ...planIpcRequest,
      request: {
        ...planRequest,
        constraints: {
          task_creation_defaults: {
            ...defaults,
            capability_defaults: {
              visual: {
                parameters: {
                  source: {
                    digest: "d".repeat(64),
                    id: `res_${"r".repeat(26)}`,
                    schema_version: 1,
                    task_id: "task_private",
                  },
                },
                selection: {
                  model_id: "image-model",
                  profile_id: PROFILE_ID,
                  provider_id: "reviewed-provider",
                },
              },
            },
          },
        },
      },
    }).success).toBe(false);
    expect(agentPlanRequestIpcSchema.safeParse({
      ...planIpcRequest,
      request: {
        ...planRequest,
        constraints: { task_creation_defaults: { schema_version: 99 } },
      },
    }).success).toBe(false);
  });

  it("publishes only redacted session and document views", () => {
    expect(agentSessionViewSchema.parse(sessionView)).toEqual(sessionView);
    expect(agentSessionViewSchema.parse({
      ...sessionView,
      plan: {
        ...sessionView.plan,
        capability_selections: [{
          ...sessionView.plan.capability_selections[0],
          model_id: "org/model-name",
        }],
      },
    }).plan?.capability_selections[0]?.model_id).toBe("org/model-name");
    expect(() => agentSessionViewSchema.parse({
      ...sessionView,
      plan: {
        ...sessionView.plan,
        capability_selections: [{
          ...sessionView.plan.capability_selections[0],
          model_id: "/private/model-name",
        }],
      },
    })).toThrow();
    for (const forbidden of [
      { raw_model_output: "secret" },
      { prompt: "hidden prompt" },
      { execution_request: { input: {} } },
      { path: "/private/output.mp4" },
      { credential: "secret" },
    ]) {
      expect(() => agentSessionViewSchema.parse({ ...sessionView, ...forbidden })).toThrow();
    }
    expect(agentDocumentViewSchema.parse({
      display_label: "brief.md",
      document_id: "doc-one",
      scope: { id: "project-one", kind: "project" },
      source_sha256: "a".repeat(64),
    })).not.toHaveProperty("path");
    expect(() => agentDocumentViewSchema.parse({
      display_label: "brief.md",
      document_id: "doc-one",
      path: "/tmp/brief.md",
      scope: { id: "project-one", kind: "project" },
      source_sha256: "a".repeat(64),
    })).toThrow();
  });

  it("publishes only the exact bounded goal needed to restore the conversation", () => {
    const exactGoal = "  Create a concise product video.  ";
    expect(agentSessionViewSchema.parse({
      ...sessionView,
      goal: exactGoal,
    }).goal).toBe(exactGoal);
    expect(() => agentSessionViewSchema.parse({
      ...sessionView,
      goal: "你".repeat(Math.floor(MAX_AGENT_GOAL_BYTES / 3) + 1),
    })).toThrow(/goal|byte/i);
    expect(() => agentSessionViewSchema.parse({
      ...sessionView,
      goal: { text: exactGoal },
    })).toThrow();
  });

  it("publishes only exact selected Skill references in the session view", () => {
    const selectedSkills = [
      { id: "brand-tone", version: "1.2.0" },
      { id: "shot-rhythm", version: "2.0.0" },
    ] as const;
    expect(agentSessionViewSchema.parse({
      ...sessionView,
      selected_skills: selectedSkills,
    })).toMatchObject({ selected_skills: selectedSkills });
    expect(() => agentSessionViewSchema.parse({
      ...sessionView,
      selected_skills: [selectedSkills[0], selectedSkills[0]],
    })).toThrow(/unique|duplicate/i);
    expect(() => agentSessionViewSchema.parse({
      ...sessionView,
      selected_skills: [{
        id: "brand-tone",
        instructions: "hidden",
        version: "1.2.0",
      }],
    })).toThrow();
  });

  it.each([
    { error: { code: "internal_error", retryable: true }, status: "failed" },
    { interrupted_from: "starting", status: "interrupted" },
    { status: "cancelled" },
  ] as const)("retains a redacted plan for a terminal $status session", (terminal) => {
    expect(agentSessionViewSchema.parse({
      ...sessionView,
      ...terminal,
    })).toMatchObject({ plan: { plan_id: PLAN_ID }, status: terminal.status });
  });

  it("binds decisions, rejection, deletion, current value, and status to ownership", () => {
    expect(agentApprovalDecisionIpcSchema.parse({
      agent_session_id: SESSION_ID,
      approval_id: "approval-user-1",
      budget: BUDGET,
      bundle_digest: "d".repeat(64),
      context_digest: "f".repeat(64),
      decision: "approved",
      owner_token: OWNER_TOKEN,
      plan_id: PLAN_ID,
      schema_version: 1,
    })).toMatchObject({ decision: "approved", owner_token: OWNER_TOKEN });
    expect(agentRejectRequestSchema.parse({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
      reason: "The direction needs revision.",
    })).toMatchObject({ reason: "The direction needs revision." });
    expect(agentDocumentRemoveRequestSchema.parse({ document_id: "doc-one" }))
      .toEqual({ document_id: "doc-one" });
    expect(agentCurrentSessionValueSchema.parse({
      activity: {
        record_status: "available",
        snapshot: activitySnapshot,
      },
      availability: {
        available: true,
        capability_defaults: { text: EXACT_TEXT_SELECTION },
        capability_catalog: CAPABILITY_CATALOG,
        planning_default: EXACT_TEXT_SELECTION,
      },
      session: sessionView,
    })).toMatchObject({
      activity: { snapshot: { last_sequence: 1 } },
      session: { agent_session_id: SESSION_ID },
    });
    expect(agentStatusEventSchema.parse({
      schema_version: 1,
      sequence: 1,
      session: sessionView,
      timestamp: NOW,
    })).toMatchObject({ sequence: 1 });
  });

  it("keeps availability and exported views closed and typed", () => {
    expect(agentAvailabilitySchema.parse({ available: false, reason: "provider_unavailable" }))
      .toEqual({ available: false, reason: "provider_unavailable" });
    expect(() => agentAvailabilitySchema.parse({
      api_key: "secret",
      available: true,
      capability_defaults: {},
      capability_catalog: CAPABILITY_CATALOG,
    })).toThrow();
    expect(() => agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: {},
      capability_catalog: [{ ...CAPABILITY_CATALOG[0], local_path: "/tmp/model" }],
    })).toThrow();
    expect(agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: {},
      capability_catalog: [{
        ...CAPABILITY_CATALOG[0],
        profile_id: "provider_profile_01j00000000000000000000001",
      }],
    })).toMatchObject({ available: true, capability_defaults: {} });
    expect(() => agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: {},
      capability_catalog: CAPABILITY_CATALOG,
      planning_default: { ...EXACT_TEXT_SELECTION, model_id: "another-model" },
    })).toThrow(/catalog|model/i);
    expect(agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: {},
      capability_catalog: CAPABILITY_CATALOG,
    })).not.toHaveProperty("planning_default");
    const workflowSelection = {
      model_id: "video-model",
      profile_id: PROFILE_ID,
      provider_id: "reviewed-provider",
      workflow_id: "cinematic-video",
    } as const;
    const catalogWithWorkflow = [...CAPABILITY_CATALOG, {
      alias: "Production",
      capabilities: ["video"],
      model_display_name: "Video model",
      model_id: "video-model",
      profile_id: PROFILE_ID,
      provider_display_name: "Reviewed provider",
      provider_id: "reviewed-provider",
      workflow: { display_name: "Cinematic", workflow_id: "cinematic-video" },
    }] as const;
    expect(agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: { video: workflowSelection },
      capability_catalog: catalogWithWorkflow,
    })).toMatchObject({ capability_defaults: { video: workflowSelection } });
    expect(() => agentAvailabilitySchema.parse({
      available: true,
      capability_defaults: {
        video: { ...workflowSelection, workflow_id: "stale-workflow" },
      },
      capability_catalog: catalogWithWorkflow,
    })).toThrow(/catalog|video/i);
    expectTypeOf<Extract<
      AgentAvailabilityV1,
      { readonly available: true }
    >["planning_default"]>().toEqualTypeOf<{
      model_id: string;
      profile_id: string;
      provider_id: string;
      workflow_id?: string | undefined;
    } | undefined>();
    expectTypeOf<Extract<AgentAvailabilityV1, { readonly available: false }>>()
      .toMatchTypeOf<{ readonly available: false; readonly reason: string }>();
    expectTypeOf<AgentSessionViewV1>().toMatchTypeOf<{ readonly agent_session_id: string }>();
  });
});
