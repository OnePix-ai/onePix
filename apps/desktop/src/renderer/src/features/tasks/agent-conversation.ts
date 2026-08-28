import {
  agentActivitySnapshotViewSchema,
  type AgentActivitySnapshotViewV1,
  type AgentActivityStatusEventV1,
  type AgentSessionViewV1,
} from "@onepix/contracts";

export const MAX_AGENT_CONVERSATION_TURNS = 64;

export interface AgentConversationTurn {
  readonly activity?: AgentActivitySnapshotViewV1;
  readonly errorCode?: string;
  readonly goal: string;
  readonly key: string;
  readonly session?: AgentSessionViewV1;
}

export function appendAgentTurn(
  turns: readonly AgentConversationTurn[],
  key: string,
  goal: string,
): readonly AgentConversationTurn[] {
  return Object.freeze([
    ...turns,
    Object.freeze({ goal, key }),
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
    if (
      current?.record_status === "available" &&
      incoming.record_status === "available" &&
      incoming.snapshot.last_sequence <= current.snapshot.last_sequence
    ) {
      return current;
    }
    return incoming;
  }
  if (current?.record_status === "unavailable") return current;
  const snapshot = current?.snapshot;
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
  const activities = [
    ...(snapshot?.activities.filter(({ activity_id: id }) =>
      id !== incoming.event.activity_id
    ) ?? []),
    incoming.event,
  ].sort((left, right) => left.sequence - right.sequence);
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities,
      agent_session_id: incomingSessionId,
      last_sequence: incoming.event.sequence,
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
    }),
  ].slice(-MAX_AGENT_CONVERSATION_TURNS));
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
