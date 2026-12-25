import type { PlanningWorkerDecisionV1, PlanningResearchResultV1 } from "@onepix/agent-contracts";
import type { ResearchDriver } from "@onepix/agent-execution";
import { runProductionConversation, type ProductionTool } from "@onepix/dsh-integration";

/** A separate context, with only the exact research grants of this planning
 * attempt. Each lookup and evidence item passes the ordinary runner checks. */
export const researchConversation: ResearchDriver = async (steps, decisions, signal) => {
  let turn = await steps.next();
  if (turn.done) return turn.value;
  const initial = turn.value;
  const tools: ProductionTool[] = [];
  let pending: { id: string; name: string; decision: PlanningWorkerDecisionV1 } | undefined;
  const names = new Map<string, string>();
  function bind(name: string, description: string) {
    tools.push({
      name, description, parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute(_, { callId, finish }) {
        if (!pending || pending.id !== callId || pending.name !== name) throw Error("research_command_denied");
        const { decision } = pending;
        pending = undefined;
        turn = await steps.next(decision);
        if (turn.done) {
          finish("complete");
          return { status: "complete" };
        }
        return { status: "verified", observations: turn.value.observations.length, sources: turn.value.sources.length };
      },
    });
  }
  for (const ref of initial.allowed_commands) {
    const name = "source_" + names.size;
    names.set(JSON.stringify([ref.id, ref.version]), name);
    bind(name, ref.id);
  }
  bind("verify_evidence", "Validate evidence against previously admitted sources");
  await runProductionConversation({
    sessionId: crypto.randomUUID(), prompt: initial.goal, model: "research", signal,
    tools, stepLimit: null,
    async complete() {
      if (turn.done || pending) throw Error("research_output_invalid");
      const decision = await decisions.decide(turn.value, { signal });
      if (decision.type === "complete") {
        turn = await steps.next(decision);
        if (!turn.done) throw Error("research_output_invalid");
        return { text: decision.summary || "complete" };
      }
      const name = decision.type === "command"
        ? names.get(JSON.stringify([decision.request.command.id, decision.request.command.version]))
        : "verify_evidence";
      if (!name) throw Error("research_command_denied");
      const id = "step_" + turn.value.turn;
      pending = { id, name, decision };
      return { calls: [{ id, name, arguments: "{}" }] };
    },
  });
  return result(turn);
};

function result(turn: IteratorResult<unknown, PlanningResearchResultV1>) {
  if (!turn.done) throw Error("research_output_invalid");
  return turn.value;
}
