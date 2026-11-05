import { expect, it } from "vitest";
import { ipcContract, rendererCapabilityCatalogValueSchema } from "@onepix/contracts";

const selection = { profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "fixture", model_id: "fixture-model" };

it("rejects realtime defaults in current settings and renderer catalog contracts", () => {
  const settings = { agent_defaults: {}, defaults: { "realtime-speech": selection } };
  expect(ipcContract["provider:global-model-settings-set"].request.safeParse(settings).success).toBe(false);
  expect(rendererCapabilityCatalogValueSchema.safeParse({ defaults: settings.defaults, entries: [] }).success).toBe(false);
});

it("retains speech and transcription defaults in current settings and renderer catalogs", () => {
  const settings = { agent_defaults: {}, defaults: { speech: selection, transcription: selection } };
  expect(ipcContract["provider:global-model-settings-set"].request.safeParse(settings).success).toBe(true);
  expect(rendererCapabilityCatalogValueSchema.safeParse({ defaults: settings.defaults, entries: [] }).success).toBe(true);
});
