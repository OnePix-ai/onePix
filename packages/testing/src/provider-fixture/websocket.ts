import { createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";

import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const delaySchema = z.number().int().min(0).max(30_000);
const pathSchema = z.string().min(1).max(2_048).regex(/^\/[^\s?#]*$/u);

export const MAX_FIXTURE_WEBSOCKET_ROUTES = 32;
export const MAX_FIXTURE_WEBSOCKET_FRAMES_PER_ROUTE = 64;
export const MAX_FIXTURE_WEBSOCKET_INDIVIDUAL_BYTES = 1024 * 1024;
export const MAX_FIXTURE_WEBSOCKET_BYTES = 8 * 1024 * 1024;
export const MAX_FIXTURE_WEBSOCKET_CLIENTS = 64;
export const MAX_FIXTURE_WEBSOCKET_REQUESTS = 64;
export const MAX_FIXTURE_WEBSOCKET_MESSAGES = 10_000;
export const MAX_FIXTURE_WEBSOCKET_WAITERS = 64;
const MAX_FIXTURE_WEBSOCKET_QUERY_PARAMETERS = 16;
const MAX_FIXTURE_WEBSOCKET_QUERY_BYTES = 4 * 1024;
const MAX_FIXTURE_WEBSOCKET_QUERY_COMPONENT_BYTES = 1024;

const nativeUint8ArrayPrototype = Uint8Array.prototype;
const nativeBufferPrototype = Buffer.prototype;
const typedArrayPrototype = Object.getPrototypeOf(nativeUint8ArrayPrototype);
const typedArrayByteLengthGetter = (() => {
  const getter = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get;
  if (getter === undefined) throw new Error("Typed array intrinsics are unavailable");
  return getter;
})();
const nativeByteArraySchema = z.custom<Uint8Array>(isNativeByteArray);

const jsonFrameSchema = z.strictObject({
  close_after: z.boolean().optional(),
  delay_ms: delaySchema,
  json: z.unknown(),
});
const binaryFrameSchema = z.strictObject({
  bytes: nativeByteArraySchema,
  close_after: z.boolean().optional(),
  delay_ms: delaySchema,
});
const abruptCloseFrameSchema = z.strictObject({
  abrupt_close: z.literal(true),
  delay_ms: delaySchema,
});
const frameSchema = z.union([jsonFrameSchema, binaryFrameSchema, abruptCloseFrameSchema]);
const routeSchema = z.strictObject({
  frames: z.array(frameSchema),
  path: pathSchema,
});

export const websocketRoutesSchema = z.array(routeSchema).optional();

export type FixtureWebSocketFrame =
  | Readonly<{ readonly close_after?: boolean; readonly delay_ms: number; readonly json: unknown }>
  | Readonly<{ readonly bytes: Uint8Array; readonly close_after?: boolean; readonly delay_ms: number }>
  | Readonly<{ readonly abrupt_close: true; readonly delay_ms: number }>;

export interface ProviderFixtureWebSocketRoute {
  readonly frames: readonly FixtureWebSocketFrame[];
  readonly path: string;
}

export interface ProviderFixtureWebSocketRequest {
  readonly path: string;
  readonly query: readonly Readonly<{ readonly name: string; readonly value: string }>[];
}

export interface ProviderFixtureWebSocketMessage {
  readonly body_sha256: string;
  readonly body_size: number;
  readonly is_binary: boolean;
  readonly path: string;
}

export interface FixtureWebSocketWaitOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
}

interface RuntimeFrame {
  readonly abruptClose: boolean;
  readonly bytes: Uint8Array;
  readonly closeAfter: boolean;
  readonly delayMs: number;
  readonly isBinary: boolean;
}

interface RuntimeRoute {
  readonly frames: readonly RuntimeFrame[];
  readonly path: string;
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

export interface WebSocketFixture {
  close(): Promise<void>;
  requests(): readonly ProviderFixtureWebSocketRequest[];
  messages(): readonly ProviderFixtureWebSocketMessage[];
  waitForRequests(count: number, options: FixtureWebSocketWaitOptions): Promise<void>;
}

export function parseWebSocketRoutes(value: z.infer<typeof websocketRoutesSchema>): Map<string, RuntimeRoute> {
  const routes = new Map<string, RuntimeRoute>();
  for (const route of value ?? []) {
    const path = canonicalExactPath(route.path);
    if (path === undefined || routes.has(path)) throw new TypeError("Provider fixture script is invalid");
    routes.set(path, Object.freeze({
      frames: Object.freeze(route.frames.map(snapshotFrame)),
      path,
    }));
  }
  return routes;
}

export function createWebSocketFixture(server: Server, routes: ReadonlyMap<string, RuntimeRoute>): WebSocketFixture {
  const clients = new Set<WebSocket>();
  const messages: ProviderFixtureWebSocketMessage[] = [];
  const requests: ProviderFixtureWebSocketRequest[] = [];
  const timers = new Set<FixtureTimer>();
  const waiters = new Set<RequestWaiter>();
  const webSocketServer = new WebSocketServer({
    clientTracking: false,
    maxPayload: MAX_FIXTURE_WEBSOCKET_INDIVIDUAL_BYTES,
    noServer: true,
  });
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let messageBytes = 0;

  server.on("upgrade", upgrade);

  return Object.freeze({
    close(): Promise<void> {
      if (closePromise !== undefined) return closePromise;
      closed = true;
      for (const timer of timers) timer.cancel();
      for (const waiter of [...waiters]) {
        waiter.reject(new Error("Provider fixture closed before the requested WebSocket count"));
      }
      for (const client of clients) client.terminate();
      server.off("upgrade", upgrade);
      closePromise = new Promise((resolve) => webSocketServer.close(() => resolve()));
      return closePromise;
    },
    requests(): readonly ProviderFixtureWebSocketRequest[] {
      return Object.freeze([...requests]);
    },
    messages(): readonly ProviderFixtureWebSocketMessage[] {
      return Object.freeze([...messages]);
    },
    waitForRequests(count: number, options: FixtureWebSocketWaitOptions): Promise<void> {
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_FIXTURE_WEBSOCKET_REQUESTS) {
        throw new TypeError("Provider fixture WebSocket wait count is invalid");
      }
      if (
        options === null ||
        typeof options !== "object" ||
        !Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs < 1 ||
        options.timeoutMs > 30_000 ||
        (options.signal !== undefined && !(options.signal instanceof AbortSignal))
      ) {
        throw new TypeError("Provider fixture WebSocket wait options are invalid");
      }
      if (requests.length >= count) return Promise.resolve();
      if (closed) return Promise.reject(new Error("Provider fixture closed before the requested WebSocket count"));
      if (options.signal?.aborted) return Promise.reject(new Error("Provider fixture WebSocket receipt aborted"));
      if (waiters.size >= MAX_FIXTURE_WEBSOCKET_WAITERS) {
        return Promise.reject(new Error("Provider fixture WebSocket waiter capacity exceeded"));
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const abort = () => settle(new Error("Provider fixture WebSocket receipt aborted"));
        const handle = setTimeout(() => settle(new Error("Provider fixture WebSocket receipt timed out")), options.timeoutMs);
        const waiter: RequestWaiter = {
          count,
          reject: settle,
          resolve: () => settle(),
        };
        waiters.add(waiter);
        options.signal?.addEventListener("abort", abort, { once: true });

        function settle(reason?: Error): void {
          if (settled) return;
          settled = true;
          clearTimeout(handle);
          options.signal?.removeEventListener("abort", abort);
          waiters.delete(waiter);
          if (reason === undefined) resolve();
          else reject(reason);
        }
      });
    },
  });

  function upgrade(request: IncomingMessage, socket: Socket, head: Buffer): void {
    const upgradeRequest = parseUpgradeRequest(request.url);
    if (
      closed ||
      upgradeRequest === undefined ||
      clients.size >= MAX_FIXTURE_WEBSOCKET_CLIENTS ||
      requests.length >= MAX_FIXTURE_WEBSOCKET_REQUESTS
    ) {
      socket.destroy();
      return;
    }
    const route = routes.get(upgradeRequest.path);
    if (route === undefined) {
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (client) => {
      if (closed) {
        client.terminate();
        return;
      }
      clients.add(client);
      requests.push(Object.freeze({ path: route.path, query: Object.freeze(upgradeRequest.query) }));
      for (const waiter of [...waiters]) {
        if (requests.length >= waiter.count) waiter.resolve();
      }
      const connectionTimers = new Set<FixtureTimer>();
      client.on("error", () => undefined);
      client.once("close", () => {
        clients.delete(client);
        for (const timer of connectionTimers) timer.cancel();
      });
      client.on("message", (data, isBinary) => {
        const body = messageBuffer(data);
        if (body === undefined || messages.length >= MAX_FIXTURE_WEBSOCKET_MESSAGES || body.byteLength > MAX_FIXTURE_WEBSOCKET_BYTES - messageBytes) {
          client.terminate();
          return;
        }
        messageBytes += body.byteLength;
        messages.push(Object.freeze({
          body_sha256: createHash("sha256").update(body).digest("hex"),
          body_size: body.byteLength,
          is_binary: isBinary,
          path: route.path,
        }));
      });
      void sendFrames(client, route.frames, connectionTimers);
    });
  }

  async function sendFrames(client: WebSocket, frames: readonly RuntimeFrame[], connectionTimers: Set<FixtureTimer>): Promise<void> {
    for (const frame of frames) {
      if (!await wait(client, frame.delayMs, connectionTimers)) return;
      if (frame.abruptClose) {
        client.terminate();
        return;
      }
      try {
        client.send(frame.bytes, { binary: frame.isBinary });
      } catch {
        return;
      }
      if (frame.closeAfter) {
        client.terminate();
        return;
      }
    }
  }

  function wait(client: WebSocket, milliseconds: number, connectionTimers: Set<FixtureTimer>): Promise<boolean> {
    if (closed || client.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    if (milliseconds === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = createTimer(
        milliseconds,
        () => resolve(!closed && client.readyState === WebSocket.OPEN),
        () => resolve(false),
      );
      connectionTimers.add(timer);
    });
  }

  function createTimer(milliseconds: number, elapsed: () => void, cancelled: () => void): FixtureTimer {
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

function snapshotFrame(frame: z.infer<typeof frameSchema>): RuntimeFrame {
  if ("abrupt_close" in frame) {
    return Object.freeze({ abruptClose: true, bytes: Buffer.alloc(0), closeAfter: false, delayMs: frame.delay_ms, isBinary: false });
  }
  if ("bytes" in frame) {
    return Object.freeze({
      abruptClose: false,
      bytes: Buffer.from(frame.bytes),
      closeAfter: frame.close_after ?? false,
      delayMs: frame.delay_ms,
      isBinary: true,
    });
  }
  return Object.freeze({
    abruptClose: false,
    bytes: Buffer.from(JSON.stringify(frame.json)),
    closeAfter: frame.close_after ?? false,
    delayMs: frame.delay_ms,
    isBinary: false,
  });
}

function parseUpgradeRequest(value: string | undefined): { readonly path: string; readonly query: readonly Readonly<{ readonly name: string; readonly value: string }>[] } | undefined {
  if (value === undefined || Buffer.byteLength(value) > 2_048 + MAX_FIXTURE_WEBSOCKET_QUERY_BYTES + 1) return undefined;
  try {
    const separator = value.indexOf("?");
    const rawPath = separator === -1 ? value : value.slice(0, separator);
    const rawQuery = separator === -1 ? "" : value.slice(separator + 1);
    const path = canonicalExactPath(rawPath);
    if (path === undefined || Buffer.byteLength(rawQuery) > MAX_FIXTURE_WEBSOCKET_QUERY_BYTES) return undefined;
    const query: Array<Readonly<{ readonly name: string; readonly value: string }>> = [];
    for (const [name, queryValue] of new URLSearchParams(rawQuery)) {
      if (
        query.length >= MAX_FIXTURE_WEBSOCKET_QUERY_PARAMETERS ||
        Buffer.byteLength(name) > MAX_FIXTURE_WEBSOCKET_QUERY_COMPONENT_BYTES ||
        Buffer.byteLength(queryValue) > MAX_FIXTURE_WEBSOCKET_QUERY_COMPONENT_BYTES
      ) {
        return undefined;
      }
      query.push(Object.freeze({ name, value: queryValue }));
    }
    return Object.freeze({ path, query: Object.freeze(query) });
  } catch {
    return undefined;
  }
}

function canonicalExactPath(value: string): string | undefined {
  if (!/^\/[^\s?#]*$/u.test(value) || Buffer.byteLength(value) > 2_048 || value.includes("%")) return undefined;
  return value.split("/").some((segment) => segment === "." || segment === "..") ? undefined : value;
}

function messageBuffer(value: unknown): Buffer | undefined {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (Array.isArray(value) && value.every(Buffer.isBuffer)) return Buffer.concat(value);
  return undefined;
}

function isNativeByteArray(value: unknown): value is Uint8Array {
  if (typeof value !== "object" || value === null || !ArrayBuffer.isView(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== nativeUint8ArrayPrototype && prototype !== nativeBufferPrototype) return false;
  const byteLength = Reflect.apply(typedArrayByteLengthGetter, value, []);
  return Number.isSafeInteger(byteLength) && byteLength >= 0 && byteLength <= MAX_FIXTURE_WEBSOCKET_INDIVIDUAL_BYTES;
}
