import { lookup as resolveHostname } from "node:dns/promises";

import {
  preparedProviderRegistryIdSchema,
  type PreparedProviderRegistry,
  type ProviderActivationResult,
  type ProviderConnectionTestResult,
  type ProviderUtilityControl,
} from "@onepix/contracts";
import {
  ProviderOperationError,
  providerFailureSchema,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type ProviderRegistryLease,
  type ProviderSnapshotId,
} from "@onepix/model-ports";
import {
  createOpenAiCompatibleRegistration,
  createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderRegistryManager,
  verifyProviderConfigSnapshot,
  type OpenAiCompatibleRegistration,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";

export interface UtilityProviderHostDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly credentialResolver: CredentialResolverPort;
  readonly createHttpTransport?: () => ProviderHttpTransport;
  readonly ids: {
    preparedProviderRegistryId(): string;
  };
}

interface RegistryBundle {
  readonly registrations: ReadonlyMap<string, OpenAiCompatibleRegistration>;
  readonly registry: ImmutableProviderRegistrySnapshot;
}

interface PreparedRegistry extends RegistryBundle {
  readonly prepared_id: string;
}

export class UtilityProviderHostError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Provider operation failed");
    this.code = code;
    this.name = "UtilityProviderHostError";
  }
}

export class UtilityProviderHost implements ProviderUtilityControl {
  readonly #dependencies: UtilityProviderHostDependencies;
  readonly #initial: RegistryBundle;
  readonly #manager: ProviderRegistryManager;
  #active: RegistryBundle | undefined;
  #disposed = false;
  #prepared: PreparedRegistry | undefined;

  constructor(dependencies: UtilityProviderHostDependencies) {
    this.#dependencies = dependencies;
    this.#initial = buildRegistry(emptySnapshot(), dependencies);
    this.#manager = new ProviderRegistryManager(this.#initial.registry);
  }

  currentSnapshotId(): ProviderSnapshotId | null {
    return this.#active?.registry.snapshot_id ?? null;
  }

  async prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry> {
    this.#assertAvailable();
    let candidate: RegistryBundle | undefined;
    try {
      candidate = buildRegistry(snapshot, this.#dependencies);
      const preparedId = preparedProviderRegistryIdSchema.parse(
        this.#dependencies.ids.preparedProviderRegistryId(),
      );
      const previous = this.#prepared;
      this.#prepared = { ...candidate, prepared_id: preparedId };
      previous?.registry.retire();
      return Object.freeze({
        prepared_id: preparedId,
        snapshot_id: candidate.registry.snapshot_id,
      });
    } catch (error) {
      candidate?.registry.retire();
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  async activatePrepared(
    preparedId: string,
  ): Promise<ProviderActivationResult> {
    this.#assertAvailable();
    let parsedId: string;
    try {
      parsedId = preparedProviderRegistryIdSchema.parse(preparedId);
    } catch (error) {
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
    const candidate = this.#prepared;
    if (candidate === undefined || candidate.prepared_id !== parsedId) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    this.#prepared = undefined;
    try {
      this.#manager.activate(candidate.registry);
      this.#active = candidate;
      return Object.freeze({ snapshot_id: candidate.registry.snapshot_id });
    } catch (error) {
      candidate.registry.retire();
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  async discardPrepared(preparedId: string): Promise<void> {
    this.#assertAvailable();
    let parsedId: string;
    try {
      parsedId = preparedProviderRegistryIdSchema.parse(preparedId);
    } catch (error) {
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
    const candidate = this.#prepared;
    if (candidate === undefined || candidate.prepared_id !== parsedId) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    this.#prepared = undefined;
    candidate.registry.retire();
  }

  async applyStartupSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult> {
    const prepared = await this.prepareSnapshot(snapshot);
    return this.activatePrepared(prepared.prepared_id);
  }

  async testConnection(
    profileId: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderConnectionTestResult> {
    this.#assertAvailable();
    const active = this.#active;
    const registration = active?.registrations.get(profileId);
    const profile = active?.registry.snapshot.profiles.find(
      ({ profile_id }) => profile_id === profileId,
    );
    const model = profile?.models[0];
    if (registration === undefined || profile === undefined || model === undefined) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    try {
      await registration.testConnection(signal);
      return Object.freeze({
        model_id: model.model_id,
        provider_id: profile.provider_id,
      });
    } catch (error) {
      throw normalizeHostError(error, "UPSTREAM_UNAVAILABLE");
    }
  }

  retainCurrent(): ProviderRegistryLease {
    this.#assertAvailable();
    return this.#manager.retainCurrent();
  }

  async restore(snapshot: ProviderConfigSnapshot): Promise<ProviderRegistryLease> {
    this.#assertAvailable();
    let candidate: RegistryBundle | undefined;
    try {
      candidate = buildRegistry(snapshot, this.#dependencies);
      if (candidate.registry.snapshot_id === this.currentSnapshotId()) {
        candidate.registry.retire();
        return this.#manager.retainCurrent();
      }
      return this.#manager.restore(candidate.registry);
    } catch (error) {
      candidate?.registry.retire();
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#prepared?.registry.retire();
    this.#prepared = undefined;
    (this.#active ?? this.#initial).registry.retire();
    this.#active = undefined;
  }

  #assertAvailable(): void {
    if (this.#disposed) throw new UtilityProviderHostError("PROVIDER_UNAVAILABLE");
  }
}

function buildRegistry(
  snapshotValue: ProviderConfigSnapshot,
  dependencies: UtilityProviderHostDependencies,
): RegistryBundle {
  const snapshot = verifyProviderConfigSnapshot(snapshotValue);
  const concurrency = new ProviderConcurrencyRegistry(dependencies.clock);
  const http = dependencies.createHttpTransport?.() ?? new ProviderHttpTransport({
    credentialResolver: dependencies.credentialResolver,
    endpointPolicy: new ProviderEndpointPolicy({
      lookup: async (hostname) => {
        const answers = await resolveHostname(hostname, { all: true, verbatim: true });
        return answers.map(({ address, family }) => {
          if (family !== 4 && family !== 6) {
            throw new TypeError("Provider lookup returned an invalid family");
          }
          return { address, family };
        });
      },
    }),
  });
  const registrations = new Map<string, OpenAiCompatibleRegistration>();
  const ordered = snapshot.profiles.map((profile) => {
    if (
      profile.adapter.id !== "openai-compatible" ||
      profile.adapter.version !== "1.0.0"
    ) {
      throw new TypeError("Provider adapter is unsupported");
    }
    const registration = createOpenAiCompatibleRegistration(profile, {
      clock: dependencies.clock,
      concurrency,
      http,
      snapshot_id: snapshot.snapshot_id,
    });
    registrations.set(profile.profile_id, registration);
    return registration;
  });
  const registry = new ImmutableProviderRegistrySnapshot({
    concurrency,
    http,
    registrations: ordered,
    snapshot,
  });
  return Object.freeze({ registrations, registry });
}

function emptySnapshot(): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision: 0,
    schema_version: 2,
  });
}

function normalizeHostError(
  error: unknown,
  fallbackCode: string,
): UtilityProviderHostError {
  if (error instanceof UtilityProviderHostError) return error;
  if (error instanceof ProviderOperationError) {
    return new UtilityProviderHostError(error.failure.code);
  }
  if (error !== null && typeof error === "object" && "failure" in error) {
    const failure = providerFailureSchema.safeParse(error.failure);
    if (failure.success) return new UtilityProviderHostError(failure.data.code);
  }
  return new UtilityProviderHostError(fallbackCode);
}
