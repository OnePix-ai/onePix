import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  providerProfileDraftSchema,
  type CredentialPurpose,
  type CredentialRef,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import {
  CredentialService,
  type AtomicFileAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-service.js";
import {
  PersistentProviderCredentialService,
} from "../src/main/provider-credential-service.js";
import {
  migrateLegacyProviderSettings,
  type LegacyProviderSettingsMigrationDependencies,
} from "../src/main/provider-settings-migration.js";
import {
  PersistentProviderSettingsService,
} from "../src/main/provider-settings-service.js";
import { PersistentSettingsService } from "../src/main/settings-service.js";

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const STARTER_PROFILE_IDS = [
  PROFILE_ID,
  "provider_profile_01j00000000000000000000001" as ProviderProfileId,
  "provider_profile_01j00000000000000000000002" as ProviderProfileId,
  "provider_profile_01j00000000000000000000003" as ProviderProfileId,
  "provider_profile_01j00000000000000000000004" as ProviderProfileId,
  "provider_profile_01j00000000000000000000005" as ProviderProfileId,
  "provider_profile_01j00000000000000000000006" as ProviderProfileId,
  "provider_profile_01j00000000000000000000007" as ProviderProfileId,
] as const;
const OTHER_PROFILE_ID =
  "provider_profile_01j00000000000000000000008" as ProviderProfileId;
const PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: "openai-compatible",
};
const STARTER_PROFILE: SafeProviderProfileV4 = {
  ...createProfileFromTemplate({
    alias: "OpenAI-compatible Text",
    profile_id: PROFILE_ID,
    template_id: "openai-compatible",
  }),
  endpoint: { kind: "https", origin: "https://starter.example", proxy: null },
  result_origins: ["https://starter.example"],
};
const INITIAL_SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [STARTER_PROFILE],
  revision: 0,
  schema_version: 4,
});
const MIGRATED_PROFILE: SafeProviderProfileV4 = {
  ...STARTER_PROFILE,
  credential_ref:
    "credential_01j00000000000000000000000" as CredentialRef,
  endpoint: { kind: "https", origin: "https://legacy.example", proxy: null },
  result_origins: ["https://legacy.example"],
};
const MIGRATED_SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [MIGRATED_PROFILE],
  revision: 1,
  schema_version: 4,
});

function legacyDraft(
  profile: SafeProviderProfileV4,
  overrides: Partial<ProviderProfileDraft> = {},
): ProviderProfileDraft {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return providerProfileDraftSchema.parse({
    ...legacy,
    ...overrides,
  }) as ProviderProfileDraft;
}

class FakeSafeStorage implements SafeStorageAdapter {
  readonly plaintextInputs: string[] = [];
  private readonly plaintextByCiphertext = new Map<string, string>();
  private nextCiphertext = 1;

  decryptString(ciphertext: Uint8Array): string {
    const plaintext = this.plaintextByCiphertext.get(
      new TextDecoder().decode(ciphertext),
    );
    if (plaintext === undefined) {
      throw new Error("corrupt");
    }
    return plaintext;
  }

  encryptString(plaintext: string): Uint8Array {
    this.plaintextInputs.push(plaintext);
    const ciphertext = `opaque-${this.nextCiphertext++}`;
    this.plaintextByCiphertext.set(ciphertext, plaintext);
    return new TextEncoder().encode(ciphertext);
  }

  isEncryptionAvailable(): boolean {
    return true;
  }
}

class FailOnceFile implements AtomicFileAdapter {
  failNextWrite = false;

  constructor(private readonly delegate: AtomicFileAdapter) {}

  readAtomic(): Promise<Uint8Array | undefined> {
    return this.delegate.readAtomic();
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("/private/settings.json legacy-secret");
    }
    await this.delegate.writeAtomic(value);
  }

  writeNewAtomic(value: Uint8Array): Promise<boolean> {
    return this.delegate.writeNewAtomic(value);
  }
}

class FailOnceLegacyCredentialSave {
  failNextClear = true;

  constructor(private readonly delegate: CredentialService) {}

  load(): Promise<string | undefined> {
    return this.delegate.load();
  }

  async save(value: string): Promise<void> {
    if (this.failNextClear && value === "{}") {
      this.failNextClear = false;
      throw new Error("/private/credentials.bin legacy-secret");
    }
    await this.delegate.save(value);
  }
}

describe("migrateLegacyProviderSettings", () => {
  let root = "";
  let storage: FakeSafeStorage;
  let nextCredential = 0;
  let nextPrepared = 0;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-provider-migration-"));
    storage = new FakeSafeStorage();
    nextCredential = 0;
    nextPrepared = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  async function createFixture(
    ordinaryFile: AtomicFileAdapter = createAtomicFileAdapter(
      root,
      "settings.json",
    ),
  ): Promise<{
    credentials: PersistentProviderCredentialService;
    legacyCredentials: CredentialService;
    ordinarySettings: PersistentSettingsService;
    providers: PersistentProviderSettingsService;
  }> {
    const legacyCredentials = new CredentialService(
      storage,
      createAtomicFileAdapter(root, "credentials.bin"),
    );
    const credentials = new PersistentProviderCredentialService(
      new CredentialService(
        storage,
        createAtomicFileAdapter(root, "provider-credentials.bin"),
      ),
      () =>
        `credential_01j0000000000000000000000${nextCredential++}` as CredentialRef,
    );
    const ordinarySettings = new PersistentSettingsService(ordinaryFile);
    let nextProfile = 0;
    const providers = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials,
      file: createAtomicFileAdapter(root, "providers.json"),
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_${++nextPrepared}`,
      nextProfileId: () => STARTER_PROFILE_IDS[nextProfile++]!,
    });
    return {
      credentials,
      legacyCredentials,
      ordinarySettings,
      providers,
    };
  }

  async function seedLegacy(
    ordinaryFile: AtomicFileAdapter,
    legacyCredentials: CredentialService,
    secret = "legacy-secret",
  ): Promise<void> {
    await ordinaryFile.writeAtomic(
      new TextEncoder().encode(
        JSON.stringify({
          api_key: "ordinary-secret-must-drop",
          provider_url: "https://legacy.example",
          theme: "dark",
        }),
      ),
    );
    await legacyCredentials.save(
      JSON.stringify({ api_key: secret }),
    );
  }

  async function addLegacyTargetProfile(
    providers: PersistentProviderSettingsService,
  ): Promise<void> {
    let starter = providers.current().profiles[0];
    if (starter === undefined) {
      const initial = await providers.prepareUpsert(legacyDraft(STARTER_PROFILE));
      await providers.commitPrepared(initial.prepared_settings_id);
      starter = initial.profile;
    }
    const prepared = await providers.prepareUpsert(legacyDraft(starter, {
      display_name: "Legacy target",
      endpoint: { kind: "https", origin: "https://legacy.example", proxy: null },
      profile_id: OTHER_PROFILE_ID,
      result_origins: ["https://legacy.example"],
    }));
    await providers.commitPrepared(prepared.prepared_settings_id);
  }

  it("commits credential then disabled profile before removing legacy values and zeroing the old blob", async () => {
    const ordinaryFile = createAtomicFileAdapter(root, "settings.json");
    const fixture = await createFixture(ordinaryFile);
    await seedLegacy(ordinaryFile, fixture.legacyCredentials);

    const result = await migrateLegacyProviderSettings(fixture);

    expect(result).toMatchObject({ migrated: true });
    const [profile] = fixture.providers.current().profiles;
    expect(profile).toMatchObject({
      credential_kind: "bearer",
      enabled: false,
      endpoint: { kind: "https", origin: "https://legacy.example", proxy: null },
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
      result_origins: ["https://legacy.example"],
    });
    expect(profile?.credential_ref).toBeDefined();
    expect(fixture.providers.current().defaults).toEqual({});
    expect(await fixture.ordinarySettings.get()).toEqual({ theme: "dark" });
    expect(await fixture.legacyCredentials.load()).toBe("{}");
    expect(
      new TextDecoder().decode(
        await fixture.credentials.resolve(
          profile?.credential_ref as CredentialRef,
          PURPOSE,
        ),
      ),
    ).toBe("legacy-secret");

    for (const name of [
      "settings.json",
      "providers.json",
      "provider-credentials.bin",
      "credentials.bin",
    ]) {
      expect(await readFile(join(root, name), "utf8")).not.toContain(
        "legacy-secret",
      );
    }
    expect(await readFile(join(root, "providers.json"), "utf8")).not.toMatch(
      /api_key|ordinary-secret-must-drop/,
    );
  });

  it("observes credential/profile/blob/ordinary commit ordering", async () => {
    const events: string[] = [];
    let candidateRef: CredentialRef | undefined;
    const dependencies: LegacyProviderSettingsMigrationDependencies = {
      credentials: {
        async set(): Promise<CredentialRef> {
          events.push("credential");
          candidateRef =
            "credential_01j00000000000000000000000" as CredentialRef;
          return candidateRef;
        },
      },
      legacyCredentials: {
        async load(): Promise<string> {
          return JSON.stringify({ api_key: "legacy-secret" });
        },
        async save(value: string): Promise<void> {
          expect(value).toBe("{}");
          events.push("legacy-zero");
        },
      },
      ordinarySettings: {
        async get(): Promise<Record<string, unknown>> {
          return {
            provider_url: "https://legacy.example",
            theme: "dark",
          };
        },
        async readLegacyProviderSettings(): Promise<Record<string, unknown>> {
          return {
            provider_url: "https://legacy.example",
            theme: "dark",
          };
        },
        async update(value: unknown): Promise<Record<string, unknown>> {
          expect(value).toEqual({ theme: "dark" });
          events.push("ordinary");
          return value as Record<string, unknown>;
        },
      },
      providers: {
        current: () => INITIAL_SNAPSHOT,
        async prepareUpsert(value: ProviderProfileDraft) {
          events.push("profile-prepare");
          expect(value).toMatchObject({
            credential_kind: "bearer",
            credential_ref: candidateRef,
            enabled: false,
            endpoint: { kind: "https", origin: "https://legacy.example", proxy: null },
            result_origins: ["https://legacy.example"],
          });
          return {
            prepared_settings_id: "prepared_provider_settings_1",
            profile: MIGRATED_PROFILE,
            snapshot: MIGRATED_SNAPSHOT,
          };
        },
        async commitPrepared() {
          events.push("profile-commit");
          return {
            prepared_settings_id: "prepared_provider_settings_1",
            profile: MIGRATED_PROFILE,
            snapshot: MIGRATED_SNAPSHOT,
          };
        },
        discardPrepared(): void {
          events.push("profile-discard");
        },
      },
    };

    await migrateLegacyProviderSettings(dependencies);

    expect(events).toEqual([
      "credential",
      "profile-prepare",
      "profile-commit",
      "legacy-zero",
      "ordinary",
    ]);
  });

  it("replaces a mismatched credential kind before clearing the bearer legacy secret", async () => {
    const oldCredentialRef =
      "credential_01j00000000000000000000000" as CredentialRef;
    const bearerCredentialRef =
      "credential_01j00000000000000000000001" as CredentialRef;
    const mismatchedProfile: SafeProviderProfileV4 = {
      ...MIGRATED_PROFILE,
      credential_kind: "kling-access-secret",
      credential_ref: oldCredentialRef,
    };
    const correctedProfile: SafeProviderProfileV4 = {
      ...mismatchedProfile,
      credential_kind: "bearer",
      credential_ref: bearerCredentialRef,
    };
    const mismatchedSnapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [mismatchedProfile],
      revision: 1,
      schema_version: 4,
    });
    const correctedSnapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [correctedProfile],
      revision: 2,
      schema_version: 4,
    });
    const events: string[] = [];
    let currentSnapshot = mismatchedSnapshot;
    const dependencies: LegacyProviderSettingsMigrationDependencies = {
      credentials: {
        async set(profileId, providerId, secret): Promise<CredentialRef> {
          expect([profileId, providerId, secret]).toEqual([
            PROFILE_ID,
            "openai-compatible",
            "legacy-secret",
          ]);
          events.push("bearer-credential");
          return bearerCredentialRef;
        },
      },
      legacyCredentials: {
        async load(): Promise<string> {
          return JSON.stringify({ api_key: "legacy-secret" });
        },
        async save(value): Promise<void> {
          expect(value).toBe("{}");
          expect(currentSnapshot.profiles[0]).toMatchObject({
            credential_kind: "bearer",
            credential_ref: bearerCredentialRef,
          });
          events.push("legacy-zero");
        },
      },
      ordinarySettings: {
        async get(): Promise<Record<string, unknown>> {
          return { provider_url: "https://legacy.example", theme: "dark" };
        },
        async readLegacyProviderSettings(): Promise<Record<string, unknown>> {
          return { provider_url: "https://legacy.example", theme: "dark" };
        },
        async update(value): Promise<Record<string, unknown>> {
          expect(value).toEqual({ theme: "dark" });
          events.push("ordinary");
          return value as Record<string, unknown>;
        },
      },
      providers: {
        current: () => currentSnapshot,
        async prepareUpsert(draft) {
          expect(draft).toMatchObject({
            credential_kind: "bearer",
            credential_ref: bearerCredentialRef,
            endpoint: { kind: "https", origin: "https://legacy.example" },
            result_origins: ["https://legacy.example"],
          });
          events.push("profile-prepare");
          return {
            prepared_settings_id: "prepared_provider_settings_1",
            profile: correctedProfile,
            snapshot: correctedSnapshot,
          };
        },
        async commitPrepared() {
          events.push("profile-commit");
          currentSnapshot = correctedSnapshot;
          return {
            prepared_settings_id: "prepared_provider_settings_1",
            profile: correctedProfile,
            snapshot: correctedSnapshot,
          };
        },
        discardPrepared(): void {
          events.push("profile-discard");
        },
      },
    };

    await migrateLegacyProviderSettings(dependencies);

    expect(currentSnapshot).toBe(correctedSnapshot);
    expect(events).toEqual([
      "bearer-credential",
      "profile-prepare",
      "profile-commit",
      "legacy-zero",
      "ordinary",
    ]);
  });

  it("accepts and rejects legacy multibyte secrets at exact UTF-8 byte boundaries", async () => {
    const ordinaryFile = createAtomicFileAdapter(root, "settings.json");
    const accepted = await createFixture(ordinaryFile);
    const exactMultibyteSecret = "\u00e9".repeat(32_768);
    await seedLegacy(
      ordinaryFile,
      accepted.legacyCredentials,
      exactMultibyteSecret,
    );

    await migrateLegacyProviderSettings(accepted);
    const acceptedProfile = accepted.providers.current().profiles[0]!;
    expect(
      (await accepted.credentials.resolve(
        acceptedProfile.credential_ref!,
        PURPOSE,
      )).byteLength,
    ).toBe(65_536);

    await rm(root, { force: true, recursive: true });
    root = await mkdtemp(join(tmpdir(), "onepix-provider-migration-bytes-"));
    const rejectedFile = createAtomicFileAdapter(root, "settings.json");
    const rejected = await createFixture(rejectedFile);
    const oversizedMultibyteSecret = `${exactMultibyteSecret}a`;
    await seedLegacy(
      rejectedFile,
      rejected.legacyCredentials,
      oversizedMultibyteSecret,
    );

    await expect(
      migrateLegacyProviderSettings(rejected),
    ).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: "Provider settings migration failed",
    });
    await expect(
      migrateLegacyProviderSettings(rejected),
    ).rejects.not.toThrow(/\u00e9|65537|legacy-secret/);
    expect((await rejected.credentials.summary()).records).toHaveLength(0);
    expect(rejected.providers.current().revision).toBe(0);
  });

  it("keeps exact migration identity when legacy blob clearing fails across restart", async () => {
    const ordinaryFile = createAtomicFileAdapter(root, "settings.json");
    const fixture = await createFixture(ordinaryFile);
    await addLegacyTargetProfile(fixture.providers);
    await seedLegacy(ordinaryFile, fixture.legacyCredentials);
    const failingLegacy = new FailOnceLegacyCredentialSave(
      fixture.legacyCredentials,
    );

    await expect(
      migrateLegacyProviderSettings({
        ...fixture,
        legacyCredentials: failingLegacy,
      }),
    ).rejects.toMatchObject({
      message: "Provider settings migration failed",
    });
    expect(await fixture.ordinarySettings.readLegacyProviderSettings()).toEqual({
      provider_url: "https://legacy.example",
    });
    expect((await fixture.credentials.summary()).records).toHaveLength(1);
    const migratedBeforeRetry = fixture.providers.current().profiles.find(
      (profile) => profile.profile_id === OTHER_PROFILE_ID,
    );
    expect(migratedBeforeRetry?.credential_ref).toBeDefined();
    expect(
      fixture.providers.current().profiles.find(
        (profile) => profile.profile_id === PROFILE_ID,
      ),
    ).not.toHaveProperty("credential_ref");

    await migrateLegacyProviderSettings({
      ...fixture,
      legacyCredentials: failingLegacy,
    });

    expect((await fixture.credentials.summary()).records).toHaveLength(1);
    expect(
      fixture.providers.current().profiles.find(
        (profile) => profile.profile_id === OTHER_PROFILE_ID,
      )?.credential_ref,
    ).toBe(migratedBeforeRetry?.credential_ref);
    expect(
      fixture.providers.current().profiles.find(
        (profile) => profile.profile_id === PROFILE_ID,
      ),
    ).not.toHaveProperty("credential_ref");
    expect(await fixture.legacyCredentials.load()).toBe("{}");
    expect(await fixture.ordinarySettings.get()).toEqual({ theme: "dark" });
  });

  it("is idempotent and completes ordinary cleanup after legacy clearing survives an interrupted write", async () => {
    const baseOrdinaryFile = createAtomicFileAdapter(root, "settings.json");
    const failingOrdinaryFile = new FailOnceFile(baseOrdinaryFile);
    const fixture = await createFixture(failingOrdinaryFile);
    await addLegacyTargetProfile(fixture.providers);
    await seedLegacy(baseOrdinaryFile, fixture.legacyCredentials);
    failingOrdinaryFile.failNextWrite = true;

    await expect(
      migrateLegacyProviderSettings(fixture),
    ).rejects.toMatchObject({
      message: "Provider settings migration failed",
    });
    expect(fixture.providers.current().profiles).toHaveLength(2);
    const migratedBeforeRetry = fixture.providers.current().profiles.find(
      (profile) => profile.profile_id === OTHER_PROFILE_ID,
    );
    expect(migratedBeforeRetry?.credential_ref).toBeDefined();
    expect(await fixture.legacyCredentials.load()).toBe("{}");
    expect(
      await new PersistentSettingsService(baseOrdinaryFile)
        .readLegacyProviderSettings(),
    ).toEqual({ provider_url: "https://legacy.example" });
    expect((await fixture.credentials.summary()).records).toHaveLength(1);

    const resumed = await migrateLegacyProviderSettings({
      ...fixture,
      ordinarySettings: new PersistentSettingsService(baseOrdinaryFile),
    });
    expect(resumed).toMatchObject({ migrated: true });
    expect(fixture.providers.current().profiles).toHaveLength(2);
    expect(await fixture.legacyCredentials.load()).toBe("{}");
    expect((await fixture.credentials.summary()).records).toHaveLength(1);
    expect(
      fixture.providers.current().profiles.find(
        (profile) => profile.profile_id === OTHER_PROFILE_ID,
      )?.credential_ref,
    ).toBe(migratedBeforeRetry?.credential_ref);
    expect(
      fixture.providers.current().profiles.find(
        (profile) => profile.profile_id === PROFILE_ID,
      ),
    ).not.toHaveProperty("credential_ref");

    const repeated = await migrateLegacyProviderSettings({
      ...fixture,
      ordinarySettings: new PersistentSettingsService(baseOrdinaryFile),
    });
    expect(repeated).toMatchObject({
      migrated: false,
      snapshot: fixture.providers.current(),
    });
    expect(fixture.providers.current().profiles).toHaveLength(2);
  });

  it("leaves ordinary settings and the legacy blob intact when provider commit fails", async () => {
    const events: string[] = [];
    const dependencies: LegacyProviderSettingsMigrationDependencies = {
      credentials: {
        async set(): Promise<CredentialRef> {
          events.push("credential");
          return "credential_01j00000000000000000000000" as CredentialRef;
        },
      },
      legacyCredentials: {
        async load(): Promise<string> {
          return JSON.stringify({ api_key: "legacy-secret" });
        },
        async save(): Promise<void> {
          events.push("legacy-zero");
        },
      },
      ordinarySettings: {
        async get(): Promise<Record<string, unknown>> {
          return { provider_url: "https://legacy.example", theme: "dark" };
        },
        async readLegacyProviderSettings(): Promise<Record<string, unknown>> {
          return { provider_url: "https://legacy.example", theme: "dark" };
        },
        async update(): Promise<Record<string, unknown>> {
          events.push("ordinary");
          return {};
        },
      },
      providers: {
        current: () => INITIAL_SNAPSHOT,
        async prepareUpsert() {
          events.push("profile-prepare");
          return {
            prepared_settings_id: "prepared_provider_settings_1",
            profile: MIGRATED_PROFILE,
            snapshot: MIGRATED_SNAPSHOT,
          };
        },
        async commitPrepared(): Promise<never> {
          events.push("profile-commit");
          throw new Error("/private/providers.json legacy-secret");
        },
        discardPrepared(): void {
          events.push("profile-discard");
        },
      },
    };

    await expect(
      migrateLegacyProviderSettings(dependencies),
    ).rejects.toMatchObject({
      message: "Provider settings migration failed",
    });
    await expect(
      migrateLegacyProviderSettings(dependencies),
    ).rejects.not.toThrow(/legacy-secret|private/);
    expect(events).not.toContain("ordinary");
    expect(events).not.toContain("legacy-zero");
  });

  it("runs migration before Main publishes IPC handlers", async () => {
    const source = await readFile(
      new URL("../src/main/index.ts", import.meta.url),
      "utf8",
    );
    const migration = source.indexOf("await migrateLegacyProviderSettings({");
    const ipcPublication = source.indexOf(
      "ownership.ipc = registerIpcHandlers(ipcDependencies);",
    );

    expect(migration).toBeGreaterThan(-1);
    expect(ipcPublication).toBeGreaterThan(migration);
  });
});
