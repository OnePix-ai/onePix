import {
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentSessionSchema,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import { describe, expect, it } from "vitest";

import {
  recoverAgentSession,
  recoverAgentSessions,
} from "../../src/utility/agent/recovery.js";

const NOW = "2026-08-05T09:00:00.000Z";
const RECOVERY_NOW = "2026-08-05T09:01:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const BUDGET = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 1,
} as const;
const GOAL = agentGoalRequestSchema.parse({
  budget: BUDGET,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Create a deterministic fixture video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});

function session(status: "assembling" | "planning" | "starting" | "awaiting_approval") {
  const bundle = agentPlanBundleSchema.parse({
    agent_session_id: SESSION_ID,
    bundle_digest: "b".repeat(64),
    citations: [],
    context_digest: "c".repeat(64),
    execution_request: { input: {}, kind: "standard" },
    model_digest: "d".repeat(64),
    plan: {
      approval_points: [],
      budget: BUDGET,
      capability_requirements: [],
      constraints: {},
      estimates: { approval_points: 0, cost_microunits: 0, time_ms: 1, tool_calls: 1 },
      max_steps: 1,
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 1,
      steps: [{
        description: "Render the approved request.",
        id: "render",
        stage: "finalize",
        tools: [{ id: "media.render", version: "1.0.0" }],
        version: "1.0.0",
      }],
      target_artifacts: [{
        kind: "video",
        path: `agent/${SESSION_ID}/output.mp4`,
      }],
    },
    plan_id: `pln_${"e".repeat(32)}`,
    prompt_digest: "f".repeat(64),
    registry_digest: "1".repeat(64),
    schema_version: 1,
    skill: { id: "script-to-video", version: "1.0.0" },
    skill_set_digest: "2".repeat(64),
    status: "awaiting_approval",
  });
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    ...(status === "starting" || status === "awaiting_approval" ? { bundle } : {}),
    created_at: NOW,
    goal_request: GOAL,
    revision: 2,
    schema_version: 1,
    status,
    updated_at: NOW,
  });
}

describe("Agent session recovery", () => {
  it.each(["assembling", "planning", "starting"] as const)(
    "recovers %s as retryable interrupted state",
    async (status) => {
      const saves: AgentSessionV1[] = [];
      const result = await recoverAgentSession(session(status), {
        now: () => RECOVERY_NOW,
        async revalidate() {},
        async save(next) { saves.push(next); return true; },
      });

      expect(result).toMatchObject({ retryable: true, status: "interrupted" });
      expect(result.session).toMatchObject({ interrupted_from: status, status: "interrupted" });
      expect(saves).toHaveLength(1);
    },
  );

  it("keeps a surviving approval only after revalidation", async () => {
    let revalidated = 0;
    const current = session("awaiting_approval");
    const result = await recoverAgentSession(current, {
      now: () => RECOVERY_NOW,
      async revalidate(candidate) {
        revalidated += 1;
        expect(candidate.agent_session_id).toBe(SESSION_ID);
      },
      async save() { throw new Error("must not save unchanged approval"); },
    });

    expect(revalidated).toBe(1);
    expect(result).toEqual({ retryable: false, session: current, status: "awaiting_approval" });
  });

  it("persists an invalid surviving approval as a safe non-retryable recovery failure", async () => {
    const records = [session("awaiting_approval"), session("planning")];
    const saves: AgentSessionV1[] = [];
    const secret = "stale catalog leaked sk-secret-value";
    const results = await recoverAgentSessions(records, {
      now: () => RECOVERY_NOW,
      async revalidate() { throw new Error(secret); },
      async save(next) { saves.push(next); return true; },
    });

    expect(results[0]).toMatchObject({
      retryable: false,
      session: {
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
      },
      status: "failed",
    });
    expect(results[1]).toMatchObject({ retryable: true, status: "interrupted" });
    expect(saves.map((saved) => saved.status)).toEqual(["failed", "interrupted"]);
    expect(JSON.stringify({ results, saves })).not.toContain(secret);
  });
});
