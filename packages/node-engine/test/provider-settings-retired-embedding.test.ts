import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalProviderJson, createProfileFromTemplate, createProviderConfigSnapshot, verifyProviderConfigSnapshot } from "@onepix/provider-adapters";
import { taskIdSchema } from "@onepix/domain";
import { FsProviderSnapshotStore } from "@onepix/persistence";
import { isModelCapabilityCandidate, modelDescriptorSchema, providerConfigSnapshotBodySchema, providerDescriptorSchema } from "@onepix/model-ports";
import { createAtomicFileAdapter } from "../src/internal/main/atomic-file-adapter.js";
import { loadProviderSettingsCatalog } from "../src/internal/main/provider-settings-catalog.js";
import { PersistentProviderSettingsService } from "../src/internal/main/provider-settings-service.js";
import { providerDefaultSetCommandSchema } from "../src/internal/main/provider-profile-mutations.js";
import { ProviderRetainedReferenceIndex } from "../src/internal/utility/provider/profile-references.js";

function storedSettings() {
  const base = createProfileFromTemplate({
    alias: "Existing Plan",
    profile_id: `provider_profile_${"a".repeat(26)}`,
    template_id: "volcengine-agent-plan",
  });
  const profile = {
    ...base,
    enabled: true,
    credential_ref: `credential_${"b".repeat(26)}`,
    models: [
      ...base.models.filter(model => model.model_id !== "doubao-embedding-vision"),
      {
        adapter: base.adapter, provider_id: base.provider_id,
        model_id: "doubao-embedding-vision", version: "2026-11-05",
        verified: true, capabilities: ["embedding"], input_modalities: ["text"],
        output_modalities: ["json"],
        parameter_schema: { type: "object", properties: {}, additionalProperties: false },
      },
    ],
  };
  const text = { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: profile.models[0]!.model_id };
  const embedding = { ...text, model_id: "doubao-embedding-vision" };
  return {
    schema_version: 6, revision: 17, profiles: [profile],
    defaults: { text, embedding }, agent_defaults: { planning: text, reasoning_mode: "fast" },
  };
}

describe("retired unused Ark embedding settings", () => {
  it("loads saved settings without the retired model/default and preserves unrelated configuration", () => {
    const stored = storedSettings(), before = structuredClone(stored);
    const loaded = loadProviderSettingsCatalog(stored);
    expect(loaded.defaults).toEqual({ text: stored.defaults.text });
    expect(loaded.agent_defaults).toEqual(stored.agent_defaults);
    expect(loaded.revision).toBe(17);
    expect(loaded.profiles[0]).toEqual({
      ...stored.profiles[0],
      models: stored.profiles[0]!.models.filter(model => model.model_id !== "doubao-embedding-vision"),
    });
    expect(stored).toEqual(before);
  });

  it("also loads the retired descriptor when no explicit vector default was selected", () => {
    const { embedding: _retired, ...defaults } = storedSettings().defaults;
    const loaded = loadProviderSettingsCatalog({ ...storedSettings(), defaults });
    expect(loaded.defaults).toEqual(defaults);
    expect(loaded.profiles[0]!.models.some(model => model.model_id === "doubao-embedding-vision")).toBe(false);
  });

  it("rejects unrelated or malformed embedding defaults instead of silently discarding them", () => {
    const stored = storedSettings();
    expect(() => loadProviderSettingsCatalog({
      ...stored, defaults: { ...stored.defaults, embedding: { ...stored.defaults.embedding, model_id: "foreign-model" } },
    })).toThrow();
    expect(() => loadProviderSettingsCatalog({
      ...stored, defaults: { ...stored.defaults, embedding: { ...stored.defaults.embedding, credential: "not-allowed" } },
    })).toThrow();
  });

  it("accepts the retired annotation only for frozen reading and never as an executable provider capability", () => {
    const stored = storedSettings(), retired = modelDescriptorSchema.parse(stored.profiles[0]!.models.at(-1)!);
    expect(isModelCapabilityCandidate(retired, "embedding")).toBe(false);
    expect(providerConfigSnapshotBodySchema.safeParse(stored).success).toBe(false);
    expect(providerConfigSnapshotBodySchema.safeParse({ ...stored, defaults: { text: stored.defaults.text } }).success).toBe(false);
    expect(providerDescriptorSchema.safeParse({
      adapter: retired.adapter, provider_id: retired.provider_id,
      capabilities: ["embedding"], display_name: "Retired", config_schema_version: 1, transport_kinds: ["https"],
    }).success).toBe(false);
    expect(providerDefaultSetCommandSchema.safeParse({
      capability: "embedding", profile_id: stored.defaults.embedding.profile_id, model_id: retired.model_id,
    }).success).toBe(false);
  });

  it("rejects tampering with frozen defaults, retired descriptor authority and snapshot hashes", () => {
    const stored = storedSettings();
    const signed = (value: unknown) => ({
      ...(value as Record<string, unknown>),
      snapshot_id: `provider_snapshot_${createHash("sha256").update(canonicalProviderJson(value)).digest("hex")}`,
    });
    const raw = signed(stored);
    const changedProfile = { ...stored.defaults.embedding, profile_id: `provider_profile_${"c".repeat(26)}` };
    for (const selection of [changedProfile, { ...stored.defaults.embedding, model_id: stored.defaults.text.model_id }]) {
      expect(() => verifyProviderConfigSnapshot(signed({ ...stored, defaults: { ...stored.defaults, embedding: selection } }))).toThrow();
    }
    for (const patch of [
      { version: "unreviewed-version" },
      { capabilities: ["embedding", "text"] },
      { parameter_schema: { type: "object", properties: { credential: { type: "string" } }, additionalProperties: false } },
    ]) {
      const malformed = structuredClone(stored), profile = malformed.profiles[0]!;
      Object.assign(profile.models.at(-1)!, patch);
      expect(() => verifyProviderConfigSnapshot(signed(malformed))).toThrow();
    }
    expect(() => verifyProviderConfigSnapshot({ ...raw, revision: stored.revision + 1 })).toThrow("digest mismatch");
  });

  it("reopens an actual saved provider file and preserves the original bytes until an explicit settings save", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-retired-embedding-"));
    try {
      const stored = storedSettings(), original = new TextEncoder().encode(JSON.stringify(stored));
      const file = createAtomicFileAdapter(root, "providers.json", {
        previous: { root: join(root, "backups"), fileName: "providers.json.previous" },
      });
      expect(await file.writeNewAtomic(original)).toBe(true);
      const options = {
        file, createSnapshot: createProviderConfigSnapshot,
        credentials: { configured: async () => true },
        nextPreparedSettingsId: () => "prepared_provider_settings_retired_embedding",
        nextProfileId: (): never => { throw Error("Loading existing settings must not allocate profiles"); },
      };
      const service = await PersistentProviderSettingsService.create(options);
      expect(service.current().defaults).toEqual({ text: stored.defaults.text });
      expect(service.current().profiles[0]!.credential_ref).toBe(stored.profiles[0]!.credential_ref);
      expect(new Uint8Array(await readFile(join(root, "providers.json")))).toEqual(original);
      const reopened = await PersistentProviderSettingsService.create(options);
      expect(reopened.current()).toEqual(service.current());
      const prepared = await reopened.prepareSetGlobalModelSettings({
        defaults: reopened.current().defaults, agent_defaults: reopened.current().agent_defaults,
      });
      await reopened.commitPrepared(prepared.prepared_settings_id);
      expect(JSON.parse(await readFile(join(root, "providers.json"), "utf8"))).not.toHaveProperty("defaults.embedding");
      expect(new Uint8Array(await readFile(join(root, "backups", "providers.json.previous")))).toEqual(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads a frozen prior snapshot with its original identity and never rewrites the source", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-retired-embedding-snapshot-"));
    try {
      const stored = storedSettings(), taskId = taskIdSchema.parse(`task_${"a".repeat(26)}`);
      const oldSnapshot = {
        ...stored, snapshot_id: `provider_snapshot_${createHash("sha256").update(canonicalProviderJson(stored)).digest("hex")}`,
      };
      const directory = join(root, "tasks", taskId), path = join(directory, "provider-snapshot.json");
      await mkdir(directory, { recursive: true });
      const original = JSON.stringify(oldSnapshot);
      await writeFile(path, original);
      const snapshots = new FsProviderSnapshotStore(join(root, "tasks"), { verify: verifyProviderConfigSnapshot });
      await expect(snapshots.loadForTask(taskId)).resolves.toEqual(oldSnapshot);
      const references = new ProviderRetainedReferenceIndex({
        snapshots, taskRuns: { listTaskIds: async () => [taskId], loadRun: async () => undefined },
      });
      await expect(references.hasProfileReferences(stored.profiles[0]!.profile_id, [])).resolves.toBe(true);
      const file = createAtomicFileAdapter(root, "providers.json");
      await file.writeNewAtomic(new TextEncoder().encode(JSON.stringify(stored)));
      const service = await PersistentProviderSettingsService.create({
        file, createSnapshot: createProviderConfigSnapshot, credentials: { configured: async () => true },
        nextPreparedSettingsId: () => "prepared_provider_settings_unused", nextProfileId: (): never => { throw Error("unused"); },
      });
      expect(service.current().profiles).toHaveLength(1);
      expect(await readFile(path, "utf8")).toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
