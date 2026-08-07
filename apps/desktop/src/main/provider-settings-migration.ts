import type {
  CredentialRef,
  ProviderConfigSnapshot,
  ProviderProfileDraft,
  SafeProviderProfile,
} from "@onepix/model-ports";

import type {
  PreparedProviderSettingsUpdate,
} from "./provider-settings-service.js";

const API_KEY = "api_key";
const PROVIDER_URL = "provider_url";
const PROVIDER_ID = "openai-compatible";
const MAX_SECRET_BYTES = 65_536;

interface ProviderCredentialWriter {
  set(
    profileId: SafeProviderProfile["profile_id"],
    providerId: string,
    secret: string,
  ): Promise<CredentialRef>;
}

interface LegacyCredentialStore {
  load(): Promise<string | undefined>;
  save(plaintext: string): Promise<void>;
}

interface OrdinarySettingsStore {
  get(): Promise<Record<string, unknown>>;
  readLegacyProviderSettings(): Promise<Record<string, unknown>>;
  update(value: unknown): Promise<Record<string, unknown>>;
}

interface ProviderSettingsStore {
  commitPrepared(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate>;
  current(): ProviderConfigSnapshot;
  discardPrepared(preparedSettingsId: string): void;
  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate>;
}

export interface LegacyProviderSettingsMigrationDependencies {
  readonly credentials: ProviderCredentialWriter;
  readonly legacyCredentials: LegacyCredentialStore;
  readonly ordinarySettings: OrdinarySettingsStore;
  readonly providers: ProviderSettingsStore;
}

export interface LegacyProviderSettingsMigrationResult {
  readonly migrated: boolean;
  readonly snapshot: ProviderConfigSnapshot;
}

export class ProviderSettingsMigrationError extends Error {
  readonly code = "MIGRATION_FAILED";

  constructor() {
    super("Provider settings migration failed");
    this.name = "ProviderSettingsMigrationError";
  }
}

export async function migrateLegacyProviderSettings(
  dependencies: LegacyProviderSettingsMigrationDependencies,
): Promise<LegacyProviderSettingsMigrationResult> {
  try {
    const serializedLegacy = await dependencies.legacyCredentials.load();
    const legacySecret = parseLegacySecret(serializedLegacy);
    const legacyProvider = await dependencies.ordinarySettings
      .readLegacyProviderSettings();
    const legacyOrigin = typeof legacyProvider[PROVIDER_URL] === "string"
      ? legacyProvider[PROVIDER_URL]
      : undefined;
    if (legacySecret === undefined && legacyOrigin === undefined) {
      return {
        migrated: false,
        snapshot: dependencies.providers.current(),
      };
    }

    let snapshot = dependencies.providers.current();
    const target = selectTargetProfile(snapshot, legacyOrigin);
    const durableMigration = snapshot.profiles.find((profile) =>
      profile.provider_id === PROVIDER_ID &&
      profile.profile_id === target.profile_id &&
      profile.endpoint.kind === "https" &&
      profile.credential_kind === "bearer" &&
      (legacySecret === undefined || profile.credential_ref !== undefined) &&
      (legacyOrigin === undefined || (
        profile.endpoint.origin === legacyOrigin &&
        profile.result_origins.length === 1 &&
        profile.result_origins[0] === legacyOrigin
      ))
    );

    if (durableMigration === undefined) {
      let credentialRef = target.credential_ref;
      if (legacySecret !== undefined) {
        credentialRef = await dependencies.credentials.set(
          target.profile_id,
          target.provider_id,
          legacySecret,
        );
      }
      const draft: ProviderProfileDraft = {
        ...target,
        credential_kind: "bearer",
        enabled: false,
        endpoint: target.endpoint.kind === "https"
          ? {
              ...target.endpoint,
              origin: legacyOrigin ?? target.endpoint.origin,
            }
          : target.endpoint,
        ...(credentialRef === undefined
          ? {}
          : { credential_ref: credentialRef }),
        result_origins: legacyOrigin === undefined
          ? target.result_origins
          : [legacyOrigin],
      };
      const prepared = await dependencies.providers.prepareUpsert(draft);
      try {
        const committed = await dependencies.providers.commitPrepared(
          prepared.prepared_settings_id,
        );
        snapshot = committed.snapshot;
      } catch {
        dependencies.providers.discardPrepared(
          prepared.prepared_settings_id,
        );
        throw new ProviderSettingsMigrationError();
      }
    }

    const ordinary = await dependencies.ordinarySettings.get();
    delete ordinary[API_KEY];
    delete ordinary[PROVIDER_URL];
    await dependencies.legacyCredentials.save("{}");
    await dependencies.ordinarySettings.update(ordinary);
    return { migrated: true, snapshot };
  } catch (error) {
    if (error instanceof ProviderSettingsMigrationError) {
      throw error;
    }
    throw new ProviderSettingsMigrationError();
  }
}

function selectTargetProfile(
  snapshot: ProviderConfigSnapshot,
  legacyOrigin: string | undefined,
): SafeProviderProfile {
  const exact = legacyOrigin === undefined
    ? undefined
    : snapshot.profiles.find((profile) =>
      profile.provider_id === PROVIDER_ID &&
      profile.endpoint.origin === legacyOrigin
    );
  const target = exact ?? snapshot.profiles.find(
    (profile) => profile.provider_id === PROVIDER_ID,
  );
  if (target === undefined) {
    throw new ProviderSettingsMigrationError();
  }
  return target;
}

function parseLegacySecret(serialized: string | undefined): string | undefined {
  if (serialized === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new ProviderSettingsMigrationError();
  }
  if (!isPlainRecord(value)) {
    throw new ProviderSettingsMigrationError();
  }
  const candidate = value[API_KEY];
  if (candidate === undefined) {
    return undefined;
  }
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    new TextEncoder().encode(candidate).byteLength > MAX_SECRET_BYTES
  ) {
    throw new ProviderSettingsMigrationError();
  }
  return candidate;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
