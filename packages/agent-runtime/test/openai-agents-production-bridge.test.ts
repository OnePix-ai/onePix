import { strictJsonRecordSchema } from "@onepix/model-ports";
import {
  type PortableJsonSchema,
} from "@onepix/agent-contracts";
import {
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";
import {
  OpenAiAgentsConfigurationPlanningAdapter,
  OpenAiAgentsConversationAdapter,
  OpenAiAgentsPlanningAdapter,
  OpenAiAgentsRenderStyleAdapter,
  OpenAiPlanningResearchAdapter,
  createOnePixAgentsModelProvider,
  type AgentPlanningExecutionSchemaCatalog,
  type OpenAiAgentsConversationAdapterConfig,
} from "@onepix/agent-runtime";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { createAgentCreationReviewedDataset } from "../../agent-planning/test/fixtures/agent-creation-cases.js";

class CapturingTextGenerationPort implements TextGenerationPort {
  readonly calls: TextGenerationRequest[] = [];

  constructor(private readonly result: TextGenerationResult) {}

  async generate(
    request: TextGenerationRequest,
    _signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    this.calls.push(request);
    return this.result;
  }
}

const standardExecutionSchema: PortableJsonSchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        mode: { const: "fixed", type: "string" },
        n_scenes: { minimum: 1, type: "integer" },
      },
      required: ["mode", "n_scenes"],
      type: "object",
    },
    {
      additionalProperties: false,
      properties: {
        mode: { const: "topics", type: "string" },
        topics: { items: { type: "string" }, type: "array" },
      },
      required: ["mode", "topics"],
      type: "object",
    },
  ],
};

function executionRequestSchemas(): AgentPlanningExecutionSchemaCatalog {
  const basicSchema: PortableJsonSchema = {
    additionalProperties: false,
    properties: { schema_version: { const: 2, type: "integer" } },
    required: ["schema_version"],
    type: "object",
  };
  return {
    "action-transfer": basicSchema,
    "asset-based": basicSchema,
    "audio-transcription": basicSchema,
    batch: basicSchema,
    "digital-human": basicSchema,
    "image-to-video": basicSchema,
    standard: standardExecutionSchema,
  };
}

describe("OpenAI Agents production bridge", () => {
  test.each([{}, { model_digest: "not-a-digest" }, { model_digest: "a".repeat(64) }])(
    "binds the planning model digest through the real Runner with provider fields %j", async (providerFields) => {
    const dataset = await createAgentCreationReviewedDataset();
    const reviewed = dataset.valid_cases[0]!;
    const { model_digest: _hostDigest, ...proposal } = reviewed.candidate;
    const port = new CapturingTextGenerationPort({
      adapter: { id: "fixture-text", version: "1.0.0" },
      diagnostics: [],
      response: strictJsonRecordSchema.parse({ ...proposal, ...providerFields }),
      response_format: "json",
      usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    });
    const modelProvider = createOnePixAgentsModelProvider({
      max_output_tokens: 4_096,
      model_id: "fixture-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
      text_generation: port,
    });
    const adapter = new OpenAiAgentsPlanningAdapter({
      model_digest: reviewed.candidate.model_digest,
      execution_request_schemas: executionRequestSchemas(),
      model_id: "fixture-model",
      model_provider: modelProvider,
      prompt_version: "1.0.0",
    });

    const result = await adapter.plan(reviewed.request, reviewed.context, {
      signal: new AbortController().signal,
    });

    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]!.prompt).toContain("\"oneOf\"");
    expect(port.calls[0]!.prompt).toContain("\"n_scenes\"");
    expect(port.calls[0]!.prompt).toContain("\"approval_points\"");
    expect(port.calls[0]!.prompt).not.toContain('"model_digest"');
    expect(result).toEqual({
      candidate: reviewed.candidate,
      status: "candidate",
    });
  });

  test("uses the exact bound namespaced model through the real planning Runner", async () => {
    const { valid_cases: [reviewed] } = await createAgentCreationReviewedDataset();
    const { model_digest, ...proposal } = reviewed!.candidate;
    const port = new CapturingTextGenerationPort({
      adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [],
      response: strictJsonRecordSchema.parse(proposal), response_format: "json",
    });
    const model_id = "org/model-name";
    const model_provider = createOnePixAgentsModelProvider({
      model_id, max_output_tokens: 4_096, profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider", text_generation: port,
    });
    const adapter = new OpenAiAgentsPlanningAdapter({
      model_id, model_digest, model_provider, prompt_version: "1.0.0", execution_request_schemas: executionRequestSchemas(),
    });
    await expect(adapter.plan(reviewed!.request, reviewed!.context, { signal: new AbortController().signal })).resolves.toMatchObject({
      status: "candidate", candidate: { model_digest },
    });
    expect(port.calls.map(call => call.selection.model_id)).toEqual([model_id]);
  });

  test.each([
    ["conversation", (config: OpenAiAgentsConversationAdapterConfig) =>
      new OpenAiAgentsConversationAdapter(config)],
    ["research planning", (config: OpenAiAgentsConversationAdapterConfig) => new OpenAiPlanningResearchAdapter(config)],
    ["render style", (config: OpenAiAgentsConversationAdapterConfig) => new OpenAiAgentsRenderStyleAdapter(config)],
    ["configuration planning", (config: OpenAiAgentsConversationAdapterConfig) => new OpenAiAgentsConfigurationPlanningAdapter({ ...config,
      commands: [{ command: { id: "fixture.check", version: "1.0.0" }, input_schema: z.object({}).strict() }],
    })],
  ] as const)("accepts only the exact namespaced model binding in the %s adapter", (_name, create) => {
    const model_id = "org/model-name";
    const model_provider = createOnePixAgentsModelProvider({
      model_id, max_output_tokens: 4_096, profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider", text_generation: { async generate() { throw Error("Unexpected provider request"); } },
    });
    expect(() => create({ model_id, model_provider })).not.toThrow();
    expect(() => create({ model_id: "org/other-model", model_provider })).toThrow("agent_model_id_mismatch");
  });

  test("classifies valid JSON missing candidate fields as a plan schema mismatch", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const reviewed = dataset.valid_cases[0]!;
    const port = new CapturingTextGenerationPort({
      adapter: { id: "fixture-text", version: "1.0.0" },
      diagnostics: [],
      response: { schema_version: 2 },
      response_format: "json",
      usage: { input_tokens: 20, output_tokens: 2, total_tokens: 22 },
    });
    const modelProvider = createOnePixAgentsModelProvider({
      max_output_tokens: 4_096,
      model_id: "fixture-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
      text_generation: port,
    });
    const adapter = new OpenAiAgentsPlanningAdapter({
      model_digest: reviewed.candidate.model_digest,
      execution_request_schemas: executionRequestSchemas(),
      model_id: "fixture-model",
      model_provider: modelProvider,
      prompt_version: "1.0.0",
    });

    await expect(adapter.plan(reviewed.request, reviewed.context, {
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: "invalid_model_output",
      diagnostic: {
        reason: "model_output_schema_mismatch",
        schema_version: 1,
        stage: "plan_validation",
      },
      retryable: true,
    });
    expect(port.calls).toHaveLength(3);
    expect(port.calls.slice(1).every((call) =>
      call.prompt.includes("previous candidate failed strict schema validation")
    )).toBe(true);
  });
});
