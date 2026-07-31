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
  type SafeProviderProfile,
} from "@onepix/model-ports";
import {
  createComfyUiRegistration,
  createOpenAiCompatibleRegistration,
  createProviderConfigSnapshot,
  createRunningHubRegistration,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderRegistryManager,
  runningHubProviderDigest,
  verifyProviderConfigSnapshot,
  type ComfyUiTransportPort,
  type ComfyUiWorkflowResultMaterializer,
  type OpenAiCompatibleRegistration,
  type ProviderAdapterRegistration,
  type ProviderSemaphoreClock,
  type WorkflowResourceResolver,
  type WorkflowResultMaterializer,
  type WorkflowTaskBindingStore,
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
  readonly workflows?: {
    readonly bindings: WorkflowTaskBindingStore;
    readonly catalog: import("./workflow-catalog.js").UtilityWorkflowCatalog;
    readonly clientId: () => string;
    readonly createComfyUiRuntime: (profile: SafeProviderProfile) => {
      readonly materializer: ComfyUiWorkflowResultMaterializer;
      readonly transport: ComfyUiTransportPort;
    };
    readonly resources: WorkflowResourceResolver;
    readonly runningHubMaterializer: WorkflowResultMaterializer;
  };
}

interface RegistryBundle {
  readonly connectionTests: ReadonlyMap<string, OpenAiCompatibleRegistration>;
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
    const registration = active?.connectionTests.get(profileId);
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
  const connectionTests = new Map<string, OpenAiCompatibleRegistration>();
  const ordered = snapshot.profiles.map((profile) => {
    let registration: ProviderAdapterRegistration;
    const identity = `${profile.adapter.id}@${profile.adapter.version}`;
    if (identity === "openai-compatible@1.0.0") {
      const openAi = createOpenAiCompatibleRegistration(profile, {
        clock: dependencies.clock,
        concurrency,
        http,
        snapshot_id: snapshot.snapshot_id,
      });
      connectionTests.set(profile.profile_id, openAi);
      registration = openAi;
    } else if (identity === "comfyui@1.0.0") {
      const workflows = requiredWorkflows(dependencies);
      const runtime = workflows.createComfyUiRuntime(profile);
      registration = createComfyUiRegistration(
        profile,
        workflows.catalog.comfyUiBundles,
        {
          bindings: workflows.bindings,
          clientId: workflows.clientId,
          clock: dependencies.clock,
          concurrency,
          materializer: runtime.materializer,
          resources: workflows.resources,
          snapshot_id: snapshot.snapshot_id,
          transport: runtime.transport,
        },
      );
    } else if (identity === "runninghub@1.0.0") {
      const workflows = requiredWorkflows(dependencies);
      const providerDigest = runningHubProviderDigest(profile);
      const mappings = workflows.catalog.runningHubMappings;
      if (mappings.some((mapping) => mapping.provider_digest !== providerDigest)) {
        throw new TypeError("RunningHub workflow mapping provider digest is stale");
      }
      const workflowIds = new Set(
        mappings.map((mapping) => mapping.descriptor.workflow_id),
      );
      registration = createRunningHubRegistration(
        profile,
        mappings,
        workflows.catalog.runningHubSources.filter(
          (source) => workflowIds.has(source.workflow_id),
        ),
        {
          bindings: workflows.bindings,
          clock: dependencies.clock,
          materializer: workflows.runningHubMaterializer,
          resources: workflows.resources,
        },
      );
    } else {
      throw new TypeError("Provider adapter is unsupported");
    }
    return registration;
  });
  const registry = new ImmutableProviderRegistrySnapshot({
    concurrency,
    http,
    registrations: ordered,
    snapshot,
  });
  return Object.freeze({ connectionTests, registry });
}

function requiredWorkflows(
  dependencies: UtilityProviderHostDependencies,
): NonNullable<UtilityProviderHostDependencies["workflows"]> {
  if (dependencies.workflows === undefined) {
    throw new TypeError("Workflow provider composition is unavailable");
  }
  return dependencies.workflows;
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
