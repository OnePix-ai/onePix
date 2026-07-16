import { extname } from "node:path";

import { compareUtf8Path, type LogicalPath } from "../resource-policy/path.js";
import { validateTemplateCss, validateTemplateHtml } from "../template-bundle/content-policy.js";
import { computeTemplateBundleDigest } from "../template-bundle/digest.js";
import {
  parseTemplateManifest,
  type TemplateBundleManifestV1,
  type TemplateFileRecord,
} from "../template-bundle/schema.js";
import {
  ContentAddressedBlobStore,
  MAX_TEMPLATE_MANIFEST_BYTES,
  openPinnedFile,
  pinResourcesRoot,
} from "./blob-store.js";

const MAX_TEMPLATE_BUNDLE_BYTES = 256 * 1_024 * 1_024;
const bundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const semanticVersionPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

const extensionMediaTypes = new Map<string, TemplateFileRecord["mediaType"]>([
  [".avif", "image/avif"],
  [".css", "text/css"],
  [".html", "text/html"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".ogg", "audio/ogg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".wav", "audio/wav"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

export interface LoadedTemplateFile {
  readonly bytes: Readonly<Uint8Array>;
  readonly license: string;
  readonly mediaType: TemplateFileRecord["mediaType"];
  readonly path: LogicalPath;
  readonly sha256: string;
  readonly size: number;
}

export interface LoadedTemplateBundle {
  readonly dependencies: readonly LogicalPath[];
  readonly files: readonly LoadedTemplateFile[];
  readonly manifest: TemplateBundleManifestV1;
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

function validateLookup(bundleId: string, version: string, digest: string): void {
  if (!bundleIdPattern.test(bundleId) || !semanticVersionPattern.test(version) || !sha256Pattern.test(digest)) {
    throw new TypeError("Invalid immutable template bundle identity");
  }
}

function decodeText(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError(`${label} must be valid UTF-8`);
  }
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

function assertMediaConsistency(record: TemplateFileRecord, bytes: Uint8Array): void {
  if (extensionMediaTypes.get(extname(record.path).toLowerCase()) !== record.mediaType) {
    throw new TypeError(`Logical file extension and media type disagree: ${record.path}`);
  }
  switch (record.mediaType) {
    case "image/png":
      if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) throw new TypeError("Invalid PNG blob");
      break;
    case "image/jpeg":
      if (!startsWith(bytes, [0xff, 0xd8, 0xff])) throw new TypeError("Invalid JPEG blob");
      break;
    case "image/webp":
      if (decodeText(bytes.subarray(0, 4), "WebP") !== "RIFF" || decodeText(bytes.subarray(8, 12), "WebP") !== "WEBP") {
        throw new TypeError("Invalid WebP blob");
      }
      break;
    case "font/woff":
      if (decodeText(bytes.subarray(0, 4), "WOFF") !== "wOFF") throw new TypeError("Invalid WOFF blob");
      break;
    case "font/woff2":
      if (decodeText(bytes.subarray(0, 4), "WOFF2") !== "wOF2") throw new TypeError("Invalid WOFF2 blob");
      break;
    case "image/svg+xml":
      throw new TypeError("Active SVG template assets are not supported");
    case "text/css":
    case "text/html":
      decodeText(bytes, record.mediaType);
      break;
    default:
      if (bytes.byteLength === 0) throw new TypeError("Media blobs must not be empty");
  }
}

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value !== null && typeof value === "object" && !ArrayBuffer.isView(value) && !seen.has(value)) {
    seen.add(value);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if ("value" in descriptor) {
        deepFreeze(descriptor.value, seen);
      }
    }
    Object.freeze(value);
  }
  return value;
}

function collectDependencies(
  manifest: TemplateBundleManifestV1,
  loadedFiles: readonly LoadedTemplateFile[],
): readonly LogicalPath[] {
  const fileRecords = manifest.files;
  const loadedByPath = new Map(loadedFiles.map((file) => [file.path, file]));
  const contentPaths = manifest.files
    .filter((file) => file.mediaType === "text/css" || file.mediaType === "text/html")
    .map((file) => file.path)
    .sort(compareUtf8Path);
  const orderedPaths = [manifest.entry, ...contentPaths.filter((path) => path !== manifest.entry)];
  const seen = new Set<LogicalPath>();
  const dependencies: LogicalPath[] = [];
  for (const path of orderedPaths) {
    const file = loadedByPath.get(path);
    if (file === undefined) {
      throw new TypeError(`Missing loaded logical file: ${path}`);
    }
    const source = decodeText(file.bytes, file.mediaType);
    const current = file.mediaType === "text/html"
      ? validateTemplateHtml(source, fileRecords, path)
      : validateTemplateCss(source, fileRecords, path);
    for (const dependency of current) {
      if (!seen.has(dependency)) {
        seen.add(dependency);
        dependencies.push(dependency);
      }
    }
  }
  return Object.freeze(dependencies);
}

/**
 * Reads immutable manifests from
 * templates/builtin/<bundleId>/<version>/<digest>/manifest.json beneath the
 * configured resources root. Returned values contain logical names only.
 */
export class ImmutableTemplateBundleLoader {
  readonly #blobStore: ContentAddressedBlobStore;
  readonly #resourcesRoot: string;

  constructor(resourcesRoot: string) {
    this.#resourcesRoot = pinResourcesRoot(resourcesRoot);
    this.#blobStore = new ContentAddressedBlobStore(this.#resourcesRoot);
  }

  async load(
    bundleId: string,
    version: string,
    digest: string,
    signal?: AbortSignal,
  ): Promise<LoadedTemplateBundle> {
    validateLookup(bundleId, version, digest);
    checkAbort(signal);
    const manifestFile = await openPinnedFile(
      this.#resourcesRoot,
      ["templates", "builtin", bundleId, version, digest, "manifest.json"],
      MAX_TEMPLATE_MANIFEST_BYTES,
      undefined,
      signal,
    );
    let manifest: TemplateBundleManifestV1;
    try {
      checkAbort(signal);
      const input: unknown = JSON.parse(decodeText(manifestFile.bytes, "Template manifest"));
      manifest = parseTemplateManifest(input);
      if (manifest.id !== bundleId || manifest.version !== version || manifest.digest !== digest) {
        throw new TypeError("Template manifest identity does not match immutable lookup");
      }
      if ((await computeTemplateBundleDigest(manifest)) !== digest) {
        throw new TypeError("Template manifest digest does not match its records");
      }
      checkAbort(signal);
    } finally {
      await manifestFile.close();
    }

    let totalBytes = 0;
    const loadedFiles: LoadedTemplateFile[] = [];
    for (const record of manifest.files) {
      checkAbort(signal);
      totalBytes += record.size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_TEMPLATE_BUNDLE_BYTES) {
        throw new TypeError("Template bundle exceeds the byte budget");
      }
      const blob = await this.#blobStore.openVerified(record.sha256, record.size, signal);
      try {
        checkAbort(signal);
        assertMediaConsistency(record, blob.bytes);
        loadedFiles.push(Object.freeze({
          bytes: new Uint8Array(blob.bytes),
          license: record.license,
          mediaType: record.mediaType,
          path: record.path,
          sha256: record.sha256,
          size: record.size,
        }));
      } finally {
        await blob.close();
      }
    }
    if (loadedFiles.length !== manifest.files.length) {
      throw new TypeError("Template manifest records were not loaded exhaustively");
    }
    checkAbort(signal);
    return deepFreeze({
      dependencies: collectDependencies(manifest, loadedFiles),
      files: loadedFiles,
      manifest,
    });
  }
}
