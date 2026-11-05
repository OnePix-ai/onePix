import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createProfileFromTemplate, createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { createAtomicFileAdapter } from "../src/internal/main/atomic-file-adapter.js";
import { loadProviderSettingsCatalog } from "../src/internal/main/provider-settings-catalog.js";
import { PersistentProviderSettingsService } from "../src/internal/main/provider-settings-service.js";

function unsupportedSettings(withDefault: boolean, capability: "embedding" | "realtime-speech" = "embedding") {
  const profile = createProfileFromTemplate({ alias: "Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: capability === "embedding" ? "volcengine-agent-plan" : "aliyun-token-plan-personal" });
  const realtime = capability === "realtime-speech";
  const model = { adapter: profile.adapter, provider_id: profile.provider_id, model_id: realtime ? "qwen-audio-3.0-realtime-plus" : "doubao-embedding-vision", version: profile.models[0]!.version, verified: true, capabilities: [capability], input_modalities: realtime ? ["text", "audio"] : ["text"], output_modalities: realtime ? ["text", "audio"] : ["json"], parameter_schema: { type: "object", properties: {}, additionalProperties: false } };
  return { schema_version: 6, revision: 17, profiles: [{ ...profile, models: [...profile.models, model] }], defaults: withDefault ? { [capability]: { provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: model.model_id } } : {}, agent_defaults: {} };
}

it.each(["embedding", "realtime-speech", "future-capability"] as const)("ignores unsupported %s catalog entries and defaults without changing the input", capability => {
  const input = unsupportedSettings(true, capability === "embedding" ? "embedding" : "realtime-speech");
  if (capability === "future-capability") {
    const last = input.profiles[0]!.models.at(-1)!;
    Object.assign(last, { model_id: "future-provider-model", capabilities: [capability] });
    Object.assign(input, { defaults: { [capability]: {} } });
  }
  const original = structuredClone(input);
  const loaded = loadProviderSettingsCatalog(input);
  expect(loaded.defaults).toEqual({});
  expect(loaded.profiles[0]?.models.map(model => model.model_id)).toEqual(input.profiles[0]!.models.slice(0, -1).map(model => model.model_id));
  expect(input).toEqual(original);
});

it.each(["embedding", "realtime-speech"] as const)("opens a saved catalog with an unsupported %s entry and keeps the original file bytes", async capability => {
  const root = await mkdtemp(join(tmpdir(), "onepix-current-provider-contract-"));
  try {
    const file = createAtomicFileAdapter(root, "providers.json");
    const original = new TextEncoder().encode(JSON.stringify(unsupportedSettings(true, capability)));
    await file.writeNewAtomic(original);
    const service = await PersistentProviderSettingsService.create({
      file, createSnapshot: createProviderConfigSnapshot, credentials: { configured: async () => true },
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: (): never => { throw Error("Unsupported data must not initialize new profiles"); },
    });
    expect(service.current()).toMatchObject({ revision: 17, defaults: {}, profiles: [{ alias: "Plan" }] });
    expect(service.current().profiles[0]!.models.every(model => !model.capabilities.some(value => String(value) === capability))).toBe(true);
    expect(new Uint8Array(await readFile(join(root, "providers.json")))).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("preserves a supported model with extra metadata and keeps validating recognized fields", () => {
  const input = unsupportedSettings(false, "realtime-speech");
  const profile = input.profiles[0]!;
  const model = profile.models[0]!;
  const catalog = {
    ...input, unused_catalog_option: true,
    profiles: [{ ...profile, unused_profile_option: true,
      config: { ...profile.config, misspelled_option: true },
      endpoint: { ...profile.endpoint, misspelled_origin: "ignored" },
      limits: { ...profile.limits, misspelled_timeout: 1 },
      models: [
      { ...model, unused_model_option: true, capabilities: [...model.capabilities, "future-capability"] }, ...profile.models.slice(1),
    ] }],
  };
  const loaded = loadProviderSettingsCatalog(catalog);
  expect(loaded).not.toHaveProperty("unused_catalog_option");
  expect(loaded.profiles[0]).not.toHaveProperty("unused_profile_option");
  expect(loaded.profiles[0]!.config).toEqual(profile.config);
  expect(loaded.profiles[0]!.endpoint).toEqual(profile.endpoint);
  expect(loaded.profiles[0]!.limits).toEqual(profile.limits);
  expect(loaded.profiles[0]!.models[0]).not.toHaveProperty("unused_model_option");
  expect(loaded.profiles[0]!.models[0]!.capabilities).toEqual(model.capabilities);
  expect(() => loadProviderSettingsCatalog({ ...catalog, profiles: [{ ...catalog.profiles[0], credential_kind: "invalid" }] })).toThrow();
});
