import { describe, expect, it, vi } from "vitest";
import * as llmSnapshots from "../src/llm/runtime-snapshot.js";
import { modelCapabilityObservationV1Schema, modelCapabilityState, modelDescriptorSchema, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { buildLlmChatRequest, createProfileFromTemplate, llmProtocolBindingForProfile, modelCapabilityFingerprint, modelPlanningConfigurations, normalizeModelCapabilityEvidence, providerTemplateById, resolveModelCapability } from "@onepix/provider-adapters";

export function capabilityProfile(templateId = "openai"): SafeProviderProfileV4 {
  const template = providerTemplateById(templateId);
  const created = createProfileFromTemplate({ template_id: templateId, alias: "test", profile_id: "provider_profile_01j10000000000000000000000" });
  return { ...created, enabled: true, credential_ref: "credential_01j10000000000000000000000",
    models: [{ ...template.profile_defaults.models[0]!, model_id: "arbitrary-model-name" }] };
}
function proof(profile: SafeProviderProfileV4) {
  return { schema_version: 1 as const, feature: "json_object" as const, state: "supported" as const, source: "probe" as const,
    execution_fingerprint: modelCapabilityFingerprint(profile, profile.models[0]!), observed_at: "2026-10-22T00:00:00.000Z", reason: "verified-json-object" as const };
}

describe("bound model capability evidence", () => {
  it("rejects ordinary structured execution based only on copied catalog hints", () => {
    const profile = capabilityProfile();
    expect(() => buildLlmChatRequest(llmProtocolBindingForProfile(profile), profile, {
      correlation_id: "correlation_01j10000000000000000000000", task_id: "task_01j10000000000000000000000", max_output_tokens: 128,
      prompt: "JSON", response_format: "json", temperature: 0,
      selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: profile.models[0]!.model_id },
    }, { now_ms: 0, deadline_at_ms: 1000 })).toThrow();
  });
  it("treats arbitrary names and absent evidence as unknown", () => {
    const profile = capabilityProfile();
    expect(modelCapabilityState(profile.models[0]!, "json_object")).toBe("unknown");
    expect(resolveModelCapability(profile, profile.models[0]!, "json_object")).toBe("unknown");
  });
  it("keeps applicable proof across cosmetic, limits, enabled and unrelated model edits", () => {
    const profile = capabilityProfile(); const model = { ...profile.models[0]!, capability_observations: [proof(profile)] };
    const proven = { ...profile, models: [model] };
    const edited = { ...proven, alias: "renamed", display_name: "Renamed", enabled: false,
      limits: { ...profile.limits, concurrency: 8, total_timeout_ms: 120000 }, models: [model, { ...model, model_id: "another-model" }] };
    expect(resolveModelCapability(edited, model, "json_object")).toBe("supported");
    expect(modelCapabilityFingerprint(edited, model)).toBe(modelCapabilityFingerprint(profile, model));
    expect(modelCapabilityState(model, "json_schema")).toBe("unknown");
  });
  it("invalidates endpoint, route, model and credential changes without mutating historical proof", () => {
    const profile = capabilityProfile("oneapi"); const model = { ...profile.models[0]!, capability_observations: [proof(profile)] };
    for (const edited of [
      { ...profile, endpoint: { kind: "https" as const, origin: "https://other.example", proxy: null } },
      { ...profile, config: { ...profile.config, base_path: "/other" } },
      { ...profile, credential_ref: "credential_01j20000000000000000000000" },
      { ...profile, profile_id: "provider_profile_01j20000000000000000000000" },
    ]) expect(resolveModelCapability(edited, model, "json_object")).toBe("unknown");
    expect(resolveModelCapability(profile, { ...model, model_id: "different" }, "json_object")).toBe("unknown");
    const normalized = normalizeModelCapabilityEvidence({ ...profile, credential_ref: "credential_01j20000000000000000000000", models: [model] });
    expect(normalized.models[0]!.capability_observations).toBeUndefined();
    expect(model.capability_observations).toHaveLength(1);
  });
  it("fingerprints effective chat inputs rather than inert custom config or omitted defaults", () => {
    const profile = capabilityProfile("openai-compatible"); const model = profile.models[0]!;
    const implicit = { ...profile, config: {} };
    expect(modelCapabilityFingerprint(implicit, model)).toBe(modelCapabilityFingerprint({ ...profile, config: { base_path: "/v1", catalog_note: "unrelated" } }, model));
    expect(modelCapabilityFingerprint(implicit, model)).not.toBe(modelCapabilityFingerprint({ ...profile, config: { base_path: "/other" } }, model));
  });
  it("does not inspect the unrelated catalog when fingerprinting one execution binding", () => {
    const profile = capabilityProfile(); const model = profile.models[0]!;
    const inaccessibleCatalog = { ...profile, models: new Proxy([...profile.models], { ownKeys() { throw new Error("Unrelated catalog visited"); } }) };
    expect(modelCapabilityFingerprint(inaccessibleCatalog, model)).toBe(modelCapabilityFingerprint(profile, model));
  });
  it("returns unknown without inspecting execution bindings when the requested observation is absent", () => {
    const profile = capabilityProfile(); const model = profile.models[0]!;
    const inaccessibleBinding = new Proxy(profile, { getOwnPropertyDescriptor() { throw new Error("Execution binding visited"); } });
    expect(resolveModelCapability(inaccessibleBinding, model, "json_object")).toBe("unknown");
    const visionOnly = { ...model, capability_observations: [{ ...proof(profile), feature: "vision" as const }] };
    expect(resolveModelCapability(inaccessibleBinding, visionOnly, "json_object")).toBe("unknown");
  });
  it.each([false, true])("validates the full catalog only once during normalization (all models proven: %s)", (proven) => {
    const base = capabilityProfile();
    const models = Array.from({ length: 64 }, (_, index) => ({ ...base.models[0]!, model_id: `model-${String(index).padStart(3, "0")}` }));
    const profile = { ...base, models: proven ? models.map((model) => ({ ...model, capability_observations: [{ ...proof(base), execution_fingerprint: modelCapabilityFingerprint(base, model) }] })) : models };
    // Recorded before the bounded projection refactor: retained evidence must stay applicable.
    expect(modelCapabilityFingerprint(base, models[0]!)).toMatch(/^[a-f0-9]{64}$/u);
    const wholeProfileVisits = vi.spyOn(llmSnapshots, "pinLlmProfile");
    try {
      const normalized = normalizeModelCapabilityEvidence(profile);
      expect(wholeProfileVisits).toHaveBeenCalledTimes(1);
      expect(normalized.models).toHaveLength(models.length);
      for (const model of normalized.models) expect(model.capability_observations?.[0]?.state).toBe(proven ? "supported" : undefined);
      expect(profile.models[0]!.model_id).toBe("model-000");
    } finally { wholeProfileVisits.mockRestore(); }
  });
  it("rejects hostile binding and model accessors without invoking them", () => {
    const profile = capabilityProfile(); const model = profile.models[0]!; let reads = 0;
    const accessorBinding = Object.defineProperty({ ...profile }, "endpoint", { enumerable: true, get() { reads += 1; return profile.endpoint; } });
    expect(() => modelCapabilityFingerprint(accessorBinding, model)).toThrow();
    const accessorModel = Object.defineProperty({ ...model }, "capability_observations", { enumerable: true, get() { reads += 1; return []; } });
    expect(() => resolveModelCapability(profile, accessorModel, "json_object")).toThrow();
    expect(reads).toBe(0);
  });
  it("allows independent observations in canonical template descriptors and rejects duplicate features or unsafe reasons", () => {
    const profile = capabilityProfile(); const observation = proof(profile);
    expect(modelDescriptorSchema.safeParse({ ...profile.models[0]!, capability_observations: [observation] }).success).toBe(true);
    expect(modelDescriptorSchema.safeParse({ ...profile.models[0]!, capability_observations: [observation, observation] }).success).toBe(false);
    expect(modelCapabilityObservationV1Schema.safeParse({ ...observation, reason: "https://secret.example?token=secret" }).success).toBe(false);
  });
});

describe("reasoning execution combinations", () => {
  it("honors a saved override that always uses the provider default", () => {
    const profile = capabilityProfile();
    const model = { ...profile.models[0]!, reasoning_capability: { schema_version: 1 as const, dialect: "provider-default" as const } };
    expect(modelPlanningConfigurations({ ...profile, models: [model] }, model).deep.reasoning_effective).toMatchObject({
      mode: "deep", effective: "provider-default",
    });
  });

  it("projects and uses an already verified default when a provider rejects inferred thinking", () => {
    const profile = capabilityProfile();
    const original = profile.models[0]!;
    const reasoning = { schema_version: 1 as const, mode: "deep" as const };
    const config = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning };
    expect(modelCapabilityFingerprint(profile, original, config)).not.toBe(modelCapabilityFingerprint(profile, original));
    const rejection = {
      ...proof(profile),
      state: "unsupported" as const,
      reason: "parameter-rejected" as const,
      execution_config: config,
      execution_fingerprint: modelCapabilityFingerprint(profile, original, config),
    };
    const unverified = { ...original, capability_observations: [rejection] };
    expect(modelPlanningConfigurations(profile, unverified).deep.state).toBe("unsupported");
    const model = { ...original, capability_observations: [proof(profile), rejection] };
    const proven = { ...profile, models: [model] };
    expect(modelPlanningConfigurations(proven, model).deep).toMatchObject({
      state: "supported",
      reasoning_effective: { mode: "deep", effective: "provider-default", fallback: "provider-default" },
    });
    const request = { correlation_id: "correlation_01j10000000000000000000000", task_id: "task_01j10000000000000000000000", max_output_tokens: 32768,
      prompt: "Return JSON", response_format: "json" as const, temperature: 0, reasoning,
      selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: model.model_id } };
    const built = buildLlmChatRequest(llmProtocolBindingForProfile(proven), proven, request, { now_ms: 0, deadline_at_ms: 1000 });
    expect(JSON.parse(new TextDecoder().decode(built.body))).not.toHaveProperty("reasoning_effort");
    expect(modelPlanningConfigurations(proven, model).fast).toMatchObject({
      state: "unknown", reasoning_effective: { mode: "fast", effective: "low" },
    });
  });

  it("isolates proof by protocol, JSON mode and effective thinking controls", () => {
    const base = capabilityProfile();
    const model = { ...base.models[0]!, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high"] as const, json_mode: "supported" as const } };
    const profile = { ...base, models: [model] };
    const low = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning: { schema_version: 1 as const, mode: "fast" as const } };
    const high = { ...low, reasoning: { schema_version: 1 as const, mode: "deep" as const } };
    const fingerprint = modelCapabilityFingerprint(profile, model, low);
    expect(fingerprint).not.toBe(modelCapabilityFingerprint(profile, model, high));
    expect(fingerprint).not.toBe(modelCapabilityFingerprint(profile, { ...model, context_window_tokens: 65536 }, low));
    expect(fingerprint).not.toBe(modelCapabilityFingerprint(profile, model, { ...low, protocol: "responses" }));
    expect(fingerprint).not.toBe(modelCapabilityFingerprint(profile, model, { ...low, response_format: "text" }));
    const observation = { ...proof(profile), execution_config: low, execution_fingerprint: fingerprint };
    const proven = { ...model, capability_observations: [observation] };
    expect(resolveModelCapability(profile, proven, "json_object", low)).toBe("supported");
    expect(resolveModelCapability(profile, proven, "json_object", high)).toBe("unknown");
    expect(normalizeModelCapabilityEvidence({ ...profile, models: [proven] }).models[0]!.capability_observations).toHaveLength(1);
    expect(normalizeModelCapabilityEvidence({ ...profile, models: [{ ...proven, reasoning_capability: { ...model.reasoning_capability, efforts: ["medium"] } }] }).models[0]!.capability_observations).toBeUndefined();
  });
});

it("uses the actual requested JSON call to verify an unknown explicit thinking combination", () => {
  const profile = capabilityProfile();
  const request = { correlation_id: "correlation_01j10000000000000000000000", task_id: "task_01j10000000000000000000000", max_output_tokens: 128,
    prompt: "Return JSON", response_format: "json" as const, temperature: 0, reasoning: { schema_version: 1 as const, mode: "auto" as const, effort: "low" as const },
    selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: profile.models[0]!.model_id } };
  const built = buildLlmChatRequest(llmProtocolBindingForProfile(profile), profile, request, { now_ms: 0, deadline_at_ms: 1000 });
  expect(JSON.parse(new TextDecoder().decode(built.body as Uint8Array))).toMatchObject({ messages: [{ content: "Return JSON", role: "user" }], response_format: { type: "json_object" } });
});
