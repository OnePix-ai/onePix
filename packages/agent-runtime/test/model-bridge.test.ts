import type {
  ModelRequest,
  ModelResponse,
} from "../src/model-bridge.js";
import {
  ProviderOperationError,
  textGenerationRequestSchema,
  type ManagedTextGenerationPort,
  type ManagedTextGenerationRequest,
  type ManagedTextGenerationResult,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
  type TextGenerationStreamEvent,
} from "@onepix/model-ports";
import {
  createOnePixAgentsModelProvider,
} from "@onepix/agent-runtime";
import { describe, expect, test, vi } from "vitest";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

test("the text generation port bounds Unicode prompts in UTF-8 bytes", () => {
  const limit = 2 * 1_024 * 1_024;
  expect(textGenerationRequestSchema.shape.prompt.safeParse("x".repeat(limit)).success).toBe(true);
  expect(textGenerationRequestSchema.shape.prompt.safeParse("界".repeat(Math.floor(limit / 3) + 1)).success).toBe(false);
});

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

class FixtureManagedTextGenerationPort extends FixtureTextGenerationPort implements ManagedTextGenerationPort {
  readonly managedCalls: ManagedTextGenerationRequest[] = [];

  constructor(readonly managedResult: ManagedTextGenerationResult) {
    super(managedResult);
  }

  async generateManaged(
    request: ManagedTextGenerationRequest,
    signal: AbortSignal,
  ): Promise<ManagedTextGenerationResult> {
    this.managedCalls.push(request);
    this.signals.push(signal);
    return this.managedResult;
  }
}

class FixtureStreamingTextGenerationPort extends FixtureTextGenerationPort {
  readonly streamCalls: TextGenerationRequest[] = [];
  readonly streamEvents: readonly TextGenerationStreamEvent[];

  constructor(result: TextGenerationResult, deltas: readonly string[]) {
    super(result);
    this.streamEvents = [
      ...deltas.map((text, sequence) => ({
        sequence,
        text,
        type: "text.delta" as const,
      })),
      { result, type: "response.completed" as const },
    ];
  }

  async *stream(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TextGenerationStreamEvent> {
    this.streamCalls.push(request);
    this.signals.push(signal);
    for (const event of this.streamEvents) yield event;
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
  test("caps output reservation to leave input capacity for a small declared context window",async()=>{
    const textPort=new FixtureTextGenerationPort({adapter:{id:"fixture-text",version:"1.0.0"},diagnostics:[],response:{answer:"ok"},response_format:"json"});
    const provider=createOnePixAgentsModelProvider({max_output_tokens:32768,context_window_tokens:8192,model_id:"explicit-model-id",profile_id:PROFILE_ID,provider_id:"fixture-provider",text_generation:textPort});
    expect(provider.measureContext(request()).input_budget_tokens).toBe(5120);
    await provider.getModel().getResponse(request());
    expect(textPort.calls[0]!.max_output_tokens).toBe(2048);
  });

  test.each(["ordinary", "streamed", "managed"] as const)("gives repeated %s model calls distinct dispatch identities", async kind => {
    const result={adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response:{answer:"plan"},response_format:"json" as const};
    const port=new FixtureStreamingTextGenerationPort(result,[]),managed=new FixtureManagedTextGenerationPort({...result,managed_tool_trace:[]});
    const provider=createOnePixAgentsModelProvider({max_output_tokens:128,model_id:"fixture",profile_id:PROFILE_ID,provider_id:"fixture",text_generation:port,managed_text_generation:managed});
    const model=kind==="managed"?provider.getManagedModel({max_calls:1,tools:["web_search"]}):provider.getModel();
    const input=request();
    for(let i=0;i<2;i++){
      if(kind==="streamed")for await(const _event of model.getStreamedResponse(input))void _event;
      else await model.getResponse(input);
    }
    const sent=kind==="streamed"?port.streamCalls:kind==="managed"?managed.managedCalls:port.calls;
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map(call=>call.correlation_id)).size).toBe(2);
    expect(sent[0]!.prompt).toBe(sent[1]!.prompt);
    expect(sent[0]!.task_id).toBe(sent[1]!.task_id);
  });

  test("direct object generation measures and charges exactly one visible request without a second runner", async () => {
    const { provider, textPort } = fixture();
    const model = provider.getModel();
    const {input, outputType, systemInstructions} = request();
    const signal = new AbortController().signal;
    const proposal = {input, outputType, systemInstructions, signal};
    await expect(model.generateObject(proposal)).resolves.toEqual({
      finalOutput:{answer:"approved"}, usage:{requests:1,inputTokens:12,outputTokens:5,totalTokens:17},
    });
    await expect(model.generateObject({...proposal,tools:[{name:"shell"}]})).rejects.toThrow("agent_tools_unsupported");
    expect(textPort.calls).toHaveLength(1);
    expect(new TextEncoder().encode(textPort.calls[0]!.prompt).length).toBe(provider.measureContext(proposal).input_bytes);
  });

  test("maps bounded text and JSON requests into TextGenerationPort", async () => {
    const { provider, textPort } = fixture();
    const modelRequest = request();
    const model = provider.getModel("explicit-model-id");
    const result: ModelResponse = await model.getResponse(modelRequest);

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
    expect(textPort.signals[0]).toBe(modelRequest.signal);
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

  test("accepts only text message history and rejects tool and provider overrides", async () => {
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

  test("invokes managed generation only through explicit provider-managed selection", async () => {
    const managedPort = new FixtureManagedTextGenerationPort({
      adapter: { id: "fixture-managed", version: "1.0.0" },
      diagnostics: [],
      managed_tool_trace: [{
        citations: [{ title: "Official source", url: "https://example.test/source" }],
        elapsed_ms: 12,
        result_count: 1,
        status: "completed",
        tool: "web_search",
      }],
      response: { answer: "researched" },
      response_format: "json",
      usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 },
    });
    const provider = createOnePixAgentsModelProvider({
      managed_text_generation: managedPort,
      max_output_tokens: 4_096,
      model_id: "managed-model",
      profile_id: PROFILE_ID,
      provider_id: "fixture-provider",
      text_generation: managedPort,
    });

    const model = provider.getManagedModel({
      max_calls: 2,
      tools: ["web_search"],
    });
    const response = await model.getResponse(request());

    expect(managedPort.managedCalls).toHaveLength(1);
    expect(managedPort.managedCalls[0]).toMatchObject({
      managed_tool_budget: { max_calls: 2 },
      managed_tools: ["web_search"],
    });
    expect(response.providerData).toBeUndefined();
    expect(provider.consumeManagedToolTrace()).toEqual([{
      citations: [{ title: "Official source", url: "https://example.test/source" }],
      elapsed_ms: 12,
      result_count: 1,
      status: "completed",
      tool: "web_search",
    }]);
    expect(provider.consumeManagedToolTrace()).toEqual([]);

    await expect(model.getResponse(request({
      tools: [{ name: "shell", type: "hosted_tool" }],
    }))).rejects.toThrow("agent_tools_unsupported");
  });

  test("fails managed selection closed without a managed generation port", () => {
    const { provider } = fixture();
    expect(() => provider.getManagedModel({
      max_calls: 1,
      tools: ["web_search"],
    })).toThrow("agent_managed_tools_unavailable");
  });

  test.each([
    {
      kind: "incomplete envelope",
      result: { response_format: "json", response: { answer: "private managed result" }, managed_tool_trace: [] },
    },
    {
      kind: "invalid managed trace",
      result: {
        adapter: { id: "fixture-managed", version: "1.0.0" }, diagnostics: [],
        response_format: "json", response: { answer: "private managed result" },
        managed_tool_trace: [{ tool: "private invalid tool", status: "completed", elapsed_ms: 1, result_count: 0, citations: [] }],
      },
    },
  ])("classifies a received managed $kind as an output decode failure without replay", async ({ result }) => {
    const port = new FixtureManagedTextGenerationPort(result as ManagedTextGenerationResult);
    const provider = createOnePixAgentsModelProvider({
      managed_text_generation: port, text_generation: port, max_output_tokens: 2048,
      model_id: "explicit-model-id", profile_id: PROFILE_ID, provider_id: "fixture-provider",
    });
    const error = await provider.getManagedModel({ max_calls: 1, tools: ["web_search"] })
      .getResponse(request()).catch(error => error);

    expect(error).toMatchObject({ name: "ProviderOperationError", failure: {
      code: "OUTPUT_INVALID", phase: "decode", retryable: false, provider_id: "fixture-provider",
      correlation_id: port.managedCalls[0]!.correlation_id,
    } });
    expect(JSON.stringify(error)).not.toMatch(/private managed result|private invalid tool/);
    expect(port.managedCalls).toHaveLength(1);
    expect(port.managedCalls[0]!.selection).toEqual({
      model_id: "explicit-model-id", profile_id: PROFILE_ID, provider_id: "fixture-provider",
    });
    expect(port.calls).toHaveLength(0);
    expect(provider.consumeManagedToolTrace()).toEqual([]);
  });

  test.each([
    new TypeError("network response unavailable"),
    new ProviderOperationError({
      adapter: { id: "fixture-managed", version: "1.0.0" }, code: "SUBMISSION_UNKNOWN",
      correlation_id: `correlation_${"a".repeat(26)}`, detail: "Unknown managed submission",
      phase: "submit", provider_id: "fixture-provider", retryable: false,
    }),
    new DOMException("Provider cancelled", "AbortError"),
  ])("preserves an unreceived managed failure without classifying or replaying it: %s", async failure => {
    const port = new FixtureManagedTextGenerationPort({} as ManagedTextGenerationResult);
    port.generateManaged = async (request, signal) => {
      port.managedCalls.push(request);
      port.signals.push(signal);
      throw failure;
    };
    const provider = createOnePixAgentsModelProvider({
      managed_text_generation: port, text_generation: port, max_output_tokens: 2048,
      model_id: "explicit-model-id", profile_id: PROFILE_ID, provider_id: "fixture-provider",
    });

    await expect(provider.getManagedModel({ max_calls: 1, tools: ["web_search"] })
      .getResponse(request())).rejects.toBe(failure);
    expect(port.managedCalls).toHaveLength(1);
    expect(port.calls).toHaveLength(0);
    expect(provider.consumeManagedToolTrace()).toEqual([]);
  });

  test("honours cancellation after a managed response arrives before decoding its envelope", async () => {
    const controller = new AbortController();
    const port = new FixtureManagedTextGenerationPort({} as ManagedTextGenerationResult);
    const generate = port.generateManaged.bind(port);
    port.generateManaged = async (request, signal) => {
      const result = await generate(request, signal);
      controller.abort();
      return result;
    };
    const provider = createOnePixAgentsModelProvider({
      managed_text_generation: port, text_generation: port, max_output_tokens: 2048,
      model_id: "explicit-model-id", profile_id: PROFILE_ID, provider_id: "fixture-provider",
    });

    await expect(provider.getManagedModel({ max_calls: 1, tools: ["web_search"] })
      .getResponse(request({ signal: controller.signal }))).rejects.toMatchObject({ name: "AbortError" });
    expect(port.managedCalls).toHaveLength(1);
    expect(port.calls).toHaveLength(0);
    expect(provider.consumeManagedToolTrace()).toEqual([]);
  });

  test("never dispatches when cancelled while preparing the measured request", async () => {
    const {provider,textPort}=fixture();
    const controller = new AbortController();
    const pending = provider.getModel().generateObject({...request(),signal:controller.signal});
    controller.abort();
    await expect(pending).rejects.toMatchObject({name:"AbortError"});
    expect(textPort.calls).toHaveLength(0);
  });

  test("honours pre-cancellation and falls back to one immediate final response", async () => {
    const { provider, textPort } = fixture();
    const model = provider.getModel();
    const controller = new AbortController();
    controller.abort();

    await expect(model.getResponse(request({ signal: controller.signal })))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(textPort.calls).toHaveLength(0);
    const events = [];
    for await (const event of model.getStreamedResponse(request())) events.push(event);
    expect(events.map(({ type }) => type)).toEqual(["response_started", "response_done"]);
    expect(textPort.calls).toHaveLength(1);
  });

  test("maps ordered model-port deltas into structured stream events and one final response", async () => {
    const result: TextGenerationResult = {
      adapter: { id: "fixture-text", version: "1.0.0" },
      diagnostics: [],
      response: { answer: "approved" },
      response_format: "json",
      usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
    };
    const textPort = new FixtureStreamingTextGenerationPort(
      result,
      ['{"answer":', '"approved"}'],
    );
    const provider = createOnePixAgentsModelProvider({
      max_output_tokens: 4_096,
      model_id: "explicit-model-id",
      profile_id: PROFILE_ID,
      provider_id: "fixture-provider",
      text_generation: textPort,
    });
    const events = [];
    for await (const event of provider.getModel().getStreamedResponse(request())) {
      events.push(event);
    }

    expect(events.map(({ type }) => type)).toEqual([
      "response_started",
      "output_text_delta",
      "output_text_delta",
      "response_done",
    ]);
    expect(events.filter((event) => event.type === "output_text_delta"))
      .toEqual([
        { delta: '{"answer":', type: "output_text_delta" },
        { delta: '"approved"}', type: "output_text_delta" },
      ]);
    expect(events.at(-1)).toMatchObject({
      response: {
        output: [{ content: [{ text: '{"answer":"approved"}' }] }],
        usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
      },
      type: "response_done",
    });
    expect(textPort.streamCalls).toHaveLength(1);
    expect(textPort.calls).toHaveLength(0);
  });

  test("rejects an oversized UTF-8 prompt before calling the Provider", async () => {
    const { provider, textPort } = fixture();
    const model = provider.getModel();

    await expect(model.getResponse(request({
      systemInstructions: "界".repeat(325_000),
    }))).rejects.toMatchObject({
      code: "invalid_request",
      diagnostic: {
        reason: "prompt_too_large",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: false,
    });
    expect(textPort.calls).toHaveLength(0);
  });

  test.each([undefined, 262_144, 400_000])("keeps a 600 KiB prompt consistent between measurement and dispatch for window %s", async contextWindow => {
    const { textPort } = fixture();
    const provider = createOnePixAgentsModelProvider({
      max_output_tokens: 32_768, model_id: "fixture", profile_id: PROFILE_ID,
      provider_id: "fixture", text_generation: textPort,
      ...(contextWindow === undefined ? {} : { context_window_tokens: contextWindow }),
    });
    const input = request({ input: "x".repeat(600 * 1024) });
    const fits = contextWindow !== 262_144;
    expect(provider.measureContext(input).fits).toBe(fits);
    if (fits) {
      await provider.getModel().getResponse(input);
      expect(textPort.calls).toHaveLength(1);
      expect(textPort.calls[0]!.prompt).toContain(input.input);
    } else {
      await expect(provider.getModel().getResponse(input)).rejects.toMatchObject({
        diagnostic: { reason: "prompt_too_large" },
      });
      expect(textPort.calls).toHaveLength(0);
    }
  });

  test("dispatches a million-window prompt up to the measured input budget, including the schema", async () => {
    const { textPort } = fixture();
    const provider = createOnePixAgentsModelProvider({
      max_output_tokens: 32_768, context_window_tokens: 1_000_000, model_id: "fixture",
      profile_id: PROFILE_ID, provider_id: "fixture", text_generation: textPort,
    });
    const overhead = provider.measureContext(request({ input: "" })).input_bytes;
    const bytes = 2 * 959_040 - overhead;
    const input = "界".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3);
    expect(provider.measureContext(request({ input }))).toMatchObject({ fits: true, input_budget_tokens: 959_040 });
    await provider.getModel().getResponse(request({ input }));
    expect(textGenerationRequestSchema.safeParse(textPort.calls[0]).success).toBe(true);
    await expect(provider.getModel().getResponse(request({ input: input + "x" }))).rejects.toMatchObject({
      diagnostic: { reason: "prompt_too_large" },
    });
    expect(textPort.calls).toHaveLength(1);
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

  test.each([
    { response_format: "json", response: { answer: "secret fixture output" } },
    { adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [], response_format: "text", response: "secret fixture output" },
    { adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [], response_format: "json", response: "secret fixture output" },
    { adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [], response_format: "json", response: { answer: "界".repeat(350000) } },
  ])("classifies a received invalid JSON result as a known output failure", async result => {
    const port = new FixtureTextGenerationPort(result as TextGenerationResult);
    const provider = createOnePixAgentsModelProvider({ max_output_tokens: 2048, model_id: "explicit-model-id", profile_id: PROFILE_ID, provider_id: "fixture-provider", text_generation: port });
    const error = await provider.getModel().getResponse(request()).catch(error => error);
    expect(error).toMatchObject({ name: "ProviderOperationError", failure: { code: "OUTPUT_INVALID", phase: "decode", provider_id: "fixture-provider", retryable: false } });
    expect(JSON.stringify(error)).not.toContain("secret fixture output");
    expect(port.calls).toHaveLength(1);
  });
});

test("exposes diagnostic budget facts as an immutable copy of the actual pinned context allowance",()=>{
 const provider=createOnePixAgentsModelProvider({max_output_tokens:32768,context_window_tokens:8192,model_id:"fixture-model",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"fixture-provider",text_generation:{generate:async()=>{throw Error("No diagnostic provider execution");}}});
 const budget=provider.contextBudget();expect(budget).toMatchObject({context_window_tokens:8192,max_output_tokens:2048});expect(Object.isFrozen(budget)).toBe(true);
 expect(Reflect.set(budget,"context_window_tokens",999999)).toBe(false);expect(provider.contextBudget()).toEqual(budget);expect(provider.contextBudget()).not.toBe(budget);
});

describe("request-scoped output diagnostics",()=>{
 const diagnostic=(content_bytes:number)=>({schema_version:1 as const,boundary:"json" as const,classification:"complete" as const,completion_reason:"stop" as const,requested_output_tokens:128,content_bytes});
 test("isolates captures completed out of order and clears metadata after a network failure",async()=>{
  const pending=new Map<string,(value:TextGenerationResult)=>void>();
  let fail=false;
  const port:TextGenerationPort={generate:async sent=>{
    if(fail)throw Error("network unavailable");
    return new Promise(resolve=>pending.set(sent.prompt.includes("first capture")?"first":"second",resolve));
  }};
  const provider=createOnePixAgentsModelProvider({max_output_tokens:128,model_id:"fixture",profile_id:PROFILE_ID,provider_id:"fixture",text_generation:port});
  const first=provider.captureOutputDiagnostics(),second=provider.captureOutputDiagnostics();
  expect(provider.getModel()).toBe(provider.getModel());
  const firstRequest=request({input:"first capture"}),secondRequest=request({input:"second capture"});
  const a=first.model.getResponse(firstRequest),b=second.model.getResponse(secondRequest);
  await vi.waitFor(()=>expect(pending.size).toBe(2));
  const result=(n:number):TextGenerationResult=>({adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response:{answer:"ok"},response_format:"json",output_diagnostic:diagnostic(n)});
  pending.get("second")!(result(22));await b;pending.get("first")!(result(11));await a;
  expect(second.consume()?.content_bytes).toBe(22);expect(first.consume()?.content_bytes).toBe(11);
  expect(first.consume()).toBeUndefined();
  pending.clear();
  const repeated=first.model.getResponse(firstRequest);await vi.waitFor(()=>expect(pending.size).toBe(1));
  pending.get("first")!(result(33));await repeated;
  fail=true;await expect(first.model.getResponse(firstRequest)).rejects.toThrow("network unavailable");
  expect(first.consume()).toBeUndefined();expect(second.consume()).toBeUndefined();
 });
 test("captures managed and streamed results without sharing metadata",async()=>{
  const result={adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response:{answer:"ok"},response_format:"json" as const,output_diagnostic:diagnostic(17)};
  const provider=createOnePixAgentsModelProvider({max_output_tokens:128,model_id:"fixture",profile_id:PROFILE_ID,provider_id:"fixture",text_generation:new FixtureStreamingTextGenerationPort(result,[]),managed_text_generation:new FixtureManagedTextGenerationPort({...result,managed_tool_trace:[]})});
  const ordinary=provider.captureOutputDiagnostics(),managed=provider.captureOutputDiagnostics({max_calls:1,tools:["web_search"]});
  for await(const _event of ordinary.model.getStreamedResponse(request()))void _event;
  expect(managed.consume()).toBeUndefined();await managed.model.getResponse(request());
  expect(ordinary.consume()).toEqual(diagnostic(17));expect(managed.consume()).toEqual(diagnostic(17));
 });
});
