import {
  ProviderOperationError,
  type CredentialLease,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  createProviderFailure,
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
      text: { model_id: modelId, provider_id: "fixture-provider" },
    },
    profiles: [{
      adapter: ADAPTER,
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
    }],
    revision,
    schema_version: 3,
  });
}

const SNAPSHOT_A = snapshot(1);
const SNAPSHOT_B = snapshot(2);
const INVALID_SNAPSHOT = {
  ...SNAPSHOT_B,
  snapshot_id: SNAPSHOT_A.snapshot_id,
} as ProviderConfigSnapshot;

const { credential_ref: _fixtureCredential, ...DORMANT_BASE_PROFILE } =
  SNAPSHOT_A.profiles[0]!;
const DORMANT_RUNNINGHUB_PROFILE = {
  ...DORMANT_BASE_PROFILE,
  adapter: { id: "runninghub", version: "1.0.0" },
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
} as const;

const SNAPSHOT_WITH_DORMANT_RUNNINGHUB = createProviderConfigSnapshot({
  defaults: SNAPSHOT_A.defaults,
  profiles: [...SNAPSHOT_A.profiles, DORMANT_RUNNINGHUB_PROFILE],
  revision: 3,
  schema_version: 3,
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

function hostHarness(options: { clock?: ManualClock; http?: ScriptedHttp } = {}) {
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
  };
  return {
    clock,
    host: new UtilityProviderHost(dependencies),
    http,
    transportConstructions: () => transportConstructions,
  };
}

function providerError(code: "NETWORK_UNAVAILABLE" | "UPSTREAM_REJECTED") {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: "Provider operation failed",
    phase: "connect",
    provider_id: "provider-core",
    retryable: code === "NETWORK_UNAVAILABLE",
  }));
}

describe("UtilityProviderHost", () => {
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
      initial.resolveText({ model_id: "none", provider_id: "none" });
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
    expect(lease.catalog.map(({ provider_id }) => provider_id)).toEqual([
      "fixture-provider",
      "runninghub",
    ]);
    expect(lease.workflow_catalog).toEqual([]);
    expect(() => lease.resolveWorkflow({
      model_id: "workflow-runtime",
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

  it("runs one bounded authenticated models probe and returns only safe identity", async () => {
    const { host, http } = hostHarness();
    await host.applyStartupSnapshot(SNAPSHOT_A);

    await expect(host.testConnection(PROFILE_ID, new AbortController().signal))
      .resolves.toEqual({
        model_id: SNAPSHOT_A.profiles[0]!.models[0]!.model_id,
        provider_id: "fixture-provider",
      });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      credential: {
        credential_ref: "credential_01j00000000000000000000000",
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: PROFILE_ID,
          provider_id: "fixture-provider",
        },
      },
      method: "GET",
      operation: "read",
      path: "/v1/models",
    });
    expect(http.requests[0]).not.toHaveProperty("body");
  });

  it("sanitizes probe failure, cancellation, and timeout", async () => {
    const failure = hostHarness();
    failure.http.operation = async () => { throw providerError("UPSTREAM_REJECTED"); };
    await failure.host.applyStartupSnapshot(SNAPSHOT_A);
    await expect(failure.host.testConnection(PROFILE_ID, new AbortController().signal))
      .rejects.toMatchObject({ code: "UPSTREAM_REJECTED", message: "Provider operation failed" });

    const cancelled = hostHarness();
    cancelled.http.operation = async (_request, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("private cancellation detail")), {
        once: true,
      });
    });
    await cancelled.host.applyStartupSnapshot(SNAPSHOT_A);
    const controller = new AbortController();
    const pending = cancelled.host.testConnection(PROFILE_ID, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Provider operation failed",
    });

    const timedOut = hostHarness();
    timedOut.http.operation = async () => {
      timedOut.clock.nowMs = 100;
      throw providerError("NETWORK_UNAVAILABLE");
    };
    await timedOut.host.applyStartupSnapshot(SNAPSHOT_A);
    await expect(timedOut.host.testConnection(PROFILE_ID, new AbortController().signal))
      .rejects.toMatchObject({ code: "TIMEOUT", message: "Provider operation failed" });
  });
});
