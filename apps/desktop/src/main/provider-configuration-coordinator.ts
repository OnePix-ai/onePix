import type {
  PreparedProviderRegistry,
  ProviderActivationResult,
} from "@onepix/contracts";
import type {
  ProviderConfigSnapshot,
  ProviderProfileDraft,
  ProviderSnapshotId,
  SafeProviderProfile,
} from "@onepix/model-ports";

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

  apply(draft: ProviderProfileDraft): Promise<SafeProviderProfile> {
    const result = this.#lane.then(() => this.#performApply(draft));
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
  ): Promise<SafeProviderProfile> {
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
    try {
      this.#settings.discardPrepared(settingsCandidate.prepared_settings_id);
    } catch {
      // The current persisted and active snapshots remain unchanged.
    }
    if (utilityCandidate !== undefined) {
      try {
        await this.#utility.discardPrepared(utilityCandidate.prepared_id);
      } catch {
        // The current persisted and active snapshots remain unchanged.
      }
    }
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
