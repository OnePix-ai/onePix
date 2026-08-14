import {
  ProviderOperationError,
  type CredentialLease,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
  type DirectMediaTaskRecovery,
  type ProviderAdapterRegistration,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
import { describe, expect, it } from "vitest";

import {
  UtilityProviderHost,
  type UtilityProviderHostDependencies,
} from "../src/utility/provider/host.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;
const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const DORMANT_PROFILE_ID =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;
const PREPARED_IDS = [
  "provider_prepared_01j00000000000000000000000",
  "provider_prepared_01j00000000000000000000001",
  "provider_prepared_01j00000000000000000000002",
  "provider_prepared_01j00000000000000000000003",
] as const;

function snapshot(revision: number, modelId = `fixture-text-${revision}`): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      text: {
        model_id: modelId,
        profile_id: PROFILE_ID,
        provider_id: "fixture-provider",
      },
    },
    profiles: [{
      adapter: ADAPTER,
      alias: "Fixture Text",
      config: {},
      credential_kind: "bearer",
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Fixture Text",
      enabled: true,
      limits: {
        concurrency: 1,
        connect_timeout_ms: 100,
        first_byte_timeout_ms: 100,
        idle_timeout_ms: 100,
        max_attempts: 1,
        retry_base_delay_ms: 1,
        retry_max_delay_ms: 1,
        total_timeout_ms: 100,
      },
      models: [{
        adapter: ADAPTER,
        capabilities: ["text"],
        input_modalities: ["text"],
        model_id: modelId,
        output_modalities: ["text", "json"],
        parameter_schema: {},
        provider_id: "fixture-provider",
        verified: true,
        version: "2026-07-29",
      }],
      endpoint: { kind: "https", origin: "https://fixture.example", proxy: null },
      profile_id: PROFILE_ID,
      provider_id: "fixture-provider",
      result_origins: ["https://fixture.example"],
      template_id: "openai-compatible",
      template_version: 1,
    }],
    revision,
    schema_version: 4,
  });
}

const SNAPSHOT_A = snapshot(1);
const SNAPSHOT_B = snapshot(2);
const DIRECT_PARAMETERS = createDirectMediaParameterValidator({});
const DIRECT_MODEL = Object.freeze({
  adapter: { id: "openai-image", version: "1.0.0" },
  capabilities: ["image" as const],
  input_modalities: ["text" as const, "image" as const],
  model_id: "gpt-image-2",
  output_modalities: ["image" as const],
  parameter_schema: DIRECT_PARAMETERS.parameter_schema,
  provider_id: "openai-image",
  verified: true,
  version: "2026-04-21",
});
const DIRECT_BINDING = createDirectMediaModelBinding({
  model: DIRECT_MODEL,
  parameters: DIRECT_PARAMETERS,
  profile_id: "provider_profile_01j00000000000000000000002",
  protocol: createDirectMediaProtocolBinding({
    adapter: DIRECT_MODEL.adapter,
    capability: "image",
    input_roles: ["reference_image"],
    model_id: DIRECT_MODEL.model_id,
    model_version: DIRECT_MODEL.version,
    operation: "openai-image",
    output_policy: "base64-only",
    protocol: "openai-image-v1-sync",
    provider_id: DIRECT_MODEL.provider_id,
    submission: "synchronous",
    supports_cancel: false,
    version: "1.0.0",
  }),
});
const DIRECT_PROFILE = Object.freeze({
  adapter: DIRECT_MODEL.adapter,
  alias: "OpenAI Image",
  config: {},
  credential_kind: "bearer" as const,
  credential_ref: "credential_01j00000000000000000000001",
  display_name: "OpenAI Image",
  enabled: true,
  endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null },
  limits: SNAPSHOT_A.profiles[0]!.limits,
  models: [DIRECT_MODEL],
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "openai-image",
  result_origins: [],
  template_id: "openai-image",
  template_version: 1,
} satisfies SafeProviderProfileV4);
const DIRECT_SNAPSHOT_A = createProviderConfigSnapshot({
  defaults: { image: {
    model_id: DIRECT_MODEL.model_id,
    profile_id: DIRECT_PROFILE.profile_id,
    provider_id: DIRECT_MODEL.provider_id,
  } },
  profiles: [DIRECT_PROFILE],
  revision: 20,
  schema_version: 4,
});
const DIRECT_SNAPSHOT_B = createProviderConfigSnapshot({
  defaults: DIRECT_SNAPSHOT_A.defaults,
  profiles: DIRECT_SNAPSHOT_A.profiles,
  revision: 21,
  schema_version: 4,
});
const INCOMPATIBLE_CREDENTIAL_SNAPSHOT = createProviderConfigSnapshot({
  defaults: SNAPSHOT_A.defaults,
  profiles: [{
    ...SNAPSHOT_A.profiles[0]!,
    credential_kind: "kling-access-secret",
  }],
  revision: 3,
  schema_version: 4,
});
const INVALID_SNAPSHOT = {
  ...SNAPSHOT_B,
  snapshot_id: SNAPSHOT_A.snapshot_id,
} as ProviderConfigSnapshot;

const { credential_ref: _fixtureCredential, ...DORMANT_BASE_PROFILE } =
  SNAPSHOT_A.profiles[0]!;
const DORMANT_RUNNINGHUB_PROFILE = {
  ...DORMANT_BASE_PROFILE,
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "RunningHub Workflows",
  display_name: "RunningHub Workflows",
  enabled: false,
  endpoint: { kind: "https", origin: "https://www.runninghub.cn", proxy: null },
  models: [{
    ...SNAPSHOT_A.profiles[0]!.models[0]!,
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "audio", "video"],
    model_id: "workflow-runtime",
    output_modalities: ["image", "audio", "video"],
    provider_id: "runninghub",
    verified: false,
    version: "1.0.0",
  }],
  profile_id: DORMANT_PROFILE_ID,
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
} as const;

const SNAPSHOT_WITH_DORMANT_RUNNINGHUB = createProviderConfigSnapshot({
  defaults: SNAPSHOT_A.defaults,
  profiles: [...SNAPSHOT_A.profiles, DORMANT_RUNNINGHUB_PROFILE],
  revision: 3,
  schema_version: 4,
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  clearTimeout(): void {}
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }
}

class ScriptedHttp {
  readonly requests: ProviderHttpRequest[] = [];
  operation: (
    request: ProviderHttpRequest,
    signal: AbortSignal,
  ) => Promise<ProviderHttpResponse> = async () => ({
    body: new TextEncoder().encode(JSON.stringify({
      data: [{ id: SNAPSHOT_A.profiles[0]!.models[0]!.model_id, object: "model" }],
      object: "list",
    })),
    headers: {},
    status: 200,
  });

  async request(request: ProviderHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(request);
    return this.operation(request, signal);
  }
}

const credentialResolver: CredentialResolverPort = {
  async resolve(): Promise<CredentialLease> {
    throw new Error("The transport seam owns this test boundary");
  },
};

function hostHarness(options: {
  clock?: ManualClock;
  http?: ScriptedHttp;
  removalReservations?: ProviderRemovalReservationBarrier;
} = {}) {
  const clock = options.clock ?? new ManualClock();
  const http = options.http ?? new ScriptedHttp();
  let idIndex = 0;
  let transportConstructions = 0;
  const dependencies: UtilityProviderHostDependencies = {
    clock,
    credentialResolver,
    createHttpTransport() {
      transportConstructions += 1;
      return http as unknown as ProviderHttpTransport;
    },
    ids: {
      preparedProviderRegistryId: () => PREPARED_IDS[idIndex++]!,
    },
    ...(options.removalReservations === undefined
      ? {}
      : { removalReservations: options.removalReservations }),
  };
  return {
    clock,
    host: new UtilityProviderHost(dependencies),
    http,
    transportConstructions: () => transportConstructions,
  };
}

function directRegistration(profile: SafeProviderProfileV4): ProviderAdapterRegistration {
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createImage() {
      throw new TypeError("Direct image execution is outside this host test");
    },
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities: Object.freeze(["image" as const]),
      config_schema_version: 1 as const,
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(["https" as const]),
    }),
    directMediaBindings: Object.freeze([DIRECT_BINDING]),
    dispose() {},
    models: profile.models,
    profile_id: profile.profile_id,
  });
}

function directHostHarness() {
  const clock = new ManualClock();
  const http = new ScriptedHttp();
  const lifecycle: string[] = [];
  let idIndex = 0;
  let recovered: DirectMediaTaskRecovery | undefined;
  const host = new UtilityProviderHost({
    clock,
    credentialResolver,
    createHttpTransport: () => http as unknown as ProviderHttpTransport,
    directMedia: {
      createRegistration(input) {
        lifecycle.push(`register:${input.snapshot.snapshot_id}:${input.profile.profile_id}`);
        recovered = input.recovery;
        return directRegistration(input.profile);
      },
      async recover(taskId, snapshotValue) {
        lifecycle.push(`recover:${taskId}:${snapshotValue.snapshot_id}`);
        return undefined;
      },
      validate(profile, snapshotValue) {
        lifecycle.push(`validate:${snapshotValue.snapshot_id}:${profile.profile_id}`);
      },
    },
    ids: {
      preparedProviderRegistryId: () => PREPARED_IDS[idIndex++]!,
    },
  });
  return { host, http, lifecycle, recovered: () => recovered };
}

describe("UtilityProviderHost", () => {
  it("tracks every retained/restored lease against a removal reservation", async () => {
    const reservations = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        async hasCredentialReferences() { return false; },
        async hasProfileReferences() { return false; },
      },
      reservationTimeoutMs: 5_000,
      timer: {
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      },
    });
    const { host } = hostHarness({ removalReservations: reservations });
    await host.applyStartupSnapshot(SNAPSHOT_A);

    const active = host.retainCurrent();
    await expect(reservations.reserveProfile(PROFILE_ID, []))
      .resolves.toEqual({ referenced: true });
    active.release();

    const reserved = await reservations.reserveProfile(PROFILE_ID, []);
    expect(reserved.referenced).toBe(false);
    expect(() => host.retainCurrent()).toThrow();
    await expect(host.restore(SNAPSHOT_A)).rejects.toThrow();

    reservations.release(reserved.reservation_id!);
    const restored = await host.restore(SNAPSHOT_A);
    restored.release();
  });

  it("prepares without activation and activates only the selected token", async () => {
    const { host } = hostHarness();
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    expect(host.currentSnapshotId()).toBeNull();
    await expect(host.activatePrepared(prepared.prepared_id)).resolves.toEqual({
      snapshot_id: SNAPSHOT_A.snapshot_id,
    });
    await expect(host.prepareSnapshot(INVALID_SNAPSHOT)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(host.currentSnapshotId()).toBe(SNAPSHOT_A.snapshot_id);
  });

  it("lists I2V capabilities only from the active immutable registry", async () => {
    const { host } = hostHarness();

    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
    await host.activatePrepared(prepared.prepared_id);
    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
  });

  it("lists Action Transfer capabilities only from the active immutable registry", async () => {
    const { host } = hostHarness();

    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
    await host.activatePrepared(prepared.prepared_id);
    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
  });

  it("discards before activation and rejects unknown, reused, and superseded IDs", async () => {
    const { host } = hostHarness();
    const discarded = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.discardPrepared(discarded.prepared_id)).resolves.toBeUndefined();
    await expect(host.activatePrepared(discarded.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });

    const superseded = await host.prepareSnapshot(SNAPSHOT_A);
    const current = await host.prepareSnapshot(SNAPSHOT_B);
    await expect(host.activatePrepared(superseded.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(host.activatePrepared("provider_prepared_01j00000000000000000000999"))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await host.activatePrepared(current.prepared_id);
    await expect(host.activatePrepared(current.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("starts with no Provider capability and performs no I/O while constructing or preparing", async () => {
    const { host, http, transportConstructions } = hostHarness();
    const initial = host.retainCurrent();
    expect(initial.catalog).toEqual([]);
    try {
      initial.resolveText({
        model_id: "none",
        profile_id: "provider_profile_01j00000000000000000000999",
        provider_id: "none",
      });
      throw new Error("Expected the empty Registry to reject Text resolution");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderOperationError);
      expect((error as ProviderOperationError).failure.code).toBe("CAPABILITY_UNAVAILABLE");
    }
    initial.release();

    await host.prepareSnapshot(SNAPSHOT_A);
    expect(transportConstructions()).toBeGreaterThan(0);
    expect(http.requests).toEqual([]);
  });

  it("activates unrelated providers beside dormant RunningHub without I/O or workflow execution", async () => {
    const { host, http } = hostHarness();

    await expect(host.applyStartupSnapshot(SNAPSHOT_WITH_DORMANT_RUNNINGHUB))
      .resolves.toEqual({
        snapshot_id: SNAPSHOT_WITH_DORMANT_RUNNINGHUB.snapshot_id,
      });

    expect(http.requests).toEqual([]);
    const lease = host.retainCurrent();
    expect(lease.catalog.map(({ model }) => model.provider_id)).toEqual([
      "fixture-provider",
      "runninghub",
    ]);
    expect(lease.workflow_catalog).toEqual([]);
    expect(() => lease.resolveWorkflow({
      model_id: "workflow-runtime",
      profile_id: DORMANT_PROFILE_ID,
      provider_id: "runninghub",
      workflow_id: "image-flux",
    }, "image-flux")).toThrow(ProviderOperationError);
    lease.release();
  });

  it("restores an old snapshot lease without replacing the active snapshot", async () => {
    const { host } = hostHarness();
    await host.applyStartupSnapshot(SNAPSHOT_A);
    await host.applyStartupSnapshot(SNAPSHOT_B);

    const restored = await host.restore(SNAPSHOT_A);
    expect(restored.snapshot_id).toBe(SNAPSHOT_A.snapshot_id);
    expect(host.currentSnapshotId()).toBe(SNAPSHOT_B.snapshot_id);
    restored.release();
  });

  it("runs zero-request local validation and returns only safe identity", async () => {
    const { host, http } = hostHarness();
    await host.applyStartupSnapshot(SNAPSHOT_A);

    await expect(host.listConnectionCapabilities()).resolves.toEqual([{
      mode: "local-validation",
      profile_id: PROFILE_ID,
    }]);

    await expect(host.testConnection(PROFILE_ID, new AbortController().signal))
      .resolves.toEqual({
        mode: "local-validation",
        model_id: SNAPSHOT_A.profiles[0]!.models[0]!.model_id,
        provider_id: "fixture-provider",
      });
    expect(http.requests).toHaveLength(0);
  });

  it("composes direct media without construction I/O and validates locally", async () => {
    const { host, http, lifecycle } = directHostHarness();

    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_A);
    await expect(host.listConnectionCapabilities()).resolves.toEqual([{
      mode: "local-validation",
      profile_id: DIRECT_PROFILE.profile_id,
    }]);
    await expect(host.testConnection(
      DIRECT_PROFILE.profile_id,
      new AbortController().signal,
    )).resolves.toEqual({
      mode: "local-validation",
      model_id: DIRECT_MODEL.model_id,
      provider_id: DIRECT_MODEL.provider_id,
    });

    expect(http.requests).toEqual([]);
    expect(lifecycle).toContain(
      `validate:${DIRECT_SNAPSHOT_A.snapshot_id}:${DIRECT_PROFILE.profile_id}`,
    );
  });

  it("retains old direct leases and requests recovery from the original snapshot", async () => {
    const { host, lifecycle, recovered } = directHostHarness();
    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_A);
    const oldLease = host.retainCurrent();
    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_B);

    expect(oldLease.snapshot_id).toBe(DIRECT_SNAPSHOT_A.snapshot_id);
    expect(oldLease.catalog.map(({ model }) => model.model_id)).toEqual([
      DIRECT_MODEL.model_id,
    ]);
    const restored = await host.restore(
      DIRECT_SNAPSHOT_A,
      "task_direct_media_host_recovery",
    );
    expect(restored.snapshot_id).toBe(DIRECT_SNAPSHOT_A.snapshot_id);
    expect(recovered()).toBeUndefined();
    expect(lifecycle).toContain(
      `recover:task_direct_media_host_recovery:${DIRECT_SNAPSHOT_A.snapshot_id}`,
    );

    restored.release();
    oldLease.release();
  });

  it("rejects pre-aborted local validation without HTTP", async () => {
    const cancelled = hostHarness();
    await cancelled.host.applyStartupSnapshot(SNAPSHOT_A);
    const controller = new AbortController();
    controller.abort();
    await expect(cancelled.host.testConnection(PROFILE_ID, controller.signal)).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Provider operation failed",
    });
    expect(cancelled.http.requests).toHaveLength(0);
  });

  it("cannot activate or locally validate an OpenAI-compatible non-bearer profile", async () => {
    const { host, http } = hostHarness();

    await expect(host.applyStartupSnapshot(INCOMPATIBLE_CREDENTIAL_SNAPSHOT))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(host.testConnection(PROFILE_ID, new AbortController().signal))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(host.currentSnapshotId()).toBeNull();
    expect(http.requests).toHaveLength(0);
  });
});
