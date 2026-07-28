import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  CredentialPurpose,
  CredentialRef,
  ProviderProfileDraft,
  ProviderProfileId,
  SafeProviderProfile,
} from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";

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
const PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: "openai-compatible",
};
const STARTER_PROFILE: SafeProviderProfile = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  display_name: "OpenAI-compatible Text",
  enabled: false,
  limits: {
    concurrency: 2,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 3,
    retry_base_delay_ms: 250,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 60_000,
  },
  models: [
    {
      adapter: { id: "openai-compatible", version: "1.0.0" },
      capabilities: ["text"],
      input_modalities: ["text"],
      model_id: "gpt-4.1-mini",
      output_modalities: ["text", "json"],
      parameter_schema: {},
      provider_id: "openai-compatible",
      verified: false,
      version: "2025-04-14",
    },
  ],
  origin: "https://starter.example",
  profile_id: PROFILE_ID,
  provider_id: "openai-compatible",
  proxy: null,
};
const INITIAL_SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [STARTER_PROFILE],
  revision: 0,
  schema_version: 1,
});
const MIGRATED_PROFILE: SafeProviderProfile = {
  ...STARTER_PROFILE,
  credential_ref:
    "credential_01j00000000000000000000000" as CredentialRef,
  origin: "https://legacy.example",
};
const MIGRATED_SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [MIGRATED_PROFILE],
  revision: 1,
  schema_version: 1,
});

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
    const providers = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials,
      file: createAtomicFileAdapter(root, "providers.json"),
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_${++nextPrepared}`,
      nextProfileId: () => PROFILE_ID,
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
      JSON.stringify({ api_key: "legacy-secret" }),
    );
  }

  it("commits credential then disabled profile before removing legacy values and zeroing the old blob", async () => {
    const ordinaryFile = createAtomicFileAdapter(root, "settings.json");
    const fixture = await createFixture(ordinaryFile);
    await seedLegacy(ordinaryFile, fixture.legacyCredentials);

    const result = await migrateLegacyProviderSettings(fixture);

    expect(result).toMatchObject({ migrated: true });
    const [profile] = fixture.providers.current().profiles;
    expect(profile).toMatchObject({
      enabled: false,
      origin: "https://legacy.example",
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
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

  it("observes credential/profile/ordinary/blob commit ordering", async () => {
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
            credential_ref: candidateRef,
            enabled: false,
            origin: "https://legacy.example",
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
      "ordinary",
      "legacy-zero",
    ]);
  });

  it("is idempotent and completes cleanup after an interrupted post-profile write", async () => {
    const baseOrdinaryFile = createAtomicFileAdapter(root, "settings.json");
    const failingOrdinaryFile = new FailOnceFile(baseOrdinaryFile);
    const fixture = await createFixture(failingOrdinaryFile);
    await seedLegacy(baseOrdinaryFile, fixture.legacyCredentials);
    failingOrdinaryFile.failNextWrite = true;

    await expect(
      migrateLegacyProviderSettings(fixture),
    ).rejects.toMatchObject({
      message: "Provider settings migration failed",
    });
    expect(fixture.providers.current().profiles).toHaveLength(1);
    expect(fixture.providers.current().profiles[0]?.credential_ref).toBeDefined();
    expect(await fixture.legacyCredentials.load()).toContain("legacy-secret");

    const resumed = await migrateLegacyProviderSettings({
      ...fixture,
      ordinarySettings: new PersistentSettingsService(baseOrdinaryFile),
    });
    expect(resumed).toMatchObject({ migrated: true });
    expect(fixture.providers.current().profiles).toHaveLength(1);
    expect(await fixture.legacyCredentials.load()).toBe("{}");

    const repeated = await migrateLegacyProviderSettings({
      ...fixture,
      ordinarySettings: new PersistentSettingsService(baseOrdinaryFile),
    });
    expect(repeated).toMatchObject({
      migrated: false,
      snapshot: fixture.providers.current(),
    });
    expect(fixture.providers.current().profiles).toHaveLength(1);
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
