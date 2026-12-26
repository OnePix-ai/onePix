import { createPrivateKey } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as connectTcp, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  CredentialLease,
  CredentialPurpose,
  CredentialRef,
  CredentialResolverPort,
} from "@onepix/model-ports";
import { ProviderOperationError } from "@onepix/model-ports";
import {
  composeProviderRequestTarget,
  MAX_PROVIDER_REDIRECTS,
  MAX_PROVIDER_REQUEST_BODY_BYTES,
  MAX_PROVIDER_REQUEST_HEADER_BYTES,
  MAX_PROVIDER_RESPONSE_BODY_BYTES,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type ProviderHttpRequest,
  type ProviderLookup,
} from "@onepix/provider-adapters/node";
import { createTestOnlyProviderHttpGrant } from "../src/internal/test-only-provider-http-grant.js";
import { withProviderHttpTransportRequestExecutor, withProviderHttpTransportTestObserver } from "../src/internal/provider-http-transport-test-seam.js";
import { snapshotProviderHttpRequest } from "../src/node/http-transport.js";
import { encodeProviderTextBody } from "../src/http/text-request-body.js";

const openServers: Array<{ close(): Promise<void> }> = [];
const credentialRef = "credential_01j00000000000000000000000" as CredentialRef;
const credentialPurpose: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai",
};
const apiKeyCredentialPurpose: CredentialPurpose = {
  ...credentialPurpose,
  authorization: "api-key",
};

function bearerCredential() {
  return {
    credential_ref: credentialRef,
    placements: [{ kind: "bearer" }] as const,
    purpose: credentialPurpose,
  } as const;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(openServers.splice(0).map((server) => server.close()));
});

describe("provider HTTP DNS preflight", () => {
  const safe = { address: "93.184.216.34", family: 4 } as const;
  const mixed = [safe, { address: "198.18.0.42", family: 4 }] as const;
  const input: ProviderHttpRequest = {
    ...requestFor("https://provider.example"),
    method: "POST",
    operation: "non-idempotent-submit",
    credential: bearerCredential(),
    proxy: { origin: "http://127.0.0.1:10808" },
    limits: { ...requestFor("").limits, connect_timeout_ms: 3_000, total_timeout_ms: 4_000 },
  };

  function fixture(lookup: ProviderLookup) {
    const resolve = vi.fn(async () => observingLease("leased-secret"));
    const dispatch = vi.fn(async () => { throw new Error("simulated ambiguous send"); });
    const observations: unknown[] = [];
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor(
      withProviderHttpTransportTestObserver({
        credentialResolver: { resolve },
        endpointPolicy: new ProviderEndpointPolicy({ lookup }),
      }, selection => observations.push(selection)),
      dispatch,
    ));
    return { dispatch, observations, resolve, transport };
  }

  afterEach(() => { vi.useRealTimers(); });

  it("accepts a fresh fully public lookup for a canonical chat request", async () => {
    let attempts = 0;
    const { transport, dispatch, resolve } = fixture(async host => {
      if (host === "127.0.0.1") return [{ address: host, family: 4 }];
      return ++attempts === 1 ? mixed : [safe];
    });
    dispatch.mockResolvedValueOnce({
      body: (async function* () { yield new TextEncoder().encode("accepted"); })(),
      headers: {}, statusCode: 200,
    } as never);
    const { origin, path: _path, query: _query, ...common } = input;
    const target = composeProviderRequestTarget(origin, "/v1", "/chat/completions");
    const response = await transport.request({ ...common, target }, new AbortController().signal);
    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(response.body)).toBe("accepted");
    expect(attempts).toBe(2);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it.each(["request", "stream"])("rechecks a whole mixed answer set before a single proxied %s", async mode => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const { dispatch, observations, resolve, transport } = fixture(async host => {
      calls.push(host);
      if (host === "127.0.0.1") return [{ address: host, family: 4 }];
      if (calls.length === 1) return mixed;
      if (calls.length === 2) throw Object.assign(new Error("private resolver detail"), { code: "EAI_AGAIN" });
      return [{ address: "1.1.1.1", family: 4 }];
    });
    const signal = new AbortController().signal;
    const result = mode === "request" ? transport.request(input, signal)
      : transport.consumeStream(input, signal, async () => undefined);
    const failed = expect(result).rejects.toMatchObject({ failure: { code: "NETWORK_UNAVAILABLE" } });
    await vi.advanceTimersByTimeAsync(1);
    expect(resolve).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_900);
    await failed;
    expect(calls).toEqual(["provider.example", "provider.example", "provider.example", "127.0.0.1"]);
    expect(observations).toEqual([{
      kind: "proxy",
      target: { origin: input.origin, addresses: ["1.1.1.1"] },
      proxy: { origin: input.proxy?.origin, addresses: ["127.0.0.1"] },
    }]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["persistent mixed", mixed, 3, "CONFIG_INVALID", "provider_target_dns_rejected"],
    ["no records", [], 3, "NETWORK_UNAVAILABLE", "Provider operation failed"],
    ["direct", mixed, 1, "CONFIG_INVALID", "provider_target_dns_rejected"],
    ["private only", [mixed[1]], 1, "CONFIG_INVALID", "provider_target_dns_rejected"],
    ["malformed", [safe, { address: "bad", family: 4 }], 1, "CONFIG_INVALID", "provider_target_dns_rejected"],
    ["literal", mixed, 1, "CONFIG_INVALID", "provider_target_dns_rejected"],
    ["proxy", mixed, 2, "CONFIG_INVALID", "provider_proxy_dns_rejected"],
  ] as const)("does not dispatch for %s", async (kind, records, attempts, code, detail) => {
    vi.useFakeTimers();
    const lookup = vi.fn<ProviderLookup>(async host => kind === "proxy" && host === "provider.example" ? [safe] : records);
    const { dispatch, resolve, transport } = fixture(lookup);
    const failed = expect(transport.request({
      ...input,
      ...(kind === "direct" ? { proxy: null } : {}),
      ...(kind === "literal" ? { origin: "https://93.184.216.34" } : {}),
    }, new AbortController().signal)).rejects.toMatchObject({ failure: { code, detail } });
    await vi.advanceTimersByTimeAsync(2_900);
    await failed;
    expect(lookup).toHaveBeenCalledTimes(attempts);
    expect(resolve).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(["timeout", "cancel"])("stops pending DNS rechecks on %s", async kind => {
    vi.useFakeTimers();
    const lookup = vi.fn<ProviderLookup>(async () => mixed);
    const { dispatch, resolve, transport } = fixture(lookup);
    const controller = new AbortController();
    const failed = expect(transport.request({
      ...input, limits: { ...input.limits, connect_timeout_ms: 50 },
    }, controller.signal)).rejects.toMatchObject({
      failure: { code: kind === "timeout" ? "TIMEOUT" : "CANCELLED" },
    });
    await vi.advanceTimersByTimeAsync(5);
    if (kind === "cancel") controller.abort();
    await vi.advanceTimersByTimeAsync(3_000);
    await failed;
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("provider HTTP transport", () => {
  it.each(["personal", "enterprise"])("rejects array Edition [%s] before resolving the Ark signing credential", async edition => {
    const resolve = vi.fn(), execute = vi.fn();
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, execute));
    await expect(transport.request({
      ...requestFor("https://ark.cn-beijing.volcengineapi.com"),
      path: "/", method: "POST", operation: "read", redirectPolicy: "reject",
      query: { Action: "ListArkAgentPlanModel", Version: "2024-01-01" },
      json: { Edition: [edition] },
      credential: { credential_ref: credentialRef, placements: [{ kind: "volcengine-v4-hmac-sha256" }], purpose: { kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: credentialPurpose.profile_id } },
    }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(resolve).not.toHaveBeenCalled();expect(execute).not.toHaveBeenCalled();
  });

  it("pins Ark signing and speech API-key placements before resolving a secret", async () => {
    const catalog: ProviderHttpRequest = { ...requestFor("https://ark.cn-beijing.volcengineapi.com"), path: "/", method: "POST", redirectPolicy: "reject", query: { Action: "ListArkAgentPlanModel", Version: "2024-01-01" }, json: { Edition: "personal" }, credential: { credential_ref: credentialRef, placements: [{ kind: "volcengine-v4-hmac-sha256" }], purpose: { kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: credentialPurpose.profile_id } } };
    expect(snapshotProviderHttpRequest(catalog)).toMatchObject({ origin: catalog.origin });
    for (const changed of [{ origin: "https://evil.example" }, { path: "/other" }, { query: { Action: "DeleteModel", Version: "2024-01-01" } }, { redirectPolicy: "follow" }, { json: { Edition: "personal", extra: "x" } }, { headers: { "x-date": "caller" } }]) expect(() => snapshotProviderHttpRequest({ ...catalog, ...changed } as never)).toThrow();
    const speech = { ...requestFor("https://openspeech.bytedance.com"), path: "/api/v3/plan/tts/unidirectional", method: "POST" as const, redirectPolicy: "reject" as const, credential: { credential_ref: credentialRef, placements: [{ kind: "header-api-key" as const, name: "x-api-key" as const }], purpose: { ...apiKeyCredentialPurpose, provider_id: "volcengine-agent-plan" } } };
    expect(snapshotProviderHttpRequest(speech)).toMatchObject({ path: speech.path });
    for (const changed of [{ origin: "https://evil.example" }, { path: "/other" }, { redirectPolicy: "follow" }]) expect(() => snapshotProviderHttpRequest({ ...speech, ...changed } as never)).toThrow();
  });

  it("signs only the transmitted Ark catalog body in the controlled Node transport", async () => {
    let headers: Record<string, string> | undefined, body: Uint8Array | undefined;
    const secret = JSON.stringify({ schema_version: 1, kind: "volcengine-access-secret", access_key: "public-ak", secret_key: "private-sk" });
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({ clock: { now: () => Date.parse("2025-03-29T18:09:37Z") }, credentialResolver: { resolve: async () => observingLease(secret) }, endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }) }, async (_url, options) => {
      headers = options?.headers as Record<string, string>;body = options?.body as Uint8Array;
      return { body: (async function* () {})(), headers: {}, statusCode: 204 } as any;
    }));
    await transport.request({ ...requestFor("https://ark.cn-beijing.volcengineapi.com"), path: "/", query: { Action: "ListArkAgentPlanModel", Version: "2024-01-01" }, method: "POST", redirectPolicy: "reject", json: { Edition: "personal" }, credential: { credential_ref: credentialRef, placements: [{ kind: "volcengine-v4-hmac-sha256" }], purpose: { kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: credentialPurpose.profile_id } } }, new AbortController().signal);
    expect(headers?.authorization).toMatch(/^HMAC-SHA256 Credential=public-ak\/20250329\/cn-beijing\/ark\/request,/u);
    expect(headers?.["x-date"]).toBe("20250329T180937Z");
    expect(new TextDecoder().decode(body)).toBe('{"Edition":"personal"}');
    expect(JSON.stringify(headers)).not.toContain("private-sk");
  });
  it("sends the exact method and path and returns bounded response bytes and headers", async () => {
    const observed: {
      body?: Uint8Array;
      headers?: IncomingMessage["headers"];
      method: string | undefined;
      path: string | undefined;
    } = { method: undefined, path: undefined };
    const server = await startHttpServer(async (request, response) => {
      observed.body = await readRequestBody(request);
      observed.headers = request.headers;
      observed.method = request.method;
      observed.path = request.url;
      response.writeHead(201, { "x-provider": "ok" });
      response.end("accepted");
    });
    const transport = transportFor(server.origin);

    const result = await transport.request({
      ...requestFor(server.origin),
      body: new TextEncoder().encode("payload"),
      headers: {
        "content-type": "application/octet-stream",
        "x-request": "safe",
      },
      method: "POST",
      operation: "idempotent-submit",
      path: "/v1/responses",
    }, new AbortController().signal);

    expect(observed).toMatchObject({
      method: "POST",
      path: "/v1/responses",
    });
    expect(new TextDecoder().decode(observed.body)).toBe("payload");
    expect(observed.headers).toMatchObject({
      "content-type": "application/octet-stream",
      "x-request": "safe",
    });
    expect(result).toEqual({
      body: new TextEncoder().encode("accepted"),
      headers: expect.objectContaining({ "x-provider": "ok" }),
      status: 201,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.headers)).toBe(true);
  });

  it("keeps a streamed response live inside the bounded consumer", async () => {
    const server = await startHttpServer((_request, response) => {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "x-provider": "stream",
      });
      response.write("first");
      response.end("second");
    });
    const lease = observingLease("stream-secret");
    const transport = transportFor(server.origin, {
      credentialResolver: { resolve: async () => lease },
    });
    const chunks: string[] = [];

    const status = await transport.consumeStream({
      ...requestFor(server.origin),
      body: new TextEncoder().encode("payload"),
      credential: bearerCredential(),
      headers: { accept: "text/event-stream" },
      method: "POST",
      operation: "non-idempotent-submit",
    }, new AbortController().signal, async (response) => {
      expect(lease.state()).toEqual({ active: true, releases: 0, uses: 1 });
      expect(response.status).toBe(200);
      expect(response.headers).toMatchObject({
        "content-type": "text/event-stream",
        "x-provider": "stream",
      });
      expect(Object.isFrozen(response)).toBe(true);
      for await (const chunk of response.body) {
        chunks.push(new TextDecoder().decode(chunk));
      }
      return response.status;
    });

    expect(status).toBe(200);
    expect(chunks.join("")).toBe("firstsecond");
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it("applies the normal response-byte ceiling to streamed bodies", async () => {
    const server = await startHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(Buffer.alloc(MAX_PROVIDER_RESPONSE_BODY_BYTES + 1, 1));
    });
    await expect(transportFor(server.origin).consumeStream(
      requestFor(server.origin),
      new AbortController().signal,
      async (response) => {
        for await (const _chunk of response.body) {
          // Consume to exercise the transport boundary.
        }
      },
    )).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
  });

  it("canonicalizes one bounded structured query through the real executor", async () => {
    const urls: string[] = [];
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() {
            throw new Error("Credential resolution was not expected");
          },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
        }),
      }, async (url) => {
        urls.push(String(url));
        return {
          body: (async function* () { yield new TextEncoder().encode("accepted"); })(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );

    await transport.request({
      ...requestFor(origin),
      path: "/v1/videos/text2video",
      query: {
        z: "space and / slash",
        external_task_id: "abc234",
      },
    }, new AbortController().signal);

    expect(urls).toEqual([
      "https://provider.example/v1/videos/text2video" +
        "?external_task_id=abc234&z=space%20and%20%2F%20slash",
    ]);
  });

  it("consumes one matching precomposed canonical target and rejects a mismatch", async () => {
    const urls: string[] = [];
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() {
            throw new Error("Credential resolution was not expected");
          },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
        }),
      }, async (url) => {
        urls.push(String(url));
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 204,
        } as never;
      }),
    );
    const target = composeProviderRequestTarget(origin, "/v1", "/chat/completions");
    const {
      origin: _origin,
      path: _path,
      query: _query,
      ...commonRequest
    } = requestFor(origin);

    await transport.request({
      ...commonRequest,
      target,
    }, new AbortController().signal);
    await expect(transport.request({
      ...commonRequest,
      target,
      origin,
      path: target.pathname,
    } as never, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.request({
      ...commonRequest,
      target: new URL(target.href),
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });

    expect(urls).toEqual(["https://provider.example/v1/chat/completions"]);
  });

  it("stringifies a composed target without retaining caller URL identity", () => {
    const origin = "https://provider.example";
    const target = composeProviderRequestTarget(origin, "/v1", "/chat/completions");
    const {
      origin: _origin,
      path: _path,
      query: _query,
      ...commonRequest
    } = requestFor(origin);

    const snapshot = snapshotProviderHttpRequest({ ...commonRequest, target });
    target.pathname = "/mutated";

    expect(snapshot).toMatchObject({
      origin,
      path: "/v1/chat/completions",
    });
    expect(snapshot).not.toHaveProperty("target");
  });

  it("rejects a composed target mutated to another canonical path", () => {
    const origin = "https://provider.example";
    const target = composeProviderRequestTarget(origin, "/v1", "/chat/completions");
    const {
      origin: _origin,
      path: _path,
      query: _query,
      ...commonRequest
    } = requestFor(origin);
    target.pathname = "/v1/admin";

    let failure: unknown;
    try {
      snapshotProviderHttpRequest({ ...commonRequest, target });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it.each(["origin", "path", "query"] as const)(
    "rejects a canonical target mixed with inherited %s",
    (field) => {
      const origin = "https://provider.example";
      const target = composeProviderRequestTarget(origin, "/v1", "/chat");
      const {
        origin: _origin,
        path: _path,
        query: _query,
        ...commonRequest
      } = requestFor(origin);
      const request = Object.assign(Object.create({
        [field]: field === "query" ? { model: "unsafe" } : "/unsafe",
      }) as object, commonRequest, { target });

      expect(() => snapshotProviderHttpRequest(request as never)).toThrow();
    },
  );

  it("rejects a composed target after a structured-clone boundary", () => {
    const origin = "https://provider.example";
    const target = composeProviderRequestTarget(origin, "/v1", "/chat");
    const {
      origin: _origin,
      path: _path,
      query: _query,
      ...commonRequest
    } = requestFor(origin);

    expect(() => snapshotProviderHttpRequest({
      ...commonRequest,
      target: structuredClone(target),
    } as never)).toThrow();
  });

  it("rejects unbounded or malformed structured queries before sending", async () => {
    let requests = 0;
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() {
            throw new Error("Credential resolution was not expected");
          },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
        }),
      }, async () => {
        requests += 1;
        throw new Error("Unexpected request");
      }),
    );
    const invalidQueries = [
      { "unsafe key": "value" },
      { key: "x".repeat(4_097) },
      Object.fromEntries(Array.from({ length: 17 }, (_, index) => [
        "key_" + String(index),
        "x",
      ])),
    ];

    for (const query of invalidQueries) {
      await expect(transport.request({
        ...requestFor(origin),
        query,
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CONFIG_INVALID" },
      });
    }
    expect(requests).toBe(0);
  });

  it("rejects query getters, proxies, symbols, and non-enumerable fields with zero execution", async () => {
    let executorCalls = 0;
    let getterCalls = 0;
    let proxyTraps = 0;
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() {
            throw new Error("Credential resolution was not expected");
          },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
        }),
      }, async () => {
        executorCalls += 1;
        throw new Error("Unexpected request");
      }),
    );
    const getterQuery: Record<string, string> = {};
    Object.defineProperty(getterQuery, "key", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "value";
      },
    });
    const proxyQuery = new Proxy({ key: "value" }, {
      ownKeys(target) {
        proxyTraps += 1;
        return Reflect.ownKeys(target);
      },
    });
    const symbolQuery = {
      key: "value",
      [Symbol("hidden")]: "value",
    };
    const nonEnumerableQuery: Record<string, string> = {};
    Object.defineProperty(nonEnumerableQuery, "key", {
      enumerable: false,
      value: "value",
    });
    const outcomes: string[] = [];

    for (const query of [
      getterQuery,
      proxyQuery,
      symbolQuery,
      nonEnumerableQuery,
    ]) {
      outcomes.push(await transport.request({
        ...requestFor(origin),
        query,
      }, new AbortController().signal).then(
        () => "sent",
        (error: unknown) =>
          error instanceof ProviderOperationError ? error.failure.code : "unknown",
      ));
    }

    expect(outcomes).toEqual([
      "CONFIG_INVALID",
      "CONFIG_INVALID",
      "CONFIG_INVALID",
      "CONFIG_INVALID",
    ]);
    expect({ executorCalls, getterCalls, proxyTraps }).toEqual({
      executorCalls: 0,
      getterCalls: 0,
      proxyTraps: 0,
    });
  });

  it("supports bodyless DELETE and rejects a DELETE body before sending", async () => {
    const methods: Array<string | undefined> = [];
    const server = await startHttpServer((request, response) => {
      methods.push(request.method);
      response.writeHead(204);
      response.end();
    });
    const transport = transportFor(server.origin);

    await expect(transport.request({
      ...requestFor(server.origin),
      method: "DELETE",
    }, new AbortController().signal)).resolves.toMatchObject({ status: 204 });
    await expect(transport.request({
      ...requestFor(server.origin),
      body: Uint8Array.of(1),
      method: "DELETE",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(methods).toEqual(["DELETE"]);
  });

  it("sends a safe provider header created from entries", async () => {
    let observedHeaders: IncomingMessage["headers"] | undefined;
    const server = await startHttpServer((request, response) => {
      observedHeaders = request.headers;
      response.end("accepted");
    });

    await transportFor(server.origin).request({
      ...requestFor(server.origin),
      headers: Object.fromEntries([["x-request", "safe"]]),
    }, new AbortController().signal);

    expect(observedHeaders).toMatchObject({ "x-request": "safe" });
  });

  it.each([
    { headers: { Authorization: "Bearer caller-secret" }, label: "Authorization" },
    { headers: { COOKIE: "session=caller-secret" }, label: "Cookie" },
    { headers: { Host: "attacker.example" }, label: "Host" },
    { headers: { ":authority": "attacker.example" }, label: ":authority" },
    { headers: { "x-safe\r\ninjected": "yes" }, label: "header name CR/LF" },
    { headers: { "x-safe": "yes\r\ninjected: true" }, label: "header value CR/LF" },
  ])("rejects caller-controlled $label headers before sending", async ({ headers }) => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });

    await expect(
      transportFor(server.origin).request({
        ...requestFor(server.origin),
        headers,
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it.each([
    "https://attacker.example/path",
    "//attacker.example/path",
    "/path?query=forbidden",
    "/path#fragment",
    "path/without-leading-slash",
    "/path with spaces",
    "/v1/../admin",
    "/v1/./responses",
    "/v1/%2e%2e/admin",
    "/v1/%2E./admin",
    "/v1/%2e/responses",
  ])("rejects an unauthorized operation path %s", async (path) => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });

    await expect(
      transportFor(server.origin).request({
        ...requestFor(server.origin),
        path,
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("accepts an expanded JSON envelope only for a marked text submission", async () => {
    const bodies: number[] = [];
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => { throw Error("Unexpected credential"); } },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, async (_url, options) => {
      bodies.push((options?.body as Uint8Array).byteLength);
      return { body: (async function* () {})(), headers: {}, statusCode: 204 } as never;
    }));
    const body = encodeProviderTextBody({ messages: [{ role: "user", content: "\u0001".repeat(2 * 1024 * 1024) }] });
    expect(body.byteLength).toBeGreaterThan(MAX_PROVIDER_REQUEST_BODY_BYTES);
    const marked = { ...requestFor(origin), path: "/v1/chat/completions", body,
      headers: { "content-type": "application/json" }, method: "POST", operation: "non-idempotent-submit",
    } as const;
    await expect(transport.request({ ...marked, path: "/v1/images/generations" }, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    await expect(transport.request({ ...marked, body: body.slice() }, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    const { origin: _origin, path: _path, ...canonical } = marked;
    await expect(transport.request({
      ...canonical, target: composeProviderRequestTarget(origin, "/v1", "/chat/completions"),
    }, new AbortController().signal)).resolves.toMatchObject({ status: 204 });
    expect(bodies).toEqual([body.byteLength]);
  });

  it("restricts marked DashScope bodies to official native endpoints without redirects", () => {
    const origin = "https://ws-demo.cn-beijing.maas.aliyuncs.com";
    const path = "/api/v1/services/aigc/multimodal-generation/generation";
    const body = encodeProviderTextBody({ input: { messages: [{ role: "user", content: [{ image: "fixture" }] }] } }, true);
    const request = {
      ...requestFor(origin), path, body, headers: { "content-type": "application/json" },
      method: "POST", operation: "non-idempotent-submit", redirectPolicy: "reject",
    } as const;
    const { redirectPolicy: _policy, ...redirectable } = request;
    for (const input of [
      { ...request, origin: "https://provider.example" }, redirectable,
      { ...request, path: "/api/v1/services/aigc/text-generation/generation" },
      { ...request, path: "/v1/chat/completions" },
      { ...request, path: "/proxy" + path },
      { ...request, body: encodeProviderTextBody({ messages: [{ role: "user", content: "fixture" }] }) },
    ]) expect(() => snapshotProviderHttpRequest(input)).toThrow();
  });

  it("allows the existing attachment size on the authorized multimodal Chat route", async () => {
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => { throw Error("Unexpected credential"); } },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, async () => ({ body: (async function* () {})(), headers: {}, statusCode: 204 }) as never));
    const envelope = { messages: [{ role: "user", content: [{ type: "image_url",
      image_url: { url: `data:image/png;base64,${"A".repeat(12 * 1024 * 1024)}` } }] }] };
    const common = { ...requestFor(origin), path: "/v1/chat/completions",
      headers: { "content-type": "application/json" }, method: "POST", operation: "non-idempotent-submit",
      redirectPolicy: "reject",
    } as const;
    await expect(transport.request({ ...common, body: encodeProviderTextBody(envelope) }, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    await expect(transport.request({ ...common, body: encodeProviderTextBody(envelope, true) }, new AbortController().signal))
      .resolves.toMatchObject({ status: 204 });
  });

  it("enforces request body and header byte bounds before sending", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const transport = transportFor(server.origin);

    await expect(
      transport.request({
        ...requestFor(server.origin),
        body: new Uint8Array(MAX_PROVIDER_REQUEST_BODY_BYTES + 1),
        method: "POST",
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(
      transport.request({
        ...requestFor(server.origin),
        headers: { "x-large": "x".repeat(MAX_PROVIDER_REQUEST_HEADER_BYTES) },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("aborts a response as soon as it exceeds the response byte bound", async () => {
    const server = await startHttpServer((_request, response) => {
      response.writeHead(200);
      response.end(Buffer.alloc(MAX_PROVIDER_RESPONSE_BODY_BYTES + 1, 1));
    });

    await expect(
      transportFor(server.origin).request(
        requestFor(server.origin),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
  });

  it("rejects oversized response headers", async () => {
    const server = await startHttpServer((_request, response) => {
      response.writeHead(200, {
        "x-oversized": "x".repeat(MAX_PROVIDER_REQUEST_HEADER_BYTES + 1),
      });
      response.end("unexpected");
    });

    await expect(
      transportFor(server.origin).request(
        requestFor(server.origin),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
  });

  it("uses only the pinned authorization answers when DNS changes before connect", async () => {
    const server = await startHttpServer((_request, response) => {
      response.end("pinned");
    });
    let lookups = 0;
    const lookup: ProviderLookup = async () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: "127.0.0.1", family: 4 }]
        : [{ address: "10.0.0.1", family: 4 }];
    };

    const response = await transportFor(server.origin, { lookup }).request(
      requestFor(server.origin),
      new AbortController().signal,
    );

    expect(new TextDecoder().decode(response.body)).toBe("pinned");
    expect(lookups).toBe(1);
  });

  it("ignores environment proxy discovery", async () => {
    const server = await startHttpServer((_request, response) => {
      response.end("direct");
    });
    vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:1");
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:1");
    vi.stubEnv("ALL_PROXY", "http://127.0.0.1:1");

    const response = await transportFor(server.origin).request(
      requestFor(server.origin),
      new AbortController().signal,
    );

    expect(new TextDecoder().decode(response.body)).toBe("direct");
  });

  it.each([
    "http://proxy.example",
    "https://10.0.0.1",
    "https://proxy.example/path",
  ])("rejects an unsafe explicit proxy %s before sending", async (proxyOrigin) => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const lookup: ProviderLookup = async (hostname) =>
      hostname === "proxy.example"
        ? [{ address: "10.0.0.1", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];

    await expect(
      transportFor(server.origin, { lookup }).request({
        ...requestFor(server.origin),
        proxy: { origin: proxyOrigin },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("rejects proxy rebinding when any resolved proxy address is private", async () => {
    const server = await startHttpServer((_request, response) => {
      response.end("unexpected");
    });
    const lookup: ProviderLookup = async (hostname) =>
      hostname === "proxy.example"
        ? [
            { address: "93.184.216.34", family: 4 },
            { address: "127.0.0.1", family: 4 },
          ]
        : [{ address: "127.0.0.1", family: 4 }];

    await expect(
      transportFor(server.origin, { lookup }).request({
        ...requestFor(server.origin),
        proxy: { origin: "https://proxy.example" },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it("tunnels through an explicit loopback HTTP proxy and verifies the provider TLS certificate", async () => {
    const providerAuthorizations: Array<string | undefined> = [];
    const providerPort = await listenConnectFixture(createHttpsServer({
      cert: CONNECT_TEST_CERTIFICATE,
      key: CONNECT_TEST_KEY,
    }, (request, response) => {
      providerAuthorizations.push(request.headers.authorization);
      response.end("secure tunnel");
    }));
    const connectRequests: Array<{ target: string | undefined; authorization: string | undefined }> = [];
    const proxy = createHttpServer((_request, response) => response.writeHead(405).end());
    proxy.on("connect", (request, client, head) => {
      connectRequests.push({
        target: request.url,
        authorization: request.headers.authorization,
      });
      const upstream = connectTcp(providerPort, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
      client.on("error", () => upstream.destroy());
      client.on("close", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      upstream.on("close", () => client.destroy());
    });
    const proxyPort = await listenConnectFixture(proxy);
    const origin = `https://provider.example:${providerPort}`;
    const transport = new ProviderHttpTransport({
      credentialResolver: { resolve: async () => observingLease("tunnel-token") },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async (hostname) => hostname === "127.0.0.1"
          ? [{ address: "127.0.0.1", family: 4 }]
          : [{ address: "93.184.216.34", family: 4 }],
      }),
    });
    const input = {
      ...requestFor(origin),
      limits: {
        connect_timeout_ms: 1_000,
        first_byte_timeout_ms: 1_000,
        idle_timeout_ms: 1_000,
        total_timeout_ms: 2_000,
      },
      credential: bearerCredential(),
      proxy: { origin: `http://127.0.0.1:${proxyPort}` },
    };
    const signal = new AbortController().signal;
    const originalCAs = getCACertificates("default");
    try {
      setDefaultCACertificates([...originalCAs, CONNECT_TEST_CERTIFICATE]);
      const result = await transport.request(input, signal);
      expect(result.status).toBe(200);
      expect(new TextDecoder().decode(result.body)).toBe("secure tunnel");
    } finally {
      setDefaultCACertificates(originalCAs);
    }

    await expect(transport.request(input, signal)).rejects.toMatchObject({
      failure: { code: "NETWORK_UNAVAILABLE" },
    });
    expect(connectRequests).toEqual(Array.from({ length: 2 }, () => ({
      authorization: undefined,
      target: `provider.example:${providerPort}`,
    })));
    expect(providerAuthorizations).toEqual(["Bearer tunnel-token"]);
  });

  it("selects an explicit authorized HTTPS proxy without direct fallback", async () => {
    const {
      withProviderHttpTransportRequestExecutor,
      withProviderHttpTransportTestObserver,
    } = await import(
      "../src/internal/provider-http-transport-test-seam.js"
    );
    let directRequests = 0;
    const lookups: string[] = [];
    const selections: unknown[] = [];
    let executorCalls = 0;
    const controller = new AbortController();
    const server = await startHttpServer((_request, response) => {
      directRequests += 1;
      response.end("unexpected direct request");
    });
    const lease: CredentialLease = {
      async use(consumer) {
        const result = consumer(new TextEncoder().encode("leased-secret"));
        controller.abort();
        return result;
      },
    };
    const lookup: ProviderLookup = async (hostname) => {
      lookups.push(hostname);
      return hostname === "proxy.example"
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    };

    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor(
        withProviderHttpTransportTestObserver(
          {
            credentialResolver: { resolve: async () => lease },
            endpointPolicy: new ProviderEndpointPolicy({
              lookup,
              testOnlyHttpGrant: createTestOnlyProviderHttpGrant(server.origin),
            }),
          },
          (selection) => selections.push(selection),
        ),
        async (_url, options) => {
          executorCalls += 1;
          const signal = (options as { readonly signal?: AbortSignal } | undefined)
            ?.signal;
          if (signal === undefined) {
            throw new TypeError("Expected the Provider request signal");
          }
          return await new Promise((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(signal.reason),
              { once: true },
            );
          });
        },
      ),
    );

    await expect(
      transport.request({
        ...requestFor(server.origin),
        credential: bearerCredential(),
        proxy: { origin: "https://proxy.example" },
      }, controller.signal),
    ).rejects.toMatchObject({
      failure: { code: "CANCELLED" },
    });
    expect(lookups).toEqual(["127.0.0.1", "proxy.example"]);
    expect(executorCalls).toBe(1);
    expect(selections).toEqual([{
      kind: "proxy",
      proxy: {
        addresses: ["93.184.216.34"],
        origin: "https://proxy.example",
      },
      target: {
        addresses: ["127.0.0.1"],
        origin: server.origin,
      },
    }]);
    expect(directRequests).toBe(0);
  });

  it("follows only 307/308 redirects on the exact origin and operation path", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(307, { location: "/same" });
        response.end();
        return;
      }
      response.end("redirected");
    });

    const result = await transportFor(server.origin).request({
      ...requestFor(server.origin),
      path: "/same",
    }, new AbortController().signal);

    expect(new TextDecoder().decode(result.body)).toBe("redirected");
    expect(requests).toBe(2);
  });

  it.each([307, 308])("never retransmits non-idempotent submission after redirect $status", async (status) => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.writeHead(status, { location: "/same" });
      response.end();
    });

    await expect(
      transportFor(server.origin).request({
        ...requestFor(server.origin),
        method: "POST",
        operation: "non-idempotent-submit",
        path: "/same",
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
    expect(requests).toBe(1);
  });

  it.each([
    { location: "/different", status: 307 },
    { location: "/same", status: 302 },
  ])("rejects unauthorized redirect $status to $location", async ({ location, status }) => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.writeHead(status, { location });
      response.end();
    });

    await expect(
      transportFor(server.origin).request({
        ...requestFor(server.origin),
        path: "/same",
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
    expect(requests).toBe(1);
  });

  it("rejects an explicit HTTPS-to-HTTP redirect downgrade", async () => {
    const { isAuthorizedProviderRedirect } = await import(
      "../src/internal/provider-http-redirect.js"
    );

    expect(
      isAuthorizedProviderRedirect(
        "http://provider.example/v1/responses",
        "https://provider.example",
        "/v1/responses",
      ),
    ).toBe(false);
  });

  it("caps manual redirect handling at three hops", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.writeHead(308, { location: "/loop" });
      response.end();
    });

    await expect(
      transportFor(server.origin).request({
        ...requestFor(server.origin),
        path: "/loop",
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
    expect(requests).toBe(MAX_PROVIDER_REDIRECTS + 1);
  });

  it("reauthorizes and rebuilds pinning on every redirect hop", async () => {
    let requests = 0;
    let lookups = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.writeHead(307, { location: "/same" });
      response.end();
    });
    const lookup: ProviderLookup = async () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: "127.0.0.1", family: 4 }]
        : [{ address: "10.0.0.1", family: 4 }];
    };

    await expect(
      transportFor(server.origin, { lookup }).request({
        ...requestFor(server.origin),
        path: "/same",
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect({ lookups, requests }).toEqual({ lookups: 2, requests: 1 });
  });

  it("enforces connect and first-byte timeouts", async () => {
    const stalled = await startHttpServer(() => undefined);
    const connectTransport = new ProviderHttpTransport({
      credentialResolver: {
        async resolve() {
          throw new Error("Credential resolution was not expected");
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => new Promise(() => undefined),
      }),
    });

    await expect(
      connectTransport.request({
        ...requestFor("https://provider.example"),
        limits: {
          ...requestFor("https://provider.example").limits,
          connect_timeout_ms: 30,
        },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "TIMEOUT" },
    });
    await expect(
      transportFor(stalled.origin).request({
        ...requestFor(stalled.origin),
        limits: {
          ...requestFor(stalled.origin).limits,
          first_byte_timeout_ms: 30,
        },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "TIMEOUT" },
    });
  });

  it("enforces idle and total timeouts while consuming the body", async () => {
    const idle = await startHttpServer((_request, response) => {
      response.write("first");
    });
    const total = await startHttpServer((_request, response) => {
      const timer = setInterval(() => response.write("x"), 10);
      response.on("close", () => clearInterval(timer));
    });

    await expect(
      transportFor(idle.origin).request({
        ...requestFor(idle.origin),
        limits: {
          ...requestFor(idle.origin).limits,
          idle_timeout_ms: 30,
        },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "TIMEOUT" },
    });
    await expect(
      transportFor(total.origin).request({
        ...requestFor(total.origin),
        limits: {
          connect_timeout_ms: 200,
          first_byte_timeout_ms: 200,
          idle_timeout_ms: 100,
          total_timeout_ms: 40,
        },
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "TIMEOUT" },
    });
  });

  it("maps caller cancellation to CANCELLED", async () => {
    const received = deferred<void>();
    const server = await startHttpServer(() => {
      received.resolve();
    });
    const controller = new AbortController();
    const pending = transportFor(server.origin).request(
      requestFor(server.origin),
      controller.signal,
    );
    await received.promise;

    controller.abort(new Error("caller secret reason"));

    await expect(pending).rejects.toMatchObject({
      failure: { code: "CANCELLED" },
    });
  });

  it("cancels promptly while endpoint lookup is still pending", async () => {
    const controller = new AbortController();
    const transport = new ProviderHttpTransport({
      credentialResolver: {
        async resolve() {
          throw new Error("Credential resolution was not expected");
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => new Promise(() => undefined),
      }),
    });
    const pending = transport.request({
      ...requestFor("https://provider.example"),
      limits: {
        ...requestFor("https://provider.example").limits,
        connect_timeout_ms: 500,
      },
    }, controller.signal).catch((error: unknown) => error);

    controller.abort();

    const result = await Promise.race([
      pending,
      new Promise<"late">((resolve) => setTimeout(() => resolve("late"), 80)),
    ]);
    expect(result).toMatchObject({
      failure: { code: "CANCELLED" },
    });
  });

  it("cancels promptly while credential resolution is pending and ignores a late lease", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const resolution = deferred<CredentialLease>();
    const resolverStarted = deferred<void>();
    const lease = observingLease("late-secret");
    const controller = new AbortController();
    const transport = transportFor(server.origin, {
      credentialResolver: {
        async resolve() {
          resolverStarted.resolve(undefined);
          return resolution.promise;
        },
      },
    });
    const pending = transport.request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
    }, controller.signal).catch((error: unknown) => error);
    await resolverStarted.promise;

    controller.abort();

    const result = await Promise.race([
      pending,
      new Promise<"late">((resolve) => setTimeout(() => resolve("late"), 80)),
    ]);
    resolution.resolve(lease);
    await pending;
    expect(result).toMatchObject({
      failure: { code: "CANCELLED" },
    });
    expect(lease.state()).toEqual({ active: false, releases: 0, uses: 0 });
    expect(requests).toBe(0);
  });

  it("times out promptly while credential resolution is pending and drains late rejection", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const resolution = deferred<CredentialLease>();
    const resolverStarted = deferred<void>();
    const transport = transportFor(server.origin, {
      credentialResolver: {
        async resolve() {
          resolverStarted.resolve(undefined);
          return resolution.promise;
        },
      },
    });
    const pending = transport.request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
      limits: {
        ...requestFor(server.origin).limits,
        total_timeout_ms: 30,
      },
    }, new AbortController().signal).catch((error: unknown) => error);
    await resolverStarted.promise;

    const result = await Promise.race([
      pending,
      new Promise<"late">((resolve) => setTimeout(() => resolve("late"), 80)),
    ]);
    resolution.reject(new Error("late resolver failure must be drained"));
    await pending;
    await Promise.resolve();
    expect(result).toMatchObject({
      failure: { code: "TIMEOUT" },
    });
    expect(requests).toBe(0);
  });

  it("resolves the provider credential inside the lease and releases it after success", async () => {
    let observedAuthorization: string | undefined;
    const server = await startHttpServer((request, response) => {
      observedAuthorization = request.headers.authorization;
      response.end("authorized");
    });
    const lease = observingLease("lease-secret");
    const resolve = vi.fn(async () => lease);
    const transport = transportFor(server.origin, {
      credentialResolver: { resolve },
    });

    await transport.request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
    }, new AbortController().signal);

    expect(resolve).toHaveBeenCalledWith(
      credentialRef,
      credentialPurpose,
      expect.any(AbortSignal),
    );
    expect(observedAuthorization).toBe("Bearer lease-secret");
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it("canonical-encodes and sends an ordinary structured JSON body", async () => {
    let observedBody: Uint8Array | undefined;
    const server = await startHttpServer(async (request, response) => {
      observedBody = await readRequestBody(request);
      response.end("accepted");
    });

    await transportFor(server.origin).request({
      ...requestFor(server.origin),
      json: { taskId: "remote-1", z: 1 },
      method: "POST",
    }, new AbortController().signal);

    expect(new TextDecoder().decode(observedBody)).toBe(
      '{"taskId":"remote-1","z":1}',
    );
  });

  it("canonical-encodes and sends structured JSON with only Bearer credentials", async () => {
    let observedAuthorization: string | undefined;
    let observedBody: Uint8Array | undefined;
    const server = await startHttpServer(async (request, response) => {
      observedAuthorization = request.headers.authorization;
      observedBody = await readRequestBody(request);
      response.end("accepted");
    });
    const lease = observingLease("lease-secret");

    await transportFor(server.origin, {
      credentialResolver: { resolve: async () => lease },
    }).request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
      json: { taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal);

    expect(observedAuthorization).toBe("Bearer lease-secret");
    expect(new TextDecoder().decode(observedBody)).toBe(
      '{"taskId":"remote-1"}',
    );
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it.each([
    ["api-key", "api-key"],
    ["ocp-apim-subscription-key", "ocp-apim-subscription-key"],
    ["x-goog-api-key", "x-goog-api-key"],
    ["xi-api-key", "xi-api-key"],
  ] as const)(
    "injects one leased API key into the binding-owned %s header",
    async (placementName, observedName) => {
      let observedHeaders: IncomingMessage["headers"] | undefined;
      const server = await startHttpServer((_request, response) => {
        observedHeaders = _request.headers;
        response.end("accepted");
      });
      const lease = observingLease("lease-api-key");

      await transportFor(server.origin, {
        credentialResolver: { resolve: async () => lease },
      }).request({
        ...requestFor(server.origin),
        credential: {
          credential_ref: credentialRef,
          placements: [{ kind: "header-api-key", name: placementName }],
          purpose: apiKeyCredentialPurpose,
        },
      }, new AbortController().signal);

      expect(observedHeaders?.[observedName]).toBe("lease-api-key");
      expect(observedHeaders?.authorization).toBeUndefined();
      expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
    },
  );

  it("injects one leased API key into the binding-owned canonical query", async () => {
    let observedPath: string | undefined;
    const server = await startHttpServer((request, response) => {
      observedPath = request.url;
      response.end("accepted");
    });
    const lease = observingLease("lease key / value");

    await transportFor(server.origin, {
      credentialResolver: { resolve: async () => lease },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "query-api-key", name: "key" }],
        purpose: apiKeyCredentialPurpose,
      },
      query: { model: "fixture/model" },
    }, new AbortController().signal);

    expect(observedPath).toBe(
      "/test?key=lease%20key%20%2F%20value&model=fixture%2Fmodel",
    );
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it("rejects an overlong leased query API key before dispatch", async () => {
    let requests = 0;
    const origin = "https://provider.example";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          resolve: async () => observingLease("x".repeat(4_097)),
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        }),
      }, async () => {
        requests += 1;
        throw new Error("Unexpected request");
      }),
    );

    await expect(transport.request({
      ...requestFor(origin),
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "query-api-key", name: "key" }],
        purpose: apiKeyCredentialPurpose,
      },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("never follows a redirect for a credential-bearing query target", async () => {
    let requests = 0;
    const secret = "redirect-query-secret";
    const server = await startHttpServer((request, response) => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(307, { location: request.url });
        response.end();
        return;
      }
      response.end("credential was replayed");
    });

    const failure = await transportFor(server.origin, {
      credentialResolver: {
        resolve: async () => observingLease(secret),
      },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "query-api-key", name: "key" }],
        purpose: apiKeyCredentialPurpose,
      },
      path: "/same",
    }, new AbortController().signal).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      failure: {
        code: "UPSTREAM_REJECTED",
        detail: "Provider operation failed",
      },
    });
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(requests).toBe(1);
  });

  it("keeps a query API key out of request observations and transport failures", async () => {
    const {
      withProviderHttpTransportRequestExecutor,
      withProviderHttpTransportRequestObserver,
    } = await import("../src/internal/provider-http-transport-test-seam.js");
    const observations: unknown[] = [];
    const secret = "observer-query-secret";
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor(
        withProviderHttpTransportRequestObserver({
          credentialResolver: {
            resolve: async () => observingLease(secret),
          },
          endpointPolicy: new ProviderEndpointPolicy({
            lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          }),
        }, (observation) => observations.push(observation)),
        async (url) => {
          throw new Error(`unsafe upstream failure ${String(url)}`);
        },
      ),
    );

    const error = await transport.request({
      ...requestFor("https://provider.example"),
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "query-api-key", name: "key" }],
        purpose: apiKeyCredentialPurpose,
      },
    }, new AbortController().signal).catch((value: unknown) => value);

    expect(observations).toEqual([{ idempotent: true, method: "GET" }]);
    expect(JSON.stringify([observations, error])).not.toContain(secret);
    expect(error).toMatchObject({
      failure: {
        code: "NETWORK_UNAVAILABLE",
        detail: "Provider operation failed",
      },
    });
  });

  it.each([
    {
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "header-api-key", name: "x-attacker" }],
        purpose: apiKeyCredentialPurpose,
      },
      headers: {},
      query: undefined,
    },
    {
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "header-api-key", name: "x-goog-api-key" }],
        purpose: credentialPurpose,
      },
      headers: {},
      query: undefined,
    },
    {
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "bearer" }],
        purpose: apiKeyCredentialPurpose,
      },
      headers: {},
      query: undefined,
    },
    {
      credential: {
        credential_ref: credentialRef,
        placements: [
          { kind: "header-api-key", name: "x-goog-api-key" },
          { kind: "query-api-key", name: "key" },
        ],
        purpose: apiKeyCredentialPurpose,
      },
      headers: {},
      query: undefined,
    },
    {
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "header-api-key", name: "x-goog-api-key" }],
        purpose: apiKeyCredentialPurpose,
      },
      headers: { "X-Goog-Api-Key": "caller-controlled" },
      query: undefined,
    },
    {
      credential: {
        credential_ref: credentialRef,
        placements: [{ kind: "query-api-key", name: "key" }],
        purpose: apiKeyCredentialPurpose,
      },
      headers: {},
      query: { key: "caller-controlled" },
    },
  ] as const)(
    "rejects unowned, mismatched, combined, or colliding API-key placement %#",
    async ({ credential, headers, query }) => {
      let requests = 0;
      const server = await startHttpServer((_request, response) => {
        requests += 1;
        response.end("unexpected");
      });

      await expect(transportFor(server.origin, {
        credentialResolver: {
          resolve: async () => observingLease("lease-api-key"),
        },
      }).request({
        ...requestFor(server.origin),
        credential: credential as never,
        headers,
        ...(query === undefined ? {} : { query }),
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CONFIG_INVALID" },
      });
      expect(requests).toBe(0);
    },
  );

  it("injects one leased secret as reviewed Bearer and apiKey JSON placements", async () => {
    let observedAuthorization: string | undefined;
    let observedBody: Uint8Array | undefined;
    const server = await startHttpServer(async (request, response) => {
      observedAuthorization = request.headers.authorization;
      observedBody = await readRequestBody(request);
      response.end("accepted");
    });
    const lease = observingLease("lease-secret");

    await transportFor(server.origin, {
      credentialResolver: { resolve: async () => lease },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [
          { kind: "bearer" },
          { field: "apiKey", kind: "json-string" },
        ],
        purpose: credentialPurpose,
      },
      json: { taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal);

    expect(observedAuthorization).toBe("Bearer lease-secret");
    expect(new TextDecoder().decode(observedBody)).toBe(
      '{"apiKey":"lease-secret","taskId":"remote-1"}',
    );
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it("snapshots nested structured JSON before endpoint authorization awaits", async () => {
    let observedBody: Uint8Array | undefined;
    const server = await startHttpServer(async (request, response) => {
      observedBody = await readRequestBody(request);
      response.end("accepted");
    });
    let allowLookup!: () => void;
    let resolveLookupStarted!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      resolveLookupStarted = resolve;
    });
    const allow = new Promise<void>((resolve) => {
      allowLookup = resolve;
    });
    const lookup: ProviderLookup = async () => {
      resolveLookupStarted();
      await allow;
      return [{ address: "127.0.0.1", family: 4 as const }];
    };
    const json = {
      nested: { value: "original" },
      taskId: "remote-1",
    };
    const request = transportFor(server.origin, {
      lookup,
    }).request({
      ...requestFor(server.origin),
      json,
      method: "POST",
    }, new AbortController().signal);

    await lookupStarted;
    json.nested.value = "mutated";
    allowLookup();

    await request;

    expect(new TextDecoder().decode(observedBody)).toBe(
      '{"nested":{"value":"original"},"taskId":"remote-1"}',
    );
  });

  it("rejects duplicate apiKey placements before sending", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });

    await expect(transportFor(server.origin, {
      credentialResolver: { resolve: async () => observingLease("lease-secret") },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [
          { field: "apiKey", kind: "json-string" },
          { field: "apiKey", kind: "json-string" },
        ],
        purpose: credentialPurpose,
      },
      json: { taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("rejects a pre-existing apiKey field before sending", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });

    await expect(transportFor(server.origin, {
      credentialResolver: { resolve: async () => observingLease("lease-secret") },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [{ field: "apiKey", kind: "json-string" }],
        purpose: credentialPurpose,
      },
      json: { apiKey: "caller-controlled", taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("zeros the canonical encoded JSON buffer after sending the secret", async () => {
    const { withProviderHttpTransportRequestExecutor } = await import(
      "../src/internal/provider-http-transport-test-seam.js"
    );
    let encoded: Uint8Array | undefined;
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => observingLease("lease-secret") },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    }, async (_url, options) => {
      encoded = (options as { readonly body?: Uint8Array } | undefined)?.body;
      return {
        body: (async function* () {})(),
        headers: {},
        statusCode: 204,
      } as any;
    }));

    await transport.request({
      ...requestFor("https://provider.example"),
      credential: {
        credential_ref: credentialRef,
        placements: [{ field: "apiKey", kind: "json-string" }],
        purpose: credentialPurpose,
      },
      json: { taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal);

    expect(encoded).toBeDefined();
    expect([...encoded!]).toEqual(Array(encoded!.byteLength).fill(0));
  });

  it("enforces the body limit after JSON credential injection", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });

    await expect(transportFor(server.origin, {
      credentialResolver: {
        resolve: async () => observingLease("x".repeat(MAX_PROVIDER_REQUEST_BODY_BYTES)),
      },
    }).request({
      ...requestFor(server.origin),
      credential: {
        credential_ref: credentialRef,
        placements: [{ field: "apiKey", kind: "json-string" }],
        purpose: credentialPurpose,
      },
      json: { taskId: "remote-1" },
      method: "POST",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
  });

  it("authorizes the endpoint and proxy before resolving the credential", async () => {
    const resolve = vi.fn(async () => observingLease("unused"));
    const transport = new ProviderHttpTransport({
      credentialResolver: { resolve },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    });

    await expect(
      transport.request({
        ...requestFor("http://provider.example"),
        credential: bearerCredential(),
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("redacts credential-bearing resolver failures", async () => {
    const server = await startHttpServer((_request, response) => {
      response.end("unexpected");
    });
    const transport = transportFor(server.origin, {
      credentialResolver: {
        async resolve() {
          throw new ProviderOperationError({
            adapter: { id: "provider-core", version: "1.0.0" },
            code: "AUTHENTICATION_FAILED",
            correlation_id: "correlation_00000000000000000000000000",
            detail: "Bearer credential-value-must-not-leak",
            phase: "connect",
            provider_id: "provider-core",
            retryable: false,
          });
        },
      },
    });

    const error = await transport.request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
    }, new AbortController().signal).catch((value: unknown) => value);

    expect(error).toMatchObject({
      failure: { code: "AUTHENTICATION_FAILED" },
    });
    expect(JSON.stringify(error)).not.toContain("credential-value-must-not-leak");
  });

  it("classifies a local credential resolver failure as invalid configuration", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const transport = transportFor(server.origin, {
      credentialResolver: {
        async resolve() {
          throw new Error("credential-store-detail-must-not-leak");
        },
      },
    });

    const error = await transport.request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
    }, new AbortController().signal).catch((value: unknown) => value);

    expect(error).toMatchObject({
      failure: {
        code: "CONFIG_INVALID",
        detail: "provider_credential_unavailable",
        phase: "configure",
        retryable: false,
      },
    });
    expect(JSON.stringify(error)).not.toContain("credential-store-detail-must-not-leak");
    expect(requests).toBe(0);
  });

  it("counts the leased bearer value toward the request header byte bound", async () => {
    let requests = 0;
    const server = await startHttpServer((_request, response) => {
      requests += 1;
      response.end("unexpected");
    });
    const lease = observingLease("x".repeat(MAX_PROVIDER_REQUEST_HEADER_BYTES));

    await expect(
      transportFor(server.origin, {
        credentialResolver: { resolve: async () => lease },
      }).request({
        ...requestFor(server.origin),
        credential: bearerCredential(),
      }, new AbortController().signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(requests).toBe(0);
    expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
  });

  it.each(["response-limit", "redirect", "timeout", "network"] as const)(
    "releases the credential lease after a %s failure",
    async (mode) => {
      const server = mode === "network"
        ? await startTcpServer((socket) => socket.destroy())
        : await startHttpServer((_request, response) => {
            if (mode === "response-limit") {
              response.end(Buffer.alloc(MAX_PROVIDER_RESPONSE_BODY_BYTES + 1));
            } else if (mode === "redirect") {
              response.writeHead(307, { location: "/different" });
              response.end();
            }
          });
      const lease = observingLease("credential-value-must-not-leak");
      const transport = transportFor(server.origin, {
        credentialResolver: { resolve: async () => lease },
      });
      const input: ProviderHttpRequest = {
        ...requestFor(server.origin),
        credential: bearerCredential(),
        ...(mode === "redirect" ? { path: "/same" } : {}),
        ...(mode === "timeout"
          ? {
              limits: {
                ...requestFor(server.origin).limits,
                first_byte_timeout_ms: 30,
              },
            }
          : {}),
      };

      const error = await transport.request(
        input,
        new AbortController().signal,
      ).catch((value: unknown) => value);

      expect(error).toMatchObject({ failure: { code: expect.any(String) } });
      expect(JSON.stringify(error)).not.toContain("credential-value-must-not-leak");
      expect(lease.state()).toEqual({ active: false, releases: 1, uses: 1 });
    },
  );

  it("sanitizes Undici failures without exposing credential, URL, headers, or body", async () => {
    const server = await startTcpServer((socket) => {
      socket.once("data", () => socket.destroy(new Error("raw socket secret")));
    });
    const lease = observingLease("credential-value-must-not-leak");
    const error = await transportFor(server.origin, {
      credentialResolver: { resolve: async () => lease },
    }).request({
      ...requestFor(server.origin),
      credential: bearerCredential(),
      headers: { "x-sensitive": "header-value-must-not-leak" },
      path: "/sensitive-operation",
    }, new AbortController().signal).catch((value: unknown) => value);

    expect(error).toMatchObject({
      failure: {
        code: "NETWORK_UNAVAILABLE",
        detail: "Provider operation failed",
      },
    });
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain("credential-value-must-not-leak");
    expect(serialized).not.toContain("header-value-must-not-leak");
    expect(serialized).not.toContain("sensitive-operation");
    expect(serialized).not.toContain(server.origin);
  });
});

function requestFor(origin: string): ProviderHttpRequest {
  return {
    headers: {},
    limits: {
      connect_timeout_ms: 200,
      first_byte_timeout_ms: 200,
      idle_timeout_ms: 200,
      total_timeout_ms: 500,
    },
    method: "GET",
    operation: "read",
    origin,
    path: "/test",
    proxy: null,
  };
}

function transportFor(
  origin: string,
  options: {
    credentialResolver?: CredentialResolverPort;
    lookup?: ProviderLookup;
  } = {},
): ProviderHttpTransport {
  const lookup = options.lookup ?? (async () => [
    { address: "127.0.0.1", family: 4 as const },
  ]);
  return new ProviderHttpTransport({
    credentialResolver: options.credentialResolver ?? {
      async resolve() {
        throw new Error("Credential resolution was not expected");
      },
    },
    endpointPolicy: new ProviderEndpointPolicy({
      lookup,
      testOnlyHttpGrant: createTestOnlyProviderHttpGrant(origin),
    }),
  });
}

async function startHttpServer(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
): Promise<{ close(): Promise<void>; origin: string; port: number }> {
  const server = createHttpServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch(() => {
      response.destroy();
    });
  });
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("HTTP fixture did not expose an address");
  }
  const fixture = {
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    },
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
  };
  openServers.push(fixture);
  return fixture;
}

async function startTcpServer(
  handler: (socket: Socket) => void = () => undefined,
): Promise<{ close(): Promise<void>; origin: string; port: number }> {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    handler(socket);
  });
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("TCP fixture did not expose an address");
  }
  const fixture = {
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    },
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
  };
  openServers.push(fixture);
  return fixture;
}

async function listenConnectFixture(server: TcpServer): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("CONNECT fixture did not expose an address");
  }
  openServers.push({
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    },
  });
  return address.port;
}

// Self-signed for provider.example. This key is public test fixture data.
const CONNECT_TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBmzCCAUGgAwIBAgIBATAKBggqhkjOPQQDAjAbMRkwFwYDVQQDDBBwcm92aWRl
ci5leGFtcGxlMCAXDTIwMDEwMTAwMDAwMFoYDzIxMjAwMTAxMDAwMDAwWjAbMRkw
FwYDVQQDDBBwcm92aWRlci5leGFtcGxlMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcD
QgAEhTu3U6suqB/UJOCGVJmrsmvWOJZ8GZoWMRRT2tyO1A1ZBvhvJov+cBnjixvp
tgSivv8+lsdBOo8eXoB1Y4Y9SKN0MHIwGwYDVR0RBBQwEoIQcHJvdmlkZXIuZXhh
bXBsZTAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIChDATBgNVHSUEDDAK
BggrBgEFBQcDATAdBgNVHQ4EFgQUeQbqGnJi8t8qiKjTA5ajml98e0MwCgYIKoZI
zj0EAwIDSAAwRQIgKcDoAcQ0+DjCZLoMFU1gAeIr2qZC/f4E3YGltsyWOCcCIQDi
3cBeGwgTL0+QoT/H8WY2KyAIml+MQHIfFngJU3a9jA==
-----END CERTIFICATE-----`;
const CONNECT_TEST_KEY = createPrivateKey({
  format: "der",
  type: "pkcs8",
  key: Buffer.from(
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgsx0cTGXsA13tj29W" +
    "5YbYEUELlw4Z9DdMHaAoSSj9iPChRANCAASFO7dTqy6oH9Qk4IZUmauya9Y4lnw" +
    "ZmhYxFFPa3I7UDVkG+G8mi/5wGeOLG+m2BKK+/z6Wx0E6jx5egHVjhj1I",
    "base64",
  ),
}).export({ format: "pem", type: "pkcs8" });

async function listen(server: { listen(...args: unknown[]): unknown }): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    (server.listen as (
      port: number,
      host: string,
      callback: () => void,
    ) => unknown)(0, "127.0.0.1", resolve);
    (server as unknown as { once(event: string, callback: (error: Error) => void): void })
      .once("error", reject);
  });
}

async function readRequestBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

function observingLease(secret: string): CredentialLease & {
  state(): { active: boolean; releases: number; uses: number };
} {
  let active = false;
  let releases = 0;
  let uses = 0;
  return {
    state: () => ({ active, releases, uses }),
    async use<T>(consumer: (value: Uint8Array) => Promise<T>): Promise<T> {
      uses += 1;
      active = true;
      const bytes = new TextEncoder().encode(secret);
      try {
        return await consumer(bytes);
      } finally {
        bytes.fill(0);
        active = false;
        releases += 1;
      }
    },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  reject(error: Error): void;
  resolve(value: T): void;
} {
  let reject!: (error: Error) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next, fail) => {
    reject = fail;
    resolve = next;
  });
  return { promise, reject, resolve };
}
