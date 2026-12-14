import { textOutputTokenAllowance } from "@onepix/model-ports";
import type { TextExecutionConfigV1 } from "@onepix/model-ports";
import type {
  PreparedProviderRegistry,
  PreparedProviderWorkflowRefresh,
  ProviderActivationResult,
  ProviderModelCatalogRefresh,
  ProviderModelCapabilityProbeResultV1,
  ProviderVoiceCatalogResult,
  WorkflowAvailabilitySummary,
} from "@onepix/contracts";
import {

  voiceCatalogSchema,
  type CredentialRef,
  type ModelCapabilityObservationV1,
  type ProviderConfigSnapshot,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type VoiceCatalog,
} from "@onepix/model-ports";
import { canonicalProviderJson, modelCapabilityFingerprint } from "@onepix/provider-adapters";

import type {
  PersistentProviderSettingsServiceContract,
  PreparedProviderSettingsUpdate,
} from "./provider-settings-service.js";
import { ProviderSettingsServiceError } from
  "./provider-settings-service.js";
import {
  applyModelCapabilityObservation,
  mergeModelCapabilityEvidence,
  updateAgentDefaults,
} from "./provider-settings-service.js";
import {
  ProviderProfileMutationError,
  type ProviderAgentDefaultSetCommand,
  type ProviderAgentDefaultSetResult,
  type ProviderDefaultSetCommand,
  type ProviderDefaultSetResult,
  type ProviderGlobalModelSettings,
  type ProviderProfileCreateCommand,
  type ProviderProfileMutationResult,
  type ProviderProfileRemoveCommand,
  type ProviderProfileRemovedResult,
  type ProviderProfileUpdateCommand,
} from "./provider-profile-mutations.js";
import type { ProviderVoiceCatalogRecord } from
  "./provider-voice-catalog-store.js";

interface ProviderConfigurationUtility {
  activeSnapshotId(): ProviderSnapshotId | null;
  activatePrepared(preparedId: string): Promise<ProviderActivationResult>;
  discardPrepared(preparedId: string): Promise<void>;
  prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry>;
  prepareWorkflowRefresh(
    profileId: ProviderProfileId,
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderWorkflowRefresh>;
  probeModelCapabilities?(
    profileId: ProviderProfileId,
    modelId: string,
    signal: AbortSignal,
    executionConfig?: TextExecutionConfigV1,
    verifyVision?: boolean,
    reuseVerified?: boolean,
  ): Promise<ProviderModelCapabilityProbeResultV1>;
  refreshModels?(
    profileId: ProviderProfileId,
  ): Promise<ProviderModelCatalogRefresh>;
  listVoices?(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult>;
  refreshVoices?(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult>;
  restartAndApply(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
}

interface ProviderCredentialGarbageCollector {
  removeUnreferenced(
    reference: CredentialRef,
    liveReferences: readonly CredentialRef[],
  ): Promise<boolean>;
}

export interface ProviderConfigurationCoordinatorDependencies {
  readonly credentials?: ProviderCredentialGarbageCollector;
  readonly initialSnapshotId: ProviderSnapshotId;
  readonly settings: PersistentProviderSettingsServiceContract;
  readonly utility: ProviderConfigurationUtility;
  readonly voiceCatalogs?: {
    load(profileId: ProviderProfileId, modelId: string): Promise<ProviderVoiceCatalogRecord | undefined>;
    markStale(profileId: ProviderProfileId, modelId: string): Promise<ProviderVoiceCatalogRecord | undefined>;
    save(value: unknown): Promise<ProviderVoiceCatalogRecord>;
  };
}

export class ProviderConfigurationCoordinator {
  readonly #credentials: ProviderCredentialGarbageCollector | undefined;
  readonly #settings: PersistentProviderSettingsServiceContract;
  readonly #utility: ProviderConfigurationUtility;
  readonly #voiceCatalogs: ProviderConfigurationCoordinatorDependencies["voiceCatalogs"];
  #lane: Promise<void> = Promise.resolve();
  #readySnapshotId: ProviderSnapshotId | null;

  constructor(dependencies: ProviderConfigurationCoordinatorDependencies) {
    this.#credentials = dependencies.credentials;
    this.#settings = dependencies.settings;
    this.#utility = dependencies.utility;
    this.#voiceCatalogs = dependencies.voiceCatalogs;
    this.#readySnapshotId = dependencies.initialSnapshotId;
  }

  apply(draft: ProviderProfileDraft): Promise<SafeProviderProfileV4> {
    const result = this.#lane.then(() => this.#performApply(draft));
    this.#lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  attachCredential(
    profileId: ProviderProfileId,
    credentialRef: CredentialRef,
    purpose?: "model-catalog",
  ): Promise<void> {
    return this.#enqueue(async () => {
      await this.#performMutation(
        () => this.#settings.prepareAttachCredential?.(
          profileId,
          credentialRef,
          purpose,
        ) ?? Promise.reject(new ProviderProfileMutationError(
          "PROVIDER_CONFIGURATION_FAILED",
        )),
        "PROVIDER_CONFIGURATION_FAILED",
      );
    });
  }

  create(
    command: ProviderProfileCreateCommand,
  ): Promise<ProviderProfileMutationResult> {
    return this.#enqueue(async () => {
      const prepared = await this.#performMutation(
        () => this.#settings.prepareCreate?.(command) ??
          Promise.reject(new ProviderProfileMutationError(
            "PROVIDER_CONFIGURATION_FAILED",
          )),
        "PROVIDER_CONFIGURATION_FAILED",
      );
      return profileMutationResult(prepared.profile);
    });
  }

  update(
    command: ProviderProfileUpdateCommand,
  ): Promise<ProviderProfileMutationResult> {
    return this.#enqueue(async () => {
      const prepared = await this.#performMutation(
        () => this.#settings.prepareUpdate?.(command) ??
          Promise.reject(new ProviderProfileMutationError(
            "PROVIDER_CONFIGURATION_FAILED",
          )),
        "PROVIDER_CONFIGURATION_FAILED",
        command.model_ids === undefined ? undefined : this.#settings.current(),
      );
      return profileMutationResult(prepared.profile);
    });
  }

  setDefault(
    command: ProviderDefaultSetCommand,
  ): Promise<ProviderDefaultSetResult> {
    return this.#enqueue(async () => {
      const prepared = await this.#performMutation(
        () => this.#settings.prepareSetDefault?.(command) ??
          Promise.reject(new ProviderProfileMutationError(
            "PROVIDER_DEFAULT_INVALID",
          )),
        "PROVIDER_DEFAULT_INVALID",
      );
      return Object.freeze({
        ...command,
        provider_id: prepared.profile.provider_id,
      });
    });
  }

  setAgentDefault(
    command: ProviderAgentDefaultSetCommand,
  ): Promise<ProviderAgentDefaultSetResult> {
    return this.#enqueue(async () => {
      const prepared = await this.#performMutation(
        () => this.#settings.prepareSetAgentDefault?.(command) ??
          Promise.reject(new ProviderProfileMutationError(
            "PROVIDER_AGENT_DEFAULT_INVALID",
          )),
        "PROVIDER_AGENT_DEFAULT_INVALID",
      );
      return Object.freeze({
        ...command,
        provider_id: prepared.profile.provider_id,
      });
    });
  }

  setGlobalModelSettings(
    command: ProviderGlobalModelSettings,
  ): Promise<ProviderGlobalModelSettings> {
    return this.#enqueue(async () => {
      const previousSnapshot = this.#settings.current();
      const prepared = await this.#performMutation(
        () => this.#settings.prepareSetGlobalModelSettings?.(command) ??
          Promise.reject(new ProviderProfileMutationError(
            "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
          )),
        "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
        undefined,
        undefined,
        { rollbackSnapshot: previousSnapshot },
      );
      return Object.freeze({
        agent_defaults: prepared.snapshot.agent_defaults,
        defaults: prepared.snapshot.defaults,
      });
    });
  }

  remove(
    command: ProviderProfileRemoveCommand,
  ): Promise<ProviderProfileRemovedResult> {
    return this.#enqueue(async () => {
      const oldSnapshot = this.#settings.current();
      const profile = oldSnapshot.profiles.find(
        ({ profile_id }) => profile_id === command.profile_id,
      );
      if (profile === undefined) {
        throw new ProviderProfileMutationError("PROVIDER_PROFILE_NOT_FOUND");
      }
      await this.#performMutation(
        () => this.#settings.prepareRemove?.(command) ??
          Promise.reject(new ProviderProfileMutationError("PROVIDER_CONFIGURATION_FAILED")),
        "PROVIDER_CONFIGURATION_FAILED",
        oldSnapshot,
      );
      // Keep cleanup serialized with provider writes, without delaying the removal result.
      const credentials = this.#credentials;
      const removedReferences = [profile.credential_ref, profile.model_catalog_credential_ref];
      if (credentials !== undefined && removedReferences.some((reference) => reference !== undefined)) {
        void this.#enqueue(async () => {
          const liveReferences = this.#settings.current().profiles.flatMap(
            ({ credential_ref, model_catalog_credential_ref }) => [credential_ref, model_catalog_credential_ref]
              .filter((reference): reference is CredentialRef => reference !== undefined),
          );
          for (const reference of removedReferences) {
            if (reference !== undefined) {
              await credentials.removeUnreferenced(reference, liveReferences).catch(() => false);
            }
          }
        }).catch(() => undefined);
      }
      return Object.freeze({ profile_id: profile.profile_id });
    });
  }

  refreshWorkflows(profileId: ProviderProfileId): Promise<{
    readonly profile_id: ProviderProfileId;
    readonly workflow_availability: WorkflowAvailabilitySummary;
  }> {
    const result = this.#lane.then(() => this.#performRefresh(profileId));
    this.#lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  probeModelCapabilities(
    profileId: ProviderProfileId,
    modelId: string,
    signal: AbortSignal,
    reuseVerified = false,
    executionConfig?: TextExecutionConfigV1,
    verifyVision = false,
  ): Promise<ProviderModelCapabilityProbeResultV1> {
    return this.#enqueue(async () => {
      signal.throwIfAborted();
      const current = this.#settings.current();
      const profile = current.profiles.find((entry) => entry.profile_id === profileId);
      const model = profile?.models.find((entry) => entry.model_id === modelId);
      if (this.#readySnapshotId !== current.snapshot_id ||
          this.#utility.activeSnapshotId() !== current.snapshot_id ||
          profile === undefined || model === undefined || !profile.enabled) {
        throw providerConfigurationFailure();
      }
      if (executionConfig !== undefined) executionConfig = { ...executionConfig, max_output_tokens: textOutputTokenAllowance(executionConfig.max_output_tokens ?? 32768, model.context_window_tokens) };
      const fingerprint = modelCapabilityFingerprint(profile, model, executionConfig);
      const visionFingerprint = verifyVision ? modelCapabilityFingerprint(profile, model) : undefined;
      const reusableObservation = model.capability_observations?.find(entry => entry.feature === "json_object" && entry.state !== "unknown" && entry.execution_fingerprint === fingerprint);
      const reusableVision = verifyVision && reuseVerified ? model.capability_observations?.find(entry =>
        entry.feature === "vision" && entry.state !== "unknown" && entry.execution_fingerprint === visionFingerprint) : undefined;
      if (reuseVerified && reusableObservation !== undefined && (!verifyVision || reusableVision !== undefined)) {
        return Object.freeze({ schema_version: 1, profile_id: profileId, model_id: modelId,
          snapshot_id: current.snapshot_id, observation: reusableObservation,
          ...(reusableVision === undefined ? {} : { vision_observation: reusableVision }) });
      }
      const probeVision = verifyVision && reusableVision === undefined;
      const probeOptions = !probeVision ? [] as const : reuseVerified && reusableObservation ? [true, true] as const : [true] as const;
      const result = await (this.#utility.probeModelCapabilities?.(profileId, modelId, signal, executionConfig, ...probeOptions)
        ?? Promise.reject(providerConfigurationFailure()));
      signal.throwIfAborted();
      const vision = result.vision_observation;
      if (result.schema_version !== 1 || result.profile_id !== profileId ||
          result.model_id !== modelId || result.snapshot_id !== current.snapshot_id ||
          result.observation.source !== "probe" || result.observation.feature !== "json_object" ||
          result.observation.execution_fingerprint !== fingerprint ||
          (vision !== undefined && (!probeVision || vision.feature !== "vision" || vision.source !== "probe" ||
            vision.execution_config !== undefined || vision.execution_fingerprint !== visionFingerprint)) ||
          this.#settings.current().snapshot_id !== current.snapshot_id ||
          this.#utility.activeSnapshotId() !== current.snapshot_id) {
        throw providerConfigurationFailure();
      }
      const response = reusableVision === undefined ? result : { ...result, vision_observation: reusableVision };
      const reusedPlanning = reuseVerified && reusableObservation !== undefined &&
        canonicalProviderJson(reusableObservation) === canonicalProviderJson(result.observation);
      const observations = [reusedPlanning ? undefined : result.observation, vision].filter(
        (value): value is ModelCapabilityObservationV1 => value !== undefined && value.state !== "unknown",
      );
      const [first, second] = observations;
      if (!first) return response;
      const expected = observations.reduce((currentProfile, observation) => applyModelCapabilityObservation(currentProfile, modelId, observation), profile);
      await this.#performMutation(
        () => this.#settings.prepareModelCapability?.(profileId, modelId, first, second)
          ?? Promise.reject(providerConfigurationFailure()),
        "PROVIDER_CONFIGURATION_FAILED",
        undefined,
        (candidate) => {
          const expectedBody = {
            agent_defaults: current.agent_defaults,
            defaults: reconciledDefaults(current, profileId, expected.models),
            profiles: current.profiles.map((entry) => entry.profile_id === profileId ? expected : entry),
            revision: current.revision + 1,
            schema_version: current.schema_version,
          };
          const { snapshot_id: _id, ...body } = candidate.snapshot;
          if (canonicalProviderJson(candidate.profile) !== canonicalProviderJson(expected) ||
              canonicalProviderJson(body) !== canonicalProviderJson(expectedBody)) {
            throw providerConfigurationFailure();
          }
        },
        { rollbackSnapshot: current },
        signal,
      );
      return response;
    });
  }

  refreshModels(profileId: ProviderProfileId): Promise<ProviderModelCatalogRefresh> {
    return this.#enqueue(async () => {
      const current = this.#settings.current();
      if (
        this.#readySnapshotId !== current.snapshot_id ||
        this.#utility.activeSnapshotId() !== current.snapshot_id
      ) {
        throw providerConfigurationFailure();
      }
      const profile = current.profiles.find(
        (candidate) => candidate.profile_id === profileId,
      );
      if (profile === undefined) throw providerConfigurationFailure();
      let refreshed: ProviderModelCatalogRefresh;
      try {
        refreshed = await (this.#utility.refreshModels?.(profileId) ??
          Promise.reject(providerConfigurationFailure()));
      } catch {
        throw providerConfigurationFailure();
      }
      if (
        refreshed.profile_id !== profileId ||
        refreshed.stale !== false ||
        this.#settings.current().snapshot_id !== current.snapshot_id
      ) {
        throw providerConfigurationFailure();
      }
      const prepared = await this.#performMutation(
        () => this.#settings.prepareModelRefresh?.(
            profileId,
            refreshed.models,
          ) ?? Promise.reject(providerConfigurationFailure()),
        "PROVIDER_CONFIGURATION_FAILED",
        current,
        (candidate) => {
          if (!isExactModelRefreshCandidate(current, profile, refreshed, candidate)) {
            throw providerConfigurationFailure();
          }
        },
      );
      return Object.freeze({
        models: prepared.profile.models,
        profile_id: profileId,
        stale: false as const,
      });
    });
  }

  listVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult> {
    return this.#enqueue(async () => {
      const current = this.#assertVoiceCatalogAuthority(profileId, modelId);
      const store = this.#voiceCatalogs;
      if (store === undefined) throw providerConfigurationFailure();
      const retained = await store.load(profileId, modelId).catch(() => {
        throw providerConfigurationFailure();
      });
      if (retained !== undefined) {
        this.#assertVoiceCatalogResult(
          current,
          profileId,
          modelId,
          retained,
          false,
          true,
        );
        return retained;
      }
      let listed: ProviderVoiceCatalogResult;
      try {
        listed = await (this.#utility.listVoices?.(profileId, modelId) ??
          Promise.reject(providerConfigurationFailure()));
      } catch {
        throw providerConfigurationFailure();
      }
      this.#assertVoiceCatalogResult(current, profileId, modelId, listed, true);
      if (listed.catalog === null) return Object.freeze({
        catalog: null,
        custom_voice_id_allowed: listed.custom_voice_id_allowed,
      });
      try {
        return await store.save(listed);
      } catch {
        throw providerConfigurationFailure();
      }
    });
  }

  refreshVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult> {
    return this.#enqueue(async () => {
      const current = this.#assertVoiceCatalogAuthority(profileId, modelId);
      const store = this.#voiceCatalogs;
      if (store === undefined) throw providerConfigurationFailure();
      const retained = await store.load(profileId, modelId).catch(() => {
        throw providerConfigurationFailure();
      });
      try {
        const refreshed = await (this.#utility.refreshVoices?.(profileId, modelId) ??
          Promise.reject(providerConfigurationFailure()));
        this.#assertVoiceCatalogResult(
          current,
          profileId,
          modelId,
          refreshed,
          false,
        );
        const catalog = voiceCatalogSchema.parse({
          ...refreshed.catalog,
          revision: (retained?.catalog.revision ?? 0) + 1,
          stale: false,
        });
        return await store.save({
          catalog,
          custom_voice_id_allowed: refreshed.custom_voice_id_allowed,
        });
      } catch {
        await store.markStale(profileId, modelId).catch(() => undefined);
        throw providerConfigurationFailure();
      }
    });
  }

  #assertVoiceCatalogAuthority(
    profileId: ProviderProfileId,
    modelId: string,
  ): ProviderConfigSnapshot {
    const current = this.#settings.current();
    if (
      this.#readySnapshotId !== current.snapshot_id ||
      this.#utility.activeSnapshotId() !== current.snapshot_id
    ) {
      throw providerConfigurationFailure();
    }
    const profile = current.profiles.find((candidate) =>
      candidate.profile_id === profileId
    );
    const model = profile?.models.find((candidate) => candidate.model_id === modelId);
    if (
      profile === undefined ||
      model === undefined ||
      !profile.enabled ||
      !model.verified ||
      !model.capabilities.includes("speech") ||
      model.provider_id !== profile.provider_id
    ) {
      throw providerConfigurationFailure();
    }
    return current;
  }

  #assertVoiceCatalogResult(
    expectedSnapshot: ProviderConfigSnapshot,
    profileId: ProviderProfileId,
    modelId: string,
    result: ProviderVoiceCatalogResult,
    nullable: boolean,
    staleAllowed = false,
  ): void {
    const profile = expectedSnapshot.profiles.find(({ profile_id }) =>
      profile_id === profileId
    );
    const catalog: VoiceCatalog | null = result.catalog;
    if (
      this.#settings.current().snapshot_id !== expectedSnapshot.snapshot_id ||
      profile === undefined ||
      (!nullable && catalog === null) ||
      (catalog !== null && (
        catalog.profile_id !== profileId ||
        catalog.provider_id !== profile.provider_id ||
        catalog.model_id !== modelId ||
        (!staleAllowed && catalog.stale)
      ))
    ) {
      throw providerConfigurationFailure();
    }
  }

  isReady(snapshotId: ProviderSnapshotId): boolean {
    return this.#readySnapshotId === snapshotId;
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#lane.then(operation);
    this.#lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #performMutation(
    prepare: () => Promise<PreparedProviderSettingsUpdate>,
    failureCode: string,
    liveRollbackSnapshot?: ProviderConfigSnapshot,
    validate?: (candidate: PreparedProviderSettingsUpdate) => void,
    recovery?: {
      readonly rollbackSnapshot: ProviderConfigSnapshot;
    },
    signal?: AbortSignal,
  ): Promise<PreparedProviderSettingsUpdate> {
    let settingsCandidate: PreparedProviderSettingsUpdate | undefined;
    let utilityCandidate: PreparedProviderRegistry | undefined;
    let persisted = false;
    try {
      signal?.throwIfAborted();
      settingsCandidate = await prepare();
      signal?.throwIfAborted();
      validate?.(settingsCandidate);
      utilityCandidate = await this.#utility.prepareSnapshot(
        settingsCandidate.snapshot,
      );
      signal?.throwIfAborted();
      if (
        utilityCandidate.snapshot_id !== settingsCandidate.snapshot.snapshot_id
      ) {
        throw new ProviderProfileMutationError(failureCode);
      }
      await this.#settings.commitPrepared(
        settingsCandidate.prepared_settings_id,
      );
      persisted = true;
      signal?.throwIfAborted();
      const active = await this.#utility.activatePrepared(utilityCandidate.prepared_id);
      signal?.throwIfAborted();
      this.#assertMatching(settingsCandidate.snapshot.snapshot_id, active);
      this.#readySnapshotId = active.snapshot_id;
      return settingsCandidate;
    } catch (error) {
      if (settingsCandidate !== undefined) {
        if (!persisted) {
          await this.#discardBeforePersistence(settingsCandidate, utilityCandidate);
        } else if (liveRollbackSnapshot !== undefined) {
          await this.#restoreSnapshotWithoutRestart(liveRollbackSnapshot);
        } else if (recovery !== undefined) {
          await this.#rollbackPersistedSnapshot(recovery.rollbackSnapshot);
        } else {
          await this.#recoverPersistedSnapshot();
        }
      }
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderProfileMutationError(failureCode);
    }
  }

  async #performApply(
    draft: ProviderProfileDraft,
  ): Promise<SafeProviderProfileV4> {
    let settingsCandidate: PreparedProviderSettingsUpdate | undefined;
    let utilityCandidate: PreparedProviderRegistry | undefined;
    let persisted = false;
    try {
      settingsCandidate = await this.#settings.prepareUpsert(draft);
      utilityCandidate = await this.#utility.prepareSnapshot(
        settingsCandidate.snapshot,
      );
      if (
        utilityCandidate.snapshot_id !== settingsCandidate.snapshot.snapshot_id
      ) {
        throw providerConfigurationFailure();
      }
      await this.#settings.commitPrepared(
        settingsCandidate.prepared_settings_id,
      );
      persisted = true;
      const active = await this.#utility.activatePrepared(
        utilityCandidate.prepared_id,
      );
      this.#assertMatching(settingsCandidate.snapshot.snapshot_id, active);
      this.#readySnapshotId = active.snapshot_id;
      return settingsCandidate.profile;
    } catch {
      if (settingsCandidate !== undefined) {
        if (!persisted) {
          await this.#discardBeforePersistence(
            settingsCandidate,
            utilityCandidate,
          );
        } else {
          await this.#recoverPersistedSnapshot();
        }
      }
      throw providerConfigurationFailure();
    }
  }

  async #performRefresh(profileId: ProviderProfileId): Promise<{
    readonly profile_id: ProviderProfileId;
    readonly workflow_availability: WorkflowAvailabilitySummary;
  }> {
    let settingsCandidate: PreparedProviderSettingsUpdate | undefined;
    let utilityCandidate: PreparedProviderWorkflowRefresh | undefined;
    let persisted = false;
    try {
      const current = this.#settings.current();
      const profile = current.profiles.find(
        (candidate) => candidate.profile_id === profileId,
      );
      if (
        profile === undefined ||
        `${profile.adapter.id}@${profile.adapter.version}` !==
          "runninghub@1.0.0" ||
        profile.provider_id !== "runninghub" ||
        profile.endpoint.kind !== "https" ||
        profile.credential_ref === undefined
      ) {
        throw providerConfigurationFailure();
      }
      if (!this.#settings.prepareModelRefresh) throw providerConfigurationFailure();
      settingsCandidate = await this.#settings.prepareModelRefresh(profile.profile_id, profile.models);
      if (
        settingsCandidate.snapshot.revision !== current.revision + 1 ||
        settingsCandidate.snapshot.snapshot_id === current.snapshot_id ||
        !isUnchangedRefreshCandidate(current, profile, settingsCandidate)
      ) {
        throw providerConfigurationFailure();
      }
      utilityCandidate = await this.#utility.prepareWorkflowRefresh(
        profile.profile_id,
        settingsCandidate.snapshot,
      );
      if (
        utilityCandidate.profile_id !== profile.profile_id ||
        utilityCandidate.snapshot_id !== settingsCandidate.snapshot.snapshot_id
      ) {
        throw providerConfigurationFailure();
      }
      await this.#settings.commitPrepared(
        settingsCandidate.prepared_settings_id,
      );
      persisted = true;
      const active = await this.#utility.activatePrepared(
        utilityCandidate.prepared_id,
      );
      this.#assertMatching(settingsCandidate.snapshot.snapshot_id, active);
      this.#readySnapshotId = active.snapshot_id;
      return Object.freeze({
        profile_id: profile.profile_id,
        workflow_availability: utilityCandidate.workflow_availability,
      });
    } catch {
      if (settingsCandidate !== undefined) {
        if (!persisted) {
          await this.#discardBeforePersistence(
            settingsCandidate,
            utilityCandidate,
          );
        } else {
          await this.#recoverPersistedSnapshot();
        }
      }
      throw providerConfigurationFailure();
    }
  }

  #assertMatching(
    expectedSnapshotId: ProviderSnapshotId,
    result: ProviderActivationResult,
  ): void {
    if (
      result.snapshot_id !== expectedSnapshotId ||
      this.#settings.current().snapshot_id !== expectedSnapshotId ||
      this.#utility.activeSnapshotId() !== expectedSnapshotId
    ) {
      throw providerConfigurationFailure();
    }
  }

  async #discardBeforePersistence(
    settingsCandidate: PreparedProviderSettingsUpdate,
    utilityCandidate: PreparedProviderRegistry | undefined,
  ): Promise<void> {
    const settingsDiscard = Promise.resolve().then(() =>
      this.#settings.discardPrepared(settingsCandidate.prepared_settings_id)
    );
    const utilityDiscard = utilityCandidate === undefined
      ? Promise.resolve()
      : Promise.resolve().then(() =>
        this.#utility.discardPrepared(utilityCandidate.prepared_id)
      );
    await Promise.allSettled([settingsDiscard, utilityDiscard]);
  }

  async #recoverPersistedSnapshot(): Promise<void> {
    this.#readySnapshotId = null;
    try {
      const persistedSnapshot = this.#settings.current();
      const restored = await this.#utility.restartAndApply(persistedSnapshot);
      this.#assertMatching(persistedSnapshot.snapshot_id, restored);
      this.#readySnapshotId = restored.snapshot_id;
    } catch {
      this.#readySnapshotId = null;
    }
  }

  async #rollbackPersistedSnapshot(snapshot: ProviderConfigSnapshot): Promise<void> {
    this.#readySnapshotId = null;
    try {
      const restoreSettings = this.#settings.restoreSnapshot;
      if (restoreSettings === undefined) throw providerConfigurationFailure();
      await restoreSettings.call(this.#settings, snapshot);
      const restored = await this.#utility.restartAndApply(snapshot);
      this.#assertMatching(snapshot.snapshot_id, restored);
      this.#readySnapshotId = restored.snapshot_id;
    } catch {
      this.#readySnapshotId = null;
    }
  }

  async #restoreSnapshotWithoutRestart(snapshot: ProviderConfigSnapshot): Promise<void> {
    this.#readySnapshotId = null;
    try {
      const restoreSettings = this.#settings.restoreSnapshot;
      if (restoreSettings === undefined) throw providerConfigurationFailure();
      await restoreSettings.call(this.#settings, snapshot);
      const prepared = await this.#utility.prepareSnapshot(snapshot);
      if (prepared.snapshot_id !== snapshot.snapshot_id) {
        await this.#utility.discardPrepared(prepared.prepared_id).catch(() => undefined);
        throw providerConfigurationFailure();
      }
      const active = await this.#utility.activatePrepared(prepared.prepared_id);
      this.#assertMatching(snapshot.snapshot_id, active);
      this.#readySnapshotId = active.snapshot_id;
    } catch {
      this.#readySnapshotId = null;
    }
  }
}

function providerConfigurationFailure(): Error {
  return new Error("Provider configuration update failed");
}

function profileMutationResult(
  profile: SafeProviderProfileV4,
): ProviderProfileMutationResult {
  return Object.freeze({
    alias: profile.alias,
    enabled: profile.enabled,
    profile_id: profile.profile_id,
  });
}

function isUnchangedRefreshCandidate(
  current: ProviderConfigSnapshot,
  profile: SafeProviderProfileV4,
  candidate: PreparedProviderSettingsUpdate,
): boolean {
  const currentBody = {
    agent_defaults: current.agent_defaults,
    defaults: current.defaults,
    profiles: current.profiles,
    schema_version: current.schema_version,
  };
  const candidateBody = {
    agent_defaults: candidate.snapshot.agent_defaults,
    defaults: candidate.snapshot.defaults,
    profiles: candidate.snapshot.profiles,
    schema_version: candidate.snapshot.schema_version,
  };
  return canonicalProviderJson(candidate.profile) === canonicalProviderJson(profile) &&
    canonicalProviderJson(candidateBody) === canonicalProviderJson(currentBody);
}

function isExactModelRefreshCandidate(
  current: ProviderConfigSnapshot,
  profile: SafeProviderProfileV4,
  refreshed: ProviderModelCatalogRefresh,
  candidate: PreparedProviderSettingsUpdate,
): boolean {
  const expectedModels = mergeModelCapabilityEvidence(profile, refreshed.models).models;
  const expectedDefaults = reconciledDefaults(
    current,
    profile.profile_id,
    expectedModels,
  );
  const expectedAgentDefaults = updateAgentDefaults(current.agent_defaults, {
    ...profile,
    models: expectedModels,
  });
  if (
    candidate.snapshot.revision !== current.revision + 1 ||
    candidate.snapshot.snapshot_id === current.snapshot_id ||
    candidate.snapshot.schema_version !== current.schema_version ||
    candidate.snapshot.profiles.length !== current.profiles.length ||
    canonicalProviderJson(candidate.snapshot.defaults) !==
      canonicalProviderJson(expectedDefaults) ||
    canonicalProviderJson(candidate.snapshot.agent_defaults) !==
      canonicalProviderJson(expectedAgentDefaults) ||
    canonicalProviderJson(candidate.profile.models) !==
      canonicalProviderJson(expectedModels)
  ) {
    return false;
  }
  return current.profiles.every((currentProfile, index) => {
    const next = candidate.snapshot.profiles[index];
    if (next === undefined) return false;
    if (currentProfile.profile_id !== profile.profile_id) {
      return canonicalProviderJson(next) === canonicalProviderJson(currentProfile);
    }
    const { models: _currentModels, ...currentAuthority } = currentProfile;
    const { models: _nextModels, ...nextAuthority } = next;
    return next.profile_id === profile.profile_id &&
      canonicalProviderJson(currentAuthority) === canonicalProviderJson(nextAuthority) &&
      canonicalProviderJson(next.models) === canonicalProviderJson(expectedModels) &&
      canonicalProviderJson(candidate.profile) === canonicalProviderJson(next);
  });
}

function reconciledDefaults(
  current: ProviderConfigSnapshot,
  profileId: ProviderProfileId,
  models: ProviderModelCatalogRefresh["models"],
): ProviderConfigSnapshot["defaults"] {
  return Object.fromEntries(Object.entries(current.defaults).filter(
    ([capability, selection]) => selection?.profile_id !== profileId ||
      models.some((model) =>
        model.model_id === selection.model_id &&
        (model.verified || capability === "text") && model.catalog_status !== "pending" &&
        model.capabilities.some((candidate) => candidate === capability)
      ),
  ));
}
