import {
  agentActivitySnapshotViewSchema,
  agentActivityStatusEventSchema,
  agentSessionViewSchema,
  type AgentActivitySnapshotViewV1,
  type AgentActivityStatusEventV1,
  type AgentSessionViewV1,
} from "@onepix/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appendAgentTurn,
  attachAgentActivity,
  attachAgentSession,
  failLatestPendingAgentTurn,
  mergeAgentActivitySnapshot,
  restoreAgentSessionTurn,
  agentTurnTiming,
} from "../../src/renderer/src/features/tasks/agent-conversation.js";

const NOW = "2026-08-27T09:00:00.000Z";
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

function planningSession(
  suffix: string,
  goal: string,
  revision = 1,
): AgentSessionViewV1 {
  return agentSessionViewSchema.parse({
    agent_session_id: `agt_${suffix.repeat(32).slice(0, 32)}`,
    created_at: NOW,
    goal,
    owner_token: OWNER_TOKEN,
    revision,
    schema_version: 1,
    status: "planning",
    updated_at: NOW,
  });
}

function activityEvent(
  sessionId: string,
  sequence: number,
  status: "completed" | "running" = "running",
): AgentActivityStatusEventV1 {
  return agentActivityStatusEventSchema.parse({
    event: {
      activity_id: "activity_knowledge_retrieval",
      agent_session_id: sessionId,
      ...(status === "completed" ? { detail: { retrieved_count: 0, retained_count: 0, cited_count: 0, citations: [] } } : {}),
      kind: "knowledge_retrieval",
      schema_version: 1,
      sequence,
      status,
      timestamp: NOW,
    },
    schema_version: 1,
  });
}

function availableActivity(
  sessionId: string,
  ...events: readonly AgentActivityStatusEventV1[]
): AgentActivitySnapshotViewV1 {
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities: events.map(({ event }) => event),
      agent_session_id: sessionId,
      last_sequence: events.at(-1)?.event.sequence ?? 0,
      schema_version: 1,
    },
  });
}

describe("Agent conversation turns", () => {
  it("records the actual local send time and preserves it when session and activity arrive", () => {
    const pending = appendAgentTurn([], "local", "Create a film");
    expect(pending[0]?.sentAt).toBe(NOW);
    const session = planningSession("a", "Create a film");
    const attached = attachAgentActivity(attachAgentSession(pending, session), availableActivity(session.agent_session_id, activityEvent(session.agent_session_id, 1)));
    expect(attached[0]?.sentAt).toBe(NOW);
    expect(restoreAgentSessionTurn([], session)[0]?.sentAt).toBeUndefined();
  });

  it("freezes a local failure duration while retaining its original sent time", () => {
    const pending = appendAgentTurn([], "local", "Create a film");
    vi.setSystemTime("2026-08-27T09:00:04.000Z");
    const failed = failLatestPendingAgentTurn(pending, "provider_error");
    expect(failed[0]?.sentAt).toBe(NOW);
    expect(agentTurnTiming(failed[0]!, Date.parse("2026-08-27T09:10:00.000Z"))).toEqual({ durationMs: 4000, live: false });
  });

  it("freezes planning time before approval waiting and uses each revised goal's real send time", () => {
    const session = planningSession("a", "First");
    const ready = { ...session, status: "awaiting_approval" as const, revision: 2, updated_at: "2026-08-27T09:00:05.000Z" };
    const awaiting = attachAgentSession(appendAgentTurn([], "first", "First"), ready);
    const started = attachAgentSession(awaiting, { ...ready, status: "started", revision: 3, updated_at: "2026-08-27T09:10:00.000Z" });
    expect(agentTurnTiming(started[0]!, Date.parse("2026-08-27T10:00:00.000Z"))).toEqual({ durationMs: 5000, live: false });
    const pending = appendAgentTurn(started, "revision", "Revised", "2026-08-27T09:15:00.000Z");
    const revised = attachAgentSession(pending, { ...session, goal: "Revised", revision: 4 });
    expect(agentTurnTiming(revised[1]!, Date.parse("2026-08-27T09:15:03.000Z"))).toEqual({ durationMs: 3000, live: true });
    expect(agentTurnTiming(revised[0]!, Date.parse("2026-08-27T09:15:03.000Z"))).toEqual({ durationMs: 5000, live: false });
  });

  it("does not infer historical user send time or count approval waiting as reply duration", () => {
    const recovered = restoreAgentSessionTurn([], { ...planningSession("a", "Recovered"), status: "started", updated_at: "2026-08-27T10:00:00.000Z" });
    expect(recovered[0]?.sentAt).toBeUndefined();
    expect(agentTurnTiming(recovered[0]!, Date.parse("2026-08-27T10:00:00.000Z"))).toEqual({ live: false });
  });

  it("does not time a recovered active revised goal from the old session creation clock", () => {
    const recovered = restoreAgentSessionTurn([], { ...planningSession("a", "Revised goal", 5), updated_at: "2026-08-27T10:00:00.000Z" });
    expect(recovered[0]?.sentAt).toBeUndefined();
    expect(agentTurnTiming(recovered[0]!, Date.parse("2026-08-27T10:00:00.000Z"))).toEqual({ live: false });
  });
  it("appends the exact goal and attaches the first session to the newest pending turn", () => {
    const first = appendAgentTurn([], "turn-1", "  First goal  ");
    const pending = appendAgentTurn(first, "turn-2", "Second goal");
    const session = planningSession("c", "Second goal");

    expect(first).toEqual([{ goal: "  First goal  ", key: "turn-1", sentAt: NOW }]);
    expect(attachAgentSession(pending, session)).toEqual([
      { goal: "  First goal  ", key: "turn-1", sentAt: NOW },
      { goal: "Second goal", key: "turn-2", session, sentAt: NOW },
    ]);
  });

  it("updates a matching session monotonically and never applies an older revision", () => {
    const revisionOne = planningSession("d", "Create a launch video.", 1);
    const revisionTwo = { ...revisionOne, revision: 2 } as AgentSessionViewV1;
    const attached = attachAgentSession(
      appendAgentTurn([], "turn-1", revisionOne.goal!),
      revisionTwo,
    );

    expect(attachAgentSession(attached, revisionOne)[0]?.session?.revision).toBe(2);
  });

  it("attaches a revised session to the newest pending turn without rewriting history", () => {
    const firstSession = planningSession("d", "First goal", 2);
    const revisedSession = {
      ...firstSession,
      goal: "Revised goal",
      revision: 3,
    } as AgentSessionViewV1;
    const firstTurn = attachAgentSession(
      appendAgentTurn([], "turn-1", "First goal"),
      firstSession,
    );
    const withRevision = appendAgentTurn(firstTurn, "turn-2", "Revised goal");

    expect(attachAgentSession(withRevision, revisedSession)).toEqual([
      { goal: "First goal", key: "turn-1", session: firstSession, sentAt: NOW },
      { goal: "Revised goal", key: "turn-2", session: revisedSession, sentAt: NOW },
    ]);
  });

  it("restores one persisted goal per session without duplicating polling updates", () => {
    const session = planningSession("e", "Recovered goal");
    const restored = restoreAgentSessionTurn([], session);

    expect(restored).toEqual([{
      goal: "Recovered goal",
      key: `session:${session.agent_session_id}`,
      session,
    }]);
    expect(restoreAgentSessionTurn(restored, session)).toHaveLength(1);
    expect(restoreAgentSessionTurn([], { ...session, goal: undefined })).toEqual([]);
  });

  it("merges a persisted status event into the newest local pending turn", () => {
    const session = planningSession("f", "Create a launch video.");
    const pending = appendAgentTurn([], "turn-1", "Create a launch video.");

    expect(restoreAgentSessionTurn(pending, session)).toEqual([{
      goal: "Create a launch video.",
      key: "turn-1",
      session,
      sentAt: NOW,
    }]);
  });

  it("keeps a late update on its matching session when a same-goal turn is pending", () => {
    const previous = planningSession("f", "Create a launch video.", 1);
    const previousUpdate = { ...previous, revision: 2 } as AgentSessionViewV1;
    const completed = attachAgentSession(
      appendAgentTurn([], "turn-1", previous.goal!),
      previous,
    );
    const pending = appendAgentTurn(completed, "turn-2", previous.goal!);

    expect(restoreAgentSessionTurn(pending, previousUpdate)).toEqual([
      { goal: previous.goal, key: "turn-1", session: previousUpdate, sentAt: NOW },
      { goal: previous.goal, key: "turn-2", sentAt: NOW },
    ]);
  });

  it("fails only the newest pending turn with a bounded safe code", () => {
    const completed = attachAgentSession(
      appendAgentTurn([], "turn-1", "First"),
      planningSession("f", "First"),
    );
    const pending = appendAgentTurn(completed, "turn-2", "Second");

    expect(failLatestPendingAgentTurn(pending, "invalid_request")).toEqual([
      completed[0],
      { errorCode: "invalid_request", goal: "Second", key: "turn-2", sentAt: NOW, replyFinishedAt: NOW },
    ]);
    expect(failLatestPendingAgentTurn(pending, "x".repeat(65))[1]?.errorCode)
      .toBe("unavailable");
  });

  it("keeps the newest sixty-four turns in their original order", () => {
    let turns = appendAgentTurn([], "turn-0", "Goal 0");
    for (let index = 1; index < 65; index += 1) {
      turns = appendAgentTurn(turns, `turn-${String(index)}`, `Goal ${String(index)}`);
    }

    expect(turns).toHaveLength(64);
    expect(turns[0]).toMatchObject({ key: "turn-1" });
    expect(turns.at(-1)).toMatchObject({ key: "turn-64" });
  });

  it("merges recovered and live activity monotonically without duplicate rows", () => {
    const session = planningSession("a", "Create a launch video.");
    const running = activityEvent(session.agent_session_id, 1);
    const recovered = availableActivity(session.agent_session_id, running);
    const completed = activityEvent(session.agent_session_id, 2, "completed");

    expect(mergeAgentActivitySnapshot(recovered, running)).toBe(recovered);
    expect(mergeAgentActivitySnapshot(recovered, {
      ...running,
      event: { ...running.event, sequence: 0 },
    } as AgentActivityStatusEventV1)).toBe(recovered);

    const merged = mergeAgentActivitySnapshot(recovered, completed);
    expect(merged).toMatchObject({
      record_status: "available",
      snapshot: {
        activities: [{ sequence: 2, status: "completed" }],
        last_sequence: 2,
      },
    });
  });

  it("restores earlier authoritative rows when live activity already reached the same sequence", () => {
    const session = planningSession("a", "Create a launch video.");
    const earlier = {
      ...activityEvent(session.agent_session_id, 4).event,
      activity_id: "activity_skill_resolution",
      detail: { skills: [] },
      kind: "skill_resolution" as const,
    };
    const latest = activityEvent(session.agent_session_id, 5, "completed");
    const liveOnly = availableActivity(session.agent_session_id, latest);
    const authoritative = agentActivitySnapshotViewSchema.parse({
      record_status: "available",
      snapshot: {
        activities: [earlier, latest.event],
        agent_session_id: session.agent_session_id,
        last_sequence: 5,
        schema_version: 1,
      },
    });

    expect(mergeAgentActivitySnapshot(liveOnly, authoritative)).toMatchObject({
      record_status: "available",
      snapshot: {
        activities: [{ sequence: 4 }, { sequence: 5 }],
        last_sequence: 5,
      },
    });
  });

  it("does not let a delayed missing snapshot erase live activity", () => {
    const session = planningSession("a", "Create a launch video.");
    const live = availableActivity(
      session.agent_session_id,
      activityEvent(session.agent_session_id, 1),
    );
    const missing = agentActivitySnapshotViewSchema.parse({
      agent_session_id: session.agent_session_id,
      record_status: "missing",
    });

    expect(mergeAgentActivitySnapshot(live, missing)).toBe(live);
  });

  it("ignores activity from another session and terminal-to-running regressions", () => {
    const first = planningSession("a", "First");
    const second = planningSession("b", "Second");
    const completed = activityEvent(first.agent_session_id, 2, "completed");
    const snapshot = availableActivity(first.agent_session_id, completed);

    expect(mergeAgentActivitySnapshot(
      snapshot,
      activityEvent(second.agent_session_id, 3),
    )).toBe(snapshot);
    expect(mergeAgentActivitySnapshot(
      snapshot,
      activityEvent(first.agent_session_id, 3),
    )).toBe(snapshot);
    const regressedSnapshot = availableActivity(
      first.agent_session_id,
      activityEvent(first.agent_session_id, 3),
    );
    expect(mergeAgentActivitySnapshot(snapshot, regressedSnapshot)).toMatchObject({
      record_status: "available",
      snapshot: { activities: [{ sequence: 2, status: "completed" }] },
    });
  });

  it("attaches activity only to its matching session turn", () => {
    const first = planningSession("a", "First");
    const second = planningSession("b", "Second");
    const turns = attachAgentSession(
      attachAgentSession(
        appendAgentTurn(appendAgentTurn([], "turn-1", "First"), "turn-2", "Second"),
        first,
      ),
      second,
    );
    const snapshot = availableActivity(
      first.agent_session_id,
      activityEvent(first.agent_session_id, 1),
    );

    expect(attachAgentActivity(turns, snapshot)).toEqual([
      { activity: snapshot, goal: "First", key: "turn-1", session: first, sentAt: NOW },
      { goal: "Second", key: "turn-2", session: second, sentAt: NOW },
    ]);
    expect(appendAgentTurn(turns, "turn-3", "Third").at(-1)?.activity).toBeUndefined();
  });
});
