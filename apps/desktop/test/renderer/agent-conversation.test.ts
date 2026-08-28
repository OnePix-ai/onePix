import { agentSessionViewSchema, type AgentSessionViewV1 } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  appendAgentTurn,
  attachAgentSession,
  failLatestPendingAgentTurn,
  restoreAgentSessionTurn,
} from "../../src/renderer/src/features/tasks/agent-conversation.js";

const NOW = "2026-08-27T09:00:00.000Z";
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;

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

describe("Agent conversation turns", () => {
  it("appends the exact goal and attaches the first session to the newest pending turn", () => {
    const first = appendAgentTurn([], "turn-1", "  First goal  ");
    const pending = appendAgentTurn(first, "turn-2", "Second goal");
    const session = planningSession("c", "Second goal");

    expect(first).toEqual([{ goal: "  First goal  ", key: "turn-1" }]);
    expect(attachAgentSession(pending, session)).toEqual([
      { goal: "  First goal  ", key: "turn-1" },
      { goal: "Second goal", key: "turn-2", session },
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
      { goal: "First goal", key: "turn-1", session: firstSession },
      { goal: "Revised goal", key: "turn-2", session: revisedSession },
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
      { goal: previous.goal, key: "turn-1", session: previousUpdate },
      { goal: previous.goal, key: "turn-2" },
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
      { errorCode: "invalid_request", goal: "Second", key: "turn-2" },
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
});
