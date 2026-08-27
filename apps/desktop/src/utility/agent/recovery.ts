import {
  agentSessionSchema,
  type AgentSessionStatus,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import { reduceAgentSession } from "@onepix/agent-planning";

export interface AgentRecoveryDependencies {
  now(): string;
  revalidate(session: AgentSessionV1): Promise<void>;
  save(session: AgentSessionV1, expectedRevision: number): Promise<boolean>;
}

export interface AgentRecoveryResult {
  readonly retryable: boolean;
  readonly session: AgentSessionV1;
  readonly status: AgentSessionStatus;
}

const interruptedStatuses = new Set<AgentSessionStatus>([
  "assembling",
  "planning",
  "starting",
]);

export async function recoverAgentSession(
  rawSession: AgentSessionV1,
  dependencies: AgentRecoveryDependencies,
): Promise<AgentRecoveryResult> {
  const session = agentSessionSchema.parse(rawSession);
  if (interruptedStatuses.has(session.status)) {
    const interruptedFrom = session.status as "assembling" | "planning" | "starting";
    const recovered = reduceAgentSession(session, {
      interrupted_from: interruptedFrom,
      timestamp: dependencies.now(),
      type: "session.interrupted",
    });
    await saveRecovered(recovered, session.revision, dependencies);
    return Object.freeze({
      retryable: true,
      session: recovered,
      status: recovered.status,
    });
  }
  if (session.status === "awaiting_approval") {
    try {
      await dependencies.revalidate(session);
      return Object.freeze({
        retryable: false,
        session,
        status: session.status,
      });
    } catch {
      const failed = reduceAgentSession(session, {
        error: {
          code: "stale_context",
          diagnostic: {
            reason: "stale_context",
            schema_version: 1,
            stage: "session_recovery",
          },
          retryable: false,
        },
        timestamp: dependencies.now(),
        type: "session.failed",
      });
      await saveRecovered(failed, session.revision, dependencies);
      return Object.freeze({ retryable: false, session: failed, status: failed.status });
    }
  }
  return Object.freeze({ retryable: false, session, status: session.status });
}

export async function recoverAgentSessions(
  rawSessions: readonly AgentSessionV1[],
  dependencies: AgentRecoveryDependencies,
): Promise<readonly AgentRecoveryResult[]> {
  const sessions = rawSessions.map((session) => agentSessionSchema.parse(session));
  const results: AgentRecoveryResult[] = [];
  for (const session of sessions) {
    results.push(await recoverAgentSession(session, dependencies));
  }
  return Object.freeze(results);
}

async function saveRecovered(
  session: AgentSessionV1,
  expectedRevision: number,
  dependencies: AgentRecoveryDependencies,
): Promise<void> {
  if (!await dependencies.save(session, expectedRevision)) {
    throw new Error("agent_recovery_conflict");
  }
}
