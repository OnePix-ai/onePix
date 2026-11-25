import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderOperationError, type SafeProviderProfileV4, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog, modelCapabilityFingerprint, providerTemplateById, resolveModelCapability, ProviderConcurrencyRegistry, verifyModelJsonObjectCapability, verifyModelVisionCapability, type ProviderSemaphoreClock } from "@onepix/provider-adapters";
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
  return { calls,
    run: (signal = new AbortController().signal, executionConfig?: TextExecutionConfigV1) => verifyModelJsonObjectCapability(profile, profile.models[0]!, dependencies, signal, executionConfig),
    runVision: (signal = new AbortController().signal, executionConfig?: TextExecutionConfigV1) => verifyModelVisionCapability(profile, profile.models[0]!, dependencies, signal, executionConfig),
  };
}
afterEach(() => vi.useRealTimers());

function visionCompletion(colors: readonly string[]): ProviderHttpResponse {
  return response({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ colors }) } }] });
}

function readProbeColors(url: string): string[] {
  expect(url).toMatch(/^data:image\/png;base64,/u);
  const png = Buffer.from(url.slice("data:image/png;base64,".length), "base64");
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const chunks: Uint8Array[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString("ascii", offset + 4, offset + 8) === "IDAT") chunks.push(png.subarray(offset + 8, offset + length + 8));
    offset += length + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks));
  const palette: Readonly<Record<string, string>> = { dc1e2d: "red", "1eaa3c": "green", "1955dc": "blue", f5d519: "yellow" };
  return [1, 3].flatMap(y => [1, 3, 5, 7].map(x => {
    const offset = Math.floor(y * height / 4) * (width * 3 + 1) + Math.floor(x * width / 8) * 3 + 1;
    const color = palette[rows.toString("hex", offset, offset + 3)];
    expect(color).toBeDefined();
    return color!;
  }));
}

describe("explicit Chat Completions image verification", () => {
  it.each(["openai", "openai-compatible", "google-gemini", "azure-openai"])("proves a model with an opaque ID on %s using only synthetic pixels", async templateId => {
    const initial = profileFor(templateId);
    const profile: SafeProviderProfileV4 = templateId === "azure-openai"
      ? { ...initial, endpoint: { kind: "https", origin: "https://deployment.openai.azure.com", proxy: null } }
      : initial;
    const h = harness(profile, async input => {
      const wire = JSON.parse(new TextDecoder().decode(input.body));
      expect(wire).toMatchObject({ model: "arbitrary-image-id", stream: false, response_format: { type: "json_object" } });
      expect(wire).not.toHaveProperty("tools");
      expect(wire.messages).toHaveLength(1);
      const [prompt, image] = wire.messages[0].content;
      expect(prompt.type).toBe("text");
      expect(image.type).toBe("image_url");
      const colors = readProbeColors(image.image_url.url);
      expect(prompt.text).not.toContain(colors.join(","));
      expect(prompt.text).not.toContain(colors.join(" "));
      expect(input.redirectPolicy).toBe("reject");
      return visionCompletion(colors);
    });
    expect(await h.runVision()).toMatchObject({ feature: "vision", state: "supported", reason: "verified-image-input" });
    expect(h.calls).toHaveLength(1);
  });

  it("leaves the capability unknown when a successful HTTP response gives an incorrect image answer", async () => {
    const h = harness(profileFor("openai"), async input => {
      const wire = JSON.parse(new TextDecoder().decode(input.body));
      const colors = readProbeColors(wire.messages[0].content[1].image_url.url);
      colors[0] = colors[0] === "red" ? "green" : "red";
      return visionCompletion(colors);
    });
    expect(await h.runVision()).toMatchObject({ feature: "vision", state: "unknown", reason: "invalid-output" });
    expect(h.calls).toHaveLength(1);
  });

  it.each(["aliyun-token-plan-personal", "cloudflare-workers-ai"])("skips image verification when the current text adapter for %s has no reviewed image transport", async templateId => {
    const h = harness(profileFor(templateId), async () => { throw Error("Unexpected provider request"); });
    expect(await h.runVision()).toMatchObject({ feature: "vision", state: "unknown", reason: "protocol-unavailable" });
    expect(h.calls).toHaveLength(0);
  });

  it("skips image verification for a non-JSON execution config", async () => {
    const h = harness(profileFor("openai"), async () => { throw Error("Unexpected provider request"); });
    expect(await h.runVision(new AbortController().signal, { schema_version: 1, protocol: "chat-completions", response_format: "text" }))
      .toMatchObject({ feature: "vision", state: "unknown", reason: "protocol-unavailable" });
    expect(h.calls).toHaveLength(0);
  });

  it.each([
    [{ code: "unsupported_value", param: "messages[0].content[1].type", message: "Image input is not supported by this model" }, "unsupported", "unsupported-image-input"],
    [{ code: "unsupported_value", param: "response_format", message: "json_object is not supported by this model" }, "unknown", "unsupported-response-format"],
    [{ code: "invalid_image", param: "messages[0].content[1].image_url", message: "Could not decode the payload" }, "unknown", "request-failed"],
  ] as const)("records only an explicit image capability rejection as unsupported", async (error, state, reason) => {
    const h = harness(profileFor("openai"), async () => response({ error }, 400));
    expect(await h.runVision()).toMatchObject({ feature: "vision", state, reason });
    expect(h.calls).toHaveLength(1);
  });
});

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
    expect(body).toMatchObject({ response_format: { type: "json_object" }, model: "arbitrary-image-id", stream: false, ...(templateId === "openai" ? {} : { n: 1, temperature: 0 }) });
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(templateId === "openai" ? 2048 : 256);
    expect(body).not.toHaveProperty("tools");
    expect(calls[0]!.redirectPolicy).toBe("reject");
    expect(calls[0]!.limits.total_timeout_ms).toBeLessThanOrEqual(30000);
    expect(calls[0]!.credential?.credential_ref).toBe(profile.credential_ref);
    expect(profile).toEqual(original);
  });
  it("uses the same OpenAI verification allowance for text models with or without a known model name", async () => {
    const original = profileFor("openai");
    const profile = { ...original, models: [{ ...original.models[0]!, model_id: "gpt-4o" }] };
    const { calls, run } = harness(profile, async input => completion(input));
    expect(await run()).toMatchObject({ state: "supported" });
    expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_completion_tokens: 2048 });
  });
  it.each(["openai", "openai-compatible"])("probes GPT-6.2 Sol at OpenAI through the saved proxy with a reasoning output allowance (%s)", async (templateId) => {
    const original = profileFor(templateId);
    const proxy = { origin: "http://127.0.0.1:10808" };
    const model = { ...original.models[0]!, model_id: "gpt-6.2-sol" };
    const profile: SafeProviderProfileV4 = {
      ...original,
      endpoint: { kind: "https", origin: "https://api.openai.com", proxy },
      models: [model],
    };
    const { calls, run } = harness(profile, async input => {
      const wire = JSON.parse(new TextDecoder().decode(input.body)) as Record<string, unknown>;
      if ("temperature" in wire || "max_tokens" in wire || "n" in wire) {
        return response({ error: { code: "unsupported_parameter", param: "temperature" } }, 400);
      }
      return completion(input);
    });

    expect(await run()).toMatchObject({ state: "supported", reason: "verified-json-object" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.proxy).toEqual(proxy);
    expect("target" in calls[0]! ? calls[0]!.target.href : undefined).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(new TextDecoder().decode(calls[0]!.body));
    expect(body).toMatchObject({
      model: "gpt-6.2-sol", max_completion_tokens: 2048, response_format: { type: "json_object" }, stream: false,
    });
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("n");
  });
  it.each(["gpt-6.1-sol", "gpt-6.1-terra", "gpt-5.6-sol", "chat-latest", "o3-mini"])(
    "verifies %s with a single compatible OpenAI request", async modelId => {
      const original = profileFor("openai");
      const profile = { ...original, models: [{ ...original.models[0]!, model_id: modelId }] };
      const { calls, run } = harness(profile, async input => {
        const wire = JSON.parse(new TextDecoder().decode(input.body));
        if (wire.max_completion_tokens === undefined || "max_tokens" in wire || "n" in wire || "temperature" in wire) {
          return response({ error: { code: "unsupported_parameter", message: "unsupported parameter" } }, 400);
        }
        return completion(input);
      });
      expect((await run()).state).toBe("supported");
      expect(calls).toHaveLength(1);
    },
  );
  it("preserves the requested probe allowance with a declared low reasoning effort", async () => {
    const original = profileFor("openai");
    const profile: SafeProviderProfileV4 = {
      ...original,
      models: [{
        ...original.models[0]!, model_id: "gpt-6.2-astra",
        reasoning_capability: { schema_version: 1, dialect: "reasoning-effort", json_mode: "supported", efforts: ["low", "high"] },
      }],
    };
    const { calls, run } = harness(profile, async input => completion(input));
    const config: TextExecutionConfigV1 = {
      schema_version: 1, protocol: "chat-completions", response_format: "json", max_output_tokens: 2048,
      reasoning: { schema_version: 1, mode: "fast" },
    };
    expect(await run(new AbortController().signal, config)).toMatchObject({ state: "supported", execution_config: config });
    expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_completion_tokens: 2048, reasoning_effort: "low" });
  });
  it("keeps the compatible gateway request contract for the same model ID outside OpenAI", async () => {
    const original = profileFor("openai-compatible");
    const profile = { ...original, models: [{ ...original.models[0]!, model_id: "gpt-6.2-sol" }] };
    const { calls, run } = harness(profile, async input => completion(input));
    expect((await run()).state).toBe("supported");
    expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({
      model: "gpt-6.2-sol", max_tokens: 256, temperature: 0, n: 1,
    });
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
  it.each([
    ["openai", "unsupported_parameter", "reasoning_effort", "unsupported"],
    ["openai", "unsupported_parameter", "temperature", "unknown"],
    ["volcengine-agent-plan", "InvalidParameter", "reasoning_effort", "unsupported"],
  ] as const)("binds a %s rejection %s for %s to the inferred reasoning probe", async (templateId, code, param, state) => {
    const initial = profileFor(templateId);
    const model = templateId === "openai"
      ? initial.models[0]!
      : providerTemplateById(templateId).profile_defaults.models.find(entry => entry.capabilities.includes("text"))!;
    const h = harness({ ...initial, models: [model] }, async () => response({ error: { code, param } }, 400));
    const config: TextExecutionConfigV1 = { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode: "deep" } };
    expect(await h.run(new AbortController().signal, config)).toMatchObject({ state, reason: "parameter-rejected" });
    expect(h.calls).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(h.calls[0]!.body))).toMatchObject({ reasoning_effort: "high", response_format: { type: "json_object" } });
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
  const original = profileFor("openai-compatible");
  const model = { ...original.models[0]!, context_window_tokens, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, json_mode: "supported" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000 } };
  const profile = { ...original, models: [model] };
  const { calls, run } = harness(profile, async input => completion(input));
  const maximum = Math.floor(context_window_tokens / 4);
  const config = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning: { schema_version: 1 as const, mode: "deep" as const }, max_output_tokens: maximum };
  const observation = await run(new AbortController().signal, config);
  expect(observation.state).toBe("supported");
  expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_tokens: maximum, thinking: { type: "enabled", budget_tokens: maximum - 1 } });
  expect(observation.execution_fingerprint).toBe(modelCapabilityFingerprint(profile, model, config));
});

it("normalizes an explicit oversized probe configuration before fingerprinting the actual small-window request", async () => {
  const original = profileFor("openai-compatible");
  const model = { ...original.models[0]!, context_window_tokens: 8192, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, json_mode: "supported" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000 } };
  const profile = { ...original, models: [model] };
  const raw = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning: { schema_version: 1 as const, mode: "deep" as const }, max_output_tokens: 32768 };
  const { calls, run } = harness(profile, async input => completion(input));
  const observation = await run(new AbortController().signal, raw);
  const actual = { ...raw, max_output_tokens: 2048 };
  expect(observation).toMatchObject({ state: "supported", execution_config: actual, execution_fingerprint: modelCapabilityFingerprint(profile, model, actual) });
  expect(JSON.parse(new TextDecoder().decode(calls[0]!.body))).toMatchObject({ max_tokens: 2048, thinking: { type: "enabled", budget_tokens: 2047 } });
});

describe("planning verification failure reasons", () => {
  it.each([
    [400, "unsupported_parameter", "parameter-rejected"],
    [422, "unsupported_value", "parameter-rejected"],
    [404, "model_not_found", "model-unavailable"],
    [404, "not_found", "request-failed"],
    [503, "unsupported_parameter", "request-failed"],
    [403, "model_not_found", "authentication"],
    [429, "unsupported_parameter", "rate-limited"],
  ] as const)("classifies HTTP %s with code %s as %s", async (status, code, reason) => {
    const h = harness(profileFor("openai"), async () => response({ error: { code, message: "private upstream detail" } }, status));
    const observation = await h.run();
    expect(observation).toMatchObject({ state: "unknown", reason });
    expect(JSON.stringify(observation)).not.toContain("private upstream detail");
    expect(h.calls).toHaveLength(1);
  });

  it("identifies an actual network failure reported by the transport", async () => {
    const h = harness(profileFor("openai"), async () => {
      throw new ProviderOperationError({
        adapter: { id: "provider-core", version: "1.0.0" }, code: "NETWORK_UNAVAILABLE",
        correlation_id: "correlation_00000000000000000000000000", detail: "Provider operation failed",
        phase: "connect", provider_id: "provider-core", retryable: true,
      });
    });
    expect(await h.run()).toMatchObject({ state: "unknown", reason: "network-unavailable" });
    expect(h.calls).toHaveLength(1);
  });
});
