import type { AgentActivitySnapshotV1 } from "@onepix/agent-contracts";
import {
  agentActivitySnapshotViewSchema,
  type AgentActivitySnapshotViewV1,
  type AgentActivityStatusEventV1,
  type AgentSessionViewV1,
} from "@onepix/contracts/agent";

type SnapshotActivity = AgentActivitySnapshotV1["activities"][number];

export const MAX_AGENT_CONVERSATION_TURNS = 64;

export interface AgentConversationTurn {
  readonly activity?: AgentActivitySnapshotViewV1;
  readonly errorCode?: string;
  readonly goal: string;
  readonly key: string;
  readonly session?: AgentSessionViewV1;
  readonly sentAt?: string;
  readonly replyFinishedAt?: string;
}

export function appendAgentTurn(
  turns: readonly AgentConversationTurn[],
  key: string,
  goal: string,
  timestamp = new Date().toISOString(),
): readonly AgentConversationTurn[] {
  return Object.freeze([
    ...turns,
    Object.freeze({ goal, key, sentAt: timestamp }),
  ].slice(-MAX_AGENT_CONVERSATION_TURNS));
}

export function attachAgentSession(
  turns: readonly AgentConversationTurn[],
  session: AgentSessionViewV1,
): readonly AgentConversationTurn[] {
  const pendingIndex = findLastIndex(turns, (turn) =>
    isPendingTurn(turn) && (session.goal === undefined || turn.goal === session.goal)
  );
  const matchingIndex = findLastIndex(turns, (turn) =>
    turn.session?.agent_session_id === session.agent_session_id
  );
  const revisedGoalTargetsPending = pendingIndex >= 0 && (
    matchingIndex < 0 || turns[matchingIndex]?.goal !== session.goal
  );
  const targetIndex = revisedGoalTargetsPending ? pendingIndex : matchingIndex;
  if (targetIndex < 0) return restoreAgentSessionTurn(turns, session);
  const current = turns[targetIndex]!;
  if (
    current.session?.agent_session_id === session.agent_session_id &&
    current.session.revision > session.revision
  ) {
    return turns;
  }
  return replaceTurn(turns, targetIndex, Object.freeze({
    ...(current.activity === undefined ? {} : { activity: current.activity }),
    goal: current.goal,
    key: current.key,
    session,
    ...(current.sentAt === undefined ? {} : { sentAt: current.sentAt }),
    ...replyCompletion(current, session),
  }));
}

export function attachAgentActivity(
  turns: readonly AgentConversationTurn[],
  activity: AgentActivitySnapshotViewV1,
): readonly AgentConversationTurn[] {
  const sessionId = activitySessionId(activity);
  const targetIndex = findLastIndex(turns, (turn) =>
    turn.session?.agent_session_id === sessionId
  );
  if (targetIndex < 0) return turns;
  const current = turns[targetIndex]!;
  const merged = mergeAgentActivitySnapshot(current.activity, activity);
  if (merged === current.activity) return turns;
  return replaceTurn(turns, targetIndex, Object.freeze({
    ...current,
    activity: merged,
  }));
}

export function mergeAgentActivitySnapshot(
  current: AgentActivitySnapshotViewV1 | undefined,
  incoming: AgentActivitySnapshotViewV1 | AgentActivityStatusEventV1,
): AgentActivitySnapshotViewV1 {
  const incomingSessionId = "event" in incoming
    ? incoming.event.agent_session_id
    : activitySessionId(incoming);
  if (current !== undefined && activitySessionId(current) !== incomingSessionId) {
    return current;
  }
  if (!("event" in incoming)) {
    if (incoming.record_status === "missing") return current ?? incoming;
    if (incoming.record_status !== "available") return incoming;
    if (current?.record_status !== "available") return incoming;
    return availableActivitySnapshot(incomingSessionId, [
      ...current.snapshot.activities,
      ...incoming.snapshot.activities,
    ]);
  }
  const snapshot = current?.record_status === "available" ? current.snapshot : undefined;
  if (
    current !== undefined &&
    current.record_status === "available" &&
    incoming.event.sequence <= current.snapshot.last_sequence
  ) {
    return current;
  }
  const previous = snapshot?.activities.find(({ activity_id: id }) =>
    id === incoming.event.activity_id
  );
  if (
    previous !== undefined &&
    previous.status !== "running" &&
    incoming.event.status === "running"
  ) {
    return current ?? unavailableActivity(incomingSessionId);
  }
  return availableActivitySnapshot(incomingSessionId, [
    ...(snapshot?.activities ?? []),
    incoming.event,
  ]);
}

function availableActivitySnapshot(
  agentSessionId: string,
  candidates: readonly SnapshotActivity[],
): AgentActivitySnapshotViewV1 {
  const byId = new Map<string, SnapshotActivity>();
  for (const candidate of candidates) {
    const current = byId.get(candidate.activity_id);
    if (
      current === undefined ||
      (
        current.status === "running"
          ? candidate.status !== "running" || candidate.sequence > current.sequence
          : candidate.status !== "running" && candidate.sequence > current.sequence
      )
    ) {
      byId.set(candidate.activity_id, candidate);
    }
  }
  const activities = [...byId.values()]
    .sort((left, right) => left.sequence - right.sequence)
    .slice(-32);
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities,
      agent_session_id: agentSessionId,
      last_sequence: activities.at(-1)?.sequence ?? 0,
      schema_version: 1,
    },
  });
}

export function failLatestPendingAgentTurn(
  turns: readonly AgentConversationTurn[],
  errorCode: string,
): readonly AgentConversationTurn[] {
  const targetIndex = findLastIndex(turns, (turn) =>
    turn.session === undefined && turn.errorCode === undefined
  );
  if (targetIndex < 0) return turns;
  const current = turns[targetIndex]!;
  return replaceTurn(turns, targetIndex, Object.freeze({
    errorCode: safeErrorCode(errorCode),
    goal: current.goal,
    key: current.key,
    ...(current.sentAt === undefined ? {} : { sentAt: current.sentAt }),
    replyFinishedAt: new Date().toISOString(),
  }));
}

export function restoreAgentSessionTurn(
  turns: readonly AgentConversationTurn[],
  session: AgentSessionViewV1,
): readonly AgentConversationTurn[] {
  if (session.goal === undefined) return turns;
  const pendingIndex = findLastIndex(turns, (turn) =>
    isPendingTurn(turn) && turn.goal === session.goal
  );
  const matchingIndex = findLastIndex(turns, (turn) =>
    turn.session?.agent_session_id === session.agent_session_id
  );
  if (pendingIndex >= 0 || matchingIndex >= 0) return attachAgentSession(turns, session);
  return Object.freeze([
    ...turns,
    Object.freeze({
      goal: session.goal,
      key: `session:${session.agent_session_id}`,
      session,
      ...replyCompletion(undefined, session),
    }),
  ].slice(-MAX_AGENT_CONVERSATION_TURNS));
}

function sessionPlanningFinishedAt(session: AgentSessionViewV1 | undefined): string | undefined {
  if (session?.status === "awaiting_approval") return session.updated_at;
  return session !== undefined && session.plan === undefined &&
    ["failed", "cancelled", "interrupted"].includes(session.status)
    ? session.updated_at : undefined;
}

function replyCompletion(turn: AgentConversationTurn | undefined, session: AgentSessionViewV1) {
  const replyFinishedAt = turn?.replyFinishedAt ?? sessionPlanningFinishedAt(session);
  return replyFinishedAt === undefined ? {} : { replyFinishedAt };
}

/** Only a real send time can start this goal's clock; a recovered session may span older goals. */
export function agentTurnTiming(turn: AgentConversationTurn, now: number): { readonly durationMs?: number; readonly live: boolean } {
  const start = Date.parse(turn.sentAt ?? "");
  if (!Number.isFinite(start)) return { live: false };
  const active = turn.errorCode === undefined && (turn.session === undefined ||
    ["idle", "assembling", "planning"].includes(turn.session.status));
  const validationEnd = !active && turn.activity?.record_status === "available"
    ? turn.activity.snapshot.activities.filter(activity => activity.kind === "plan_validation" && activity.status === "completed")
      .map(activity => Date.parse(activity.timestamp)).filter(Number.isFinite).sort((a, b) => b - a)[0]
    : undefined;
  const savedEnd = Date.parse(turn.replyFinishedAt ?? sessionPlanningFinishedAt(turn.session) ?? "");
  const end = Number.isFinite(savedEnd) ? savedEnd : validationEnd;
  if (end !== undefined && end >= start) return { durationMs: end - start, live: false };
  return active && Number.isFinite(now) ? { durationMs: Math.max(0, now - start), live: true } : { live: false };
}

function isPendingTurn(turn: AgentConversationTurn): boolean {
  return turn.session === undefined && turn.errorCode === undefined;
}

function activitySessionId(activity: AgentActivitySnapshotViewV1): string {
  return activity.record_status === "available"
    ? activity.snapshot.agent_session_id
    : activity.agent_session_id;
}

function unavailableActivity(agentSessionId: string): AgentActivitySnapshotViewV1 {
  return agentActivitySnapshotViewSchema.parse({
    agent_session_id: agentSessionId,
    record_status: "unavailable",
  });
}

function findLastIndex(
  turns: readonly AgentConversationTurn[],
  predicate: (turn: AgentConversationTurn) => boolean,
): number {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (predicate(turns[index]!)) return index;
  }
  return -1;
}

function replaceTurn(
  turns: readonly AgentConversationTurn[],
  index: number,
  turn: AgentConversationTurn,
): readonly AgentConversationTurn[] {
  return Object.freeze(turns.map((current, currentIndex) =>
    currentIndex === index ? turn : current
  ));
}

function safeErrorCode(value: string): string {
  return value.length > 0 && value.length <= 64 ? value : "unavailable";
}
