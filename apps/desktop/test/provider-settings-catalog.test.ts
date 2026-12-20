import { describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createArkAgentPlanBindings,
  createVolcengineArkBindings,
  arkAgentPlanManualModelDescriptor,
  arkAgentPlanPendingModelDescriptor,
  modelCapabilityFingerprint,
  createTokenPlanVideoBindings,
  listTokenPlanReviewedModelDescriptors,
  parseTokenPlanOpenAiModelCatalog,
  tokenPlanVideoParameterValidator,
  tokenPlanManualModelDescriptor,
} from "@onepix/provider-adapters";

import {
  loadProviderSettingsCatalog,
} from "../src/main/provider-settings-catalog.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
describe("loadProviderSettingsCatalog", () => {
  it.each([["volcengine-agent-plan","deepseek-v4.1-flash"], ["alibaba-qwen","qwen4-max"], ["openai-compatible","gpt-4.1-mini"]])(
    "upgrades a saved %s text descriptor without replacing its settings", (template_id, model_id) => {
      const base = createProfileFromTemplate({alias: "Chat", profile_id: PROFILE_A, template_id});
      const preset = base.models.find(row => row.model_id === model_id) ?? base.models[0]!;
      const old = {...preset, model_id, capabilities: ["text"], input_modalities: ["text"], context_window_tokens: 65536};
      const body = {schema_version: 6, revision: 2, defaults: {}, agent_defaults: {}, profiles: [{...base, models: [old]}]};
      const upgraded = loadProviderSettingsCatalog(body);
      expect(upgraded.profiles[0]?.models).toMatchObject([{model_id, verified: true, context_window_tokens: 65536,
        capabilities:["text","vision"], input_modalities:["text","image"]}]);
      expect(loadProviderSettingsCatalog(upgraded)).toEqual(upgraded);
      expect(old.capabilities).toEqual(["text"]);
    },
  );

  it("adds vision presets only to the previously shipped Bailian factory catalog", () => {
    const base = createProfileFromTemplate({alias: "Media", profile_id: PROFILE_A, template_id: "dashscope-media"});
    const old = base.models.filter(m => !m.model_id.includes("/") && !m.capabilities.some(c => c === "speech" || c === "transcription") &&
      (!m.capabilities.includes("vision") || ["qwen3.8-max", "qwen3.5-plus-2026-02-15"].includes(m.model_id)));
    const load = (models: typeof old) => loadProviderSettingsCatalog({schema_version: 6, revision: 2, defaults: {},
      agent_defaults: {}, profiles: [{...base, models}]}).profiles[0]!.models;
    expect(load(old).map(model => model.model_id)).toContain("qwen4-max");
    expect(load(old.slice(1))).toEqual(old.slice(1));
  });
  it.each([1, 2, 3])("rejects legacy version %s without migration", (version) => {
    expect(() => loadProviderSettingsCatalog({
      defaults: {},
      profiles: [],
      revision: 7,
      schema_version: version,
    })).toThrow();
  });

  it("retains strict version-6 settings while recognizing the built-in compatible chat model", () => {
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

    expect(loaded).toEqual({...body, profiles: [{...body.profiles[0], models: [{
      ...body.profiles[0].models[0], capabilities: ["text", "vision"], input_modalities: ["text", "image"], verified: true,
    }]}]});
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

  it.each(["qwen4-max", "qwen3.8-flash", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", "glm-5.4"])(
    "upgrades a saved text-only Token Plan discovery for %s without changing membership or valid defaults",
    modelId => {
      const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
      const { catalog_status: _status, ...text } = tokenPlanManualModelDescriptor("unknown-model", "text", true);
      const preferences = {context_window_tokens: 65_536, reasoning_capability: {schema_version: 1, dialect: "provider-default"}} as const;
      const before = {...text, ...preferences, model_id: modelId};
      const profile = {...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [before]};
      const selected = {model_id: modelId, profile_id: PROFILE_A, provider_id: base.provider_id};
      const body = {schema_version: 6, revision: 7, profiles: [profile], defaults: {text: selected}, agent_defaults: {planning: selected}};
      const loaded = loadProviderSettingsCatalog(body);
      const expected = tokenPlanManualModelDescriptor(modelId);
      expect(loaded.profiles[0]!.models).toEqual([{...expected, ...preferences}]);
      expect(loaded.profiles[0]!.models[0]).toMatchObject({capabilities: ["text", "vision"], input_modalities: expect.arrayContaining(["image"])});
      expect(loaded.defaults).toEqual(body.defaults);
      expect(loaded.agent_defaults).toEqual(body.agent_defaults);
      expect(loadProviderSettingsCatalog(loaded)).toEqual(loaded);
      expect(before.capabilities).toEqual(["text"]);
    },
  );

  it.each(["pending", "text", "image"] as const)("upgrades an earlier Token Plan %s assignment and clears obsolete defaults", type => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const unreviewed = tokenPlanManualModelDescriptor("previously-unclassified", type === "pending" ? null : type, true);
    const old = {...unreviewed, model_id: "qwen4-max"};
    const profile = {...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [old]};
    const selection = {profile_id: PROFILE_A, provider_id: base.provider_id, model_id: old.model_id};
    const defaults = type === "pending" ? {} : {[type]: selection};
    const loaded = loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [profile], defaults, agent_defaults: {}});
    expect(loaded.profiles[0]!.models).toEqual([tokenPlanManualModelDescriptor("qwen4-max")]);
    expect(loaded.profiles[0]!.models[0]?.capabilities).toEqual(["text", "vision"]);
    expect(loaded.defaults).toEqual(type === "text" ? defaults : {});
  });

  it.each(["pending", "text"] as const)("keeps a retained %s Qwen preview snapshot unchanged and upgrades only editable settings", type => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const manual = tokenPlanManualModelDescriptor("previously-unclassified", type === "pending" ? null : type, true);
    const old = {...manual, model_id: "qwen4-max-preview"};
    const profile = {...base, models: [old]};
    expect(assertProfileMatchesTemplate(profile).models).toEqual([old]);
    const loaded = loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [profile], defaults: {}, agent_defaults: {}});
    expect(loaded.profiles[0]!.models).toEqual([tokenPlanManualModelDescriptor(old.model_id)]);
    expect(profile.models[0]!.capabilities).toEqual(type === "pending" ? [] : ["text"]);
  });

  it("preserves existing Token Plan video routes and recognizes known image chat aliases on discovery", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const data = ["fixture-vision", "kimi/kimi-k2.5"].map(id => ({id, object: "model"}));
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({object: "list", data})));
    const body = {schema_version: 6, revision: 3, profiles: [{...base, models}], defaults: {}, agent_defaults: {}};
    const loaded = loadProviderSettingsCatalog(body).profiles[0]!.models;
    expect(loaded.find(m => m.model_id === "fixture-vision")?.input_modalities).toEqual(["text", "image", "video"]);
    expect(loaded.find(m => m.model_id === "kimi/kimi-k2.5")?.input_modalities).toEqual(["text", "image"]);
  });

  it("retains a Token Plan listing that limits a reviewed chat model to text", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const text = {...tokenPlanManualModelDescriptor("qwen4-max"), listed_image_input: false,
      capabilities: ["text"], input_modalities: ["text"]};
    const body = {schema_version: 6, revision: 3, profiles: [{...base, models: [text]}], defaults: {}, agent_defaults: {}};
    expect(loadProviderSettingsCatalog(body).profiles[0]?.models).toEqual([text]);
  });

  it("retains only matching execution evidence when adding Token Plan vision", () => {
    const profile = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const {catalog_status: _status, ...text} = tokenPlanManualModelDescriptor("unknown-model", "text", true);
    const previous = {...text, model_id: "deepseek-v4.1-flash", context_window_tokens: 65_536};
    const valid = {
      schema_version: 1, feature: "json_object", state: "supported", source: "probe", reason: "verified-json-object",
      observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(profile, previous),
    };
    const stale = {...valid, execution_fingerprint: modelCapabilityFingerprint(profile, {...previous, context_window_tokens: 8192})};
    const models = [{...previous, capability_observations: [valid, stale]}];
    const loaded = loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [{...profile, models}], defaults: {}, agent_defaults: {}});
    expect(loaded.profiles[0]!.models[0]?.capabilities).toContain("vision");
    expect(loaded.profiles[0]!.models[0]?.capability_observations).toEqual([valid]);
  });

  it("adds the three HappyWan presets to an existing full Bailian catalog and preserves curated profiles", () => {
    const base = createProfileFromTemplate({alias: "Media", profile_id: PROFILE_A, template_id: "dashscope-media"});
    const original = base.models.filter(row => !row.model_id.includes("/") && !row.model_id.startsWith("happywan") &&
      !row.capabilities.some(c => c === "speech" || c === "transcription"));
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
    { missing: ["deepseek-v4.1-flash-1214"] },
    { missing: ["minimax-m4", "deepseek-v4.1-flash-1214"] },
    { missing: ["glm-5.4", "minimax-m4", "deepseek-v4.1-flash-1214"] },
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

  describe.each([["glm-5.4", 1_024_000], ["minimax-m4", 1_049_000], ["deepseek-v4.1-flash-1214", 1_024_000]] as const)("saved %s", (modelId, contextWindow) => {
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

  it("retains a valid Token Plan HappyWan video default on load", () => {
    const base = createProfileFromTemplate({alias: "Plan", profile_id: PROFILE_A, template_id: "aliyun-token-plan-personal"});
    const profile = { ...base, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [tokenPlanManualModelDescriptor("happywan")] };
    const video = {profile_id: PROFILE_A, provider_id: base.provider_id, model_id: "happywan"};
    expect(loadProviderSettingsCatalog({schema_version: 6, revision: 3, profiles: [profile], defaults: {video}, agent_defaults: {}}).defaults).toEqual({video});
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
