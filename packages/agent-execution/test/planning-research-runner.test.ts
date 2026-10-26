import { describe, expect, it } from "vitest";
import { z } from "zod";

import type {
  PlanningResearchTurnV1,
  PlanningWorkerDecisionV1,
} from "@onepix/agent-contracts";
import {
  AgentCommandRegistry,
  createWebSearchCommandDefinition,
  ManagedPlanningResearchRunner,
  type AgentCommandDefinition,
  type PlanningResearchDecisionPort,
} from "../src/index.js";

const taskId = `agtask_${"b".repeat(32)}`;
const commandId = `cmd_${"a".repeat(32)}`;

class DecisionSequence implements PlanningResearchDecisionPort {
  readonly turns: PlanningResearchTurnV1[] = [];

  constructor(private readonly decisions: readonly PlanningWorkerDecisionV1[]) {}

  async decide(turn: PlanningResearchTurnV1): Promise<PlanningWorkerDecisionV1> {
    this.turns.push(turn);
    const decision = this.decisions[this.turns.length - 1];
    if (decision === undefined) throw new Error("Decision sequence exhausted");
    return decision;
  }
}

function request() {
  return {
    approval: {
      approval_id: "approval-research",
      approved_commands: [{ id: "test.lookup", version: "1.0.0" }],
      budget: {
        max_approval_points: 2,
        max_cost_microunits: 10_000,
        max_time_ms: 60_000,
        max_tool_calls: 4,
      },
      bundle_digest: "f".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    },
    goal: "Research one current fact.",
    max_model_turns: 4,
    required_artifact_kinds: ["research-dossier"],
    run_id: `run_${"e".repeat(32)}`,
    schema_version: 1 as const,
    task: {
      allocated_write_paths: [],
      allowed_commands: [{ id: "test.lookup", version: "1.0.0" }],
      depends_on: [],
      goal: "Collect evidence.",
      id: taskId,
      max_retries: 0,
      max_turns: 4,
      required_artifact_kinds: ["research-dossier"],
      skill: { id: "web-research", version: "1.0.0" },
      worker_role: "web-research-worker",
    },
  };
}

describe("ManagedPlanningResearchRunner", () => {
  it("executes an admitted command and returns its observation to the next turn", async () => {
    const decisions = new DecisionSequence([
      {
        request: {
          command: { id: "test.lookup", version: "1.0.0" },
          command_id: commandId,
          input: { query: "current fact" },
          schema_version: 1,
          task_id: taskId,
        },
        schema_version: 1,
        type: "command",
      },
      {
        artifact: {
          artifact_id: "research.main",
          content: { claims: [{ text: "Verified fact" }] },
          digest: "c".repeat(64),
          kind: "research-dossier",
          source_ids: [],
        },
        schema_version: 1,
        type: "artifact",
      },
      {
        artifact_ids: ["research.main"],
        schema_version: 1,
        summary: "Research complete.",
        type: "complete",
      },
    ]);
    const lookupInputSchema = z.object({ query: z.string() }).strict();
    const lookupOutputSchema = z.object({ result: z.string() }).strict();
    const lookupCommand: AgentCommandDefinition<
      z.infer<typeof lookupInputSchema>,
      z.infer<typeof lookupOutputSchema>
    > = {
      approval: "always",
      description: "Look up one test fact.",
      async execute(input) {
        return { result: `found:${input.query}` };
      },
      id: "test.lookup",
      idempotency: "safe",
      inputSchema: lookupInputSchema,
      outputSchema: lookupOutputSchema,
      sideEffect: "external-cost",
      version: "1.0.0",
    };
    const commands = new AgentCommandRegistry([lookupCommand]);
    const runner = new ManagedPlanningResearchRunner({
      artifacts: { async verify() { return true; } },
      commands,
      decisions,
    });

    await expect(runner.run(request(), { signal: new AbortController().signal }))
      .resolves.toMatchObject({
        artifacts: [{ artifact_id: "research.main" }],
        request_count: 3,
        status: "completed",
        tool_call_count: 1,
      });
    expect(decisions.turns[0]?.required_artifact_kinds).toEqual(["research-dossier"]);
    expect(decisions.turns[1]?.required_artifact_kinds).toEqual(["research-dossier"]);
    expect(decisions.turns[1]?.observations).toEqual([{
      command_id: commandId,
      output: { result: "found:current fact" },
      schema_version: 1,
      status: "completed",
    }]);
  });

  it("declares required artifact kinds and rejects empty completion before any command",async()=>{
    const decisions=new DecisionSequence([{schema_version:1,type:"complete",artifact_ids:[],summary:"Complete"}]);
    const runner=new ManagedPlanningResearchRunner({artifacts:{async verify(){return true;}},commands:new AgentCommandRegistry([]),decisions});
    await expect(runner.run(request(),{signal:new AbortController().signal})).rejects.toThrow("required_artifact_missing");
    expect(decisions.turns[0]?.required_artifact_kinds).toEqual(["research-dossier"]);
  });

  it("fails closed when the model requests a command outside the task grant", async () => {
    const decisions = new DecisionSequence([{
      request: {
        command: { id: "other.lookup", version: "1.0.0" },
        command_id: commandId,
        input: {},
        schema_version: 1,
        task_id: taskId,
      },
      schema_version: 1,
      type: "command",
    }]);
    const runner = new ManagedPlanningResearchRunner({
      artifacts: { async verify() { return true; } },
      commands: new AgentCommandRegistry([]),
      decisions,
    });

    await expect(runner.run(request(), { signal: new AbortController().signal }))
      .rejects.toThrow("research_command_denied");
  });

  it("projects normalized web search results into attributable research sources", async () => {
    const sourceId = "source_0123456789abcdef";
    const webTask = {
      ...request(),
      approval: {
        ...request().approval,
        approved_commands: [{ id: "web.search", version: "1.0.0" as const }],
      },
      task: {
        ...request().task,
        allowed_commands: [{ id: "web.search", version: "1.0.0" as const }],
      },
    };
    const decisions = new DecisionSequence([
      {
        request: {
          command: { id: "web.search", version: "1.0.0" },
          command_id: commandId,
          input: {
            max_results: 5,
            query: "current fact",
            safe_search: "strict",
            schema_version: 1,
          },
          schema_version: 1,
          task_id: taskId,
        },
        schema_version: 1,
        type: "command",
      },
      {
        artifact: {
          artifact_id: "research.main",
          content: { claims: [{ source_ids: [sourceId], text: "Verified fact" }] },
          digest: "c".repeat(64),
          kind: "research-dossier",
          source_ids: [sourceId],
        },
        schema_version: 1,
        type: "artifact",
      },
      {
        artifact_ids: ["research.main"],
        schema_version: 1,
        summary: "Research complete.",
        type: "complete",
      },
    ]);
    const commands = new AgentCommandRegistry([createWebSearchCommandDefinition({
      async search() {
        return {
          fetched_at: "2026-08-31T00:00:00.000Z",
          page_digest: "d".repeat(64),
          provider_id: "exa",
          query: "current fact",
          results: [{
            canonical_url: "https://example.com/source",
            published_at: null,
            result_id: sourceId,
            snippet: "Evidence excerpt",
            title: "Primary source",
          }],
          schema_version: 1,
        };
      },
    })]);
    const runner = new ManagedPlanningResearchRunner({
      artifacts: { async verify() { return true; } },
      commands,
      decisions,
    });

    const result = await runner.run(webTask, { signal: new AbortController().signal });
    expect(decisions.turns[1]?.sources).toEqual([{
      canonical_url: "https://example.com/source",
      content_digest: "d".repeat(64),
      retrieved_at: "2026-08-31T00:00:00.000Z",
      source_id: sourceId,
      title: "Primary source",
    }]);
    expect(result.sources).toEqual(decisions.turns[1]?.sources);
  });
});
