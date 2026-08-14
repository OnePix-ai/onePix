import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type CredentialResolverPort,
  ProviderOperationError,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  OpenAiCompatibleTextAdapter,
  ProviderConcurrencyRegistry,
  ProviderHttpTransport,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters/node";
import {
  createFixtureEndpointPolicy,
  startProviderFixtureServer,
  type ProviderFixtureResponse,
  type ProviderFixtureServer,
} from "@onepix/testing/provider-fixture";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;
const MODEL = {
  adapter: ADAPTER,
  capabilities: ["text"],
  input_modalities: ["text"],
  model_id: "fixture-text-model",
  output_modalities: ["text", "json"],
  parameter_schema: {},
  provider_id: "fixture-provider",
  verified: true,
  version: "2026-07-28",
} as const;
const REQUEST: TextGenerationRequest = {
  correlation_id: "correlation_01j00000000000000000000000",
  max_output_tokens: 64,
  prompt: "Private fixture prompt",
  response_format: "text",
  selection: {
    model_id: MODEL.model_id,
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: MODEL.provider_id,
  },
  task_id: "task_01j00000000000000000000000",
  temperature: 0,
};
const CLOCK: ProviderSemaphoreClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const openServers = new Set<ProviderFixtureServer>();

afterEach(async () => {
  await Promise.all([...openServers].map(async (server) => {
    openServers.delete(server);
    await server.close();
  }));
  vi.useRealTimers();
});

function profileFor(
  origin: string,
  overrides: Partial<SafeProviderProfileV4["limits"]> = {},
): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "fixture-text",
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Fixture Text",
    enabled: true,
    limits: {
      concurrency: 1,
      connect_timeout_ms: 2_000,
      first_byte_timeout_ms: 2_000,
      idle_timeout_ms: 2_000,
      max_attempts: 1,
      retry_base_delay_ms: 10,
      retry_max_delay_ms: 20,
      total_timeout_ms: 5_000,
      ...overrides,
    },
    models: [MODEL],
    endpoint: { kind: "https", origin, proxy: null },
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: MODEL.provider_id,
    result_origins: [origin],
    template_id: "openai-compatible",
    template_version: 1,
  };
}

const credentialResolver: CredentialResolverPort = {
  async resolve() {
    return Object.freeze({
      async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
        const secret = new TextEncoder().encode("fixture-credential-value");
        try {
          return await consumer(secret);
        } finally {
          secret.fill(0);
        }
      },
    });
  },
};

async function fixtureFor(
  responses: readonly ProviderFixtureResponse[],
  path = "/v1/chat/completions",
  method: "GET" | "POST" = "POST",
): Promise<ProviderFixtureServer> {
  const fixture = await startProviderFixtureServer({
    routes: [{ method, path, responses }],
  });
  openServers.add(fixture);
  return fixture;
}

function adapterFor(
  fixture: ProviderFixtureServer,
  limits: Partial<SafeProviderProfileV4["limits"]> = {},
) {
  const profile = profileFor(fixture.origin, limits);
  const http = new ProviderHttpTransport({
    credentialResolver,
    endpointPolicy: createFixtureEndpointPolicy(fixture.origin),
  });
  return new OpenAiCompatibleTextAdapter(profile, MODEL, {
    clock: CLOCK,
    concurrency: new ProviderConcurrencyRegistry(CLOCK),
    http,
    snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
  });
}

function completion(content = "Quiet city") {
  return {
    choices: [{
      finish_reason: "stop",
      index: 0,
      message: { content, role: "assistant" },
    }],
    model: MODEL.model_id,
  };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderOperationError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderOperationError);
  return error as ProviderOperationError;
}

describe("OpenAI-compatible HTTP contract", () => {
  it("uses the real authenticated transport and sends the exact bounded request", async () => {
    const fixture = await fixtureFor([{ json: completion(), status: 200 }]);
    const { withProviderHttpTransportRequestObserver } = await import(
      "../../packages/provider-adapters/src/internal/provider-http-transport-test-seam.js"
    );
    const observed: Array<{ readonly idempotent: boolean; readonly method: string }> = [];
    const profile = profileFor(fixture.origin);
    const http = new ProviderHttpTransport(withProviderHttpTransportRequestObserver({
      credentialResolver,
      endpointPolicy: createFixtureEndpointPolicy(fixture.origin),
    }, (request) => observed.push(request)));
    const adapter = new OpenAiCompatibleTextAdapter(profile, MODEL, {
      clock: CLOCK,
      concurrency: new ProviderConcurrencyRegistry(CLOCK),
      http,
      snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
    });

    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({
      response: "Quiet city",
      response_format: "text",
    });

    const expectedBody = JSON.stringify({
      max_tokens: REQUEST.max_output_tokens,
      messages: [{ content: REQUEST.prompt, role: "user" }],
      model: REQUEST.selection.model_id,
      n: 1,
      stream: false,
      temperature: REQUEST.temperature,
    });
    expect(fixture.requests()).toEqual([{
      authorization_configured: true,
      body_sha256: createHash("sha256").update(expectedBody).digest("hex"),
      body_size: Buffer.byteLength(expectedBody),
      content_type: "application/json",
      method: "POST",
      path: "/v1/chat/completions",
    }]);
    expect(observed).toEqual([{ idempotent: false, method: "POST" }]);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
    [502, "UPSTREAM_UNAVAILABLE", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
    [504, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i to %s", async (status, code, retryable) => {
    const fixture = await fixtureFor([{ json: { error: "fixture" }, status }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure).toMatchObject({ code, retryable });
  });

  it.each([
    ["valid", "2", 2_000],
    ["invalid", "soon", undefined],
    ["invalid IMF-date", "Mon, 29 Jul 2026 00:00:00 GMT", undefined],
    ["oversized", "9".repeat(100), undefined],
  ] as const)("validates %s Retry-After", async (_name, retryAfter, expected) => {
    const fixture = await fixtureFor([{
      headers: { "retry-after": retryAfter },
      json: { error: "fixture" },
      status: 429,
    }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure.code).toBe("RATE_LIMITED");
    if (expected === undefined) expect(error.failure).not.toHaveProperty("retry_after_ms");
    else expect(error.failure.retry_after_ms).toBe(expected);
  });

  it("maps close-before-headers to retryable network unavailability", async () => {
    const fixture = await fixtureFor([
      { close_before_headers: true },
      { json: completion("must not run"), status: 200 },
    ]);
    const error = await failureOf(
      adapterFor(fixture, { max_attempts: 3 }).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure).toMatchObject({ code: "NETWORK_UNAVAILABLE", retryable: true });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("maps a partial response close without retaining partial bytes", async () => {
    const fixture = await fixtureFor([
      {
        chunks: [{
          bytes: new TextEncoder().encode('{"secret":"partial-upstream-secret"'),
          close_after: true,
          delay_ms: 0,
        }],
        status: 200,
      },
      { json: completion("must not run"), status: 200 },
    ]);
    const error = await failureOf(
      adapterFor(fixture, { max_attempts: 3 }).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure.code).toBe("NETWORK_UNAVAILABLE");
    expect(JSON.stringify(error)).not.toContain("partial-upstream-secret");
    expect(fixture.requests()).toHaveLength(1);
  });

  it("maps a stalled body to TIMEOUT", async () => {
    const fixture = await fixtureFor([
      {
        chunks: [{ bytes: new TextEncoder().encode("{"), delay_ms: 0 }],
        stall_body: true,
        status: 200,
      },
      { json: completion("must not run"), status: 200 },
    ]);
    const error = await failureOf(adapterFor(fixture, {
      idle_timeout_ms: 20,
      max_attempts: 3,
      total_timeout_ms: 100,
    }).generate(REQUEST, new AbortController().signal));
    expect(error.failure).toMatchObject({ code: "TIMEOUT", retryable: true });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("rejects an OpenAI JSON body larger than the adapter bound", async () => {
    const first = new Uint8Array(700_000).fill(0x20);
    const second = new Uint8Array(400_000).fill(0x20);
    const fixture = await fixtureFor([{
      chunks: [
        { bytes: first, delay_ms: 0 },
        { bytes: second, delay_ms: 0 },
      ],
      status: 200,
    }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure).toMatchObject({ code: "OUTPUT_INVALID", retryable: false });
  });

  it.each([
    ["malformed JSON", new TextEncoder().encode('{"choices":[')],
    ["fatal UTF-8", new Uint8Array([0xc3, 0x28])],
    ["duplicate sensitive key", new TextEncoder().encode(
      '{"authorization":"first-secret","authorization":"second-secret"}',
    )],
  ])("rejects %s from the real transport", async (_name, raw) => {
    const fixture = await fixtureFor([{ raw, status: 200 }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure).toMatchObject({ code: "OUTPUT_INVALID", retryable: false });
    expect(error.failure.detail).toBe("Provider output was invalid");
  });

  it("propagates cancellation during an in-flight request", async () => {
    const fixture = await fixtureFor([{
      delay_headers_ms: 200,
      json: completion(),
      status: 200,
    }]);
    const controller = new AbortController();
    const pending = adapterFor(fixture, {
      first_byte_timeout_ms: 500,
      total_timeout_ms: 500,
    }).generate(REQUEST, controller.signal);
    await fixture.waitForRequests(1, { timeoutMs: 1_000 });
    controller.abort();

    const error = await failureOf(pending);
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "CANCELLED",
      correlation_id: REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "cancel",
      provider_id: MODEL.provider_id,
      retryable: false,
    });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("propagates probe identity during concrete GET retry backoff cancellation", async () => {
    const fixture = await fixtureFor([
      { headers: { "retry-after": "1" }, json: { error: "limited" }, status: 429 },
      { json: { data: [{ id: MODEL.model_id, object: "model" }], object: "list" }, status: 200 },
    ], "/v1/models", "GET");
    const controller = new AbortController();
    const pending = adapterFor(fixture, {
      max_attempts: 2,
      retry_base_delay_ms: 1_000,
      retry_max_delay_ms: 1_000,
      total_timeout_ms: 2_000,
    }).testConnection(controller.signal);
    await fixture.waitForRequests(1, { timeoutMs: 1_000 });
    controller.abort();

    const error = await failureOf(pending);
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "CANCELLED",
      correlation_id: "correlation_00000000000000000000000000",
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "cancel",
      provider_id: MODEL.provider_id,
      retryable: false,
    });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("enforces the total deadline across request and retry", async () => {
    vi.useFakeTimers();
    const fixture = await fixtureFor([{
      delay_headers_ms: 100,
      json: completion(),
      status: 200,
    }]);
    const pending = adapterFor(fixture, {
      first_byte_timeout_ms: 200,
      total_timeout_ms: 20,
    }).generate(REQUEST, new AbortController().signal);
    const failure = failureOf(pending);
    await fixture.waitForRequests(1, { timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(20);

    const error = await failure;
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "TIMEOUT",
      correlation_id: REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "connect",
      provider_id: MODEL.provider_id,
      retryable: true,
    });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("preserves transport rejection for a cross-origin redirect without following it", async () => {
    const fixture = await fixtureFor([{
      headers: { location: "http://127.0.0.1:1/v1/chat/completions" },
      json: {},
      status: 307,
    }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    expect(error.failure).toMatchObject({ code: "UPSTREAM_REJECTED", retryable: false });
    expect(fixture.requests()).toHaveLength(1);
  });

  it("never exposes upstream body keys, machine paths, signed URLs, endpoint, prompt, or credential", async () => {
    const body = {
      authorization: "Bearer upstream-secret-value",
      path: "/Users/private/provider.json",
      url: "https://signed.invalid/file?X-Amz-Signature=secret",
    };
    const fixture = await fixtureFor([{ json: body, status: 400 }]);
    const error = await failureOf(
      adapterFor(fixture).generate(REQUEST, new AbortController().signal),
    );
    const serialized = JSON.stringify(error);

    expect(error.failure).toMatchObject({ code: "UPSTREAM_REJECTED", retryable: false });
    for (const forbidden of [
      "authorization",
      "/Users/private/provider.json",
      "X-Amz-Signature",
      fixture.origin,
      REQUEST.prompt,
      "fixture-credential-value",
      "/v1/chat/completions",
    ]) expect(serialized).not.toContain(forbidden);
  });

  it("probes only authenticated Models and requires exact model presence", async () => {
    const fixture = await fixtureFor([{
      json: { data: [{ id: MODEL.model_id, object: "model" }], object: "list" },
      status: 200,
    }], "/v1/models", "GET");
    const profile = profileFor(fixture.origin);
    const http = new ProviderHttpTransport({
      credentialResolver,
      endpointPolicy: createFixtureEndpointPolicy(fixture.origin),
    });
    const adapter = new OpenAiCompatibleTextAdapter(profile, MODEL, {
      clock: CLOCK,
      concurrency: new ProviderConcurrencyRegistry(CLOCK),
      http,
      snapshot_id: `provider_snapshot_${"c".repeat(64)}`,
    });

    await expect(adapter.testConnection(new AbortController().signal)).resolves.toBeUndefined();
    expect(fixture.requests()).toEqual([expect.objectContaining({
      authorization_configured: true,
      body_size: 0,
      method: "GET",
      path: "/v1/models",
    })]);
  });
});
