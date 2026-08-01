import {
  providerConfigSnapshotBodySchema,
  migrateProviderSnapshotBody,
  providerProfileDraftSchema,
  providerProfileIdSchema,
  type CredentialRef,
  type ProviderCapabilityDefaults,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type SafeProviderProfile,
} from "@onepix/model-ports";

import type { AtomicFileAdapter } from "./credential-service.js";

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
  readonly profile: SafeProviderProfile;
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
      try {
        const parsed: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(encoded),
        );
        const body = migrateProviderSnapshotBody(parsed);
        return new PersistentProviderSettingsService(
          options,
          deepFreeze(options.createSnapshot(body)),
        );
      } catch {
        throw persistenceFailure();
      }
    }

    let starter: ProviderConfigSnapshot;
    try {
      const profiles = [
        createOpenAiStarterProfile(providerProfileIdSchema.parse(
          options.nextProfileId(),
        )),
        createComfyUiStarterProfile(providerProfileIdSchema.parse(
          options.nextProfileId(),
        )),
        createRunningHubStarterProfile(providerProfileIdSchema.parse(
          options.nextProfileId(),
        )),
      ];
      starter = deepFreeze(options.createSnapshot({
        defaults: {},
        profiles,
        revision: 0,
        schema_version: 3,
      }));
      await options.file.writeAtomic(encodeSnapshotBody(starter));
    } catch {
      throw persistenceFailure();
    }
    return new PersistentProviderSettingsService(options, starter);
  }

  current(): ProviderConfigSnapshot {
    return this.#current;
  }

  list(): readonly SafeProviderProfile[] {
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
      const profile = providerProfileDraftSchema
        .required({ profile_id: true })
        .parse({ ...parsedDraft, profile_id: profileId }) as SafeProviderProfile;
      const existingIndex = this.#current.profiles.findIndex(
        (candidate) => candidate.profile_id === profile.profile_id,
      );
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
        schema_version: 3,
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
    let canonicalProfile: SafeProviderProfile;
    try {
      const strictBody = providerConfigSnapshotBodySchema.parse(
        snapshotBody(candidate.snapshot),
      ) as ProviderConfigSnapshotBody;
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

const STARTER_LIMITS = Object.freeze({
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
});

function createOpenAiStarterProfile(
  profileId: ProviderProfileId,
): SafeProviderProfile {
  return {
    adapter: { id: "openai-compatible", version: "1.0.0" },
    credential_kind: "bearer",
    display_name: "OpenAI-compatible Text",
    enabled: false,
    limits: STARTER_LIMITS,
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
    endpoint: {
      kind: "https",
      origin: "https://api.openai.com",
      proxy: null,
    },
    profile_id: profileId,
    provider_id: "openai-compatible",
    result_origins: ["https://api.openai.com"],
  };
}

function createComfyUiStarterProfile(
  profileId: ProviderProfileId,
): SafeProviderProfile {
  const adapter = { id: "comfyui", version: "1.0.0" } as const;
  return {
    adapter,
    credential_kind: "none",
    display_name: "Local ComfyUI",
    enabled: false,
    endpoint: {
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "http",
      proxy: null,
    },
    limits: { ...STARTER_LIMITS, concurrency: 1 },
    models: [{
      adapter,
      capabilities: ["workflow"],
      input_modalities: ["text", "image", "audio", "video"],
      model_id: "workflow-runtime",
      output_modalities: ["image", "audio", "video"],
      parameter_schema: {},
      provider_id: "comfyui.local",
      verified: false,
      version: "1.0.0",
    }],
    profile_id: profileId,
    provider_id: "comfyui.local",
    result_origins: [],
  };
}

function createRunningHubStarterProfile(
  profileId: ProviderProfileId,
): SafeProviderProfile {
  const adapter = { id: "runninghub", version: "1.0.0" } as const;
  return {
    adapter,
    credential_kind: "bearer",
    display_name: "RunningHub Workflows",
    enabled: false,
    endpoint: {
      kind: "https",
      origin: "https://www.runninghub.cn",
      proxy: null,
    },
    limits: { ...STARTER_LIMITS, concurrency: 4 },
    models: [{
      adapter,
      capabilities: ["workflow"],
      input_modalities: ["text", "image", "audio", "video"],
      model_id: "workflow-runtime",
      output_modalities: ["image", "audio", "video"],
      parameter_schema: {},
      provider_id: "runninghub",
      verified: false,
      version: "1.0.0",
    }],
    profile_id: profileId,
    provider_id: "runninghub",
    result_origins: ["https://www.runninghub.cn"],
  };
}

function updateDefaults(
  current: ProviderCapabilityDefaults,
  profile: SafeProviderProfile,
): ProviderCapabilityDefaults {
  const defaults: {
    -readonly [Key in keyof ProviderCapabilityDefaults]:
      ProviderCapabilityDefaults[Key];
  } = { ...current };
  if (
    defaults.text?.provider_id === profile.provider_id ||
    profile.provider_id === "openai-compatible"
  ) {
    delete (defaults as { text?: unknown }).text;
  }
  const textModels = profile.enabled
    ? profile.models.filter(
      (model) => model.verified && model.capabilities.includes("text"),
    )
    : [];
  if (textModels.length === 1) {
    defaults.text = {
      model_id: textModels[0]!.model_id,
      provider_id: textModels[0]!.provider_id,
    };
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
    schema_version: 3,
  };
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
