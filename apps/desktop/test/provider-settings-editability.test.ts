import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  listProviderTemplates,
  tokenPlanManualModelDescriptor,
  providerTemplateById,
} from "@onepix/provider-adapters";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import { projectRendererCapabilityCatalog } from "../src/main/provider-capability-catalog.js";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import {
  PersistentProviderSettingsService,
  reconstructEditableProfile,
} from "../src/main/provider-settings-service.js";

import { globalModelChoices } from "../src/renderer/src/features/settings/global-model-settings.js";

const PROFILE_ID = "provider_profile_01j00000000000000000000000" as ProviderProfileId;

describe("saved built-in provider editability", () => {
  let root = "";
  let preparedSequence = 0;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-provider-editability-"));
    preparedSequence = 0;
  });
  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  const open = (credentialConfigured = false): Promise<PersistentProviderSettingsService> =>
    PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { configured: async () => credentialConfigured },
      file: createAtomicFileAdapter(root, "providers.json"),
      nextPreparedSettingsId: () => `prepared_provider_settings_${++preparedSequence}`,
      nextProfileId: () => PROFILE_ID,
      templateById: providerTemplateById,
    });

  it("can save a case-sensitive partner ID and clears the default on leaving Beijing", async () => {
    const template_id="dashscope-media";
    const base=createProfileFromTemplate({alias:"Bailian",profile_id:PROFILE_ID,template_id});
    const profile={...base,enabled:true,credential_ref:`credential_${"a".repeat(26)}` as const,
      endpoint:{kind:"https" as const,origin:"https://ws-prod.cn-beijing.maas.aliyuncs.com",proxy:null}};
    const file=createAtomicFileAdapter(root,"providers.json");
    await file.writeAtomic(new TextEncoder().encode(JSON.stringify({schema_version:6,revision:1,defaults:{},agent_defaults:{},profiles:[profile]})));
    const service=await open(true);
    const template=providerTemplateById(template_id);
    const choices=globalModelChoices([sanitizeProviderProfileForRenderer(profile,template)],[template],"video");
    const model_id="MiniMax/MiniMax-H3";
    expect(choices.map(row=>row.selection.model_id)).toContain(model_id);
    const prepared=await service.prepareSetDefault({model_id,profile_id:PROFILE_ID,capability:"video"});
    await service.commitPrepared(prepared.prepared_settings_id);
    expect((await open(true)).current().defaults.video?.model_id).toBe(model_id);
    const change=await service.prepareUpdate({profile_id:PROFILE_ID,endpoint:{origin:"https://ws-prod.ap-southeast-1.maas.aliyuncs.com"}});
    await service.commitPrepared(change.prepared_settings_id);
    expect(service.current().defaults.video).toBeUndefined();
  });

  it.each([
    ["dashscope-media", "https://dashscope.aliyuncs.com", []],
    ["dashscope-media", "https://ws-test.cn-beijing.maas.aliyuncs.com", ["happywan", "happywan-prime"]],
    ["dashscope-media", "https://ws-test.us-east-1.maas.aliyuncs.com", ["happywan", "happywan-prime", "happywan-prime-us"]],
    ["aliyun-token-plan-personal", "https://token-plan.cn-beijing.maas.aliyuncs.com", ["happywan"]],
  ] as const)("offers and saves only available direct HappyWan defaults on %s at %s", async (templateId, origin, expected) => {
    const template = providerTemplateById(templateId);
    const base = createProfileFromTemplate({ alias: "Video", profile_id: PROFILE_ID, template_id: templateId });
    const profile = { ...base, enabled: true, credential_ref: `credential_${"a".repeat(26)}` as const,
      endpoint: { kind: "https" as const, origin, proxy: null },
      models: templateId === "aliyun-token-plan-personal" ? [tokenPlanManualModelDescriptor("happywan")] : base.models };
    const selection = { profile_id: PROFILE_ID, provider_id: profile.provider_id, model_id: "happywan" };
    const file = createAtomicFileAdapter(root, "providers.json");
    const body = { schema_version: 6 as const, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] };
    await file.writeAtomic(new TextEncoder().encode(JSON.stringify(body)));
    const service = await open(true);
    const renderer = sanitizeProviderProfileForRenderer(profile, template);
    expect(globalModelChoices([renderer], [template], "video").map(row => row.selection.model_id).filter(id => id.startsWith("happywan")).sort()).toEqual(expected);
    const catalog = projectRendererCapabilityCatalog(createProviderConfigSnapshot({ ...body, defaults: { video: selection } }), []);
    expect(catalog.entries.map(row => row.model_id).filter(id => id.startsWith("happywan")).sort()).toEqual(expected);
    expect(catalog.defaults.video).toEqual(expected.length ? selection : undefined);
    if (expected.length) {
      const prepared = await service.prepareSetDefault({ model_id: "happywan", profile_id: PROFILE_ID, capability: "video" });
      await service.commitPrepared(prepared.prepared_settings_id);
      expect((await open(true)).current().defaults.video).toEqual(selection);
      if (templateId === "aliyun-token-plan-personal") return;
      const change = await service.prepareUpdate({profile_id: PROFILE_ID, endpoint: {origin: "https://dashscope.aliyuncs.com"}});
      await service.commitPrepared(change.prepared_settings_id);
      expect(service.current().defaults.video).toBeUndefined();
    } else {
      await expect(service.prepareSetDefault({ profile_id: PROFILE_ID, model_id: "happywan", capability: "video" })).rejects.toMatchObject({ code: "PROVIDER_DEFAULT_INVALID" });
      await expect(service.prepareSetGlobalModelSettings({ defaults: { video: selection }, agent_defaults: {} })).rejects.toMatchObject({ code: "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID" });
    }
  });

  it.each(["volcengine-agent-plan", "openai-compatible", "wavespeed"])("keeps the single %s timeout effective through create, update and reopen", async templateId => {
    const template = providerTemplateById(templateId), service = await open();
    const created = await service.prepareCreate({ template_id: templateId, limits: { total_timeout_ms: 300_000 } });
    await service.commitPrepared(created.prepared_settings_id);
    const original = service.current().profiles[0]!;
    expect(original.limits).toMatchObject({ connect_timeout_ms: template.profile_defaults.limits.connect_timeout_ms, first_byte_timeout_ms: 300_000, idle_timeout_ms: 300_000, total_timeout_ms: 300_000 });
    for (const total_timeout_ms of [450_000, 30_000]) {
      const updated = await service.prepareUpdate({ profile_id: PROFILE_ID, limits: { total_timeout_ms } });
      await service.commitPrepared(updated.prepared_settings_id);
      const reopened = (await open()).current().profiles[0]!;
      expect(reopened.limits).toEqual({ ...original.limits, first_byte_timeout_ms: total_timeout_ms, idle_timeout_ms: total_timeout_ms, total_timeout_ms });
      expect(reopened.models).toEqual(original.models);expect(reopened.config).toEqual(original.config);expect(reopened.endpoint).toEqual(original.endpoint);
    }
    const aliasOnly = await service.prepareUpdate({ profile_id: PROFILE_ID, alias: "Same timeout" });
    expect(aliasOnly.profile.limits).toMatchObject({ first_byte_timeout_ms: 30_000, idle_timeout_ms: 30_000, total_timeout_ms: 30_000 });
    await expect(service.prepareUpdate({ profile_id: PROFILE_ID, limits: { total_timeout_ms: 29_999 } })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
  });

  it("canonicalizes saved single-timeout profiles without losing their credentials or model catalog", async () => {
    const template = providerTemplateById("volcengine-agent-plan");
    const original = createProfileFromTemplate({ alias: "Current account", profile_id: PROFILE_ID, template_id: template.template_id });
    const saved = {
      ...original,
      credential_ref: `credential_${"a".repeat(26)}` as const,
      limits: { ...original.limits, first_byte_timeout_ms: 120_000, idle_timeout_ms: 120_000, total_timeout_ms: 300_000 },
      models: original.models.slice(0, 2),
    };
    const file = createAtomicFileAdapter(root, "providers.json");
    const savedSettings = { schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [saved] };
    await file.writeAtomic(new TextEncoder().encode(JSON.stringify(savedSettings)));

    const service = await open(true);
    const loaded = service.current().profiles[0]!;
    expect(loaded.limits).toEqual({ ...saved.limits, first_byte_timeout_ms: 300_000, idle_timeout_ms: 300_000 });
    expect(loaded.credential_ref).toBe(saved.credential_ref);
    expect(loaded.models).toEqual(saved.models);
    expect(loaded.config).toEqual(saved.config);
    expect(sanitizeProviderProfileForRenderer(loaded, template).limits).toEqual(loaded.limits);

    const update = await service.prepareUpdate({ profile_id: PROFILE_ID, limits: { total_timeout_ms: 300_000 } });
    await service.commitPrepared(update.prepared_settings_id);
    expect(JSON.parse(new TextDecoder().decode(await file.readAtomic()))).toEqual({ ...savedSettings, revision: 2, profiles: [loaded] });
    expect((await open(true)).current().profiles[0]).toEqual(loaded);
  });

  it("preserves independently editable response timeouts when only their total changes", async () => {
    const service = await open(), created = await service.prepareCreate({ template_id: "aliyun-token-plan-personal", limits: { first_byte_timeout_ms: 60_000, idle_timeout_ms: 90_000, total_timeout_ms: 180_000 } });
    await service.commitPrepared(created.prepared_settings_id);
    const updated = await service.prepareUpdate({ profile_id: PROFILE_ID, limits: { total_timeout_ms: 300_000 } });
    await service.commitPrepared(updated.prepared_settings_id);
    expect((await open()).current().profiles[0]!.limits).toMatchObject({ first_byte_timeout_ms: 60_000, idle_timeout_ms: 90_000, total_timeout_ms: 300_000 });
  });

  it("saves WaveSpeed without a key and edits only supported model IDs", async () => {
    const template = listProviderTemplates().find(row => row.provider_id === "wavespeed");
    expect(template).toBeDefined();
    const service = await open();
    const created = await service.prepareCreate({ template_id: template!.template_id });
    await service.commitPrepared(created.prepared_settings_id);
    const retained = service.current();
    expect(retained.profiles[0]).toMatchObject({
      enabled: false,
      credential_kind: "bearer",
      endpoint: { kind: "https", origin: "https://api.wavespeed.ai", proxy: null },
    });
    expect(retained.profiles[0]).not.toHaveProperty("credential_ref");
    expect(retained.profiles[0]?.models.map(row => row.model_id)).toEqual([
      "wavespeed-ai/longcat-avatar-1.5/multi",
      "wavespeed-ai/infinitetalk/multi",
    ]);
    const update = await service.prepareUpdate({
      alias: "WaveSpeed pending",
      endpoint: { origin: "https://configured-api.example.test" },
      limits: { concurrency: 4, total_timeout_ms: 300_000 },
      profile_id: PROFILE_ID,
    });
    await service.commitPrepared(update.prepared_settings_id);
    const reopened = (await open()).current();
    expect(reopened.profiles[0]).toMatchObject({
      alias: "WaveSpeed pending",
      enabled: false,
      endpoint: { origin: "https://configured-api.example.test" },
      limits: { concurrency: 4, total_timeout_ms: 300_000 },
    });
    expect(reopened.profiles[0]?.models).toEqual(retained.profiles[0]?.models);
    expect(reopened.profiles[0]?.result_origins).toEqual(["https://static.wavespeed.ai"]);
    const catalog = projectRendererCapabilityCatalog(reopened, []);
    expect(catalog.entries.map(row => row.model_id).sort()).toEqual([
      "wavespeed-ai/infinitetalk/multi",
      "wavespeed-ai/longcat-avatar-1.5/multi",
    ]);
    expect(catalog.entries.every(row => row.capability === "video" && !row.enabled)).toBe(true);
    const modelUpdate = await service.prepareUpdate({
      profile_id: PROFILE_ID,
      model_ids: ["wavespeed-ai/infinitetalk/multi"],
    });
    await service.commitPrepared(modelUpdate.prepared_settings_id);
    expect((await open()).current().profiles[0]?.models.map(({ model_id }) => model_id))
      .toEqual(["wavespeed-ai/infinitetalk/multi"]);
    await expect(service.prepareUpdate({
      profile_id: PROFILE_ID,
      model_ids: ["wavespeed-ai/non-avatar"],
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
    await expect(service.prepareModelRefresh(PROFILE_ID, retained.profiles[0]!.models))
      .rejects.toMatchObject({ code: "PROVIDER_MODEL_REFRESH_INVALID" });
    expect(retained.profiles[0]?.endpoint.origin).toBe("https://api.wavespeed.ai");
  });

  it.each(["openai", "openai-compatible", "comfyui-local", "edge-speech"])(
    "roundtrips saved %s limits without changing a retained snapshot",
    async (templateId) => {
      const service = await open();
      const created = await service.prepareCreate({ template_id: templateId });
      await service.commitPrepared(created.prepared_settings_id);
      const retained = service.current();
      const retainedValue = structuredClone(retained);
      const update = await service.prepareUpdate({
        alias: "Updated account",
        limits: { concurrency: 64, total_timeout_ms: 90_000 },
        profile_id: PROFILE_ID,
      });
      await service.commitPrepared(update.prepared_settings_id);

      const reopened = await open();
      expect(reopened.current().profiles[0]).toMatchObject({
        alias: "Updated account",
        enabled: false,
        limits: { concurrency: 64, total_timeout_ms: 90_000 },
      });
      expect(reopened.current().profiles[0]?.models).toEqual(retained.profiles[0]?.models);
      expect(retained).toEqual(retainedValue);
      expect(service.current().snapshot_id).not.toBe(retained.snapshot_id);
    },
  );

  it.each([
    ["openai-compatible", "https://gateway.example", "https://production.example"],
    ["comfyui-local", "http://127.0.0.1:8288", "http://127.0.0.1:8388"],
    ["ollama", "http://127.0.0.1:11435", "http://127.0.0.1:11436"],
    ["oneapi", "http://127.0.0.1:3001", "https://oneapi.example"],
    ["dashscope-media", "https://ws-test.cn-beijing.maas.aliyuncs.com", "https://ws-test.us-east-1.maas.aliyuncs.com"],
    ["azure-openai", "https://northwind.openai.azure.com", "https://northwind.services.ai.azure.com"],
    ["alibaba-qwen", "https://dashscope.aliyuncs.com", "https://dashscope-intl.aliyuncs.com"],
  ])("keeps the saved %s URL editable after reopen", async (templateId, firstOrigin, secondOrigin) => {
    const service = await open();
    const created = await service.prepareCreate({ template_id: templateId });
    await service.commitPrepared(created.prepared_settings_id);
    const first = await service.prepareUpdate({
      endpoint: { origin: firstOrigin },
      profile_id: PROFILE_ID,
    });
    await service.commitPrepared(first.prepared_settings_id);

    const reopened = await open();
    expect(reopened.current().profiles[0]?.endpoint.origin).toBe(firstOrigin);
    const second = await reopened.prepareUpdate({
      endpoint: { origin: secondOrigin },
      profile_id: PROFILE_ID,
    });
    await reopened.commitPrepared(second.prepared_settings_id);
    expect((await open()).current().profiles[0]?.endpoint.origin).toBe(secondOrigin);
  });

  it.each([
    ["openai-compatible", "http://remote.example"],
    ["openai-compatible", "https://gateway.example/path"],
    ["openai-compatible", "https://user:secret@gateway.example"],
    ["comfyui-local", "http://localhost:8188"],
    ["ollama", "https://remote.example"],
    ["azure-openai", "https://northwind.openai.azure.com.evil.example"],
    ["azure-openai", "https://nested.northwind.openai.azure.com"],
    ["azure-openai", "http://northwind.openai.azure.com"],
    ["dashscope-media", "https://token-plan.cn-beijing.maas.aliyuncs.com"],
    ["dashscope-media", "https://ws-test.fake-region.maas.aliyuncs.com"],
    ["dashscope-media", "https://ws-test.cn-beijing.maas.aliyuncs.com.example.org"],
    ["alibaba-qwen", "https://gateway.example"],
    ["openai", "https://gateway.example"],
  ])("rejects a forbidden %s origin %s", (templateId, origin) => {
    const base = createProfileFromTemplate({ alias: "Saved", profile_id: PROFILE_ID, template_id: templateId });
    expect(() => reconstructEditableProfile(base, providerTemplateById(templateId), {
      endpoint: { origin },
      profile_id: PROFILE_ID,
    })).toThrow();
  });

  it("keeps fixed base paths, result origins, and undeclared retry policies closed", () => {
    const template = providerTemplateById("openai-compatible");
    const base = createProfileFromTemplate({ alias: "Saved", profile_id: PROFILE_ID, template_id: template.template_id });
    expect(() => reconstructEditableProfile(base, template, {
      config: { base_path: "/untrusted" }, profile_id: PROFILE_ID,
    })).toThrow();
    expect(() => assertProfileMatchesTemplate({
      ...base, result_origins: ["https://untrusted.example"],
    })).toThrow();
    expect(() => reconstructEditableProfile(base, template, {
      limits: { max_attempts: 4 }, profile_id: PROFILE_ID,
    })).toThrow();
  });
});
