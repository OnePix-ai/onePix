import { describe, expect, it } from "vitest";
import { modelDescriptorSchema, type ModelDescriptor } from "@onepix/model-ports";
import * as adapters from "../src/index.js";
const resolveTextReasoning = (adapters as unknown as { resolveTextReasoning: (...args: unknown[]) => { parameters: unknown; effective: string; diagnostics: unknown[] } }).resolveTextReasoning;

const model: ModelDescriptor = { adapter: { id: "fixture", version: "1.0.0" }, capabilities: ["text"], input_modalities: ["text"], model_id: "arbitrary-model", output_modalities: ["text", "json"], parameter_schema: {}, provider_id: "fixture", verified: true, version: "1.0.0" };
const request = { schema_version: 1 as const, mode: "auto" as const, effort: "high" as const };
const capability = { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high"], json_mode: "supported" as const };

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
    expect(resolveTextReasoning(declared, { ...request, effort: "low" }, "responses", "json", 32768).parameters).toEqual({ reasoning: { effort: "low" } });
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

it("uses high and low for automatic work while reserving the declared maximum for deep", () => {
  const declared = { ...model, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const, json_mode: "supported" as const } };
  expect(resolveTextReasoning(declared, request, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "high" });
  expect(resolveTextReasoning(declared, { ...request, effort: "low" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "low" });
  expect(resolveTextReasoning(declared, { ...request, mode: "fast" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "low" });
  expect(resolveTextReasoning(declared, { ...request, mode: "deep" }, "chat-completions", "json", 32768).parameters).toEqual({ reasoning_effort: "max" });
});
