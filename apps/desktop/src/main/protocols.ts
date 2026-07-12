import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

declare const canonicalRootBrand: unique symbol;

export type CanonicalRoot = string & { readonly [canonicalRootBrand]: true };
export type ProtocolHandler = (request: { readonly url: string }) => Promise<Response>;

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

interface ProtocolFileSystem {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>;
}

interface RegisterProtocolDependencies {
  fetchFile(url: string): Promise<Response>;
  readonly filesystem?: ProtocolFileSystem;
  readonly protocol: ProtocolAdapter;
  readonly roots: ProtocolRoots;
}

interface ParsedProtocolPath {
  readonly authority: string;
  readonly segments: readonly string[];
}

const ROOT_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const schemes = ["onepix", "onepix-media", "onepix-resource"] as const;
const nodeFileSystem: ProtocolFileSystem = { realpath, stat };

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

export function registerProtocolHandlers(
  dependencies: RegisterProtocolDependencies,
): ProtocolRegistration {
  validateRootIds(dependencies.roots.mediaRoots);
  validateRootIds(dependencies.roots.resourceRoots);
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
      createHandler(dependencies, "onepix-media", (authority) =>
        dependencies.roots.mediaRoots.get(authority),
      ),
    ],
    [
      "onepix-resource",
      createHandler(dependencies, "onepix-resource", (authority) =>
        dependencies.roots.resourceRoots.get(authority),
      ),
    ],
  ]);
  const installed: string[] = [];

  try {
    for (const scheme of schemes) {
      const handler = handlers.get(scheme);
      if (handler === undefined) {
        throw new Error("missing handler");
      }
      dependencies.protocol.handle(scheme, handler);
      installed.push(scheme);
    }
  } catch {
    for (const scheme of installed.reverse()) {
      try {
        dependencies.protocol.unhandle(scheme);
      } catch {
        // Startup still fails closed; Electron process teardown reclaims the session.
      }
    }
    throw new Error("Protocol handler registration failed");
  }

  let owned = [...installed];
  return {
    dispose(): void {
      const failed: string[] = [];
      for (const scheme of [...owned].reverse()) {
        try {
          dependencies.protocol.unhandle(scheme);
        } catch {
          failed.unshift(scheme);
        }
      }
      owned = failed;
      if (failed.length > 0) {
        throw new Error("Protocol handler cleanup failed");
      }
    },
  };
}

function createHandler(
  dependencies: RegisterProtocolDependencies,
  scheme: string,
  selectRoot: (
    authority: string,
    segments: readonly string[],
  ) => CanonicalRoot | undefined,
): ProtocolHandler {
  return async ({ url }) => {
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
    return serveCanonicalFile(dependencies, root, parsed.segments);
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

  try {
    if (!(await filesystem.stat(target)).isFile()) {
      return genericResponse(404);
    }
    return await dependencies.fetchFile(pathToFileURL(target).href);
  } catch {
    return genericResponse(404);
  }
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

function genericResponse(status: 400 | 403 | 404): Response {
  return new Response(null, { status });
}
