import {
  providerProfileDraftSchema,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  utilityCommandSchema,
  type PreparedProviderWorkflowRefresh,
} from "@onepix/contracts";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

import { ProviderConfigurationCoordinator } from
  "../src/main/provider-configuration-coordinator.js";
import { ProviderVoiceCatalogStore } from
  "../src/main/provider-voice-catalog-store.js";
import type { AtomicFileAdapter } from
  "../src/main/credential-service.js";
import {
  PersistentProviderSettingsService,
  type PreparedProviderSettingsUpdate,
} from
  "../src/main/provider-settings-service.js";
import { UtilitySupervisor } from "../src/main/utility-supervisor.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";

const OLD_SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as ProviderSnapshotId;
const NEW_SNAPSHOT_ID = `provider_snapshot_${"b".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const REMOVAL_RESERVATION_ID =
  "provider_removal_01j00000000000000000000000" as const;

class MemoryFile implements AtomicFileAdapter {
  value: Uint8Array | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.value === undefined ? undefined : new Uint8Array(this.value);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.value = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

const PROFILE: SafeProviderProfileV4 = {
  ...createProfileFromTemplate({
    alias: "Production",
    profile_id: PROFILE_ID,
    template_id: "openai-compatible",
  }),
  credential_ref: CREDENTIAL_REF,
  enabled: true,
  models: [{
    ...createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    }).models[0]!,
    verified: true,
  }],
};

const DRAFT = providerProfileDraftSchema.parse(PROFILE) as ProviderProfileDraft;

const RUNNINGHUB_PROFILE: SafeProviderProfileV4 = {
  ...createProfileFromTemplate({
    alias: "Production",
    profile_id: PROFILE_ID,
    template_id: "runninghub",
  }),
  credential_ref: CREDENTIAL_REF,
  enabled: false,
};

function snapshot(
  snapshotId: ProviderSnapshotId,
  profile: SafeProviderProfileV4 = PROFILE,
): ProviderConfigSnapshot {
  return {
    defaults: {
      text: {
        model_id: "gpt-4.1-mini",
        profile_id: PROFILE_ID,
        provider_id: "openai-compatible",
      },
    },
    profiles: [profile],
    revision: snapshotId === OLD_SNAPSHOT_ID ? 1 : 2,
    agent_defaults: {},
    schema_version: 6,
    snapshot_id: snapshotId,
  };
}

interface Deferred<Value> {
  promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

class ManualTimer {
  readonly callbacks = new Map<number, () => void>();
  #next = 0;

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(Number(handle));
  }

  fireNext(): void {
    const entry = this.callbacks.entries().next().value;
    if (entry === undefined) throw new Error("No timer scheduled");
    const [handle, callback] = entry;
    this.callbacks.delete(handle);
    callback();
  }

  setTimeout(callback: () => void): number {
    const handle = ++this.#next;
    this.callbacks.set(handle, callback);
    return handle;
  }
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function createHarness(removalLeaseOptions?: {
  readonly renewalIntervalMs: number;
  readonly timer: ManualTimer;
}) {
  const events: string[] = [];
  const oldSnapshot = snapshot(OLD_SNAPSHOT_ID);
  const newSnapshot = snapshot(NEW_SNAPSHOT_ID);
  let current = oldSnapshot;
  let activeSnapshotId: ProviderSnapshotId | null = OLD_SNAPSHOT_ID;
  const settings = {
    commitGate: undefined as Promise<void> | undefined,
    prepareRemoveGate: undefined as Promise<void> | undefined,
    commitFailure: undefined as Error | undefined,
    prepareRemoveFailure: undefined as Error | undefined,
    restoreFailure: undefined as Error | undefined,
    async commitPrepared() {
      events.push("settings.commit");
      if (this.commitFailure !== undefined) throw this.commitFailure;
      await this.commitGate;
      current = newSnapshot;
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    current: () => current,
    async discardPrepared() {
      events.push("settings.discard");
    },
    async prepareUpsert() {
      events.push("settings.prepare");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async prepareCreate() {
      events.push("settings.prepare-create");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async prepareRemove() {
      events.push("settings.prepare-remove");
      await this.prepareRemoveGate;
      if (this.prepareRemoveFailure !== undefined) {
        throw this.prepareRemoveFailure;
      }
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async restoreSnapshot(value: ProviderConfigSnapshot) {
      events.push("settings.restore");
      if (this.restoreFailure !== undefined) throw this.restoreFailure;
      current = value;
    },
    async prepareSetDefault() {
      events.push("settings.prepare-default");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async prepareSetAgentDefault() {
      events.push("settings.prepare-agent-default");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async prepareSetGlobalModelSettings() {
      events.push("settings.prepare-global-model-settings");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
    async prepareUpdate() {
      events.push("settings.prepare-update");
      return {
        prepared_settings_id: "settings-candidate",
        profile: PROFILE,
        snapshot: newSnapshot,
      };
    },
  };
  const utility = {
    activateFailure: undefined as Error | undefined,
    removalActivateFailure: undefined as Error | undefined,
    prepareFailure: undefined as Error | undefined,
    recoveryFailure: undefined as Error | undefined,
    restoreActivationSnapshotId: undefined as ProviderSnapshotId | undefined,
    restorePrepareFailure: undefined as Error | undefined,
    activeSnapshotId: () => activeSnapshotId,
    preparedSnapshotId: NEW_SNAPSHOT_ID as ProviderSnapshotId,
    setActiveSnapshotId(value: ProviderSnapshotId) {
      activeSnapshotId = value;
    },
    async activatePrepared() {
      events.push("utility.activate");
      if (this.activateFailure !== undefined) throw this.activateFailure;
      const activatedSnapshotId = this.restoreActivationSnapshotId ??
        this.preparedSnapshotId;
      activeSnapshotId = activatedSnapshotId;
      return { snapshot_id: activatedSnapshotId };
    },
    async activateRemovalPrepared(_preparedId: string, reservationId: string) {
      events.push(`utility.activate-removal:${reservationId}`);
      if (this.removalActivateFailure !== undefined) {
        throw this.removalActivateFailure;
      }
      activeSnapshotId = this.preparedSnapshotId;
      return { snapshot_id: this.preparedSnapshotId };
    },
    async discardPrepared() {
      events.push("utility.discard");
    },
    async hasCredentialReferences() {
      return false;
    },
    async hasProfileReferences() {
      return false;
    },
    async prepareSnapshot(value: ProviderConfigSnapshot) {
      events.push("utility.prepare");
      if (
        value.snapshot_id === OLD_SNAPSHOT_ID &&
        this.restorePrepareFailure !== undefined
      ) {
        throw this.restorePrepareFailure;
      }
      if (this.prepareFailure !== undefined) throw this.prepareFailure;
      this.preparedSnapshotId = value.snapshot_id;
      return {
        prepared_id: "utility-candidate",
        snapshot_id: value.snapshot_id,
      };
    },
    async releaseRemovalReservation(value: string) {
      events.push(`utility.release-removal:${value}`);
    },
    async protectRemovalReservation(value: string) {
      events.push(`utility.protect-removal:${value}`);
    },
    async renewRemovalReservation(value: string) {
      events.push(`utility.renew-removal:${value}`);
      this.renewals += 1;
      if (this.renewalFailureAt === this.renewals) {
        throw new Error("removal lease lost");
      }
    },
    renewalFailureAt: undefined as number | undefined,
    renewals: 0,
    async reserveProfileRemoval(value: string) {
      events.push(`utility.reserve-profile:${value}`);
      return REMOVAL_RESERVATION_ID;
    },
    async prepareWorkflowRefresh() {
      return {
        prepared_id: "utility-candidate",
        profile_id: PROFILE_ID,
        snapshot_id: NEW_SNAPSHOT_ID,
        workflow_availability: {
          mapping_required: 0,
          ready: 21,
          total: 21,
          unsupported_output: 0,
        },
      };
    },
    async restartAndApply(value: ProviderConfigSnapshot) {
      events.push("utility.restart");
      if (this.recoveryFailure !== undefined) throw this.recoveryFailure;
      activeSnapshotId = value.snapshot_id;
      return { snapshot_id: value.snapshot_id };
    },
  };
  const coordinator = new ProviderConfigurationCoordinator({
    initialSnapshotId: OLD_SNAPSHOT_ID,
    ...(removalLeaseOptions === undefined ? {} : { removalLeaseOptions }),
    settings,
    utility,
  });
  return { coordinator, events, newSnapshot, settings, utility };
}

function installRealRemovalFences(harness: ReturnType<typeof createHarness>) {
  const timer = new ManualTimer();
  const barrier = new ProviderRemovalReservationBarrier({
    nextReservationId: () => REMOVAL_RESERVATION_ID,
    references: {
      hasCredentialReferences: async () => false,
      hasProfileReferences: async () => false,
    },
    reservationTimeoutMs: 5_000,
    timer,
  });
  const supervisor = new UtilitySupervisor({
    clock: { now: () => new Date("2026-08-15T00:00:00.000Z") },
    createChild() {
      throw new Error("The admission fence is checked before child access");
    },
    timer,
  });
  harness.utility.reserveProfileRemoval = async (profileId) => {
    harness.events.push(`utility.reserve-profile:${profileId}`);
    const reserved = await barrier.reserveProfile(profileId, []);
    if (reserved.reservation_id === undefined) throw new Error("retained");
    return REMOVAL_RESERVATION_ID;
  };
  harness.utility.protectRemovalReservation = async (reservationId) => {
    harness.events.push(`utility.protect-removal:${reservationId}`);
    supervisor.protectProviderRemoval(reservationId);
    barrier.protect(reservationId);
  };
  harness.utility.renewRemovalReservation = async (reservationId) => {
    harness.events.push(`utility.renew-removal:${reservationId}`);
    barrier.renew(reservationId);
  };
  harness.utility.releaseRemovalReservation = async (reservationId) => {
    harness.events.push(`utility.release-removal:${reservationId}`);
    barrier.release(reservationId);
    supervisor.releaseProviderRemoval(reservationId);
  };
  return { barrier, supervisor };
}

function blockedTaskAdmission(type: "task.resume" | "task.start") {
  return utilityCommandSchema.parse(type === "task.start"
    ? {
        input: {
          input: { source: "blocked.mov" },
          pipeline_id: "asset-based",
          pipeline_version: "1.0.0",
          schema_version: 1,
        },
        request_id: "request_blocked_start",
        schema_version: 1,
        task_id: "task_blocked_start",
        timestamp: "2026-08-15T00:00:00.000Z",
        type,
      }
    : {
        request_id: "request_blocked_resume",
        schema_version: 1,
        task_id: "task_blocked_resume",
        timestamp: "2026-08-15T00:00:00.000Z",
        type,
      });
}

function refreshSnapshot(
  snapshotId: ProviderSnapshotId,
  revision: number,
  profile: SafeProviderProfileV4 = RUNNINGHUB_PROFILE,
): ProviderConfigSnapshot {
  return {
    defaults: {},
    profiles: [profile],
    revision,
    agent_defaults: {},
    schema_version: 6,
    snapshot_id: snapshotId,
  };
}

function createRefreshHarness() {
  const events: string[] = [];
  const oldSnapshot = refreshSnapshot(OLD_SNAPSHOT_ID, 7);
  const newSnapshot = refreshSnapshot(NEW_SNAPSHOT_ID, 8);
  let current = oldSnapshot;
  let activeSnapshotId: ProviderSnapshotId | null = OLD_SNAPSHOT_ID;
  const settings = {
    candidate: {
      prepared_settings_id: "refresh-settings-candidate",
      profile: RUNNINGHUB_PROFILE,
      snapshot: newSnapshot,
    } as PreparedProviderSettingsUpdate,
    commitFailure: undefined as Error | undefined,
    async commitPrepared() {
      events.push("settings.commit");
      if (this.commitFailure !== undefined) throw this.commitFailure;
      current = this.candidate.snapshot;
      return this.candidate;
    },
    current: () => current,
    async discardPrepared() {
      events.push("settings.discard");
    },
    async prepareModelRefresh(profileId: ProviderProfileId, models: unknown) {
      events.push("settings.prepare");
      expect(profileId).toBe(PROFILE_ID);
      expect(models).toEqual(RUNNINGHUB_PROFILE.models);
      return this.candidate;
    },
    async prepareUpsert() { throw Error("Workflow refresh requires the current model-refresh contract"); },
  };
  const utility = {
    activateFailure: undefined as Error | undefined,
    candidate: {
      prepared_id: "refresh-utility-candidate",
      profile_id: PROFILE_ID,
      snapshot_id: NEW_SNAPSHOT_ID,
      workflow_availability: {
        mapping_required: 0,
        ready: 21,
        total: 21,
        unsupported_output: 0,
      },
    } as PreparedProviderWorkflowRefresh,
    recoveryFailure: undefined as Error | undefined,
    activeSnapshotId: () => activeSnapshotId,
    async activatePrepared() {
      events.push("utility.activate");
      if (this.activateFailure !== undefined) throw this.activateFailure;
      activeSnapshotId = this.candidate.snapshot_id;
      return { snapshot_id: this.candidate.snapshot_id };
    },
    async discardPrepared() {
      events.push("utility.discard");
    },
    async prepareSnapshot() {
      throw new Error("Refresh does not use generic snapshot preparation");
    },
    async releaseRemovalReservation() {},
    async renewRemovalReservation() {},
    async reserveProfileRemoval() {
      return REMOVAL_RESERVATION_ID;
    },
    async prepareWorkflowRefresh() {
      events.push("utility.prepare-refresh");
      return this.candidate;
    },
    async restartAndApply(value: ProviderConfigSnapshot) {
      events.push("utility.restart");
      if (this.recoveryFailure !== undefined) throw this.recoveryFailure;
      activeSnapshotId = value.snapshot_id;
      return { snapshot_id: value.snapshot_id };
    },
  };
  const coordinator = new ProviderConfigurationCoordinator({
    initialSnapshotId: OLD_SNAPSHOT_ID,
    settings,
    utility,
  });
  return { coordinator, events, newSnapshot, settings, utility };
}

function createModelRefreshHarness() {
  const events: string[] = [];
  const base = createProfileFromTemplate({
    alias: "Primary OpenAI",
    profile_id: PROFILE_ID,
    template_id: "openai",
  });
  const profile = assertProfileMatchesTemplate({
    ...base,
    credential_ref: CREDENTIAL_REF,
    enabled: true,
    models: base.models.map((model) => ({
      ...model,
      model_id: "current-model",
    })),
  });
  const sibling = createProfileFromTemplate({
    alias: "Sibling OpenAI",
    profile_id: "provider_profile_01j00000000000000000000001",
    template_id: "openai",
  });
  const oldSnapshot = createProviderConfigSnapshot({
    defaults: {
      text: {
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      },
    },
    profiles: [profile, sibling],
    revision: 20,
    agent_defaults: {},
    schema_version: 6,
  });
  const refreshedModels = ["current-model", "new-model"].map((modelId) => ({
    ...profile.models[0]!,
    model_id: modelId,
  }));
  const refreshedProfile = { ...profile, models: refreshedModels };
  const newSnapshot = createProviderConfigSnapshot({
    defaults: oldSnapshot.defaults,
    profiles: [refreshedProfile, sibling],
    revision: 21,
    agent_defaults: {},
    schema_version: 6,
  });
  let current = oldSnapshot;
  let expectedRefreshedModels = refreshedModels;
  let activeSnapshotId: ProviderSnapshotId | null = oldSnapshot.snapshot_id;
  const settings = {
    async commitPrepared() {
      events.push("settings.commit");
      current = this.candidate.snapshot;
      return this.candidate;
    },
    current: () => current,
    async discardPrepared() {
      events.push("settings.discard");
    },
    candidate: {
      prepared_settings_id: "model-refresh-settings-candidate",
      profile: refreshedProfile,
      snapshot: newSnapshot,
    } as PreparedProviderSettingsUpdate,
    async prepareModelRefresh(profileId: ProviderProfileId, models: unknown) {
      events.push("settings.prepare-models");
      expect(profileId).toBe(profile.profile_id);
      expect(models).toEqual(expectedRefreshedModels);
      return this.candidate;
    },
    async prepareUpsert() {
      throw new Error("Model refresh does not use legacy upsert");
    },
  };
  const utility = {
    activeSnapshotId: () => activeSnapshotId,
    async activatePrepared() {
      events.push("utility.activate");
      activeSnapshotId = settings.candidate.snapshot.snapshot_id;
      return { snapshot_id: settings.candidate.snapshot.snapshot_id };
    },
    async discardPrepared() {
      events.push("utility.discard");
    },
    async prepareSnapshot(value: ProviderConfigSnapshot) {
      events.push("utility.prepare");
      expect(value).toEqual(settings.candidate.snapshot);
      return {
        prepared_id: "model-refresh-utility-candidate",
        snapshot_id: settings.candidate.snapshot.snapshot_id,
      };
    },
    async refreshModels(profileId: ProviderProfileId) {
      events.push("utility.refresh-models");
      expect(profileId).toBe(profile.profile_id);
      return {
        models: refreshedModels,
        profile_id: profile.profile_id,
        stale: false as const,
      };
    },
    async prepareWorkflowRefresh() {
      throw new Error("Model refresh does not use workflow refresh");
    },
    async restartAndApply(value: ProviderConfigSnapshot) {
      events.push("utility.restart");
      activeSnapshotId = value.snapshot_id;
      return { snapshot_id: value.snapshot_id };
    },
  };
  const coordinator = new ProviderConfigurationCoordinator({
    initialSnapshotId: oldSnapshot.snapshot_id,
    settings,
    utility,
  });
  return {
    coordinator,
    events,
    oldSnapshot,
    profile,
    refreshedModels,
    settings,
    setRefreshCandidate(
      models: typeof refreshedModels,
      defaults: ProviderConfigSnapshot["defaults"],
      agentDefaults: ProviderConfigSnapshot["agent_defaults"] = {},
    ) {
      expectedRefreshedModels = models;
      const nextProfile = { ...profile, models };
      const snapshot = createProviderConfigSnapshot({
        agent_defaults: agentDefaults,
        defaults,
        profiles: [nextProfile, sibling],
        revision: oldSnapshot.revision + 1,
        schema_version: 6,
      });
      settings.candidate = {
        prepared_settings_id: "model-refresh-settings-candidate",
        profile: nextProfile,
        snapshot,
      };
    },
    sibling,
    utility,
  };
}

describe("ProviderConfigurationCoordinator", () => {
  it("runs narrow create through prepare, persistence, and activation without returning template authority", async () => {
    const harness = createHarness();

    await expect(harness.coordinator.create({
      template_id: "openai-compatible",
    })).resolves.toEqual({
      alias: "Production",
      enabled: true,
      profile_id: PROFILE_ID,
    });
    expect(harness.events).toEqual([
      "settings.prepare-create",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
    const result = await harness.coordinator.update({
      alias: "Production",
      profile_id: PROFILE_ID,
    });
    expect(result).not.toHaveProperty("adapter");
    expect(result).not.toHaveProperty("credential_ref");
    expect(result).not.toHaveProperty("models");
  });

  it("rejects a default that Utility cannot resolve exactly and rolls back both candidates", async () => {
    const harness = createHarness();
    harness.utility.prepareFailure = new Error("workflow is not configured");

    await expect(harness.coordinator.setDefault({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
    })).rejects.toMatchObject({ code: "PROVIDER_DEFAULT_INVALID" });
    expect(harness.events).toEqual([
      "settings.prepare-default",
      "utility.prepare",
      "settings.discard",
    ]);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("runs Agent planning selection through the atomic mutation sequence", async () => {
    const harness = createHarness();

    await expect(harness.coordinator.setAgentDefault({
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
    })).resolves.toEqual({
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
    });
    expect(harness.events).toEqual([
      "settings.prepare-agent-default",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
  });

  it("runs global model settings through one atomic activation sequence", async () => {
    const harness = createHarness();
    const settings = {
      agent_defaults: {},
      defaults: harness.newSnapshot.defaults,
    } as const;

    await expect(harness.coordinator.setGlobalModelSettings(settings))
      .resolves.toEqual(settings);
    expect(harness.events).toEqual([
      "settings.prepare-global-model-settings",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
  });

  it("restores the previous global model settings when Utility activation fails", async () => {
    const harness = createHarness();
    harness.utility.activateFailure = new Error("activation failed");
    const settings = {
      agent_defaults: {},
      defaults: harness.newSnapshot.defaults,
    } as const;

    await expect(harness.coordinator.setGlobalModelSettings(settings))
      .rejects.toMatchObject({ code: "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID" });

    expect(harness.events).toEqual([
      "settings.prepare-global-model-settings",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
      "settings.restore",
      "utility.restart",
    ]);
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("discards both candidates before persistence when Utility prepares a mismatched snapshot", async () => {
    const harness = createHarness();
    harness.utility.prepareSnapshot = async () => {
      harness.events.push("utility.prepare");
      return {
        prepared_id: "utility-candidate",
        snapshot_id: OLD_SNAPSHOT_ID,
      };
    };

    await expect(harness.coordinator.create({
      template_id: "openai-compatible",
    })).rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED" });
    expect(harness.events).toEqual([
      "settings.prepare-create",
      "utility.prepare",
      "settings.discard",
      "utility.discard",
    ]);
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("restarts onto the persisted narrow mutation snapshot after activation failure", async () => {
    const harness = createHarness();
    harness.utility.activateFailure = new Error("activation failed");

    await expect(harness.coordinator.create({
      template_id: "openai-compatible",
    })).rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED" });
    expect(harness.events).toEqual([
      "settings.prepare-create",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
      "utility.restart",
    ]);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(true);
  });

  it("fails closed before removing a profile or credential retained by Utility", async () => {
    const harness = createHarness();
    const removedCredentials: CredentialRef[] = [];
    harness.utility.reserveProfileRemoval = async () => {
      throw new Error("profile retained");
    };
    const coordinator = new ProviderConfigurationCoordinator({
      credentials: {
        async removeUnreferenced(reference) {
          removedCredentials.push(reference);
          return true;
        },
      },
      initialSnapshotId: OLD_SNAPSHOT_ID,
      settings: harness.settings,
      utility: harness.utility,
    });

    await expect(coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({ code: "PROVIDER_PROFILE_REFERENCED" });
    expect(harness.events).toEqual([]);
    expect(harness.settings.current().profiles).toEqual([PROFILE]);
    expect(removedCredentials).toEqual([]);
  });

  it("collects both Ark credential slots after profile removal while preserving all live slot references", async () => {
    let sequence = 0, prepared = 0;
    const settings = await PersistentProviderSettingsService.create({ createSnapshot: createProviderConfigSnapshot, credentials: { configured: async () => true }, file: new MemoryFile(), nextPreparedSettingsId: () => `prepared_catalog_${++prepared}`, nextProfileId: () => `provider_profile_01j0000000000000000000000${sequence++}` });
    const refs = [0, 1, 2, 3].map(value => `credential_01j0000000000000000000000${value}` as CredentialRef);
    const profiles: ProviderProfileId[] = [];
    for (const alias of ["Removed", "Retained"]) {
      const created = await settings.prepareCreate({ alias, template_id: "volcengine-agent-plan" });await settings.commitPrepared(created.prepared_settings_id);
      const index = profiles.length;profiles.push(created.profile.profile_id);
      const invocation = await settings.prepareAttachCredential(created.profile.profile_id, refs[index * 2]!);await settings.commitPrepared(invocation.prepared_settings_id);
      const catalog = await settings.prepareAttachCredential(created.profile.profile_id, refs[index * 2 + 1]!, "model-catalog");await settings.commitPrepared(catalog.prepared_settings_id);
    }
    const harness = createHarness(), old = settings.current();harness.utility.setActiveSnapshotId(old.snapshot_id);
    const removed: Array<{ ref: CredentialRef; live: readonly CredentialRef[] }> = [];
    const coordinator = new ProviderConfigurationCoordinator({ initialSnapshotId: old.snapshot_id, settings, utility: harness.utility, credentials: { removeUnreferenced: async (ref, live) => { removed.push({ ref, live });return true; } } });
    await coordinator.remove({ profile_id: profiles[0]! });
    expect(removed).toEqual([{ ref: refs[0], live: [refs[2], refs[3]] }, { ref: refs[1], live: [refs[2], refs[3]] }]);
    expect(settings.current().profiles.map(profile => profile.profile_id)).toEqual([profiles[1]]);
  });

  it("preserves exact prior readiness when generic prepareRemove rejects before a candidate exists", async () => {
    const harness = createHarness();
    harness.settings.prepareRemoveFailure = new Error(
      "generic prepare rejection with /private/provider-secret",
    );

    await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({
        code: "PROVIDER_CONFIGURATION_FAILED",
        message: "Provider profile mutation failed",
      });

    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events).toEqual([
      `utility.reserve-profile:${PROFILE_ID}`,
      `utility.renew-removal:${REMOVAL_RESERVATION_ID}`,
      `utility.protect-removal:${REMOVAL_RESERVATION_ID}`,
      "settings.prepare-remove",
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    ]);
  });

  it("preserves readiness when the real settings service rejects removal of a current default", async () => {
    let preparedSequence = 0;
    const settings = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { async configured() { return true; } },
      file: new MemoryFile(),
      nextPreparedSettingsId: () =>
        `prepared_provider_settings_default_${++preparedSequence}`,
      nextProfileId: () => PROFILE_ID,
    });
    const created = await settings.prepareCreate({
      alias: "Production",
      template_id: "dashscope-media",
    });
    await settings.commitPrepared(created.prepared_settings_id);
    const credentialed = await settings.prepareUpsert(
      providerProfileDraftSchema.parse({
        ...created.profile,
        credential_ref: CREDENTIAL_REF,
        enabled: true,
      }) as ProviderProfileDraft,
    );
    await settings.commitPrepared(credentialed.prepared_settings_id);
    const selected = await settings.prepareSetDefault({
      capability: "image",
      model_id: "wan2.6-t2i",
      profile_id: PROFILE_ID,
    });
    await settings.commitPrepared(selected.prepared_settings_id);
    const oldSnapshot = settings.current();
    const harness = createHarness();
    harness.utility.setActiveSnapshotId(oldSnapshot.snapshot_id);
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: oldSnapshot.snapshot_id,
      settings,
      utility: harness.utility,
    });

    await expect(coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({
        code: "PROVIDER_CONFIGURATION_FAILED",
        message: "Provider profile mutation failed",
      });

    expect(settings.current()).toBe(oldSnapshot);
    expect(harness.utility.activeSnapshotId()).toBe(oldSnapshot.snapshot_id);
    expect(coordinator.isReady(oldSnapshot.snapshot_id)).toBe(true);
    expect(harness.events).toEqual([
      `utility.reserve-profile:${PROFILE_ID}`,
      `utility.renew-removal:${REMOVAL_RESERVATION_ID}`,
      `utility.protect-removal:${REMOVAL_RESERVATION_ID}`,
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    ]);
  });

  it("holds the Utility profile-removal reservation through persistence and activation", async () => {
    const harness = createHarness();

    await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
      .resolves.toEqual({ profile_id: PROFILE_ID });
    expect(harness.events).toEqual([
      `utility.reserve-profile:${PROFILE_ID}`,
      `utility.renew-removal:${REMOVAL_RESERVATION_ID}`,
      `utility.protect-removal:${REMOVAL_RESERVATION_ID}`,
      "settings.prepare-remove",
      "utility.prepare",
      `utility.renew-removal:${REMOVAL_RESERVATION_ID}`,
      "settings.commit",
      `utility.activate-removal:${REMOVAL_RESERVATION_ID}`,
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    ]);
  });

  it("aborts before settings commit when the protected removal lease is lost", async () => {
    const timer = new ManualTimer();
    const harness = createHarness({ renewalIntervalMs: 1, timer });
    const preparing = deferred<void>();
    harness.settings.prepareRemoveGate = preparing.promise;
    harness.utility.renewalFailureAt = 2;

    const removing = harness.coordinator.remove({ profile_id: PROFILE_ID });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.events).toContain("settings.prepare-remove");
    timer.fireNext();
    await new Promise<void>((resolve) => setImmediate(resolve));
    preparing.resolve();

    await expect(removing).rejects.toMatchObject({
      code: "PROVIDER_CONFIGURATION_FAILED",
    });
    expect(harness.events).not.toContain("settings.commit");
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events.at(-1)).toBe(
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    );
  });

  it("compensates a settings commit before releasing a lost removal lease", async () => {
    const timer = new ManualTimer();
    const harness = createHarness({ renewalIntervalMs: 1, timer });
    const committing = deferred<void>();
    harness.settings.commitGate = committing.promise;
    harness.utility.renewalFailureAt = 3;

    const removing = harness.coordinator.remove({ profile_id: PROFILE_ID });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.events.at(-1)).toBe("settings.commit");
    timer.fireNext();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.events).not.toContain("settings.restore");
    committing.resolve();

    await expect(removing).rejects.toMatchObject({
      code: "PROVIDER_CONFIGURATION_FAILED",
    });
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events.slice(-4)).toEqual([
      "settings.restore",
      "utility.prepare",
      "utility.activate",
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
  });

  it("rolls back settings when an expired activation fence rejects before heartbeat", async () => {
    const harness = createHarness();
    harness.utility.removalActivateFailure = new Error(
      "PROVIDER_REMOVAL_RESERVATION_INVALID",
    );

    await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED" });
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events.slice(-4)).toEqual([
      "settings.restore",
      "utility.prepare",
      "utility.activate",
      `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
    ]);
  });

  it.each([
    "settings-restore",
    "utility-restore-prepare",
    "utility-restore-activate",
    "utility-restore-coherence",
  ] as const)(
    "keeps Utility and Main admission fenced when %s fails after stale removal activation rejection",
    async (failureStage) => {
      const harness = createHarness();
      const { barrier, supervisor } = installRealRemovalFences(harness);
      harness.utility.removalActivateFailure = new Error(
        "stale fenced activation /private/provider-secret",
      );
      switch (failureStage) {
        case "settings-restore":
          harness.settings.restoreFailure = new Error(
            "settings restore failed /private/provider-secret",
          );
          break;
        case "utility-restore-prepare":
          harness.utility.restorePrepareFailure = new Error(
            "Utility restore prepare failed /private/provider-secret",
          );
          break;
        case "utility-restore-activate":
          harness.utility.activateFailure = new Error(
            "Utility restore activation failed /private/provider-secret",
          );
          break;
        case "utility-restore-coherence":
          harness.utility.restoreActivationSnapshotId = NEW_SNAPSHOT_ID;
          break;
      }

      await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
        .rejects.toMatchObject({
          code: "PROVIDER_CONFIGURATION_FAILED",
          message: "Provider profile mutation failed",
        });

      expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(false);
      expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(false);
      expect(harness.events).not.toContain(
        `utility.release-removal:${REMOVAL_RESERVATION_ID}`,
      );
      expect(() => barrier.trackSnapshot(snapshot(OLD_SNAPSHOT_ID))).toThrowError(
        expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
      );
      expect(() => supervisor.request(blockedTaskAdmission("task.start")))
        .toThrow("Provider removal is protected");
      expect(() => supervisor.request(blockedTaskAdmission("task.resume")))
        .toThrow("Provider removal is protected");

      const settingsAfterFailure = harness.settings.current();
      barrier.dispose();
      supervisor.shutdown();
      const release = barrier.trackSnapshot(snapshot(OLD_SNAPSHOT_ID));
      release();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(harness.settings.current()).toBe(settingsAfterFailure);
    },
  );

  it("prepares settings and Utility before persistence and responds after activation", async () => {
    const harness = createHarness();
    const activation = deferred<{ snapshot_id: ProviderSnapshotId }>();
    harness.utility.activatePrepared = async () => {
      harness.events.push("utility.activate");
      const result = await activation.promise;
      harness.utility.setActiveSnapshotId(result.snapshot_id);
      return result;
    };

    const applying = harness.coordinator.apply(DRAFT);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(false);

    activation.resolve({ snapshot_id: NEW_SNAPSHOT_ID });
    await expect(applying).resolves.toEqual(PROFILE);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(true);
  });

  it("discards both candidates and preserves readiness when persistence fails", async () => {
    const harness = createHarness();
    harness.settings.commitFailure = new Error("/private/provider-secret");

    await expect(harness.coordinator.apply(DRAFT)).rejects.toThrow(
      "Provider configuration update failed",
    );
    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare",
      "settings.commit",
      "settings.discard",
      "utility.discard",
    ]);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("waits for Utility candidate discard before returning a save failure", async () => {
    const harness = createHarness();
    const discarded = deferred<void>();
    let settled = false;
    harness.settings.commitFailure = new Error("persistence failed");
    harness.utility.discardPrepared = async () => {
      harness.events.push("utility.discard");
      await discarded.promise;
    };

    const applying = harness.coordinator.apply(DRAFT).finally(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    discarded.resolve();
    await expect(applying).rejects.toThrow("Provider configuration update failed");
  });

  it("awaits both candidate discards when one fails and preserves active state", async () => {
    const harness = createHarness();
    const settingsDiscarded = deferred<void>();
    const utilityDiscarded = deferred<void>();
    let settled = false;
    harness.settings.commitFailure = new Error("persistence failed");
    harness.settings.discardPrepared = async () => {
      harness.events.push("settings.discard");
      await settingsDiscarded.promise;
    };
    harness.utility.discardPrepared = async () => {
      harness.events.push("utility.discard");
      await utilityDiscarded.promise;
    };

    const outcome = harness.coordinator.apply(DRAFT).then(
      () => undefined,
      (error: unknown) => error,
    ).finally(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare",
      "settings.commit",
      "settings.discard",
      "utility.discard",
    ]);
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);

    utilityDiscarded.reject(new Error("Utility discard failed"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const settledBeforeSettingsDiscard = settled;
    settingsDiscarded.resolve();

    expect(settledBeforeSettingsDiscard).toBe(false);
    await expect(outcome).resolves.toEqual(
      new Error("Provider configuration update failed"),
    );
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("does not persist when Utility preparation fails", async () => {
    const harness = createHarness();
    harness.utility.prepareFailure = new Error("raw Utility event");

    await expect(harness.coordinator.apply(DRAFT)).rejects.toThrow(
      "Provider configuration update failed",
    );
    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare",
      "settings.discard",
    ]);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("marks unready before restart, reapplies persisted state, and still rejects", async () => {
    const harness = createHarness();
    harness.utility.activateFailure = new Error("activation failed");
    harness.utility.restartAndApply = async (value) => {
      expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(false);
      expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(false);
      harness.events.push("utility.restart");
      harness.utility.setActiveSnapshotId(value.snapshot_id);
      return { snapshot_id: value.snapshot_id };
    };

    await expect(harness.coordinator.apply(DRAFT)).rejects.toThrow(
      "Provider configuration update failed",
    );
    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
      "utility.restart",
    ]);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(true);
  });

  it("leaves readiness false when post-persistence recovery fails", async () => {
    const harness = createHarness();
    harness.utility.activateFailure = new Error("activation failed");
    harness.utility.recoveryFailure = new Error("recovery failed");

    await expect(harness.coordinator.apply(DRAFT)).rejects.toThrow(
      "Provider configuration update failed",
    );
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(false);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(false);
  });

  it.each([
    {
      label: "revision",
      mutate(candidate: PreparedProviderSettingsUpdate) {
        return {
          ...candidate,
          snapshot: { ...candidate.snapshot, revision: 9 },
        };
      },
    },
    {
      label: "prepared profile",
      mutate(candidate: PreparedProviderSettingsUpdate) {
        return {
          ...candidate,
          profile: { ...candidate.profile, display_name: "Mutated profile" },
        };
      },
    },
    {
      label: "snapshot body",
      mutate(candidate: PreparedProviderSettingsUpdate) {
        return {
          ...candidate,
          snapshot: {
            ...candidate.snapshot,
            profiles: [{
              ...candidate.snapshot.profiles[0]!,
              display_name: "Mutated snapshot profile",
            }],
          },
        };
      },
    },
  ])("rejects a workflow refresh candidate with a mutated $label", async ({ mutate }) => {
    const harness = createRefreshHarness();
    harness.settings.candidate = mutate(harness.settings.candidate);

    await expect(harness.coordinator.refreshWorkflows(PROFILE_ID))
      .rejects.toThrow("Provider configuration update failed");

    expect(harness.events).toEqual([
      "settings.prepare",
      "settings.discard",
    ]);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it.each(["profile", "snapshot"] as const)(
    "rejects a workflow refresh Utility %s correlation mismatch",
    async (mismatch) => {
      const harness = createRefreshHarness();
      harness.utility.candidate = {
        ...harness.utility.candidate,
        ...(mismatch === "profile"
          ? {
              profile_id:
                "provider_profile_01j00000000000000000000001" as ProviderProfileId,
            }
          : { snapshot_id: OLD_SNAPSHOT_ID }),
      };

      await expect(harness.coordinator.refreshWorkflows(PROFILE_ID))
        .rejects.toThrow("Provider configuration update failed");

      expect(harness.events).toEqual([
        "settings.prepare",
        "utility.prepare-refresh",
        "settings.discard",
        "utility.discard",
      ]);
      expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    },
  );

  it("discards both workflow refresh candidates when settings commit fails", async () => {
    const harness = createRefreshHarness();
    harness.settings.commitFailure = new Error("persistence failed");

    await expect(harness.coordinator.refreshWorkflows(PROFILE_ID))
      .rejects.toThrow("Provider configuration update failed");

    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare-refresh",
      "settings.commit",
      "settings.discard",
      "utility.discard",
    ]);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
  });

  it("recovers the persisted workflow refresh snapshot after activation fails", async () => {
    const harness = createRefreshHarness();
    harness.utility.activateFailure = new Error("activation failed");

    await expect(harness.coordinator.refreshWorkflows(PROFILE_ID))
      .rejects.toThrow("Provider configuration update failed");

    expect(harness.events).toEqual([
      "settings.prepare",
      "utility.prepare-refresh",
      "settings.commit",
      "utility.activate",
      "utility.restart",
    ]);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(true);
  });

  it("leaves the coordinator unready when workflow refresh recovery fails", async () => {
    const harness = createRefreshHarness();
    harness.utility.activateFailure = new Error("activation failed");
    harness.utility.recoveryFailure = new Error("recovery failed");

    await expect(harness.coordinator.refreshWorkflows(PROFILE_ID))
      .rejects.toThrow("Provider configuration update failed");

    expect(harness.events).toContain("utility.restart");
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(false);
    expect(harness.coordinator.isReady(NEW_SNAPSHOT_ID)).toBe(false);
  });

  it("refreshes models for one profile through the atomic snapshot lane without mutating its sibling", async () => {
    const harness = createModelRefreshHarness();
    const siblingBefore = structuredClone(harness.sibling);
    const defaultsBefore = structuredClone(harness.oldSnapshot.defaults);

    await expect(harness.coordinator.refreshModels(harness.profile.profile_id))
      .resolves.toEqual({
        models: harness.refreshedModels,
        profile_id: harness.profile.profile_id,
        stale: false,
      });

    expect(harness.events).toEqual([
      "utility.refresh-models",
      "settings.prepare-models",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
    expect(harness.settings.current().defaults).toEqual(defaultsBefore);
    expect(harness.settings.current().profiles[1]).toEqual(siblingBefore);
    expect(harness.settings.current().profiles[0]).toMatchObject({
      alias: harness.profile.alias,
      config: harness.profile.config,
      credential_ref: harness.profile.credential_ref,
      enabled: harness.profile.enabled,
      endpoint: harness.profile.endpoint,
      limits: harness.profile.limits,
      models: harness.refreshedModels,
    });
  });

  it("persists exact voices outside the provider snapshot and marks the last catalog stale", async () => {
    const created = createProfileFromTemplate({
      alias: "Narration",
      profile_id: PROFILE_ID,
      template_id: "elevenlabs",
    });
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
    });
    const current = createProviderConfigSnapshot({
      defaults: {
        speech: {
          model_id: profile.models[0]!.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 31,
      agent_defaults: {},
      schema_version: 6,
    });
    const voiceCatalogs = new ProviderVoiceCatalogStore(new MemoryFile());
    let refreshFailure: "forged" | "none" | "throw" = "none";
    let prepareCalls = 0;
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: current.snapshot_id,
      settings: {
        current: () => current,
      } as never,
      utility: {
        activeSnapshotId: () => current.snapshot_id,
        async listVoices() {
          return { catalog: null, custom_voice_id_allowed: false };
        },
        async refreshVoices(profileId: ProviderProfileId, modelId: string) {
          if (refreshFailure === "throw") throw new Error("remote refresh failed");
          return {
            catalog: {
              model_id: modelId,
              profile_id: profileId,
              provider_id: refreshFailure === "forged"
                ? "forged-provider"
                : profile.provider_id,
              revision: 1,
              schema_version: 1 as const,
              stale: false as const,
              voices: [{
                display_name: "Narrator",
                locales: ["en-US"],
                model_id: modelId,
                profile_id: profileId,
                provider_id: profile.provider_id,
                verified: true,
                voice_id: "voice-a",
              }],
            },
            custom_voice_id_allowed: false,
          };
        },
        async prepareSnapshot(): Promise<never> {
          prepareCalls += 1;
          throw new Error("Voice refresh must not prepare a provider snapshot");
        },
      } as never,
      voiceCatalogs,
    });

    await expect(coordinator.listVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).resolves.toEqual({ catalog: null, custom_voice_id_allowed: false });
    const refreshed = await coordinator.refreshVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    );
    expect(refreshed.catalog).toMatchObject({ revision: 1, stale: false });
    expect(refreshed.catalog?.voices[0]?.voice_id).toBe("voice-a");
    expect(prepareCalls).toBe(0);
    expect(current.profiles[0]).toEqual(profile);

    refreshFailure = "forged";
    await expect(coordinator.refreshVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).rejects.toThrow("Provider configuration update failed");
    await expect(coordinator.listVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).resolves.toMatchObject({
      catalog: { revision: 1, stale: true },
    });

    refreshFailure = "none";
    await expect(coordinator.refreshVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).resolves.toMatchObject({ catalog: { revision: 2, stale: false } });

    refreshFailure = "throw";
    await expect(coordinator.refreshVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).rejects.toThrow("Provider configuration update failed");
    await expect(coordinator.listVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).resolves.toMatchObject({
      catalog: { revision: 2, stale: true },
      custom_voice_id_allowed: false,
    });
    await voiceCatalogs.save({
      catalog: {
        ...refreshed.catalog,
        provider_id: "forged-provider",
        voices: [],
      },
      custom_voice_id_allowed: false,
    });
    await expect(coordinator.listVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).rejects.toThrow("Provider configuration update failed");
    expect(prepareCalls).toBe(0);
  });

  it("atomically clears a default whose model disappeared during refresh", async () => {
    const harness = createModelRefreshHarness();
    const removedModels = [{
      ...harness.refreshedModels[0]!,
      model_id: "different-model",
    }];
    harness.setRefreshCandidate(removedModels, {});
    harness.utility.refreshModels = async (profileId: ProviderProfileId) => {
      harness.events.push("utility.refresh-models");
      return {
        models: removedModels,
        profile_id: profileId,
        stale: false as const,
      };
    };

    await expect(harness.coordinator.refreshModels(harness.profile.profile_id))
      .resolves.toMatchObject({ models: removedModels, stale: false });

    expect(harness.events).toEqual([
      "utility.refresh-models",
      "settings.prepare-models",
      "utility.prepare",
      "settings.commit",
      "utility.activate",
    ]);
    expect(harness.settings.current().defaults).toEqual({});
    expect(harness.coordinator.isReady(
      harness.settings.current().snapshot_id,
    )).toBe(true);
  });

  it("discards a forged model refresh candidate before Utility prepare or persistence", async () => {
    const harness = createModelRefreshHarness();
    harness.settings.candidate = {
      ...harness.settings.candidate,
      snapshot: {
        ...harness.settings.candidate.snapshot,
        defaults: {},
      },
    };

    await expect(harness.coordinator.refreshModels(harness.profile.profile_id))
      .rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED" });

    expect(harness.events).toEqual([
      "utility.refresh-models",
      "settings.prepare-models",
      "settings.discard",
    ]);
    expect(harness.settings.current()).toEqual(harness.oldSnapshot);
    expect(harness.coordinator.isReady(harness.oldSnapshot.snapshot_id)).toBe(true);
  });

  it("serializes overlapping profile writes", async () => {
    const harness = createHarness();
    const firstPreparation = deferred<{
      prepared_id: string;
      snapshot_id: ProviderSnapshotId;
    }>();
    let preparations = 0;
    harness.utility.prepareSnapshot = async () => {
      harness.events.push("utility.prepare");
      preparations += 1;
      return preparations === 1
        ? firstPreparation.promise
        : { prepared_id: "utility-candidate", snapshot_id: NEW_SNAPSHOT_ID };
    };

    const first = harness.coordinator.apply(DRAFT);
    const second = harness.coordinator.apply(DRAFT);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.events).toEqual(["settings.prepare", "utility.prepare"]);

    firstPreparation.resolve({
      prepared_id: "utility-candidate",
      snapshot_id: NEW_SNAPSHOT_ID,
    });
    await expect(first).resolves.toEqual(PROFILE);
    await expect(second).resolves.toEqual(PROFILE);
    expect(harness.events.filter((event) => event === "settings.prepare"))
      .toHaveLength(2);
  });
});
