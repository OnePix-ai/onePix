import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { z } from "zod";

const statusSchema = z.number().int().min(100).max(599);
const delaySchema = z.number().int().min(0).max(30_000);
const headerNameSchema = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u);
const headerValueSchema = z.string().max(8_192).refine((value) => !/[\r\n]/u.test(value));
const headersSchema = z.record(headerNameSchema, headerValueSchema);
const methodSchema = z.enum(["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]);
const pathSchema = z.string().min(1).max(2_048).regex(/^\/[^\s?#]*$/u);

const chunkSchema = z.strictObject({
  bytes: z.instanceof(Uint8Array),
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
  raw: z.instanceof(Uint8Array),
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
    responses: z.array(responseSchema).min(1),
  })).min(1),
}).superRefine((script, context) => {
  const routes = new Set<string>();
  for (const [index, route] of script.routes.entries()) {
    const key = routeKey(route.method, route.path);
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

export type ProviderFixtureResponse =
  | Readonly<{ readonly status: number; readonly json: unknown; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number }>
  | Readonly<{ readonly status: number; readonly raw: Uint8Array; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number }>
  | Readonly<{ readonly close_before_headers: true }>
  | Readonly<{ readonly status: number; readonly chunks: readonly FixtureChunk[]; readonly headers?: Readonly<Record<string, string>>; readonly delay_headers_ms?: number; readonly stall_body?: boolean }>;

export interface ProviderFixtureScript {
  readonly routes: readonly Readonly<{
    readonly method: "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT";
    readonly path: string;
    readonly responses: readonly ProviderFixtureResponse[];
  }>[];
}

export interface ProviderFixtureRequest {
  readonly authorization_configured: boolean;
  readonly body_sha256: string;
  readonly body_size: number;
  readonly content_type?: string;
  readonly method: string;
  readonly path: string;
}

export interface ProviderFixtureServer {
  readonly origin: string;
  close(): Promise<void>;
  requests(): readonly ProviderFixtureRequest[];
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

interface TimerWait {
  readonly handle: ReturnType<typeof setTimeout>;
  resolve(open: boolean): void;
}

export async function startProviderFixtureServer(script: ProviderFixtureScript): Promise<ProviderFixtureServer> {
  const routes = parseScript(script);
  const requests: ProviderFixtureRequest[] = [];
  const sockets = new Set<Socket>();
  const waits = new Set<TimerWait>();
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

  await listen(server);
  const address = server.address();
  if (
    address === null ||
    typeof address === "string" ||
    address.address !== "127.0.0.1" ||
    address.port < 1 ||
    address.port > 65_535
  ) {
    await closeServer(server, sockets);
    throw new Error("Provider fixture did not bind an IPv4 loopback origin");
  }
  const origin = `http://127.0.0.1:${address.port}`;

  return Object.freeze({
    origin,
    async close(): Promise<void> {
      if (closePromise !== undefined) return closePromise;
      closed = true;
      for (const wait of waits) {
        clearTimeout(wait.handle);
        wait.resolve(false);
      }
      waits.clear();
      closePromise = closeServer(server, sockets);
      return closePromise;
    },
    requests(): readonly ProviderFixtureRequest[] {
      return Object.freeze([...requests]);
    },
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const metadata = await requestMetadata(request);
    requests.push(metadata);
    if (closed) {
      response.destroy();
      return;
    }
    const responseScript = routes.get(routeKey(metadata.method, metadata.path))?.shift();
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
      let wait: TimerWait;
      const handle = setTimeout(() => {
        waits.delete(wait);
        resolve(!closed);
      }, milliseconds);
      handle.unref();
      wait = { handle, resolve };
      waits.add(wait);
    });
  }
}

function parseScript(script: ProviderFixtureScript): Map<string, RuntimeResponse[]> {
  const parsed = scriptSchema.safeParse(script);
  if (!parsed.success) throw new TypeError("Provider fixture script is invalid");
  try {
    const routes = new Map<string, RuntimeResponse[]>();
    for (const route of parsed.data.routes) {
      routes.set(routeKey(route.method, route.path), route.responses.map(snapshotResponse));
    }
    return routes;
  } catch {
    throw new TypeError("Provider fixture script is invalid");
  }
}

function snapshotResponse(response: z.infer<typeof responseSchema>): RuntimeResponse {
  if ("close_before_headers" in response) return Object.freeze({ kind: "close-before-headers" });
  const headers = snapshotHeaders(response.headers, "json" in response);
  const delayHeadersMs = response.delay_headers_ms ?? 0;
  if ("json" in response) {
    const encoded = JSON.stringify(response.json);
    if (typeof encoded !== "string") throw new TypeError("JSON response cannot be encoded");
    return Object.freeze({
      body: Buffer.from(encoded),
      delayHeadersMs,
      headers,
      kind: "body",
      status: response.status,
    });
  }
  if ("raw" in response) {
    return Object.freeze({
      body: Buffer.from(response.raw),
      delayHeadersMs,
      headers,
      kind: "body",
      status: response.status,
    });
  }
  return Object.freeze({
    chunks: Object.freeze(response.chunks.map((chunk) => Object.freeze({
      bytes: Buffer.from(chunk.bytes),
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

function snapshotHeaders(headers: Record<string, string> | undefined, json: boolean): Readonly<Record<string, string>> {
  const snapshot = Object.assign(Object.create(null) as Record<string, string>, headers);
  if (json && !Object.keys(snapshot).some((name) => name.toLowerCase() === "content-type")) {
    snapshot["content-type"] = "application/json; charset=utf-8";
  }
  return Object.freeze(snapshot);
}

async function requestMetadata(request: IncomingMessage): Promise<ProviderFixtureRequest> {
  const hash = createHash("sha256");
  let bodySize = 0;
  try {
    for await (const chunk of request) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bodySize += bytes.byteLength;
      hash.update(bytes);
    }
  } catch {
    // An aborted request still leaves only its aggregate metadata behind.
  }
  const contentType = safeContentType(request.headers["content-type"]);
  return Object.freeze({
    authorization_configured: hasHeader(request.headers.authorization),
    body_sha256: hash.digest("hex"),
    body_size: bodySize,
    ...(contentType === undefined ? {} : { content_type: contentType }),
    method: request.method ?? "UNKNOWN",
    path: requestPath(request.url),
  });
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
    "text/event-stream",
    "text/plain",
  ]).has(normalized) ? normalized : undefined;
}

function requestPath(value: string | undefined): string {
  if (value === undefined) return "/";
  try {
    return new URL(value, "http://127.0.0.1").pathname;
  } catch {
    return "/";
  }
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
