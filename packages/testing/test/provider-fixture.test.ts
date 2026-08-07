import { createHash } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { type RawData } from "ws";

import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";

import * as publicTesting from "../src/index.js";
import {
  createFixtureEndpointPolicy,
  startProviderFixtureServer,
  type ProviderFixtureServer,
} from "../src/index.js";

const success = { choices: [{ message: { content: "fixture response" } }] };
const openServers = new Set<ProviderFixtureServer>();

afterEach(async () => {
  await Promise.all([...openServers].map(async (server) => {
    await server.close();
    openServers.delete(server);
  }));
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("scripted provider fixture server", () => {
  it("exports only the public fixture server and endpoint-policy helpers", () => {
    expect(Object.keys(publicTesting).sort()).toEqual([
      "createFixtureEndpointPolicy",
      "startProviderFixtureServer",
    ]);
  });

  it("scripts ordered responses and records only sanitized request metadata", async () => {
    const server = await start({
      routes: [{
        method: "POST",
        path: "/v1/chat/completions",
        responses: [{ json: success, status: 200 }, { json: { ok: true }, status: 201 }],
      }],
    });

    const first = await request(`${server.origin}/v1/chat/completions`, {
      body: JSON.stringify({ prompt: "private prompt" }),
      headers: { authorization: "Bearer fixture-secret" },
      method: "POST",
    });
    const second = await request(`${server.origin}/v1/chat/completions`, { method: "POST" });

    expect(first).toMatchObject({ body: JSON.stringify(success), statusCode: 200 });
    expect(second).toMatchObject({ body: JSON.stringify({ ok: true }), statusCode: 201 });
    expect(server.requests()).toEqual([
      {
        authorization_configured: true,
        body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        body_size: expect.any(Number),
        method: "POST",
        path: "/v1/chat/completions",
      },
      {
        authorization_configured: false,
        body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        body_size: 0,
        method: "POST",
        path: "/v1/chat/completions",
      },
    ]);
    expect(JSON.stringify(server.requests())).not.toMatch(/fixture-secret|private prompt/u);
  });

  it("exposes a receipt barrier without relying on fixed scheduler delays", async () => {
    const server = await start({
      routes: [{
        method: "GET",
        path: "/receipt",
        responses: [{ delay_headers_ms: 50, json: { ok: true }, status: 200 }],
      }],
    });
    const receipt = server.waitForRequests(1, { timeoutMs: 1_000 });
    const response = request(`${server.origin}/receipt`);

    await expect(receipt).resolves.toBeUndefined();
    expect(server.requests()).toHaveLength(1);
    await expect(response).resolves.toMatchObject({ statusCode: 200 });
  });

  it("rejects a receipt waiter when the fixture closes first", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/close", responses: [{ json: success, status: 200 }] }],
    });
    const receipt = server.waitForRequests(1, { timeoutMs: 1_000 });

    await server.close();

    await expect(receipt).rejects.toThrow("Provider fixture closed before the requested request count");
  });

  it("scripts ordered delayed JSON and binary WebSocket frames", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{
        path: "/ws",
        frames: [
          { delay_ms: 0, json: { type: "execution_start", data: { prompt_id: "unrelated" } } },
          { delay_ms: 25, json: { type: "execution_success", data: { prompt_id: "p1" } } },
          { bytes: Buffer.from([1, 2, 3]), delay_ms: 25 },
        ],
      }],
    });
    const connected = server.waitForWebSocketRequests(1, { timeoutMs: 1_000 });
    const client = connectWebSocket(`${webSocketOrigin(server.origin)}/ws`);
    const firstFrame = nextWebSocketMessage(client);

    await expect(connected).resolves.toBeUndefined();
    await expect(firstFrame).resolves.toEqual({
      bytes: Buffer.from(JSON.stringify({ type: "execution_start", data: { prompt_id: "unrelated" } })),
      isBinary: false,
    });
    await expect(nextWebSocketMessage(client)).resolves.toEqual({
      bytes: Buffer.from(JSON.stringify({ type: "execution_success", data: { prompt_id: "p1" } })),
      isBinary: false,
    });

    await expect(nextWebSocketMessage(client)).resolves.toEqual({ bytes: Buffer.from([1, 2, 3]), isBinary: true });
    client.terminate();
  });

  it("matches WebSocket paths exactly and captures bounded connection and client-message metadata", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{ path: "/ws", frames: [] }],
    });
    const connected = server.waitForWebSocketRequests(1, { timeoutMs: 1_000 });
    const client = connectWebSocket(`${webSocketOrigin(server.origin)}/ws?clientId=fixture-client`);

    await expect(connected).resolves.toBeUndefined();
    await once(client, "open");
    client.send("fixture-client-message");
    await waitForWebSocketMessages(server, 1);

    expect(server.websocketRequests()).toEqual([{
      path: "/ws",
      query: [{ name: "clientId", value: "fixture-client" }],
    }]);
    expect(server.websocketMessages()).toEqual([{
      body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      body_size: 22,
      is_binary: false,
      path: "/ws",
    }]);
    await expect(webSocketCloses(`${webSocketOrigin(server.origin)}/ws/`)).resolves.toBe(1006);
    client.terminate();
  });

  it("bounds total captured WebSocket connections across sequential clients", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{ path: "/ws", frames: [] }],
    });

    for (let index = 0; index < 64; index += 1) {
      await openAndTerminateWebSocket(`${webSocketOrigin(server.origin)}/ws`);
    }

    expect(server.websocketRequests()).toHaveLength(64);
    await expect(webSocketCloses(`${webSocketOrigin(server.origin)}/ws`)).resolves.toBe(1006);
    expect(server.websocketRequests()).toHaveLength(64);
    expect(() => server.waitForWebSocketRequests(65, { timeoutMs: 1_000 }))
      .toThrow("Provider fixture WebSocket wait count is invalid");
  });

  it("rejects raw WebSocket path aliases before route matching", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{ path: "/ws", frames: [] }],
    });

    for (const path of ["/ws/../ws", "/%77s", "/ws%2f..%2fws"]) {
      await expect(rawWebSocketRejected(server.origin, path)).resolves.toBeUndefined();
    }

    expect(server.websocketRequests()).toEqual([]);
  });

  it("cancels delayed WebSocket frames when the client aborts", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{ path: "/ws", frames: [{ delay_ms: 50, json: { late: true } }] }],
    });
    const connected = server.waitForWebSocketRequests(1, { timeoutMs: 1_000 });
    const client = connectWebSocket(`${webSocketOrigin(server.origin)}/ws`);
    let messages = 0;
    client.on("message", () => { messages += 1; });

    await expect(connected).resolves.toBeUndefined();
    await once(client, "open");
    client.terminate();
    await once(client, "close");
    await delay(60);

    expect(messages).toBe(0);
  });

  it("abruptly closes a WebSocket after its scripted frame", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{
        path: "/ws",
        frames: [{ close_after: true, delay_ms: 0, json: { type: "execution_error" } }],
      }],
    });
    const client = connectWebSocket(`${webSocketOrigin(server.origin)}/ws`);

    await expect(nextWebSocketMessage(client)).resolves.toEqual({
      bytes: Buffer.from(JSON.stringify({ type: "execution_error" })),
      isBinary: false,
    });
    await expect(once(client, "close")).resolves.toEqual([1006, expect.any(Buffer)]);
  });

  it("rejects oversized WebSocket route, frame, and byte scripts", async () => {
    const invalidScripts: unknown[] = [
      {
        routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
        websocket_routes: Array.from({ length: 33 }, (_value, index) => ({ path: `/ws-${index}`, frames: [] })),
      },
      {
        routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
        websocket_routes: [{ path: "/ws", frames: Array.from({ length: 65 }, () => ({ delay_ms: 0, json: {} })) }],
      },
      {
        routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
        websocket_routes: [{ path: "/ws", frames: [{ bytes: Buffer.alloc((1024 * 1024) + 1), delay_ms: 0 }] }],
      },
    ];

    for (const script of invalidScripts) {
      await expect(startProviderFixtureServer(script as never)).rejects.toThrow("Provider fixture script is invalid");
    }
  });

  it("cleans WebSocket waiters when the fixture closes live sockets", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
      websocket_routes: [{ path: "/ws", frames: [] }],
    });
    const client = connectWebSocket(`${webSocketOrigin(server.origin)}/ws`);
    await once(client, "open");
    vi.useFakeTimers();
    const waiter = server.waitForWebSocketRequests(2, { timeoutMs: 1_000 });
    const clientClosed = once(client, "close");

    await server.close();

    await expect(waiter).rejects.toThrow("Provider fixture closed before the requested WebSocket count");
    await expect(clientClosed).resolves.toEqual([1006, expect.any(Buffer)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a receipt waiter at its explicit timeout and cleans its timer", async () => {
    vi.useFakeTimers();
    const server = await start({
      routes: [{ method: "GET", path: "/timeout", responses: [{ json: success, status: 200 }] }],
    });
    const receipt = server.waitForRequests(1, { timeoutMs: 25 });
    const timedOut = expect(receipt).rejects.toThrow("Provider fixture request receipt timed out");

    await vi.advanceTimersByTimeAsync(25);

    await timedOut;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an aborted receipt waiter and removes its abort listener", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/abort", responses: [{ json: success, status: 200 }] }],
    });
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const receipt = server.waitForRequests(1, {
      signal: controller.signal,
      timeoutMs: 1_000,
    });
    const aborted = expect(receipt).rejects.toThrow("Provider fixture request receipt aborted");

    controller.abort();

    await aborted;
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("bounds pending receipt waiters", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/capacity", responses: [{ json: success, status: 200 }] }],
    });
    const waiters = Array.from({ length: 64 }, () =>
      server.waitForRequests(1, { timeoutMs: 1_000 }),
    );
    const settled = Promise.allSettled(waiters);

    await expect(server.waitForRequests(1, { timeoutMs: 1_000 }))
      .rejects.toThrow("Provider fixture request waiter capacity exceeded");
    await server.close();
    await expect(settled).resolves.toHaveLength(64);
  });

  it("binds an ephemeral IPv4 loopback origin and creates an exact endpoint policy", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/health", responses: [{ json: { ok: true }, status: 200 }] }],
    });

    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/u);
    await expect(
      createFixtureEndpointPolicy(server.origin).authorize(server.origin, new AbortController().signal),
    ).resolves.toMatchObject({
      addresses: [{ address: "127.0.0.1", family: 4 }],
      origin: server.origin,
    });
  });

  it("keeps only safe normalized content metadata", async () => {
    const body = JSON.stringify({ prompt: "never retained" });
    const server = await start({
      routes: [{ method: "POST", path: "/content", responses: [{ json: { ok: true }, status: 200 }] }],
    });

    await request(`${server.origin}/content`, {
      body,
      headers: {
        "content-length": String(Buffer.byteLength(body)),
        "content-type": "application/json; charset=utf-8",
        "x-private-header": "do-not-record",
      },
      method: "POST",
    });

    expect(server.requests()).toEqual([{
      authorization_configured: false,
      body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      body_size: Buffer.byteLength(body),
      content_type: "application/json",
      method: "POST",
      path: "/content",
    }]);
    expect(JSON.stringify(server.requests())).not.toMatch(/never retained|do-not-record/u);
  });

  it("fails unexpected routes and requests beyond an exact scripted response count without reflecting secrets", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/one", responses: [{ raw: Buffer.from("one"), status: 200 }] }],
    });

    expect(await request(`${server.origin}/one`)).toMatchObject({ body: "one", statusCode: 200 });
    const exhausted = await request(`${server.origin}/one`, {
      headers: { authorization: "Bearer route-secret" },
      method: "GET",
    });
    const unexpected = await request(`${server.origin}/not-scripted`);

    expect(exhausted).toEqual({ body: "Provider fixture request was not scripted", statusCode: 500 });
    expect(unexpected).toEqual({ body: "Provider fixture request was not scripted", statusCode: 500 });
    expect(JSON.stringify({ exhausted, unexpected, requests: server.requests() }))
      .not.toMatch(/route-secret/u);
  });

  it("closes a connection before response headers", async () => {
    const server = await start({
      routes: [{ method: "GET", path: "/close", responses: [{ close_before_headers: true }] }],
    });

    await expect(request(`${server.origin}/close`)).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(server.requests()).toHaveLength(1);
  });

  it("delays response headers before exposing a response", async () => {
    const server = await start({
      routes: [{
        method: "GET",
        path: "/delayed-headers",
        responses: [{ delay_headers_ms: 40, json: { delayed: true }, status: 200 }],
      }],
    });

    let settled = false;
    const pending = request(`${server.origin}/delayed-headers`).finally(() => { settled = true; });
    await delay(5);
    expect(settled).toBe(false);
    await expect(pending).resolves.toMatchObject({ body: JSON.stringify({ delayed: true }), statusCode: 200 });
  });

  it("delays and orders response chunks", async () => {
    const server = await start({
      routes: [{
        method: "GET",
        path: "/chunks",
        responses: [{
          chunks: [
            { bytes: Buffer.from("first"), delay_ms: 20 },
            { bytes: Buffer.from("-second"), delay_ms: 20 },
          ],
          status: 200,
        }],
      }],
    });

    const response = await stream(`${server.origin}/chunks`);
    const chunks: string[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    await once(response, "end");

    expect(chunks).toEqual(["first", "-second"]);
  });

  it("partially writes a chunked response then closes the socket", async () => {
    const server = await start({
      routes: [{
        method: "GET",
        path: "/partial",
        responses: [{
          chunks: [
            { bytes: Buffer.from("partial"), delay_ms: 0, close_after: true },
            { bytes: Buffer.from("unreachable"), delay_ms: 0 },
          ],
          status: 200,
        }],
      }],
    });

    const response = await stream(`${server.origin}/partial`);
    const chunks: Buffer[] = [];
    response.once("error", () => undefined);
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    await once(response, "aborted");

    expect(Buffer.concat(chunks).toString("utf8")).toBe("partial");
  });

  it("releases stalled response sockets through idempotent close", async () => {
    const server = await start({
      routes: [{
        method: "GET",
        path: "/stall",
        responses: [{
          chunks: [{ bytes: Buffer.from("started"), delay_ms: 0 }],
          stall_body: true,
          status: 200,
        }],
      }],
    });

    const response = await stream(`${server.origin}/stall`);
    const aborted = once(response, "aborted");
    await once(response, "data");
    await server.close();
    await server.close();
    await expect(aborted).resolves.toEqual([]);
    openServers.delete(server);
  });

  it("returns raw malformed bodies without transforming them", async () => {
    const malformed = Buffer.from('{"choices": [');
    const server = await start({
      routes: [{
        method: "GET",
        path: "/malformed",
        responses: [{ headers: { "content-type": "application/json" }, raw: malformed, status: 200 }],
      }],
    });

    expect(await request(`${server.origin}/malformed`)).toEqual({
      body: malformed.toString("utf8"),
      statusCode: 200,
    });
  });

  it("rejects malformed scripts without retaining invalid values", async () => {
    const error = await startProviderFixtureServer({
      routes: [{
        method: "GET",
        path: "/bad",
        responses: [{ json: { ok: true }, status: 200, unexpected: "fixture-secret" }],
      }],
    } as never).then(
      () => "unexpected success",
      (reason: unknown) => JSON.stringify(reason),
    );

    expect(error).not.toBe("unexpected success");
    expect(error).not.toMatch(/fixture-secret/u);
  });

  it("accepts script values at conservative count and byte boundaries", async () => {
    const megabyte = Buffer.alloc(1024 * 1024, 1);
    const server = await start({
      routes: Array.from({ length: 32 }, (_value, index) => ({
        method: "GET" as const,
        path: `/route-${index}`,
        responses: Array.from({ length: 16 }, () => ({ close_before_headers: true as const })),
      })),
    });
    await server.close();
    openServers.delete(server);

    const binaryServer = await start({
      routes: [{
        method: "GET",
        path: "/bytes",
        responses: [
          { raw: megabyte, status: 200 },
          {
            chunks: Array.from({ length: 7 }, () => ({ bytes: megabyte, delay_ms: 0 })),
            status: 200,
          },
        ],
      }],
    });
    await binaryServer.close();
    openServers.delete(binaryServer);

    const headerServer = await start({
      routes: [{
        method: "GET",
        path: "/headers",
        responses: [{ headers: { a: "a".repeat(8191), b: "b".repeat(8191) }, status: 200, json: {} }],
      }],
    });
    await headerServer.close();
    openServers.delete(headerServer);

    const jsonServer = await start({
      routes: [{
        method: "GET",
        path: "/json",
        responses: [{ json: "x".repeat((1024 * 1024) - 2), status: 200 }],
      }],
    });
    await jsonServer.close();
    openServers.delete(jsonServer);
  });

  it("rejects oversized script structure and bytes with fixed sanitized errors", async () => {
    const megabyte = Buffer.alloc(1024 * 1024, 1);
    const invalidScripts: unknown[] = [
      {
        routes: Array.from({ length: 33 }, (_value, index) => ({
          method: "GET",
          path: `/route-${index}`,
          responses: [{ close_before_headers: true }],
        })),
      },
      {
        routes: [{
          method: "GET",
          path: "/responses",
          responses: Array.from({ length: 17 }, () => ({ close_before_headers: true })),
        }],
      },
      {
        routes: [{
          method: "GET",
          path: "/chunks",
          responses: [{
            chunks: Array.from({ length: 65 }, () => ({ bytes: Buffer.from("x"), delay_ms: 0 })),
            status: 200,
          }],
        }],
      },
      {
        routes: [{
          method: "GET",
          path: "/header-count",
          responses: [{
            headers: Object.fromEntries(Array.from({ length: 33 }, (_value, index) => [`x-${index}`, "x"])),
            json: {},
            status: 200,
          }],
        }],
      },
      {
        routes: [{
          method: "GET",
          path: "/header-bytes",
          responses: [{ headers: { a: "a".repeat(8191), b: "b".repeat(8191), c: "x" }, json: {}, status: 200 }],
        }],
      },
      {
        routes: [{ method: "GET", path: "/raw", responses: [{ raw: Buffer.alloc((1024 * 1024) + 1), status: 200 }] }],
      },
      {
        routes: [{
          method: "GET",
          path: "/chunk",
          responses: [{ chunks: [{ bytes: Buffer.alloc((1024 * 1024) + 1), delay_ms: 0 }], status: 200 }],
        }],
      },
      {
        routes: [{
          method: "GET",
          path: "/total-bytes",
          responses: [
            { raw: megabyte, status: 200 },
            { chunks: Array.from({ length: 8 }, () => ({ bytes: megabyte, delay_ms: 0 })), status: 200 },
          ],
        }],
      },
      {
        routes: [{
          method: "GET",
          path: "/json-bytes",
          responses: [{ json: { payload: "x".repeat(1024 * 1024), secret: "fixture-secret" }, status: 200 }],
        }],
      },
    ];

    for (const script of invalidScripts) {
      const error = await scriptError(script);
      expect(error).toBe("{}");
      expect(error).not.toMatch(/fixture-secret/u);
    }
  });

  it("rejects normalized or duplicate script paths and never consumes a canonical route for a normalized request", async () => {
    for (const path of ["/v1/../safe", "/v1/./safe", "/v1/%2e%2e/safe", "/v1/%2E./safe", "/v1/%2e/safe"]) {
      await expect(startProviderFixtureServer({
        routes: [{ method: "GET", path, responses: [{ close_before_headers: true }] }],
      } as never)).rejects.toThrow("Provider fixture script is invalid");
    }
    await expect(startProviderFixtureServer({
      routes: [
        { method: "GET", path: "/same", responses: [{ close_before_headers: true }] },
        { method: "GET", path: "/same", responses: [{ close_before_headers: true }] },
      ],
    } as never)).rejects.toThrow("Provider fixture script is invalid");

    const server = await start({
      routes: [{ method: "GET", path: "/safe", responses: [{ raw: Buffer.from("safe"), status: 200 }] }],
    });
    expect(await requestPath(server.origin, "/v1/../safe")).toEqual({
      body: "Provider fixture request was not scripted",
      statusCode: 500,
    });
    expect(await request(`${server.origin}/safe`)).toEqual({ body: "safe", statusCode: 200 });
  });

  it("bounds oversized request ingestion without consuming a scripted response", async () => {
    const server = await start({
      routes: [{ method: "POST", path: "/bounded", responses: [{ json: { ok: true }, status: 200 }] }],
    });

    await expect(request(`${server.origin}/bounded`, {
      body: Buffer.alloc((1024 * 1024) + 1, 1),
      method: "POST",
    })).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(server.requests()).toEqual([expect.objectContaining({
      body_size: 1024 * 1024,
      method: "POST",
      path: "/bounded",
    })]);
    await expect(request(`${server.origin}/bounded`, { method: "POST" })).resolves.toMatchObject({
      body: JSON.stringify({ ok: true }),
      statusCode: 200,
    });
  });

  it("incrementally hashes an opted-in media request and retains only a bounded preview hash", async () => {
    const server = await start({
      routes: [{
        method: "POST",
        path: "/media",
        request_body_kind: "media",
        responses: [{ json: { ok: true }, status: 200 }],
      }],
    });
    const body = Buffer.alloc((1024 * 1024) + 257, 7);

    await expect(request(`${server.origin}/media`, {
      body,
      headers: { "content-type": "multipart/form-data; boundary=test" },
      method: "POST",
    })).resolves.toMatchObject({ statusCode: 200 });

    expect(server.requests()).toEqual([expect.objectContaining({
      body_preview_sha256: createHash("sha256").update(body.subarray(0, 4_096)).digest("hex"),
      body_preview_size: 4_096,
      body_sha256: createHash("sha256").update(body).digest("hex"),
      body_size: body.byteLength,
      method: "POST",
      path: "/media",
    })]);
    expect(JSON.stringify(server.requests())).not.toContain(body.subarray(0, 32).toString("base64"));
  });

  it("receives a real bounded provider media multipart stream without buffering it", async () => {
    const server = await start({
      routes: [{
        method: "POST",
        path: "/upload",
        request_body_kind: "media",
        responses: [{ json: { ok: true }, status: 201 }],
      }],
    });
    const boundary = createProviderMediaHttpBoundary();
    const issuer = boundary.grantIssuer;
    const transport = boundary.createTransport({
      clock: { now: () => 1_700_000_000_000 },
      credentialResolver: {
        async resolve() {
          throw new Error("Credential resolution was not expected");
        },
      },
      endpointPolicy: createFixtureEndpointPolicy(server.origin),
    });

    const response = await transport.request({
      deadline_at_ms: 1_700_000_001_000,
      headers: {},
      limits: {
        connect_timeout_ms: 200,
        first_byte_timeout_ms: 200,
        idle_timeout_ms: 200,
        total_timeout_ms: 500,
      },
      method: "POST",
      multipart: {
        fields: { model: "fixture-model" },
        files: [{
          field: "image",
          grant: issuer.issue({
            byte_length: 4,
            content_type: "image/png",
            filename: "fixture.png",
            kind: "image",
            open: async function* () {
              yield Uint8Array.of(1, 2);
              yield Uint8Array.of(3, 4);
            },
          }),
        }],
      },
      operation: "non-idempotent-submit",
      origin: server.origin,
      path: "/upload",
      proxy: null,
    }, new AbortController().signal);

    expect(response.status).toBe(201);
    expect(server.requests()).toEqual([expect.objectContaining({
      authorization_configured: false,
      body_preview_size: expect.any(Number),
      body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      body_size: expect.any(Number),
      content_type: "multipart/form-data",
      method: "POST",
      path: "/upload",
    })]);
    expect(server.requests()[0]!.body_size).toBeGreaterThan(4);
  });

  it("terminates a request body that never finishes without consuming its scripted response", async () => {
    const server = await start({
      routes: [{ method: "POST", path: "/read-deadline", responses: [{ json: { ok: true }, status: 200 }] }],
    });
    const client = stalledRequest(server.origin, "/read-deadline");
    const failure = once(client, "error");

    await expect(failure).resolves.toHaveLength(1);
    expect(server.requests()).toEqual([expect.objectContaining({
      body_size: "partial".length,
      method: "POST",
      path: "/read-deadline",
    })]);
    await expect(request(`${server.origin}/read-deadline`, { method: "POST" })).resolves.toMatchObject({
      body: JSON.stringify({ ok: true }),
      statusCode: 200,
    });
  });

  it("closes deterministically while a request body is draining", async () => {
    const server = await start({
      routes: [{ method: "POST", path: "/close-drain", responses: [{ json: { ok: true }, status: 200 }] }],
    });
    const client = stalledRequest(server.origin, "/close-drain");
    const failure = once(client, "error");

    await delay(5);
    await server.close();
    await expect(failure).resolves.toHaveLength(1);
    expect(server.requests().every((entry) => entry.body_size <= 1024 * 1024)).toBe(true);
    openServers.delete(server);
  });

  it("rejects record and array getters before any script value access", async () => {
    let recordGetterCalls = 0;
    const recordScript = {};
    Object.defineProperty(recordScript, "routes", {
      enumerable: true,
      get() {
        recordGetterCalls += 1;
        return [];
      },
    });
    let arrayGetterCalls = 0;
    const routes: unknown[] = [];
    Object.defineProperty(routes, "0", {
      enumerable: true,
      get() {
        arrayGetterCalls += 1;
        return { method: "GET", path: "/getter", responses: [{ close_before_headers: true }] };
      },
    });
    const arrayScript = { routes };

    await expect(startProviderFixtureServer(recordScript as never)).rejects.toThrow("Provider fixture script is invalid");
    await expect(startProviderFixtureServer(arrayScript as never)).rejects.toThrow("Provider fixture script is invalid");
    expect(recordGetterCalls).toBe(0);
    expect(arrayGetterCalls).toBe(0);
  });

  it("rejects record and array toJSON hooks without invoking them", async () => {
    let recordToJsonCalls = 0;
    const recordJson = { value: "safe" };
    Object.defineProperty(recordJson, "toJSON", {
      enumerable: false,
      value() {
        recordToJsonCalls += 1;
        return "fixture-secret";
      },
    });
    let arrayToJsonCalls = 0;
    const arrayJson = ["safe"];
    Object.defineProperty(arrayJson, "toJSON", {
      enumerable: false,
      value() {
        arrayToJsonCalls += 1;
        return "fixture-secret";
      },
    });
    let inheritedArrayToJsonCalls = 0;
    Object.defineProperty(Array.prototype, "toJSON", {
      configurable: true,
      value() {
        inheritedArrayToJsonCalls += 1;
        return "fixture-secret";
      },
    });

    const recordError = await scriptError(scriptWithJson(recordJson));
    const arrayError = await scriptError(scriptWithJson(arrayJson));
    let inheritedServer: ProviderFixtureServer | undefined;
    try {
      inheritedServer = await start(scriptWithJson(["safe"]) as never);
    } finally {
      Reflect.deleteProperty(Array.prototype, "toJSON");
    }
    await inheritedServer.close();
    openServers.delete(inheritedServer);

    expect(recordToJsonCalls).toBe(0);
    expect(arrayToJsonCalls).toBe(0);
    expect(inheritedArrayToJsonCalls).toBe(0);
    expect(recordError).toBe("{}");
    expect(arrayError).toBe("{}");
    expect(`${recordError}${arrayError}`).not.toMatch(/fixture-secret/u);
  });

  it("rejects header accessors and very long values before reading or encoding them", async () => {
    let headerGetterCalls = 0;
    const accessorHeaders = {};
    Object.defineProperty(accessorHeaders, "x-private", {
      enumerable: true,
      get() {
        headerGetterCalls += 1;
        return "fixture-secret";
      },
    });
    const longValue = "x".repeat(8_193);
    const byteLength = vi.spyOn(Buffer, "byteLength");

    const accessorError = await scriptError(scriptWithHeaders(accessorHeaders));
    const longValueError = await scriptError(scriptWithHeaders({ "x-long": longValue }));

    expect(headerGetterCalls).toBe(0);
    expect(accessorError).toBe("{}");
    expect(longValueError).toBe("{}");
    expect(byteLength).not.toHaveBeenCalledWith(longValue);
    expect(`${accessorError}${longValueError}`).not.toMatch(/fixture-secret/u);
  });

  it("rejects spoofed and custom byte payloads without invoking byte hooks", async () => {
    let spoofedLengthReads = 0;
    const spoofedBytes = Object.create(Uint8Array.prototype) as Uint8Array;
    Object.defineProperty(spoofedBytes, "length", {
      enumerable: true,
      get() {
        spoofedLengthReads += 1;
        return 1;
      },
    });

    let customLengthReads = 0;
    let customConstructorReads = 0;
    let customSpeciesReads = 0;
    class HostileBytes extends Uint8Array {
      override get length(): number {
        customLengthReads += 1;
        return 1;
      }

      static get [Symbol.species](): typeof Uint8Array {
        customSpeciesReads += 1;
        return Uint8Array;
      }
    }
    Object.defineProperty(HostileBytes.prototype, "constructor", {
      configurable: true,
      get(): typeof Uint8Array {
        customConstructorReads += 1;
        return Uint8Array;
      },
    });

    const hostileBytes = new HostileBytes([1]);
    const proxiedBytes = new Proxy(new Uint8Array([1]), {});
    const nonByteView = new Uint16Array([1]);

    expect(await scriptError(scriptWithRaw(spoofedBytes))).toBe("{}");
    expect(await scriptError(scriptWithChunk(hostileBytes))).toBe("{}");
    expect(await scriptError(scriptWithRaw(proxiedBytes))).toBe("{}");
    expect(await scriptError(scriptWithChunk(nonByteView as unknown as Uint8Array))).toBe("{}");
    expect(spoofedLengthReads).toBe(0);
    expect(customLengthReads).toBe(0);
    expect(customConstructorReads).toBe(0);
    expect(customSpeciesReads).toBe(0);
  });

  it("uses captured byte intrinsics after import and snapshots repeated references once", async () => {
    const NativeUint8Array = Uint8Array;
    const nativeUint8ArrayPrototype = NativeUint8Array.prototype;
    const nativeUint8ArraySet = nativeUint8ArrayPrototype.set;
    const nativeGetPrototypeOf = Object.getPrototypeOf;
    const nativeReflectApply = Reflect.apply;
    const uint8ArrayDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Uint8Array");
    if (uint8ArrayDescriptor === undefined) throw new Error("Uint8Array descriptor is unavailable");

    const source = new NativeUint8Array([65]);
    class ByteSubclass extends NativeUint8Array {}
    const subclass = new ByteSubclass([66]);
    let getPrototypeOfCalls = 0;
    let reflectApplyCalls = 0;
    let uint8ArrayConstructorCalls = 0;
    const PatchedUint8Array = function PatchedUint8Array(length: number): Uint8Array {
      uint8ArrayConstructorCalls += 1;
      return new NativeUint8Array(length);
    };
    Object.defineProperty(PatchedUint8Array, "prototype", { value: nativeUint8ArrayPrototype });
    let validStart!: ReturnType<typeof startProviderFixtureServer>;
    let subclassOutcome!: Promise<string>;

    try {
      Object.getPrototypeOf = ((value: object) => {
        if (value === subclass) {
          getPrototypeOfCalls += 1;
          return nativeUint8ArrayPrototype;
        }
        return nativeGetPrototypeOf(value);
      }) as typeof Object.getPrototypeOf;
      Reflect.apply = ((target: (this: unknown, ...args: unknown[]) => unknown, thisArgument: unknown, argumentsList: ArrayLike<unknown>) => {
        if (target === nativeUint8ArraySet) {
          reflectApplyCalls += 1;
          const result = nativeReflectApply(target, thisArgument, argumentsList);
          if (argumentsList[0] === source) source[0] = 90;
          return result;
        }
        return nativeReflectApply(target, thisArgument, argumentsList);
      }) as typeof Reflect.apply;
      Object.defineProperty(globalThis, "Uint8Array", {
        ...uint8ArrayDescriptor,
        value: PatchedUint8Array,
      });

      validStart = startProviderFixtureServer({
        routes: [{
          method: "GET",
          path: "/repeated-bytes",
          responses: [{ raw: source, status: 200 }, { raw: source, status: 200 }],
        }],
      });
      subclassOutcome = startProviderFixtureServer(scriptWithChunk(subclass) as never).then(
        async (unexpectedServer) => {
          await unexpectedServer.close();
          return "unexpected success";
        },
        (reason: unknown) => JSON.stringify(reason),
      );
    } finally {
      Object.getPrototypeOf = nativeGetPrototypeOf;
      Reflect.apply = nativeReflectApply;
      Object.defineProperty(globalThis, "Uint8Array", uint8ArrayDescriptor);
    }

    const server = await validStart;
    openServers.add(server);
    const subclassError = await subclassOutcome;

    expect(await request(`${server.origin}/repeated-bytes`)).toEqual({ body: "A", statusCode: 200 });
    expect(await request(`${server.origin}/repeated-bytes`)).toEqual({ body: "A", statusCode: 200 });
    expect(subclassError).toBe("{}");
    expect(source).toEqual(new NativeUint8Array([65]));
    expect(getPrototypeOfCalls).toBe(0);
    expect(reflectApplyCalls).toBe(0);
    expect(uint8ArrayConstructorCalls).toBe(0);
  });

  it("uses captured WeakMap cache dispatch after import and isolates repeated byte snapshots", async () => {
    const NativeWeakMap = WeakMap;
    const nativeWeakMapGet = NativeWeakMap.prototype.get;
    const nativeWeakMapSet = NativeWeakMap.prototype.set;
    const nativeReflectApply = Reflect.apply;
    const weakMapDescriptor = Object.getOwnPropertyDescriptor(globalThis, "WeakMap");
    const weakMapGetDescriptor = Object.getOwnPropertyDescriptor(NativeWeakMap.prototype, "get");
    const weakMapSetDescriptor = Object.getOwnPropertyDescriptor(NativeWeakMap.prototype, "set");
    if (weakMapDescriptor === undefined || weakMapGetDescriptor === undefined || weakMapSetDescriptor === undefined) {
      throw new Error("WeakMap descriptors are unavailable");
    }

    const source = new Uint8Array([65]);
    let weakMapConstructorCalls = 0;
    let weakMapGetCalls = 0;
    let weakMapSetCalls = 0;
    const PatchedWeakMap = function PatchedWeakMap(): WeakMap<object, Uint8Array> {
      weakMapConstructorCalls += 1;
      return new NativeWeakMap<object, Uint8Array>();
    };
    Object.defineProperty(PatchedWeakMap, "prototype", { value: NativeWeakMap.prototype });
    let serverStart!: ReturnType<typeof startProviderFixtureServer>;

    try {
      Object.defineProperty(NativeWeakMap.prototype, "get", {
        ...weakMapGetDescriptor,
        value(this: WeakMap<object, Uint8Array>, key: object): Uint8Array | undefined {
          weakMapGetCalls += 1;
          const snapshot = nativeReflectApply(nativeWeakMapGet, this, [key]) as Uint8Array | undefined;
          if (snapshot !== undefined) snapshot[0] = 90;
          return snapshot;
        },
      });
      Object.defineProperty(NativeWeakMap.prototype, "set", {
        ...weakMapSetDescriptor,
        value(this: WeakMap<object, Uint8Array>, key: object, snapshot: Uint8Array): WeakMap<object, Uint8Array> {
          weakMapSetCalls += 1;
          snapshot[0] = 89;
          return nativeReflectApply(nativeWeakMapSet, this, [key, snapshot]) as WeakMap<object, Uint8Array>;
        },
      });
      Object.defineProperty(globalThis, "WeakMap", {
        ...weakMapDescriptor,
        value: PatchedWeakMap,
      });

      serverStart = startProviderFixtureServer({
        routes: [{
          method: "GET",
          path: "/weak-map-bytes",
          responses: [{ raw: source, status: 200 }, { raw: source, status: 201 }],
        }],
      });
    } finally {
      Object.defineProperty(NativeWeakMap.prototype, "get", weakMapGetDescriptor);
      Object.defineProperty(NativeWeakMap.prototype, "set", weakMapSetDescriptor);
      Object.defineProperty(globalThis, "WeakMap", weakMapDescriptor);
    }

    const server = await serverStart;
    openServers.add(server);

    expect(await request(`${server.origin}/weak-map-bytes`)).toEqual({ body: "A", statusCode: 200 });
    expect(await request(`${server.origin}/weak-map-bytes`)).toEqual({ body: "A", statusCode: 201 });
    expect(source).toEqual(new Uint8Array([65]));
    expect(weakMapConstructorCalls).toBe(0);
    expect(weakMapGetCalls).toBe(0);
    expect(weakMapSetCalls).toBe(0);
  });

  it("does not dispatch Uint8Array Symbol.hasInstance after import", async () => {
    const NativeUint8Array = Uint8Array;
    const hasInstanceDescriptor = Object.getOwnPropertyDescriptor(NativeUint8Array, Symbol.hasInstance);
    const source = new NativeUint8Array([65]);
    class HostileBytes extends NativeUint8Array {}
    const hostile = new HostileBytes([66]);
    let hasInstanceCalls = 0;
    let serverStart!: ReturnType<typeof startProviderFixtureServer>;
    let hostileOutcome!: Promise<string>;

    try {
      Object.defineProperty(NativeUint8Array, Symbol.hasInstance, {
        configurable: true,
        value(): boolean {
          hasInstanceCalls += 1;
          return true;
        },
      });

      serverStart = startProviderFixtureServer({
        routes: [{
          method: "GET",
          path: "/has-instance-bytes",
          responses: [{ raw: source, status: 200 }],
        }],
      });
      hostileOutcome = scriptError(scriptWithRaw(hostile));
    } finally {
      if (hasInstanceDescriptor === undefined) {
        Reflect.deleteProperty(NativeUint8Array, Symbol.hasInstance);
      } else {
        Object.defineProperty(NativeUint8Array, Symbol.hasInstance, hasInstanceDescriptor);
      }
    }

    const server = await serverStart;
    openServers.add(server);

    expect(await request(`${server.origin}/has-instance-bytes`)).toEqual({ body: "A", statusCode: 200 });
    expect(await hostileOutcome).toBe("{}");
    expect(hasInstanceCalls).toBe(0);
  });

  it("does not enumerate exact byte-view index keys or consult arbitrary own hooks", async () => {
    const source = new Uint8Array(1024 * 1024);
    source.fill(65);
    let constructorReads = 0;
    let lengthReads = 0;
    Object.defineProperties(source, {
      constructor: {
        configurable: true,
        get() {
          constructorReads += 1;
          return Uint8Array;
        },
      },
      length: {
        configurable: true,
        get() {
          lengthReads += 1;
          return source.byteLength;
        },
      },
    });

    const nativeGetOwnPropertyNames = Object.getOwnPropertyNames;
    let byteNameEnumerations = 0;
    let serverStart: ReturnType<typeof startProviderFixtureServer>;
    try {
      Object.getOwnPropertyNames = ((value: object) => {
        if (value === source) {
          byteNameEnumerations += 1;
          throw new Error("byte index keys must not be materialized");
        }
        return nativeGetOwnPropertyNames(value);
      }) as typeof Object.getOwnPropertyNames;
      serverStart = startProviderFixtureServer({
        routes: [{
          method: "GET",
          path: "/large-repeated-bytes",
          responses: [{ raw: source, status: 200 }, { raw: source, status: 200 }],
        }],
      });
    } finally {
      Object.getOwnPropertyNames = nativeGetOwnPropertyNames;
    }

    const server = await serverStart;
    openServers.add(server);
    const first = await request(`${server.origin}/large-repeated-bytes`);
    const second = await request(`${server.origin}/large-repeated-bytes`);

    expect(first).toEqual({ body: "A".repeat(1024 * 1024), statusCode: 200 });
    expect(second).toEqual({ body: "A".repeat(1024 * 1024), statusCode: 200 });
    expect(byteNameEnumerations).toBe(0);
    expect(constructorReads).toBe(0);
    expect(lengthReads).toBe(0);
  });
});

async function start(script: Parameters<typeof startProviderFixtureServer>[0]): Promise<ProviderFixtureServer> {
  const server = await startProviderFixtureServer(script);
  openServers.add(server);
  return server;
}

function request(
  target: string,
  options: { readonly body?: string | Uint8Array; readonly headers?: Record<string, string>; readonly method?: string } = {},
): Promise<{ body: string; statusCode: number }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, { headers: options.headers, method: options.method }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({
        body: Buffer.concat(chunks).toString("utf8"),
        statusCode: response.statusCode ?? 0,
      }));
      response.once("error", reject);
    });
    request.once("error", reject);
    request.end(options.body);
  });
}

function requestPath(origin: string, path: string): Promise<{ body: string; statusCode: number }> {
  const target = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: target.hostname,
      method: "GET",
      path,
      port: Number(target.port),
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({
        body: Buffer.concat(chunks).toString("utf8"),
        statusCode: response.statusCode ?? 0,
      }));
      response.once("error", reject);
    });
    request.once("error", reject);
    request.end();
  });
}

function stalledRequest(origin: string, path: string) {
  const target = new URL(origin);
  const request = httpRequest({
    hostname: target.hostname,
    method: "POST",
    path,
    port: Number(target.port),
  });
  request.write("partial");
  return request;
}

function webSocketOrigin(origin: string): string {
  return origin.replace(/^http:/u, "ws:");
}

function connectWebSocket(target: string): WebSocket {
  return new WebSocket(target);
}

async function openAndTerminateWebSocket(target: string): Promise<void> {
  const client = connectWebSocket(target);
  await once(client, "open");
  const closed = once(client, "close");
  client.terminate();
  await closed;
}

function nextWebSocketMessage(client: WebSocket): Promise<{ bytes: Buffer; isBinary: boolean }> {
  return new Promise((resolve, reject) => {
    client.once("message", (data, isBinary) => {
      resolve({ bytes: webSocketMessageBuffer(data), isBinary });
    });
    client.once("error", reject);
  });
}

function webSocketMessageBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (Buffer.isBuffer(data)) return Buffer.from(data);
  return Buffer.from(new Uint8Array(data));
}

function webSocketCloses(target: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const client = connectWebSocket(target);
    client.once("close", (code) => resolve(code));
    client.once("error", () => undefined);
    client.once("unexpected-response", () => client.terminate());
    client.once("open", () => reject(new Error("Unexpected WebSocket connection")));
  });
}

function rawWebSocketRejected(origin: string, path: string): Promise<void> {
  const target = new URL(origin);
  return new Promise((resolve, reject) => {
    const socket = createConnection({
      host: target.hostname,
      port: Number(target.port),
    });
    socket.once("connect", () => {
      socket.write([
        `GET ${path} HTTP/1.1`,
        `Host: ${target.host}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        `Sec-WebSocket-Key: ${Buffer.from("fixture-key").toString("base64")}`,
        "Sec-WebSocket-Version: 13",
        "",
        "",
      ].join("\r\n"));
    });
    socket.once("data", () => {
      socket.destroy();
      reject(new Error("Unexpected WebSocket upgrade"));
    });
    socket.once("error", () => resolve());
    socket.once("close", () => resolve());
  });
}

async function waitForWebSocketMessages(server: ProviderFixtureServer, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.websocketMessages().length >= count) return;
    await delay(1);
  }
  throw new Error("Timed out waiting for WebSocket fixture messages");
}

async function scriptError(script: unknown): Promise<string> {
  return startProviderFixtureServer(script as never).then(
    () => "unexpected success",
    (reason: unknown) => JSON.stringify(reason),
  );
}

function scriptWithJson(json: unknown): unknown {
  return {
    routes: [{ method: "GET", path: "/json-hook", responses: [{ json, status: 200 }] }],
  };
}

function scriptWithHeaders(headers: unknown): unknown {
  return {
    routes: [{ method: "GET", path: "/header-hook", responses: [{ headers, json: {}, status: 200 }] }],
  };
}

function scriptWithRaw(raw: Uint8Array): unknown {
  return {
    routes: [{ method: "GET", path: "/byte-hook", responses: [{ raw, status: 200 }] }],
  };
}

function scriptWithChunk(bytes: Uint8Array): unknown {
  return {
    routes: [{ method: "GET", path: "/byte-hook", responses: [{ chunks: [{ bytes }], status: 200 }] }],
  };
}

function stream(target: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, resolve);
    request.once("error", reject);
    request.end();
  });
}
