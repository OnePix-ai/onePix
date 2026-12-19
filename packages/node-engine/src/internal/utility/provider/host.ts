import type { TextExecutionConfigV1 } from "@onepix/model-ports";
import {bindCredentialSnapshot} from "../../../credentials.js";
import { lookup as resolveHostname } from "node:dns/promises";
import { createHash } from "node:crypto";
import { directMediaMaterializedResultSchema, type DirectMediaMaterializedResult } from "@onepix/provider-adapters";

import {
  preparedProviderRegistryIdSchema,
  providerWorkflowRefreshWorkloadSchema,
  type ActionTransferCapabilityEntry,
  type PreparedProviderRegistry,
  type ProviderActivationResult,
  type ProviderConnectionCapabilitySummary,
  type ProviderConnectionTestResult,
  type ImageToVideoCapabilityEntry,
  type PreparedProviderWorkflowRefresh,
  type ProviderWorkflowRefreshWorkload,
  type ProviderModelCatalogRefresh,
  type ProviderModelCapabilityProbeResultV1,
  type ProviderVoiceCatalogResult,
  type ProviderUtilityControl,
  type WorkflowAvailabilitySummary,
} from "@onepix/contracts";
import {
  isProviderModelAvailableForScope,
  ProviderOperationError,
  videoGenerationRequestSchema, videoGenerationResultSchema,
  type VideoGenerationRequest, type VideoGenerationResult,
  providerFailureSchema,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type ProviderInvocationScope,
  type ProviderProfileId,
  type ProviderRegistryLease,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type SpeechArtifactWriterPort,
  type VerifiedEdgeSpeechProbePort,
  type WorkflowCatalogEntry,
} from "@onepix/model-ports";
import {
  createComfyUiRegistration,
  createEdgeSpeechRegistration,
  createOpenAiCompatibleRegistration,
  createOpenAiImageModelCatalogRefresher,
  createProviderConfigSnapshot,
  createRunningHubRegistration,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderRegistryManager,
  TokenPlanModelCatalogClient,
  ArkAgentPlanModelCatalogClient,
  createArkAgentPlanSpeechVoiceCatalogSource,
  providerTemplateById,
  runningHubProviderDigest,
  runningHubSourceWorkflowDigest,
  refreshRunningHubWorkflow,
  verifyProviderConfigSnapshot,
  verifyDirectMediaTaskRecovery, canonicalProviderJson,
  type CompiledRunningHubWorkflowSource,
  type ComfyUiTransportPort,
  type ComfyUiWorkflowResultMaterializer,
  type ProviderAdapterRegistration,
  type ProviderConnectionCapability,
  type ProviderSemaphoreClock,
  type RunningHubHttpTransportPort,
  type RunningHubWorkflowBundle,
  type DirectMediaTaskRecovery,
  type DirectMediaResourceResolver,
  type DirectSpeechAudioFinalizerPort,
  type DirectSpeechAudioRetrieverPort,
  type DirectTtsHttpTransport,
  type WorkflowResourceResolver,
  type WorkflowResultMaterializer,
  type WorkflowSpeechArtifactFinalizerPort,
  type WorkflowTaskBindingStore,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
import { createUtilityModelCapabilityProbe } from "./model-capability-probe.js";
import type { UtilityEdgeSpeechRuntime } from "../speech/edge-runtime.js";
import { createImageToVideoCapabilityCatalog } from
  "./image-to-video-catalog.js";
import { createActionTransferCapabilityCatalog } from
  "./action-transfer-catalog.js";
import {
  createUtilityLlmRegistration,
  createUtilityLlmModelRefresher,
  isUtilityLlmTemplateIdentity,
} from "./llm-composition.js";
import {
  createUtilityTtsRegistration,
  createUtilityTtsVoiceCatalogSource,
  isUtilityTtsTemplateIdentity,
} from "./tts-composition.js";

export interface UtilityProviderHostDependencies {
  readonly temporaryVideoHostingEnabled?: () => Promise<boolean>;
  readonly verifyCredentialSnapshot?: (snapshot:ProviderConfigSnapshot)=>void;
  readonly clock: ProviderSemaphoreClock;
  readonly credentialResolver: CredentialResolverPort;
  readonly createHttpTransport?: () => ProviderHttpTransport;
  readonly directMedia?: UtilityDirectMediaHostDependencies;
  readonly textImageResources?: DirectMediaResourceResolver;
  readonly directSpeech?: {
    readonly createRetriever?: (
      profile: SafeProviderProfileV4,
    ) => DirectSpeechAudioRetrieverPort;
    readonly finalizer: DirectSpeechAudioFinalizerPort;
    readonly http: DirectTtsHttpTransport;
  };
  readonly ids: {
    preparedProviderRegistryId(): string;
  };
  readonly removalReservations?: {
    trackSnapshot(snapshot: ProviderConfigSnapshot): () => void;
  };
  readonly speech?: {
    readonly artifactWriter: SpeechArtifactWriterPort;
    readonly createEdgeRuntime: (
      profile: SafeProviderProfileV4,
    ) => UtilityEdgeSpeechRuntime;
    readonly probe: VerifiedEdgeSpeechProbePort;
    readonly workflowFinalizer: WorkflowSpeechArtifactFinalizerPort;
  };
  readonly workflows?: {
    readonly bindings: WorkflowTaskBindingStore;
    readonly catalog: import("./workflow-catalog.js").UtilityWorkflowCatalog;
    readonly clientId: () => string;
    readonly createComfyUiRuntime: (profile: SafeProviderProfileV4) => {
      readonly materializer: ComfyUiWorkflowResultMaterializer;
      readonly transport: ComfyUiTransportPort;
    };
    readonly resources: WorkflowResourceResolver;
    readonly runningHubMaterializer: WorkflowResultMaterializer;
    readonly publishRunningHubMappings?: (
      mappings: readonly RunningHubWorkflowBundle[],
    ) => Promise<void>;
    readonly refreshRunningHubWorkflow?: typeof refreshRunningHubWorkflow;
  };
}

export interface UtilityDirectMediaRegistrationInput {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly profile: SafeProviderProfileV4;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly recovery_cancel_mode?: "local-only";
  readonly download_only?: true;
  readonly recoverable_fresh_submission?: true;
  readonly snapshot: ProviderConfigSnapshot;
  readonly speech?: {
    readonly finalizer: DirectSpeechAudioFinalizerPort;
    readonly http: DirectTtsHttpTransport;
    readonly retriever?: DirectSpeechAudioRetrieverPort;
  };
}

export interface AcceptedVideoRecovery {
  readonly binding_digest: string;
  execute(signal: AbortSignal): Promise<VideoGenerationResult>;
  close(): void;
}

export interface UtilityDirectMediaHostDependencies {
  acknowledge?(input: { snapshot: ProviderConfigSnapshot; request_digest: string; output: DirectMediaMaterializedResult }): Promise<void>;
  createRegistration(
    input: UtilityDirectMediaRegistrationInput,
  ): ProviderAdapterRegistration;
  recover(
    taskId: string,
    snapshot: ProviderConfigSnapshot,
    requestDigest?: string,
  ): Promise<DirectMediaTaskRecovery | undefined>;
  validate(
    profile: SafeProviderProfileV4,
    snapshot: ProviderConfigSnapshot,
  ): void;
}

interface RegistryBundle {
  readonly modelCapabilityProbes: ReadonlyMap<string, ReturnType<typeof createUtilityModelCapabilityProbe>>;
  readonly connectionTests: ReadonlyMap<string, ProviderConnectionCapability>;
  readonly modelRefreshers: ReadonlyMap<
    string,
    (signal: AbortSignal) => Promise<readonly import("@onepix/model-ports").ModelDescriptor[]>
  >;
  readonly voiceCatalogs: ReadonlyMap<
    string,
    import("@onepix/provider-adapters").TtsVoiceCatalogSource
  >;
  readonly registry: ImmutableProviderRegistrySnapshot;
}

interface PreparedRegistry extends RegistryBundle {
  readonly prepared_id: string;
  readonly profile_id?: ProviderProfileId;
  readonly runningHubMappings?: readonly RunningHubWorkflowBundle[];
  readonly workflow_availability?: WorkflowAvailabilitySummary;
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
  #currentMappings: readonly RunningHubWorkflowBundle[];
  #active: RegistryBundle | undefined;
  #disposed = false;
  #prepared: PreparedRegistry | undefined;

  constructor(dependencies: UtilityProviderHostDependencies) {
    this.#dependencies = dependencies;
    this.#initial = buildRegistry(emptySnapshot(), dependencies, Object.freeze([]));
    this.#manager = new ProviderRegistryManager(this.#initial.registry);
    this.#currentMappings =
      dependencies.workflows?.catalog.runningHubMappings ?? Object.freeze([]);
  }

  currentSnapshotId(): ProviderSnapshotId | null {
    return this.#active?.registry.snapshot_id ?? null;
  }

  async listActionTransferCapabilities(): Promise<
    readonly ActionTransferCapabilityEntry[]
  > {
    this.#assertAvailable();
    const active = this.#active?.registry;
    if (active === undefined) return Object.freeze([]);
    return createActionTransferCapabilityCatalog(
      active,
      this.#dependencies.workflows?.catalog,
    );
  }

  async listImageToVideoCapabilities(scopedRegistry?: import("@onepix/model-ports").ProviderRegistrySnapshot): Promise<
    readonly ImageToVideoCapabilityEntry[]
  > {
    this.#assertAvailable();
    const active = scopedRegistry ?? this.#active?.registry;
    if (active === undefined) return Object.freeze([]);
    return createImageToVideoCapabilityCatalog(
      active,
      this.#dependencies.workflows?.catalog,
      await this.#dependencies.temporaryVideoHostingEnabled?.() ?? false,
    );
  }

  async listWorkflowCatalog(): Promise<readonly WorkflowCatalogEntry[]> {
    this.#assertAvailable();
    const catalog = this.#dependencies.workflows?.catalog;
    const active = this.#active?.registry.workflow_catalog;
    if (catalog === undefined || active === undefined) return Object.freeze([]);

    const activeDescriptors = new Map(
      active.map(({ workflow }) => [workflowIdentity(workflow), workflow]),
    );
    return Object.freeze(catalog.entries.flatMap((entry) => {
      const descriptor = activeDescriptors.get(workflowIdentity(entry.descriptor));
      return descriptor === undefined
        ? []
        : [Object.freeze({ availability: "ready" as const, descriptor })];
    }));
  }

  async listConnectionCapabilities(): Promise<
    readonly ProviderConnectionCapabilitySummary[]
  > {
    this.#assertAvailable();
    const active = this.#active;
    if (active === undefined) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    return Object.freeze([...active.connectionTests].map(([profileId, capability]) =>
      Object.freeze({
        mode: capability.mode,
        profile_id: profileId as ProviderProfileId,
      })
    ));
  }

  async refreshModels(
    profileId: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderModelCatalogRefresh> {
    this.#assertAvailable();
    const active = this.#active;
    const refresh = active?.modelRefreshers.get(profileId);
    if (active === undefined || refresh === undefined) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    try {
      const models = await refresh(signal);
      if (this.#active !== active) throw new UtilityProviderHostError("CONFIG_INVALID");
      return Object.freeze({
        models,
        profile_id: profileId,
        stale: false as const,
      });
    } catch (error) {
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  async probeModelCapabilities(
    profileId: ProviderProfileId,
    modelId: string,
    signal: AbortSignal,
    executionConfig?: TextExecutionConfigV1,
    verifyVision?: boolean,
    reuseVerified?: boolean,
  ): Promise<ProviderModelCapabilityProbeResultV1> {
    this.#assertAvailable();
    const active = this.#active;
    const probe = active?.modelCapabilityProbes.get(profileId);
    if (active === undefined || probe === undefined) throw new UtilityProviderHostError("CONFIG_INVALID");
    const lease = this.#trackLease(active.registry.retain());
    try {
      this.#dependencies.verifyCredentialSnapshot?.(lease.snapshot);
      const result = await probe(modelId, signal, executionConfig, verifyVision, reuseVerified);
      if (this.#active !== active) throw new UtilityProviderHostError("CONFIG_INVALID");
      return result;
    } catch (error) { throw normalizeHostError(error, "CONFIG_INVALID"); }
    finally { lease.release(); }
  }

  async listVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult> {
    this.#assertAvailable();
    const source = this.#active?.voiceCatalogs.get(voiceCatalogKey(profileId, modelId));
    if (source === undefined) throw new UtilityProviderHostError("CONFIG_INVALID");
    try {
      return source.list();
    } catch (error) {
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  async refreshVoices(
    profileId: ProviderProfileId,
    modelId: string,
    signal: AbortSignal,
  ): Promise<ProviderVoiceCatalogResult> {
    this.#assertAvailable();
    const active = this.#active;
    const source = active?.voiceCatalogs.get(voiceCatalogKey(profileId, modelId));
    if (active === undefined || source === undefined) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    try {
      const refreshed = await source.refresh(signal);
      if (this.#active !== active) throw new UtilityProviderHostError("CONFIG_INVALID");
      return refreshed;
    } catch (error) {
      throw normalizeHostError(error, signal.aborted ? "CANCELLED" : "CONFIG_INVALID");
    }
  }

  async prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry> {
    this.#assertAvailable();
    let candidate: RegistryBundle | undefined;
    try {
      candidate = buildRegistry(
        snapshot,
        this.#dependencies,
        compatibleRunningHubMappings(snapshot, this.#currentMappings),
      );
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

  async prepareWorkflowRefresh(
    profileId: ProviderProfileId,
    snapshot: ProviderConfigSnapshot,
    signal: AbortSignal,
    onStarted?: (workload: ProviderWorkflowRefreshWorkload) => void,
  ): Promise<PreparedProviderWorkflowRefresh> {
    this.#assertAvailable();
    let candidate: RegistryBundle | undefined;
    try {
      const verified = verifyProviderConfigSnapshot(snapshot);
      const profile = verified.profiles.find(
        (value) => value.profile_id === profileId,
      );
      if (
        profile === undefined ||
        profile.provider_id !== "runninghub" ||
        `${profile.adapter.id}@${profile.adapter.version}` !==
          "runninghub@1.0.0" ||
        profile.endpoint.kind !== "https" ||
        profile.credential_ref === undefined
      ) {
        throw new TypeError("RunningHub workflow refresh profile is invalid");
      }
      if (signal.aborted) {
        throw new UtilityProviderHostError("CANCELLED");
      }
      const workflows = requiredWorkflows(this.#dependencies);
      const descriptors = new Map(
        workflows.catalog.entries
          .filter((entry) =>
            entry.availability === "mapping-required" &&
            entry.descriptor.adapter.id === "runninghub" &&
            entry.descriptor.provider_id === profile.provider_id
          )
          .map((entry) => [entry.descriptor.workflow_id, entry.descriptor]),
      );
      if (
        workflows.catalog.runningHubSources.length === 0 ||
        descriptors.size !== workflows.catalog.runningHubSources.length
      ) {
        throw new TypeError("RunningHub workflow source set is incomplete");
      }
      const workload = providerWorkflowRefreshWorkloadSchema.parse({
        source_count: workflows.catalog.runningHubSources.length,
        concurrency: Math.min(profile.limits.concurrency, 4),
      });
      onStarted?.(workload);
      const refreshedMappings = await refreshCompleteRunningHubSourceSet({
        dependencies: this.#dependencies,
        descriptors,
        profile,
        signal,
        workflows,
      });
      const replacedDigests = new Set([runningHubProviderDigest(profile)]);
      const currentProfile = this.#active?.registry.snapshot.profiles.find(
        (candidate) => candidate.profile_id === profile.profile_id,
      );
      if (
        currentProfile?.provider_id === "runninghub" &&
        currentProfile.adapter.id === "runninghub" &&
        currentProfile.adapter.version === "1.0.0"
      ) {
        replacedDigests.add(runningHubProviderDigest(currentProfile));
      }
      const mappings = mergeRunningHubMappings(
        this.#currentMappings.filter((mapping) =>
          !replacedDigests.has(mapping.provider_digest)
        ),
        refreshedMappings,
      );
      // Keep archived mappings available to original tasks without installing them in the current registry.
      candidate = buildRegistry(verified, this.#dependencies, compatibleRunningHubMappings(verified, mappings));
      const preparedId = preparedProviderRegistryIdSchema.parse(
        this.#dependencies.ids.preparedProviderRegistryId(),
      );
      const summary = availabilitySummary(
        workflows.catalog.entries,
        refreshedMappings,
      );
      const previous = this.#prepared;
      this.#prepared = {
        ...candidate,
        prepared_id: preparedId,
        profile_id: profile.profile_id,
        runningHubMappings: mappings,
        workflow_availability: summary,
      };
      previous?.registry.retire();
      return Object.freeze({
        prepared_id: preparedId,
        profile_id: profile.profile_id,
        snapshot_id: candidate.registry.snapshot_id,
        workflow_availability: summary,
      });
    } catch (error) {
      candidate?.registry.retire();
      throw normalizeHostError(error, "WORKFLOW_MAPPING_STALE");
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
      if (candidate.runningHubMappings !== undefined) {
        const publish = requiredWorkflows(this.#dependencies)
          .publishRunningHubMappings;
        if (publish === undefined) {
          throw new TypeError("RunningHub mapping persistence is unavailable");
        }
        await publish(candidate.runningHubMappings);
        this.#currentMappings = candidate.runningHubMappings;
      }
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
    if (active === undefined) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = this.#trackLease(active.registry.retain());
      const registration = active.connectionTests.get(profileId);
      const profile = lease.snapshot.profiles.find(
        ({ profile_id }) => profile_id === profileId,
      );
      if (registration === undefined || profile === undefined) {
        throw new UtilityProviderHostError("CONFIG_INVALID");
      }
      if (signal.aborted) throw new UtilityProviderHostError("CANCELLED");
      if (registration.mode === "remote-safe") {
        await registration.probe(signal);
      } else if (isDirectMediaAdapter(profile.adapter.id, profile.adapter.version)) {
        const directMedia = this.#dependencies.directMedia;
        if (directMedia === undefined) {
          throw new UtilityProviderHostError("CONFIG_INVALID");
        }
        directMedia.validate(profile, lease.snapshot);
      }
      const model = profile.models[0];
      return Object.freeze({
        mode: registration.mode,
        ...(model === undefined ? {} : { model_id: model.model_id }),
        provider_id: profile.provider_id,
      });
    } catch (error) {
      throw normalizeHostError(error, "UPSTREAM_UNAVAILABLE");
    } finally {
      lease?.release();
    }
  }

  retainCurrent(): ProviderRegistryLease {
    this.#assertAvailable();
    return this.#trackLease(this.#manager.retainCurrent());
  }

  retainAgentCurrent(): ProviderRegistryLease {
    this.#assertAvailable();
    return this.#trackLease(
      this.#manager.retainCurrentForScope("agent-interactive"),
    );
  }

  async restore(
    snapshot: ProviderConfigSnapshot,
    taskId?: string,
    scope: ProviderInvocationScope = "direct",
  ): Promise<ProviderRegistryLease> {
    this.#assertAvailable();
    let candidate: RegistryBundle | undefined;
    try {
      const verifiedSnapshot = verifyProviderConfigSnapshot(snapshot);
      const recoveredMappings = taskId === undefined || this.#dependencies.workflows === undefined
        ? Object.freeze([])
        : await this.#dependencies.workflows.bindings.runningHubMappingsForTask(
          taskId,
          verifiedSnapshot.snapshot_id,
        );
      const directRecovery = taskId === undefined || this.#dependencies.directMedia === undefined
        ? undefined
        : await this.#dependencies.directMedia.recover(taskId, verifiedSnapshot);
      const mappings = mergeRunningHubMappings(
        compatibleRunningHubMappings(verifiedSnapshot, this.#currentMappings),
        recoveredMappings,
      );
      candidate = buildRegistry(
        verifiedSnapshot,
        this.#dependencies,
        mappings,
        directRecovery,
      );
      if (
        recoveredMappings.length === 0 &&
        directRecovery === undefined &&
        candidate.registry.snapshot_id === this.currentSnapshotId()
      ) {
        candidate.registry.retire();
        return this.#trackLease(
          this.#manager.retainCurrentForScope(scope),
        );
      }
      return this.#trackLease(this.#manager.restore(candidate.registry, scope));
    } catch (error) {
      candidate?.registry.retire();
      throw normalizeHostError(error, "CONFIG_INVALID");
    }
  }

  /** Submit the approved Ark reference-video request with a restartable accepted receipt. */
  async generateRecoverableArkVideo(input: { snapshot: ProviderConfigSnapshot; request: unknown }, signal: AbortSignal): Promise<VideoGenerationResult> {
    this.#assertAvailable();
    signal.throwIfAborted();
    const snapshot = verifyProviderConfigSnapshot(input.snapshot), request = videoGenerationRequestSchema.parse(input.request);
    const { selection } = request;
    const profile = snapshot.profiles.find(row => row.profile_id === selection.profile_id);
    const model = profile?.models.find(row => row.model_id === selection.model_id);
    if (!profile?.enabled || !profile.credential_ref || profile.endpoint.kind !== "https" || profile.template_id !== "volcengine-agent-plan" ||
        profile.provider_id !== "volcengine-agent-plan" || profile.adapter.id !== profile.provider_id || profile.adapter.version !== "1.0.0" ||
        selection.provider_id !== profile.provider_id || selection.workflow_id || selection.model_id !== "doubao-seedance-2.0" ||
        !model?.verified || !model.capabilities.includes("video") || model.provider_id !== profile.provider_id ||
        model.adapter.id !== profile.adapter.id || model.adapter.version !== profile.adapter.version ||
        request.inputs.length !== 1 || request.inputs[0]?.kind !== "reference_image") {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    const candidate = buildRegistry(snapshot, this.#dependencies, Object.freeze([]), undefined, false, profile.profile_id);
    const lease = this.#trackLease(this.#manager.restore(candidate.registry));
    try {
      signal.throwIfAborted();
      return videoGenerationResultSchema.parse(await lease.resolveVideo(selection).generate(request, signal));
    } finally { lease.release(); }
  }

  /** Only the accepted job can be queried. This route has no generation request. */
  async inspectAcceptedMedia(saved: ProviderConfigSnapshot, expected: DirectMediaTaskRecovery, signal: AbortSignal) {
    const value = await this.#readAcceptedMedia(saved, expected, signal, true);
    if (typeof value !== "string") throw new UtilityProviderHostError("CONFIG_INVALID");
    return value;
  }

  async downloadAcceptedMedia(saved: ProviderConfigSnapshot, expected: DirectMediaTaskRecovery, signal: AbortSignal): Promise<DirectMediaMaterializedResult> {
    const value = await this.#readAcceptedMedia(saved, expected, signal, false);
    if (typeof value === "string") throw new UtilityProviderHostError("CONFIG_INVALID");
    return value;
  }

  async #readAcceptedMedia(
    saved: ProviderConfigSnapshot, expected: DirectMediaTaskRecovery, signal: AbortSignal, inspect: boolean,
  ): Promise<DirectMediaMaterializedResult | "queued" | "running" | "succeeded" | "cancelled" | "failed"> {
    this.#assertAvailable();
    signal.throwIfAborted();
    const snapshot = verifyProviderConfigSnapshot(saved);
    const direct = this.#dependencies.directMedia;
    const binding = verifyDirectMediaTaskRecovery(expected);
    const {identity, request_digest} = binding;
    if (!direct || !request_digest || binding.state !== "polling" ||
        binding.protocol.submission !== "async-task" || identity.snapshot_id !== snapshot.snapshot_id) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    this.#dependencies.verifyCredentialSnapshot?.(snapshot);
    const release = this.#dependencies.removalReservations?.trackSnapshot(snapshot);
    try {
      const current = await direct.recover(identity.task_id, snapshot, request_digest);
      if (!current || current.binding_digest !== binding.binding_digest) throw new UtilityProviderHostError("CONFIG_INVALID");
      const profile = snapshot.profiles.find(row => row.profile_id === identity.profile_id);
      const model = profile?.models.find(row => row.model_id === identity.model_id);
      if (!profile?.enabled || profile.endpoint.kind !== "https" || !model?.verified ||
          canonicalProviderJson(profile) !== canonicalProviderJson(binding.profile.value) ||
          canonicalProviderJson(model) !== canonicalProviderJson(binding.model.value)) {
        throw new UtilityProviderHostError("CONFIG_INVALID");
      }
      const original = createHttpTransport(this.#dependencies);
      const http = {
        request: (value: Parameters<ProviderHttpTransport["request"]>[0], active: AbortSignal) => {
          if (value.method !== "GET" || "target" in value || value.operation !== "read" ||
              value.origin !== profile.endpoint.origin || !value.path.endsWith("/" + encodeURIComponent(identity.external_task_ref))) {
            throw new UtilityProviderHostError("CONFIG_INVALID");
          }
          return original.request(value, active);
        },
        consumeStream: async () => { throw new UtilityProviderHostError("CONFIG_INVALID"); },
      } as unknown as ProviderHttpTransport;
      const concurrency = new ProviderConcurrencyRegistry(this.#dependencies.clock);
      const registration = direct.createRegistration({
        profile, snapshot, http, concurrency, recovery: binding, download_only: true, recovery_cancel_mode: "local-only",
      });
      const context = {profile, snapshot_id: snapshot.snapshot_id, http, concurrency};
      const adapter = binding.protocol.capability === "video"
        ? registration.createVideo?.(model, context) : registration.createImage?.(model, context);
      if (!adapter || !("downloadAccepted" in adapter) || typeof adapter.downloadAccepted !== "function") {
        throw new UtilityProviderHostError("CONFIG_INVALID");
      }
      signal.throwIfAborted();
      if (inspect) {
        if ("inspectAccepted" in adapter && typeof adapter.inspectAccepted === "function") {
          const status: unknown = await adapter.inspectAccepted(signal);
          if (status === "queued" || status === "running" || status === "succeeded" ||
              status === "cancelled" || status === "failed") return status;
        }
        throw new UtilityProviderHostError("CONFIG_INVALID");
      }
      const output = directMediaMaterializedResultSchema.parse(await adapter.downloadAccepted(signal));
      if (output.kind !== binding.protocol.capability || output.task_id !== identity.task_id) {
        throw new UtilityProviderHostError("CONFIG_INVALID");
      }
      return output;
    } finally { release?.(); }
  }

  /** A required original binding is never replaced by a new/current registry. */
  async prepareAcceptedVideoRecovery(input: { snapshot: ProviderConfigSnapshot; request: VideoGenerationRequest; scope: ProviderInvocationScope }, signal: AbortSignal): Promise<AcceptedVideoRecovery> {
    this.#assertAvailable(); signal.throwIfAborted();
    const snapshot = verifyProviderConfigSnapshot(input.snapshot), request = videoGenerationRequestSchema.parse(input.request);
    const raw = await this.#dependencies.directMedia?.recover(request.task_id, snapshot, createHash("sha256").update(canonicalProviderJson(request)).digest("hex"));
    if (!raw) throw new UtilityProviderHostError("CONFIG_INVALID");
    const recovery = verifyDirectMediaTaskRecovery(raw), identity = recovery.identity;
    const expectedCallId=`provider_${createHash("sha256").update(canonicalProviderJson({task_id:request.task_id,capability:"video",correlation_id:request.correlation_id})).digest("hex").slice(0,48)}`;
    if(recovery.output_owner&&(recovery.output_owner.call_id!==expectedCallId||recovery.output_owner.provider_snapshot_digest!==createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex")))throw new UtilityProviderHostError("CONFIG_INVALID");
    const profile = snapshot.profiles.find(value => value.profile_id === request.selection.profile_id);
    const model = profile?.models.find(value => value.model_id === request.selection.model_id);
    const planRecovery = profile?.provider_id === "volcengine-agent-plan" && profile.adapter.id === "volcengine-agent-plan" &&
      recovery.protocol.operation === "ark-video" && recovery.protocol.protocol === "ark-agent-plan-video-v3-async";
    const waveSpeedRecovery = profile?.provider_id === "wavespeed" && profile.adapter.id === "wavespeed-avatar" &&
      profile.adapter.version === "1.0.0" && recovery.protocol.operation === "wavespeed-avatar" &&
      recovery.protocol.protocol === "wavespeed-avatar-v3-async" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(identity.external_task_ref);
    if (!profile || profile.endpoint.kind !== "https" || !model || request.selection.workflow_id || recovery.request_digest !== createHash("sha256").update(canonicalProviderJson(request)).digest("hex") || identity.task_id !== request.task_id || identity.snapshot_id !== snapshot.snapshot_id ||
      identity.profile_id !== request.selection.profile_id || identity.provider_id !== request.selection.provider_id || identity.model_id !== request.selection.model_id ||
      identity.model_version !== model.version || recovery.registry_snapshot.snapshot_id !== snapshot.snapshot_id || recovery.state === "detached" ||
      recovery.protocol.capability !== "video" || recovery.protocol.submission !== "async-task" ||
      (!planRecovery && !waveSpeedRecovery && !["token-plan-video", "dashscope-video"].includes(recovery.protocol.operation)) || recovery.operation !== undefined && recovery.operation !== recovery.protocol.operation ||
      canonicalProviderJson(recovery.profile.value) !== canonicalProviderJson(profile) || canonicalProviderJson(recovery.model.value) !== canonicalProviderJson(model)) {
      throw new UtilityProviderHostError("CONFIG_INVALID");
    }
    const originalHttp = createHttpTransport(this.#dependencies);
    const readOnlyHttp = {
      request: (value: Parameters<ProviderHttpTransport["request"]>[0], active: AbortSignal) => {
        const target = "target" in value ? new URL(value.target) : new URL(value.path, value.origin);
        const path = waveSpeedRecovery
          ? `/api/v3/predictions/${encodeURIComponent(identity.external_task_ref)}/result`
          : planRecovery ? `/api/plan/v3/contents/generations/tasks/${encodeURIComponent(identity.external_task_ref)}` : `/api/v1/tasks/${encodeURIComponent(identity.external_task_ref)}`;
        if (value.method !== "GET" || target.origin !== profile.endpoint.origin || target.pathname !== path || target.search || target.hash) {
          throw new UtilityProviderHostError("CONFIG_INVALID");
        }
        return originalHttp.request(value, active);
      },
      consumeStream: async () => { throw new UtilityProviderHostError("CONFIG_INVALID"); },
    } as unknown as ProviderHttpTransport;
    signal.throwIfAborted();
    const candidate = buildRegistry(snapshot, { ...this.#dependencies, createHttpTransport: () => readOnlyHttp }, Object.freeze([]), recovery, true);
    const lease = this.#trackLease(this.#manager.restore(candidate.registry, input.scope));
    let closed = false;
    const close = () => { if (!closed) { closed = true; lease.release(); } };
    return Object.freeze({ binding_digest: recovery.binding_digest, close,
      async execute(active: AbortSignal) {
        if (closed) throw new UtilityProviderHostError("CONFIG_INVALID");
        try { active.throwIfAborted(); return videoGenerationResultSchema.parse(await lease.resolveVideo(request.selection).generate(request, active)); }
        finally { close(); }
      },
    });
  }

  /** Called only by the original accounting owner after durable result settlement. */
  async acknowledgeDirectMediaResult(input: { snapshot: ProviderConfigSnapshot; request: unknown; output: unknown }): Promise<void> {
    this.#assertAvailable();
    const direct = this.#dependencies.directMedia;
    if (!direct?.acknowledge) return;
    const request = input.request as { task_id?: string };
    if (typeof request?.task_id !== "string") throw new UtilityProviderHostError("CONFIG_INVALID");
    const snapshot = verifyProviderConfigSnapshot(input.snapshot);
    const output = input.output as Record<string, unknown>;
    if (!output || typeof output !== "object" || !output.artifact || typeof output.artifact !== "object") return;
    const kind = (output.artifact as {kind?:unknown}).kind;
    if (kind !== "image" && kind !== "video") return;
    const materialized = directMediaMaterializedResultSchema.parse({
      artifact: output.artifact, task_id: output.task_id, width: output.width, height: output.height,
      mime_type: output.mime_type, kind,
      ...(output.reported_model_id === undefined ? {} : { reported_model_id: output.reported_model_id }),
      ...(kind === "video" ? { duration_seconds: output.duration_seconds, ...(output.last_frame === undefined ? {} : { last_frame: output.last_frame }) } : {}),
    });
    if (request.task_id !== materialized.task_id) throw new UtilityProviderHostError("CONFIG_INVALID");
    await direct.acknowledge({ snapshot, request_digest: createHash("sha256").update(canonicalProviderJson(input.request)).digest("hex"), output: materialized });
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

  #trackLease(original: ProviderRegistryLease): ProviderRegistryLease {
    const lease=this.#dependencies.verifyCredentialSnapshot?bindCredentialSnapshot(original,this.#dependencies.verifyCredentialSnapshot):original;
    const reservations = this.#dependencies.removalReservations;
    if (reservations === undefined) return lease;
    let releaseReference: (() => void) | undefined;
    try {
      releaseReference = reservations.trackSnapshot(lease.snapshot);
    } catch (error) {
      lease.release();
      throw error;
    }
    let released = false;
    return Object.freeze({
      ...lease,
      retain: () => {
        if (released) throw new UtilityProviderHostError("PROVIDER_UNAVAILABLE");
        return this.#trackLease(lease.retain());
      },
      release: () => {
        if (released) return;
        released = true;
        try {
          lease.release();
        } finally {
          releaseReference?.();
        }
      },
    });
  }
}

async function refreshCompleteRunningHubSourceSet(input: {
  readonly dependencies: UtilityProviderHostDependencies;
  readonly descriptors: ReadonlyMap<
    string,
    WorkflowCatalogEntry["descriptor"]
  >;
  readonly profile: SafeProviderProfileV4;
  readonly signal: AbortSignal;
  readonly workflows: NonNullable<
    UtilityProviderHostDependencies["workflows"]
  >;
}): Promise<readonly RunningHubWorkflowBundle[]> {
  const sources = input.workflows.catalog.runningHubSources;
  const mappings = new Array<RunningHubWorkflowBundle>(sources.length);
  const refresh = input.workflows.refreshRunningHubWorkflow ??
    refreshRunningHubWorkflow;
  const refreshController = new AbortController();
  const concurrency = Math.min(input.profile.limits.concurrency, 4);
  let completed = 0;
  let failure: { readonly reason: unknown } | undefined;
  let nextIndex = 0;

  const fail = (reason: unknown): void => {
    failure ??= { reason };
    if (!refreshController.signal.aborted) refreshController.abort(reason);
  };
  const abortRefresh = (): void => {
    fail(new UtilityProviderHostError("CANCELLED"));
  };
  input.signal.addEventListener("abort", abortRefresh, { once: true });
  try {
    if (input.signal.aborted) abortRefresh();
    const http = createHttpTransport(input.dependencies);
    const worker = async (): Promise<void> => {
      while (failure === undefined) {
        const index = nextIndex;
        if (index >= sources.length) return;
        nextIndex += 1;
        const source = sources[index]!;
        const descriptor = input.descriptors.get(source.workflow_id);
        if (descriptor === undefined) {
          fail(new TypeError("RunningHub workflow descriptor is missing"));
          return;
        }
        try {
          mappings[index] = await refresh(
            input.profile,
            source,
            descriptor,
            { http },
            refreshController.signal,
          );
          completed += 1;
        } catch (error) {
          fail(error);
        }
      }
    };
    await Promise.all(
      Array.from({ length: concurrency }, () => worker()),
    );
    if (failure !== undefined) throw failure.reason;
    if (completed !== sources.length) {
      throw new TypeError("RunningHub workflow refresh was incomplete");
    }
    return Object.freeze(mappings);
  } finally {
    input.signal.removeEventListener("abort", abortRefresh);
  }
}

function buildRegistry(
  snapshotValue: ProviderConfigSnapshot,
  dependencies: UtilityProviderHostDependencies,
  runningHubMappings: readonly RunningHubWorkflowBundle[] =
    dependencies.workflows?.catalog.runningHubMappings ?? Object.freeze([]),
  directRecovery?: DirectMediaTaskRecovery,
  recoveryLocalOnly = false,
  recoverableArkProfileId?: string,
): RegistryBundle {
  const snapshot = verifyProviderConfigSnapshot(snapshotValue);
  const concurrency = new ProviderConcurrencyRegistry(dependencies.clock);
  const http = createHttpTransport(dependencies);
  const connectionTests = new Map<string, ProviderConnectionCapability>();
  const modelCapabilityProbes = new Map<string, ReturnType<typeof createUtilityModelCapabilityProbe>>();
  const modelRefreshers = new Map<
    string,
    (signal: AbortSignal) => Promise<readonly import("@onepix/model-ports").ModelDescriptor[]>
  >();
  const voiceCatalogs = new Map<
    string,
    import("@onepix/provider-adapters").TtsVoiceCatalogSource
  >();
  const runningHubProviderDigests = new Set(snapshot.profiles.filter((profile) =>
    profile.provider_id === "runninghub" &&
    profile.adapter.id === "runninghub" &&
    profile.adapter.version === "1.0.0"
  ).map(runningHubProviderDigest));
  if (runningHubMappings.some((mapping) =>
    !runningHubProviderDigests.has(mapping.provider_digest)
  )) {
    throw new TypeError("RunningHub workflow mapping provider digest is stale");
  }
  const ordered = snapshot.profiles.map((profile) => {
    let registration: ProviderAdapterRegistration;
    const identity = `${profile.adapter.id}@${profile.adapter.version}`;
    if (isUtilityLlmTemplateIdentity(profile) || identity === "openai-compatible@1.0.0" || identity === "aliyun-token-plan@1.0.0" || identity === "volcengine-agent-plan@1.0.0") {
      modelCapabilityProbes.set(profile.profile_id, createUtilityModelCapabilityProbe(profile, snapshot, { clock: dependencies.clock, concurrency, http, snapshot_id: snapshot.snapshot_id }));
    }
    if (!profile.enabled && identity === "edge-speech@1.0.0") {
      registration = createDormantEdgeRegistration(profile);
    } else if (
      !profile.enabled &&
      (identity === "comfyui@1.0.0" || identity === "runninghub@1.0.0")
    ) {
      registration = createDormantProviderRegistration(profile);
    } else if (isUtilityLlmTemplateIdentity(profile)) {
      const input = {
        clock: dependencies.clock,
        concurrency,
        http,
        profile,
        ...(dependencies.textImageResources ? { resources: dependencies.textImageResources } : {}),
        snapshot,
      };
      registration = createUtilityLlmRegistration(input);
      const refresh = createUtilityLlmModelRefresher(input);
      if (refresh !== undefined) modelRefreshers.set(profile.profile_id, refresh);
      if (profile.enabled) {
        connectionTests.set(profile.profile_id, registration.connection);
      }
    } else if (isUtilityTtsTemplateIdentity(profile)) {
      const directSpeech = profile.enabled ? dependencies.directSpeech : undefined;
      registration = createUtilityTtsRegistration({
        clock: dependencies.clock,
        concurrency,
        ...(directSpeech === undefined ? {} : {
          finalizer: directSpeech.finalizer,
          http: directSpeech.http,
        }),
        profile,
        snapshot,
      });
      for (const model of profile.models) {
        const voiceCatalog = createUtilityTtsVoiceCatalogSource({
          clock: dependencies.clock,
          concurrency,
          ...(directSpeech === undefined ? {} : { http: directSpeech.http }),
          profile,
          snapshot,
        }, model);
        if (voiceCatalog !== undefined) {
          voiceCatalogs.set(voiceCatalogKey(profile.profile_id, model.model_id), voiceCatalog);
        }
      }
      if (profile.enabled) {
        connectionTests.set(profile.profile_id, registration.connection);
      }
    } else if (identity === "openai-compatible@1.0.0") {
      const openAi = createOpenAiCompatibleRegistration(profile, {
        clock: dependencies.clock,
        concurrency,
        http,
        ...(dependencies.textImageResources ? { resources: dependencies.textImageResources } : {}),
        snapshot_id: snapshot.snapshot_id,
      });
      connectionTests.set(profile.profile_id, openAi.connection);
      if (profile.provider_id === "openai-compatible") {
        const refresh = createUtilityLlmModelRefresher({
          clock: dependencies.clock,
          concurrency,
          http,
          profile,
          snapshot,
        });
        if (refresh !== undefined) modelRefreshers.set(profile.profile_id, refresh);
      }
      registration = openAi;
    } else if (identity === "edge-speech@1.0.0") {
      const speech = requiredSpeech(dependencies);
      const runtime = speech.createEdgeRuntime(profile);
      try {
        const edge = createEdgeSpeechRegistration(profile, {
          artifactWriter: speech.artifactWriter,
          connectionProbe: runtime.connectionProbe,
          network: runtime.network,
          probe: speech.probe,
          transport: runtime.transport,
        });
        registration = ownEdgeRuntime(edge, runtime);
      } catch (error) {
        runtime.dispose();
        throw error;
      }
      connectionTests.set(profile.profile_id, registration.connection);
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
          ...(profile.models.some(({ capabilities }) => capabilities.includes("speech"))
            ? { speechFinalizer: requiredSpeech(dependencies).workflowFinalizer }
            : {}),
          transport: runtime.transport,
        },
      );
      connectionTests.set(profile.profile_id, registration.connection);
    } else if (identity === "runninghub@1.0.0") {
      const workflows = requiredWorkflows(dependencies);
      const providerDigest = runningHubProviderDigest(profile);
      const mappings = runningHubMappings.filter(
        (mapping) => mapping.provider_digest === providerDigest,
      );
      const workflowIds = new Set(
        mappings.map((mapping) => mapping.descriptor.workflow_id),
      );
      registration = createRunningHubRegistration(
        profile,
        mappings,
        runningHubSourcesForMappings(
          workflows.catalog.runningHubSources.filter(
            (source) => workflowIds.has(source.workflow_id),
          ),
          mappings,
        ),
        {
          bindings: workflows.bindings,
          clock: dependencies.clock,
          async connectionProbe(signal: AbortSignal): Promise<void> {
            const probe = runningHubConnectionProbe(workflows.catalog);
            await (workflows.refreshRunningHubWorkflow ?? refreshRunningHubWorkflow)(
              profile,
              probe.source,
              probe.descriptor,
              { http: oneShotRunningHubConnectionHttp(http) },
              signal,
            );
          },
          materializer: workflows.runningHubMaterializer,
          resources: workflows.resources,
        },
      );
      connectionTests.set(profile.profile_id, registration.connection);
    } else if (isDirectMediaAdapter(profile.adapter.id, profile.adapter.version)) {
      const directMedia = dependencies.directMedia;
      if (directMedia === undefined) {
        throw new TypeError("Direct media provider composition is unavailable");
      }
      const tokenPlan = identity === "aliyun-token-plan@1.0.0";
      const arkPlan = identity === "volcengine-agent-plan@1.0.0";
      const dashScopeSpeech = tokenPlan || identity === "dashscope-media@1.0.0";
      const speechModels = (dashScopeSpeech || arkPlan) && profile.enabled
        ? profile.models.filter(({ capabilities, model_id, verified }) =>
            verified && capabilities.includes("speech") &&
            isProviderModelAvailableForScope(profile, model_id, "direct")
          )
        : [];
      const speechEnabled = speechModels.length > 0;
      const directSpeechDependencies = speechEnabled
        ? dependencies.directSpeech
        : undefined;
      const directSpeech = directSpeechDependencies === undefined
        ? undefined
        : {
            finalizer: directSpeechDependencies.finalizer,
            http: directSpeechDependencies.http,
            ...(!dashScopeSpeech || directSpeechDependencies.createRetriever === undefined
              ? {}
              : {
                  retriever: directSpeechDependencies.createRetriever(profile),
                }),
          };
      if (speechEnabled && directSpeech === undefined) {
        throw new TypeError("Direct media speech dependencies are unavailable");
      }
      registration = directMedia.createRegistration({
        concurrency,
        http,
        profile,
        ...(directRecovery === undefined ? {} : { recovery: directRecovery }),
        ...(recoveryLocalOnly ? { recovery_cancel_mode: "local-only" as const } : {}),
        ...(arkPlan && profile.profile_id === recoverableArkProfileId ? { recoverable_fresh_submission: true as const } : {}),
        snapshot,
        ...(directSpeech === undefined ? {} : { speech: directSpeech }),
      });
      if (tokenPlan) {
        const catalog = new TokenPlanModelCatalogClient(profile, {
          clock: dependencies.clock,
          concurrency,
          http,
          snapshot_id: snapshot.snapshot_id,
        });
        modelRefreshers.set(
          profile.profile_id,
          (signal) => catalog.refreshModels(signal),
        );
      }
      if (identity === "openai-image@1.0.0") {
        modelRefreshers.set(profile.profile_id, createOpenAiImageModelCatalogRefresher(profile, {
          clock: dependencies.clock,
          concurrency,
          http,
          snapshot_id: snapshot.snapshot_id,
        }));
      }
      if (arkPlan) {
        const catalog = new ArkAgentPlanModelCatalogClient(profile, {
          clock: dependencies.clock,
          concurrency,
          http,
          snapshot_id: snapshot.snapshot_id,
        });
        modelRefreshers.set(profile.profile_id, signal => catalog.refreshModels(signal));
      }
      if (directSpeech !== undefined) {
        for (const speechModel of speechModels) {
          const voiceCatalog = arkPlan ? createArkAgentPlanSpeechVoiceCatalogSource(profile, speechModel) : createUtilityTtsVoiceCatalogSource({
            clock: dependencies.clock,
            concurrency,
            http: directSpeech.http,
            profile,
            snapshot,
          }, speechModel);
          if (voiceCatalog === undefined) {
            throw new TypeError("Direct media voice catalog is unavailable");
          }
          voiceCatalogs.set(
            voiceCatalogKey(profile.profile_id, speechModel.model_id),
            voiceCatalog,
          );
        }
      }
      connectionTests.set(profile.profile_id, registration.connection);
    } else {
      throw new TypeError("Provider adapter is unsupported");
    }
    return registration;
  });
  const registry = new ImmutableProviderRegistrySnapshot({
    concurrency,
    http,
    invocation_scopes_by_profile: Object.freeze(Object.fromEntries(
      snapshot.profiles.map((profile) => [
        profile.profile_id,
        providerTemplateById(profile.template_id).invocation_scopes,
      ]),
    )),
    registrations: ordered,
    snapshot,
  });
  return Object.freeze({ connectionTests, modelCapabilityProbes, modelRefreshers, registry, voiceCatalogs });
}

function voiceCatalogKey(profileId: string, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}

function requiredSpeech(
  dependencies: UtilityProviderHostDependencies,
): NonNullable<UtilityProviderHostDependencies["speech"]> {
  if (dependencies.speech === undefined) {
    throw new TypeError("Provider Speech dependencies are unavailable");
  }
  return dependencies.speech;
}

function ownEdgeRuntime(
  registration: ProviderAdapterRegistration,
  runtime: UtilityEdgeSpeechRuntime,
): ProviderAdapterRegistration {
  let disposed = false;
  return Object.freeze({
    ...registration,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        registration.dispose();
      } finally {
        runtime.dispose();
      }
    },
  });
}

function isDirectMediaAdapter(id: string, version: string): boolean {
  if (version !== "1.0.0") return false;
  return id === "dashscope-media" ||
    id === "volcengine-agent-plan" ||
    id === "aliyun-token-plan" ||
    id === "openai-image" ||
    id === "volcengine-ark-media" ||
    id === "wavespeed-avatar" ||
    id === "kling-video";
}

function oneShotRunningHubConnectionHttp(
  http: ProviderHttpTransport,
): RunningHubHttpTransportPort {
  let requested = false;
  const connectionHttp: RunningHubHttpTransportPort = {
    request(input, signal) {
      if (requested) {
        throw new TypeError("RunningHub connection test attempted multiple requests");
      }
      requested = true;
      return http.request({ ...input, redirectPolicy: "reject" }, signal);
    },
  };
  return Object.freeze(connectionHttp);
}

function createDormantEdgeRegistration(
  profile: SafeProviderProfileV4,
): ProviderAdapterRegistration {
  return createEdgeSpeechRegistration(profile, {
    artifactWriter: {
      async write(): Promise<never> {
        throw new TypeError("Dormant Edge Speech artifact writer is unavailable");
      },
    },
    connectionProbe: async (): Promise<never> => {
      throw new TypeError("Dormant Edge Speech connection probe is unavailable");
    },
    network: { probe: async () => false },
    probe: async (): Promise<never> => {
      throw new TypeError("Dormant Edge Speech media probe is unavailable");
    },
    transport: {
      async synthesize(): Promise<never> {
        throw new TypeError("Dormant Edge Speech transport is unavailable");
      },
    },
  });
}

function createDormantProviderRegistration(
  profile: SafeProviderProfileV4,
): ProviderAdapterRegistration {
  const capabilities = Object.freeze(Array.from(new Set(
    profile.models.flatMap((model) => model.capabilities),
  )).sort());
  if (capabilities.some((capability) => capability !== "speech" && capability !== "workflow")) {
    throw new TypeError("Dormant workflow provider capabilities are invalid");
  }
  const transportKinds = profile.endpoint.kind === "comfyui-local"
    ? ["local-http", "websocket"] as const
    : ["https"] as const;
  return Object.freeze({
    connection: Object.freeze({
      mode: "remote-safe" as const,
      probe(): Promise<void> {
        return Promise.reject(new TypeError("Dormant provider connection probe is unavailable"));
      },
    }),
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities,
      config_schema_version: 1 as const,
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(transportKinds),
    }),
    ...(capabilities.includes("speech") ? {
      createSpeech() {
        throw new TypeError("Dormant Speech provider is unavailable");
      },
    } : {}),
    dispose() {},
    models: profile.models,
    profile_id: profile.profile_id,
  });
}


function runningHubConnectionProbe(
  catalog: import("./workflow-catalog.js").UtilityWorkflowCatalog,
): {
  readonly descriptor: WorkflowCatalogEntry["descriptor"];
  readonly source: CompiledRunningHubWorkflowSource;
} {
  const candidates = catalog.runningHubSources.map((source) => ({
    descriptor: catalog.entries.find((entry) =>
      entry.availability === "mapping-required" &&
      entry.descriptor.adapter.id === "runninghub" &&
      entry.descriptor.workflow_id === source.workflow_id
    )?.descriptor,
    source,
  })).filter((candidate): candidate is {
    readonly descriptor: WorkflowCatalogEntry["descriptor"];
    readonly source: CompiledRunningHubWorkflowSource;
  } => candidate.descriptor !== undefined).sort((left, right) =>
    left.source.workflow_id.localeCompare(right.source.workflow_id, "en")
  );
  const selected = candidates[0];
  if (selected === undefined) {
    throw new TypeError("RunningHub connection test source is unavailable");
  }
  return Object.freeze(selected);
}

function mergeRunningHubMappings(
  current: readonly RunningHubWorkflowBundle[],
  recovered: readonly RunningHubWorkflowBundle[],
): readonly RunningHubWorkflowBundle[] {
  const mappings = new Map(
    current.map((mapping) => [runningHubMappingIdentity(mapping), mapping]),
  );
  for (const mapping of recovered) {
    mappings.set(runningHubMappingIdentity(mapping), mapping);
  }
  return Object.freeze([...mappings.values()].sort((left, right) =>
    runningHubMappingIdentity(left).localeCompare(runningHubMappingIdentity(right))
  ));
}

function compatibleRunningHubMappings(
  snapshot: ProviderConfigSnapshot,
  current: readonly RunningHubWorkflowBundle[],
): readonly RunningHubWorkflowBundle[] {
  const providerDigests = new Set(snapshot.profiles.filter(({ adapter, provider_id }) =>
    adapter.id === "runninghub" &&
    adapter.version === "1.0.0" &&
    provider_id === "runninghub"
  ).map(runningHubProviderDigest));
  return Object.freeze(current.filter((mapping) =>
    providerDigests.has(mapping.provider_digest)
  ));
}

function runningHubMappingIdentity(mapping: RunningHubWorkflowBundle): string {
  return JSON.stringify([
    mapping.provider_digest,
    mapping.descriptor.workflow_id,
  ]);
}

function runningHubSourcesForMappings(
  current: readonly CompiledRunningHubWorkflowSource[],
  mappings: readonly RunningHubWorkflowBundle[],
): readonly CompiledRunningHubWorkflowSource[] {
  return Object.freeze(mappings.map((mapping) => {
    const source = current.find((candidate) =>
      candidate.workflow_id === mapping.descriptor.workflow_id &&
      candidate.source_sha256 === mapping.source_sha256 &&
      runningHubSourceWorkflowDigest(candidate) === mapping.source_workflow_digest
    );
    if (source !== undefined) return source;
    const recovered = Object.freeze({
      kind: "runninghub-source" as const,
      source: Object.freeze({
        source: "runninghub" as const,
        workflow_id: mapping.remote_workflow_ref,
      }),
      source_sha256: mapping.source_sha256,
      workflow_id: mapping.descriptor.workflow_id,
    });
    if (runningHubSourceWorkflowDigest(recovered) !== mapping.source_workflow_digest) {
      throw new TypeError("RunningHub workflow recovery mapping is invalid");
    }
    return recovered;
  }));
}

function createHttpTransport(
  dependencies: UtilityProviderHostDependencies,
): ProviderHttpTransport {
  return dependencies.createHttpTransport?.() ?? new ProviderHttpTransport({
    credentialResolver: dependencies.credentialResolver,
    endpointPolicy: new ProviderEndpointPolicy({
      lookup: async (hostname) => {
        const answers = await resolveHostname(hostname, {
          all: true,
          verbatim: true,
        });
        return answers.map(({ address, family }) => {
          if (family !== 4 && family !== 6) {
            throw new TypeError("Provider lookup returned an invalid family");
          }
          return { address, family };
        });
      },
    }),
  });
}

function availabilitySummary(
  entries: readonly WorkflowCatalogEntry[],
  mappings: readonly RunningHubWorkflowBundle[],
): WorkflowAvailabilitySummary {
  const runningHubEntries = entries.filter(
    (entry) => entry.descriptor.adapter.id === "runninghub",
  );
  const staticReady = runningHubEntries.filter(
    (entry) => entry.availability === "ready",
  ).length;
  const unsupportedOutput = runningHubEntries.filter(
    (entry) => entry.availability === "unsupported-output",
  ).length;
  const ready = staticReady + mappings.length;
  const total = runningHubEntries.length;
  const mappingRequired = total - ready - unsupportedOutput;
  if (mappingRequired < 0) {
    throw new TypeError("RunningHub workflow availability is invalid");
  }
  return Object.freeze({
    mapping_required: mappingRequired,
    ready,
    total,
    unsupported_output: unsupportedOutput,
  });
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
    agent_defaults: {},
    schema_version: 6,
  });
}

function workflowIdentity(
  descriptor: WorkflowCatalogEntry["descriptor"],
): string {
  return JSON.stringify([
    descriptor.provider_id,
    descriptor.model_id,
    descriptor.workflow_id,
  ]);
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
