import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { createProfileFromTemplate, modelCapabilityFingerprint, parseTokenPlanOpenAiModelCatalog } from "@onepix/provider-adapters";
import type { ModelDescriptor, ProviderConfigSnapshot, ProviderRegistryLease } from "@onepix/model-ports";
import { createAgentRuntimeFactory, creationModelIdentitySchema } from "../../src/utility/agent/runtime-factory.js";
import { loadProviderSettingsCatalog } from "../../src/main/provider-settings-catalog.js";

const adapter = { id: "openai-compatible", version: "1.0.0" };
const selection = (model_id: string) => ({ model_id, provider_id: "openai-compatible", profile_id: `provider_profile_${"a".repeat(26)}` });
function fixture(models: ReadonlyArray<{ id: string; state?: "supported" | "unsupported"; jsonHint?: boolean; capabilities?: ModelDescriptor["capabilities"]; verified?: boolean; pending?: boolean }>, planning?: string, textDefault?: string) {
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: textDefault ? { text: selection(textDefault) } : {},
    agent_defaults: planning ? { planning: selection(planning) } : {}, profiles: [{
      adapter, alias: "JSON selection", display_name: "JSON selection", provider_id: "openai-compatible", profile_id: selection("").profile_id,
      template_id: "openai-compatible", template_version: 1, enabled: true, config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
      endpoint: { kind: "https", origin: "https://example.test", proxy: null }, result_origins: ["https://example.test"],
      limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
      models: models.map(model => ({ adapter, model_id: model.id, provider_id: "openai-compatible", version: "1.0.0", verified: model.verified ?? true, ...(model.pending ? { catalog_status: "pending" as const } : {}),
        capabilities: model.capabilities ?? ["text"], input_modalities: ["text"], output_modalities: model.jsonHint ? ["text", "json"] : ["text"], parameter_schema: {} })),
    }],
  });
  const profile = snapshot.profiles[0]!;
  const proven = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: snapshot.defaults, agent_defaults: snapshot.agent_defaults,
    profiles: [{ ...profile, models: profile.models.map(model => {
      const state = models.find(input => input.id === model.model_id)?.state;
      return state === undefined ? model : { ...model, capability_observations: [{
        schema_version: 1, feature: "json_object", state, source: "probe",
        execution_fingerprint: modelCapabilityFingerprint(profile, model), observed_at: "2026-10-22T00:00:00.000Z",
        reason: state === "supported" ? "verified-json-object" : "unsupported-response-format",
      }] };
    }) }],
  });
  return snapshotFixture(proven);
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

it.each(["discovered", "stored"] as const)("keeps a %s DeepSeek planning default pending without actual proof", async source => {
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
    capability_catalog: expect.arrayContaining([expect.objectContaining({ model_id: "deepseek-v4.1-flash-1017", planning_capability: "unknown", supports_structured_json: false })]),
  });
  const creator = await f.factory.beginCreation();
  expect(creator).toBeUndefined();
  creator?.release();
  expect(f.state.generated).toBe(0);
});

it("skips a verified text-only model when automatically selecting an Agent planning model", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }]);
  expect((await f.factory.selection())?.model_id).toBe("10-json");
  const planning = await f.factory.beginPlanning({ schema_version: 2, planning: null });
  expect(planning?.model_id).toBe("10-json"); planning?.release();
  const creator = await f.factory.beginCreation({ schema_version: 2, planning: null });
  expect(creator?.identity.selection).toEqual(selection("10-json")); creator?.release();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: ["10-json"], generated: 0 });
});

it("refuses an explicit text-only Agent model without silently replacing it", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }]);
  const explicit = { schema_version: 2 as const, planning: selection("00-text-only") };
  expect(await f.factory.selection(explicit)).toBeUndefined();
  expect(await f.factory.beginPlanning(explicit)).toBeUndefined();
  expect(await f.factory.beginCreation(explicit)).toBeUndefined();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: [], generated: 0 });
});

it("keeps Agent configuration available while the only planning model is pending", async () => {
  const f = fixture([{ id: "00-text-only" }], "00-text-only");
  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: selection("00-text-only") });
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.beginCreation()).toBeUndefined();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: [], generated: 0 });
});

it("requires JSON authority in both the pinned snapshot and the leased descriptor", async () => {
  const f = fixture([{ id: "00-text-only", state: "supported" }]);
  f.transformCatalog(model => ({ ...model, capability_observations: undefined, output_modalities: ["text", "json"] }));
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.availability()).toMatchObject({ available: true, capability_catalog: [expect.objectContaining({ planning_capability: "unknown" })] });
  expect(f.state.resolved).toEqual([]);
});

it("keeps an exact configured JSON planning default ahead of automatic alternatives", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }, { id: "20-json-default", state: "supported" }], "20-json-default");
  expect((await f.factory.selection())?.model_id).toBe("20-json-default");
  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: selection("20-json-default") });
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("20-json-default")); creator?.release();
  expect(f.state.generated).toBe(0);
});

it("keeps valid task model choices available while rejecting a text-only global planning default", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "00-text-only");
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
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }]);
  const exact = selection("00-text-only");
  const identity = creationModelIdentitySchema.parse({ schema_version: 1, selection: exact, provider_snapshot: f.snapshot, snapshot_id: f.snapshot.snapshot_id,
    model_digest: createHash("sha256").update(`${exact.profile_id}\0${exact.provider_id}\0${exact.model_id}\0${f.snapshot.snapshot_id}`).digest("hex") });
  await expect(f.factory.restoreCreation(identity)).rejects.toThrow("creation_model_unavailable");
  expect(f.state).toMatchObject({ retained: 0, restored: 1, released: 1, resolved: [], generated: 0 });
});

it("accepts an exact ordinary text execution model independently of JSON planning proof", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "10-json", "10-json");
  const overrides = { schema_version: 2 as const, execution: { text: selection("00-text-only") } };
  const selected = await f.factory.selection(overrides);
  expect(selected?.resolved_model_policy.execution.text).toEqual(selection("00-text-only"));
  const planning = await f.factory.beginPlanning(overrides);
  expect(planning?.model_id).toBe("10-json");
  planning?.release();
  expect(f.state.generated).toBe(0);
});

it("preserves an ordinary text execution default while allowing explicit Automatic", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "10-json", "00-text-only");
  expect((await f.factory.selection())?.resolved_model_policy.execution.text).toEqual(selection("00-text-only"));
  const available = await f.factory.availability();
  expect(available).toMatchObject({ available: true, capability_defaults: { text: selection("00-text-only") } });
  const automatic = await f.factory.selection({ schema_version: 2, execution: { text: null } });
  expect(automatic?.resolved_model_policy).toMatchObject({ schema_version: 2, execution: {}, automatic_execution: expect.arrayContaining(["text"]) });
  expect(automatic?.capability_catalog.map(model => model.model_id)).toEqual(["00-text-only", "10-json"]);
  expect(f.state.generated).toBe(0);
});

it("preserves plain text execution choices and defaults for creator proposals", async () => {
  const f = fixture([{ id: "00-text-only", capabilities: ["image", "text"] }, { id: "10-json", state: "supported" }], "10-json", "00-text-only");
  const creator = (await f.factory.beginCreation())!;
  const inputs = creator.executionInputs();
  expect(inputs.capability_catalog.find(model => model.model_id === "00-text-only")?.capabilities).toEqual(["image", "text"]);
  expect(inputs.capability_catalog.find(model => model.model_id === "10-json")?.capabilities).toEqual(["text"]);
  expect(inputs.capability_defaults.text).toEqual(selection("00-text-only"));
  creator.release();
  expect(f.state.generated).toBe(0);
});

it("keeps a pending configured model visible but rejects JSON modality hints as planning proof", async () => {
  const f = fixture([{ id: "arbitrary-current-model", jsonHint: true }], "arbitrary-current-model");
  expect(await f.factory.availability()).toMatchObject({
    available: true,
    planning_default: selection("arbitrary-current-model"),
    capability_catalog: [expect.objectContaining({ model_id: "arbitrary-current-model", planning_capability: "unknown", supports_structured_json: false })],
  });
  expect(await f.factory.beginPlanning()).toBeUndefined();
  expect(await f.factory.beginCreation()).toBeUndefined();
  expect(f.state).toMatchObject({ resolved: [], generated: 0 });
});


it("rejects bound unsupported proof and endpoint-stale proof without changing the configured choice", async () => {
  const unsupported = fixture([{ id: "unsupported", state: "unsupported", jsonHint: true }], "unsupported");
  expect(await unsupported.factory.availability()).toMatchObject({ available: true, capability_catalog: [expect.objectContaining({ planning_capability: "unsupported" })] });
  expect(await unsupported.factory.beginPlanning()).toBeUndefined();
  const supported = fixture([{ id: "supported", state: "supported" }], "supported");
  const stale = snapshotFixture(createProviderConfigSnapshot({ schema_version: 6, revision: 2, defaults: supported.snapshot.defaults, agent_defaults: supported.snapshot.agent_defaults,
    profiles: supported.snapshot.profiles.map(profile => ({ ...profile, endpoint: { kind: "https", origin: "https://changed.test", proxy: null }, result_origins: ["https://changed.test"] })),
  }));
  expect(await stale.factory.availability()).toMatchObject({ available: true, planning_default: selection("supported"), capability_catalog: [expect.objectContaining({ planning_capability: "unknown" })] });
  expect(await stale.factory.beginCreation()).toBeUndefined();
  expect(stale.state.generated).toBe(0);
});

it("admits exact custom text planning proof without promoting catalog identity or other capabilities",async()=>{
 const f=fixture([{id:"custom-model",verified:false,state:"supported",capabilities:["image","text"]}],"custom-model","custom-model");
 expect(f.snapshot.profiles[0]!.models[0]!.verified).toBe(false);
 expect(await f.factory.availability()).toMatchObject({available:true,capability_catalog:[expect.objectContaining({model_id:"custom-model",capabilities:["text"],planning_capability:"supported"})]});
 expect((await f.factory.selection())?.model_id).toBe("custom-model");
 const creator=await f.factory.beginCreation();expect(creator?.identity.selection.model_id).toBe("custom-model");creator?.release();
 expect(f.state.generated).toBe(0);
});
it("does not expose product catalog placeholders as available text candidates",async()=>{
 const f=fixture([{id:"pending-catalog",verified:false,pending:true}]);
 expect(await f.factory.selection()).toBeUndefined();
 expect(await f.factory.availability()).toMatchObject({available:false});
 expect(f.state.generated).toBe(0);
});

it("pins task thinking intent and context limits while keeping a new combination unknown until its actual request", async () => {
  const base = fixture([{ id: "declared-model" }], "declared-model").snapshot;
  const original = base.profiles[0]!;
  const descriptor = { ...original.models[0]!, context_window_tokens: 65536, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high", "max"] as const, json_mode: "supported" as const } };
  const profile = { ...original, models: [descriptor] };
  const model = { ...descriptor, capability_observations: [{ schema_version: 1 as const, feature: "json_object" as const, state: "supported" as const, source: "probe" as const, execution_fingerprint: modelCapabilityFingerprint(profile, descriptor), observed_at: "2026-10-22T00:00:00.000Z", reason: "verified-json-object" as const }] };
  const f = snapshotFixture(createProviderConfigSnapshot({ schema_version: 6, revision: 2, defaults: base.defaults, agent_defaults: base.agent_defaults, profiles: [{ ...profile, models: [model] }] }));
  const selected = await f.factory.selection({ schema_version: 2, reasoning_mode: "fast" });
  expect(selected).toMatchObject({ reasoning: { mode: "fast", effort: "high" }, context_window_tokens: 65536, resolved_model_policy: { reasoning_mode: "fast" } });
  const creator = await f.factory.beginCreation({ schema_version: 2, reasoning_mode: "fast" });
  expect(creator?.identity.reasoning_mode).toBe("fast");
  creator?.release();
  const restored = await f.factory.restoreCreation(creator!.identity);
  expect(restored.identity.reasoning_mode).toBe("fast");
  restored.release();
  expect(f.state.generated).toBe(0);
});
