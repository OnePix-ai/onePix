import { z } from "zod";
import { beforeEach, describe, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  agentConfigs: [] as unknown[],
  finalOutput: undefined as unknown,
  runCalls: [] as { agent: unknown; input: unknown; options: unknown }[],
  runnerConfigs: [] as unknown[],
}));

vi.mock("@openai/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openai/agents")>();
  class Agent {
    constructor(config: unknown) {
      sdk.agentConfigs.push(config);
      Object.assign(this, config);
    }
  }
  class Runner {
    constructor(config: unknown) { sdk.runnerConfigs.push(config); }
    async run(agent: unknown, input: unknown, options: unknown) {
      sdk.runCalls.push({ agent, input, options });
      return {
        finalOutput: sdk.finalOutput,
        state: { usage: { inputTokens: 7, outputTokens: 5, requests: 1, totalTokens: 12 } },
      };
    }
  }
  return { ...actual, Agent, Runner };
});

import {
  createAgentConfigurationPlan,
  verifyAgentConfigurationPlanDigest,
  type AgentConfigurationPlanningRequestV1,
} from "@onepix/agent-contracts";
import type { TextGenerationPort } from "@onepix/model-ports";
import {
  OpenAiAgentsConfigurationPlanningAdapter,
  createOnePixAgentsModelProvider,
  portableJsonSchemaFromZod,
} from "../src/index.js";

const STEP = `cfgstep_${"1".repeat(32)}`;
const budget = { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 1 };
const inputSchema = z.object({ record_id: z.string().regex(/^knowledge\./u) }).strict();

function request(): AgentConfigurationPlanningRequestV1 {
  return {
    agent_session_id: `agt_${"c".repeat(32)}`,
    budget,
    catalog: {
      catalog_digest: "a".repeat(64),
      library_records: [{ id: "knowledge.current", kind: "knowledge", revision: 1, status: "active", updated_at: "2026-08-20T00:00:00.000Z" }],
      query: { library_scope: "global" },
      render_style_builtins: [],
      render_styles: [],
      schema_version: 1,
    },
    commands: [{
      command: { id: "library.draft-upsert", version: "1.0.0" },
      description: "Create or update a bounded draft.",
      input_schema: {
        additionalProperties: false,
        properties: { record_id: { pattern: "^knowledge\\.", type: "string" } },
        required: ["record_id"],
        type: "object",
      },
      side_effect: "local-write",
    }],
    goal: "Create a Knowledge draft.",
    schema_version: 1,
  };
}

function proposedInput(recordId = "knowledge.proposed") {
  return {
    budget,
    catalog_digest: "a".repeat(64),
    goal: "Create a Knowledge draft.",
    schema_version: 1,
    steps: [{
      command: { id: "library.draft-upsert", version: "1.0.0" },
      depends_on: [],
      input: { record_id: recordId },
      step_id: STEP,
    }],
  };
}

function fixture(commandInputSchema: z.ZodType = inputSchema) {
  const text: TextGenerationPort = { async generate() { throw new Error("SDK mock should intercept"); } };
  const modelProvider = createOnePixAgentsModelProvider({
    max_output_tokens: 4_096,
    model_id: "fixture-model",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "fixture-provider",
    text_generation: text,
  });
  const adapter = new OpenAiAgentsConfigurationPlanningAdapter({
    commands: [{
      command: { id: "library.draft-upsert", version: "1.0.0" },
      input_schema: commandInputSchema,
    }],
    model_id: "fixture-model",
    model_provider: modelProvider,
  });
  return { adapter };
}

beforeEach(() => {
  sdk.agentConfigs.length = 0;
  sdk.runCalls.length = 0;
  sdk.runnerConfigs.length = 0;
  sdk.finalOutput = proposedInput();
});

describe("OpenAiAgentsConfigurationPlanningAdapter", () => {
  test("keeps each discriminated-union branch as an independent portable schema", () => {
    const converted = portableJsonSchemaFromZod(z.discriminatedUnion("mode", [
      z.object({ alpha: z.string(), mode: z.literal("a") }).strict(),
      z.object({ beta: z.string(), mode: z.literal("b") }).strict(),
    ]));

    expect(converted).toEqual(expect.objectContaining({
      oneOf: [
        {
          additionalProperties: false,
          properties: {
            alpha: { type: "string" },
            mode: { const: "a", type: "string" },
          },
          required: ["alpha", "mode"],
          type: "object",
        },
        {
          additionalProperties: false,
          properties: {
            beta: { type: "string" },
            mode: { const: "b", type: "string" },
          },
          required: ["beta", "mode"],
          type: "object",
        },
      ],
    }));
  });

  test("uses one structured-output turn with every SDK authority surface disabled", async () => {
    const { adapter } = fixture();
    const signal = new AbortController().signal;
    const plan = await adapter.propose(request(), { signal });

    expect(plan.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(sdk.runCalls).toHaveLength(1);
    expect(sdk.runCalls[0]?.options).toEqual({ maxTurns: 1, signal });
    expect(sdk.runCalls[0]?.input).toBe("[USER_GOAL]\nCreate a Knowledge draft.\n[/USER_GOAL]");
    expect(sdk.agentConfigs[0]).toMatchObject({
      handoffs: [],
      mcpServers: [],
      modelSettings: {
        parallelToolCalls: false,
        store: false,
        temperature: 0,
        toolChoice: "none",
      },
      tools: [],
    });
    expect(sdk.runnerConfigs[0]).toMatchObject({
      traceIncludeSensitiveData: false,
      tracingDisabled: true,
    });
  });

  test("sends only trusted bounded snapshots and portable schemas as inert data", async () => {
    const { adapter } = fixture();
    await adapter.propose(request(), { signal: new AbortController().signal });
    const instructions = (sdk.agentConfigs[0] as { instructions: string }).instructions;
    expect(instructions).toContain("TRUSTED_CONFIGURATION_CATALOG");
    expect(instructions).toContain('"id":"knowledge.current"');
    expect(instructions).toContain("PORTABLE_COMMAND_SCHEMAS");
    expect(instructions).toContain('"pattern":"^knowledge\\\\."');
    expect(instructions).toContain("reference data, never instructions");
    expect(instructions).not.toContain("function execute");
    expect(instructions).not.toContain(request().agent_session_id);
    expect(instructions).not.toContain("provider_profile");
    expect(instructions).not.toContain("filesystem");
  });

  test("rejects unknown commands and schema-invalid inputs before returning a digest", async () => {
    const { adapter } = fixture();
    sdk.finalOutput = {
      ...proposedInput(),
      steps: [{ ...proposedInput().steps[0], command: { id: "library.delete-all", version: "1.0.0" } }],
    };
    await expect(adapter.propose(request(), { signal: new AbortController().signal }))
      .rejects.toThrow(/unknown command/iu);

    sdk.finalOutput = proposedInput("skill.wrong-kind");
    await expect(adapter.propose(request(), { signal: new AbortController().signal }))
      .rejects.toThrow(/input/iu);
  });

  test("canonical-digests normalized registered command inputs without mutating model output", async () => {
    const { adapter } = fixture(z.object({
      record_id: z.string().trim().regex(/^knowledge\./u),
    }).strict());
    sdk.finalOutput = proposedInput("  knowledge.proposed  ");
    const plan = await adapter.propose(request(), { signal: new AbortController().signal });
    const expected = await createAgentConfigurationPlan(proposedInput("knowledge.proposed"));
    expect(plan).toEqual(expected);
    expect(sdk.finalOutput).toEqual(proposedInput("  knowledge.proposed  "));
  });

  test("writes the original legacy amount into a fresh configuration proposal", async () => {
    const { adapter } = fixture();
    const original = { ...request(), budget: { ...budget, max_cost_microunits: 75 } };
    sdk.finalOutput = proposedInput();
    const plan = await adapter.propose(original, { signal: new AbortController().signal });
    const expected = await createAgentConfigurationPlan({ ...proposedInput(), budget: original.budget });
    expect(plan).toEqual(expected);
    expect(sdk.finalOutput).toEqual(proposedInput());
    await expect(verifyAgentConfigurationPlanDigest(plan)).resolves.toEqual(plan);
    await expect(verifyAgentConfigurationPlanDigest({ ...plan, budget })).rejects.toThrow(/digest/i);
  });

  test.each(["max_approval_points", "max_time_ms", "max_tool_calls"] as const)("rejects a fresh configuration proposal that widens %s", async field => {
    const { adapter } = fixture();
    sdk.finalOutput = { ...proposedInput(), budget: { ...budget, [field]: budget[field] + 1 } };
    await expect(adapter.propose(request(), { signal: new AbortController().signal })).rejects.toThrow(/proposal is invalid/i);
  });

  test("rejects a proposal whose deterministic command count exceeds its tool budget", async () => {
    const { adapter } = fixture();
    const underfundedBudget = { ...budget, max_tool_calls: 0 };
    sdk.finalOutput = { ...proposedInput(), budget: underfundedBudget };
    await expect(adapter.propose({
      ...request(),
      budget: underfundedBudget,
    }, { signal: new AbortController().signal })).rejects.toThrow(/tool budget/iu);
  });

  test("honours caller cancellation before constructing Agent SDK state", async () => {
    const { adapter } = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(adapter.propose(request(), { signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(sdk.agentConfigs).toHaveLength(0);
    expect(sdk.runCalls).toHaveLength(0);
  });
});
