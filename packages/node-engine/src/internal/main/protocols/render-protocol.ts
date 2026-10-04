import type {
  ProtocolHandler,
  ProtocolRequest,
} from "../protocols.js";
import { isProxy } from "node:util/types";

import type {
  ActiveRenderGrant,
  RenderGrantRegistry,
} from "./grant-registry.js";

const MAX_RANGE_HEADER_BYTES = 256;
const typedArrayPrototype = Object.getPrototypeOf(
  Uint8Array.prototype,
) as object;
const typedArrayBufferGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "buffer",
)?.get;
const typedArrayByteLengthGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteLength",
)?.get;
const typedArrayByteOffsetGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteOffset",
)?.get;
const arrayBufferByteLengthGetter = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)?.get;
const setBytes = Uint8Array.prototype.set;

export interface RenderHostContent {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
}

export type RenderHostPath = "host.css" | "host.js" | "index.html";

export interface RenderHostPort {
  read(path: RenderHostPath): Promise<RenderHostContent>;
}

export interface RenderBootstrapPort {
  read(): Promise<RenderHostContent>;
}

interface RenderGatewayDelegates {
  readonly bundle: ProtocolHandler;
  readonly media: ProtocolHandler;
  readonly resource: ProtocolHandler;
}

interface RenderProtocolDependencies {
  readonly delegates?: RenderGatewayDelegates;
  readonly grant: ActiveRenderGrant;
  readonly registry: RenderGrantRegistry;
  readonly renderBootstrap?: RenderBootstrapPort;
  readonly renderHost?: RenderHostPort;
}

const renderHostPaths = new Set<RenderHostPath>([
  "host.css",
  "host.js",
  "index.html",
]);

export function createRenderProtocolHandler(
  dependencies: RenderProtocolDependencies,
): ProtocolHandler {
  return async (request) => {
    if (!isReadMethod(request)) {
      return protocolResponse(405);
    }
    const parsed = parseScopedProtocolUrl(
      request.url,
      "onepix-render",
      "host",
    );
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    if (dependencies.registry.bundleFor(dependencies.grant) === undefined) {
      return protocolResponse(404);
    }

    const staticPath = staticRenderHostPath(parsed.segments);
    if (staticPath !== undefined && dependencies.renderHost !== undefined) {
      return serveRenderHostContent(
        dependencies,
        () => dependencies.renderHost!.read(staticPath),
        request,
      );
    }
    if (
      parsed.segments.length === 2 &&
      parsed.segments[0] === "render" &&
      parsed.segments[1] === "manifest.json" &&
      dependencies.renderBootstrap !== undefined
    ) {
      return serveRenderHostContent(
        dependencies,
        () => dependencies.renderBootstrap!.read(),
        request,
      );
    }
    if (
      parsed.segments[0] !== "render" ||
      dependencies.delegates === undefined
    ) {
      return protocolResponse(404);
    }

    const route = parsed.segments[1];
    const gatewaySegments = parsed.segments.slice(2);
    if (route === "bundle" && gatewaySegments.length > 0) {
      return dependencies.delegates.bundle(
        delegatedRequest(
          request,
          `onepix-template://bundle/${encodeSegments(gatewaySegments)}`,
        ),
      );
    }
    if (
      (route === "resource" || route === "media") &&
      gatewaySegments.length === 1
    ) {
      const scheme =
        route === "resource" ? "onepix-resource" : "onepix-media";
      return dependencies.delegates[route](
        delegatedRequest(
          request,
          `${scheme}://${route}/${encodeSegments(gatewaySegments)}`,
        ),
      );
    }
    return protocolResponse(404);
  };
}

function staticRenderHostPath(
  segments: readonly string[],
): RenderHostPath | undefined {
  const candidate = segments.length === 1 ? segments[0] : undefined;
  return candidate !== undefined &&
    renderHostPaths.has(candidate as RenderHostPath)
    ? (candidate as RenderHostPath)
    : undefined;
}

async function serveRenderHostContent(
  dependencies: RenderProtocolDependencies,
  read: () => Promise<RenderHostContent>,
  request: ProtocolRequest,
): Promise<Response> {
  try {
    const content = snapshotRenderHostContent(await read());
    const bytes = copySnapshot(content.bytes);
    if (dependencies.registry.bundleFor(dependencies.grant) === undefined) {
      return protocolResponse(404);
    }
    return bytesResponse(bytes, content.mediaType, request, false);
  } catch {
    return protocolResponse(404);
  }
}

function encodeSegments(segments: readonly string[]): string {
  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function delegatedRequest(
  request: ProtocolRequest,
  url: string,
): ProtocolRequest {
  return {
    ...(request.headers === undefined ? {} : { headers: request.headers }),
    ...(request.method === undefined ? {} : { method: request.method }),
    url,
  };
}

function snapshotRenderHostContent(value: unknown): RenderHostContent {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError("Render host content unavailable");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const expectedKeys = ["bytes", "mediaType"] as const;
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== expectedKeys.length ||
    ownKeys.some(
      (key) =>
        typeof key !== "string" ||
        !expectedKeys.some((expected) => expected === key),
    ) ||
    expectedKeys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined || !("value" in descriptor);
    })
  ) {
    throw new TypeError("Render host content unavailable");
  }
  const bytes = descriptors.bytes!.value;
  const mediaType = descriptors.mediaType!.value;
  if (typeof mediaType !== "string") {
    throw new TypeError("Render host content unavailable");
  }
  return { bytes, mediaType };
}

export interface ParsedScopedUrl {
  readonly segments: readonly string[];
  readonly status: "malformed" | "not-found" | "ok";
}

export function parseScopedProtocolUrl(
  value: string,
  scheme: string,
  authority: string,
): ParsedScopedUrl {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return { segments: [], status: "malformed" };
  }
  const prefix = `${scheme}://`;
  if (!value.startsWith(prefix)) {
    return { segments: [], status: "malformed" };
  }
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) {
    return { segments: [], status: "malformed" };
  }
  const rawAuthority = value.slice(prefix.length, pathStart);
  const rawPath = value.slice(pathStart);
  if (
    rawAuthority.length === 0 ||
    /%(?![0-9a-f]{2})/iu.test(rawPath) ||
    /%(?:00|25|2e|2f|5c)/iu.test(rawPath)
  ) {
    return { segments: [], status: "malformed" };
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { segments: [], status: "malformed" };
  }
  if (
    parsed.protocol !== `${scheme}:` ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.host !== parsed.hostname ||
    rawAuthority !== parsed.hostname
  ) {
    return { segments: [], status: "malformed" };
  }
  if (parsed.hostname !== authority) {
    return { segments: [], status: "not-found" };
  }

  const rawSegments = rawPath.slice(1).split("/");
  if (
    rawSegments.length === 0 ||
    rawSegments.some((segment) => segment.length === 0)
  ) {
    return { segments: [], status: "malformed" };
  }
  const segments: string[] = [];
  for (const rawSegment of rawSegments) {
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return { segments: [], status: "malformed" };
    }
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes("\0") ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("%") ||
      segment.normalize("NFC") !== segment
    ) {
      return { segments: [], status: "malformed" };
    }
    segments.push(segment);
  }
  return { segments: Object.freeze(segments), status: "ok" };
}

export function isReadMethod(request: ProtocolRequest): boolean {
  const method = request.method?.toUpperCase() ?? "GET";
  return method === "GET" || method === "HEAD";
}

export function bytesResponse(
  bytes: Uint8Array,
  mediaType: string,
  request: ProtocolRequest,
  allowRange: boolean,
): Response {
  return preparedBytesResponse(
    prepareBytesResponse(bytes, mediaType, request, allowRange),
  );
}

export interface PreparedBytesResponse {
  readonly body: Uint8Array<ArrayBuffer> | null;
  readonly headers: Headers;
  readonly status: 200 | 206 | 416;
}

export interface PreparedByteRange {
  readonly headers: Headers;
  readonly includeBody: boolean;
  readonly range: { readonly end: number; readonly start: number } | undefined;
  readonly status: 200 | 206 | 416;
}

export function prepareBytesResponse(
  bytes: Uint8Array,
  mediaType: string,
  request: ProtocolRequest,
  allowRange: boolean,
): PreparedBytesResponse {
  const snapshot = exactByteSnapshot(bytes);
  const prepared = prepareByteRange(
    snapshot.byteLength,
    mediaType,
    request,
    allowRange,
  );
  if (prepared.range === undefined) {
    return { body: null, headers: prepared.headers, status: prepared.status };
  }

  const contentLength = prepared.range.end < prepared.range.start
    ? 0
    : prepared.range.end - prepared.range.start + 1;
  let body: Uint8Array<ArrayBuffer> | null = null;
  if (prepared.includeBody) {
    body = new Uint8Array(contentLength);
    const source = new Uint8Array(
      snapshot.buffer,
      prepared.range.start,
      contentLength,
    );
    Reflect.apply(setBytes, body, [source]);
  }
  return { body, headers: prepared.headers, status: prepared.status };
}

export function prepareByteRange(
  size: number,
  mediaType: string,
  request: ProtocolRequest,
  allowRange: boolean,
): PreparedByteRange {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new TypeError("Verified content unavailable");
  }
  const method = request.method?.toUpperCase() ?? "GET";
  const rangeHeader = allowRange ? request.headers?.get("range") : null;
  const range =
    rangeHeader === null || rangeHeader === undefined
      ? { end: Math.max(size - 1, -1), start: 0 }
      : parseRange(rangeHeader, size);
  if (range === undefined) {
    return {
      headers: new Headers({
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        "Content-Range": `bytes */${size}`,
      }),
      includeBody: false,
      range: undefined,
      status: 416,
    };
  }

  const contentLength =
    range.end < range.start ? 0 : range.end - range.start + 1;
  const partial = rangeHeader !== null && rangeHeader !== undefined;
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Length": String(contentLength),
    "Content-Type": sanitizeMediaType(mediaType),
  });
  if (allowRange) {
    headers.set("Accept-Ranges", "bytes");
  }
  if (partial) {
    headers.set(
      "Content-Range",
      `bytes ${range.start}-${range.end}/${size}`,
    );
  }
  return {
    headers,
    includeBody: method !== "HEAD" && contentLength > 0,
    range,
    status: partial ? 206 : 200,
  };
}

export function preparedBytesResponse(
  prepared: PreparedBytesResponse,
): Response {
  return new Response(prepared.body, {
    headers: prepared.headers,
    status: prepared.status,
  });
}

export function protocolResponse(status: 400 | 404 | 405): Response {
  return new Response(null, {
    headers: { "Cache-Control": "no-store" },
    status,
  });
}

export function copySnapshot(bytes: Uint8Array): Uint8Array {
  const snapshot = exactByteSnapshot(bytes);
  const copy = new Uint8Array(snapshot.byteLength);
  const source = new Uint8Array(snapshot.buffer, 0, snapshot.byteLength);
  Reflect.apply(setBytes, copy, [source]);
  return copy;
}

export interface ExactByteSnapshot {
  readonly buffer: ArrayBuffer;
  readonly byteLength: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export function exactByteSnapshot(value: unknown): ExactByteSnapshot {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Uint8Array.prototype ||
    typedArrayBufferGetter === undefined ||
    typedArrayByteLengthGetter === undefined ||
    typedArrayByteOffsetGetter === undefined ||
    arrayBufferByteLengthGetter === undefined
  ) {
    throw new TypeError("Verified content unavailable");
  }
  const buffer = Reflect.apply(typedArrayBufferGetter, value, []) as unknown;
  const byteLength = Reflect.apply(
    typedArrayByteLengthGetter,
    value,
    [],
  ) as unknown;
  const byteOffset = Reflect.apply(
    typedArrayByteOffsetGetter,
    value,
    [],
  ) as unknown;
  if (
    buffer === null ||
    typeof buffer !== "object" ||
    !(buffer instanceof ArrayBuffer) ||
    Object.getPrototypeOf(buffer) !== ArrayBuffer.prototype ||
    typeof byteLength !== "number" ||
    typeof byteOffset !== "number" ||
    byteOffset !== 0 ||
    Reflect.apply(arrayBufferByteLengthGetter, buffer, []) !== byteLength
  ) {
    throw new TypeError("Verified content unavailable");
  }
  return {
    buffer,
    byteLength,
    bytes: value as Uint8Array<ArrayBuffer>,
  };
}

function parseRange(
  value: string,
  size: number,
): { readonly end: number; readonly start: number } | undefined {
  if (value.length > MAX_RANGE_HEADER_BYTES) {
    return undefined;
  }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (match === null || size === 0) {
    return undefined;
  }
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") {
    return undefined;
  }
  if (rawStart === "") {
    const suffix = parseDecimal(rawEnd);
    if (suffix === undefined || suffix === 0) {
      return undefined;
    }
    return { end: size - 1, start: Math.max(0, size - suffix) };
  }
  const start = parseDecimal(rawStart);
  const requestedEnd = rawEnd === "" ? size - 1 : parseDecimal(rawEnd);
  if (
    start === undefined ||
    requestedEnd === undefined ||
    start >= size ||
    requestedEnd < start
  ) {
    return undefined;
  }
  return { end: Math.min(requestedEnd, size - 1), start };
}

function parseDecimal(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function sanitizeMediaType(value: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /[\r\n]/u.test(value)
  ) {
    return "application/octet-stream";
  }
  return value === "text/css" || value === "text/html"
    ? `${value}; charset=utf-8`
    : value;
}
