import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isModelCapabilityCandidate,
  providerProfileDraftSchema,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  arkAgentPlanPendingModelDescriptor,
  createProfileFromProviderTemplate,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  listTokenPlanReviewedModelDescriptors,
  modelCapabilityFingerprint,
  parseTokenPlanOpenAiModelCatalog,
  parseArkAgentPlanModelCatalog,
  providerTemplateById,
} from "@onepix/provider-adapters";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import type { AtomicFileAdapter } from "../src/main/credential-service.js";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import {
  PersistentProviderSettingsService,
  ProviderSettingsServiceError,
  reconstructEditableProfile,
} from "../src/main/provider-settings-service.js";

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_IDS = [
  PROFILE_ID,
  "provider_profile_01j00000000000000000000001" as ProviderProfileId,
  "provider_profile_01j00000000000000000000002" as ProviderProfileId,
  "provider_profile_01j00000000000000000000003" as ProviderProfileId,
  "provider_profile_01j00000000000000000000004" as ProviderProfileId,
  "provider_profile_01j00000000000000000000005" as ProviderProfileId,
  "provider_profile_01j00000000000000000000006" as ProviderProfileId,
  "provider_profile_01j00000000000000000000007" as ProviderProfileId,
] as const;
const CREDENTIAL_REF =
  "credential_01j00000000000000000000000" as CredentialRef;
const SECOND_CREDENTIAL_REF =
  "credential_01j00000000000000000000001" as CredentialRef;
const LIMITS = {
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
};
const MODEL = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  capabilities: ["text"] as const,
  input_modalities: ["text"] as const,
  model_id: "gpt-4.1-mini",
  output_modalities: ["text", "json"] as const,
  parameter_schema: {},
  provider_id: "openai-compatible",
  verified: false,
  version: "2025-04-14",
};

class CredentialIndex {
  readonly checks: CredentialRef[] = [];
  configuredRefs = new Set<CredentialRef>([CREDENTIAL_REF]);
  gate: Promise<void> | undefined;

  async configured(reference: CredentialRef): Promise<boolean> {
    this.checks.push(reference);
    await this.gate;
    return this.configuredRefs.has(reference);
  }
}

class GateFile implements AtomicFileAdapter {
  readonly writes: Uint8Array[] = [];
  value: Uint8Array | undefined;
  writeError: Error | undefined;
  writeGate: Promise<void> | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.value === undefined ? undefined : new Uint8Array(this.value);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.writes.push(new Uint8Array(value));
    await this.writeGate;
    if (this.writeError !== undefined) {
      throw this.writeError;
    }
    this.value = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

describe("PersistentProviderSettingsService", () => {
  let root = "";
  let preparedSequence = 0;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-provider-settings-"));
    preparedSequence = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function draft(
    overrides: Partial<ProviderProfileDraft> = {},
  ): ProviderProfileDraft {
    return {
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
      credential_ref: CREDENTIAL_REF,
      display_name: "OpenAI-compatible Text",
      enabled: true,
      limits: LIMITS,
      models: [MODEL],
      endpoint: { kind: "https", origin: "https://api.example", proxy: null },
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
      result_origins: ["https://api.example"],
      alias: "Test",
    config: { base_path: "/v1" },
    template_id: "openai-compatible",
    template_version: 1,
    ...overrides,
    };
  }

  function currentDraft(
    profile: SafeProviderProfileV4,
    overrides: Partial<ProviderProfileDraft> = {},
  ): ProviderProfileDraft {
    return providerProfileDraftSchema.parse({ ...profile, ...overrides }) as ProviderProfileDraft;
  }

  async function createService(
    credentials = new CredentialIndex(),
    file: AtomicFileAdapter = createAtomicFileAdapter(root, "providers.json"),
    createSnapshot: (
      body: ProviderConfigSnapshotBody,
    ) => ProviderConfigSnapshot = createProviderConfigSnapshot,
    profileStart = 0,
    templateById: (templateId: string) => ProviderTemplate = providerTemplateById,
  ): Promise<PersistentProviderSettingsService> {
    let profileSequence = profileStart;
    return PersistentProviderSettingsService.create({
      createSnapshot,
      credentials,
      file,
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_${++preparedSequence}`,
      nextProfileId: () => PROFILE_IDS[profileSequence++]!,
      templateById,
    });
  }

  it.each([
    ["alibaba-qwen", "qwen4-max"], ["alibaba-qwen", "deepseek-v4.1-flash-1017"],
    ["alibaba-qwen", "ZHIPU/GLM-5.4"], ["volcengine-ark", "deepseek-v4-1-flash-261017"],
    ["volcengine-agent-plan", "deepseek-v4.1-flash-1214"], ["volcengine-ark", "deepseek-v4-1-flash-261214"],
    ["volcengine-ark", "deepseek-v4-1-flash-economy-261214"],
    ["volcengine-ark", "doubao-seed-2-1-pro-260915"], ["volcengine-agent-plan", "deepseek-v4.1-flash-economy"],
    ["volcengine-agent-plan", "doubao-seed-2-1-pro-260915"], ["xiaomi-mimo", "mimo-v2.5"],
    ["alibaba-qwen", "qwen-vl-max"], ["alibaba-qwen", "qwen-vl-plus"], ["openai", "o1-2024-12-17"],
    ["volcengine-ark", "glm-5-4-261123"], ["volcengine-ark", "glm-5-3-flash-260828"],
    ["volcengine-ark", "kimi-k3-1-pro-261024"], ["volcengine-ark", "doubao-seed-2-1-turbo-260628"],
    ["volcengine-ark", "doubao-seed-character-260628"], ["cloudflare-workers-ai", "@cf/minimax/m4"],
    ["openai", "gpt-4.1-mini"], ["openai-compatible", "qwen3.8-flash"],
    ["google-gemini", "gemini-2.5-pro"], ["moonshot", "kimi-k2.5"],
    ["ollama", "llava:latest"], ["groq", "meta-llama/llama-4-scout-17b-16e-instruct"],
    ["minimax", "MiniMax-M4"], ["cloudflare-workers-ai", "@cf/meta/llama-3.2-11b-vision-instruct"],
  ])("offers reviewed image chat models on %s for %s after reopening", async (template_id, model_id) => {
    const service = await createService();
    const prepared = await service.prepareCreate({ template_id, model_ids: [model_id] });
    await service.commitPrepared(prepared.prepared_settings_id);
    const model = (await createService()).current().profiles[0]!.models[0]!;
    expect(model).toMatchObject({model_id, capabilities: ["text", "vision"], input_modalities: ["text", "image"]});
    expect(isModelCapabilityCandidate(model, "vision")).toBe(true);
  });

  it("keeps older text-only Ark character releases out of vision", async () => {
    const service = await createService();
    const prepared = await service.prepareCreate({template_id: "volcengine-ark", model_ids: ["doubao-seed-character-251128"]});
    await service.commitPrepared(prepared.prepared_settings_id);
    expect(service.current().profiles[0]?.models[0]?.capabilities).toEqual(["text"]);
  });

  it("preserves manual image chat choices across discovery, updates and reopening, with an automatic reset", async () => {
    const service = await createService();
    const created = await service.prepareCreate({template_id: "openai-compatible",
      model_ids: ["ep-custom", "gpt-4.1-mini", "gpt-4.1-made-up", "deepseek-v4-pro", "gpt-image-2"]});
    await service.commitPrepared(created.prepared_settings_id);
    const profile_id = created.profile.profile_id;
    const saved = await service.prepareUpdate({profile_id, model_settings: [
      {model_id: "ep-custom", vision_override: true, context_window_tokens: 65536},
      {model_id: "gpt-4.1-mini", vision_override: false},
    ]});
    await service.commitPrepared(saved.prepared_settings_id);
    const refreshed = await service.prepareModelRefresh(profile_id, created.profile.models);
    await service.commitPrepared(refreshed.prepared_settings_id);
    const reopened = await createService();
    const models = reopened.current().profiles[0]!.models;
    expect(models.filter(m => isModelCapabilityCandidate(m, "vision")).map(m => m.model_id)).toEqual(["ep-custom"]);
    expect(models.find(m => m.model_id === "ep-custom")).toMatchObject({vision_override: true, context_window_tokens: 65536});
    const reset = await reopened.prepareUpdate({profile_id, model_settings: [
      {model_id: "ep-custom", vision_override: null}, {model_id: "gpt-4.1-mini", vision_override: null},
    ]});
    expect(reset.profile.models.filter(m => isModelCapabilityCandidate(m, "vision")).map(m => m.model_id)).toEqual(["gpt-4.1-mini"]);
    expect(reset.profile.models.find(m => m.model_id === "ep-custom")).toMatchObject({context_window_tokens: 65536});
  });

  it("forgets a catalog's image declaration when switching to another compatible endpoint", async () => {
    const service = await createService();
    const created = await service.prepareCreate({template_id:"openai-compatible",model_ids:["deployment"]});
    await service.commitPrepared(created.prepared_settings_id);
    const profile_id = created.profile.profile_id;
    const refreshed = await service.prepareModelRefresh(profile_id, [{...created.profile.models[0]!, listed_image_input:true}]);
    await service.commitPrepared(refreshed.prepared_settings_id);
    expect(refreshed.profile.models[0]!.capabilities).toContain("vision");
    const moved = await service.prepareUpdate({profile_id, endpoint: {origin:"https://other.example"}});
    expect(moved.profile.models[0]!.capabilities).toEqual(["text"]);
    expect(moved.profile.models[0]).not.toHaveProperty("listed_image_input");
  });

  it("turns verified opaque endpoints into selectable vision models and revokes obsolete defaults on an endpoint change", async () => {
    const service = await createService();
    const model_id = "ep-unknown";
    const profile = {...createProfileFromTemplate({template_id: "openai-compatible", alias: "Custom", profile_id: PROFILE_ID}),
      credential_ref: CREDENTIAL_REF, enabled: true};
    const created = await service.prepareUpsert({...profile, models: [{...profile.models[0]!, model_id}]});
    await service.commitPrepared(created.prepared_settings_id);
    const proof = await service.prepareModelCapability(PROFILE_ID, model_id, {
      feature: "vision", schema_version: 1, state: "supported", reason: "verified-image-input", source: "probe",
      observed_at: "2026-12-15T01:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(created.profile, created.profile.models[0]!),
    });
    expect(proof.profile.models[0]?.capabilities).toEqual(["text", "vision"]);
    await service.commitPrepared(proof.prepared_settings_id);
    const defaults = await service.prepareSetDefault({capability: "vision", profile_id: PROFILE_ID, model_id});
    await service.commitPrepared(defaults.prepared_settings_id);
    const reopened = await createService();
    expect(reopened.current().defaults.vision?.model_id).toBe(model_id);
    const moved = await reopened.prepareUpdate({profile_id: PROFILE_ID, endpoint: {origin: "https://example.org"}});
    expect(moved.snapshot.defaults.vision).toBeUndefined();
    expect(moved.profile.models[0]?.capabilities).toEqual(["text"]);
    expect(moved.profile.models[0]?.capability_observations).toBeUndefined();
  });

  it("creates and reopens a strict empty version-6 snapshot", async () => {
    const credentials = new CredentialIndex();
    const file = createAtomicFileAdapter(root, "providers.json");
    let profileSequence = 0;
    const service = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials,
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: () => PROFILE_IDS[profileSequence++]!,
    });

    expect(service.current()).toMatchObject({
      agent_defaults: {},
      defaults: {},
      profiles: [],
      revision: 0,
      schema_version: 6,
    });
    expect(profileSequence).toBe(0);
    expect(credentials.checks).toEqual([]);
    const persistedBytes = await readFile(join(root, "providers.json"));
    const persisted = JSON.parse(persistedBytes.toString("utf8")) as ProviderConfigSnapshotBody;
    expect(persisted).not.toHaveProperty("snapshot_id");
    expect(persisted.defaults).toEqual({});

    const reopened = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials,
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: () => {
        throw new Error("Persisted snapshots must not allocate profile IDs");
      },
    });
    expect(reopened.current()).toEqual(service.current());
    expect(await readFile(join(root, "providers.json"))).toEqual(persistedBytes);
  });

  it("saves the Ark catalog credential separately and retains both slots through edits and reopen", async () => {
    const credentials = new CredentialIndex();credentials.configuredRefs.add(SECOND_CREDENTIAL_REF);
    const file = new GateFile(), service = await createService(credentials, file);
    const created = await service.prepareCreate({ alias: "Plan", template_id: "volcengine-agent-plan" });
    await service.commitPrepared(created.prepared_settings_id);
    const invocation = await service.prepareAttachCredential(PROFILE_ID, CREDENTIAL_REF);
    await service.commitPrepared(invocation.prepared_settings_id);
    const catalog = await service.prepareAttachCredential(PROFILE_ID, SECOND_CREDENTIAL_REF, "model-catalog");
    expect(catalog.profile).toMatchObject({ credential_ref: CREDENTIAL_REF, model_catalog_credential_ref: SECOND_CREDENTIAL_REF });
    await service.commitPrepared(catalog.prepared_settings_id);
    const edited = await service.prepareUpdate({ profile_id: PROFILE_ID, alias: "Updated Plan" });
    expect(edited.profile).toMatchObject({ credential_ref: CREDENTIAL_REF, model_catalog_credential_ref: SECOND_CREDENTIAL_REF });
    const projected = sanitizeProviderProfileForRenderer(edited.profile, providerTemplateById("volcengine-agent-plan"));
    expect(projected).toMatchObject({ credential_configured: true, model_catalog_credential_configured: true });
    expect(projected).not.toHaveProperty("credential_ref");expect(projected).not.toHaveProperty("model_catalog_credential_ref");
    await service.commitPrepared(edited.prepared_settings_id);
    const reopened = await createService(credentials, file, createProviderConfigSnapshot, 1);
    expect(reopened.current().profiles[0]).toMatchObject({ credential_ref: CREDENTIAL_REF, model_catalog_credential_ref: SECOND_CREDENTIAL_REF });
    const other = await reopened.prepareCreate({ alias: "Other", template_id: "openai", model_ids: ["gpt-4.1"] });
    await reopened.commitPrepared(other.prepared_settings_id);
    await expect(reopened.prepareAttachCredential(other.profile.profile_id, SECOND_CREDENTIAL_REF, "model-catalog")).rejects.toMatchObject({ code: "PROVIDER_CREDENTIAL_INVALID" });
  });

  it("loads retained Ark v1 defaults and model settings then unions catalog additions without deleting selections", async () => {
    const current = createProfileFromTemplate({ alias: "Retained Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const { model_catalog_edition: _edition, ...config } = current.config;
    const models = current.models.filter(model => model.version === "2026-10-27").map((model, index) => index ? model : { ...model, context_window_tokens: 128000, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high"] as const, json_mode: "supported" as const } });
    const selection = { profile_id: PROFILE_ID, provider_id: current.provider_id, model_id: models[0]!.model_id };
    const file = new GateFile();file.value = new TextEncoder().encode(JSON.stringify({ schema_version: 6, revision: 8, profiles: [{ ...current, models, config, enabled: true, credential_ref: CREDENTIAL_REF }], defaults: { text: selection }, agent_defaults: { planning: selection } }));
    const original = new Uint8Array(file.value), service = await createService(new CredentialIndex(), file);
    expect(service.current()).toMatchObject({ revision: 8, defaults: { text: selection }, agent_defaults: { planning: selection }, profiles: [{ config: { ...config, model_catalog_edition: "personal" }, models }] });
    expect(file.value).toEqual(original);
    const additions = parseArkAgentPlanModelCatalog(new TextEncoder().encode(JSON.stringify({ Datas: [{ ModelID: "doubao-seed-tts-2.0" }, { ModelID: "future-unknown" }] })), service.current().profiles[0]!);
    const refreshed = await service.prepareModelRefresh(PROFILE_ID, additions);
    expect(refreshed.snapshot).toMatchObject({ defaults: { text: selection }, agent_defaults: { planning: selection } });
    expect(refreshed.profile.models.find(model => model.model_id === selection.model_id)).toMatchObject(models[0]!);
    expect(refreshed.profile.models.find(model => model.model_id === "future-unknown")).toMatchObject({ capabilities: [], catalog_status: "pending", verified: false });
  });

  it("rejects obsolete version-4 bytes without rewriting them", async () => {
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      defaults: {},
      profiles: [],
      revision: 9,
      schema_version: 4,
    }));

    const original = file.value;
    await expect(createService(new CredentialIndex(), file)).rejects.toMatchObject({code:"CONFIG_INVALID"});
    expect(file.writes).toEqual([]);
    expect(file.value).toEqual(original);
  });

  it("rejects obsolete version-5 bytes without rewriting them", async () => {
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      agent_defaults: {},
      defaults: {},
      profiles: [],
      revision: 10,
      schema_version: 5,
    }));

    const original = file.value;
    await expect(createService(new CredentialIndex(), file)).rejects.toMatchObject({code:"CONFIG_INVALID"});
    expect(file.writes).toEqual([]);
    expect(file.value).toEqual(original);
  });

  it.each([4, 5] as const)(
    "rejects an exclusively initialized obsolete v%s winner",
    async (schemaVersion) => {
    const winner = new TextEncoder().encode(JSON.stringify({
      ...(schemaVersion === 5 ? { agent_defaults: {} } : {}),
      defaults: {},
      profiles: [],
      revision: 11,
      schema_version: schemaVersion,
    }));
    let reads = 0;
    let ordinaryWrites = 0;
    const file: AtomicFileAdapter = {
      async readAtomic() {
        reads += 1;
        return reads === 1 ? undefined : new Uint8Array(winner);
      },
      async writeAtomic() {
        ordinaryWrites += 1;
      },
      async writeNewAtomic() {
        return false;
      },
    };

    await expect(createService(new CredentialIndex(), file)).rejects.toMatchObject({code:"CONFIG_INVALID"});
    expect(reads).toBe(2);
    expect(ordinaryWrites).toBe(0);
  });

  it("prepares a dormant named Ollama profile for atomic Utility composition", async () => {
    const service = await createService();

    const prepared = await service.prepareCreate({
      alias: "Named Local Text",
      template_id: "ollama",
    });

    expect(prepared.profile).toMatchObject({
      alias: "Named Local Text",
      enabled: false,
      provider_id: "ollama",
      template_id: "ollama",
      template_version: 1,
    });
    expect(prepared.snapshot.profiles).toEqual([prepared.profile]);
  });

  it("prepares the Alibaba Qwen values submitted by the provider add form", async () => {
    const service = await createService();
    const template = providerTemplateById("alibaba-qwen");
    const canonical = createProfileFromTemplate({
      alias: "Alibaba Qwen",
      profile_id: PROFILE_ID,
      template_id: "alibaba-qwen",
    });

    expect(() => reconstructEditableProfile(canonical, template, {
      alias: "Alibaba Qwen",
      config: { base_path: "/compatible-mode/v1" },
      endpoint: { origin: "https://dashscope.aliyuncs.com" },
      model_ids: ["deepseek-v4-pro-0813"],
      profile_id: PROFILE_ID,
    })).not.toThrow();

    const prepared = await service.prepareCreate({
      alias: "Alibaba Qwen",
      config: { base_path: "/compatible-mode/v1" },
      endpoint: { origin: "https://dashscope.aliyuncs.com" },
      model_ids: ["deepseek-v4-pro-0813"],
      template_id: "alibaba-qwen",
    });

    expect(prepared.profile).toMatchObject({
      alias: "Alibaba Qwen",
      config: { base_path: "/compatible-mode/v1" },
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://dashscope.aliyuncs.com",
        proxy: null,
      },
      models: [{ model_id: "deepseek-v4-pro-0813" }],
      provider_id: "alibaba-qwen",
      template_id: "alibaba-qwen",
      template_version: 1,
    });
    expect(prepared.snapshot.profiles).toEqual([prepared.profile]);
  });

  it("does not assign global defaults when a provider profile is toggled", async () => {
    const service = await createService();
    const dashScope = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "dashscope-media",
    });

    const enabled = await service.prepareUpsert(currentDraft(dashScope, {
      credential_ref: CREDENTIAL_REF,
      enabled: true,
    }));
    expect(enabled.snapshot.defaults).toEqual({});
    await service.commitPrepared(enabled.prepared_settings_id);

    const disabled = await service.prepareUpsert(currentDraft(enabled.profile, {
      enabled: false,
    }));
    expect(disabled.snapshot.defaults).toEqual({});
  });

  it("keeps explicit transcription and speech defaults only while valid", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Token Plan",
      template_id: "aliyun-token-plan-personal",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const models = listTokenPlanReviewedModelDescriptors();
    const refreshed = await service.prepareModelRefresh(created.profile.profile_id, models);
    await service.commitPrepared(refreshed.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);

    const enabled = await service.prepareUpsert(currentDraft(
      service.current().profiles[0]!,
      { enabled: true },
    ));
    expect(enabled.snapshot.defaults).toEqual({});
    await service.commitPrepared(enabled.prepared_settings_id);

    const selected = await service.prepareSetDefault({
      capability: "speech",
      model_id: "qwen-audio-3.0-tts-plus",
      profile_id: created.profile.profile_id,
    });
    expect(selected.snapshot.defaults).toMatchObject({
      "speech": {
        model_id: "qwen-audio-3.0-tts-plus",
        profile_id: created.profile.profile_id,
        provider_id: "aliyun-token-plan",
      },
    });
    await service.commitPrepared(selected.prepared_settings_id);

    const transcribed = await service.prepareSetDefault({
      capability: "transcription",
      model_id: "qwen-audio-3.0-asr-flash",
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(transcribed.prepared_settings_id);

    const refreshedAgain = await service.prepareModelRefresh(
      created.profile.profile_id,
      models,
    );
    expect(refreshedAgain.snapshot.defaults).toMatchObject({
      "speech": {
        model_id: "qwen-audio-3.0-tts-plus",
        profile_id: created.profile.profile_id,
        provider_id: "aliyun-token-plan",
      },
      transcription: {
        model_id: "qwen-audio-3.0-asr-flash",
        profile_id: created.profile.profile_id,
        provider_id: "aliyun-token-plan",
      },
    });
    await service.commitPrepared(refreshedAgain.prepared_settings_id);

    const disabled = await service.prepareUpsert(currentDraft(
      enabled.profile,
      { enabled: false },
    ));
    expect(disabled.snapshot.defaults).not.toHaveProperty("speech");
    expect(disabled.snapshot.defaults).not.toHaveProperty("transcription");
    await service.commitPrepared(disabled.prepared_settings_id);

    const reenabled = await service.prepareUpsert(currentDraft(
      disabled.profile,
      { enabled: true },
    ));
    expect(reenabled.snapshot.defaults).toEqual({});
    await service.commitPrepared(reenabled.prepared_settings_id);

    const removed = await service.prepareRemove({ profile_id: created.profile.profile_id });
    expect(removed.snapshot.defaults).toEqual({});
  });

  it("rejects a v1 body without rewriting its bytes", async () => {
    const file = createAtomicFileAdapter(root, "providers.json");
    const v1Body = {
      defaults: {},
      profiles: [{
        adapter: { id: "openai-compatible", version: "1.0.0" },
        display_name: "Migrated Text",
        enabled: false,
        limits: LIMITS,
        models: [MODEL],
        origin: "https://api.example",
        profile_id: PROFILE_ID,
        provider_id: "openai-compatible",
        proxy: null,
      }],
      revision: 7,
      schema_version: 1,
    };
    await file.writeAtomic(new TextEncoder().encode(JSON.stringify(v1Body)));

    const before = await readFile(join(root, "providers.json"));
    await expect(createService(
      new CredentialIndex(),
      file,
      createProviderConfigSnapshot,
      1,
    )).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(await readFile(join(root, "providers.json"))).toEqual(before);
  });

  it("rejects a v3 body with zero startup writes", async () => {
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      defaults: {},
      profiles: [{
        adapter: { id: "comfyui", version: "1.0.0" },
        credential_kind: "none",
        display_name: "Local ComfyUI",
        enabled: false,
        endpoint: {
          kind: "comfyui-local",
          origin: "http://127.0.0.1:8188",
          progress: "http",
          proxy: null,
        },
        limits: { ...LIMITS, concurrency: 1 },
        models: [{
          adapter: { id: "comfyui", version: "1.0.0" },
          capabilities: ["speech", "workflow"],
          input_modalities: ["text", "image", "audio", "video"],
          model_id: "workflow-runtime",
          output_modalities: ["image", "audio", "video"],
          parameter_schema: {},
          provider_id: "comfyui.local",
          verified: false,
          version: "1.0.0",
        }],
        profile_id: PROFILE_ID,
        provider_id: "comfyui.local",
        result_origins: [],
      }],
      revision: 4,
      schema_version: 3,
    }));
    let allocations = 0;
    const options = {
      createSnapshot: createProviderConfigSnapshot,
      credentials: new CredentialIndex(),
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: () => {
        allocations += 1;
        return PROFILE_IDS[1]!;
      },
    };

    await expect(PersistentProviderSettingsService.create(options))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(file.writes).toHaveLength(0);
    expect(allocations).toBe(0);
  });

  it("prepares a canonical monotonic snapshot without persisting or publishing it", async () => {
    const service = await createService();
    const before = await readFile(join(root, "providers.json"), "utf8");
    const dormantProfiles = service.current().profiles.slice(1);

    const prepared = await service.prepareUpsert(draft());

    expect(service.current().revision).toBe(0);
    expect(await readFile(join(root, "providers.json"), "utf8")).toBe(before);
    expect(prepared.profile).toMatchObject({
      credential_ref: CREDENTIAL_REF,
      enabled: true,
      profile_id: PROFILE_ID,
    });
    expect(prepared.snapshot).toEqual(
      createProviderConfigSnapshot({
        agent_defaults: {},
        defaults: {},
        profiles: [prepared.profile, ...dormantProfiles],
        revision: 1,
        schema_version: 6,
      }),
    );
  });

  it("commits the safe body before publishing and reconstructs the canonical identity", async () => {
    const file = new GateFile();
    const service = await createService(new CredentialIndex(), file);
    const prepared = await service.prepareUpsert(draft());
    let releaseWrite: (() => void) | undefined;
    file.writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });

    const committing = service.commitPrepared(
      prepared.prepared_settings_id,
    );
    await Promise.resolve();
    expect(service.current().revision).toBe(0);
    expect(file.writes).toHaveLength(2);
    const pendingBody = JSON.parse(
      new TextDecoder().decode(file.writes[1]),
    ) as Record<string, unknown>;
    expect(pendingBody).not.toHaveProperty("snapshot_id");
    expect(JSON.stringify(pendingBody)).not.toMatch(/"(?:secret|secret_key)"\s*:/);

    releaseWrite?.();
    await expect(committing).resolves.toEqual(prepared);
    expect(service.current()).toEqual(prepared.snapshot);

    const reconstructed = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: new CredentialIndex(),
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_rebuilt",
      nextProfileId: () => PROFILE_ID,
    });
    expect(reconstructed.current()).toEqual(prepared.snapshot);
  });

  it("atomically restores an exact trusted snapshot after a fenced removal abort", async () => {
    const file = new GateFile();
    const credentials = new CredentialIndex();
    const service = await createService(credentials, file);
    const oldSnapshot = service.current();
    const created = await service.prepareCreate({
      alias: "Production",
      template_id: "openai-compatible",
    });
    await service.commitPrepared(created.prepared_settings_id);

    await service.restoreSnapshot(oldSnapshot);
    expect(service.current()).toEqual(oldSnapshot);
    const reopened = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials,
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_reopened",
      nextProfileId: () => PROFILE_ID,
    });
    expect(reopened.current()).toEqual(oldSnapshot);
  });

  it("deeply freezes current, list, and prepared settings surfaces against mutation and secret injection", async () => {
    const service = await createService();
    const current = service.current();
    const listed = service.list();

    expect(Object.isFrozen(current)).toBe(true);
    expect(Object.isFrozen(current.defaults)).toBe(true);
    expect(Object.isFrozen(current.profiles)).toBe(true);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(current.profiles).toEqual([]);

    const prepared = await service.prepareUpsert(draft());
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared.profile)).toBe(true);
    expect(Object.isFrozen(prepared.profile.adapter)).toBe(true);
    expect(Object.isFrozen(prepared.profile.config)).toBe(true);
    expect(Object.isFrozen(prepared.profile.limits)).toBe(true);
    expect(Object.isFrozen(prepared.profile.result_origins)).toBe(true);
    expect(Object.isFrozen(prepared.profile.models)).toBe(true);
    expect(Object.isFrozen(prepared.profile.models[0]?.parameter_schema))
      .toBe(true);
    expect(Object.isFrozen(prepared.snapshot.defaults)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.profiles)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.profiles[0]?.models)).toBe(true);
    expect(Reflect.set(
      prepared.profile.models[0]!.parameter_schema,
      "authorization",
      "injected-secret",
    )).toBe(false);
    expect(Reflect.set(prepared.snapshot.defaults, "text", {
      model_id: "mutated-model",
      profile_id: PROFILE_ID,
      provider_id: MODEL.provider_id,
    })).toBe(false);

    await service.commitPrepared(prepared.prepared_settings_id);
    expect(service.current().profiles[0]?.display_name).toBe(
      "OpenAI-compatible Text",
    );
    expect(service.current().defaults).toEqual({});
    expect(JSON.stringify(service.current())).not.toContain("injected-secret");
    expect(await readFile(join(root, "providers.json"), "utf8"))
      .not.toContain("injected-secret");
  });

  it("reconstructs the prepared snapshot immediately before canonical commit", async () => {
    let createCalls = 0;
    const service = await createService(
      new CredentialIndex(),
      createAtomicFileAdapter(root, "providers.json"),
      (body) => {
        createCalls += 1;
        return createProviderConfigSnapshot(body);
      },
    );
    const prepared = await service.prepareUpsert(draft());
    expect(createCalls).toBe(2);

    const committed = await service.commitPrepared(
      prepared.prepared_settings_id,
    );

    expect(createCalls).toBe(3);
    expect(committed.snapshot.snapshot_id).toBe(prepared.snapshot.snapshot_id);
    expect(service.current()).toBe(committed.snapshot);
    const persisted = JSON.parse(
      await readFile(join(root, "providers.json"), "utf8"),
    ) as ProviderConfigSnapshotBody;
    expect(createProviderConfigSnapshot(persisted).snapshot_id).toBe(
      committed.snapshot.snapshot_id,
    );
  });

  it("rejects a commit whose reconstructed canonical identity changed", async () => {
    const file = new GateFile();
    let createCalls = 0;
    const service = await createService(
      new CredentialIndex(),
      file,
      (body) => {
        createCalls += 1;
        const canonical = createProviderConfigSnapshot(body);
        return createCalls === 3
          ? {
              ...canonical,
              snapshot_id: `provider_snapshot_${"f".repeat(64)}`,
            } as ProviderConfigSnapshot
          : canonical;
      },
    );
    const prepared = await service.prepareUpsert(draft());

    await expect(
      service.commitPrepared(prepared.prepared_settings_id),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: "Provider settings are invalid",
    });
    expect(service.current().revision).toBe(0);
    expect(file.writes).toHaveLength(1);
  });

  it("discards, supersedes, and consumes the one bounded opaque candidate exactly once", async () => {
    const service = await createService();
    const discarded = await service.prepareUpsert(
      draft({ alias: "Discarded" }),
    );
    const discarding = service.discardPrepared(discarded.prepared_settings_id);
    expect(discarding).toBeInstanceOf(Promise);
    await discarding;
    await expect(
      service.commitPrepared(discarded.prepared_settings_id),
    ).rejects.toEqual(
      new ProviderSettingsServiceError("CONFIG_INVALID", "Provider settings are invalid"),
    );
    expect(service.current().profiles).toEqual([]);

    const superseded = await service.prepareUpsert(
      draft({ alias: "Superseded" }),
    );
    const current = await service.prepareUpsert(
      draft({ alias: "Current candidate" }),
    );
    await expect(
      service.commitPrepared(superseded.prepared_settings_id),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await service.commitPrepared(current.prepared_settings_id);
    await expect(
      service.commitPrepared(current.prepared_settings_id),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("preserves current state when the atomic commit fails", async () => {
    const file = new GateFile();
    const service = await createService(new CredentialIndex(), file);
    const initial = service.current();
    const prepared = await service.prepareUpsert(draft());
    file.writeError = new Error(
      "/private/providers.json provider-secret must not escape",
    );

    await expect(
      service.commitPrepared(prepared.prepared_settings_id),
    ).rejects.toMatchObject({
      code: "CONFIG_PERSISTENCE_FAILED",
      message: "Provider settings persistence failed",
    });
    expect(service.current()).toEqual(initial);
    await expect(
      service.commitPrepared(prepared.prepared_settings_id),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("validates credentials, exact origins, proxy userinfo, and model identity", async () => {
    const credentials = new CredentialIndex();
    credentials.configuredRefs.clear();
    const service = await createService(credentials);
    const initial = service.current();

    await expect(service.prepareUpsert(draft())).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    credentials.configuredRefs.add(CREDENTIAL_REF);
    for (const origin of [
      "http://api.example",
      "https://user:pass@api.example",
      "https://api.example/v1",
      "https://api.example?query=1",
      "https://api.example/#hash",
    ]) {
      await expect(
        service.prepareUpsert(draft({ endpoint: { kind: "https", origin, proxy: null } })),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
    await expect(
      service.prepareUpsert(
        draft({ endpoint: { kind: "https", origin: "https://api.example", proxy: { origin: "https://user:pass@proxy.example" } } }),
      ),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    for (const result_origins of [
      ["https://results.example", "https://api.example"],
      ["https://api.example", "https://api.example"],
    ]) {
      await expect(
        service.prepareUpsert(draft({ result_origins })),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
    await expect(service.prepareUpsert(draft({
      credential_kind: "none",
    }))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(service.prepareUpsert({
      ...draft(),
      connection_mode: "direct",
    } as ProviderProfileDraft)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      service.prepareUpsert(
        draft({
          models: [{ ...MODEL, provider_id: "other-provider" }],
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      service.prepareUpsert({
        ...draft(),
        api_key: "provider-secret",
      } as ProviderProfileDraft),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(await readFile(join(root, "providers.json"), "utf8")).not.toContain(
      "provider-secret",
    );
    expect(service.current()).toEqual(initial);
  });

  it("serializes preparation and commit around credential validation", async () => {
    const credentials = new CredentialIndex();
    let releaseCredential: (() => void) | undefined;
    credentials.gate = new Promise<void>((resolve) => {
      releaseCredential = resolve;
    });
    const service = await createService(credentials);

    const first = service.prepareUpsert(draft({ alias: "First" }));
    const second = service.prepareUpsert(draft({ alias: "Second" }));
    await Promise.resolve();
    expect(credentials.checks).toEqual([CREDENTIAL_REF]);

    credentials.gate = undefined;
    releaseCredential?.();
    const [firstPrepared, secondPrepared] = await Promise.all([first, second]);
    expect(credentials.checks).toEqual([CREDENTIAL_REF, CREDENTIAL_REF]);
    await expect(
      service.commitPrepared(firstPrepared.prepared_settings_id),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await service.commitPrepared(secondPrepared.prepared_settings_id);
    expect(service.current().revision).toBe(1);
  });

  it("allocates the lowest unused alias and rejects normalized collisions", async () => {
    const service = await createService();
    const first = await service.prepareCreate({
      alias: "OpenAI-compatible Text",
      template_id: "openai-compatible",
    });
    await service.commitPrepared(first.prepared_settings_id);
    const production = await service.prepareCreate({
      alias: "Production",
      template_id: "openai-compatible",
    });
    await service.commitPrepared(production.prepared_settings_id);

    const allocated = await service.prepareCreate({
      template_id: "openai-compatible",
    });
    expect(allocated.profile.alias).toBe("OpenAI-compatible Text 2");
    await service.discardPrepared(allocated.prepared_settings_id);

    await expect(service.prepareCreate({
      alias: "  production  ",
      template_id: "openai-compatible",
    })).rejects.toMatchObject({ code: "PROVIDER_ALIAS_CONFLICT" });

    await expect(service.prepareUpdate({
      alias: "ＰＲＯＤＵＣＴＩＯＮ",
      profile_id: first.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_ALIAS_CONFLICT" });
    expect(service.current().profiles).toHaveLength(2);

    const removed = await service.prepareRemove({
      profile_id: first.profile.profile_id,
    });
    expect(removed.profile.profile_id).toBe(first.profile.profile_id);
    expect(removed.snapshot.profiles).toEqual([production.profile]);
    await service.commitPrepared(removed.prepared_settings_id);
    expect(service.current().profiles).toEqual([production.profile]);
  });

  it("atomically creates a disabled profile from only template-declared fields", async () => {
    const service = await createService();

    const created = await service.prepareCreate({
      alias: "Production",
      endpoint: { origin: "https://production.example" },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    });

    expect(created.profile).toMatchObject({
      alias: "Production",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://production.example",
        proxy: null,
      },
      models: [{ model_id: "production-model" }],
      result_origins: ["https://production.example"],
      template_id: "openai-compatible",
    });
    expect(service.current().profiles).toEqual([]);
    await service.commitPrepared(created.prepared_settings_id);
    expect(service.current().profiles).toEqual([created.profile]);

    await expect(service.prepareCreate({
      alias: "Closed fields stay closed",
      config: { undeclared: "value" },
      template_id: "openai-compatible",
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_CREATE_INVALID" });
  });

  it.each([
    ["https://proxy.example:8443", "https://replacement-proxy.example"],
    ["http://127.0.0.1:10808", "http://127.0.0.1:10809"],
  ])("saves, reopens, preserves and clears proxy %s without widening result origins", async (proxyOrigin, replacementOrigin) => {
    const service = await createService();
    const proxy = { origin: proxyOrigin };
    const created = await service.prepareCreate({
      endpoint: { origin: "https://production.example", proxy },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    });
    await service.commitPrepared(created.prepared_settings_id);

    const reopened = await createService();
    expect(reopened.current().profiles[0]).toMatchObject({
      endpoint: { kind: "https", origin: "https://production.example", proxy },
      result_origins: ["https://production.example"],
    });
    const changedOrigin = await reopened.prepareUpdate({
      endpoint: { origin: "https://replacement.example" },
      profile_id: PROFILE_ID,
    });
    expect(changedOrigin.profile).toMatchObject({
      endpoint: { kind: "https", origin: "https://replacement.example", proxy },
      result_origins: ["https://replacement.example"],
    });
    await reopened.commitPrepared(changedOrigin.prepared_settings_id);

    const replacement = { origin: replacementOrigin };
    const changedProxy = await reopened.prepareUpdate({ endpoint: { proxy: replacement }, profile_id: PROFILE_ID });
    expect(changedProxy.profile).toMatchObject({
      endpoint: { kind: "https", origin: "https://replacement.example", proxy: replacement },
      result_origins: ["https://replacement.example"],
    });
    await reopened.commitPrepared(changedProxy.prepared_settings_id);

    const reopenedAfterUpdate = await createService();
    expect(reopenedAfterUpdate.current().profiles[0]?.endpoint.proxy).toEqual(replacement);
    const cleared = await reopenedAfterUpdate.prepareUpdate({ endpoint: { proxy: null }, profile_id: PROFILE_ID });
    await reopenedAfterUpdate.commitPrepared(cleared.prepared_settings_id);
    expect((await createService()).current().profiles[0]).toMatchObject({
      endpoint: { kind: "https", origin: "https://replacement.example", proxy: null },
      result_origins: ["https://replacement.example"],
    });
  });

  it.each(["comfyui-local", "edge-speech", "ollama", "volcengine-agent-plan", "aliyun-token-plan-personal"])(
    "rejects proxy mutations for %s when its requests do not support proxies",
    async template_id => {
      const service = await createService();
      const endpoint = { proxy: { origin: "http://127.0.0.1:10808" } };
      await expect(service.prepareCreate({ endpoint, template_id })).rejects.toMatchObject({
        code: "PROVIDER_PROFILE_CREATE_INVALID",
      });
      const created = await service.prepareCreate({ template_id });
      await service.commitPrepared(created.prepared_settings_id);
      await expect(service.prepareUpdate({ endpoint, profile_id: created.profile.profile_id })).rejects.toMatchObject({
        code: "PROVIDER_PROFILE_UPDATE_INVALID",
      });
      expect(service.current().profiles[0]?.endpoint.proxy).toBeNull();
    },
  );

  it("requires clearing a saved proxy when changing a self-hosted HTTPS endpoint to loopback", async () => {
    const service = await createService();
    const proxy = { origin: "http://127.0.0.1:10808" };
    const created = await service.prepareCreate({
      endpoint: { origin: "https://gateway.example", proxy },
      model_ids: ["gateway-model"],
      template_id: "litellm-proxy",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const origin = "http://127.0.0.1:4000";
    await expect(service.prepareUpdate({ endpoint: { origin }, profile_id: PROFILE_ID })).rejects.toMatchObject({
      code: "PROVIDER_PROFILE_UPDATE_INVALID",
    });
    const changed = await service.prepareUpdate({ endpoint: { origin, proxy: null }, profile_id: PROFILE_ID });
    expect(changed.profile.endpoint).toEqual({ kind: "local-http", origin, proxy: null });
    await service.commitPrepared(changed.prepared_settings_id);
    await expect(service.prepareUpdate({ endpoint: { proxy }, profile_id: PROFILE_ID })).rejects.toMatchObject({
      code: "PROVIDER_PROFILE_UPDATE_INVALID",
    });
  });

  it("keeps a new profile disabled even when a template default is enabled", async () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      profile_defaults: {
        ...providerTemplateById("openai-compatible").profile_defaults,
        enabled: true,
      },
    };
    const service = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: new CredentialIndex(),
      file: createAtomicFileAdapter(root, "providers.json"),
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_${++preparedSequence}`,
      nextProfileId: () => PROFILE_ID,
      templateById: () => template,
    });

    const created = await service.prepareCreate({ template_id: template.template_id });

    expect(created.profile.enabled).toBe(false);
  });

  it("projects named LLM profiles without exposing fixed base paths or rejecting local credentials", () => {
    for (const templateId of [
      "cloudflare-workers-ai",
      "litellm-proxy",
      "oneapi",
    ]) {
      const template = providerTemplateById(templateId);
      const profile = createProfileFromTemplate({
        alias: template.display_name,
        profile_id: PROFILE_ID,
        template_id: templateId,
      });
      const projected = sanitizeProviderProfileForRenderer(profile, template);
      expect(projected.editable_config).not.toHaveProperty("base_path");
      expect(projected).not.toHaveProperty("credential_ref");

      if (templateId === "litellm-proxy" || templateId === "oneapi") {
        const secretless = reconstructEditableProfile(profile, template, {
          enabled: true,
          endpoint: { origin: "https://llm.example.test" },
          model_ids: ["fixture-model"],
          profile_id: PROFILE_ID,
        });
        expect(secretless.endpoint).toEqual({
          kind: "https",
          origin: "https://llm.example.test",
          proxy: null,
        });
        expect(sanitizeProviderProfileForRenderer(secretless, template)).toMatchObject({
          credential_configured: false,
          credential_required: false,
          enabled: true,
        });
        expect(reconstructEditableProfile(secretless, template, {
          endpoint: { origin: "http://127.0.0.1:4312" },
          profile_id: PROFILE_ID,
        }).endpoint).toEqual({
          kind: "local-http",
          origin: "http://127.0.0.1:4312",
          proxy: null,
        });
        for (const origin of [
          "http://localhost:4312",
          "http://127.0.0.1:4312/path",
          "https://user:pass@llm.example.test",
        ]) {
          expect(() => reconstructEditableProfile(profile, template, {
            endpoint: { origin },
            profile_id: PROFILE_ID,
          })).toThrow(TypeError);
        }
      }
    }
    expect(sanitizeProviderProfileForRenderer(
      createProfileFromTemplate({
        alias: "Cloudflare",
        profile_id: PROFILE_ID,
        template_id: "cloudflare-workers-ai",
      }),
      providerTemplateById("cloudflare-workers-ai"),
    ).editable_config).toEqual({ account_id: "replace-with-account-id" });
  });

  it("preserves a refreshed model catalog across ordinary updates and accepts explicit membership edits", () => {
    const template = providerTemplateById("openai");
    expect(template.model_catalog).toEqual({
      max_models: 10_000,
      mode: "refreshable",
    });
    const base = createProfileFromProviderTemplate({
      alias: "OpenAI Primary",
      profile_id: PROFILE_ID,
      template_id: "openai",
    }, template);
    const models = ["alpha-model", "zeta-model"].map((modelId) => ({
      ...base.models[0]!,
      model_id: modelId,
    }));
    const current = { ...base, models };

    const updated = reconstructEditableProfile(current, template, {
      alias: "OpenAI Renamed",
      limits: { concurrency: 3 },
      profile_id: PROFILE_ID,
    });

    expect(updated.models).toEqual(models);
    expect(updated.models).not.toBe(models);
    expect(updated.alias).toBe("OpenAI Renamed");
    expect(updated.limits.concurrency).toBe(3);
    expect(reconstructEditableProfile(current, template, {
      model_ids: ["another-model", "alpha-model"],
      profile_id: PROFILE_ID,
    }).models.map(({ model_id }) => model_id)).toEqual(["alpha-model", "another-model"]);
  });

  it.each(["openai", "alibaba-qwen", "openai-compatible"])("uses the default %s model list and persists first and last model edits", async (templateId) => {
    const file = new GateFile();
    const service = await createService(undefined, file);
    const created = await service.prepareCreate({ template_id: templateId });
    await service.commitPrepared(created.prepared_settings_id);
    const profileId = created.profile.profile_id;
    const initial = sanitizeProviderProfileForRenderer(created.profile, providerTemplateById(templateId)).models;
    if (templateId === "alibaba-qwen") {
      expect(initial).toContainEqual(expect.objectContaining({model_id: "qwen4-max", capabilities: ["text", "vision"]}));
    } else expect(initial).toEqual([]);

    const edited = await service.prepareUpdate({ profile_id: profileId, model_ids: ["custom-b", "custom-a"] });
    await service.commitPrepared(edited.prepared_settings_id);
    expect(edited.profile.models.map(({ model_id }) => model_id)).toEqual(["custom-a", "custom-b"]);
    await expect(service.prepareUpdate({ profile_id: profileId, model_ids: ["duplicate", "duplicate"] }))
      .rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });

    const cleared = await service.prepareUpdate({ profile_id: profileId, model_ids: [] });
    await service.commitPrepared(cleared.prepared_settings_id);
    const reopened = await createService(undefined, file);
    expect(reopened.current().profiles[0]?.models).toEqual([]);
  });

  it("presets recent OpenAI Image models and persists manual model list changes", async () => {
    const file = new GateFile();
    const service = await createService(undefined, file);
    const created = await service.prepareCreate({ template_id: "openai-image" });
    await service.commitPrepared(created.prepared_settings_id);
    const profileId = created.profile.profile_id;
    expect(created.profile.models.map(({ model_id }) => model_id)).toEqual([
      "gpt-image-2.6-sunburst",
      "gpt-image-2.6-flare",
    ]);

    const edited = await service.prepareUpdate({
      model_ids: ["gpt-image-2.6-flare", "chatgpt-image-latest"],
      profile_id: profileId,
    });
    await service.commitPrepared(edited.prepared_settings_id);
    const reopened = await createService(undefined, file);
    const models = reopened.current().profiles[0]!.models;
    expect(models.map(({ model_id }) => model_id)).toEqual([
      "chatgpt-image-latest",
      "gpt-image-2.6-flare",
    ]);
    expect(models.every((model) => isModelCapabilityCandidate(model, "image"))).toBe(true);

    const cleared = await reopened.prepareUpdate({ model_ids: [], profile_id: profileId });
    await reopened.commitPrepared(cleared.prepared_settings_id);
    expect((await createService(undefined, file)).current().profiles[0]?.models).toEqual([]);
  });

  it("loads the existing saved gpt-image-2 descriptor alongside the new OpenAI Image presets", async () => {
    const template = providerTemplateById("openai-image");
    const profile = createProfileFromProviderTemplate({
      alias: "Existing OpenAI Image",
      profile_id: PROFILE_ID,
      template_id: "openai-image",
    }, template);
    const existing = {
      ...profile,
      models: [{ ...profile.models[0]!, model_id: "gpt-image-2", version: "2026-04-21" }],
    };
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      schema_version: 6,
      revision: 1,
      defaults: {},
      agent_defaults: {},
      profiles: [existing],
    }));
    const service = await createService(undefined, file);

    expect(service.current().profiles[0]?.models).toEqual(existing.models);
  });

  it("replaces the OpenAI Image model list with the refreshed image descriptors", async () => {
    const file = new GateFile();
    const service = await createService(undefined, file);
    const created = await service.prepareCreate({ template_id: "openai-image" });
    await service.commitPrepared(created.prepared_settings_id);
    const profileId = created.profile.profile_id;
    const models = [{ ...created.profile.models[0]!, model_id: "gpt-image-2" }];

    const refreshed = await service.prepareModelRefresh(profileId, models);
    await service.commitPrepared(refreshed.prepared_settings_id);
    const reopened = await createService(undefined, file);
    expect(reopened.current().profiles[0]?.models).toEqual(models);
    await expect(reopened.prepareModelRefresh(profileId, [{ ...MODEL }]))
      .rejects.toMatchObject({ code: "PROVIDER_MODEL_REFRESH_INVALID" });
    expect(reopened.current().profiles[0]?.models).toEqual(models);
  });

  it("adds current DashScope models on demand and preserves the edited list and default", async () => {
    const template = providerTemplateById("dashscope-media");
    const profile = createProfileFromProviderTemplate({
      alias: "Existing DashScope",
      profile_id: PROFILE_ID,
      template_id: "dashscope-media",
    }, template);
    const additions = ["qwen3.8-max", "wan2.7-i2v", "wan2.7-r2v", "wan2.7-t2v"];
    const models = profile.models.filter(({ model_id }) => !additions.includes(model_id));
    const existing = { ...profile, credential_ref: CREDENTIAL_REF, enabled: true, models };
    const selection = {
      model_id: "wan2.7-i2v-2026-04-25",
      profile_id: PROFILE_ID,
      provider_id: "dashscope",
    };
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      schema_version: 6,
      revision: 1,
      defaults: { video: selection },
      agent_defaults: {},
      profiles: [existing],
    }));
    const service = await createService(undefined, file);

    expect(service.current().profiles[0]).toEqual(existing);
    const modelIds = [selection.model_id, ...additions].sort();
    const edited = await service.prepareUpdate({ profile_id: PROFILE_ID, model_ids: modelIds });
    await service.commitPrepared(edited.prepared_settings_id);
    const reopened = await createService(undefined, file);
    expect(reopened.current().profiles[0]?.models.map(({ model_id }) => model_id)).toEqual(modelIds);
    expect(reopened.current().defaults.video).toEqual(selection);
    await expect(reopened.prepareUpdate({ profile_id: PROFILE_ID, model_ids: ["unknown-dashscope-model"] }))
      .rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
  });

  it("activates newly supported Agent Plan models saved as pending", async () => {
    const template = providerTemplateById("volcengine-agent-plan");
    const base = createProfileFromProviderTemplate({
      alias: "Existing Agent Plan",
      profile_id: PROFILE_ID,
      template_id: "volcengine-agent-plan",
    }, template);
    const pendingAlias = arkAgentPlanPendingModelDescriptor("glm-latest");
    const pendingUnknown = arkAgentPlanPendingModelDescriptor("future-model");
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({
      schema_version: 6,
      revision: 1,
      defaults: {},
      agent_defaults: {},
      profiles: [{ ...base, models: [pendingAlias, pendingUnknown] }],
    }));
    const service = await createService(undefined, file);
    const [alias, unknown] = service.current().profiles[0]!.models;

    expect(alias).toMatchObject({ model_id: "glm-latest", capabilities: ["text"], verified: true });
    expect(alias?.catalog_status).toBeUndefined();
    expect(unknown).toEqual(pendingUnknown);
    expect(file.writes).toHaveLength(0);
  });

  it("saves and clears manually assigned Agent Plan model types", async () => {
    const file = new GateFile();
    const service = await createService(undefined, file);
    const created = await service.prepareCreate({ template_id: "volcengine-agent-plan" });
    await service.commitPrepared(created.prepared_settings_id);
    const profileId = created.profile.profile_id;
    const modelTypes = [
      { model_id: "new-chat-model", type: "text" },
      { model_id: "new-image-model", type: "image" },
      { model_id: "new-video-model", type: "video" },
    ] as const;
    const classified = await service.prepareUpdate({
      profile_id: profileId,
      model_ids: modelTypes.map(({ model_id }) => model_id),
      model_types: modelTypes,
    });
    await service.commitPrepared(classified.prepared_settings_id);
    const reopened = await createService(undefined, file);
    for (const { model_id, type } of modelTypes) {
      const model = reopened.list()[0]!.models.find((entry) => entry.model_id === model_id)!;
      expect(model).toMatchObject({ catalog_status: "available", capabilities: [type] });
      expect(isModelCapabilityCandidate(model, type)).toBe(true);
    }
    const cleared = await reopened.prepareUpdate({
      profile_id: profileId,
      model_types: [{ model_id: "new-video-model", type: null }],
    });
    expect(cleared.profile.models.find(({ model_id }) => model_id === "new-video-model"))
      .toEqual(arkAgentPlanPendingModelDescriptor("new-video-model"));

    await expect(reopened.prepareUpdate({
      profile_id: profileId,
      model_ids: ["glm-latest"],
      model_types: [{ model_id: "glm-latest", type: "video" }],
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
  });

  it("keeps manually added Token Plan IDs out of selections until catalog discovery validates them", async () => {
    const service = await createService();
    const created = await service.prepareCreate({ template_id: "aliyun-token-plan-personal" });
    await service.commitPrepared(created.prepared_settings_id);
    expect(created.profile.models).toEqual([]);
    const profileId = created.profile.profile_id;
    const pendingId = "future-qwen-preview";
    const modelSettings = { model_id: pendingId, context_window_tokens: 65536,
      reasoning_capability: { schema_version: 1, dialect: "provider-default" } } as const;
    const manual = await service.prepareUpdate({
      profile_id: profileId,
      model_ids: [pendingId, "qwen3.6-flash"],
      model_types: [{ model_id: pendingId, type: "text" }],
      model_settings: [modelSettings],
    });
    await service.commitPrepared(manual.prepared_settings_id);
    const pending = manual.profile.models.find(({ model_id }) => model_id === pendingId)!;
    expect(pending).toMatchObject({ catalog_status: "pending", verified: false, capabilities: ["text"], ...modelSettings });
    expect(isModelCapabilityCandidate(pending, "text")).toBe(false);

    const discovered = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
      object: "list",
      data: [{ object: "model", id: pendingId }],
    })), manual.profile.models);
    const refreshed = await service.prepareModelRefresh(profileId, discovered);
    await service.commitPrepared(refreshed.prepared_settings_id);
    const available = refreshed.profile.models.find(({ model_id }) => model_id === pendingId)!;
    expect(isModelCapabilityCandidate(available, "text")).toBe(true);
    expect(available).toMatchObject(modelSettings);
    expect(refreshed.profile.models.some(({ model_id }) => model_id === "qwen3.6-flash")).toBe(false);

    const renamed = await service.prepareUpdate({ profile_id: profileId, model_ids: ["another-unknown-id"] });
    expect(renamed.profile.models).toMatchObject([{ model_id: "another-unknown-id", catalog_status: "pending", verified: false }]);
  });

  it("prepares a model-only snapshot candidate without changing defaults or sibling authority", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "OpenAI Primary",
      model_ids: ["current-model"],
      template_id: "openai",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const sibling = await service.prepareCreate({
      alias: "OpenAI Sibling",
      model_ids: ["sibling-model"],
      template_id: "openai",
    });
    await service.commitPrepared(sibling.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);
    const defaulted = await service.prepareSetDefault({
      capability: "text",
      model_id: "current-model",
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(defaulted.prepared_settings_id);
    const agentDefaulted = await service.prepareSetAgentDefault({
      model_id: "current-model",
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(agentDefaulted.prepared_settings_id);
    const before = service.current();
    const siblingBefore = before.profiles.find(
      ({ profile_id }) => profile_id === sibling.profile.profile_id,
    );
    const models = ["current-model", "new-model"].map((modelId) => ({
      ...enabled.profile.models[0]!,
      model_id: modelId,
    }));

    const refreshed = await service.prepareModelRefresh(
      created.profile.profile_id,
      models,
    );

    expect(refreshed.snapshot.defaults).toEqual(before.defaults);
    expect(refreshed.snapshot.agent_defaults).toEqual(before.agent_defaults);
    expect(refreshed.snapshot.profiles.find(
      ({ profile_id }) => profile_id === sibling.profile.profile_id,
    )).toEqual(siblingBefore);
    expect(refreshed.profile).toEqual({ ...enabled.profile, models });
    expect(service.current()).toBe(before);
    await service.discardPrepared(refreshed.prepared_settings_id);

    const reconciled = await service.prepareModelRefresh(created.profile.profile_id, [{
      ...enabled.profile.models[0]!,
      model_id: "different-model",
    }]);
    expect(reconciled.snapshot.defaults).toEqual({});
    expect(reconciled.snapshot.agent_defaults).toEqual({});
    await service.discardPrepared(reconciled.prepared_settings_id);
    expect(service.current()).toBe(before);
  });

  it("reconstructs only declared integer config and limit fields", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "model-id", name: "model_id" },
        { kind: "integer" as const, maximum: 8, minimum: 1, name: "concurrency" },
        {
          kind: "integer" as const,
          maximum: 120_000,
          minimum: 1_000,
          name: "total_timeout_ms",
        },
        { default: 7, kind: "integer" as const, maximum: 10, minimum: 0, name: "seed" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    }, template);

    const reconstructed = reconstructEditableProfile(base, template, {
      config: { seed: 9 },
      limits: { concurrency: 4, total_timeout_ms: 90_000 },
      profile_id: PROFILE_ID,
    });

    expect(reconstructed.config).toEqual({ seed: 9 });
    expect(reconstructed.limits).toEqual({
      ...LIMITS,
      concurrency: 4,
      first_byte_timeout_ms: 90_000,
      idle_timeout_ms: 90_000,
      total_timeout_ms: 90_000,
    });
    expect(() => reconstructEditableProfile(base, template, {
      limits: { max_attempts: 4 },
      profile_id: PROFILE_ID,
    })).toThrow("Provider execution limit is not editable");
    expect(() => reconstructEditableProfile(base, template, {
      config: { concurrency: 4 },
      profile_id: PROFILE_ID,
    })).toThrow("Provider config field is not editable");
    expect(() => reconstructEditableProfile({
      ...base,
      config: { ...base.config, undeclared: "closed" },
    }, template, {
      profile_id: PROFILE_ID,
    })).toThrow("Provider config field is not editable");
  });

  it("reconstructs only official Azure resource origins", () => {
    const template = providerTemplateById("azure-openai");
    const profile = createProfileFromTemplate({
      alias: "Azure",
      profile_id: PROFILE_ID,
      template_id: "azure-openai",
    });
    for (const origin of [
      "https://northwind.openai.azure.com",
      "https://northwind.services.ai.azure.com",
    ]) {
      expect(reconstructEditableProfile(profile, template, {
        endpoint: { origin },
        profile_id: PROFILE_ID,
      }).endpoint).toEqual({ kind: "https", origin, proxy: null });
    }
    for (const origin of [
      "https://evil.invalid",
      "https://northwind.openai.azure.com.evil.invalid",
      "https://nested.northwind.openai.azure.com",
      "https://northwind.openai.azure.com/path",
      "https://user@northwind.openai.azure.com",
    ]) {
      expect(() => reconstructEditableProfile(profile, template, {
        endpoint: { origin },
        profile_id: PROFILE_ID,
      })).toThrow(TypeError);
    }
  });

  it.each([
    {
      config: undefined,
      endpoint: undefined,
      model_id: "gpt-4.1-mini",
      template_id: "openai",
    },
    {
      config: { account_id: "023e105f4ecef8ad9ca31a8372d0c353" },
      endpoint: undefined,
      model_id: "@cf/meta/llama-3.1-8b-instruct",
      template_id: "cloudflare-workers-ai",
    },
    {
      config: undefined,
      endpoint: { origin: "https://northwind.openai.azure.com" },
      model_id: "production-chat-deployment",
      template_id: "azure-openai",
    },
  ])("rejects enabled $template_id placeholders until closed values are supplied", async ({
    config,
    endpoint,
    model_id: modelId,
    template_id: templateId,
  }) => {
    const service = await createService();
    const placeholder = providerTemplateById(templateId).profile_defaults.models[0]!.model_id;
    const created = await service.prepareCreate({ template_id: templateId, model_ids: [placeholder] });
    await service.commitPrepared(created.prepared_settings_id);
    const attached = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(attached.prepared_settings_id);

    await expect(service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });

    const updated = await service.prepareUpdate({
      ...(config === undefined ? {} : { config }),
      ...(endpoint === undefined ? {} : { endpoint }),
      enabled: true,
      model_ids: [modelId],
      profile_id: created.profile.profile_id,
    });
    expect(updated.profile).toMatchObject({
      enabled: true,
      models: [{ model_id: modelId }],
    });
  });

  it("rejects a reconstructed candidate that omits a required config field", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "model-id", name: "model_id" },
        { kind: "single-line", minimum: 1, name: "region" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    }, template);

    expect(() => reconstructEditableProfile(base, template, {
      profile_id: PROFILE_ID,
    })).toThrow("Provider config field is required");
  });

  it("materializes declared config defaults into the complete candidate", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "model-id", name: "model_id" },
        { kind: "single-line", minimum: 1, name: "region" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    }, template);

    const reconstructed = reconstructEditableProfile(base, template, {
      config: { region: "east" },
      profile_id: PROFILE_ID,
    });

    expect(reconstructed.config).toEqual({ region: "east", seed: 7 });
  });

  it("merges a partial config update without dropping declared siblings", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "model-id", name: "model_id" },
        { kind: "single-line", minimum: 1, name: "region" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    }, template);
    const current = reconstructEditableProfile(base, template, {
      config: { region: "east", seed: 8 },
      profile_id: PROFILE_ID,
    });

    const reconstructed = reconstructEditableProfile(current, template, {
      config: { seed: 9 },
      profile_id: PROFILE_ID,
    });

    expect(reconstructed.config).toEqual({ region: "east", seed: 9 });
  });

  it("reconstructs updates from template authority and rejects undeclared edits", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Production",
      template_id: "openai-compatible",
    });
    await service.commitPrepared(created.prepared_settings_id);

    const updated = await service.prepareUpdate({
      endpoint: { origin: "https://api.example" },
      model_ids: ["fixture-model"],
      profile_id: created.profile.profile_id,
    });
    expect(updated.profile).toMatchObject({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      endpoint: { kind: "https", origin: "https://api.example", proxy: null },
      models: [{
        adapter: { id: "openai-compatible", version: "1.0.0" },
        model_id: "fixture-model",
        provider_id: "openai-compatible",
      }],
      profile_id: created.profile.profile_id,
      provider_id: "openai-compatible",
      result_origins: ["https://api.example"],
      template_id: "openai-compatible",
      template_version: 1,
    });
    await service.discardPrepared(updated.prepared_settings_id);

    await expect(service.prepareUpdate({
      config: { undeclared: true },
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
    await expect(service.prepareUpdate({
      limits: LIMITS,
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
    await expect(service.prepareUpdate({
      profile_id: created.profile.profile_id,
      provider_id: "attacker",
    } as never)).rejects.toMatchObject({ code: "PROVIDER_PROFILE_UPDATE_INVALID" });
  });

  it("clears the exact default when its provider is removed", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Production",
      template_id: "dashscope-media",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareUpsert(currentDraft(created.profile, {
      credential_ref: CREDENTIAL_REF,
      enabled: true,
    }));
    await service.commitPrepared(credentialed.prepared_settings_id);

    const selected = await service.prepareSetDefault({
      capability: "image",
      model_id: "wan2.6-t2i",
      profile_id: created.profile.profile_id,
    });
    expect(selected.snapshot.defaults.image).toEqual({
      model_id: "wan2.6-t2i",
      profile_id: created.profile.profile_id,
      provider_id: "dashscope",
    });
    await service.commitPrepared(selected.prepared_settings_id);
    await expect(service.prepareSetDefault({
      capability: "image",
      model_id: "wrong-model",
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_DEFAULT_INVALID" });
    const removed = await service.prepareRemove({
      profile_id: created.profile.profile_id,
    });
    expect(removed.snapshot.defaults).toEqual({});
    expect(removed.snapshot.profiles).toEqual([]);
    await service.commitPrepared(removed.prepared_settings_id);
    expect(service.current()).toEqual(removed.snapshot);
  });

  it("upgrades a saved DeepSeek image input and offers HappyWan on refresh without inventing JSON authority", async () => {
    const profile = createProfileFromTemplate({ alias: "Current Token Plan", profile_id: PROFILE_ID, template_id: "aliyun-token-plan-personal" });
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
      object: "list", data: [{ object: "model", id: "deepseek-v4.1-flash-1017" }],
    })));
    const planning = { model_id: "deepseek-v4.1-flash-1017", profile_id: PROFILE_ID, provider_id: "aliyun-token-plan" };
    const previousText = {
      ...models.find(model => model.model_id === planning.model_id)!,
      capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text"],
      context_window_tokens: 65_536,
    };
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({ schema_version: 6, revision: 12, defaults: {}, agent_defaults: { planning },
      profiles: [{ ...profile, enabled: true, credential_ref: CREDENTIAL_REF, models: [previousText] }],
    }));
    const original = new Uint8Array(file.value);
    const service = await createService(new CredentialIndex(), file);
    const current = service.current();
    const { models: _models, ...profileFields } = profile;

    expect(current.profiles[0]?.models).toMatchObject([{
      model_id: planning.model_id, capabilities: ["text", "vision"], input_modalities: ["text", "image"],
      output_modalities: ["text"], context_window_tokens: 65_536,
    }]);
    expect(current.profiles[0]?.models.find(model => model.model_id === planning.model_id)?.capability_observations).toBeUndefined();
    expect(current).toMatchObject({ revision: 12, agent_defaults: { planning }, profiles: [{ ...profileFields, enabled: true, credential_ref: CREDENTIAL_REF }] });
    expect(file.value).toEqual(original);
    const refreshed = await service.prepareModelRefresh(PROFILE_ID, models);
    expect(refreshed.snapshot).toMatchObject({ revision: 13, agent_defaults: { planning } });
    await service.commitPrepared(refreshed.prepared_settings_id);
    const reopened = await createService(new CredentialIndex(), file);
    expect(reopened.current().snapshot_id).toBe(refreshed.snapshot.snapshot_id);
    expect(reopened.current().agent_defaults.planning).toEqual(planning);
    const video = {...planning, model_id: "happywan"};
    const defaults = {vision: planning, video};
    const selection = await reopened.prepareSetGlobalModelSettings({agent_defaults: {planning}, defaults});
    await reopened.commitPrepared(selection.prepared_settings_id);
    const selected = await createService(new CredentialIndex(), file);
    expect(selected.current().defaults).toEqual(defaults);
    expect(selected.current().profiles[0]?.models.find(model => model.model_id === planning.model_id)?.context_window_tokens).toBe(65_536);
    const curated = await selected.prepareUpdate({profile_id: PROFILE_ID, model_ids: [planning.model_id]});
    await selected.commitPrepared(curated.prepared_settings_id);
    const reloaded = await createService(new CredentialIndex(), file);
    expect(reloaded.current().profiles[0]?.models.map(model => model.model_id)).toEqual([planning.model_id]);
    expect(reloaded.current().defaults).toEqual({vision: planning});
  });

  it("preserves unverified structured-output planning selections separately from execution readiness", async () => {
    const profile = createProfileFromTemplate({ alias: "Text-only Token Plan", profile_id: PROFILE_ID, template_id: "aliyun-token-plan-personal" });
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({ object: "list", data: [{ object: "model", id: "auto" }] })));
    const file = new GateFile();
    file.value = new TextEncoder().encode(JSON.stringify({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {},
      profiles: [{ ...profile, enabled: true, credential_ref: CREDENTIAL_REF, models }],
    }));
    const service = await createService(new CredentialIndex(), file);
    const selected = { model_id: "auto", profile_id: PROFILE_ID, provider_id: "aliyun-token-plan" };

    expect((await service.prepareSetAgentDefault({ model_id: "auto", profile_id: PROFILE_ID })).snapshot.agent_defaults.planning).toEqual(selected);
    expect((await service.prepareSetGlobalModelSettings({ agent_defaults: { planning: selected }, defaults: {} })).snapshot.agent_defaults.planning).toEqual(selected);
    expect((await service.prepareSetGlobalModelSettings({ agent_defaults: {}, defaults: { text: selected } })).snapshot.defaults.text)
      .toEqual(selected);
  });

  it("sets Agent planning independently and clears it with the selected profile", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Agent Text",
      model_ids: ["qwen-max"],
      template_id: "alibaba-qwen",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);

    const selected = await service.prepareSetAgentDefault({
      model_id: "qwen-max",
      profile_id: enabled.profile.profile_id,
    });
    expect(selected.snapshot.agent_defaults.planning).toEqual({
      model_id: "qwen-max",
      profile_id: enabled.profile.profile_id,
      provider_id: enabled.profile.provider_id,
    });
    expect(selected.snapshot.defaults).toEqual(service.current().defaults);
    await service.commitPrepared(selected.prepared_settings_id);

    const disabled = await service.prepareUpdate({
      enabled: false,
      profile_id: enabled.profile.profile_id,
    });
    expect(disabled.snapshot.agent_defaults).toEqual({});
    await service.discardPrepared(disabled.prepared_settings_id);

    const removed = await service.prepareRemove({
      profile_id: enabled.profile.profile_id,
    });
    expect(removed.snapshot.agent_defaults).toEqual({});
    expect(removed.snapshot.defaults).toEqual({});
  });

  it("atomically replaces global defaults and preserves Automatic across provider saves", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Token Plan",
      template_id: "aliyun-token-plan-personal",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const refreshed = await service.prepareModelRefresh(
      created.profile.profile_id,
      listTokenPlanReviewedModelDescriptors(),
    );
    await service.commitPrepared(refreshed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);
    const planning = {
      model_id: "qwen3.8-max",
      profile_id: created.profile.profile_id,
      provider_id: "aliyun-token-plan",
    } as const;
    const exact = {
      agent_defaults: {
        managed_tools: {
          max_calls: 3,
          tools: ["web_search", "web_extractor"],
        },
        planning,
      },
      defaults: { text: planning },
    } as const;

    const selected = await service.prepareSetGlobalModelSettings(exact);
    expect(selected.snapshot).toMatchObject(exact);
    await service.commitPrepared(selected.prepared_settings_id);

    for (const invalid of [
      {
        agent_defaults: {
          managed_tools: { max_calls: 1, tools: ["web_search"] },
        },
        defaults: {},
      },
      {
        agent_defaults: { planning: { ...planning, profile_id: PROFILE_IDS[7] } },
        defaults: {},
      },
      {
        agent_defaults: {},
        defaults: { image: planning },
      },
    ]) {
      await expect(service.prepareSetGlobalModelSettings(invalid as never))
        .rejects.toMatchObject({ code: "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID" });
    }

    const automatic = await service.prepareSetGlobalModelSettings({
      agent_defaults: {},
      defaults: {},
    });
    expect(automatic.snapshot).toMatchObject({ agent_defaults: {}, defaults: {} });
    await service.commitPrepared(automatic.prepared_settings_id);

    const savedProvider = await service.prepareUpsert(currentDraft(enabled.profile));
    expect(savedProvider.snapshot).toMatchObject({ agent_defaults: {}, defaults: {} });
  });

  it("atomically saves only Harness tools supported by the exact Agent planning model", async () => {
    const service = await createService();
    const created = await service.prepareCreate({
      alias: "Token Plan",
      template_id: "aliyun-token-plan-personal",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const refreshed = await service.prepareModelRefresh(
      created.profile.profile_id,
      listTokenPlanReviewedModelDescriptors(),
    );
    await service.commitPrepared(refreshed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);

    const selected = await service.prepareSetAgentDefault({
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "qwen3.8-max",
      profile_id: created.profile.profile_id,
    });

    expect(selected.snapshot.agent_defaults).toEqual({
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      planning: {
        model_id: "qwen3.8-max",
        profile_id: created.profile.profile_id,
        provider_id: "aliyun-token-plan",
      },
    });
    expect(selected.snapshot.revision).toBe(service.current().revision + 1);
    await service.commitPrepared(selected.prepared_settings_id);

    const disabled = await service.prepareUpdate({
      enabled: false,
      profile_id: created.profile.profile_id,
    });
    expect(disabled.snapshot.agent_defaults).toEqual({});
    await service.discardPrepared(disabled.prepared_settings_id);

    const removed = await service.prepareRemove({
      profile_id: created.profile.profile_id,
    });
    expect(removed.snapshot.agent_defaults).toEqual({});
    await service.discardPrepared(removed.prepared_settings_id);

    const reducedTools = listTokenPlanReviewedModelDescriptors().map((model) =>
      model.model_id === "qwen3.8-max"
        ? { ...model, managed_tools: ["web_search"] as Array<"web_search"> }
        : model
    );
    const reconciled = await service.prepareModelRefresh(
      created.profile.profile_id,
      reducedTools,
    );
    expect(reconciled.snapshot.agent_defaults).toEqual({
      planning: selected.snapshot.agent_defaults.planning,
    });
    await service.discardPrepared(reconciled.prepared_settings_id);

    await expect(service.prepareSetAgentDefault({
      managed_tools: { max_calls: 1, tools: ["image_search"] },
      model_id: "qwen3.7-max",
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_AGENT_DEFAULT_INVALID" });
  });

  it("rejects Agent planning selection when template scope is Direct-only", async () => {
    const ordinary = providerTemplateById("alibaba-qwen");
    const directOnly: ProviderTemplate = {
      ...ordinary,
      invocation_scopes: ["direct"],
    };
    const service = await createService(
      new CredentialIndex(),
      createAtomicFileAdapter(root, "providers.json"),
      createProviderConfigSnapshot,
      0,
      (templateId) => templateId === directOnly.template_id
        ? directOnly
        : providerTemplateById(templateId),
    );
    const created = await service.prepareCreate({
      model_ids: ["qwen-max"],
      template_id: directOnly.template_id,
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);

    await expect(service.prepareSetAgentDefault({
      model_id: "qwen-max",
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_AGENT_DEFAULT_INVALID" });
  });

  it("rejects a forged Direct default selection for an Agent-only template", async () => {
    const ordinary = providerTemplateById("alibaba-qwen");
    const agentOnly: ProviderTemplate = {
      ...ordinary,
      invocation_scopes: ["agent-interactive"],
    };
    const service = await createService(
      new CredentialIndex(),
      createAtomicFileAdapter(root, "providers.json"),
      createProviderConfigSnapshot,
      0,
      (templateId) => templateId === agentOnly.template_id
        ? agentOnly
        : providerTemplateById(templateId),
    );
    const created = await service.prepareCreate({
      model_ids: ["qwen-max"],
      template_id: agentOnly.template_id,
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareAttachCredential(
      created.profile.profile_id,
      CREDENTIAL_REF,
    );
    await service.commitPrepared(credentialed.prepared_settings_id);
    const enabled = await service.prepareUpdate({
      enabled: true,
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(enabled.prepared_settings_id);

    await expect(service.prepareSetDefault({
      capability: "text",
      model_id: "qwen-max",
      profile_id: created.profile.profile_id,
    })).rejects.toMatchObject({ code: "PROVIDER_DEFAULT_INVALID" });
  });

  it("reconciles invalid defaults and preserves valid defaults for narrow changes", async () => {
    const credentials = new CredentialIndex();
    credentials.configuredRefs.add(SECOND_CREDENTIAL_REF);
    const service = await createService(credentials);
    const created = await service.prepareCreate({
      alias: "Production",
      template_id: "dashscope-media",
    });
    await service.commitPrepared(created.prepared_settings_id);
    const credentialed = await service.prepareUpsert(currentDraft(created.profile, {
      credential_ref: CREDENTIAL_REF,
      enabled: true,
    }));
    await service.commitPrepared(credentialed.prepared_settings_id);
    const selected = await service.prepareSetDefault({
      capability: "image",
      model_id: "wan2.6-t2i",
      profile_id: created.profile.profile_id,
    });
    await service.commitPrepared(selected.prepared_settings_id);

    const disabled = await service.prepareUpdate({
      enabled: false,
      profile_id: created.profile.profile_id,
    });
    expect(disabled.snapshot.defaults).toEqual({});
    await service.discardPrepared(disabled.prepared_settings_id);
    expect(service.current().defaults).toEqual(selected.snapshot.defaults);

    const attached = await service.prepareAttachCredential(
      created.profile.profile_id,
      SECOND_CREDENTIAL_REF,
    );
    expect(attached.profile.credential_ref).toBe(SECOND_CREDENTIAL_REF);
    expect(attached.snapshot.defaults).toEqual(service.current().defaults);
  });

  it("never reissues or consumes one prepared settings ID twice", async () => {
    const file = new GateFile();
    const service = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: new CredentialIndex(),
      file,
      nextPreparedSettingsId: () => "prepared_provider_settings_reused",
      nextProfileId: () => PROFILE_ID,
    });
    const created = await service.prepareCreate({
      template_id: "openai-compatible",
    });
    await service.commitPrepared(created.prepared_settings_id);
    await expect(service.commitPrepared(created.prepared_settings_id))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(service.prepareUpdate({
      alias: "Renamed",
      profile_id: PROFILE_ID,
    })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});

it("saves explicit thinking declarations and context windows through existing model updates", () => {
  const template = providerTemplateById("openai");
  const current = createProfileFromTemplate({ template_id: "openai", alias: "Studio", profile_id: PROFILE_ID });
  const model = current.models[0]!;
  const reasoning_capability = { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high", "max"] as const, json_mode: "supported" as const };
  const changed = reconstructEditableProfile(current, template, { profile_id: PROFILE_ID, model_settings: [{ model_id: model.model_id, context_window_tokens: 131072, reasoning_capability }] });
  expect(changed.models[0]).toMatchObject({ context_window_tokens: 131072, reasoning_capability });
  const ordinaryEdit = reconstructEditableProfile(changed, template, { profile_id: PROFILE_ID, alias: "Updated" });
  expect(ordinaryEdit.models[0]).toMatchObject({ context_window_tokens: 131072, reasoning_capability });
  const cleared = reconstructEditableProfile(changed, template, { profile_id: PROFILE_ID, model_settings: [{ model_id: model.model_id, context_window_tokens: null, reasoning_capability: null }] });
  expect(cleared.models[0]?.context_window_tokens).toBeUndefined();
  expect(cleared.models[0]?.reasoning_capability).toBeUndefined();
});
