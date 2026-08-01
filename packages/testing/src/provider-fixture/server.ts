import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { z } from "zod";

import {
  MAX_FIXTURE_WEBSOCKET_BYTES,
  MAX_FIXTURE_WEBSOCKET_FRAMES_PER_ROUTE,
  MAX_FIXTURE_WEBSOCKET_INDIVIDUAL_BYTES,
  MAX_FIXTURE_WEBSOCKET_ROUTES,
  createWebSocketFixture,
  parseWebSocketRoutes,
  type FixtureWebSocketFrame,
  type FixtureWebSocketWaitOptions,
  type ProviderFixtureWebSocketMessage,
  type ProviderFixtureWebSocketRequest,
  type ProviderFixtureWebSocketRoute,
  websocketRoutesSchema,
} from "./websocket.js";

const statusSchema = z.number().int().min(100).max(599);
const delaySchema = z.number().int().min(0).max(30_000);
const headerNameSchema = z.string().max(256).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u);
const headerValueSchema = z.string().max(8_192).refine((value) => !/[\r\n]/u.test(value));
const headersSchema = z.record(headerNameSchema, headerValueSchema);
const methodSchema = z.enum(["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]);
const pathSchema = z.string().min(1).max(2_048).regex(/^\/[^\s?#]*$/u);

const MAX_FIXTURE_ROUTES = 32;
const MAX_FIXTURE_RESPONSES_PER_ROUTE = 16;
const MAX_FIXTURE_CHUNKS_PER_RESPONSE = 64;
const MAX_FIXTURE_HEADERS = 32;
const MAX_FIXTURE_HEADER_BYTES = 16 * 1024;
const MAX_FIXTURE_INDIVIDUAL_BINARY_BYTES = 1024 * 1024;
const MAX_FIXTURE_BINARY_BYTES = 8 * 1024 * 1024;
const MAX_FIXTURE_JSON_BYTES = 1024 * 1024;
const MAX_FIXTURE_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_FIXTURE_GRAPH_ITEMS = 40_000;
const MAX_FIXTURE_RECORD_PROPERTIES = 1_024;
const MAX_FIXTURE_REQUEST_WAIT_COUNT = 10_000;
const MAX_FIXTURE_REQUEST_WAITERS = 64;
const MAX_PROVIDER_REQUEST_BODY_BYTES = 1024 * 1024;
const MAX_PROVIDER_MEDIA_REQUEST_BODY_BYTES = (160 * 1024 * 1024) + (1024 * 1024);
const MAX_PROVIDER_MEDIA_REQUEST_PREVIEW_BYTES = 4 * 1024;
const REQUEST_READ_DEADLINE_MS = 100;
const MEDIA_REQUEST_READ_DEADLINE_MS = 30_000;

const isArrayBufferView = ArrayBuffer.isView;
const nativeGetPrototypeOf = Object.getPrototypeOf;
const nativeReflectApply = Reflect.apply;
const NativeUint8Array = Uint8Array;
const nativeUint8ArrayPrototype = NativeUint8Array.prototype;
const nativeBufferPrototype = Buffer.prototype;
const NativeWeakMap = WeakMap;
const nativeWeakMapGet = NativeWeakMap.prototype.get;
const nativeWeakMapSet = NativeWeakMap.prototype.set;
const typedArrayPrototype = nativeGetPrototypeOf(nativeUint8ArrayPrototype);
const nativeUint8ArraySet = nativeUint8ArrayPrototype.set;
const typedArrayByteLengthGetter = (() => {
  const getter = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get;
  if (getter === undefined) throw new Error("Typed array intrinsics are unavailable");
  return getter;
})();
const nativeByteArraySchema = z.custom<Uint8Array>(isNativeByteArray);

const chunkSchema = z.strictObject({
  bytes: nativeByteArraySchema,
  close_after: z.boolean().optional(),
  delay_ms: delaySchema,
});

const jsonResponseSchema = z.strictObject({
  delay_headers_ms: delaySchema.optional(),
  headers: headersSchema.optional(),
  json: z.unknown(),
  status: statusSchema,
});
const rawResponseSchema = z.strictObject({
  delay_headers_ms: delaySchema.optional(),
  headers: headersSchema.optional(),
  raw: nativeByteArraySchema,
  status: statusSchema,
});
const closeBeforeHeadersResponseSchema = z.strictObject({
  close_before_headers: z.literal(true),
});
const chunksResponseSchema = z.strictObject({
  chunks: z.array(chunkSchema).min(1),
  delay_headers_ms: delaySchema.optional(),
  headers: headersSchema.optional(),
  stall_body: z.boolean().optional(),
  status: statusSchema,
});
const responseSchema = z.union([
  jsonResponseSchema,
  rawResponseSchema,
  closeBeforeHeadersResponseSchema,
  chunksResponseSchema,
]);
const scriptSchema = z.strictObject({
  routes: z.array(z.strictObject({
    method: methodSchema,
    path: pathSchema,
    request_body_kind: z.enum(["control", "media"]).optional(),
    responses: z.array(responseSchema).min(1),
  })).min(1),
  websocket_routes: websocketRoutesSchema,
}).superRefine((script, context) => {
  const routes = new Set<string>();
  for (const [index, route] of script.routes.entries()) {
    const path = canonicalExactPath(route.path);
    if (path === undefined) {
      context.addIssue({
        code: "custom",
        message: "Route path is not exact",
        path: ["routes", index, "path"],
      });
      continue;
    }
    const key = routeKey(route.method, path);
    if (routes.has(key)) {
      context.addIssue({
        code: "custom",
        message: "Route is duplicated",
        path: ["routes", index],
      });
    }
    routes.add(key);
  }
});

export type FixtureChunk = Readonly<{
  readonly bytes: Uint8Array;
  readonly close_after?: boolean;
  readonly delay_ms: number;
}>;

export type {
  FixtureWebSocketFrame,
  FixtureWebSocketWaitOptions,
  ProviderFixtureWebSocketMessage,
  ProviderFixtureWebSocketRequest,
  ProviderFixtureWebSocketRoute,
};

export type ProviderFixtureResponse =
  | Readonly<{ readonly status: number; readonly json: unknown; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number }>
  | Readonly<{ readonly status: number; readonly raw: Uint8Array; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number }>
  | Readonly<{ readonly close_before_headers: true }>
  | Readonly<{ readonly status: number; readonly chunks: readonly FixtureChunk[]; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number; readonly stall_body?: boolean }>;

export interface ProviderFixtureScript {
  readonly routes: readonly Readonly<{
    readonly method: "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT";
    readonly path: string;
    readonly request_body_kind?: ProviderFixtureRequestBodyKind;
    readonly responses: readonly ProviderFixtureResponse[];
  }>[];
  readonly websocket_routes?: readonly ProviderFixtureWebSocketRoute[];
}

export interface ProviderFixtureRequest {
  readonly authorization_configured: boolean;
  readonly body_preview_sha256?: string;
  readonly body_preview_size?: number;
  readonly body_sha256: string;
  readonly body_size: number;
  readonly content_type?: string;
  readonly method: string;
  readonly path: string;
}

export type ProviderFixtureRequestBodyKind = "control" | "media";

export interface ProviderFixtureServer {
  readonly origin: string;
  close(): Promise<void>;
  requests(): readonly ProviderFixtureRequest[];
  waitForRequests(count: number, options: FixtureRequestWaitOptions): Promise<void>;
  websocketMessages(): readonly ProviderFixtureWebSocketMessage[];
  websocketRequests(): readonly ProviderFixtureWebSocketRequest[];
  waitForWebSocketRequests(count: number, options: FixtureWebSocketWaitOptions): Promise<void>;
}

export interface FixtureRequestWaitOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
}

interface RuntimeResponseBase {
  readonly delayHeadersMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

type RuntimeResponse =
  | Readonly<{ readonly kind: "close-before-headers" }>
  | Readonly<RuntimeResponseBase & { readonly body: Uint8Array; readonly kind: "body" }>
  | Readonly<RuntimeResponseBase & { readonly chunks: readonly RuntimeChunk[]; readonly kind: "chunks"; readonly stallBody: boolean }>;

interface RuntimeChunk {
  readonly bytes: Uint8Array;
  readonly closeAfter: boolean;
  readonly delayMs: number;
}

interface FixtureTimer {
  cancel(): void;
  clear(): void;
}

interface RequestWaiter {
  readonly count: number;
  reject(reason: Error): void;
  resolve(): void;
}

interface RuntimeRoute {
  readonly requestBodyKind: ProviderFixtureRequestBodyKind;
  readonly responses: RuntimeResponse[];
}

export async function startProviderFixtureServer(script: ProviderFixtureScript): Promise<ProviderFixtureServer> {
  const parsedScript = parseScript(script);
  const requests: ProviderFixtureRequest[] = [];
  const requestWaiters = new Set<RequestWaiter>();
  const sockets = new Set<Socket>();
  const timers = new Set<FixtureTimer>();
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      response.destroy();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const webSocketFixture = createWebSocketFixture(server, parsedScript.websocketRoutes);

  await listen(server);
  const address = server.address();
  if (
    address === null ||
    typeof address === "string" ||
    address.address !== "127.0.0.1" ||
    address.port < 1 ||
    address.port > 65_535
  ) {
    await webSocketFixture.close();
    await closeServer(server, sockets);
    throw new Error("Provider fixture did not bind an IPv4 loopback origin");
  }
  const origin = `http://127.0.0.1:${address.port}`;

  return Object.freeze({
    origin,
    async close(): Promise<void> {
      if (closePromise !== undefined) return closePromise;
      closed = true;
      for (const timer of timers) timer.cancel();
      for (const waiter of [...requestWaiters]) {
        waiter.reject(new Error("Provider fixture closed before the requested request count"));
      }
      closePromise = webSocketFixture.close().then(async () => closeServer(server, sockets));
      return closePromise;
    },
    requests(): readonly ProviderFixtureRequest[] {
      return Object.freeze([...requests]);
    },
    websocketMessages(): readonly ProviderFixtureWebSocketMessage[] {
      return webSocketFixture.messages();
    },
    websocketRequests(): readonly ProviderFixtureWebSocketRequest[] {
      return webSocketFixture.requests();
    },
    waitForWebSocketRequests(count: number, options: FixtureWebSocketWaitOptions): Promise<void> {
      return webSocketFixture.waitForRequests(count, options);
    },
    waitForRequests(count: number, options: FixtureRequestWaitOptions): Promise<void> {
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_FIXTURE_REQUEST_WAIT_COUNT) {
        throw new TypeError("Provider fixture request wait count is invalid");
      }
      if (
        options === null ||
        typeof options !== "object" ||
        !Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs < 1 ||
        options.timeoutMs > 30_000 ||
        (options.signal !== undefined && !(options.signal instanceof AbortSignal))
      ) {
        throw new TypeError("Provider fixture request wait options are invalid");
      }
      if (requests.length >= count) return Promise.resolve();
      if (closed) {
        return Promise.reject(new Error("Provider fixture closed before the requested request count"));
      }
      if (options.signal?.aborted) {
        return Promise.reject(new Error("Provider fixture request receipt aborted"));
      }
      if (requestWaiters.size >= MAX_FIXTURE_REQUEST_WAITERS) {
        return Promise.reject(new Error("Provider fixture request waiter capacity exceeded"));
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const abort = () => settle(new Error("Provider fixture request receipt aborted"));
        const timer = setTimeout(() => {
          settle(new Error("Provider fixture request receipt timed out"));
        }, options.timeoutMs);
        const settle = (reason?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", abort);
          requestWaiters.delete(waiter);
          if (reason === undefined) resolve();
          else reject(reason);
        };
        const waiter: RequestWaiter = {
          count,
          reject: settle,
          resolve: () => settle(),
        };
        requestWaiters.add(waiter);
        options.signal?.addEventListener("abort", abort, { once: true });
      });
    },
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const exactPath = canonicalExactPath(request.url);
    const route = exactPath === undefined
      ? undefined
      : parsedScript.routes.get(routeKey(request.method ?? "UNKNOWN", exactPath));
    const read = await requestMetadata(
      request,
      exactPath ?? "/",
      timers,
      route?.requestBodyKind ?? "control",
    );
    requests.push(read.metadata);
    for (const waiter of [...requestWaiters]) {
      if (requests.length < waiter.count) continue;
      waiter.resolve();
    }
    if (closed || read.outcome !== "complete") {
      response.destroy();
      return;
    }
    const responseScript = route?.responses.shift();
    if (responseScript === undefined) {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end("Provider fixture request was not scripted");
      return;
    }
    if (responseScript.kind === "close-before-headers") {
      response.socket?.destroy();
      return;
    }
    if (!await wait(responseScript.delayHeadersMs)) return;
    if (closed || response.destroyed) return;
    response.writeHead(responseScript.status, responseScript.headers);
    if (responseScript.kind === "body") {
      response.end(responseScript.body);
      return;
    }
    response.flushHeaders();
    for (const chunk of responseScript.chunks) {
      if (!await wait(chunk.delayMs) || closed || response.destroyed) return;
      if (chunk.closeAfter) {
        response.write(chunk.bytes, () => response.socket?.destroy());
        return;
      }
      response.write(chunk.bytes);
    }
    if (!responseScript.stallBody) response.end();
  }

  function wait(milliseconds: number): Promise<boolean> {
    if (closed) return Promise.resolve(false);
    if (milliseconds === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      createTimer(milliseconds, () => resolve(!closed), () => resolve(false));
    });
  }

  function createTimer(
    milliseconds: number,
    elapsed: () => void,
    cancelled: () => void,
  ): FixtureTimer {
    let settled = false;
    let handle: ReturnType<typeof setTimeout>;
    const timer: FixtureTimer = {
      cancel() {
        if (finish()) cancelled();
      },
      clear() {
        finish();
      },
    };
    handle = setTimeout(() => {
      if (finish()) elapsed();
    }, milliseconds);
    handle.unref();
    timers.add(timer);
    return timer;

    function finish(): boolean {
      if (settled) return false;
      settled = true;
      clearTimeout(handle);
      timers.delete(timer);
      return true;
    }
  }
}

function parseScript(script: ProviderFixtureScript): { readonly routes: Map<string, RuntimeRoute>; readonly websocketRoutes: ReturnType<typeof parseWebSocketRoutes> } {
  try {
    const snapshot = cloneScriptGraph(script);
    preflightScript(snapshot);
    const parsed = scriptSchema.safeParse(snapshot);
    if (!parsed.success) throw new TypeError("Provider fixture script is invalid");
    const routes = new Map<string, RuntimeRoute>();
    for (const route of parsed.data.routes) {
      const path = canonicalExactPath(route.path);
      if (path === undefined) throw new TypeError("Provider fixture script is invalid");
      routes.set(routeKey(route.method, path), Object.freeze({
        requestBodyKind: route.request_body_kind ?? "control",
        responses: route.responses.map(snapshotResponse),
      }));
    }
    return Object.freeze({ routes, websocketRoutes: parseWebSocketRoutes(parsed.data.websocket_routes) });
  } catch {
    throw new TypeError("Provider fixture script is invalid");
  }
}

function cloneScriptGraph(script: unknown): unknown {
  const ancestors = new Set<object>();
  const byteSnapshots = new NativeWeakMap<object, Uint8Array>();
  let items = 0;
  return clone(script);

  function clone(value: unknown): unknown {
    if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
      return value;
    }
    if (isArrayBufferView(value)) return copyScriptByteArray(value);
    if (typeof value !== "object" || value === null || ancestors.has(value)) {
      throw new TypeError("Provider fixture script is invalid");
    }
    if (Array.isArray(value)) return cloneArray(value);
    return cloneRecord(value);
  }

  function cloneArray(value: unknown[]): unknown[] {
    if (nativeGetPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length !== 0) {
      throw new TypeError("Provider fixture script is invalid");
    }
    const length = arrayLength(value);
    if (length > MAX_FIXTURE_GRAPH_ITEMS || Object.getOwnPropertyNames(value).length !== length + 1) {
      throw new TypeError("Provider fixture script is invalid");
    }
    ancestors.add(value);
    const snapshot = new Array<unknown>(length);
    for (let index = 0; index < length; index += 1) {
      consumeItem();
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("Provider fixture script is invalid");
      }
      snapshot[index] = clone(descriptor.value);
    }
    ancestors.delete(value);
    return snapshot;
  }

  function cloneRecord(value: object): Record<string, unknown> {
    if (!isPlainRecord(value) || Object.getOwnPropertySymbols(value).length !== 0) {
      throw new TypeError("Provider fixture script is invalid");
    }
    const names = Object.getOwnPropertyNames(value);
    if (names.length > MAX_FIXTURE_RECORD_PROPERTIES) throw new TypeError("Provider fixture script is invalid");
    ancestors.add(value);
    const snapshot = Object.create(null) as Record<string, unknown>;
    for (const name of names) {
      consumeItem();
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("Provider fixture script is invalid");
      }
      snapshot[name] = clone(descriptor.value);
    }
    ancestors.delete(value);
    return snapshot;
  }

  function consumeItem(): void {
    items += 1;
    if (items > MAX_FIXTURE_GRAPH_ITEMS) throw new TypeError("Provider fixture script is invalid");
  }

  function copyScriptByteArray(value: object): Uint8Array {
    let snapshot = nativeReflectApply(nativeWeakMapGet, byteSnapshots, [value]) as Uint8Array | undefined;
    if (snapshot === undefined) {
      const byteLength = nativeByteArrayLength(value, MAX_FIXTURE_INDIVIDUAL_BINARY_BYTES);
      snapshot = copyNativeByteArray(value, byteLength);
      nativeReflectApply(nativeWeakMapSet, byteSnapshots, [value, snapshot]);
    }
    return copyNativeByteArray(snapshot, nativeByteArrayLength(snapshot, MAX_FIXTURE_INDIVIDUAL_BINARY_BYTES));
  }
}

function preflightScript(script: unknown): void {
  if (!isRecord(script) || !Array.isArray(script.routes) || script.routes.length > MAX_FIXTURE_ROUTES) {
    throw new TypeError("Provider fixture script is invalid");
  }
  let binaryBytes = 0;
  let responseBytes = 0;
  for (const route of script.routes) {
    if (!isRecord(route) || !Array.isArray(route.responses) || route.responses.length > MAX_FIXTURE_RESPONSES_PER_ROUTE) {
      throw new TypeError("Provider fixture script is invalid");
    }
    for (const response of route.responses) {
      if (!isRecord(response)) throw new TypeError("Provider fixture script is invalid");
      assertHeadersWithinBounds(response.headers);
      if (response.raw !== undefined) {
        const bytes = binaryByteLength(response.raw);
        binaryBytes = checkedAdd(binaryBytes, bytes, MAX_FIXTURE_BINARY_BYTES);
        responseBytes = checkedAdd(responseBytes, bytes, MAX_FIXTURE_RESPONSE_BYTES);
      }
      if (response.chunks !== undefined) {
        if (!Array.isArray(response.chunks) || response.chunks.length > MAX_FIXTURE_CHUNKS_PER_RESPONSE) {
          throw new TypeError("Provider fixture script is invalid");
        }
        for (const chunk of response.chunks) {
          if (!isRecord(chunk)) throw new TypeError("Provider fixture script is invalid");
          const bytes = binaryByteLength(chunk.bytes);
          binaryBytes = checkedAdd(binaryBytes, bytes, MAX_FIXTURE_BINARY_BYTES);
          responseBytes = checkedAdd(responseBytes, bytes, MAX_FIXTURE_RESPONSE_BYTES);
        }
      }
      if (Object.hasOwn(response, "json")) {
        responseBytes = checkedAdd(responseBytes, jsonByteLength(response.json), MAX_FIXTURE_RESPONSE_BYTES);
      }
    }
  }
  if (script.websocket_routes === undefined) return;
  if (!Array.isArray(script.websocket_routes) || script.websocket_routes.length > MAX_FIXTURE_WEBSOCKET_ROUTES) {
    throw new TypeError("Provider fixture script is invalid");
  }
  let webSocketBytes = 0;
  for (const route of script.websocket_routes) {
    if (!isRecord(route) || !Array.isArray(route.frames) || route.frames.length > MAX_FIXTURE_WEBSOCKET_FRAMES_PER_ROUTE) {
      throw new TypeError("Provider fixture script is invalid");
    }
    for (const frame of route.frames) {
      if (!isRecord(frame)) throw new TypeError("Provider fixture script is invalid");
      if (frame.bytes !== undefined) {
        const bytes = nativeByteArrayLength(frame.bytes, MAX_FIXTURE_WEBSOCKET_INDIVIDUAL_BYTES);
        webSocketBytes = checkedAdd(webSocketBytes, bytes, MAX_FIXTURE_WEBSOCKET_BYTES);
      }
      if (Object.hasOwn(frame, "json")) {
        webSocketBytes = checkedAdd(webSocketBytes, jsonByteLength(frame.json), MAX_FIXTURE_WEBSOCKET_BYTES);
      }
    }
  }
}

function assertHeadersWithinBounds(value: unknown): void {
  if (value === undefined) return;
  const headers = enumerableDataEntries(value);
  let count = 0;
  let bytes = 0;
  for (const [name, headerValue] of headers) {
    count += 1;
    if (
      count > MAX_FIXTURE_HEADERS ||
      name.length > 256 ||
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name) ||
      typeof headerValue !== "string" ||
      headerValue.length > 8_192 ||
      /[\r\n]/u.test(headerValue)
    ) {
      throw new TypeError("Provider fixture script is invalid");
    }
    bytes = checkedAdd(bytes, Buffer.byteLength(name) + Buffer.byteLength(headerValue), MAX_FIXTURE_HEADER_BYTES);
  }
}

function binaryByteLength(value: unknown): number {
  const byteLength = nativeByteArrayLength(value);
  if (byteLength > MAX_FIXTURE_INDIVIDUAL_BINARY_BYTES) {
    throw new TypeError("Provider fixture script is invalid");
  }
  return byteLength;
}

function copyNativeByteArray(value: unknown, byteLength: number): Uint8Array {
  const snapshot = new NativeUint8Array(byteLength);
  nativeReflectApply(nativeUint8ArraySet, snapshot, [value, 0]);
  return snapshot;
}

function nativeByteArrayLength(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!isNativeByteArray(value)) {
    throw new TypeError("Provider fixture script is invalid");
  }
  const byteLength = nativeReflectApply(typedArrayByteLengthGetter, value, []);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > maximum) {
    throw new TypeError("Provider fixture script is invalid");
  }
  // Exact native prototypes plus captured internal-slot operations make own properties irrelevant.
  return byteLength;
}

function isNativeByteArray(value: unknown): value is Uint8Array {
  if (typeof value !== "object" || value === null || !isArrayBufferView(value)) return false;
  const prototype = nativeGetPrototypeOf(value);
  return prototype === nativeUint8ArrayPrototype || prototype === nativeBufferPrototype;
}

function checkedAdd(current: number, addition: number, maximum: number): number {
  if (!Number.isSafeInteger(addition) || addition < 0 || addition > maximum - current) {
    throw new TypeError("Provider fixture script is invalid");
  }
  return current + addition;
}

function jsonByteLength(value: unknown): number {
  const seen = new Set<object>();
  let bytes = 0;
  visit(value);
  return bytes;

  function add(count: number): void {
    bytes = checkedAdd(bytes, count, MAX_FIXTURE_JSON_BYTES);
  }

  function visit(entry: unknown): void {
    if (entry === null) {
      add(4);
      return;
    }
    switch (typeof entry) {
      case "boolean":
        add(entry ? 4 : 5);
        return;
      case "number":
        if (!Number.isFinite(entry)) throw new TypeError("Provider fixture script is invalid");
        add(32);
        return;
      case "string":
        add(jsonStringByteLength(entry));
        return;
      case "object":
        break;
      default:
        throw new TypeError("Provider fixture script is invalid");
    }
    if (seen.has(entry)) throw new TypeError("Provider fixture script is invalid");
    if (isArrayBufferView(entry)) throw new TypeError("Provider fixture script is invalid");
    seen.add(entry);
    if (Array.isArray(entry)) {
      add(2);
      for (const [index, child] of denseArrayValues(entry).entries()) {
        if (index > 0) add(1);
        visit(child);
      }
      seen.delete(entry);
      return;
    }
    add(2);
    let first = true;
    for (const [key, child] of enumerableDataEntries(entry)) {
      if (!first) add(1);
      first = false;
      add(jsonStringByteLength(key));
      add(1);
      visit(child);
    }
    seen.delete(entry);
  }
}

function jsonStringByteLength(value: string): number {
  let bytes = 2;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      bytes += 2;
    } else if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) {
      if (code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
          continue;
        }
      }
      bytes += 6;
    } else if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else {
      bytes += 3;
    }
    if (bytes > MAX_FIXTURE_JSON_BYTES) throw new TypeError("Provider fixture script is invalid");
  }
  return bytes;
}

function snapshotResponse(response: z.infer<typeof responseSchema>): RuntimeResponse {
  if ("close_before_headers" in response) return Object.freeze({ kind: "close-before-headers" });
  const headers = snapshotHeaders(response.headers, "json" in response);
  const delayHeadersMs = response.delay_headers_ms ?? 0;
  if ("json" in response) {
    return Object.freeze({
      body: encodeJson(response.json),
      delayHeadersMs,
      headers,
      kind: "body",
      status: response.status,
    });
  }
  if ("raw" in response) {
    return Object.freeze({
      body: copyNativeByteArray(response.raw, nativeByteArrayLength(response.raw)),
      delayHeadersMs,
      headers,
      kind: "body",
      status: response.status,
    });
  }
  return Object.freeze({
    chunks: Object.freeze(response.chunks.map((chunk) => Object.freeze({
      bytes: copyNativeByteArray(chunk.bytes, nativeByteArrayLength(chunk.bytes)),
      closeAfter: chunk.close_after ?? false,
      delayMs: chunk.delay_ms,
    }))),
    delayHeadersMs,
    headers,
    kind: "chunks",
    stallBody: response.stall_body ?? false,
    status: response.status,
  });
}

function encodeJson(value: unknown): Uint8Array {
  const chunks: string[] = [];
  const seen = new Set<object>();
  let bytes = 0;
  write(value);
  return Buffer.from(chunks.join(""));

  function append(value: string, byteLength: number): void {
    bytes = checkedAdd(bytes, byteLength, MAX_FIXTURE_JSON_BYTES);
    chunks.push(value);
  }

  function write(entry: unknown): void {
    if (entry === null) {
      append("null", 4);
      return;
    }
    switch (typeof entry) {
      case "boolean":
        append(entry ? "true" : "false", entry ? 4 : 5);
        return;
      case "number": {
        if (!Number.isFinite(entry)) throw new TypeError("Provider fixture script is invalid");
        const encoded = Object.is(entry, -0) ? "0" : String(entry);
        append(encoded, encoded.length);
        return;
      }
      case "string":
        append(encodeJsonString(entry), jsonStringByteLength(entry));
        return;
      case "object":
        break;
      default:
        throw new TypeError("Provider fixture script is invalid");
    }
    if (isArrayBufferView(entry) || seen.has(entry)) throw new TypeError("Provider fixture script is invalid");
    seen.add(entry);
    if (Array.isArray(entry)) {
      append("[", 1);
      for (const [index, child] of denseArrayValues(entry).entries()) {
        if (index > 0) append(",", 1);
        write(child);
      }
      append("]", 1);
      seen.delete(entry);
      return;
    }
    append("{", 1);
    let first = true;
    for (const [key, child] of enumerableDataEntries(entry)) {
      if (!first) append(",", 1);
      first = false;
      append(encodeJsonString(key), jsonStringByteLength(key));
      append(":", 1);
      write(child);
    }
    append("}", 1);
    seen.delete(entry);
  }
}

function encodeJsonString(value: string): string {
  const chunks = ["\""];
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22) chunks.push("\\\"");
    else if (code === 0x5c) chunks.push("\\\\");
    else if (code === 0x08) chunks.push("\\b");
    else if (code === 0x09) chunks.push("\\t");
    else if (code === 0x0a) chunks.push("\\n");
    else if (code === 0x0c) chunks.push("\\f");
    else if (code === 0x0d) chunks.push("\\r");
    else if (code < 0x20) chunks.push(`\\u${code.toString(16).padStart(4, "0")}`);
    else if (code >= 0xd800 && code <= 0xdfff) {
      const next = value.charCodeAt(index + 1);
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        chunks.push(value.slice(index, index + 2));
        index += 1;
      } else {
        chunks.push(`\\u${code.toString(16).padStart(4, "0")}`);
      }
    } else chunks.push(String.fromCharCode(code));
  }
  chunks.push("\"");
  return chunks.join("");
}

function snapshotHeaders(headers: Record<string, string> | undefined, json: boolean): Readonly<Record<string, string>> {
  const snapshot = Object.assign(Object.create(null) as Record<string, string>, headers);
  if (json && !Object.keys(snapshot).some((name) => name.toLowerCase() === "content-type")) {
    snapshot["content-type"] = "application/json; charset=utf-8";
  }
  return Object.freeze(snapshot);
}

async function requestMetadata(
  request: IncomingMessage,
  path: string,
  timers: Set<FixtureTimer>,
  requestBodyKind: ProviderFixtureRequestBodyKind,
): Promise<{ readonly metadata: ProviderFixtureRequest; readonly outcome: "closed" | "complete" | "oversized" | "timed-out" }> {
  const hash = createHash("sha256");
  const previewHash = createHash("sha256");
  const maxBodyBytes = requestBodyKind === "media"
    ? MAX_PROVIDER_MEDIA_REQUEST_BODY_BYTES
    : MAX_PROVIDER_REQUEST_BODY_BYTES;
  let bodySize = 0;
  let previewSize = 0;
  let outcome: "closed" | "complete" | "oversized" | "timed-out" = "complete";
  const deadline = scheduleRequestDeadline(
    request,
    timers,
    requestBodyKind === "media" ? MEDIA_REQUEST_READ_DEADLINE_MS : REQUEST_READ_DEADLINE_MS,
    () => { outcome = "timed-out"; },
    () => { outcome = "closed"; },
  );
  try {
    for await (const chunk of request) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const remaining = maxBodyBytes - bodySize;
      if (bytes.byteLength > remaining) {
        if (remaining > 0) {
          hash.update(bytes.subarray(0, remaining));
          previewSize = updateRequestPreview(previewHash, previewSize, bytes.subarray(0, remaining));
        }
        bodySize = maxBodyBytes;
        outcome = "oversized";
        request.destroy();
        break;
      }
      bodySize += bytes.byteLength;
      hash.update(bytes);
      previewSize = updateRequestPreview(previewHash, previewSize, bytes);
    }
  } catch {
    if (outcome === "complete") outcome = "closed";
  } finally {
    deadline.clear();
  }
  const contentType = safeContentType(request.headers["content-type"]);
  return Object.freeze({
    metadata: Object.freeze({
      authorization_configured: hasHeader(request.headers.authorization),
      ...(requestBodyKind === "media" ? {
        body_preview_sha256: previewHash.digest("hex"),
        body_preview_size: previewSize,
      } : {}),
      body_sha256: hash.digest("hex"),
      body_size: bodySize,
      ...(contentType === undefined ? {} : { content_type: contentType }),
      method: request.method ?? "UNKNOWN",
      path,
    }),
    outcome,
  });
}

function scheduleRequestDeadline(
  request: IncomingMessage,
  timers: Set<FixtureTimer>,
  deadlineMs: number,
  timedOut: () => void,
  closed: () => void,
): FixtureTimer {
  let settled = false;
  let handle: ReturnType<typeof setTimeout>;
  const timer: FixtureTimer = {
    cancel() {
      if (finish()) {
        closed();
        request.destroy();
      }
    },
    clear() {
      finish();
    },
  };
  handle = setTimeout(() => {
    if (finish()) {
      timedOut();
      request.destroy();
    }
  }, deadlineMs);
  handle.unref();
  timers.add(timer);
  return timer;

  function finish(): boolean {
    if (settled) return false;
    settled = true;
    clearTimeout(handle);
    timers.delete(timer);
    return true;
  }
}

function updateRequestPreview(
  hash: ReturnType<typeof createHash>,
  currentSize: number,
  bytes: Uint8Array,
): number {
  const remaining = MAX_PROVIDER_MEDIA_REQUEST_PREVIEW_BYTES - currentSize;
  if (remaining <= 0) return currentSize;
  const previewBytes = Math.min(remaining, bytes.byteLength);
  hash.update(bytes.subarray(0, previewBytes));
  return currentSize + previewBytes;
}

function hasHeader(value: string | string[] | undefined): boolean {
  return Array.isArray(value) ? value.some((entry) => entry.length > 0) : value !== undefined && value.length > 0;
}

function safeContentType(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? undefined : value;
  if (candidate === undefined) return undefined;
  const normalized = candidate.split(";", 1)[0]?.trim().toLowerCase();
  if (normalized === undefined) return undefined;
  return new Set([
    "application/json",
    "application/octet-stream",
    "application/x-ndjson",
    "multipart/form-data",
    "text/event-stream",
    "text/plain",
  ]).has(normalized) ? normalized : undefined;
}

function canonicalExactPath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const path = new URL(value, "http://127.0.0.1").pathname;
    return path === value ? path : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || isArrayBufferView(value)) {
    return false;
  }
  const prototype = nativeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function enumerableDataEntries(value: unknown): readonly (readonly [string, unknown])[] {
  if (!isPlainRecord(value) || Object.getOwnPropertySymbols(value).length !== 0) {
    throw new TypeError("Provider fixture script is invalid");
  }
  const names = Object.getOwnPropertyNames(value);
  if (names.length > MAX_FIXTURE_RECORD_PROPERTIES) throw new TypeError("Provider fixture script is invalid");
  const entries: Array<readonly [string, unknown]> = [];
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("Provider fixture script is invalid");
    }
    entries.push([name, descriptor.value]);
  }
  return entries;
}

function denseArrayValues(value: unknown[]): readonly unknown[] {
  if (nativeGetPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length !== 0) {
    throw new TypeError("Provider fixture script is invalid");
  }
  const length = arrayLength(value);
  if (length > MAX_FIXTURE_GRAPH_ITEMS || Object.getOwnPropertyNames(value).length !== length + 1) {
    throw new TypeError("Provider fixture script is invalid");
  }
  const entries: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("Provider fixture script is invalid");
    }
    entries.push(descriptor.value);
  }
  return entries;
}

function arrayLength(value: unknown[]): number {
  const descriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    descriptor === undefined ||
    descriptor.enumerable ||
    !("value" in descriptor) ||
    !Number.isSafeInteger(descriptor.value) ||
    descriptor.value < 0
  ) {
    throw new TypeError("Provider fixture script is invalid");
  }
  return descriptor.value;
}

function routeKey(method: string, path: string): string {
  return `${method}\u0000${path}`;
}

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function closeServer(server: Server, sockets: ReadonlySet<Socket>): Promise<void> {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error));
  });
}
