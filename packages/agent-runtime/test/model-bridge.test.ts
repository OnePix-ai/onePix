import type {
  ModelRequest,
  ModelResponse,
} from "@openai/agents";
import {
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";
import {
  createOnePixAgentsModelProvider,
} from "@onepix/agent-runtime";
import { describe, expect, test } from "vitest";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

class FixtureTextGenerationPort implements TextGenerationPort {
  readonly calls: TextGenerationRequest[] = [];
  readonly signals: AbortSignal[] = [];

  constructor(readonly result: TextGenerationResult) {}

  async generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    this.calls.push(request);
    this.signals.push(signal);
    return this.result;
  }
}

const jsonOutput: ModelRequest["outputType"] = {
  name: "agent_plan",
  schema: {
    additionalProperties: false,
    properties: { answer: { type: "string" } },
    required: ["answer"],
    type: "object",
  },
  strict: true,
  type: "json_schema",
};

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    handoffs: [],
    input: [{
      content: [{ text: "Create the reviewed plan.", type: "input_text" }],
      role: "user",
      type: "message",
    }],
    modelSettings: { maxTokens: 50_000, temperature: 0.25 },
    outputType: jsonOutput,
    signal: new AbortController().signal,
    systemInstructions: "Return only the requested JSON object.",
    tools: [],
    tracing: false,
    ...overrides,
  };
}

function fixture() {
  const textPort = new FixtureTextGenerationPort({
    adapter: { id: "fixture-text", version: "1.0.0" },
    diagnostics: [],
    response: { answer: "approved" },
    response_format: "json",
    usage: {
      input_tokens: 12,
      output_tokens: 5,
      total_tokens: 17,
    },
  });
  const provider = createOnePixAgentsModelProvider({
    max_output_tokens: 40_000,
    model_id: "explicit-model-id",
    profile_id: PROFILE_ID,
    provider_id: "fixture-provider",
    text_generation: textPort,
  });
  return { provider, textPort };
}

describe("OnePix Agents model bridge", () => {
  test("maps bounded text and JSON requests into TextGenerationPort", async () => {
    const { provider, textPort } = fixture();
    const sdkRequest = request();
    const model = provider.getModel("explicit-model-id");
    const result: ModelResponse = await model.getResponse(sdkRequest);

    expect(textPort.calls).toHaveLength(1);
    expect(textPort.calls[0]).toMatchObject({
      max_output_tokens: 32_768,
      response_format: "json",
      selection: {
        model_id: "explicit-model-id",
        profile_id: PROFILE_ID,
        provider_id: "fixture-provider",
      },
      temperature: 0.25,
    });
    expect(textPort.calls[0]?.prompt).toContain("Return only the requested JSON object.");
    expect(textPort.calls[0]?.prompt).toContain("Create the reviewed plan.");
    expect(textPort.signals[0]).toBe(sdkRequest.signal);
    expect(result.output).toEqual([{
      content: [{ text: '{"answer":"approved"}', type: "output_text" }],
      role: "assistant",
      status: "completed",
      type: "message",
    }]);
    expect(result.usage).toMatchObject({
      inputTokens: 12,
      outputTokens: 5,
      requests: 1,
      totalTokens: 17,
    });
    expect(result.providerData).toBeUndefined();
  });

  test("accepts only text message history and rejects SDK authority-bearing variants", async () => {
    const { provider } = fixture();
    const model = provider.getModel();
    await expect(model.getResponse(request({
      input: [{
        content: [{ image: "opaque-image", type: "input_image" }],
        role: "user",
      }],
    }))).rejects.toThrow("agent_input_unsupported");
    await expect(model.getResponse(request({
      tools: [{ name: "shell", type: "hosted_tool" }],
    }))).rejects.toThrow("agent_tools_unsupported");
    await expect(model.getResponse(request({
      modelSettings: { providerData: { endpoint: "unreviewed" } },
    }))).rejects.toThrow("agent_provider_data_unsupported");
    await expect(model.getResponse(request({ outputType: "text" })))
      .rejects.toThrow("agent_output_type_unsupported");
  });

  test("honours pre-cancellation and rejects streaming", async () => {
    const { provider, textPort } = fixture();
    const model = provider.getModel();
    const controller = new AbortController();
    controller.abort();

    await expect(model.getResponse(request({ signal: controller.signal })))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(textPort.calls).toHaveLength(0);
    await expect(async () => {
      for await (const _event of model.getStreamedResponse(request())) {
        // The bridge deliberately has no streaming surface.
      }
    }).rejects.toThrow("agent_streaming_unsupported");
  });

  test("bounds output and rejects unreviewed public configuration fields", () => {
    const { provider, textPort } = fixture();
    expect(() => provider.parseOutput({ payload: "x".repeat(1024 * 1024) }))
      .toThrow("agent_output_too_large");
    expect(() => createOnePixAgentsModelProvider({
      api_key: "not-accepted",
      max_output_tokens: 1_000,
      model_id: "explicit-model-id",
      profile_id: PROFILE_ID,
      provider_id: "fixture-provider",
      text_generation: textPort,
    } as never)).toThrow("agent_model_bridge_config_invalid");
    expect(() => provider.getModel("different-model-id"))
      .toThrow("agent_model_id_mismatch");
  });
});
