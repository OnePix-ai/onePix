import { expect, it } from "vitest";
import { credentialPlacementSchema, credentialPurposeSchema, modelDescriptorSchema, safeProviderProfileV4Schema } from "@onepix/model-ports";
import { createProfileFromTemplate, providerTemplateById, assertProfileMatchesProviderTemplate } from "../src/index.js";
import { ARK_AGENT_PLAN_CATALOG_VERSION } from "../src/ark-agent-plan/catalog.js";

const profile = () => createProfileFromTemplate({ alias: "Plan", profile_id: "provider_profile_01j00000000000000000000000", template_id: "volcengine-agent-plan" });
const pending = () => ({ adapter: profile().adapter, provider_id: "volcengine-agent-plan", version: ARK_AGENT_PLAN_CATALOG_VERSION, model_id: "official-future-model", catalog_status: "pending" as const, capabilities: [], input_modalities: [], output_modalities: [], parameter_schema: { type: "object", properties: {}, additionalProperties: false }, verified: false });

it("retains catalog credential references only in the dedicated Ark profile slot", () => {
  const current = profile(), model_catalog_credential_ref = "credential_01j00000000000000000000000";
  expect(safeProviderProfileV4Schema.parse({ ...current, model_catalog_credential_ref })).toHaveProperty("model_catalog_credential_ref", model_catalog_credential_ref);
  expect(() => safeProviderProfileV4Schema.parse({ ...current, provider_id: "other", model_catalog_credential_ref })).toThrow();
});

it("keeps unclassified official models visible but ineligible instead of inventing a text capability", () => {
  expect(modelDescriptorSchema.parse(pending())).toMatchObject({ capabilities: [], input_modalities: [], output_modalities: [], verified: false, catalog_status: "pending" });
  expect(() => modelDescriptorSchema.parse({ ...pending(), verified: true })).toThrow();
  expect(() => modelDescriptorSchema.parse({ ...pending(), catalog_status: "available" })).toThrow();
});

it("admits mixed pinned catalogs without changing known model protocols or promoting unknown models", () => {
  const current = profile(), template = { ...providerTemplateById(current.template_id), model_catalog: { descriptor_source: "pinned" as const, mode: "refreshable" as const, max_models: 10000 as const } };
  expect(assertProfileMatchesProviderTemplate({ ...current, models: [...current.models, pending()] }, template).models.at(-1)?.capabilities).toEqual([]);
  expect(() => assertProfileMatchesProviderTemplate({ ...current, models: [...current.models, { ...pending(), capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text"] }] }, template)).toThrow();
});

it("closes catalog signing and official speech header credential purposes", () => {
  expect(credentialPurposeSchema.parse({ kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: profile().profile_id }).kind).toBe("provider-model-catalog");
  expect(() => credentialPurposeSchema.parse({ kind: "provider-model-catalog", authorization: "bearer", provider_id: "volcengine-agent-plan", profile_id: profile().profile_id })).toThrow();
  expect(credentialPlacementSchema.parse({ kind: "header-api-key", name: "x-api-key" })).toEqual({ kind: "header-api-key", name: "x-api-key" });
  expect(credentialPlacementSchema.parse({ kind: "volcengine-v4-hmac-sha256" })).toEqual({ kind: "volcengine-v4-hmac-sha256" });
});

it("loads retained Plan profiles with the old known models and adds only the missing personal edition", () => {
  const current = profile(), { model_catalog_edition: _edition, ...config } = current.config;
  const original = { ...current, config, models: current.models.filter(model => model.version === "2026-10-27"), credential_ref: "credential_01j00000000000000000000000" };
  const normalized = assertProfileMatchesProviderTemplate(original, providerTemplateById(current.template_id));
  expect(normalized.config).toEqual({ ...config, model_catalog_edition: "personal" });
  expect(normalized.models).toEqual(original.models);expect(normalized.credential_ref).toBe(original.credential_ref);
});
