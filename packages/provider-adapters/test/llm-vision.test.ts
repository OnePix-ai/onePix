import { describe, expect, it, vi } from "vitest";
import { generationResourceRefSchema, type SafeProviderProfileV4 } from "@onepix/model-ports";
import {
  arkAgentPlanManualModelDescriptor, createArkAgentPlanBindings, createArkAgentPlanRegistration,
  createLlmRegistration, createOpenAiCompatibleRegistration, createProfileFromTemplate,
  createProviderConfigSnapshot, ImmutableProviderRegistrySnapshot, llmProtocolBindingForProfile,
  modelCapabilityFingerprint, ProviderConcurrencyRegistry, type ProviderAdapterContext,
} from "../src/index.js";
import type { ProviderHttpRequestInput } from "../src/http/contracts.js";
import { createProviderMediaHttpBoundary } from "../src/node/utility-media-http-boundary.js";
import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";

const task_id = "task_01j00000000000000000000000";
const resource = generationResourceRefSchema.parse({
  task_id, id: "res_01j00000000000000000000000", schema_version: 1, digest: "a".repeat(64),
});
const signal = new AbortController().signal;

function harness(template_id: string, model_id: string, options: {
  content?: string;
  json?: boolean;
  noResources?: boolean;
} = {}) {
  const base = createProfileFromTemplate({ alias: "Photos", template_id, profile_id: "provider_profile_01j00000000000000000000000" });
  const plan = template_id === "volcengine-agent-plan";
  const current: SafeProviderProfileV4 = {
    ...base, enabled: true,
    ...(base.credential_kind !== "none" && { credential_ref: "credential_01j00000000000000000000000" }),
    ...(template_id === "cloudflare-workers-ai" && { config: { ...base.config, account_id: "images" } }),
    ...(template_id === "azure-openai" && { endpoint: { kind: "https", origin: "https://pictures.openai.azure.com", proxy: null } }),
    models: [{
      ...(plan ? arkAgentPlanManualModelDescriptor(model_id, "text") : base.models[0]!),
      model_id, verified: true, capabilities: ["text", "vision"], input_modalities: ["text", "image"],
      ...((plan || ["volcengine-ark", "cloudflare-workers-ai", "azure-openai", "openai-compatible"].includes(template_id))
        && { vision_override: true }),
    }],
  };
  const profile: SafeProviderProfileV4 = options.json ? withJsonObjectEvidence(current) : plan ? {
    ...current,
    models: current.models.map(model => ({
      ...model, capability_observations: [{
        schema_version: 1, feature: "vision", state: "unsupported", source: "probe", reason: "unsupported-image-input",
        observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(current, model),
      }],
    })),
  } : current;
  const selection = { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id };
  const snapshot = createProviderConfigSnapshot({
    schema_version: 6, profiles: [profile], defaults: { vision: selection, text: selection }, agent_defaults: {}, revision: 1,
  });
  const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const request = vi.fn(async (_input: ProviderHttpRequestInput) => ({
    status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      id: "response", object: "chat.completion", created: 1, model: "reported-provider-model",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: options.content ?? "Blue sky." } }],
    })),
  }));
  const http = { request } as unknown as ProviderAdapterContext["http"];
  const boundary = createProviderMediaHttpBoundary();
  const grant = boundary.grantIssuer.issue({
    kind: "image", filename: "sky.png", byte_length: 3, content_type: "image/png",
    async *open() { yield Uint8Array.of(1, 2, 3); },
  });
  const resolve = vi.fn(async () => ({ grant, filename: grant.filename, content_type: grant.content_type, size: grant.byte_length }));
  const deps = { http, clock, concurrency, snapshot_id: snapshot.snapshot_id, ...(!options.noResources && { resources: { resolve } }) };
  const registration = plan ? createArkAgentPlanRegistration(profile, createArkAgentPlanBindings(profile), deps)
    : template_id === "openai-compatible"
    ? createOpenAiCompatibleRegistration(profile, deps)
    : createLlmRegistration(profile, llmProtocolBindingForProfile(profile), deps);
  const registry = new ImmutableProviderRegistrySnapshot({
    snapshot, concurrency, http, registrations: [registration],
    invocation_scopes_by_profile: { [profile.profile_id]: ["agent-interactive", "direct"] },
  });
  const input = {
    task_id, selection, prompt: "Describe the scene.", response_format: "text", temperature: 0.7,
    correlation_id: "correlation_00000000000000000000000000", max_output_tokens: 128,
  } as const;
  return { input, request, resolve, registry, vision: registry.resolveVision(selection) };
}

describe("chat vision registrations", () => {
  it.each([
    ["alibaba-qwen", "qwen4-max", "/compatible-mode/v1/chat/completions"],
    ["volcengine-ark", "ep-12345678", "/api/v3/chat/completions"],
    ["volcengine-agent-plan", "manual-image-id", "/api/plan/v3/chat/completions"],
    ["ollama", "qwen3-vl:8b", "/v1/chat/completions"],
    ["openai-compatible", "custom/model:beta", "/v1/chat/completions"],
    ["cloudflare-workers-ai", "@cf/vendor/vision", "/client/v4/accounts/images/ai/v1/chat/completions"],
    ["azure-openai", "my-deployment", "/openai/v1/chat/completions"],
  ])("uses the same owned image for %s vision analysis and Agent chat", async (template, id, path) => {
    const { input, request, registry, vision } = harness(template, id);
    expect(request).not.toHaveBeenCalled();
    await expect(vision.analyze({ ...input, inputs: [{ kind: "image", resource }] }, signal))
      .resolves.toMatchObject({ response: "Blue sky.", reported_model_id: "reported-provider-model" });
    await expect(registry.resolveText(input.selection).generateWithImages!({ ...input, images: [resource] }, signal))
      .resolves.toMatchObject({ response: "Blue sky." });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [wire] of request.mock.calls) {
      expect(wire).toMatchObject({ redirectPolicy: "reject", target: { pathname: path } });
      expect(JSON.parse(new TextDecoder().decode(wire.body))).toMatchObject({
        model: id, messages: [{ role: "user", content: [
          { type: "text", text: input.prompt }, { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
        ] }],
      });
    }
  });

  it.each([["alibaba-qwen", "kimi/kimi-k3.1-pro"], ["volcengine-ark", "kimi-k3-1-pro-261024"], ["moonshot", "kimi-k2.5"]])(
    "keeps the provider temperature for Kimi images on %s", async (template, id) => {
      const { input, request, vision } = harness(template, id);
      await vision.analyze({ ...input, inputs: [{kind: "image", resource}] }, signal);
      const wire = request.mock.calls[0]![0];
      expect(JSON.parse(new TextDecoder().decode(wire.body))).not.toHaveProperty("temperature");
    },
  );

  it.each([false, true])("validates structured output with native JSON evidence %s", async json => {
    const { input, vision, request } = harness("openai-compatible", "my-model", { json, content: '{"color":"blue"}' });
    await expect(vision.analyze({ ...input, inputs: [{ kind: "image", resource }], response_format: "json" }, signal))
      .resolves.toMatchObject({ response: { color: "blue" }, response_format: "json" });
    const body = JSON.parse(new TextDecoder().decode(request.mock.calls[0]![0].body));
    expect(body.response_format).toEqual(json ? { type: "json_object" } : undefined);
    if (!json) expect(body.messages[0].content[0].text).toMatch(/JSON/u);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid fallback JSON without retrying the image", async () => {
    const { input, vision, request } = harness("openai-compatible", "my-model");
    await expect(vision.analyze({ ...input, inputs: [{ kind: "image", resource }], response_format: "json" }, signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("preserves cancellation before an image is read", async () => {
    const { input, vision, request, resolve } = harness("openai-compatible", "my-model");
    await expect(vision.analyze({ ...input, inputs: [{ kind: "image", resource }] }, AbortSignal.abort()))
      .rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(resolve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])("keeps video, excess images and missing resources off the wire (missing %s)", async noResources => {
    const { input, vision, request, resolve } = harness("openai-compatible", "my-model", { noResources });
    const image = { kind: "image", resource } as const;
    const unavailable = { failure: { code: "CAPABILITY_UNAVAILABLE" } };
    await expect(vision.analyze({ ...input, inputs: [{ kind: "video", resource }] }, signal)).rejects.toMatchObject(unavailable);
    await expect(vision.analyze({ ...input, inputs: Array(9).fill(image) }, signal)).rejects.toMatchObject(unavailable);
    if (noResources) await expect(vision.analyze({ ...input, inputs: [image] }, signal)).rejects.toMatchObject(unavailable);
    expect(request).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});
