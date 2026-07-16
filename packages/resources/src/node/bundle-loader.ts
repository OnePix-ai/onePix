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
  readonly license: string;
  readonly mediaType: TemplateFileRecord["mediaType"];
  readonly path: LogicalPath;
  readBytes(): Uint8Array;
  readonly sha256: string;
  readonly size: number;
}

interface LoadedTemplateFileContents {
  readonly bytes: Uint8Array;
  readonly file: LoadedTemplateFile;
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

function hasAscii(bytes: Uint8Array, offset: number, signature: string): boolean {
  if (offset < 0 || offset + signature.length > bytes.byteLength) {
    return false;
  }
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}

function readUint32BigEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    return undefined;
  }
  return (((bytes[offset]! * 0x100 + bytes[offset + 1]!) * 0x100 + bytes[offset + 2]!) * 0x100) + bytes[offset + 3]!;
}

function readUint32LittleEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    return undefined;
  }
  return bytes[offset]! + bytes[offset + 1]! * 0x100 + bytes[offset + 2]! * 0x10000 + bytes[offset + 3]! * 0x1000000;
}

function isoBmffFileTypeBoxSize(bytes: Uint8Array): number | undefined {
  const size = readUint32BigEndian(bytes, 0);
  if (size === undefined || size < 16 || size > bytes.byteLength || (size - 16) % 4 !== 0 || !hasAscii(bytes, 4, "ftyp")) {
    return undefined;
  }
  return size;
}

function isAvif(bytes: Uint8Array): boolean {
  const boxSize = isoBmffFileTypeBoxSize(bytes);
  if (boxSize === undefined) {
    return false;
  }
  for (let offset = 8; offset + 4 <= boxSize; offset += offset === 8 ? 8 : 4) {
    if (hasAscii(bytes, offset, "avif") || hasAscii(bytes, offset, "avis")) {
      return true;
    }
  }
  return false;
}

function isMp3(bytes: Uint8Array): boolean {
  if (hasAscii(bytes, 0, "ID3")) {
    if (
      bytes.byteLength < 10 ||
      bytes[3]! < 2 ||
      bytes[3]! > 4 ||
      bytes[4] === 0xff ||
      bytes.slice(6, 10).some((byte) => (byte & 0x80) !== 0)
    ) {
      return false;
    }
    const tagSize = (bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!;
    return tagSize <= bytes.byteLength - 10;
  }
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || (bytes[1]! & 0xe0) !== 0xe0) {
    return false;
  }
  const version = (bytes[1]! >> 3) & 0x03;
  const layer = (bytes[1]! >> 1) & 0x03;
  const bitrate = (bytes[2]! >> 4) & 0x0f;
  const sampleRate = (bytes[2]! >> 2) & 0x03;
  return version !== 0x01 && layer !== 0x00 && bitrate !== 0x00 && bitrate !== 0x0f && sampleRate !== 0x03;
}

function assertMediaConsistency(record: TemplateFileRecord, bytes: Uint8Array): void {
  if (extensionMediaTypes.get(extname(record.path).toLowerCase()) !== record.mediaType) {
    throw new TypeError(`Logical file extension and media type disagree: ${record.path}`);
  }
  switch (record.mediaType) {
    case "image/avif":
      if (!isAvif(bytes)) throw new TypeError("Invalid AVIF blob");
      break;
    case "image/png":
      if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) throw new TypeError("Invalid PNG blob");
      break;
    case "image/jpeg":
      if (!startsWith(bytes, [0xff, 0xd8, 0xff])) throw new TypeError("Invalid JPEG blob");
      break;
    case "image/webp":
      if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WEBP")) {
        throw new TypeError("Invalid WebP blob");
      }
      break;
    case "font/woff":
      if (!hasAscii(bytes, 0, "wOFF")) throw new TypeError("Invalid WOFF blob");
      break;
    case "font/woff2":
      if (!hasAscii(bytes, 0, "wOF2")) throw new TypeError("Invalid WOFF2 blob");
      break;
    case "video/mp4":
      if (isoBmffFileTypeBoxSize(bytes) === undefined) throw new TypeError("Invalid MP4 blob");
      break;
    case "video/webm":
      if (!startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) throw new TypeError("Invalid WebM blob");
      break;
    case "audio/mpeg":
      if (!isMp3(bytes)) throw new TypeError("Invalid MP3 blob");
      break;
    case "audio/ogg":
      if (!hasAscii(bytes, 0, "OggS") || bytes[4] !== 0) throw new TypeError("Invalid Ogg blob");
      break;
    case "audio/wav": {
      const riffSize = readUint32LittleEndian(bytes, 4);
      if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WAVE") || riffSize === undefined || riffSize + 8 > bytes.byteLength) {
        throw new TypeError("Invalid WAV blob");
      }
      break;
    }
    case "image/svg+xml":
      throw new TypeError("Active SVG template assets are not supported");
    case "text/css":
    case "text/html":
      decodeText(bytes, record.mediaType);
      break;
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
  loadedFiles: readonly LoadedTemplateFileContents[],
): readonly LogicalPath[] {
  const fileRecords = manifest.files;
  const loadedByPath = new Map(loadedFiles.map((contents) => [contents.file.path, contents]));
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
    const source = decodeText(file.bytes, file.file.mediaType);
    const current = file.file.mediaType === "text/html"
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
    const loadedFiles: LoadedTemplateFileContents[] = [];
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
        const bytes = new Uint8Array(blob.bytes);
        const readBytes = Object.freeze(() => new Uint8Array(bytes));
        const file = Object.freeze({
          license: record.license,
          mediaType: record.mediaType,
          path: record.path,
          readBytes,
          sha256: record.sha256,
          size: record.size,
        });
        loadedFiles.push({ bytes, file });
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
      files: loadedFiles.map(({ file }) => file),
      manifest,
    });
  }
}
