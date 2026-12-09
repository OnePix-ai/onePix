import { describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createArkAgentPlanBindings,
  createVolcengineArkBindings,
  arkAgentPlanManualModelDescriptor,
  arkAgentPlanPendingModelDescriptor,
  modelCapabilityFingerprint,
  createTokenPlanVideoBindings,
  listTokenPlanReviewedModelDescriptors,
  tokenPlanVideoParameterValidator,
  tokenPlanManualModelDescriptor,
} from "@onepix/provider-adapters";

import {
  loadProviderSettingsCatalog,
} from "../src/main/provider-settings-catalog.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
describe("loadProviderSettingsCatalog", () => {
  it.each([1, 2, 3])("rejects legacy version %s without migration", (version) => {
    expect(() => loadProviderSettingsCatalog({
      defaults: {},
      profiles: [],
      revision: 7,
      schema_version: version,
    })).toThrow();
  });

  it("returns strict version-5 settings unchanged", () => {
    const body = {
      agent_defaults: {},
      defaults: {},
      profiles: [createProfileFromTemplate({
        alias: "Production",
        profile_id: PROFILE_A,
        template_id: "openai-compatible",
      })],
      revision: 7,
      schema_version: 6,
    } as const;

    const loaded = loadProviderSettingsCatalog(body);

    expect(loaded).toEqual(body);
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it("upgrades the formerly unclassified HappyWan row in editable settings without modifying the original", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const model = { ...base.models[0]!, model_id: "happywan", capabilities: [], input_modalities: [], output_modalities: [] };
    const body = { schema_version: 6, revision: 3, defaults: {}, agent_defaults: {}, profiles: [{ ...base, models: [model] }] };
    expect(loadProviderSettingsCatalog(body).profiles[0]?.models[0]).toMatchObject({
      model_id: "happywan", verified: true, input_modalities: ["text", "image", "video", "audio"],
    });
    expect(body.profiles[0]?.models[0]?.verified).toBe(false);
  });

  it.each(["happywan", "happywan-prime-us"])("loads earlier manual text assignments without retaining a stale planning default for %s", modelId => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const old = { ...tokenPlanManualModelDescriptor("previously-unclassified", "text", true), model_id: modelId };
    const profile = { ...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [old] };
    const selection = {profile_id: PROFILE_A, provider_id: base.provider_id, model_id: modelId};
    const loaded = loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [profile], defaults: {text: selection}, agent_defaults: {planning: selection}});
    expect(loaded.profiles[0]?.models[0]?.capabilities).toEqual(modelId === "happywan" ? ["video"] : []);
    expect(loaded.defaults).toEqual({});
    expect(loaded.agent_defaults.planning).toBeUndefined();
  });

  it("adds the three HappyWan presets to an existing full Bailian catalog and preserves curated profiles", () => {
    const base = createProfileFromTemplate({alias: "Media", profile_id: PROFILE_A, template_id: "dashscope-media"});
    const original = base.models.filter(row => !row.model_id.startsWith("happywan"));
    const body = {schema_version: 6, revision: 5, defaults: {}, agent_defaults: {}, profiles: [{...base, models: original}]};
    const loaded = loadProviderSettingsCatalog(body);
    expect(loaded.profiles[0]!.models.map(row => row.model_id).filter(id => id.startsWith("happywan"))).toEqual(["happywan", "happywan-prime", "happywan-prime-us"]);
    const curated = {...base, models: original.slice(0, 2)};
    expect(loadProviderSettingsCatalog({...body, profiles: [curated]}).profiles[0]!.models).toEqual(curated.models);
    expect(body.profiles[0]!.models).toHaveLength(original.length);
  });

  it.each([
    ["volcengine-ark-media", "doubao-seedance-2-0-260128"],
    ["volcengine-agent-plan", "doubao-seedance-2.0"],
  ] as const)("adds reference video for editable %s while keeping retained protocol bindings reproducible", (templateId, modelId) => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: templateId});
    const current = base.models.find(model => model.model_id === modelId)!;
    const original = {...base, models: [{...current, input_modalities: current.input_modalities.filter(kind => kind !== "video")}]};
    const makeBindings = templateId === "volcengine-agent-plan" ? createArkAgentPlanBindings : createVolcengineArkBindings;
    const retained = makeBindings(original)[0]!.protocol;
    expect(retained.input_roles).not.toContain("reference_video");
    const body = {schema_version: 6, revision: 5, defaults: {}, agent_defaults: {}, profiles: [original]};
    const upgraded = loadProviderSettingsCatalog(body).profiles[0]!;
    expect(makeBindings(upgraded)[0]?.protocol.input_roles).toContain("reference_video");
    expect(makeBindings(original)[0]?.protocol.digest).toBe(retained.digest);
  });

  it.each([
    { missing: ["minimax-m4"] },
    { missing: ["glm-5.4", "minimax-m4"] },
  ])("updates the factory Ark catalog missing $missing and preserves a curated subset", ({missing}) => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "volcengine-agent-plan"});
    const original = base.models.filter(row => !missing.includes(row.model_id));
    const body = {schema_version: 6, revision: 5, defaults: {}, agent_defaults: {}, profiles: [{...base, models: original}]};
    expect(loadProviderSettingsCatalog(body).profiles[0]!.models).toEqual(base.models);
    for (const modelId of missing) expect(base.models.some(row => row.model_id === modelId)).toBe(true);
    const curated = {...base, models: original.slice(0, 2)};
    expect(loadProviderSettingsCatalog({...body, profiles: [curated]}).profiles[0]!.models).toEqual(curated.models);
    const edited = { ...base, models: [...original].sort((left, right) => left.model_id.localeCompare(right.model_id, "en")) };
    expect(loadProviderSettingsCatalog({...body, profiles: [edited]}).profiles[0]!.models).toEqual(edited.models);
    expect(original.some(row => missing.includes(row.model_id))).toBe(false);
  });

  describe.each([["glm-5.4", 1_024_000], ["minimax-m4", 1_049_000]] as const)("saved %s", (modelId, contextWindow) => {
    it.each(["pending", "text", "image"] as const)("upgrades earlier %s rows and preserves eligible defaults", type => {
      const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "volcengine-agent-plan"});
      const old = type === "pending" ? arkAgentPlanPendingModelDescriptor(modelId) : arkAgentPlanManualModelDescriptor(modelId, type);
      const profile = { ...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [old] };
      const selection = {profile_id: PROFILE_A, provider_id: base.provider_id, model_id: old.model_id};
      const defaults = type === "pending" ? {} : { [type]: selection };
      const agent_defaults = type === "text" ? {planning: selection} : {};
      const body = {schema_version: 6, revision: 5, profiles: [profile], defaults, agent_defaults};
      const loaded = loadProviderSettingsCatalog(body);
      const known = loaded.profiles[0]!.models[0];
      expect(known).toMatchObject({model_id: modelId, capabilities: ["text", "vision"], input_modalities: ["text", "image"], context_window_tokens: contextWindow});
      expect(loaded.defaults).toEqual(type === "text" ? defaults : {});
      expect(loaded.agent_defaults).toEqual(agent_defaults);
      expect(loadProviderSettingsCatalog(loaded)).toEqual(loaded);
      expect(profile.models[0]).toBe(old);
    });
  });

  it("retains explicit MiniMax text settings when promoting a manual row and discards its previous probes", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "volcengine-agent-plan"});
    const modelId = "minimax-m4";
    const preset = base.models.find(row => row.model_id === modelId)!;
    const preferences = {context_window_tokens: 65_536, reasoning_capability: {schema_version: 1, dialect: "provider-default"}} as const;
    const before = {...arkAgentPlanManualModelDescriptor(modelId, "text"), ...preferences};
    const manual = {...before, capability_observations: [{
      schema_version: 1, feature: "json_object", state: "supported", source: "probe", reason: "verified-json-object",
      observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(base, before),
    }]};
    const body = {schema_version: 6, revision: 5, defaults: {}, agent_defaults: {}, profiles: [{...base, models: [manual]}]};
    const loaded = loadProviderSettingsCatalog(body);
    expect(loaded.profiles[0]!.models).toEqual([{...preset, ...preferences}]);
    expect(loadProviderSettingsCatalog(loaded)).toEqual(loaded);
    expect(manual.capabilities).toEqual(["text"]);
    expect(manual.capability_observations).toHaveLength(1);
  });

  it("removes a pre-support Token Plan video default scoped to direct execution", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const profile = { ...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [tokenPlanManualModelDescriptor("happywan")] };
    const video = {profile_id: PROFILE_A, provider_id: base.provider_id, model_id: "happywan"};
    expect(loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [profile], defaults: {video}, agent_defaults: {}}).defaults).toEqual({});
  });

  it("refreshes saved Token Plan media schemas before registering the current snapshot", () => {
    const models = listTokenPlanReviewedModelDescriptors();
    const staleSchema = tokenPlanVideoParameterValidator("happyhorse-1.1-t2v")
      .parameters.parameter_schema;
    const profile = {
      ...createProfileFromTemplate({
        alias: "Saved production",
        profile_id: PROFILE_A,
        template_id: "aliyun-token-plan-personal",
      }),
      models: models.map(model => model.capabilities.includes("video")
        ? { ...model, parameter_schema: staleSchema }
        : model),
    };
    const body = {
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 17,
      schema_version: 6,
    } as const;

    const loaded = loadProviderSettingsCatalog(body);
    const current = loaded.profiles[0]!;
    expect(() => createTokenPlanVideoBindings(current)).not.toThrow();
    expect(current).toEqual({ ...profile, models });
    expect(loaded).toEqual({ ...body, profiles: [{ ...profile, models }] });
    expect(loadProviderSettingsCatalog(loaded)).toEqual(loaded);
    expect(profile.models.find(model => model.model_id === "happyhorse-1.1-i2v")
      ?.parameter_schema).toEqual(staleSchema);
  });


});
