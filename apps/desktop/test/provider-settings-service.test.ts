import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
  type ProviderProfileDraft,
  type ProviderProfileId,
} from "@onepix/model-ports";
import {
  createDashScopeBindings,
  createKlingBindings,
  createOpenAiImageBindings,
  createProviderConfigSnapshot,
  createVolcengineArkBindings,
} from "@onepix/provider-adapters";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import type { AtomicFileAdapter } from "../src/main/credential-service.js";
import {
  PersistentProviderSettingsService,
  ProviderSettingsServiceError,
} from "../src/main/provider-settings-service.js";
import { sanitizeProviderProfileForRenderer } from "../src/shared/settings-sanitizer.js";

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
  verified: true,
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
      ...overrides,
    };
  }

  async function createService(
    credentials = new CredentialIndex(),
    file: AtomicFileAdapter = createAtomicFileAdapter(root, "providers.json"),
    createSnapshot: (
      body: ProviderConfigSnapshotBody,
    ) => ProviderConfigSnapshot = createProviderConfigSnapshot,
    profileStart = 0,
  ): Promise<PersistentProviderSettingsService> {
    let profileSequence = profileStart;
    return PersistentProviderSettingsService.create({
      createSnapshot,
      credentials,
      file,
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_${++preparedSequence}`,
      nextProfileId: () => PROFILE_IDS[profileSequence++]!,
    });
  }

  it("creates and reopens exactly eight deterministic disabled starter profiles", async () => {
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
      defaults: {},
      profiles: [
        {
          credential_kind: "bearer",
          display_name: "OpenAI-compatible Text",
          enabled: false,
          profile_id: PROFILE_ID,
          provider_id: "openai-compatible",
          result_origins: ["https://api.openai.com"],
        },
        {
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
          profile_id: PROFILE_IDS[1],
          provider_id: "comfyui.local",
          result_origins: [],
        },
        {
          adapter: { id: "runninghub", version: "1.0.0" },
          credential_kind: "bearer",
          display_name: "RunningHub Workflows",
          enabled: false,
          endpoint: {
            kind: "https",
            origin: "https://www.runninghub.cn",
            proxy: null,
          },
          profile_id: PROFILE_IDS[2],
          provider_id: "runninghub",
          result_origins: ["https://www.runninghub.cn"],
        },
        {
          adapter: { id: "dashscope-media", version: "1.0.0" },
          credential_kind: "bearer",
          display_name: "DashScope Direct Media",
          enabled: false,
          profile_id: PROFILE_IDS[3],
          provider_id: "dashscope",
        },
        {
          adapter: { id: "openai-image", version: "1.0.0" },
          credential_kind: "bearer",
          display_name: "OpenAI Image",
          enabled: false,
          profile_id: PROFILE_IDS[4],
          provider_id: "openai-image",
          result_origins: [],
        },
        {
          adapter: { id: "volcengine-ark-media", version: "1.0.0" },
          credential_kind: "bearer",
          display_name: "Volcengine Ark",
          enabled: false,
          profile_id: PROFILE_IDS[5],
          provider_id: "volcengine-ark",
        },
        {
          adapter: { id: "kling-video", version: "1.0.0" },
          credential_kind: "kling-access-secret",
          display_name: "Kling Video",
          enabled: false,
          profile_id: PROFILE_IDS[6],
          provider_id: "kling",
        },
        {
          adapter: { id: "edge-speech", version: "1.0.0" },
          credential_kind: "none",
          display_name: "Edge Speech",
          enabled: false,
          endpoint: {
            kind: "edge-speech",
            origin: "https://speech.platform.bing.com",
            proxy: null,
          },
          profile_id: PROFILE_IDS[7],
          provider_id: "edge-speech",
          result_origins: [],
        },
      ],
      revision: 0,
      schema_version: 3,
    });
    expect(service.current().profiles).toHaveLength(8);
    expect(new Set(service.current().profiles.map(({ profile_id }) => profile_id)))
      .toHaveLength(8);
    expect(service.current().profiles.every((profile) => !profile.enabled)).toBe(true);
    expect(service.current().profiles.every(
      (profile) => profile.credential_ref === undefined,
    )).toBe(true);
    expect(service.current().profiles.slice(1, 3).every(
      (profile) => profile.models.every((model) => !model.verified),
    )).toBe(true);
    expect(service.current().profiles[1]?.models[0]?.capabilities).toEqual([
      "speech",
      "workflow",
    ]);
    expect(service.current().profiles.slice(3).every(
      (profile) => profile.models.every((model) => model.verified),
    )).toBe(true);
    expect(service.current().profiles.slice(3).map((profile) =>
      profile.models.map(({ model_id }) => model_id)
    )).toEqual([
      [
        "qwen3.5-plus-2026-02-15",
        "wan2.6-t2i",
        "wan2.7-image",
        "wan2.7-image-pro",
        "wan2.6-i2v",
        "wan2.7-i2v-2026-04-25",
        "wan2.7-r2v-2026-06-12",
        "wan2.7-t2v-2026-06-12",
        "wan2.7-videoedit",
      ],
      ["gpt-image-2"],
      ["doubao-seedream-5-0-260128", "doubao-seedance-2-0-260128"],
      ["kling-v3"],
      ["edge-read-aloud"],
    ]);
    const [dashScope, openAiImage, ark, kling] =
      service.current().profiles.slice(3);
    expect(createDashScopeBindings(dashScope!)).toHaveLength(9);
    expect(createOpenAiImageBindings(openAiImage!)).toHaveLength(1);
    expect(createVolcengineArkBindings(ark!)).toHaveLength(2);
    expect(createKlingBindings(kling!)).toHaveLength(1);
    expect(profileSequence).toBe(8);
    expect(credentials.checks).toEqual([]);
    expect(sanitizeProviderProfileForRenderer(service.current().profiles[0]!))
      .toMatchObject({
        credential_configured: false,
        credential_kind: "bearer",
        result_origins: ["https://api.openai.com"],
      });
    expect(sanitizeProviderProfileForRenderer(service.current().profiles[0]!))
      .not.toHaveProperty("credential_ref");
    expect(sanitizeProviderProfileForRenderer(service.current().profiles[1]!))
      .toMatchObject({
        credential_configured: false,
        credential_kind: "none",
        result_origins: [],
      });
    expect(sanitizeProviderProfileForRenderer(service.current().profiles[7]!))
      .toMatchObject({
        credential_configured: false,
        credential_kind: "none",
        enabled: false,
        endpoint: { kind: "edge-speech" },
      });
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
        throw new Error("Persisted snapshots must not allocate starter IDs");
      },
    });
    expect(reopened.current()).toEqual(service.current());
    expect(await readFile(join(root, "providers.json"))).toEqual(persistedBytes);
  });

  it("selects and clears deterministic direct-media defaults when a profile is toggled", async () => {
    const service = await createService();
    const dashScope = service.current().profiles.find(
      (profile) => profile.provider_id === "dashscope",
    )!;

    const enabled = await service.prepareUpsert({
      ...dashScope,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
    });
    expect(enabled.snapshot.defaults).toEqual({
      image: {
        model_id: "wan2.6-t2i",
        provider_id: "dashscope",
      },
      video: {
        model_id: "wan2.6-i2v",
        provider_id: "dashscope",
      },
      vision: {
        model_id: "qwen3.5-plus-2026-02-15",
        provider_id: "dashscope",
      },
    });
    await service.commitPrepared(enabled.prepared_settings_id);

    const disabled = await service.prepareUpsert({
      ...enabled.profile,
      enabled: false,
    });
    expect(disabled.snapshot.defaults).toEqual({});
  });

  it("upgrades and persists a v1 body before publishing it", async () => {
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

    const service = await createService(
      new CredentialIndex(),
      file,
      createProviderConfigSnapshot,
      1,
    );

    expect(service.current()).toMatchObject({
      profiles: [{
        credential_kind: "bearer",
        endpoint: { kind: "https", origin: "https://api.example", proxy: null },
        result_origins: ["https://api.example"],
      }, {
        credential_kind: "none",
        enabled: false,
        provider_id: "edge-speech",
      }],
      revision: 8,
      schema_version: 3,
    });
    expect(JSON.parse(await readFile(join(root, "providers.json"), "utf8"))).toMatchObject({
      profiles: [{ provider_id: "openai-compatible" }, { provider_id: "edge-speech" }],
      revision: 8,
      schema_version: 3,
    });

    const prepared = await service.prepareUpsert({
      ...service.current().profiles[0]!,
      display_name: "Migrated Text v3",
    });
    await service.commitPrepared(prepared.prepared_settings_id);

    expect(JSON.parse(await readFile(join(root, "providers.json"), "utf8"))).toMatchObject({
      schema_version: 3,
    });
  });

  it("writes one existing-catalog upgrade and no restart rewrite", async () => {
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
        limits: LIMITS,
        models: [{
          adapter: { id: "comfyui", version: "1.0.0" },
          capabilities: ["workflow"],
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

    const upgraded = await PersistentProviderSettingsService.create(options);
    const reopened = await PersistentProviderSettingsService.create({
      ...options,
      nextProfileId: () => {
        throw new Error("Restart must not allocate a profile ID");
      },
    });

    expect(upgraded.current()).toEqual(reopened.current());
    expect(upgraded.current()).toMatchObject({
      profiles: [{ models: [{ capabilities: ["speech", "workflow"] }] }, {
        provider_id: "edge-speech",
      }],
      revision: 5,
    });
    expect(file.writes).toHaveLength(1);
    expect(allocations).toBe(1);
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
        defaults: {
          text: {
            model_id: MODEL.model_id,
            provider_id: MODEL.provider_id,
          },
        },
        profiles: [prepared.profile, ...dormantProfiles],
        revision: 1,
        schema_version: 3,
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

  it("deeply freezes current, list, and prepared settings surfaces against mutation and secret injection", async () => {
    const service = await createService();
    const current = service.current();
    const listed = service.list();

    expect(Object.isFrozen(current)).toBe(true);
    expect(Object.isFrozen(current.defaults)).toBe(true);
    expect(Object.isFrozen(current.profiles)).toBe(true);
    expect(Object.isFrozen(current.profiles[0])).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.adapter)).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.limits)).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.result_origins)).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.models)).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.models[0])).toBe(true);
    expect(Object.isFrozen(current.profiles[0]?.models[0]?.parameter_schema))
      .toBe(true);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Reflect.set(current.profiles[0]!, "display_name", "Mutated"))
      .toBe(false);
    expect(Reflect.set(
      current.profiles[0]!.models[0]!.parameter_schema,
      "api_key",
      "injected-secret",
    )).toBe(false);

    const prepared = await service.prepareUpsert(draft());
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared.profile)).toBe(true);
    expect(Object.isFrozen(prepared.profile.models)).toBe(true);
    expect(Object.isFrozen(prepared.profile.models[0]?.parameter_schema))
      .toBe(true);
    expect(Object.isFrozen(prepared.snapshot.defaults)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.defaults.text)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.profiles)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.profiles[0]?.models)).toBe(true);
    expect(Reflect.set(
      prepared.profile.models[0]!.parameter_schema,
      "authorization",
      "injected-secret",
    )).toBe(false);
    expect(Reflect.set(
      prepared.snapshot.defaults.text!,
      "model_id",
      "mutated-model",
    )).toBe(false);

    await service.commitPrepared(prepared.prepared_settings_id);
    expect(service.current().profiles[0]?.display_name).toBe(
      "OpenAI-compatible Text",
    );
    expect(service.current().defaults.text?.model_id).toBe(MODEL.model_id);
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
      draft({ display_name: "Discarded" }),
    );
    const discarding = service.discardPrepared(discarded.prepared_settings_id);
    expect(discarding).toBeInstanceOf(Promise);
    await discarding;
    await expect(
      service.commitPrepared(discarded.prepared_settings_id),
    ).rejects.toEqual(
      new ProviderSettingsServiceError("CONFIG_INVALID", "Provider settings are invalid"),
    );
    expect(service.current().profiles[0]?.display_name).toBe(
      "OpenAI-compatible Text",
    );

    const superseded = await service.prepareUpsert(
      draft({ display_name: "Superseded" }),
    );
    const current = await service.prepareUpsert(
      draft({ display_name: "Current candidate" }),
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

    const first = service.prepareUpsert(draft({ display_name: "First" }));
    const second = service.prepareUpsert(draft({ display_name: "Second" }));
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
});
