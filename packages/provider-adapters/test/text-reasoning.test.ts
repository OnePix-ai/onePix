import { describe, expect, it } from "vitest";
import { modelDescriptorSchema, type ModelDescriptor } from "@onepix/model-ports";
import { resolveTextReasoning } from "../src/index.js";

const model: ModelDescriptor = { adapter: { id: "fixture", version: "1.0.0" }, capabilities: ["text"], input_modalities: ["text"], model_id: "arbitrary-model", output_modalities: ["text", "json"], parameter_schema: {}, provider_id: "fixture", verified: true, version: "1.0.0" };
const request = { schema_version: 1, mode: "deep", effort: "high" } as const;
const capability = { schema_version: 1, dialect: "reasoning-effort", efforts: ["low", "high"], json_mode: "supported" } as const;

describe("text reasoning declarations", () => {
  it("validates bounded context windows and explicit reasoning capabilities", () => {
    expect(modelDescriptorSchema.safeParse({ ...model, context_window_tokens: 131072, reasoning_capability: capability }).success).toBe(true);
    for (const value of [0, -1, 1.2, 2097153]) expect(modelDescriptorSchema.safeParse({ ...model, context_window_tokens: value }).success).toBe(false);
  });
  it("leaves unknown provider controls absent and diagnoses the effective default", () => {
    const result = resolveTextReasoning(model, request, "chat-completions", "json", 32768);
    expect(result.parameters).toEqual({});
    expect(result.effective).toBe("provider-default");
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: "REASONING_PROVIDER_DEFAULT" })]);
  });
  it("maps intent to declared effort support for both protocols", () => {
    const declared = { ...model, reasoning_capability: capability };
    expect(resolveTextReasoning(declared, request, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "high" });
    expect(resolveTextReasoning(declared, { ...request, mode: "fast" }, "responses", "json", 32768).parameters).toEqual({ reasoning: { effort: "low" } });
    expect(resolveTextReasoning(declared, { ...request, mode: "fast" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "low" });
    expect(resolveTextReasoning(declared, { ...request, mode: "deep", effort: "low" }, "responses", "json", 32768).parameters).toEqual({ reasoning: { effort: "high" } });
  });
  it("maps declared switches and bounded thinking budgets without model name inference", () => {
    const switched = { ...model, model_id: "arbitrary-model", reasoning_capability: { schema_version: 1 as const, dialect: "enable-thinking" as const, json_mode: "requires-disabled" as const } };
    expect(resolveTextReasoning(switched, request, "chat-completions", "text", 32768).parameters).toEqual({ enable_thinking: true });
    const json = resolveTextReasoning(switched, request, "chat-completions", "json", 32768);
    expect(json.parameters).toEqual({ enable_thinking: false });
    expect(json.diagnostics).toEqual([expect.objectContaining({ code: "REASONING_JSON_DISABLED" })]);
    const budgeted = { ...model, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000, json_mode: "supported" as const } };
    expect(resolveTextReasoning(budgeted, request, "chat-completions", "json", 8000).parameters).toEqual({ thinking: { type: "enabled", budget_tokens: 7999 } });
  });
  it("does not send undeclared JSON or protocol combinations", () => {
    const declared = { ...model, reasoning_capability: { ...capability, json_mode: "unknown" as const } };
    expect(resolveTextReasoning(declared, request, "chat-completions", "json", 32768).parameters).toEqual({});
    expect(resolveTextReasoning({ ...model, reasoning_capability: { schema_version: 1 as const, dialect: "enable-thinking" as const, json_mode: "supported" as const } }, request, "responses", "json", 32768).parameters).toEqual({});
  });
});

it("leaves automatic reasoning to the provider even with a manual declaration", () => {
  const declared = { ...model, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const, json_mode: "supported" as const } };
  expect(resolveTextReasoning(declared, { ...request, mode: "auto" }, "chat-completions", "json", 32768).parameters).toEqual({});
  expect(resolveTextReasoning(declared, undefined, "chat-completions", "json", 32768).parameters).toEqual({});
  expect(resolveTextReasoning(declared, { ...request, mode: "fast" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "low" });
  expect(resolveTextReasoning(declared, { ...request, mode: "deep" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "max" });
});

it.each([
  ["aliyun-token-plan", "aliyun-token-plan", "chat-completions", undefined, { reasoning_effort: "low" }, { reasoning_effort: "high" }],
  ["aliyun-token-plan", "aliyun-token-plan", "responses", undefined, { reasoning: { effort: "low" } }, { reasoning: { effort: "high" } }],
  ["volcengine-agent-plan", "volcengine-agent-plan", "chat-completions", "https://ark.cn-beijing.volces.com", { reasoning_effort: "low" }, { reasoning_effort: "high" }],
  ["volcengine-ark", "llm-text", "chat-completions", "https://ark.cn-beijing.volces.com", { reasoning_effort: "low" }, { reasoning_effort: "high" }],
  ["openai", "llm-text", "chat-completions", "https://api.openai.com", { reasoning_effort: "low" }, { reasoning_effort: "high" }],
  ["openai-compatible", "openai-compatible", "chat-completions", "https://api.openai.com", { reasoning_effort: "low" }, { reasoning_effort: "high" }],
] as const)("maps %s text through the %s adapter and %s protocol without matching model IDs", (provider_id, adapterId, protocol, origin, fast, deep) => {
  const selected = { ...model, provider_id, adapter: { ...model.adapter, id: adapterId } };
  const profile = origin === undefined ? undefined : { endpoint: { kind: "https" as const, origin, proxy: null } };
  expect(resolveTextReasoning(selected, { ...request, mode: "auto" }, protocol, "json", 32768, profile).parameters).toEqual({});
  expect(resolveTextReasoning(selected, { ...request, mode: "fast" }, protocol, "json", 32768, profile)).toMatchObject({ inferred: true, parameters: fast });
  expect(resolveTextReasoning(selected, request, protocol, "json", 32768, profile)).toMatchObject({ inferred: true, parameters: deep });
});

it("keeps inference limited to eligible text models and the supported provider API", () => {
  const openai = { ...model, provider_id: "openai", adapter: { ...model.adapter, id: "llm-text" } };
  const official = { endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null } };
  const gateway = { endpoint: { kind: "https" as const, origin: "https://gateway.example.test", proxy: null } };
  const ark = { endpoint: { kind: "https" as const, origin: "https://ark.cn-beijing.volces.com", proxy: null } };
  expect(resolveTextReasoning(openai, request, "chat-completions", "json", 32768, gateway).parameters).toEqual({});
  expect(resolveTextReasoning(openai, request, "responses", "json", 32768, official).parameters).toEqual({});
  expect(resolveTextReasoning({ ...openai, catalog_status: "pending" }, request, "chat-completions", "json", 32768, official).parameters).toEqual({});
  expect(resolveTextReasoning({ ...openai, capabilities: ["image"] }, request, "chat-completions", "json", 32768, official).parameters).toEqual({});
  expect(resolveTextReasoning({ ...openai, model_id: "gpt-6.2-sol", provider_id: "openai-compatible", adapter: { ...model.adapter, id: "openai-compatible" } }, request, "chat-completions", "json", 32768, gateway).parameters).toEqual({});
  expect(resolveTextReasoning({ ...openai, provider_id: "volcengine-ark", adapter: { ...model.adapter, id: "volcengine-ark-media" } }, request, "chat-completions", "json", 32768, ark).parameters).toEqual({});
});

it("preserves a manual declaration and its JSON guard on a recognized provider", () => {
  const openai = { ...model, provider_id: "openai", adapter: { ...model.adapter, id: "llm-text" } };
  const profile = { endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null } };
  const declared = { ...openai, reasoning_capability: { ...capability, efforts: ["none", "xhigh"] as const } };
  const guarded = { ...declared, reasoning_capability: { ...declared.reasoning_capability, json_mode: "requires-disabled" as const } };
  const providerDefault = { ...openai, reasoning_capability: { schema_version: 1, dialect: "provider-default" } as const };
  expect(resolveTextReasoning(declared, request, "chat-completions", "json", 32768, profile)).toMatchObject({ parameters: { reasoning_effort: "xhigh" } });
  expect(resolveTextReasoning(declared, request, "chat-completions", "json", 32768, profile)).not.toHaveProperty("inferred");
  expect(resolveTextReasoning(guarded, { ...request, mode: "auto" }, "chat-completions", "json", 32768, profile).parameters).toEqual({ reasoning_effort: "none" });
  expect(resolveTextReasoning({ ...declared, reasoning_capability: { ...declared.reasoning_capability, json_mode: "unknown" } }, request, "chat-completions", "json", 32768, profile).parameters).toEqual({});
  expect(resolveTextReasoning(providerDefault, request, "chat-completions", "json", 32768, profile)).toEqual({ parameters: {}, effective: "provider-default", diagnostics: [] });
});
