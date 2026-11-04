import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createProfileFromTemplate, createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { createAtomicFileAdapter } from "../src/internal/main/atomic-file-adapter.js";
import { loadProviderSettingsCatalog } from "../src/internal/main/provider-settings-catalog.js";
import { PersistentProviderSettingsService } from "../src/internal/main/provider-settings-service.js";

function unsupportedSettings(withDefault: boolean) {
  const profile = createProfileFromTemplate({ alias: "Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: "volcengine-agent-plan" });
  const model = { adapter: profile.adapter, provider_id: profile.provider_id, model_id: "doubao-embedding-vision", version: "2026-11-05", verified: true, capabilities: ["embedding"], input_modalities: ["text"], output_modalities: ["json"], parameter_schema: { type: "object", properties: {}, additionalProperties: false } };
  return { schema_version: 6, revision: 17, profiles: [{ ...profile, models: [...profile.models, model] }], defaults: withDefault ? { embedding: { provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: model.model_id } } : {}, agent_defaults: {} };
}

it.each([false, true])("rejects unsupported vector settings without migrating the input (default=%s)", withDefault => {
  const input = unsupportedSettings(withDefault), original = structuredClone(input);
  expect(() => loadProviderSettingsCatalog(input)).toThrow();
  expect(input).toEqual(original);
});

it("does not rewrite or reset a saved file whose contract is unsupported", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-current-provider-contract-"));
  try {
    const file = createAtomicFileAdapter(root, "providers.json");
    const original = new TextEncoder().encode(JSON.stringify(unsupportedSettings(true)));
    await file.writeNewAtomic(original);
    await expect(PersistentProviderSettingsService.create({
      file, createSnapshot: createProviderConfigSnapshot, credentials: { configured: async () => true },
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: (): never => { throw Error("Unsupported data must not initialize new profiles"); },
    })).rejects.toThrow();
    expect(new Uint8Array(await readFile(join(root, "providers.json")))).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});
