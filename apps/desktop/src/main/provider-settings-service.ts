import {
  providerConfigSnapshotBodySchema,
  providerProfileDraftSchema,
  providerProfileIdSchema,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderProfileV3,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
} from "@onepix/provider-adapters";

import type { AtomicFileAdapter } from "./credential-service.js";
import {
  loadProviderSettingsCatalog,
} from "./provider-settings-catalog.js";

interface CredentialIndex {
  configured(reference: CredentialRef): Promise<boolean>;
}

interface PersistentProviderSettingsOptions {
  readonly createSnapshot: (
    body: ProviderConfigSnapshotBody,
  ) => ProviderConfigSnapshot;
  readonly credentials: CredentialIndex;
  readonly file: AtomicFileAdapter;
  readonly nextPreparedSettingsId: () => string;
  readonly nextProfileId: () => ProviderProfileId;
}

export interface PreparedProviderSettingsUpdate {
  readonly prepared_settings_id: string;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface PersistentProviderSettingsServiceContract {
  commitPrepared(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate>;
  current(): ProviderConfigSnapshot;
  discardPrepared(preparedSettingsId: string): Promise<void>;
  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate>;
}

export class ProviderSettingsServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ProviderSettingsServiceError";
  }
}

export class PersistentProviderSettingsService
implements PersistentProviderSettingsServiceContract {
  readonly #createSnapshot: PersistentProviderSettingsOptions["createSnapshot"];
  readonly #credentials: CredentialIndex;
  readonly #file: AtomicFileAdapter;
  readonly #nextPreparedSettingsId: () => string;
  readonly #nextProfileId: () => ProviderProfileId;
  #candidate: PreparedProviderSettingsUpdate | undefined;
  #current: ProviderConfigSnapshot;
  #lane: Promise<void> = Promise.resolve();

  private constructor(
    options: PersistentProviderSettingsOptions,
    current: ProviderConfigSnapshot,
  ) {
    this.#createSnapshot = options.createSnapshot;
    this.#credentials = options.credentials;
    this.#file = options.file;
    this.#nextPreparedSettingsId = options.nextPreparedSettingsId;
    this.#nextProfileId = options.nextProfileId;
    this.#current = current;
  }

  static async create(
    options: PersistentProviderSettingsOptions,
  ): Promise<PersistentProviderSettingsService> {
    let encoded: Uint8Array | undefined;
    try {
      encoded = await options.file.readAtomic();
    } catch {
      throw persistenceFailure();
    }

    if (encoded !== undefined) {
      let loaded: ReturnType<typeof loadProviderSettingsCatalog>;
      let snapshot: ProviderConfigSnapshot;
      try {
        const parsed: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(encoded),
        );
        loaded = loadProviderSettingsCatalog(parsed);
        snapshot = deepFreeze(options.createSnapshot(loaded.body));
      } catch {
        throw invalidSettings();
      }
      if (loaded.changed) {
        try {
          await options.file.writeAtomic(encodeSnapshotBody(snapshot));
        } catch {
          throw persistenceFailure();
        }
      }
      return new PersistentProviderSettingsService(options, snapshot);
    }

    let initial: ProviderConfigSnapshot;
    try {
      initial = deepFreeze(options.createSnapshot({
        defaults: {},
        profiles: [],
        revision: 0,
        schema_version: 4,
      }));
      await options.file.writeAtomic(encodeSnapshotBody(initial));
    } catch {
      throw persistenceFailure();
    }
    return new PersistentProviderSettingsService(options, initial);
  }

  current(): ProviderConfigSnapshot {
    return this.#current;
  }

  list(): readonly SafeProviderProfileV4[] {
    return this.#current.profiles;
  }

  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepare(draft));
  }

  commitPrepared(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performCommit(preparedSettingsId));
  }

  discardPrepared(preparedSettingsId: string): Promise<void> {
    const operation = this.#lane.then(() => {
      if (
        this.#candidate !== undefined &&
        this.#candidate.prepared_settings_id === preparedSettingsId
      ) {
        this.#candidate = undefined;
      }
    });
    this.#lane = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#lane.then(operation);
    this.#lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #performPrepare(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const parsedDraft = providerProfileDraftSchema.parse(draft);
      const profileId = providerProfileIdSchema.parse(
        parsedDraft.profile_id ?? this.#nextProfileId(),
      );
      if (
        parsedDraft.credential_ref !== undefined &&
        !(await this.#credentials.configured(parsedDraft.credential_ref))
      ) {
        throw invalidSettings();
      }
      const legacyProfile = providerProfileDraftSchema
        .required({ profile_id: true })
        .parse({ ...parsedDraft, profile_id: profileId }) as ProviderProfileV3;
      const existingIndex = this.#current.profiles.findIndex(
        (candidate) => candidate.profile_id === legacyProfile.profile_id,
      );
      const existing = this.#current.profiles[existingIndex];
      const profile = existing === undefined
        ? migrateLegacyUpsertProfile(legacyProfile)
        : assertProfileMatchesTemplate({
            ...legacyProfile,
            alias: existing.alias,
            config: existing.config,
            display_name: existing.display_name,
            template_id: existing.template_id,
            template_version: existing.template_version,
          });
      const profiles = [...this.#current.profiles];
      if (existingIndex === -1) {
        profiles.push(profile);
      } else {
        profiles[existingIndex] = profile;
      }
      const snapshot = deepFreeze(this.#createSnapshot({
        defaults: updateDefaults(this.#current.defaults, profile),
        profiles,
        revision: this.#current.revision + 1,
        schema_version: 4,
      }));
      const canonicalProfile = snapshot.profiles.find(
        (candidate) => candidate.profile_id === profile.profile_id,
      );
      if (canonicalProfile === undefined) {
        throw invalidSettings();
      }
      const preparedSettingsId = this.#nextPreparedSettingsId();
      if (
        typeof preparedSettingsId !== "string" ||
        preparedSettingsId.length === 0 ||
        preparedSettingsId.length > 256
      ) {
        throw invalidSettings();
      }
      const prepared = Object.freeze({
        prepared_settings_id: preparedSettingsId,
        profile: canonicalProfile,
        snapshot,
      });
      this.#candidate = prepared;
      return prepared;
    } catch {
      throw invalidSettings();
    }
  }

  async #performCommit(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate> {
    const candidate = this.#candidate;
    if (
      candidate === undefined ||
      candidate.prepared_settings_id !== preparedSettingsId
    ) {
      throw invalidSettings();
    }
    this.#candidate = undefined;
    let canonicalSnapshot: ProviderConfigSnapshot;
    let canonicalProfile: SafeProviderProfileV4;
    try {
      const parsedBody = providerConfigSnapshotBodySchema.parse(
        snapshotBody(candidate.snapshot),
      ) as ProviderConfigSnapshotBody;
      const strictBody = providerConfigSnapshotBodySchema.parse({
        ...parsedBody,
        profiles: parsedBody.profiles.map(assertProfileMatchesTemplate),
      }) as ProviderConfigSnapshotBody;
      canonicalSnapshot = deepFreeze(this.#createSnapshot(strictBody));
      if (canonicalSnapshot.snapshot_id !== candidate.snapshot.snapshot_id) {
        throw invalidSettings();
      }
      const matchingProfile = canonicalSnapshot.profiles.find(
        (profile) => profile.profile_id === candidate.profile.profile_id,
      );
      if (matchingProfile === undefined) {
        throw invalidSettings();
      }
      canonicalProfile = matchingProfile;
    } catch {
      throw invalidSettings();
    }
    try {
      await this.#file.writeAtomic(encodeSnapshotBody(canonicalSnapshot));
    } catch {
      throw persistenceFailure();
    }
    this.#current = canonicalSnapshot;
    return Object.freeze({
      prepared_settings_id: candidate.prepared_settings_id,
      profile: canonicalProfile,
      snapshot: canonicalSnapshot,
    });
  }
}

function updateDefaults(
  current: ProviderConfigSnapshotBody["defaults"],
  profile: SafeProviderProfileV4,
): ProviderConfigSnapshotBody["defaults"] {
  const defaults: {
    -readonly [Key in keyof ProviderConfigSnapshotBody["defaults"]]:
      ProviderConfigSnapshotBody["defaults"][Key];
  } = { ...current };
  const capabilities = ["image", "speech", "text", "video", "vision"] as const;
  for (const capability of capabilities) {
    if (defaults[capability]?.profile_id === profile.profile_id) {
      delete defaults[capability];
    }
    if (!profile.enabled) continue;
    const model = profile.models.find((candidate) =>
      candidate.verified && candidate.capabilities.includes(capability)
    );
    if (model !== undefined) {
      defaults[capability] = {
        model_id: model.model_id,
        profile_id: profile.profile_id,
        provider_id: model.provider_id,
      };
    }
  }
  return defaults;
}

function encodeSnapshotBody(snapshot: ProviderConfigSnapshot): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(snapshotBody(snapshot)));
}

function snapshotBody(
  snapshot: ProviderConfigSnapshot,
): ProviderConfigSnapshotBody {
  return {
    defaults: snapshot.defaults,
    profiles: snapshot.profiles,
    revision: snapshot.revision,
    schema_version: 4,
  };
}

function migrateLegacyUpsertProfile(
  profile: ProviderProfileV3,
): SafeProviderProfileV4 {
  const migrated = loadProviderSettingsCatalog({
    defaults: {},
    profiles: [profile],
    revision: 0,
    schema_version: 3,
  });
  const candidate = migrated.body.profiles[0];
  if (candidate === undefined || migrated.body.profiles.length !== 1) {
    throw invalidSettings();
  }
  return assertProfileMatchesTemplate(candidate);
}

function deepFreeze<T>(value: T): T {
  if (
    value === null ||
    typeof value !== "object"
  ) {
    return value;
  }
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.isFrozen(value) ? value : Object.freeze(value);
}

function invalidSettings(): ProviderSettingsServiceError {
  return new ProviderSettingsServiceError(
    "CONFIG_INVALID",
    "Provider settings are invalid",
  );
}

function persistenceFailure(): ProviderSettingsServiceError {
  return new ProviderSettingsServiceError(
    "CONFIG_PERSISTENCE_FAILED",
    "Provider settings persistence failed",
  );
}
