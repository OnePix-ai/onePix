import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  providerTemplateById,
} from "@onepix/provider-adapters";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import {
  PersistentProviderSettingsService,
  reconstructEditableProfile,
} from "../src/main/provider-settings-service.js";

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

  const open = (): Promise<PersistentProviderSettingsService> =>
    PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { configured: async () => false },
      file: createAtomicFileAdapter(root, "providers.json"),
      nextPreparedSettingsId: () => `prepared_provider_settings_${++preparedSequence}`,
      nextProfileId: () => PROFILE_ID,
      templateById: providerTemplateById,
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
    ["alibaba-qwen", "https://gateway.example"],
    ["openai", "https://gateway.example"],
  ])("rejects a forbidden %s origin %s", (templateId, origin) => {
    const base = createProfileFromTemplate({ alias: "Saved", profile_id: PROFILE_ID, template_id: templateId });
    expect(() => reconstructEditableProfile(base, providerTemplateById(templateId), {
      endpoint: { origin },
      profile_id: PROFILE_ID,
    })).toThrow();
  });

  it("keeps fixed base paths, result origins, proxy, and undeclared retry policies closed", () => {
    const template = providerTemplateById("openai-compatible");
    const base = createProfileFromTemplate({ alias: "Saved", profile_id: PROFILE_ID, template_id: template.template_id });
    expect(() => reconstructEditableProfile(base, template, {
      config: { base_path: "/untrusted" }, profile_id: PROFILE_ID,
    })).toThrow();
    expect(() => assertProfileMatchesTemplate({
      ...base, endpoint: { kind: "https", origin: base.endpoint.origin, proxy: { origin: "https://proxy.example" } },
    })).toThrow();
    expect(() => assertProfileMatchesTemplate({
      ...base, result_origins: ["https://untrusted.example"],
    })).toThrow();
    expect(() => reconstructEditableProfile(base, template, {
      limits: { max_attempts: 4 }, profile_id: PROFILE_ID,
    })).toThrow();
  });
});
