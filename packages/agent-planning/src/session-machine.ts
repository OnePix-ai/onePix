import {
  agentSessionSchema,
  type AgentPlanBundleV1,
  type AgentPublicErrorV1,
  type AgentSessionStatus,
  type AgentSessionV1,
} from "@onepix/agent-contracts";

interface TimedEvent {
  readonly timestamp: string;
}

export type AgentSessionEvent =
  | (TimedEvent & { readonly type: "assembly.started" })
  | (TimedEvent & { readonly type: "planning.started" })
  | (TimedEvent & { readonly type: "planning.refused" })
  | (TimedEvent & { readonly bundle: AgentPlanBundleV1; readonly type: "planning.completed" })
  | (TimedEvent & { readonly type: "session.rejected" })
  | (TimedEvent & { readonly type: "session.stale" })
  | (TimedEvent & { readonly type: "session.cancelled" })
  | (TimedEvent & { readonly error: AgentPublicErrorV1; readonly type: "session.failed" })
  | (TimedEvent & {
      readonly interrupted_from: "assembling" | "planning" | "starting";
      readonly type: "session.interrupted";
    })
  | (TimedEvent & { readonly approval_id: string; readonly type: "execution.starting" })
  | (TimedEvent & { readonly pipeline_task_id: string; readonly type: "execution.started" });

const terminalStatuses = new Set<AgentSessionStatus>([
  "cancelled",
  "failed",
  "interrupted",
  "rejected",
  "stale",
  "started",
]);

function assertStatus(
  session: AgentSessionV1,
  allowed: readonly AgentSessionStatus[],
  event: AgentSessionEvent,
): void {
  if (!allowed.includes(session.status)) {
    const terminal = terminalStatuses.has(session.status) ? "terminal state" : "invalid transition";
    throw new Error(`Agent session ${terminal}: ${session.status} -> ${event.type}`);
  }
}

function nextSession(
  session: AgentSessionV1,
  event: AgentSessionEvent,
  status: AgentSessionStatus,
  additions: Readonly<Record<string, unknown>> = {},
): AgentSessionV1 {
  const raw = {
    agent_session_id: session.agent_session_id,
    ...(session.approval_id === undefined ? {} : { approval_id: session.approval_id }),
    ...(session.bundle === undefined ? {} : { bundle: session.bundle }),
    created_at: session.created_at,
    goal_request: session.goal_request,
    ...(session.planning_admission === undefined ? {} : {planning_admission: session.planning_admission}),
    ...(session.authoritative_goal_digest === undefined ? {} : {authoritative_goal_digest: session.authoritative_goal_digest}),
    revision: session.revision + 1,
    schema_version: 1 as const,
    status,
    updated_at: event.timestamp,
    ...additions,
  };
  return agentSessionSchema.parse(raw);
}

export function reduceAgentSession(
  session: AgentSessionV1,
  event: AgentSessionEvent,
): AgentSessionV1 {
  const current = agentSessionSchema.parse(session);
  switch (event.type) {
    case "planning.refused":
      assertStatus(current, ["idle"], event);
      if (!current.planning_admission || current.authoritative_goal_digest || current.revision !== 0) {
        throw Error("planning_original_session_not_claimable");
      }
      return nextSession(current, event, "failed", {
        error: {
          code: "unavailable",
          diagnostic: { schema_version: 1, stage: "context_assembly", reason: "agent_unavailable" },
          retryable: true,
        },
      });
    case "assembly.started":
      assertStatus(current, ["idle"], event);
      return nextSession(current, event, "assembling");
    case "planning.started":
      assertStatus(current, ["assembling"], event);
      return nextSession(current, event, "planning");
    case "planning.completed":
      assertStatus(current, ["planning"], event);
      if (event.bundle.agent_session_id !== current.agent_session_id) {
        throw new Error("Planning bundle belongs to another Agent session");
      }
      return nextSession(current, event, "awaiting_approval", { bundle: event.bundle });
    case "session.rejected":
      assertStatus(current, ["awaiting_approval"], event);
      return nextSession(current, event, "rejected");
    case "session.stale":
      assertStatus(current, ["awaiting_approval"], event);
      return nextSession(current, event, "stale");
    case "session.cancelled":
      assertStatus(current, ["idle", "assembling", "planning", "awaiting_approval", "starting"], event);
      return nextSession(current, event, "cancelled");
    case "session.failed":
      assertStatus(current, ["assembling", "planning", "awaiting_approval", "starting"], event);
      return nextSession(current, event, "failed", { error: event.error });
    case "session.interrupted":
      assertStatus(current, ["assembling", "planning", "starting"], event);
      if (event.interrupted_from !== current.status) {
        throw new Error("Interrupted state must match the current Agent session state");
      }
      return nextSession(current, event, "interrupted", {
        interrupted_from: event.interrupted_from,
      });
    case "execution.starting":
      assertStatus(current, ["awaiting_approval"], event);
      return nextSession(current, event, "starting", { approval_id: event.approval_id });
    case "execution.started":
      assertStatus(current, ["starting"], event);
      return nextSession(current, event, "started", {
        approval_id: current.approval_id,
        pipeline_task_id: event.pipeline_task_id,
      });
  }
}
