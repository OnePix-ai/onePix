import { it, expect } from "vitest";
import { researchConversation } from "../src/internal/utility/agent/research-driver.js";
import type { PlanningResearchTurnV1, PlanningWorkerDecisionV1, PlanningResearchResultV1 } from "@onepix/agent-contracts";

it("isolates research and admits no write tool or ambient command", async () => {
  const seen: unknown[] = [];
  const turn = { goal: "Check the park reference", turn: 1, allowed_commands: [{ id: "web.search", version: "1.0.0" }] } as PlanningResearchTurnV1;
  const decision = { type: "command", request: { command: { id: "workspace.write", version: "1.0.0" } } } as PlanningWorkerDecisionV1;
  async function* steps(): AsyncGenerator<PlanningResearchTurnV1, PlanningResearchResultV1, PlanningWorkerDecisionV1> {
    seen.push(yield turn);
    throw Error("unreachable");
  }
  await expect(researchConversation(steps(), { decide: async () => decision }, new AbortController().signal)).rejects.toThrow("research_command_denied");
  expect(seen).toHaveLength(0);
});
