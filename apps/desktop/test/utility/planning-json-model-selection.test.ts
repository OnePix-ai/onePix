import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog } from "@onepix/provider-adapters";
import type { ModelDescriptor, ProviderConfigSnapshot, ProviderRegistryLease } from "@onepix/model-ports";
import { createAgentRuntimeFactory, creationModelIdentitySchema } from "../../src/utility/agent/runtime-factory.js";
import { loadProviderSettingsCatalog } from "../../src/main/provider-settings-catalog.js";

const adapter = { id: "openai-compatible", version: "1.0.0" };
const selection = (model_id: string) => ({ model_id, provider_id: "openai-compatible", profile_id: `provider_profile_${"a".repeat(26)}` });
function fixture(models: ReadonlyArray<{ id: string; json: boolean; capabilities?: ModelDescriptor["capabilities"] }>, planning?: string, textDefault?: string) {
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: textDefault ? { text: selection(textDefault) } : {},
    agent_defaults: planning ? { planning: selection(planning) } : {}, profiles: [{
      adapter, alias: "JSON selection", display_name: "JSON selection", provider_id: "openai-compatible", profile_id: selection("").profile_id,
      template_id: "openai-compatible", template_version: 1, enabled: true, config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
      endpoint: { kind: "https", origin: "https://example.test", proxy: null }, result_origins: ["https://example.test"],
      limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
      models: models.map(model => ({ adapter, model_id: model.id, provider_id: "openai-compatible", version: "1.0.0", verified: true,
        capabilities: model.capabilities ?? ["text"], input_modalities: ["text"], output_modalities: model.json ? ["text", "json"] : ["text"], parameter_schema: {} })),
    }],
  });
  return snapshotFixture(snapshot);
}

function snapshotFixture(snapshot: ProviderConfigSnapshot) {
  const state = { retained: 0, released: 0, restored: 0, resolved: [] as string[], generated: 0 };
  const unused = (): never => { throw Error("unrelated_provider_capability"); };
  let transform = (model: ModelDescriptor) => model;
  const lease = (source: ProviderConfigSnapshot): ProviderRegistryLease => ({
    snapshot: source, snapshot_id: source.snapshot_id, defaults: source.defaults, workflow_catalog: [],
    catalog: source.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model: transform(model) }))),
    retain: unused, release: () => { state.released++; }, resolveText: selected => {
      state.resolved.push(selected.model_id);
      return { generate: async () => { state.generated++; throw Error("unexpected_model_dispatch"); } };
    },
    resolveManagedText: unused, resolveTranscription: unused, resolveVision: unused, resolveImage: unused,
    videoInputRoles: unused, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused,
  });
  const factory = createAgentRuntimeFactory({ executionMode: "packaged", providerHost: {
    retainAgentCurrent: () => { state.retained++; return lease(snapshot); },
    restore: async original => { state.restored++; return lease(original); },
  } });
  return { factory, snapshot, state, transformCatalog(next: typeof transform) { transform = next; } };
}

it.each(["discovered", "stored"] as const)("inherits the current %s DeepSeek 1017 planning default with JSON authority", async source => {
  const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
    object: "list", data: [{ object: "model", id: "deepseek-v4.1-flash-1017" }],
  })));
  const profile = createProfileFromTemplate({ alias: "Current Token Plan", profile_id: selection("").profile_id, template_id: "aliyun-token-plan-personal" });
  const planning = { ...selection("deepseek-v4.1-flash-1017"), provider_id: "aliyun-token-plan" };
  const body = { schema_version: 6 as const, revision: 1, defaults: {}, agent_defaults: { planning },
    profiles: [{ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`,
      models: source === "stored" ? models.map(model => model.model_id === planning.model_id ? { ...model, output_modalities: ["text" as const] } : model) : models,
    }],
  };
  const f = snapshotFixture(createProviderConfigSnapshot(source === "stored" ? loadProviderSettingsCatalog(body) : body));

  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: planning,
    capability_catalog: expect.arrayContaining([expect.objectContaining({ model_id: "deepseek-v4.1-flash-1017", supports_structured_json: true })]),
  });
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(planning);
  creator?.release();
  expect(f.state.generated).toBe(0);
});

it("skips a verified text-only model when automatically selecting an Agent planning model", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }]);
  expect((await f.factory.selection())?.model_id).toBe("10-json");
  const planning = await f.factory.beginPlanning({ schema_version: 2, planning: null });
  expect(planning?.model_id).toBe("10-json"); planning?.release();
  const creator = await f.factory.beginCreation({ schema_version: 2, planning: null });
  expect(creator?.identity.selection).toEqual(selection("10-json")); creator?.release();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: ["10-json"], generated: 0 });
});

it("refuses an explicit text-only Agent model without silently replacing it", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }]);
  const explicit = { schema_version: 2 as const, planning: selection("00-text-only") };
  expect(await f.factory.selection(explicit)).toBeUndefined();
  expect(await f.factory.beginPlanning(explicit)).toBeUndefined();
  expect(await f.factory.beginCreation(explicit)).toBeUndefined();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: [], generated: 0 });
});

it("reports Agent unavailable when the only verified text model cannot produce JSON", async () => {
  const f = fixture([{ id: "00-text-only", json: false }], "00-text-only");
  expect(await f.factory.availability()).toEqual({ available: false, reason: "provider_unavailable" });
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.beginCreation()).toBeUndefined();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: [], generated: 0 });
});

it("requires JSON authority in both the pinned snapshot and the leased descriptor", async () => {
  const f = fixture([{ id: "00-text-only", json: false }]);
  f.transformCatalog(model => ({ ...model, output_modalities: ["text", "json"] }));
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.availability()).toEqual({ available: false, reason: "provider_unavailable" });
  expect(f.state.resolved).toEqual([]);
});

it("keeps an exact configured JSON planning default ahead of automatic alternatives", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }, { id: "20-json-default", json: true }], "20-json-default");
  expect((await f.factory.selection())?.model_id).toBe("20-json-default");
  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: selection("20-json-default") });
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("20-json-default")); creator?.release();
  expect(f.state.generated).toBe(0);
});

it("keeps valid task model choices available while rejecting a text-only global planning default", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }], "00-text-only");
  const available = await f.factory.availability();
  expect(available).toMatchObject({ available: true, planning_default: selection("00-text-only") });
  if (!available.available) throw Error("valid_task_override_hidden");
  expect(available.capability_catalog.find(model => model.model_id === "00-text-only")?.supports_structured_json).toBe(false);
  expect(available.capability_catalog.find(model => model.model_id === "10-json")?.supports_structured_json).toBe(true);
  expect(await f.factory.selection()).toBeUndefined();
  expect((await f.factory.selection({ schema_version: 2, planning: null }))?.model_id).toBe("10-json");
  expect((await f.factory.selection({ schema_version: 2, planning: selection("10-json") }))?.model_id).toBe("10-json");
  expect(f.state.generated).toBe(0);
});

it("refuses to restore an old text-only creation model instead of changing its pinned identity", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }]);
  const exact = selection("00-text-only");
  const identity = creationModelIdentitySchema.parse({ schema_version: 1, selection: exact, provider_snapshot: f.snapshot, snapshot_id: f.snapshot.snapshot_id,
    model_digest: createHash("sha256").update(`${exact.profile_id}\0${exact.provider_id}\0${exact.model_id}\0${f.snapshot.snapshot_id}`).digest("hex") });
  await expect(f.factory.restoreCreation(identity)).rejects.toThrow("creation_model_unavailable");
  expect(f.state).toMatchObject({ retained: 0, restored: 1, released: 1, resolved: [], generated: 0 });
});

it("refuses an exact text execution model without JSON instead of using another model", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }], "10-json", "10-json");
  const overrides = { schema_version: 2 as const, execution: { text: selection("00-text-only") } };
  expect(await f.factory.selection(overrides)).toBeUndefined();
  expect(await f.factory.beginPlanning(overrides)).toBeUndefined();
  expect(f.state).toMatchObject({ resolved: [], generated: 0 });
});

it("requires explicit Automatic or a valid exact choice to bypass an invalid text execution default", async () => {
  const f = fixture([{ id: "00-text-only", json: false }, { id: "10-json", json: true }], "10-json", "00-text-only");
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.beginPlanning()).toBeUndefined();
  const available = await f.factory.availability();
  expect(available).toMatchObject({ available: true, capability_defaults: { text: selection("00-text-only") } });
  const automatic = await f.factory.selection({ schema_version: 2, execution: { text: null } });
  expect(automatic?.resolved_model_policy).toMatchObject({ schema_version: 2, execution: {}, automatic_execution: expect.arrayContaining(["text"]) });
  expect(automatic?.capability_catalog.map(model => model.model_id)).toEqual(["10-json"]);
  const exact = await f.factory.selection({ schema_version: 2, execution: { text: selection("10-json") } });
  expect(exact?.resolved_model_policy.execution.text).toEqual(selection("10-json"));
  expect(f.state.generated).toBe(0);
});

it("exposes only JSON-capable text execution choices to creator proposals while preserving other capabilities", async () => {
  const f = fixture([{ id: "00-text-only", json: false, capabilities: ["image", "text"] }, { id: "10-json", json: true }], "10-json", "00-text-only");
  const creator = (await f.factory.beginCreation())!;
  const inputs = creator.executionInputs();
  expect(inputs.capability_catalog.find(model => model.model_id === "00-text-only")?.capabilities).toEqual(["image"]);
  expect(inputs.capability_catalog.find(model => model.model_id === "10-json")?.capabilities).toEqual(["text"]);
  expect(inputs.capability_defaults.text).toBeUndefined();
  creator.release();
  const available = await f.factory.availability();
  expect(available.available && available.capability_catalog.find(model => model.model_id === "00-text-only")?.capabilities).toEqual(["image", "text"]);
  expect(f.state.generated).toBe(0);
});
