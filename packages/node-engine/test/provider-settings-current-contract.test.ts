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

it.each([false, true])("rejects unsupported vector settings without migrating the input (default=%s)", withDefault => {
  const input = unsupportedSettings(withDefault), original = structuredClone(input);
  expect(() => loadProviderSettingsCatalog(input)).toThrow();
  expect(input).toEqual(original);
});

it.each(["embedding", "realtime-speech"] as const)("does not rewrite or reset a saved file whose %s contract is unsupported", async capability => {
  const root = await mkdtemp(join(tmpdir(), "onepix-current-provider-contract-"));
  try {
    const file = createAtomicFileAdapter(root, "providers.json");
    const original = new TextEncoder().encode(JSON.stringify(unsupportedSettings(true, capability)));
    await file.writeNewAtomic(original);
    await expect(PersistentProviderSettingsService.create({
      file, createSnapshot: createProviderConfigSnapshot, credentials: { configured: async () => true },
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: (): never => { throw Error("Unsupported data must not initialize new profiles"); },
    })).rejects.toThrow();
    expect(new Uint8Array(await readFile(join(root, "providers.json")))).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([false, true])("rejects unsupported realtime settings without migrating the input (default=%s)", withDefault => {
  const input = unsupportedSettings(withDefault, "realtime-speech"), original = structuredClone(input);
  expect(() => loadProviderSettingsCatalog(input)).toThrow();
  expect(input).toEqual(original);
});
