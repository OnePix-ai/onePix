import { describe, expect, it } from "vitest";
import { generationResourceRefSchema, type ProviderSnapshotId, type SafeProviderProfileV4, type TextGenerationRequest } from "@onepix/model-ports";
import {
  buildLlmChatRequest, canProposeFunction, createLlmRegistration, createProfileFromTemplate, createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot, LlmTextAdapter, llmProtocolBindingForProfile,
  parseLlmChatResponse, ProviderConcurrencyRegistry, resolveChatVisionModel, verifyModelJsonObjectCapability,
} from "../src/index.js";
import { buildLlmImageChatRequest } from "../src/llm/request.js";
import { ProviderEndpointPolicy, ProviderHttpTransport } from "../src/node/index.js";
import { createProviderMediaHttpBoundary } from "../src/node/utility-media-http-boundary.js";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";
import type { ProviderHttpRequestInput, ProviderHttpStreamResponse } from "../src/http/contracts.js";
import { MAX_MULTIMODAL_GENERATION_BODY_BYTES, MAX_TEXT_GENERATION_BODY_BYTES, providerTextBodyLimit } from "../src/http/text-request-body.js";

const deadline = { now_ms: 0, deadline_at_ms: 60_000 };
const signal = new AbortController().signal;
const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
const deps = {
  clock, concurrency: new ProviderConcurrencyRegistry(clock),
  snapshot_id: `provider_snapshot_${"b".repeat(64)}` as ProviderSnapshotId,
};
function setup(model_id: string, base_path = "/api/v1") {
  const template = createProfileFromTemplate({ alias: "Bailian", template_id: "alibaba-qwen", profile_id: "provider_profile_01j00000000000000000000000" });
  const model = resolveChatVisionModel(template, { ...template.models[0]!, model_id });
  const profile: SafeProviderProfileV4 = {
    ...template, enabled: true, credential_ref: "credential_01j00000000000000000000000",
    config: { base_path }, models: [model],
  };
  const request: TextGenerationRequest = {
    task_id: "task_01j00000000000000000000000", correlation_id: "correlation_00000000000000000000000000",
    prompt: "Describe a river.", response_format: "text", max_output_tokens: 4096, temperature: 0.5,
    selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id },
    reasoning: { schema_version: 1, mode: "deep" },
  };
  return { profile, request, model, binding: llmProtocolBindingForProfile(profile) };
}

const readBody = (req: ProviderHttpRequestInput) => JSON.parse(new TextDecoder().decode(req.body));
function nativeWire(content: unknown, finish_reason = "stop") {
  return {
    request_id: "request-1", usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 },
    output: { choices: [{ finish_reason, message: { role: "assistant", content, reasoning_content: "ignored" } }] },
  };
}
const response = (value: unknown) => ({ body: new TextEncoder().encode(JSON.stringify(value)), headers: {}, status: 200 });

describe("Bailian chat", () => {
  it("offers one explicit proposal on the Qwen compatibility route only",()=>{
    const {binding,profile,request}=setup("qwen-plus","/compatible-mode/v1");
    const input={...request,response_format:"json" as const,function_proposal:{name:"decide",parameters:{type:"object"}}};
    expect(canProposeFunction(profile,"qwen-plus")).toBe(true);
    expect(canProposeFunction(setup("qwen3.8-max","/compatible-mode/v1").profile,"qwen3.8-max")).toBe(true);
    expect(canProposeFunction(setup("qwen4-turbo","/compatible-mode/v1").profile,"qwen4-turbo")).toBe(false);
    expect(canProposeFunction(profile,"qwen-missing")).toBe(false);
    const body=readBody(buildLlmChatRequest(binding,profile,input,deadline));
    expect(body).toMatchObject({model:"qwen-plus",tools:[{function:{name:"decide"}}],tool_choice:{function:{name:"decide"}},stream:false});
    expect(body).not.toHaveProperty("response_format");
    const wire={choices:[{finish_reason:"tool_calls",index:0,message:{role:"assistant",content:"",tool_calls:[
      {type:"function",id:"call_qwen1",function:{name:"decide",arguments:'{"answer":"ok"}'}}]}}]};
    expect(parseLlmChatResponse(binding,profile,input,response(wire))).toMatchObject({
      response:{name:"decide",tool_call_id:"call_qwen1",arguments:{answer:"ok"}},
    });
    const native=setup("qwen-plus");
    expect(canProposeFunction(native.profile,"qwen-plus")).toBe(false);
    expect(()=>buildLlmChatRequest(native.binding,native.profile,input,deadline)).toThrow();
  });
  it("publishes selectable text and multimodal IDs without mixing in generation models", () => {
    const template = createProfileFromTemplate({ alias: "Bailian", template_id: "alibaba-qwen", profile_id: "provider_profile_01j00000000000000000000000" });
    expect(template.models.map(model => model.model_id)).toEqual(expect.arrayContaining([
      "qwen-plus", "qwen4-max", "qwen4-35b-a3b", "qwen3.8-flash", "qwen3.7-max", "qwen3.7-max-2026-05-20",
      "qwen-max", "deepseek-v4.1-flash-1214", "kimi-k3.1-pro",
    ]));
    expect(template.models.some(model => /image|video|replace-with/u.test(model.model_id))).toBe(false);
  });

  it("keeps compatible mode and sends supported effort with a JSON instruction", () => {
    const { binding, profile, request } = setup("qwen4-max", "/compatible-mode/v1");
    const req = buildLlmChatRequest(binding, profile, { ...request, response_format: "json" }, deadline);
    expect(req).toMatchObject({ target: { pathname: "/compatible-mode/v1/chat/completions" } });
    expect(readBody(req)).toMatchObject({
      messages: [{ role: "user", content: expect.stringContaining("JSON") }], reasoning_effort: "high",
      response_format: { type: "json_object" }, max_tokens: 4096,
    });
  });

  it("uses the native text endpoint with thinking disabled for JSON on Qwen Plus", () => {
    const { binding, profile, request } = setup("qwen-plus");
    const req = buildLlmChatRequest(binding, profile, { ...request, response_format: "json" }, deadline);
    expect(req).toMatchObject({ target: { pathname: "/api/v1/services/aigc/text-generation/generation" }, redirectPolicy: "reject" });
    expect(providerTextBodyLimit(req.body!)).toBe(MAX_TEXT_GENERATION_BODY_BYTES);
    expect(readBody(req)).toEqual({
      model: "qwen-plus", input: { messages: [{ role: "user", content: expect.stringContaining("JSON") }] },
      parameters: { max_tokens: 4096, result_format: "message", temperature: 0.5, enable_thinking: false, response_format: { type: "json_object" } },
    });
    expect(parseLlmChatResponse(binding, profile, { ...request, response_format: "json" }, response(nativeWire('{"ok":true}')))).toMatchObject({
      response: { ok: true }, reasoning_effective: { effective: "disabled", fallback: "json-disabled" },
    });
  });

  it.each(["qwen4-max", "deepseek-v4.1-flash-1214", "kimi-k3.1-pro", "glm-5.4"])("uses the multimodal endpoint even for a text-only request on %s", modelId => {
    const { binding, profile, request } = setup(modelId);
    const req = buildLlmChatRequest(binding, profile, request, deadline);
    expect(req).toMatchObject({ target: { pathname: "/api/v1/services/aigc/multimodal-generation/generation" } });
    expect(providerTextBodyLimit(req.body!)).toBe(MAX_TEXT_GENERATION_BODY_BYTES);
    expect(readBody(req).input.messages).toEqual([{ role: "user", content: [{ text: request.prompt }] }]);
    if (modelId.startsWith("kimi")) expect(readBody(req).parameters).not.toHaveProperty("temperature");
    const url = "data:image/png;base64,AQID";
    const image = buildLlmImageChatRequest(binding, profile, request, deadline, [url]);
    expect(providerTextBodyLimit(image.body!)).toBe(MAX_MULTIMODAL_GENERATION_BODY_BYTES);
    expect(readBody(image).input.messages).toEqual([{ role: "user", content: [{ text: request.prompt }, { image: url }] }]);
    expect(parseLlmChatResponse(binding, profile, request, response(nativeWire([{ text: "Blue" }, { text: " sky." }])))).toMatchObject({
      response: "Blue sky.", usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 },
    });
  });

  it("keeps fixed sampling parameters provider-managed", () => {
    for (const id of ["kimi/kimi-k3.1-pro-highspeed", "MiniMax/MiniMax-M4"]) {
      const { binding, profile, request } = setup(id, "/compatible-mode/v1");
      const body = readBody(buildLlmChatRequest(binding, profile, request, deadline));
      expect(body).not.toHaveProperty("temperature");
      if (id.startsWith("kimi/")) expect(body).not.toHaveProperty("n");
    }
  });

  it.each(["/compatible-mode/v1", "/api/v1"])("uses the workspace model-list API only to verify access on %s", async basePath => {
    const { profile: initial, binding } = setup("qwen4-max", basePath);
    const origin = "https://ws-demo.ap-southeast-1.maas.aliyuncs.com";
    const profile: SafeProviderProfileV4 = { ...initial, endpoint: { kind: "https", proxy: null, origin } };
    const calls: string[] = [];
    let success = true;
    const http = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
      credentialResolver: { resolve: async () => ({ use: async consumer => consumer(new TextEncoder().encode("fixture")) }) },
    }, async (url, options) => {
      calls.push(String(url));
      expect(options).toMatchObject({ method: "GET", headers: { authorization: "Bearer fixture" } });
      const value = { success, code: null, message: null, output: { total: 300, page_no: 1, page_size: 1, models: [{ model: "wan3.0-video" }] } };
      return { body: (async function* () { yield response(value).body; })(), headers: {}, statusCode: 200 } as never;
    }));
    const { connection, models } = createLlmRegistration(profile, binding, { ...deps, http });
    if (connection.mode !== "remote-safe") throw new Error("Missing workspace probe");
    await expect(connection.probe(signal)).resolves.toBeUndefined();
    expect(calls).toEqual([origin + "/api/v1/models?page_size=1"]);
    expect(models.map(m => m.model_id)).toEqual(["qwen4-max"]);
    success = false;
    await expect(connection.probe(signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
    expect(calls).toHaveLength(2);
    const legacy = { ...profile, endpoint: { ...profile.endpoint, origin: "https://dashscope.aliyuncs.com", kind: "https" as const, proxy: null } };
    expect(createLlmRegistration(legacy, binding, { ...deps, http }).connection).toEqual({ mode: "local-validation" });
  });

  it.each(["qwen-plus", "qwen4-max"])("runs %s through the registry, credential boundary and HTTP transport", async modelId => {
    const { profile: initial, binding, request } = setup(modelId);
    const origin = "https://ws-fixture.cn-beijing.maas.aliyuncs.com";
    const profile: SafeProviderProfileV4 = { ...initial, endpoint: { kind: "https", proxy: null, origin } };
    const multimodal = modelId === "qwen4-max";
    const snapshot = createProviderConfigSnapshot({
      schema_version: 6, profiles: [profile], revision: 1, agent_defaults: {}, defaults: { text: request.selection },
    });
    const calls: string[] = [];
    const http = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
      credentialResolver: { resolve: async () => ({ use: async consumer => consumer(new TextEncoder().encode("fixture")) }) },
    }, async (url, options) => {
      calls.push(String(url));
      expect(options?.headers).toMatchObject({ authorization: "Bearer fixture" });
      const body = JSON.parse(new TextDecoder().decode(options?.body as Uint8Array));
      if (multimodal) expect(body.input.messages[0].content[1]).toEqual({ image: "data:image/png;base64,AQID" });
      return {
        body: (async function* () { yield response(nativeWire(multimodal ? [{ text: "River" }] : "River")).body; })(),
        headers: {}, statusCode: 200,
      } as never;
    }));
    const grant = createProviderMediaHttpBoundary().grantIssuer.issue({
      kind: "image", filename: "image.png", byte_length: 3, content_type: "image/png",
      async *open() { yield Uint8Array.of(1, 2, 3); },
    });
    const resources = { resolve: async () => ({ grant, filename: grant.filename, content_type: grant.content_type, size: grant.byte_length }) };
    const registration = createLlmRegistration(profile, binding, {
      ...deps, snapshot_id: snapshot.snapshot_id, http, resources,
    });
    const registry = new ImmutableProviderRegistrySnapshot({
      snapshot, concurrency: deps.concurrency, http, registrations: [registration],
      invocation_scopes_by_profile: { [profile.profile_id]: ["agent-interactive", "direct"] },
    });
    const port = registry.resolveText(request.selection);
    const resource = generationResourceRefSchema.parse({
      task_id: request.task_id, id: "res_01j00000000000000000000000", schema_version: 1, digest: "a".repeat(64),
    });
    const result = multimodal ? await port.generateWithImages!({ ...request, images: [resource] }, signal)
      : await port.generate(request, signal);
    expect(result.response).toBe("River");
    expect(calls).toEqual([origin + "/api/v1/services/aigc/" + (multimodal ? "multimodal" : "text") + "-generation/generation"]);
  });

  it("verifies native structured output on the actual endpoint", async () => {
    const { profile, model } = setup("qwen4-max");
    const http = { async request(req: ProviderHttpRequestInput) {
      const { input, parameters } = readBody(req);
      expect(parameters.response_format).toEqual({ type: "json_object" });
      expect(parameters.max_tokens).toBeGreaterThan(256);
      const nonce = input.messages[0].content[0].text.match(/[a-f0-9]{32}/u)[0];
      return response(nativeWire([{ text: JSON.stringify({ nonce, result: { ok: true, values: [1, 2] } }) }]));
    } };
    await expect(verifyModelJsonObjectCapability(profile, model, { ...deps, http }, signal))
      .resolves.toMatchObject({ state: "supported" });
  });

  it("requests incremental native SSE and never emits hidden reasoning", async () => {
    const { binding, profile, model, request } = setup("qwen4-max");
    const http = {
      async request(): Promise<never> { throw new Error("Unexpected non-streaming retry"); },
      async consumeStream<T>(req: ProviderHttpRequestInput, _signal: AbortSignal, consume: (r: ProviderHttpStreamResponse) => Promise<T>) {
        expect(req.headers["x-dashscope-sse"]).toBe("enable");
        expect(readBody(req).parameters).toMatchObject({ incremental_output: true, reasoning_effort: "high" });
        return consume({ status: 200, headers: {}, body: (async function* () {
          for (const wire of [nativeWire([], "null"), nativeWire([{ text: "Blue " }], "null"), nativeWire([{ text: "sky." }])]) {
            yield new TextEncoder().encode(`event:result\ndata:${JSON.stringify(wire)}\n\n`);
          }
        })() });
      },
    };
    const adapter = new LlmTextAdapter(profile, model, binding, { ...deps, http });
    const events = [];
    for await (const event of adapter.stream(request, signal)) events.push(event);
    expect(events).toMatchObject([{ text: "Blue " }, { text: "sky." }, { result: { response: "Blue sky.", usage: { total_tokens: 14 } } }]);
  });

  it("rejects truncated, non-text and mismatched protocol responses", () => {
    const { binding, profile, request } = setup("qwen4-max");
    for (const wire of [nativeWire("partial", "length"), nativeWire([{ image: "opaque" }]), { choices: [] },
      { ...nativeWire("wrong"), code: "InvalidParameter" }, { ...nativeWire("wrong"), metadata: { constructor: false } }]) {
      expect(() => parseLlmChatResponse(binding, profile, request, response(wire))).toThrow();
    }
    expect(() => buildLlmChatRequest(binding, { ...profile, config: { base_path: "/api/v1/bad" } }, request, deadline)).toThrow();
  });

  it("counts complete native receipts even when the server omits the redundant total", () => {
    const { binding, profile, request } = setup("qwen4-max");
    const wire = { ...nativeWire([{ text: "River" }]), usage: { input_tokens: 15, output_tokens: 7, image_tokens: 12 } };
    expect(parseLlmChatResponse(binding, profile, request, response(wire)).usage)
      .toEqual({ input_tokens: 15, output_tokens: 7, total_tokens: 22 });
    const badUsage = { ...wire, usage: { ...wire.usage, total_tokens: 100 } };
    expect(parseLlmChatResponse(binding, profile, request, response(badUsage)).usage).toBeUndefined();
  });
});
