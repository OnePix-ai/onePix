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
  type PreparedProviderWorkflowRefresh,
} from "@onepix/contracts";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  createTokenPlanRegistration,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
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
import { UtilityProviderHost } from "../src/utility/provider/host.js";

const OLD_SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as ProviderSnapshotId;
const NEW_SNAPSHOT_ID = `provider_snapshot_${"b".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;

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

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function createHarness() {
  const events: string[] = [];
  const oldSnapshot = snapshot(OLD_SNAPSHOT_ID);
  const newSnapshot = snapshot(NEW_SNAPSHOT_ID);
  let current = oldSnapshot;
  let activeSnapshotId: ProviderSnapshotId | null = OLD_SNAPSHOT_ID;
  const settings = {
    commitGate: undefined as Promise<void> | undefined,
    commitFailure: undefined as Error | undefined,
    prepareRemoveFailure: undefined as Error | undefined,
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
    prepareFailure: undefined as Error | undefined,
    recoveryFailure: undefined as Error | undefined,
    activeSnapshotId: () => activeSnapshotId,
    preparedSnapshotId: NEW_SNAPSHOT_ID as ProviderSnapshotId,
    setActiveSnapshotId(value: ProviderSnapshotId) {
      activeSnapshotId = value;
    },
    async activatePrepared() {
      events.push("utility.activate");
      if (this.activateFailure !== undefined) throw this.activateFailure;
      const activatedSnapshotId = this.preparedSnapshotId;
      activeSnapshotId = activatedSnapshotId;
      return { snapshot_id: activatedSnapshotId };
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
      if (this.prepareFailure !== undefined) throw this.prepareFailure;
      this.preparedSnapshotId = value.snapshot_id;
      return {
        prepared_id: "utility-candidate",
        snapshot_id: value.snapshot_id,
      };
    },
    async reserveProfileRemoval() {
      throw new Error("Profile reservation should not participate in Settings mutations");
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
    settings,
    utility,
  });
  return { coordinator, events, newSnapshot, settings, utility };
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
    async restoreSnapshot(value: ProviderConfigSnapshot) {
      events.push("settings.restore");
      current = value;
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
  let preparedSnapshotId = oldSnapshot.snapshot_id;
  const utility = {
    activeSnapshotId: () => activeSnapshotId,
    failNextActivation: false,
    async activatePrepared() {
      events.push("utility.activate");
      if (this.failNextActivation) {
        this.failNextActivation = false;
        throw new Error("activation failed");
      }
      activeSnapshotId = preparedSnapshotId;
      return { snapshot_id: preparedSnapshotId };
    },
    async discardPrepared() {
      events.push("utility.discard");
    },
    async prepareSnapshot(value: ProviderConfigSnapshot) {
      events.push("utility.prepare");
      preparedSnapshotId = value.snapshot_id;
      return {
        prepared_id: "model-refresh-utility-candidate",
        snapshot_id: preparedSnapshotId,
      };
    },
    async refreshModels(profileId: ProviderProfileId) {
      events.push("utility.refresh-models");
      expect(profileId).toBe(profile.profile_id);
      return {
        models: expectedRefreshedModels,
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

  it("removes a provider even when a task still retains its credential", async () => {
    const harness = createHarness();
    const oldSnapshot = harness.settings.current();
    Object.assign(harness.newSnapshot, { profiles: [], defaults: {} });
    harness.utility.reserveProfileRemoval = async () => {
      throw new Error("Settings must not reserve a profile against task references");
    };
    const cleanupCalls: CredentialRef[] = [];
    const cleanup = deferred<boolean>();
    const coordinator = new ProviderConfigurationCoordinator({
      credentials: {
        async removeUnreferenced(reference) {
          cleanupCalls.push(reference);
          return cleanup.promise;
        },
      },
      initialSnapshotId: OLD_SNAPSHOT_ID,
      settings: harness.settings,
      utility: harness.utility,
    });

    let completed = false;
    const removal = coordinator.remove({ profile_id: PROFILE_ID }).then((result) => {
      completed = true;
      return result;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(completed).toBe(true);
      await expect(removal).resolves.toEqual({ profile_id: PROFILE_ID });
    } finally {
      cleanup.resolve(false); // The task still owns the credential.
    }
    expect(harness.events).toEqual([
      "settings.prepare-remove", "utility.prepare", "settings.commit", "utility.activate",
    ]);
    expect(harness.settings.current().profiles).toEqual([]);
    expect(harness.utility.activeSnapshotId()).toBe(NEW_SNAPSHOT_ID);
    expect(oldSnapshot.profiles).toEqual([PROFILE]);
    expect(cleanupCalls).toEqual([CREDENTIAL_REF]);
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
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(removed).toEqual([{ ref: refs[0], live: [refs[2], refs[3]] }, { ref: refs[1], live: [refs[2], refs[3]] }]);
    expect(settings.current().profiles.map(profile => profile.profile_id)).toEqual([profiles[1]]);
  });

  it("keeps the prior registry when provider deletion cannot be prepared", async () => {
    const harness = createHarness();
    harness.settings.prepareRemoveFailure = new Error("private provider detail");

    await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED", message: "Provider profile mutation failed" });
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events).toEqual(["settings.prepare-remove"]);
  });

  it("restores the prior catalog in the same Utility when removal activation fails", async () => {
    const harness = createHarness();
    Object.assign(harness.newSnapshot, { profiles: [], defaults: {} });
    const activate = harness.utility.activatePrepared.bind(harness.utility);
    let firstActivation = true;
    harness.utility.activatePrepared = async () => {
      if (firstActivation) {
        firstActivation = false;
        harness.events.push("utility.activation-failure");
        throw new Error("activation failed");
      }
      return activate();
    };

    await expect(harness.coordinator.remove({ profile_id: PROFILE_ID }))
      .rejects.toMatchObject({ code: "PROVIDER_CONFIGURATION_FAILED" });
    expect(harness.settings.current().snapshot_id).toBe(OLD_SNAPSHOT_ID);
    expect(harness.utility.activeSnapshotId()).toBe(OLD_SNAPSHOT_ID);
    expect(harness.coordinator.isReady(OLD_SNAPSHOT_ID)).toBe(true);
    expect(harness.events).toEqual([
      "settings.prepare-remove", "utility.prepare", "settings.commit", "utility.activation-failure",
      "settings.restore", "utility.prepare", "utility.activate",
    ]);
  });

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

  it("restores the old model list and defaults if catalog activation fails after persistence", async () => {
    const harness = createModelRefreshHarness();
    harness.setRefreshCandidate([{ ...harness.refreshedModels[0]!, model_id: "replacement" }], {});
    harness.utility.failNextActivation = true;

    await expect(harness.coordinator.refreshModels(harness.profile.profile_id)).rejects.toThrow();

    expect(harness.settings.current()).toBe(harness.oldSnapshot);
    expect(harness.utility.activeSnapshotId()).toBe(harness.oldSnapshot.snapshot_id);
    expect(harness.coordinator.isReady(harness.oldSnapshot.snapshot_id)).toBe(true);
    expect(harness.events).toContain("settings.restore");
    expect(harness.events).not.toContain("utility.restart");
  });

  it.each([
    { template: "openai", path: "/v1/models", isTokenPlan: false },
    { template: "aliyun-token-plan-personal", path: "/compatible-mode/v1/models", isTokenPlan: true },
  ])("saves, refreshes and edits a $template model list through the live provider registry", async ({ template, path, isTokenPlan }) => {
    const file = new MemoryFile();
    let sequence = 0;
    const settings = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { configured: async (ref) => ref === CREDENTIAL_REF },
      file,
      nextPreparedSettingsId: () => `model-list-settings-${++sequence}`,
      nextProfileId: () => PROFILE_ID,
    });
    const candidateId = isTokenPlan ? "future-test-model" : "gpt-6.1-sol";
    const requests: ProviderHttpRequestInput[] = [];
    let failing = true;
    const signal = new AbortController().signal;
    const clock = { now: Date.now, setTimeout, clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout) };
    const host = new UtilityProviderHost({
      clock,
      directMedia: {
        createRegistration({ concurrency, http, profile, snapshot }) {
          return createTokenPlanRegistration({
            clock,
            concurrency,
            http,
            profile,
            snapshot_id: snapshot.snapshot_id,
            vision: {
              http: { async request() { throw new Error("Unexpected vision request"); } },
              resources: { async resolve() { throw new Error("Unexpected vision input"); } },
            },
          });
        },
        async recover() { return undefined; },
        validate() {},
      },
      credentialResolver: { async resolve() { throw new Error("Catalog request must carry an exact credential reference"); } },
      createHttpTransport: () => ({
        async request(request: ProviderHttpRequestInput) {
          requests.push(request);
          return {
            body: new TextEncoder().encode(JSON.stringify({
              object: "list",
              data: [
                { object: "model", id: candidateId },
                ...(!isTokenPlan ? [{ object: "model", id: "chatgpt-image-latest" }] : []),
              ],
            })),
            headers: {},
            status: failing ? 401 : 200,
          };
        },
      }) as unknown as ProviderHttpTransport,
      ids: { preparedProviderRegistryId: () => `provider_prepared_01j${String(++sequence).padStart(23, "0")}` },
    });
    const initial = settings.current();
    await host.applyStartupSnapshot(initial);
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: initial.snapshot_id,
      settings,
      utility: {
        activeSnapshotId: () => host.currentSnapshotId(),
        activatePrepared: (id) => host.activatePrepared(id),
        discardPrepared: (id) => host.discardPrepared(id),
        prepareSnapshot: (snapshot) => host.prepareSnapshot(snapshot),
        prepareWorkflowRefresh: (id, snapshot) => host.prepareWorkflowRefresh(id, snapshot, signal),
        refreshModels: (id) => host.refreshModels(id, signal),
        restartAndApply: (snapshot) => host.applyStartupSnapshot(snapshot),
      },
    });
    try {
      await coordinator.create({ template_id: template });
      expect(settings.current().profiles[0]?.models).toEqual([]);
      await coordinator.attachCredential(PROFILE_ID, CREDENTIAL_REF);
      await coordinator.update({
        profile_id: PROFILE_ID,
        model_ids: ["manual-model", candidateId],
        ...(isTokenPlan ? { model_types: [{ model_id: candidateId, type: "text" }] } : {}),
      });
      const before = settings.current();
      const savedBefore = new Uint8Array(file.value!);
      expect(before.profiles[0]?.enabled).toBe(false);
      expect(before.profiles[0]?.models.find(({ model_id }) => model_id === candidateId)?.catalog_status)
        .toBe(isTokenPlan ? "pending" : undefined);
      await expect(coordinator.refreshModels(PROFILE_ID)).rejects.toThrow();
      expect(settings.current()).toBe(before);
      expect(file.value).toEqual(savedBefore);

      failing = false;
      if (isTokenPlan) {
        await expect(host.testConnection(PROFILE_ID, signal)).resolves.toMatchObject({ mode: "remote-safe" });
        expect(settings.current()).toBe(before);
      }
      const refreshed = await coordinator.refreshModels(PROFILE_ID);
      const modelIds = refreshed.models.map(({ model_id }) => model_id);
      if (isTokenPlan) expect(modelIds).toContain(candidateId);
      else expect(modelIds).toEqual([candidateId]);
      expect(modelIds).not.toContain("manual-model");
      expect(refreshed.models.find(({ model_id }) => model_id === candidateId)?.catalog_status).not.toBe("pending");
      expect(requests.every((request) => request.method === "GET" &&
        ("target" in request ? request.target.pathname : request.path) === path &&
        request.credential?.credential_ref === CREDENTIAL_REF)).toBe(true);

      await coordinator.update({ profile_id: PROFILE_ID, enabled: true });
      const live = host.retainCurrent();
      try {
        expect(live.resolveText({ profile_id: PROFILE_ID, model_id: candidateId, provider_id: isTokenPlan ? "aliyun-token-plan" : template })).toBeDefined();
      } finally { live.release(); }
      await coordinator.update({ profile_id: PROFILE_ID, model_ids: ["renamed-after-refresh"] });
      expect(settings.current().profiles[0]?.models.map(({ model_id }) => model_id)).toEqual(["renamed-after-refresh"]);
      await coordinator.update({ profile_id: PROFILE_ID, model_ids: [] });
      expect(settings.current().profiles[0]?.models).toEqual([]);
    } finally { host.dispose(); }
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

  it("refreshes away a model held by an active lease and preserves the global reasoning mode", async () => {
    const base = createProfileFromTemplate({
      alias: "OpenAI",
      profile_id: PROFILE_ID,
      template_id: "openai",
    });
    const profile = assertProfileMatchesTemplate({
      ...base,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
      models: [{ ...base.models[0]!, model_id: "current-model" }],
    });
    const selection = {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const body = {
      agent_defaults: { planning: selection, reasoning_mode: "deep" as const },
      defaults: { text: selection },
      profiles: [profile],
      revision: 1,
      schema_version: 6 as const,
    };
    const file = new MemoryFile();
    await file.writeAtomic(new TextEncoder().encode(JSON.stringify(body)));
    const settings = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { configured: async () => true },
      file,
      nextPreparedSettingsId: () => "model-refresh-settings-candidate",
      nextProfileId: () => PROFILE_ID,
    });
    const oldSnapshot = settings.current();
    const nextModelId = "gpt-6.1-sol";
    const authorizedSnapshots: ProviderSnapshotId[] = [];
    const textRequests: ProviderHttpRequestInput[] = [];
    const http = {
      async request(request: ProviderHttpRequestInput) {
        if (request.method === "POST") textRequests.push(request);
        const body = request.method === "GET"
          ? { object: "list", data: [{ id: nextModelId, object: "model" }] }
          : {
            model: selection.model_id,
            choices: [{
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "Ready" },
            }],
          };
        return { body: new TextEncoder().encode(JSON.stringify(body)), headers: {}, status: 200 };
      },
    };
    const signal = new AbortController().signal;
    let preparedSequence = 0;
    const host = new UtilityProviderHost({
      clock: {
        now: Date.now,
        setTimeout,
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      },
      credentialResolver: {
        async resolve() { throw new Error("The test transport receives credential authority"); },
      },
      createHttpTransport: () => http as unknown as ProviderHttpTransport,
      ids: {
        preparedProviderRegistryId: () =>
          `provider_prepared_01j${String(++preparedSequence).padStart(23, "0")}`,
      },
      verifyCredentialSnapshot: (snapshot) => authorizedSnapshots.push(snapshot.snapshot_id),
    });
    await host.applyStartupSnapshot(oldSnapshot);
    const active = host.retainCurrent();
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: oldSnapshot.snapshot_id,
      settings,
      utility: {
        activeSnapshotId: () => host.currentSnapshotId(),
        activatePrepared: (id) => host.activatePrepared(id),
        discardPrepared: (id) => host.discardPrepared(id),
        prepareSnapshot: (snapshot) => host.prepareSnapshot(snapshot),
        prepareWorkflowRefresh: (id, snapshot) => host.prepareWorkflowRefresh(id, snapshot, signal),
        refreshModels: (id) => host.refreshModels(id, signal),
        restartAndApply: (snapshot) => host.applyStartupSnapshot(snapshot),
      },
    });

    try {
      const refreshed = await coordinator.refreshModels(PROFILE_ID);
      expect(refreshed.models.map(({ model_id }) => model_id)).toEqual([nextModelId]);
      expect(settings.current().agent_defaults).toEqual({ reasoning_mode: "deep" });
      expect(settings.current().defaults).toEqual({});

      const current = host.retainCurrent();
      try {
        expect(current.snapshot_id).toBe(settings.current().snapshot_id);
        expect(() => current.resolveText(selection)).toThrow();
      } finally {
        current.release();
      }
      await expect(active.resolveText(selection).generate({
        correlation_id: "correlation_00000000000000000000000000",
        max_output_tokens: 64,
        prompt: "Status",
        response_format: "text",
        selection,
        task_id: "task_00000000000000000000000000",
        temperature: 0,
      }, signal)).resolves.toMatchObject({ response: "Ready" });
      expect(authorizedSnapshots).toEqual([settings.current().snapshot_id, oldSnapshot.snapshot_id]);
      expect(textRequests.map(({ credential }) => credential?.credential_ref)).toEqual([CREDENTIAL_REF]);
    } finally {
      active.release();
      host.dispose();
    }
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
