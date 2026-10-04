import {
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentSessionSchema,
} from "@onepix/agent-contracts";
import { reduceAgentSession } from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

const timestamp = "2026-08-05T08:00:00.000Z";
const sessionId = `agt_${"4".repeat(32)}`;
const targetArtifact = {
  kind: "video",
  path: "agent/agt_44444444444444444444444444444444/output.mp4",
} as const;
const budget = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 1_000,
  max_tool_calls: 1,
} as const;
const goal = agentGoalRequestSchema.parse({
  budget,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Create one deterministic fixture video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});
const plan = {
  approval_points: [],
  budget,
  capability_requirements: [],
  constraints: {},
  estimates: { approval_points: 0, cost_microunits: 0, time_ms: 100, tool_calls: 1 },
  max_steps: 1,
  pipeline: { id: "standard", version: "1.0.0" },
  schema_version: 1,
  steps: [{
    description: "Prepare the deterministic request.",
    id: "prepare-request",
    stage: "generate_content",
    tools: [{ id: "content.generate", version: "1.0.0" }],
    version: "1.0.0",
  }],
  target_artifacts: [targetArtifact],
} as const;
const bundle = agentPlanBundleSchema.parse({
  agent_session_id: sessionId,
  bundle_digest: "b".repeat(64),
  citations: [],
  context_digest: "c".repeat(64),
  execution_request: { input: {}, kind: "standard" },
  model_digest: "d".repeat(64),
  plan,
  plan_id: `pln_${"5".repeat(32)}`,
  prompt_digest: "e".repeat(64),
  registry_digest: "f".repeat(64),
  schema_version: 1,
  skill: { id: "script-to-video", version: "1.0.0" },
  skill_set_digest: "a".repeat(64),
  status: "awaiting_approval",
});

function idleSession() {
  return agentSessionSchema.parse({
    agent_session_id: sessionId,
    created_at: timestamp,
    goal_request: goal,
    revision: 0,
    schema_version: 1,
    status: "idle",
    updated_at: timestamp,
  });
}

describe("Agent planning session state machine", () => {
  test("accepts the only legal plan-review-start transition chain", () => {
    const assembling = reduceAgentSession(idleSession(), { timestamp, type: "assembly.started" });
    const planning = reduceAgentSession(assembling, { timestamp, type: "planning.started" });
    const awaiting = reduceAgentSession(planning, { bundle, timestamp, type: "planning.completed" });
    const starting = reduceAgentSession(awaiting, {
      approval_id: "approval-session-machine",
      timestamp,
      type: "execution.starting",
    });
    const started = reduceAgentSession(starting, {
      pipeline_task_id: "task_started",
      timestamp,
      type: "execution.started",
    });

    expect([assembling.status, planning.status, awaiting.status, starting.status, started.status]).toEqual([
      "assembling", "planning", "awaiting_approval", "starting", "started",
    ]);
    expect(started.revision).toBe(5);
    expect(started.pipeline_task_id).toBe("task_started");
    expect(started.bundle).toEqual(bundle);
    expect(started.approval_id).toBe("approval-session-machine");

    expect(reduceAgentSession(starting, {
      timestamp,
      type: "session.cancelled",
    })).toMatchObject({
      approval_id: "approval-session-machine",
      status: "cancelled",
    });
    expect(reduceAgentSession(starting, {
      error: { code: "provider_error", retryable: false },
      timestamp,
      type: "session.failed",
    })).toMatchObject({
      approval_id: "approval-session-machine",
      status: "failed",
    });
    expect(reduceAgentSession(starting, {
      interrupted_from: "starting",
      timestamp,
      type: "session.interrupted",
    })).toMatchObject({
      approval_id: "approval-session-machine",
      status: "interrupted",
    });
  });

  test("supports reject, stale, failure, interruption, and cancellation without terminal regression", () => {
    const assembling = reduceAgentSession(idleSession(), { timestamp, type: "assembly.started" });
    const planning = reduceAgentSession(assembling, { timestamp, type: "planning.started" });
    const awaiting = reduceAgentSession(planning, { bundle, timestamp, type: "planning.completed" });

    expect(reduceAgentSession(awaiting, { timestamp, type: "session.rejected" }).status).toBe("rejected");
    expect(reduceAgentSession(awaiting, { timestamp, type: "session.stale" }).status).toBe("stale");
    expect(reduceAgentSession(planning, { timestamp, type: "session.cancelled" }).status).toBe("cancelled");
    expect(reduceAgentSession(planning, {
      error: { code: "provider_error", retryable: true },
      timestamp,
      type: "session.failed",
    }).status).toBe("failed");
    expect(reduceAgentSession(planning, {
      interrupted_from: "planning",
      timestamp,
      type: "session.interrupted",
    })).toMatchObject({ interrupted_from: "planning", status: "interrupted" });

    const started = reduceAgentSession(
      reduceAgentSession(awaiting, {
        approval_id: "approval-session-machine",
        timestamp,
        type: "execution.starting",
      }),
      { pipeline_task_id: "task_started", timestamp, type: "execution.started" },
    );
    expect(() => reduceAgentSession(started, { timestamp, type: "planning.started" })).toThrow(/terminal/i);
    expect(() => reduceAgentSession(idleSession(), {
      approval_id: "approval-session-machine",
      timestamp,
      type: "execution.starting",
    })).toThrow(/transition/i);
  });

  test("allows a reviewed bundle to fail recovery without replacing replay stale semantics", () => {
    const assembling = reduceAgentSession(idleSession(), { timestamp, type: "assembly.started" });
    const planning = reduceAgentSession(assembling, { timestamp, type: "planning.started" });
    const awaiting = reduceAgentSession(planning, { bundle, timestamp, type: "planning.completed" });
    const recoveryFailure = reduceAgentSession(awaiting, {
      error: {
        code: "stale_context",
        diagnostic: {
          reason: "stale_context",
          schema_version: 1,
          stage: "session_recovery",
        },
        retryable: false,
      },
      timestamp,
      type: "session.failed",
    });

    expect(recoveryFailure).toMatchObject({
      bundle,
      error: {
        code: "stale_context",
        diagnostic: {
          reason: "stale_context",
          schema_version: 1,
          stage: "session_recovery",
        },
        retryable: false,
      },
      status: "failed",
    });
    expect(reduceAgentSession(awaiting, {
      timestamp,
      type: "session.stale",
    })).toMatchObject({ bundle, status: "stale" });
  });
});
