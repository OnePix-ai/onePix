import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative, sep } from "node:path";

declare const canonicalRootBrand: unique symbol;

export type CanonicalRoot = string & { readonly [canonicalRootBrand]: true };
export interface ProtocolRequest {
  readonly headers?: Headers;
  readonly method?: string;
  readonly url: string;
}

export type ProtocolHandler = (request: ProtocolRequest) => Promise<Response>;

export interface ProtocolAdapter {
  handle(scheme: string, handler: ProtocolHandler): void;
  unhandle(scheme: string): void;
}

export interface ProtocolRoots {
  readonly mediaRoots: ReadonlyMap<string, CanonicalRoot>;
  readonly rendererRoot: CanonicalRoot;
  readonly resourceRoots: ReadonlyMap<string, CanonicalRoot>;
}

export interface ProtocolRegistration {
  dispose(): void;
}

interface ProtocolFileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly size: number;
  isDirectory(): boolean;
  isFile(): boolean;
}

interface ProtocolFileHandle {
  close(): Promise<void>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<ProtocolFileMetadata>;
}

export interface ProtocolFileSystem {
  open(path: string, flags: number): Promise<ProtocolFileHandle>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<ProtocolFileMetadata>;
}

export interface RegisterProtocolDependencies {
  readonly filesystem?: ProtocolFileSystem;
  readonly historyMediaHandler?: ProtocolHandler;
  readonly playbackMediaHandler?: ProtocolHandler;
  readonly previewMediaHandler?: ProtocolHandler;
  readonly projectPreviewHandler?: ProtocolHandler;
  readonly protocol: ProtocolAdapter;
  readonly roots: ProtocolRoots;
}

interface ParsedProtocolPath {
  readonly authority: string;
  readonly segments: readonly string[];
}

const ROOT_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const schemes = [
  "onepix",
  "onepix-media",
  "onepix-resource",
  "onepix-render",
  "onepix-template",
  "onepix-project",
] as const;
const STREAM_CHUNK_BYTES = 64 * 1024;
const VIDEO_CANVAS_ORIGIN = "onepix://app";
const pendingCleanup = new WeakMap<ProtocolAdapter, Set<() => void>>();
const nodeFileSystem: ProtocolFileSystem = {
  async open(path, flags) {
    const handle = await open(path, flags);
    return {
      close: () => handle.close(),
      read: async (buffer, offset, length, position) => {
        const result = await handle.read(buffer, offset, length, position);
        return { bytesRead: result.bytesRead };
      },
      stat: () => handle.stat(),
    };
  },
  realpath,
  stat,
};

export async function canonicalizeProtocolRoot(path: string): Promise<CanonicalRoot> {
  if (
    typeof path !== "string" ||
    path.includes("\u0000") ||
    !isAbsolute(path) ||
    normalize(path) !== path
  ) {
    throw new Error("Invalid protocol root");
  }
  try {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error("not a directory");
    }
    return canonical as CanonicalRoot;
  } catch {
    throw new Error("Invalid protocol root");
  }
}

function allowDesktopVideoCanvas(handler: ProtocolHandler): ProtocolHandler {
  return async (request) => {
    const response = await handler(request);
    if (!response.ok || !response.headers.get("content-type")?.startsWith("video/")) return response;
    const headers = new Headers(response.headers);
    headers.append("Vary", "Origin");
    if (request.headers?.get("origin") === VIDEO_CANVAS_ORIGIN) {
      headers.set("Access-Control-Allow-Origin", VIDEO_CANVAS_ORIGIN);
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

export function registerProtocolHandlers(
  dependencies: RegisterProtocolDependencies,
): ProtocolRegistration {
  retryPendingCleanup(dependencies.protocol);
  validateRootIds(dependencies.roots.mediaRoots);
  validateRootIds(dependencies.roots.resourceRoots);
  const rootedMediaHandler = createHandler(
    dependencies,
    "onepix-media",
    (authority) => dependencies.roots.mediaRoots.get(authority),
  );
  const handlers = new Map<string, ProtocolHandler>([
    [
      "onepix",
      createHandler(dependencies, "onepix", (authority, segments) => {
        if (authority !== "app" || !isBundledRendererPath(segments)) {
          return undefined;
        }
        return dependencies.roots.rendererRoot;
      }),
    ],
    [
      "onepix-media",
      (request) => {
        const authority = authorizedMediaAuthority(request.url);
        if (authority === "preview" && dependencies.previewMediaHandler !== undefined) {
          return dependencies.previewMediaHandler(request);
        }
        if (authority === "playback" && dependencies.playbackMediaHandler !== undefined) {
          return dependencies.playbackMediaHandler(request);
        }
        if (authority === "history" && dependencies.historyMediaHandler !== undefined) {
          return dependencies.historyMediaHandler(request);
        }
        return rootedMediaHandler(request);
      },
    ],
    [
      "onepix-resource",
      createHandler(dependencies, "onepix-resource", (authority) =>
        dependencies.roots.resourceRoots.get(authority),
      ),
    ],
    ["onepix-render", async () => genericResponse(404)],
    ["onepix-template", async () => genericResponse(404)],
    [
      "onepix-project",
      dependencies.projectPreviewHandler ?? (async () => genericResponse(404)),
    ],
  ]);
  const installed = new Set<string>();

  try {
    for (const scheme of schemes) {
      const handler = handlers.get(scheme);
      if (handler === undefined) {
        throw new Error("missing handler");
      }
      dependencies.protocol.handle(scheme, scheme === "onepix-media" || scheme === "onepix-project" ? allowDesktopVideoCanvas(handler) : handler);
      installed.add(scheme);
    }
  } catch {
    for (const scheme of [...installed].reverse()) {
      const release = releaseScheme(dependencies.protocol, installed, scheme);
      try {
        release();
      } catch {
        retainCleanup(dependencies.protocol, release);
      }
    }
    throw new Error("Protocol handler registration failed");
  }

  return {
    dispose(): void {
      let failed = false;
      for (const scheme of [...installed].reverse()) {
        const release = releaseScheme(dependencies.protocol, installed, scheme);
        try {
          release();
        } catch {
          failed = true;
          retainCleanup(dependencies.protocol, release);
        }
      }
      if (failed) {
        throw new Error("Protocol handler cleanup failed");
      }
    },
  };
}

function authorizedMediaAuthority(
  value: string,
): "history" | "playback" | "preview" | undefined {
  const prefix = "onepix-media://";
  if (typeof value !== "string" || !value.startsWith(prefix)) {
    return undefined;
  }
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) {
    return undefined;
  }
  const authority = value.slice(prefix.length, pathStart);
  return /^preview_[a-z0-9]{26}$/u.test(authority)
    ? "preview"
    : /^playback_[a-z0-9]{26}$/u.test(authority)
      ? "playback"
      : /^history_media_[a-z0-9]{26}$/u.test(authority)
        ? "history"
        : undefined;
}

function createHandler(
  dependencies: RegisterProtocolDependencies,
  scheme: string,
  selectRoot: (
    authority: string,
    segments: readonly string[],
  ) => CanonicalRoot | undefined,
): ProtocolHandler {
  return async (request) => {
    const { url } = request;
    const parsed = parseProtocolPath(url, scheme);
    if (parsed === undefined) {
      return genericResponse(400);
    }
    const root = selectRoot(parsed.authority, parsed.segments);
    if (root === undefined) {
      return parsed.authority === "app" && scheme === "onepix"
        ? genericResponse(404)
        : genericResponse(scheme === "onepix" ? 400 : 404);
    }
    return serveCanonicalFile(
      dependencies,
      root,
      parsed.segments,
      request,
      scheme === "onepix-media",
    );
  };
}

function parseProtocolPath(value: string, expectedScheme: string): ParsedProtocolPath | undefined {
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return undefined;
  }

  const prefix = `${expectedScheme}://`;
  if (!value.startsWith(prefix)) {
    return undefined;
  }
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) {
    return undefined;
  }
  const rawAuthority = value.slice(prefix.length, pathStart);
  const rawPath = value.slice(pathStart);
  if (
    rawAuthority.length === 0 ||
    /%(?![0-9a-f]{2})/iu.test(rawPath) ||
    /%(?:00|2e|2f|5c)/iu.test(rawPath)
  ) {
    return undefined;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value);
  } catch {
    return undefined;
  }
  if (
    parsedUrl.protocol !== `${expectedScheme}:` ||
    parsedUrl.username !== "" ||
    parsedUrl.password !== "" ||
    parsedUrl.port !== "" ||
    parsedUrl.search !== "" ||
    parsedUrl.hash !== "" ||
    parsedUrl.host !== parsedUrl.hostname ||
    rawAuthority !== parsedUrl.hostname
  ) {
    return undefined;
  }

  const rawSegments = rawPath.slice(1).split("/");
  if (rawSegments.length === 0 || rawSegments.some((segment) => segment.length === 0)) {
    return undefined;
  }
  const segments: string[] = [];
  for (const rawSegment of rawSegments) {
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return undefined;
    }
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes("\u0000") ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("%")
    ) {
      return undefined;
    }
    segments.push(segment);
  }
  return { authority: parsedUrl.hostname, segments };
}

function isBundledRendererPath(segments: readonly string[]): boolean {
  return (
    (segments.length === 1 && segments[0] === "index.html") ||
    (segments.length >= 2 && segments[0] === "assets")
  );
}

async function serveCanonicalFile(
  dependencies: RegisterProtocolDependencies,
  root: CanonicalRoot,
  segments: readonly string[],
  request: ProtocolRequest,
  allowRange: boolean,
): Promise<Response> {
  const filesystem = dependencies.filesystem ?? nodeFileSystem;
  const candidate = join(root, ...segments);
  if (!isContained(root, candidate)) {
    return genericResponse(403);
  }

  let target: string;
  try {
    target = await filesystem.realpath(candidate);
  } catch {
    return genericResponse(404);
  }
  if (!isContained(root, target)) {
    return genericResponse(403);
  }

  let handle: ProtocolFileHandle;
  try {
    handle = await filesystem.open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
  } catch {
    return genericResponse(404);
  }

  let metadata: ProtocolFileMetadata;
  try {
    metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size < 0
    ) {
      await closeQuietly(handle);
      return genericResponse(404);
    }

    const verifiedTarget = await filesystem.realpath(target);
    if (verifiedTarget !== target || !isContained(root, verifiedTarget)) {
      await closeQuietly(handle);
      return genericResponse(403);
    }
    const verifiedMetadata = await filesystem.stat(verifiedTarget);
    if (!verifiedMetadata.isFile() || !sameFile(metadata, verifiedMetadata)) {
      await closeQuietly(handle);
      return genericResponse(404);
    }
  } catch {
    await closeQuietly(handle);
    return genericResponse(404);
  }

  return createFileResponse(handle, metadata.size, target, request, allowRange);
}

function isContained(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function validateRootIds(roots: ReadonlyMap<string, CanonicalRoot>): void {
  for (const id of roots.keys()) {
    if (!ROOT_ID.test(id)) {
      throw new Error("Invalid protocol root ID");
    }
  }
}

function createFileResponse(
  handle: ProtocolFileHandle,
  size: number,
  path: string,
  request: ProtocolRequest,
  allowRange: boolean,
): Response {
  const method = request.method?.toUpperCase() ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    void closeQuietly(handle);
    return genericResponse(400);
  }

  const rangeHeader = allowRange ? request.headers?.get("range") : null;
  const range = rangeHeader === null || rangeHeader === undefined
    ? { end: Math.max(size - 1, -1), start: 0 }
    : parseRange(rangeHeader, size);
  if (range === undefined) {
    void closeQuietly(handle);
    return new Response(null, {
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${size}`,
      },
      status: 416,
    });
  }

  const contentLength = range.end < range.start ? 0 : range.end - range.start + 1;
  const partial = rangeHeader !== null && rangeHeader !== undefined;
  const headers = new Headers({
    "Content-Length": String(contentLength),
    "Content-Type": contentType(path),
  });
  if (allowRange) {
    headers.set("Accept-Ranges", "bytes");
  }
  if (partial) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  }

  if (method === "HEAD" || contentLength === 0) {
    void closeQuietly(handle);
    return new Response(null, { headers, status: partial ? 206 : 200 });
  }
  return new Response(createHandleStream(handle, range.start, range.end), {
    headers,
    status: partial ? 206 : 200,
  });
}

function createHandleStream(
  handle: ProtocolFileHandle,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  let closed = false;
  let position = start;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await handle.close();
  };

  return new ReadableStream<Uint8Array>({
    async cancel() {
      await close().catch(() => undefined);
    },
    async pull(controller) {
      if (position > end) {
        await close().catch(() => undefined);
        controller.close();
        return;
      }

      const length = Math.min(STREAM_CHUNK_BYTES, end - position + 1);
      const chunk = new Uint8Array(length);
      try {
        const { bytesRead } = await handle.read(chunk, 0, length, position);
        if (bytesRead <= 0) {
          throw new Error("Protocol stream ended early");
        }
        position += bytesRead;
        controller.enqueue(bytesRead === chunk.byteLength ? chunk : chunk.slice(0, bytesRead));
        if (position > end) {
          await close();
          controller.close();
        }
      } catch {
        await close().catch(() => undefined);
        controller.error(new Error("Protocol stream failed"));
      }
    },
  });
}

function parseRange(value: string, size: number): { end: number; start: number } | undefined {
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

function contentType(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".svg":
      return "image/svg+xml";
    case ".webp":
      return "image/webp";
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
      return "audio/ogg";
    case ".wav":
      return "audio/wav";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    default:
      return "application/octet-stream";
  }
}

function sameFile(first: ProtocolFileMetadata, second: ProtocolFileMetadata): boolean {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size;
}

async function closeQuietly(handle: ProtocolFileHandle): Promise<void> {
  await handle.close().catch(() => undefined);
}

function releaseScheme(
  protocol: ProtocolAdapter,
  owned: Set<string>,
  scheme: string,
): () => void {
  return () => {
    if (!owned.has(scheme)) {
      return;
    }
    protocol.unhandle(scheme);
    owned.delete(scheme);
  };
}

function retainCleanup(protocol: ProtocolAdapter, action: () => void): void {
  const actions = pendingCleanup.get(protocol) ?? new Set<() => void>();
  actions.add(action);
  pendingCleanup.set(protocol, actions);
}

function retryPendingCleanup(protocol: ProtocolAdapter): void {
  const actions = pendingCleanup.get(protocol);
  if (actions === undefined) {
    return;
  }
  for (const action of [...actions]) {
    try {
      action();
      actions.delete(action);
    } catch {
      // Ownership stays in the adapter barrier until a later registration retries it.
    }
  }
  if (actions.size === 0) {
    pendingCleanup.delete(protocol);
    return;
  }
  throw new Error("Protocol cleanup pending");
}

function genericResponse(status: 400 | 403 | 404): Response {
  return new Response(null, { status });
}
