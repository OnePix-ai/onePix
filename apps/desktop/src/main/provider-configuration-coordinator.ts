import type {
  PreparedProviderRegistry,
  PreparedProviderWorkflowRefresh,
  ProviderActivationResult,
  WorkflowAvailabilitySummary,
} from "@onepix/contracts";
import {
  providerProfileDraftSchema,
  type ProviderConfigSnapshot,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { canonicalProviderJson } from "@onepix/provider-adapters";

import type {
  PersistentProviderSettingsServiceContract,
  PreparedProviderSettingsUpdate,
} from "./provider-settings-service.js";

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
  restartAndApply(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
}

export interface ProviderConfigurationCoordinatorDependencies {
  readonly initialSnapshotId: ProviderSnapshotId;
  readonly settings: PersistentProviderSettingsServiceContract;
  readonly utility: ProviderConfigurationUtility;
}

export class ProviderConfigurationCoordinator {
  readonly #settings: PersistentProviderSettingsServiceContract;
  readonly #utility: ProviderConfigurationUtility;
  #lane: Promise<void> = Promise.resolve();
  #readySnapshotId: ProviderSnapshotId | null;

  constructor(dependencies: ProviderConfigurationCoordinatorDependencies) {
    this.#settings = dependencies.settings;
    this.#utility = dependencies.utility;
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

  isReady(snapshotId: ProviderSnapshotId): boolean {
    return this.#readySnapshotId === snapshotId;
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
      const {
        alias: _alias,
        config: _config,
        template_id: _templateId,
        template_version: _templateVersion,
        ...legacyProfile
      } = profile;
      settingsCandidate = await this.#settings.prepareUpsert(
        providerProfileDraftSchema.parse(legacyProfile) as ProviderProfileDraft,
      );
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
}

function providerConfigurationFailure(): Error {
  return new Error("Provider configuration update failed");
}

function isUnchangedRefreshCandidate(
  current: ProviderConfigSnapshot,
  profile: SafeProviderProfileV4,
  candidate: PreparedProviderSettingsUpdate,
): boolean {
  const currentBody = {
    defaults: current.defaults,
    profiles: current.profiles,
    schema_version: current.schema_version,
  };
  const candidateBody = {
    defaults: candidate.snapshot.defaults,
    profiles: candidate.snapshot.profiles,
    schema_version: candidate.snapshot.schema_version,
  };
  return canonicalProviderJson(candidate.profile) === canonicalProviderJson(profile) &&
    canonicalProviderJson(candidateBody) === canonicalProviderJson(currentBody);
}
