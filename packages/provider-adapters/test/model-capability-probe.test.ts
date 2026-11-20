import { afterEach, describe, expect, it, vi } from "vitest";
import { type SafeProviderProfileV4, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog, modelCapabilityFingerprint, resolveModelCapability, ProviderConcurrencyRegistry, verifyModelJsonObjectCapability, type ProviderSemaphoreClock } from "@onepix/provider-adapters";
import type { ProviderHttpRequestInput, ProviderHttpResponse } from "@onepix/provider-adapters/node";

function profileFor(templateId: string): SafeProviderProfileV4 {
  const created = createProfileFromTemplate({ alias: "Probe", template_id: templateId, profile_id: "provider_profile_01j10000000000000000000000" });
  return { ...created, enabled: true, credential_ref: "credential_01j10000000000000000000000",
    models: templateId === "aliyun-token-plan-personal"
      ? parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({ object: "list", data: [{ object: "model", id: "arbitrary-image-id" }] }))).filter(({ model_id }) => model_id === "arbitrary-image-id")
      : [{ ...created.models[0]!, verified: true, model_id: "arbitrary-image-id" }],
    ...(templateId === "openai-compatible" ? { endpoint: { kind: "https" as const, origin: "https://models.example", proxy: null } } : {}) };
}
const clock: ProviderSemaphoreClock = { now: () => Date.now(), setTimeout: (fn, delay) => setTimeout(fn, delay), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
function response(body: unknown, status = 200): ProviderHttpResponse { return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) }; }
function completion(input: ProviderHttpRequestInput, change?: (value: Record<string, unknown>) => unknown): ProviderHttpResponse {
  const body = JSON.parse(new TextDecoder().decode(input.body)) as { messages: [{ content: string }]; model: string };
  const nonce = /nonce ([a-f0-9]{32})/u.exec(body.messages[0].content)?.[1];
  const value = { nonce, result: { ok: true, values: [1, 2] } };
  return response({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(change?.(value) ?? value) } }], model: body.model });
}
function harness(profile: SafeProviderProfileV4, reply: (input: ProviderHttpRequestInput, signal: AbortSignal) => Promise<ProviderHttpResponse>) {
  const calls: ProviderHttpRequestInput[] = [];
  const dependencies = { clock, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: `provider_snapshot_${"b".repeat(64)}` as const,
    http: { request: async (input: ProviderHttpRequestInput, signal: AbortSignal) => { calls.push(input); return reply(input, signal); } } };
  return { calls, run: (signal = new AbortController().signal, executionConfig?: TextExecutionConfigV1) => verifyModelJsonObjectCapability(profile, profile.models[0]!, dependencies, signal, executionConfig) };
}
afterEach(() => vi.useRealTimers());

describe("explicit bounded JSON Object verification", () => {
  it("probes the configured credentialless local model through its actual reviewed chat contract", async () => {
    const created = createProfileFromTemplate({ alias: "Local probe", template_id: "ollama", profile_id: "provider_profile_01j10000000000000000000000" });
    const profile: SafeProviderProfileV4 = { ...created, enabled: true, endpoint: { kind: "local-http", origin: "http://127.0.0.1:9876", proxy: null },
      models: [{ ...created.models[0]!, model_id: "entry-model" }] };
    const original = structuredClone(profile);
    const { calls, run } = harness(profile, async input => completion(input));
    const observation = await run();
    expect(observation).toMatchObject({ state: "supported", source: "probe", feature: "json_object", execution_fingerprint: modelCapabilityFingerprint(profile, profile.models[0]!) });
    expect(calls).toHaveLength(1);
    expect("target" in calls[0]! ? String(calls[0]!.target) : undefined).toBe("http://127.0.0.1:9876/v1/chat/completions");
    expect(calls[0]!.credential).toBeUndefined();
    expect(profile).toEqual(original);
  });
  it.each(["openai", "oneapi", "openai-compatible", "aliyun-token-plan-personal"])("proves the actual %s chat contract with one small request", async (templateId) => {
    const profile = profileFor(templateId); const original = structuredClone(profile);
    const { calls, run } = harness(profile, async (input) => completion(input));
    const observation = await run();
    expect(observation).toMatchObject({ schema_version: 1, state: "supported", source: "probe", feature: "json_object", execution_fingerprint: modelCapabilityFingerprint(profile, profile.models[0]!), reason: "verified-json-object" });
    expect(calls).toHaveLength(1);
    const body = JSON.parse(new TextDecoder().decode(calls[0]!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ response_format: { type: "json_object" }, model: "arbitrary-image-id", stream: false, n: 1, temperature: 0 });
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(256);
    expect(body).not.toHaveProperty("tools");
    expect(calls[0]!.redirectPolicy).toBe("reject");
    expect(calls[0]!.limits.total_timeout_ms).toBeLessThanOrEqual(30000);
    expect(calls[0]!.credential?.credential_ref).toBe(profile.credential_ref);
    expect(profile).toEqual(original);
  });
  it.each([
    ["OpenAI canonical alias", "openai", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14"],
    ["Azure deployment ID", "azure-openai", "production-planning", "gpt-4.1-mini-2025-04-14"],
  ])("accepts %s response metadata while proving only the exact requested model", async (_name, templateId, requestedModel, responseModel) => {
    const initial = profileFor(templateId);
    const profile = { ...initial, models: [{ ...initial.models[0]!, model_id: requestedModel }],
      ...(templateId === "azure-openai" ? { endpoint: { kind: "https" as const, origin: "https://deployment.openai.azure.com", proxy: null } } : {}) };
    const h = harness(profile, async (input) => {
      const wire = JSON.parse(new TextDecoder().decode(completion(input).body)) as Record<string, unknown>;
      return response({ ...wire, model: responseModel });
    });
    const observation = await h.run();
    expect(observation).toMatchObject({ state: "supported", execution_fingerprint: modelCapabilityFingerprint(profile, profile.models[0]!) });
    expect(h.calls).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(h.calls[0]!.body))).toMatchObject({ model: requestedModel });
    expect("target" in h.calls[0]! ? h.calls[0]!.target.hostname : undefined).toBe(templateId === "azure-openai" ? "deployment.openai.azure.com" : "api.openai.com");
    const provenModel = { ...profile.models[0]!, capability_observations: [observation] };
    expect(resolveModelCapability(profile, provenModel, "json_object")).toBe("supported");
    expect(resolveModelCapability(profile, { ...provenModel, model_id: responseModel }, "json_object")).toBe("unknown");
  });
  it.each([undefined, "", "a".repeat(257)])("verifies the returned nonce regardless of model telemetry %s", async (responseModel) => {
    const h = harness(profileFor("openai"), async (input) => {
      const wire = JSON.parse(new TextDecoder().decode(completion(input).body)) as Record<string, unknown>;
      return response({ ...wire, model: responseModel });
    });
    expect(await h.run()).toMatchObject({ state: "supported", reason: "verified-json-object" });
  });
  it.each([
    ["wrong nonce", (value: Record<string, unknown>) => ({ ...value, nonce: "wrong" })],
    ["wrong nested schema", (value: Record<string, unknown>) => ({ ...value, result: { ok: true, values: [1, 2], extra: "no" } })],
    ["plain JSON with wrong types", (value: Record<string, unknown>) => ({ ...value, result: { ok: "true", values: [1, 2] } })],
  ])("retains unknown for %s", async (_name, change) => {
    const h = harness(profileFor("openai"), async (input) => completion(input, change));
    expect(await h.run()).toMatchObject({ state: "unknown", reason: "invalid-output" }); expect(h.calls).toHaveLength(1);
  });
  it.each([401, 403, 429, 500])("retains unknown and never retries HTTP %s", async (status) => {
    const h = harness(profileFor("openai"), async () => response({ error: { message: "secret-provider-body" } }, status));
    const observation = await h.run(); expect(observation.state).toBe("unknown"); expect(JSON.stringify(observation)).not.toContain("secret-provider-body"); expect(h.calls).toHaveLength(1);
  });
  it("marks only a clear response_format rejection unsupported", async () => {
    const h = harness(profileFor("openai"), async () => response({ error: { code: "unsupported_value", param: "response_format", message: "json_object is not supported by this model" } }, 400));
    expect(await h.run()).toMatchObject({ state: "unsupported", reason: "unsupported-response-format" });
    const general = harness(profileFor("openai"), async () => response({ error: { message: "Bad request" } }, 400));
    expect((await general.run()).state).toBe("unknown");
  });
  it("cancels before submission without changing capability", async () => {
    const controller = new AbortController(); controller.abort();
    const h = harness(profileFor("openai"), async (input) => completion(input));
    expect(await h.run(controller.signal)).toMatchObject({ state: "unknown", reason: "cancelled" }); expect(h.calls).toHaveLength(0);
  });
  it("bounds hanging transport at 30 seconds and aborts its only request", async () => {
    vi.useFakeTimers(); let transportSignal: AbortSignal | undefined;
    const h = harness(profileFor("openai"), async (_input, signal) => { transportSignal = signal; return new Promise(() => {}); });
    const pending = h.run(); await vi.advanceTimersByTimeAsync(30000);
    expect(await pending).toMatchObject({ state: "unknown", reason: "timeout" }); expect(transportSignal?.aborted).toBe(true); expect(h.calls).toHaveLength(1);
  });
  it("cancels an in-flight call and ignores its late output", async () => {
    const controller = new AbortController(); let finish: (() => void) | undefined;
    const h = harness(profileFor("openai"), async (input) => new Promise((resolve) => { finish = () => resolve(completion(input)); }));
    const pending = h.run(controller.signal); controller.abort();
    expect(await pending).toMatchObject({ state: "unknown", reason: "cancelled" }); finish?.(); expect(h.calls).toHaveLength(1);
  });
});

it.each([8192, 16384])("bounds thinking verification to the %s-token model window", async context_window_tokens => {
  const original = profileFor("openai");
  const model = { ...original.models[0]!, context_window_tokens, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, json_mode: "supported" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000 } };
  const profile = { ...original, models: [model] };
  const { calls, run } = harness(profile, async input => completion(input));
  const observation = await run();
  expect(observation.state).toBe("supported");
  const maximum = Math.floor(context_window_tokens / 4);
  expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_tokens: maximum, thinking: { type: "enabled", budget_tokens: maximum - 1 } });
  expect(observation.execution_fingerprint).toBe(modelCapabilityFingerprint(profile, model, { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode: "auto", effort: "high" }, max_output_tokens: maximum }));
});

it("normalizes an explicit oversized probe configuration before fingerprinting the actual small-window request", async () => {
  const original = profileFor("openai");
  const model = { ...original.models[0]!, context_window_tokens: 8192, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, json_mode: "supported" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000 } };
  const profile = { ...original, models: [model] };
  const raw = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning: { schema_version: 1 as const, mode: "auto" as const, effort: "high" as const }, max_output_tokens: 32768 };
  const { calls, run } = harness(profile, async input => completion(input));
  const observation = await run(new AbortController().signal, raw);
  const actual = { ...raw, max_output_tokens: 2048 };
  expect(observation).toMatchObject({ state: "supported", execution_config: actual, execution_fingerprint: modelCapabilityFingerprint(profile, model, actual) });
  expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_tokens: 2048, thinking: { type: "enabled", budget_tokens: 2047 } });
});
