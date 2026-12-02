import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import type { UtilityCommand, UtilityEvent } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  ProviderUtilityClient,
  type ProviderUtilityClientSupervisor,
  type ProviderUtilityClientTimer,
} from "../src/main/provider-utility-client.js";

const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 1,
  agent_defaults: {},
  schema_version: 6,
});
const SNAPSHOT_B = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 2,
  agent_defaults: {},
  schema_version: 6,
});
const PREPARED_ID = "provider_prepared_01j00000000000000000000000";
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const REFRESH_MODELS = createProfileFromTemplate({
  alias: "OpenAI",
  profile_id: PROFILE_ID,
  template_id: "openai",
}).models;
const REFRESH_EVENT_MODELS = REFRESH_MODELS.map((model) => ({
  ...model,
  adapter: { ...model.adapter },
  capabilities: [...model.capabilities],
  input_modalities: [...model.input_modalities],
  output_modalities: [...model.output_modalities],
}));
const CREDENTIAL_REF = "credential_01j00000000000000000000000";
const WORKFLOW_AVAILABILITY = {
  mapping_required: 2,
  ready: 18,
  total: 21,
  unsupported_output: 1,
} as const;
const WORKFLOW_CATALOG = [{
  availability: "ready" as const,
  descriptor: {
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["image" as const],
    digest: "f".repeat(64),
    display_name: "Flux image",
    model_id: "workflow-runtime",
    parameter_schema: {},
    provider_id: "comfyui.local",
    supports_cancel: true,
    version: "1.0.0",
    workflow_id: "image-flux",
  },
}];
const I2V_CATALOG = [{
  display_name: "wan2.7-i2v (DashScope)",
  selection: {
    model_id: "wan2.7-i2v",
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
  },
  source: "direct" as const,
}];
const ACTION_TRANSFER_CATALOG = [{
  display_name: "wan2.7-videoedit (DashScope)",
  selection: {
    model_id: "wan2.7-videoedit",
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
  },
  source: "direct" as const,
}];
const VOICE_CATALOG = {
  model_id: "eleven_multilingual_v2",
  profile_id: PROFILE_ID,
  provider_id: "elevenlabs",
  revision: 1,
  schema_version: 1,
  stale: false,
  voices: [{
    display_name: "Narrator",
    locales: ["en-US"],
    model_id: "eleven_multilingual_v2",
    profile_id: PROFILE_ID,
    provider_id: "elevenlabs",
    verified: true,
    voice_id: "voice-a",
  }],
} as const;

class ManualTimer implements ProviderUtilityClientTimer {
  readonly scheduled: Array<{ callback: () => void; cleared: boolean; id: number; deadline: number }> = [];
  #nextId = 1;
  #now = 0;
  clearTimeout(handle: unknown): void {
    const timer = this.scheduled.find(({ id }) => id === handle);
    if (timer !== undefined) timer.cleared = true;
  }
  runNext(): void {
    const timer = this.scheduled.find(({ cleared }) => !cleared);
    if (timer === undefined) throw new Error("No timer scheduled");
    timer.cleared = true;
    timer.callback();
  }
  advanceBy(milliseconds: number): void {
    const end = this.#now + milliseconds;
    for (;;) {
      const next = this.scheduled.filter(timer => !timer.cleared && timer.deadline <= end)
        .sort((left, right) => left.deadline - right.deadline)[0];
      if (next === undefined) break;
      this.#now = next.deadline;
      next.cleared = true;
      next.callback();
    }
    this.#now = end;
  }
  get now(): number { return this.#now; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.#nextId++;
    this.scheduled.push({ callback, cleared: false, id, deadline: this.#now + delayMs });
    return id;
  }
}

class FakeSupervisor implements ProviderUtilityClientSupervisor {
  autoReadyOnRestart = true;
  readonly commands: UtilityCommand[] = [];
  readonly disposedListeners = new Set<() => void>();
  readonly eventListeners = new Set<(event: UtilityEvent) => void>();
  readonly readyListeners = new Set<() => void>();
  restarts = 0;
  readonly removalFences: string[] = [];

  emit(event: UtilityEvent): void {
    for (const listener of [...this.eventListeners]) listener(event);
  }
  generationDisposed(): void {
    for (const listener of [...this.disposedListeners]) listener();
  }
  generationReady(): void {
    for (const listener of [...this.readyListeners]) listener();
  }
  onGenerationDisposed(listener: () => void): () => void {
    this.disposedListeners.add(listener);
    return () => this.disposedListeners.delete(listener);
  }
  onGenerationReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }
  protectProviderRemoval(reservationId: string): void {
    this.removalFences.push(`protect:${reservationId}`);
  }
  releaseProviderRemoval(reservationId: string): void {
    this.removalFences.push(`release:${reservationId}`);
  }
  request(command: UtilityCommand): void {
    this.commands.push(command);
  }
  restart(): void {
    this.restarts += 1;
    this.generationDisposed();
    if (this.autoReadyOnRestart) queueMicrotask(() => this.generationReady());
  }
  subscribe(listener: (event: UtilityEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }
}

function harness(ids: readonly string[] = [
  "provider_request_01j00000000000000000000000",
  "provider_request_01j00000000000000000000001",
  "provider_request_01j00000000000000000000002",
  "provider_request_01j00000000000000000000003",
  "provider_request_01j00000000000000000000004",
  "provider_request_01j00000000000000000000005",
], requestTimeoutMs = 5_000) {
  const supervisor = new FakeSupervisor();
  const timer = new ManualTimer();
  let index = 0;
  let currentSnapshot = SNAPSHOT;
  const client = new ProviderUtilityClient({
    clock: { now: () => new Date(Date.parse("2026-07-29T00:00:00.000Z") + timer.now) },
    currentSnapshot: () => currentSnapshot,
    nextRequestId: () => ids[index++] ?? ids.at(-1)!,
    requestTimeoutMs,
    supervisor,
    timer,
  });
  return {
    client,
    setCurrentSnapshot(snapshot: typeof SNAPSHOT): void {
      currentSnapshot = snapshot;
    },
    supervisor,
    timer,
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

async function markReady(
  client: ProviderUtilityClient,
  supervisor: FakeSupervisor,
  snapshotId = SNAPSHOT.snapshot_id,
): Promise<void> {
  const activating = client.activatePrepared(PREPARED_ID);
  const command = supervisor.commands.at(-1)!;
  supervisor.emit({
    request_id: command.request_id,
    schema_version: 1,
    snapshot_id: snapshotId,
    timestamp: "2026-07-29T00:00:00.000Z",
    type: "provider.activated",
  });
  await activating;
}

describe("ProviderUtilityClient", () => {
  it.each([1, 21, 256])("allows a delayed complete refresh of %s original RunningHub sources", async sourceCount => {
    const { client, supervisor, timer } = harness();
    const profile = createProfileFromTemplate({ alias: "RunningHub", profile_id: PROFILE_ID, template_id: "runninghub" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    let completed = false;
    const pending = client.prepareWorkflowRefresh(PROFILE_ID, snapshot).then(value => { completed = true; return value; }, error => { completed = true; return error; });
    const command = supervisor.commands.at(-1)!;
    timer.advanceBy(10_000);
    supervisor.emit({ request_id: command.request_id, schema_version: 1, timestamp: "2026-07-29T00:00:10.000Z", type: "provider.workflow-refresh-started", profile_id: PROFILE_ID, snapshot_id: snapshot.snapshot_id, workload: { source_count: sourceCount, concurrency: 4 } });
    timer.advanceBy(sourceCount === 1 ? 65_000 : sourceCount === 21 ? 350_000 : 3_800_000);
    await settle();
    expect(completed).toBe(false);
    supervisor.emit({ request_id: command.request_id, schema_version: 1, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.workflow-refreshed", profile_id: PROFILE_ID, snapshot_id: snapshot.snapshot_id, prepared_id: PREPARED_ID, workflow_availability: WORKFLOW_AVAILABILITY });
    await expect(pending).resolves.toMatchObject({ prepared_id: PREPARED_ID });
    client.dispose();
  });

  it("anchors a workflow batch deadline to dispatch and ignores mismatched or duplicate startup events", async () => {
    const { client, supervisor, timer } = harness();
    const profile = createProfileFromTemplate({ alias: "RunningHub", profile_id: PROFILE_ID, template_id: "runninghub" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    let completed = false;
    const pending = client.prepareWorkflowRefresh(PROFILE_ID, snapshot).catch(error => { completed = true; return error; });
    const command = supervisor.commands.at(-1)!;
    const started = { request_id: command.request_id, schema_version: 1 as const, timestamp: "2026-07-29T00:00:10.000Z", type: "provider.workflow-refresh-started" as const, profile_id: PROFILE_ID, snapshot_id: snapshot.snapshot_id, workload: { source_count: 21, concurrency: 4 } };
    timer.advanceBy(10_000);
    supervisor.emit({ ...started, snapshot_id: SNAPSHOT.snapshot_id, workload: { ...started.workload, source_count: 1 } });
    supervisor.emit(started);
    timer.advanceBy(190_000);
    supervisor.emit({ ...started, workload: { ...started.workload, source_count: 25 } });
    // Twenty-one sources at concurrency four need six provider deadlines.
    const deadlineMs = 6 * profile.limits.total_timeout_ms + 30_000;
    timer.advanceBy(deadlineMs - timer.now - 1);
    await settle();
    expect(completed).toBe(false);
    timer.advanceBy(1);
    await settle();
    expect(completed).toBe(true);
    await expect(pending).resolves.toMatchObject({ code: "PROVIDER_UTILITY_TIMEOUT" });
    client.dispose();
  });

  it("preserves a longer workflow transport allowance and cancels its waiter immediately", async () => {
    const { client, supervisor, timer } = harness(undefined, 300_000);
    const profile = createProfileFromTemplate({ alias: "RunningHub", profile_id: PROFILE_ID, template_id: "runninghub" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    const controller = new AbortController();
    let completed = false;
    const pending = client.prepareWorkflowRefresh(PROFILE_ID, snapshot, controller.signal).catch(error => { completed = true; return error; });
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({ request_id: command.request_id, schema_version: 1, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.workflow-refresh-started", profile_id: PROFILE_ID, snapshot_id: snapshot.snapshot_id, workload: { source_count: 1, concurrency: 4 } });
    timer.advanceBy(500_000);
    await settle();
    expect(completed).toBe(false);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ code: "CANCELLED" });
    client.dispose();
  });

  it("does not revive a workflow refresh from an old Utility generation", async () => {
    const { client, supervisor } = harness();
    const profile = createProfileFromTemplate({ alias: "RunningHub", profile_id: PROFILE_ID, template_id: "runninghub" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    const pending = client.prepareWorkflowRefresh(PROFILE_ID, snapshot).catch(error => error);
    const command = supervisor.commands.at(-1)!;
    supervisor.generationDisposed();
    supervisor.emit({ request_id: command.request_id, schema_version: 1, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.workflow-refresh-started", profile_id: PROFILE_ID, snapshot_id: snapshot.snapshot_id, workload: { source_count: 21, concurrency: 4 } });
    await expect(pending).resolves.toMatchObject({ code: "PROVIDER_UTILITY_RESTARTED" });
    client.dispose();
  });

  it.each(["connection", "models", "voices"] as const)("waits for a valid %s reply through the selected provider deadline and transport settlement", async (operation) => {
    const { client, supervisor, timer, setCurrentSnapshot } = harness();
    const base = createProfileFromTemplate({ alias: "Slow provider", profile_id: PROFILE_ID, template_id: operation === "voices" ? "elevenlabs" : "openai" });
    const profile = { ...base, limits: { ...base.limits, total_timeout_ms: 180_000, first_byte_timeout_ms: 180_000, idle_timeout_ms: 180_000 } };
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    setCurrentSnapshot(snapshot);
    await markReady(client, supervisor, snapshot.snapshot_id);
    let completed = false;
    const pending = (operation === "connection"
      ? client.testConnection(PROFILE_ID, new AbortController().signal)
      : operation === "models" ? client.refreshModels(PROFILE_ID) : client.refreshVoices(PROFILE_ID, "eleven_multilingual_v2"))
      .then(value => { completed = true; return value; }, error => { completed = true; return error; });
    const command = supervisor.commands.at(-1)!;
    timer.advanceBy(190_000);
    await settle();
    expect(completed).toBe(false);
    const metadata = { request_id: command.request_id, schema_version: 1 as const, timestamp: "2026-07-29T00:00:00.000Z", profile_id: PROFILE_ID };
    if (operation === "connection") supervisor.emit({ ...metadata, type: "provider.tested", mode: "remote-safe", model_id: profile.models[0]!.model_id, provider_id: profile.provider_id });
    else if (operation === "models") supervisor.emit({ ...metadata, type: "provider.models-refreshed", models: REFRESH_EVENT_MODELS, stale: false });
    else supervisor.emit({ ...metadata, type: "provider.voices-refreshed", model_id: "eleven_multilingual_v2", catalog: VOICE_CATALOG, custom_voice_id_allowed: false });
    expect(await pending).not.toBeInstanceOf(Error);
    client.dispose();
  });

  it("still expires the selected provider connection after its original deadline and transport grace", async () => {
    const { client, supervisor, timer, setCurrentSnapshot } = harness();
    const profile = createProfileFromTemplate({ alias: "Slow provider", profile_id: PROFILE_ID, template_id: "aliyun-token-plan-personal" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    setCurrentSnapshot(snapshot);
    await markReady(client, supervisor, snapshot.snapshot_id);
    let completed = false;
    const pending = client.testConnection(PROFILE_ID, new AbortController().signal).catch(error => { completed = true; return error; });
    timer.advanceBy(profile.limits.total_timeout_ms + 30_000 - 1);
    await settle();
    expect(completed).toBe(false);
    timer.advanceBy(1);
    await settle();
    expect(completed).toBe(true);
    await expect(pending).resolves.toMatchObject({ code: "PROVIDER_UTILITY_TIMEOUT" });
    client.dispose();
  });

  it("preserves a larger caller transport allowance and immediate cancellation", async () => {
    const { client, supervisor, timer, setCurrentSnapshot } = harness(undefined, 300_000);
    const profile = createProfileFromTemplate({ alias: "Provider", profile_id: PROFILE_ID, template_id: "openai" });
    const snapshot = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 3, agent_defaults: {}, schema_version: 6 });
    setCurrentSnapshot(snapshot);
    await markReady(client, supervisor, snapshot.snapshot_id);
    const controller = new AbortController();
    const pending = client.testConnection(PROFILE_ID, controller.signal).catch(error => error);
    timer.advanceBy(200_000);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ code: "CANCELLED" });
    client.dispose();
  });

  const probeResult = {
    model_id: "selected-model",
    observation: {
      execution_fingerprint: "a".repeat(64), feature: "json_object", observed_at: "2026-10-22T00:00:00.000Z",
      reason: "verified-json-object", schema_version: 1, source: "probe", state: "supported",
    },
    profile_id: PROFILE_ID, schema_version: 1, snapshot_id: SNAPSHOT.snapshot_id,
  } as const;

  it("probes one exact model only when ready and preserves source snapshot and safe evidence", async () => {
    const { client, supervisor } = harness();
    await expect(client.probeModelCapabilities(PROFILE_ID, "selected-model", new AbortController().signal))
      .rejects.toMatchObject({ code: "PROVIDER_UTILITY_NOT_READY" });
    expect(supervisor.commands).toEqual([]);
    await markReady(client, supervisor);
    const result = client.probeModelCapabilities(PROFILE_ID, "selected-model", new AbortController().signal);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
      model_id: "selected-model", profile_id: PROFILE_ID,
      request_id: command.request_id, schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z", type: "provider.model-capability-probe",
    });
    supervisor.emit({ ...probeResult, request_id: command.request_id, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.model-capabilities-probed" });
    const resolved = await result;
    expect(resolved).toEqual(probeResult);
    expect(Object.isFrozen(resolved.observation)).toBe(true);
    client.dispose();
  });

  it.each([
    { model_id: "another-model" },
    { profile_id: "provider_profile_01j00000000000000000000001" },
    { snapshot_id: SNAPSHOT_B.snapshot_id },
    { observation: { ...probeResult.observation, raw_response: "secret" } },
  ])("rejects capability probe results outside exact request authority %j", async (override) => {
    const { client, supervisor } = harness();
    await markReady(client, supervisor);
    const result = client.probeModelCapabilities(PROFILE_ID, "selected-model", new AbortController().signal);
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({ ...probeResult, ...override, request_id: command.request_id, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.model-capabilities-probed" } as UtilityEvent);
    await expect(result).rejects.toMatchObject({ code: "PROVIDER_UTILITY_INVALID_RESPONSE" });
    client.dispose();
  });

  it("cancels the exact Utility probe on abort and ignores its late success", async () => {
    const { client, supervisor } = harness();
    await markReady(client, supervisor);
    const controller = new AbortController();
    const result = client.probeModelCapabilities(PROFILE_ID, "selected-model", controller.signal);
    const command = supervisor.commands.at(-1)!;
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: "CANCELLED" });
    expect(supervisor.commands.at(-1)).toEqual({
      request_id: command.request_id, schema_version: 1, timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.model-capability-probe-cancel",
    });
    supervisor.emit({ ...probeResult, request_id: command.request_id, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.model-capabilities-probed" });
    client.dispose();
  });

  it("cancels a timed-out Utility probe and rejects a probe whose source changed mid-call", async () => {
    const { client, supervisor, timer, setCurrentSnapshot } = harness();
    await markReady(client, supervisor);
    const result = client.probeModelCapabilities(PROFILE_ID, "selected-model", new AbortController().signal);
    const command = supervisor.commands.at(-1)!;
    timer.runNext();
    await expect(result).rejects.toMatchObject({ code: "PROVIDER_UTILITY_TIMEOUT" });
    expect(supervisor.commands.at(-1)?.type).toBe("provider.model-capability-probe-cancel");
    const changed = client.probeModelCapabilities(PROFILE_ID, "selected-model", new AbortController().signal);
    const changedCommand = supervisor.commands.at(-1)!;
    setCurrentSnapshot(SNAPSHOT_B);
    supervisor.emit({ ...probeResult, request_id: changedCommand.request_id, timestamp: "2026-07-29T00:00:00.000Z", type: "provider.model-capabilities-probed" });
    await expect(changed).rejects.toMatchObject({ code: "PROVIDER_UTILITY_INVALID_RESPONSE" });
    expect(command.type).toBe("provider.model-capability-probe");
    client.dispose();
  });

  it("correlates prepare, activate, discard, and test results", async () => {
    const { client, supervisor } = harness();
    const prepared = client.prepareSnapshot(SNAPSHOT);
    const prepare = supervisor.commands.at(-1)!;
    supervisor.emit({
      prepared_id: PREPARED_ID,
      request_id: prepare.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepared",
    });
    await expect(prepared).resolves.toEqual({ prepared_id: PREPARED_ID, snapshot_id: SNAPSHOT.snapshot_id });

    const activated = client.activatePrepared(PREPARED_ID);
    const activate = supervisor.commands.at(-1)!;
    supervisor.emit({
      request_id: activate.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.activated",
    });
    await expect(activated).resolves.toEqual({ snapshot_id: SNAPSHOT.snapshot_id });
    expect(client.isReady(SNAPSHOT.snapshot_id)).toBe(true);

    const discarded = client.discardPrepared(PREPARED_ID);
    const discard = supervisor.commands.at(-1)!;
    supervisor.emit({
      prepared_id: PREPARED_ID,
      request_id: discard.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.discarded",
    });
    await expect(discarded).resolves.toBeUndefined();

    const tested = client.testConnection(
      "provider_profile_01j00000000000000000000000",
      new AbortController().signal,
    );
    const test = supervisor.commands.at(-1)!;
    supervisor.emit({
      mode: "local-validation",
      model_id: "fixture-model",
      provider_id: "fixture-provider",
      request_id: test.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.tested",
    });
    await expect(tested).resolves.toEqual({
      mode: "local-validation",
      model_id: "fixture-model",
      provider_id: "fixture-provider",
    });
  });

  it("queries one opaque retained reference and returns only the boolean", async () => {
    const { client, supervisor } = harness();
    const profileReferenced = client.hasProfileReferences(PROFILE_ID);
    const profileCommand = supervisor.commands.at(-1)!;
    expect(profileCommand).toEqual({
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.profile-references",
    });
    supervisor.emit({
      referenced: true,
      request_id: profileCommand.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.profile-referenced",
    });
    await expect(profileReferenced).resolves.toBe(true);

    const credentialReferenced = client.hasCredentialReferences(CREDENTIAL_REF);
    const credentialCommand = supervisor.commands.at(-1)!;
    expect(credentialCommand).toMatchObject({
      credential_ref: CREDENTIAL_REF,
      type: "provider.credential-references",
    });
    supervisor.emit({
      referenced: false,
      request_id: credentialCommand.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.credential-referenced",
    });
    await expect(credentialReferenced).resolves.toBe(false);

    expect(profileCommand).not.toHaveProperty("task_ids");
    expect(credentialCommand).not.toHaveProperty("path");
    expect(credentialCommand).not.toHaveProperty("secret");
  });

  it("holds, renews, and releases an opaque Utility removal reservation", async () => {
    const { client, supervisor } = harness();
    const reserved = client.reserveProfileRemoval(PROFILE_ID);
    const reserveCommand = supervisor.commands.at(-1)!;
    expect(reserveCommand).toEqual({
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.profile-removal-reserve",
    });
    supervisor.emit({
      request_id: reserveCommand.request_id,
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-reserved",
    });
    await expect(reserved).resolves.toBe(
      "provider_removal_01j00000000000000000000000",
    );

    const renewed = client.renewRemovalReservation(
      "provider_removal_01j00000000000000000000000",
    );
    const renewCommand = supervisor.commands.at(-1)!;
    expect(renewCommand).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-renew",
    });
    supervisor.emit({
      request_id: renewCommand.request_id,
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-renewed",
    });
    await expect(renewed).resolves.toBeUndefined();

    const protectedLease = client.protectRemovalReservation(
      "provider_removal_01j00000000000000000000000",
    );
    const protectCommand = supervisor.commands.at(-1)!;
    expect(protectCommand).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-protect",
    });
    supervisor.emit({
      request_id: protectCommand.request_id,
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-protected",
    });
    await expect(protectedLease).resolves.toBeUndefined();
    expect(supervisor.removalFences).toEqual([
      "protect:provider_removal_01j00000000000000000000000",
    ]);

    const activated = client.activateRemovalPrepared(
      PREPARED_ID,
      "provider_removal_01j00000000000000000000000",
    );
    const activateCommand = supervisor.commands.at(-1)!;
    expect(activateCommand).toMatchObject({
      prepared_id: PREPARED_ID,
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-activate",
    });
    supervisor.emit({
      request_id: activateCommand.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.activated",
    });
    await expect(activated).resolves.toEqual({
      snapshot_id: SNAPSHOT.snapshot_id,
    });

    const released = client.releaseRemovalReservation(
      "provider_removal_01j00000000000000000000000",
    );
    const releaseCommand = supervisor.commands.at(-1)!;
    expect(releaseCommand).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-release",
    });
    supervisor.emit({
      request_id: releaseCommand.request_id,
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-released",
    });
    await expect(released).resolves.toBeUndefined();
    expect(supervisor.removalFences).toEqual([
      "protect:provider_removal_01j00000000000000000000000",
      "release:provider_removal_01j00000000000000000000000",
    ]);
    expect(JSON.stringify([
      reserveCommand,
      renewCommand,
      protectCommand,
      activateCommand,
      releaseCommand,
    ])).not.toMatch(
      /task_ids|snapshot|path|secret/u,
    );
  });

  it("does not reopen the Main fence when the client is disposed without an owner drain", async () => {
    const { client, supervisor } = harness();
    const protecting = client.protectRemovalReservation(
      "provider_removal_01j00000000000000000000000",
    );
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({
      request_id: command.request_id,
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-protected",
    });
    await protecting;

    client.dispose();
    expect(supervisor.removalFences).toEqual([
      "protect:provider_removal_01j00000000000000000000000",
    ]);
  });

  it("lists only safe connection capability metadata", async () => {
    const { client, supervisor } = harness();
    const listed = client.listConnectionCapabilities();
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({
      type: "provider.connection-capabilities",
    });
    supervisor.emit({
      capabilities: [{
        mode: "remote-safe",
        profile_id: PROFILE_ID,
      }],
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.connection-capabilities-listed",
    });

    await expect(listed).resolves.toEqual([{
      mode: "remote-safe",
      profile_id: PROFILE_ID,
    }]);
  });

  it("sends the exact workflow refresh command and accepts only its matching safe event", async () => {
    const { client, supervisor } = harness();
    const refreshing = client.prepareWorkflowRefresh(PROFILE_ID, SNAPSHOT_B);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      snapshot: SNAPSHOT_B,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-refresh",
    });
    supervisor.emit({
      prepared_id: PREPARED_ID,
      profile_id: PROFILE_ID,
      request_id: command.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT_B.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-refreshed",
      workflow_availability: WORKFLOW_AVAILABILITY,
    });

    await expect(refreshing).resolves.toEqual({
      prepared_id: PREPARED_ID,
      profile_id: PROFILE_ID,
      snapshot_id: SNAPSHOT_B.snapshot_id,
      workflow_availability: WORKFLOW_AVAILABILITY,
    });

    const mismatched = client.prepareWorkflowRefresh(PROFILE_ID, SNAPSHOT_B);
    const mismatchedCommand = supervisor.commands.at(-1)!;
    supervisor.emit({
      prepared_id: PREPARED_ID,
      profile_id: "provider_profile_01j00000000000000000000001",
      request_id: mismatchedCommand.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-refreshed",
      workflow_availability: WORKFLOW_AVAILABILITY,
    });

    await expect(mismatched).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_INVALID_RESPONSE",
      message: "Provider Utility request failed",
    });
  });

  it("sends only a profile ID for model refresh and validates the correlated safe catalog", async () => {
    const { client, supervisor } = harness();
    const refreshing = client.refreshModels(PROFILE_ID);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.model-refresh",
    });
    expect(JSON.stringify(command)).not.toMatch(
      /provider_id|endpoint|credential|secret|models|snapshot|path/u,
    );
    supervisor.emit({
      models: REFRESH_EVENT_MODELS,
      profile_id: PROFILE_ID,
      request_id: command.request_id,
      schema_version: 1,
      stale: false,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.models-refreshed",
    });

    await expect(refreshing).resolves.toEqual({
      models: REFRESH_EVENT_MODELS,
      profile_id: PROFILE_ID,
      stale: false,
    });

    const mismatched = client.refreshModels(PROFILE_ID);
    const mismatchedCommand = supervisor.commands.at(-1)!;
    supervisor.emit({
      models: REFRESH_EVENT_MODELS,
      profile_id: "provider_profile_01j00000000000000000000001",
      request_id: mismatchedCommand.request_id,
      schema_version: 1,
      stale: false,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.models-refreshed",
    });
    await expect(mismatched).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_INVALID_RESPONSE",
    });
  });

  it("sends exact profile and model voice commands and clones safe results", async () => {
    const { client, supervisor } = harness();
    const listing = client.listVoices(PROFILE_ID, VOICE_CATALOG.model_id);
    const listCommand = supervisor.commands.at(-1)!;
    expect(listCommand).toEqual({
      model_id: VOICE_CATALOG.model_id,
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.voice-list",
    });
    supervisor.emit({
      catalog: VOICE_CATALOG,
      custom_voice_id_allowed: false,
      model_id: VOICE_CATALOG.model_id,
      profile_id: PROFILE_ID,
      request_id: listCommand.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.voices-listed",
    });
    const listed = await listing;
    expect(listed).toEqual({
      catalog: VOICE_CATALOG,
      custom_voice_id_allowed: false,
    });
    expect(listed.catalog).not.toBe(VOICE_CATALOG);
    expect(Object.isFrozen(listed.catalog?.voices)).toBe(true);

    const refreshing = client.refreshVoices(PROFILE_ID, VOICE_CATALOG.model_id);
    const refreshCommand = supervisor.commands.at(-1)!;
    expect(refreshCommand).toMatchObject({
      model_id: VOICE_CATALOG.model_id,
      profile_id: PROFILE_ID,
      type: "provider.voice-refresh",
    });
    expect(JSON.stringify(refreshCommand)).not.toMatch(
      /provider_id|endpoint|credential|secret|voices|snapshot|path/u,
    );
    supervisor.emit({
      catalog: VOICE_CATALOG,
      custom_voice_id_allowed: false,
      model_id: VOICE_CATALOG.model_id,
      profile_id: PROFILE_ID,
      request_id: refreshCommand.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.voices-refreshed",
    });
    await expect(refreshing).resolves.toEqual({
      catalog: VOICE_CATALOG,
      custom_voice_id_allowed: false,
    });
  });

  it("deeply snapshots refreshed model parameter schemas before returning them", async () => {
    const { client, supervisor } = harness();
    const parameterSchema = {
      properties: {
        max_tokens: {
          maximum: 4_096,
          type: "integer",
        },
      },
      type: "object",
    };
    const refreshing = client.refreshModels(PROFILE_ID);
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({
      models: [{
        ...REFRESH_EVENT_MODELS[0]!,
        parameter_schema: parameterSchema,
      }],
      profile_id: PROFILE_ID,
      request_id: command.request_id,
      schema_version: 1,
      stale: false,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.models-refreshed",
    });

    const result = await refreshing;
    const returnedSchema = result.models[0]!.parameter_schema;
    expect(returnedSchema).not.toBe(parameterSchema);
    expect(Object.isFrozen(returnedSchema)).toBe(true);
    expect(Object.isFrozen(returnedSchema.properties)).toBe(true);
    expect(Object.isFrozen(
      (returnedSchema.properties as { readonly max_tokens: object }).max_tokens,
    )).toBe(true);

    parameterSchema.properties.max_tokens.maximum = 1;
    expect(returnedSchema).toEqual({
      properties: {
        max_tokens: {
          maximum: 4_096,
          type: "integer",
        },
      },
      type: "object",
    });
  });

  it("bounds strict parameter-schema snapshot work across the complete refreshed catalog", async () => {
    const { client, supervisor } = harness();
    const refreshing = client.refreshModels(PROFILE_ID);
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({
      models: Array.from({ length: 101 }, (_, index) => ({
        ...REFRESH_EVENT_MODELS[0]!,
        model_id: `catalog-model-${String(index).padStart(3, "0")}`,
        parameter_schema: {
          values: Array.from({ length: 1_000 }, () => 0),
        },
      })),
      profile_id: PROFILE_ID,
      request_id: command.request_id,
      schema_version: 1,
      stale: false,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.models-refreshed",
    });

    await expect(refreshing).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_INVALID_RESPONSE",
      message: "Provider Utility request failed",
    });
  });

  it("lists the active safe workflow catalog through one correlated Utility request", async () => {
    const { client, supervisor } = harness();
    const listing = client.listWorkflowCatalog();
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-catalog",
    });
    supervisor.emit({
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-cataloged",
      workflows: WORKFLOW_CATALOG,
    });

    await expect(listing).resolves.toEqual(WORKFLOW_CATALOG);
  });

  it("lists the active safe I2V catalog through one correlated Utility request", async () => {
    const { client, supervisor } = harness();
    const listing = client.listImageToVideoCapabilities();
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.i2v-catalog",
    });
    supervisor.emit({
      capabilities: I2V_CATALOG,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.i2v-cataloged",
    });

    await expect(listing).resolves.toEqual(I2V_CATALOG);
  });

  it("lists the active safe Action Transfer catalog through one correlated Utility request", async () => {
    const { client, supervisor } = harness();
    const listing = client.listActionTransferCapabilities();
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.action-transfer-catalog",
    });
    supervisor.emit({
      capabilities: ACTION_TRANSFER_CATALOG,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.action-transfer-cataloged",
    });

    await expect(listing).resolves.toEqual(ACTION_TRANSFER_CATALOG);
  });

  it("rejects duplicate request IDs, times out, and sanitizes Utility failures", async () => {
    const duplicate = harness(["provider_request_01j00000000000000000000000"]);
    const first = duplicate.client.prepareSnapshot(SNAPSHOT);
    await expect(duplicate.client.prepareSnapshot(SNAPSHOT)).rejects.toMatchObject({
      code: "PROVIDER_REQUEST_ID_REUSED",
      message: "Provider Utility request failed",
    });
    duplicate.timer.runNext();
    await expect(first).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_TIMEOUT",
      message: "Provider Utility request failed",
    });

    const failure = harness();
    const pending = failure.client.prepareSnapshot(SNAPSHOT);
    const command = failure.supervisor.commands.at(-1)!;
    failure.supervisor.emit({
      error: { code: "CONFIG_INVALID", message: "Provider operation failed" },
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.failed",
    });
    const error = await pending.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "CONFIG_INVALID", message: "Provider Utility request failed" });
    expect(JSON.stringify(error)).not.toContain("fixture.example");
  });

  it("clears readiness on generation disposal and reapplies the persisted snapshot on restart", async () => {
    const { client, supervisor } = harness();
    const restarted = client.restartAndApply(SNAPSHOT);
    expect(client.isReady(SNAPSHOT.snapshot_id)).toBe(false);
    expect(supervisor.restarts).toBe(1);
    await settle();

    const prepare = supervisor.commands.at(-1)!;
    expect(prepare).toMatchObject({ snapshot: SNAPSHOT, type: "provider.prepare" });
    supervisor.emit({
      prepared_id: PREPARED_ID,
      request_id: prepare.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepared",
    });
    await settle();
    const activate = supervisor.commands.at(-1)!;
    expect(activate).toMatchObject({ prepared_id: PREPARED_ID, type: "provider.activate" });
    supervisor.emit({
      request_id: activate.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.activated",
    });

    await expect(restarted).resolves.toEqual({ snapshot_id: SNAPSHOT.snapshot_id });
    expect(client.isReady(SNAPSHOT.snapshot_id)).toBe(true);
    supervisor.generationDisposed();
    expect(client.isReady(SNAPSHOT.snapshot_id)).toBe(false);
  });

  it("rejects a late readiness waiter after automatic startup reapply fails", async () => {
    const { client, supervisor } = harness();
    supervisor.generationReady();
    await settle();
    const prepare = supervisor.commands.at(-1)!;
    supervisor.emit({
      error: { code: "CONFIG_INVALID", message: "Provider operation failed" },
      request_id: prepare.request_id,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.failed",
    });
    await settle();

    const waiting = client.waitUntilReady(SNAPSHOT.snapshot_id);
    const outcome = await Promise.race([
      waiting.then(
        () => ({ state: "resolved" as const }),
        (error: unknown) => ({ error, state: "rejected" as const }),
      ),
      new Promise<{ state: "pending" }>((resolve) => {
        setImmediate(() => resolve({ state: "pending" }));
      }),
    ]);
    expect(outcome).toMatchObject({
      error: {
        code: "CONFIG_INVALID",
        message: "Provider Utility request failed",
      },
      state: "rejected",
    });
    client.dispose();
  });

  it("bounds restart readiness when no replacement generation becomes ready", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.autoReadyOnRestart = false;
    const restarting = client.restartAndApply(SNAPSHOT);

    timer.runNext();

    await expect(restarting).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_TIMEOUT",
      message: "Provider Utility request failed",
    });
    expect(client.isReady(SNAPSHOT.snapshot_id)).toBe(false);
  });

  it("times out only a stale waiter after a newer generation becomes ready", async () => {
    const { client, setCurrentSnapshot, supervisor, timer } = harness();
    const staleOutcome = client.waitUntilReady(SNAPSHOT.snapshot_id).catch(
      (error: unknown) => error,
    );
    setCurrentSnapshot(SNAPSHOT_B);
    supervisor.generationReady();
    await settle();

    const prepare = supervisor.commands.at(-1)!;
    supervisor.emit({
      prepared_id: PREPARED_ID,
      request_id: prepare.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT_B.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepared",
    });
    await settle();
    const activate = supervisor.commands.at(-1)!;
    supervisor.emit({
      request_id: activate.request_id,
      schema_version: 1,
      snapshot_id: SNAPSHOT_B.snapshot_id,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.activated",
    });
    await settle();
    expect(client.isReady(SNAPSHOT_B.snapshot_id)).toBe(true);

    timer.runNext();

    await expect(staleOutcome).resolves.toMatchObject({
      code: "PROVIDER_UTILITY_TIMEOUT",
      message: "Provider Utility request failed",
    });
    expect(client.activeSnapshotId()).toBe(SNAPSHOT_B.snapshot_id);
    expect(client.isReady(SNAPSHOT_B.snapshot_id)).toBe(true);
  });

  it("does not dispatch a connection test before persisted and active IDs match", async () => {
    const { client, supervisor } = harness();
    const testing = client.testConnection(
      "provider_profile_01j00000000000000000000000",
      new AbortController().signal,
    );

    await expect(testing).rejects.toMatchObject({
      code: "PROVIDER_UTILITY_NOT_READY",
      message: "Provider Utility request failed",
    });
    expect(supervisor.commands).toEqual([]);
  });

  it("cancels the caller wait without publishing unsafe state", async () => {
    const { client, supervisor } = harness();
    await markReady(client, supervisor);
    const controller = new AbortController();
    const pending = client.testConnection(
      "provider_profile_01j00000000000000000000000",
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Provider Utility request failed",
    });
  });
});
