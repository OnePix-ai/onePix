import type {
  ProviderConfigSnapshot,
  ProviderProfileDraft,
  ProviderSnapshotId,
  SafeProviderProfile,
} from "@onepix/model-ports";
import { describe, expect, it } from "vitest";

import { ProviderConfigurationCoordinator } from
  "../src/main/provider-configuration-coordinator.js";

const OLD_SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as ProviderSnapshotId;
const NEW_SNAPSHOT_ID = `provider_snapshot_${"b".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;

const PROFILE: SafeProviderProfile = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  credential_ref: CREDENTIAL_REF,
  display_name: "OpenAI-compatible Text",
  enabled: true,
  limits: {
    concurrency: 2,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 3,
    retry_base_delay_ms: 250,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 60_000,
  },
  models: [{
    adapter: { id: "openai-compatible", version: "1.0.0" },
    capabilities: ["text"],
    input_modalities: ["text"],
    model_id: "gpt-4.1-mini",
    output_modalities: ["text", "json"],
    parameter_schema: {},
    provider_id: "openai-compatible",
    verified: true,
    version: "2025-04-14",
  }],
  endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
  profile_id: PROFILE_ID,
  provider_id: "openai-compatible",
};

const DRAFT: ProviderProfileDraft = { ...PROFILE };

function snapshot(
  snapshotId: ProviderSnapshotId,
  profile: SafeProviderProfile = PROFILE,
): ProviderConfigSnapshot {
  return {
    defaults: {
      text: { model_id: "gpt-4.1-mini", provider_id: "openai-compatible" },
    },
    profiles: [profile],
    revision: snapshotId === OLD_SNAPSHOT_ID ? 1 : 2,
    schema_version: 2,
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
    commitFailure: undefined as Error | undefined,
    async commitPrepared() {
      events.push("settings.commit");
      if (this.commitFailure !== undefined) throw this.commitFailure;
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
  };
  const utility = {
    activateFailure: undefined as Error | undefined,
    prepareFailure: undefined as Error | undefined,
    recoveryFailure: undefined as Error | undefined,
    activeSnapshotId: () => activeSnapshotId,
    setActiveSnapshotId(value: ProviderSnapshotId) {
      activeSnapshotId = value;
    },
    async activatePrepared() {
      events.push("utility.activate");
      if (this.activateFailure !== undefined) throw this.activateFailure;
      activeSnapshotId = NEW_SNAPSHOT_ID;
      return { snapshot_id: NEW_SNAPSHOT_ID };
    },
    async discardPrepared() {
      events.push("utility.discard");
    },
    async prepareSnapshot() {
      events.push("utility.prepare");
      if (this.prepareFailure !== undefined) throw this.prepareFailure;
      return { prepared_id: "utility-candidate", snapshot_id: NEW_SNAPSHOT_ID };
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

describe("ProviderConfigurationCoordinator", () => {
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
