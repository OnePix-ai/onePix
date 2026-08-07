import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { isProxy } from "node:util/types";

import {
  historyMediaDescriptorSchema,
  historyMediaRefSchema,
  type HistoryMediaDescriptorV1,
  type HistoryMediaRefV1,
} from "@onepix/contracts";
import {
  artifactRecordSchema,
  type ArtifactRecord,
} from "@onepix/domain";
import { MAX_ARTIFACT_BYTES } from "@onepix/persistence";

import type { ProtocolHandler, ProtocolRequest } from "../protocols.js";
import {
  isReadMethod,
  prepareByteRange,
  preparedBytesResponse,
  protocolResponse,
} from "./render-protocol.js";

const MAX_HISTORY_MEDIA_TTL_MS = 5 * 60_000;
const MAX_MANIFEST_BYTES = 4 * 1_024 * 1_024;
const VERIFY_CHUNK_BYTES = 64 * 1_024;
const historyMediaIdPattern = /^history_media_[a-z0-9]{26}$/u;
const descriptorKeys = [
  "digest",
  "media_type",
  "path",
  "purpose",
  "schema_version",
  "size",
  "task_id",
] as const;

interface FileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

interface HistoryMediaFileHandle {
  close(): Promise<void>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<FileMetadata>;
}

interface HistoryMediaFileSystem {
  lstat(path: string): Promise<FileMetadata>;
  open(path: string, flags: number): Promise<HistoryMediaFileHandle>;
  realpath(path: string): Promise<string>;
}

interface HistoryMediaAccessRegistryDependencies {
  readonly clock?: { now(): Date };
  readonly filesystem?: HistoryMediaFileSystem;
  readonly nextHistoryMediaId?: () => string;
}

interface FileIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly size: number;
}

interface DirectoryIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

interface HistoryMediaAccessRecord {
  active: boolean;
  readonly descriptor: HistoryMediaDescriptorV1;
  readonly expiresAt: number;
  readonly file: FileIdentity;
  readonly id: string;
  readonly manifest: FileIdentity;
  readonly reference: HistoryMediaRefV1;
  readonly taskDirectory: DirectoryIdentity;
}

interface VerifiedHistoryMedia {
  readonly body: Uint8Array<ArrayBuffer> | null;
  readonly file: FileIdentity;
  readonly manifest: FileIdentity;
  readonly taskDirectory: DirectoryIdentity;
}

interface ParsedHistoryMediaUrl {
  readonly digest?: string;
  readonly extension?: string;
  readonly id?: string;
  readonly status: "malformed" | "not-found" | "ok";
}

export interface ActiveHistoryMediaAccess {}

export interface AuthorizedHistoryMedia {
  readonly access: ActiveHistoryMediaAccess;
  readonly reference: HistoryMediaRefV1;
}

const nodeFileSystem: HistoryMediaFileSystem = {
  lstat,
  async open(path, flags) {
    return fileHandleAdapter(await open(path, flags));
  },
  realpath,
};

export class HistoryMediaAccessRegistry {
  readonly #accesses = new WeakMap<
    ActiveHistoryMediaAccess,
    HistoryMediaAccessRecord
  >();
  readonly #clock: { now(): Date };
  readonly #filesystem: HistoryMediaFileSystem;
  #lastNow = 0;
  readonly #nextHistoryMediaId: () => string;
  readonly #pending = new Set<string>();
  readonly #records = new Map<string, HistoryMediaAccessRecord>();
  readonly #rootCanonical: string;
  readonly #rootIdentity: DirectoryIdentity;
  readonly #rootPath: string;

  private constructor(
    rootPath: string,
    rootCanonical: string,
    rootIdentity: DirectoryIdentity,
    dependencies: HistoryMediaAccessRegistryDependencies,
  ) {
    this.#clock = dependencies.clock ?? { now: () => new Date() };
    this.#filesystem = dependencies.filesystem ?? nodeFileSystem;
    this.#nextHistoryMediaId = dependencies.nextHistoryMediaId ?? defaultHistoryMediaId;
    this.#rootCanonical = rootCanonical;
    this.#rootIdentity = rootIdentity;
    this.#rootPath = rootPath;
  }

  static async create(
    tasksRoot: string,
    dependencies: HistoryMediaAccessRegistryDependencies = {},
  ): Promise<HistoryMediaAccessRegistry> {
    const filesystem = dependencies.filesystem ?? nodeFileSystem;
    if (
      typeof tasksRoot !== "string" ||
      tasksRoot.includes("\0") ||
      !isAbsolute(tasksRoot) ||
      normalize(tasksRoot) !== tasksRoot
    ) {
      throw denied();
    }
    try {
      const metadata = await filesystem.lstat(tasksRoot);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw denied();
      }
      return new HistoryMediaAccessRegistry(
        tasksRoot,
        await filesystem.realpath(tasksRoot),
        directoryIdentity(metadata),
        dependencies,
      );
    } catch {
      throw denied();
    }
  }

  async authorize(
    descriptorValue: HistoryMediaDescriptorV1,
  ): Promise<AuthorizedHistoryMedia> {
    try {
      const descriptor = snapshotDescriptor(descriptorValue);
      if (
        descriptor.size <= 0 ||
        descriptor.size > MAX_ARTIFACT_BYTES ||
        extensionFor(descriptor.media_type) !== extensionOf(descriptor.path)
      ) {
        throw denied();
      }
      const id = this.#nextId();
      this.#pending.add(id);
      try {
        const verified = await this.#verify(descriptor);
        const now = this.#now();
        const expiresAt = now + MAX_HISTORY_MEDIA_TTL_MS;
        if (!Number.isSafeInteger(expiresAt)) throw denied();
        const extension = extensionFor(descriptor.media_type);
        const reference = historyMediaRefSchema.parse({
          digest: descriptor.digest,
          expires_at: new Date(expiresAt).toISOString(),
          id,
          media_type: descriptor.media_type,
          purpose: descriptor.purpose,
          schema_version: 1,
          size: descriptor.size,
          task_id: descriptor.task_id,
          url: `onepix-media://${id}/${descriptor.digest}.${extension}`,
        });
        const record: HistoryMediaAccessRecord = {
          active: true,
          descriptor,
          expiresAt,
          file: verified.file,
          id,
          manifest: verified.manifest,
          reference,
          taskDirectory: verified.taskDirectory,
        };
        const access = Object.freeze({}) as ActiveHistoryMediaAccess;
        this.#records.set(id, record);
        this.#accesses.set(access, record);
        return Object.freeze({ access, reference });
      } finally {
        this.#pending.delete(id);
      }
    } catch {
      throw denied();
    }
  }

  revoke(access: ActiveHistoryMediaAccess): void {
    if (access === null || typeof access !== "object" || isProxy(access)) return;
    const record = this.#accesses.get(access);
    if (record === undefined) return;
    this.#accesses.delete(access);
    this.#removeRecord(record);
  }

  revokeTask(taskId: string): void {
    for (const record of [...this.#records.values()]) {
      if (record.descriptor.task_id === taskId) this.#removeRecord(record);
    }
  }

  urlFor(access: ActiveHistoryMediaAccess): string {
    const record = this.#recordForAccess(access);
    if (record === undefined) throw denied();
    return record.reference.url;
  }

  async respond(request: ProtocolRequest): Promise<Response> {
    if (!isReadMethod(request)) return protocolResponse(405);
    const parsed = parseHistoryMediaUrl(request.url);
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    try {
      const record = this.#activeRecord(parsed.id!);
      if (
        record === undefined ||
        record.descriptor.digest !== parsed.digest ||
        extensionFor(record.descriptor.media_type) !== parsed.extension
      ) {
        return protocolResponse(404);
      }
      const prepared = prepareByteRange(
        record.descriptor.size,
        record.descriptor.media_type,
        request,
        true,
      );
      if (prepared.range === undefined) {
        return preparedBytesResponse({
          body: null,
          headers: prepared.headers,
          status: prepared.status,
        });
      }
      const verified = await this.#verify(
        record.descriptor,
        prepared.includeBody ? prepared.range : undefined,
      );
      if (
        this.#activeRecord(record.id) !== record ||
        !sameFile(record.file, verified.file) ||
        !sameFile(record.manifest, verified.manifest) ||
        !sameDirectory(record.taskDirectory, verified.taskDirectory)
      ) {
        return protocolResponse(404);
      }
      return preparedBytesResponse({
        body: verified.body,
        headers: prepared.headers,
        status: prepared.status,
      });
    } catch {
      return protocolResponse(404);
    }
  }

  #removeRecord(record: HistoryMediaAccessRecord): void {
    if (this.#records.get(record.id) === record) this.#records.delete(record.id);
    record.active = false;
  }

  #activeRecord(id: string): HistoryMediaAccessRecord | undefined {
    const record = this.#records.get(id);
    if (record === undefined || !record.active) return undefined;
    if (this.#now() >= record.expiresAt) {
      this.#removeRecord(record);
      return undefined;
    }
    return record;
  }

  #recordForAccess(
    access: ActiveHistoryMediaAccess,
  ): HistoryMediaAccessRecord | undefined {
    if (access === null || typeof access !== "object" || isProxy(access)) {
      return undefined;
    }
    const record = this.#accesses.get(access);
    return record !== undefined && this.#activeRecord(record.id) === record
      ? record
      : undefined;
  }

  #nextId(): string {
    let id: string;
    try {
      id = this.#nextHistoryMediaId();
    } catch {
      throw denied();
    }
    if (
      !historyMediaIdPattern.test(id) ||
      this.#pending.has(id) ||
      this.#activeRecord(id) !== undefined
    ) {
      throw denied();
    }
    return id;
  }

  async #verify(
    descriptor: HistoryMediaDescriptorV1,
    bodyRange?: { readonly end: number; readonly start: number },
  ): Promise<VerifiedHistoryMedia> {
    await this.#assertRoot();
    const taskPath = join(this.#rootPath, descriptor.task_id);
    const taskCanonical = join(this.#rootCanonical, descriptor.task_id);
    const taskDirectory = await this.#directory(taskPath, taskCanonical);
    const manifestPath = join(taskPath, "artifacts.json");
    const manifestCanonical = join(taskCanonical, "artifacts.json");
    const manifest = await this.#readManifest(
      manifestPath,
      manifestCanonical,
      descriptor,
    );
    const target = join(taskPath, ...descriptor.path.split("/"));
    const targetCanonical = join(taskCanonical, ...descriptor.path.split("/"));
    const before = await this.#regularFile(target, MAX_ARTIFACT_BYTES);
    if (
      before.size !== descriptor.size ||
      manifest.record.size !== descriptor.size ||
      (await this.#filesystem.realpath(target)) !== targetCanonical
    ) {
      throw denied();
    }

    let handle: HistoryMediaFileHandle | undefined;
    try {
      handle = await this.#filesystem.open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const opened = await this.#openedFile(handle, before, MAX_ARTIFACT_BYTES);
      const body = await verifyMediaBytes(handle, descriptor, bodyRange);
      const afterOpened = await this.#openedFile(handle, opened, MAX_ARTIFACT_BYTES);
      const afterPath = await this.#regularFile(target, MAX_ARTIFACT_BYTES);
      const afterManifest = await this.#readManifest(
        manifestPath,
        manifestCanonical,
        descriptor,
      );
      if (
        !sameFile(opened, afterOpened) ||
        !sameFile(opened, afterPath) ||
        !sameFile(manifest.file, afterManifest.file) ||
        (await this.#filesystem.realpath(target)) !== targetCanonical
      ) {
        throw denied();
      }
      await this.#assertRoot();
      const finalTask = await this.#directory(taskPath, taskCanonical, taskDirectory);
      await handle.close();
      handle = undefined;
      return {
        body,
        file: opened,
        manifest: manifest.file,
        taskDirectory: finalTask,
      };
    } catch {
      await handle?.close().catch(() => undefined);
      throw denied();
    }
  }

  async #readManifest(
    path: string,
    canonical: string,
    descriptor: HistoryMediaDescriptorV1,
  ): Promise<{ readonly file: FileIdentity; readonly record: ArtifactRecord }> {
    const before = await this.#regularFile(path, MAX_MANIFEST_BYTES);
    if ((await this.#filesystem.realpath(path)) !== canonical) throw denied();
    let handle: HistoryMediaFileHandle | undefined;
    try {
      handle = await this.#filesystem.open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const opened = await this.#openedFile(handle, before, MAX_MANIFEST_BYTES);
      const bytes = await readExact(handle, opened.size);
      const afterOpened = await this.#openedFile(handle, opened, MAX_MANIFEST_BYTES);
      const afterPath = await this.#regularFile(path, MAX_MANIFEST_BYTES);
      if (
        !sameFile(opened, afterOpened) ||
        !sameFile(opened, afterPath) ||
        (await this.#filesystem.realpath(path)) !== canonical
      ) {
        throw denied();
      }
      await handle.close();
      handle = undefined;
      return {
        file: opened,
        record: matchingManifestRecord(bytes, descriptor),
      };
    } catch {
      await handle?.close().catch(() => undefined);
      throw denied();
    }
  }

  async #assertRoot(): Promise<void> {
    const metadata = await this.#filesystem.lstat(this.#rootPath);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      !sameDirectory(this.#rootIdentity, metadata) ||
      (await this.#filesystem.realpath(this.#rootPath)) !== this.#rootCanonical
    ) {
      throw denied();
    }
  }

  async #directory(
    path: string,
    canonical: string,
    expected?: DirectoryIdentity,
  ): Promise<DirectoryIdentity> {
    const metadata = await this.#filesystem.lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      (await this.#filesystem.realpath(path)) !== canonical
    ) {
      throw denied();
    }
    const identity = directoryIdentity(metadata);
    if (expected !== undefined && !sameDirectory(expected, identity)) throw denied();
    return identity;
  }

  async #regularFile(path: string, maxBytes: number): Promise<FileIdentity> {
    const metadata = await this.#filesystem.lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size <= 0 ||
      metadata.size > maxBytes
    ) {
      throw denied();
    }
    return fileIdentity(metadata);
  }

  async #openedFile(
    handle: HistoryMediaFileHandle,
    expected: FileIdentity,
    maxBytes: number,
  ): Promise<FileIdentity> {
    const metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size <= 0 ||
      metadata.size > maxBytes
    ) {
      throw denied();
    }
    const identity = fileIdentity(metadata);
    if (!sameFile(expected, identity)) throw denied();
    return identity;
  }

  #now(): number {
    let value: number;
    try {
      const current = this.#clock.now();
      if (
        current === null ||
        typeof current !== "object" ||
        isProxy(current) ||
        Object.getPrototypeOf(current) !== Date.prototype
      ) {
        throw denied();
      }
      value = Date.prototype.getTime.call(current);
    } catch {
      throw denied();
    }
    if (!Number.isSafeInteger(value) || value < 0) throw denied();
    this.#lastNow = Math.max(this.#lastNow, value);
    return this.#lastNow;
  }
}

export function createHistoryMediaAccessRegistry(
  tasksRoot: string,
  dependencies: HistoryMediaAccessRegistryDependencies = {},
): Promise<HistoryMediaAccessRegistry> {
  return HistoryMediaAccessRegistry.create(tasksRoot, dependencies);
}

export function createHistoryMediaProtocolHandler(dependencies: {
  readonly registry: HistoryMediaAccessRegistry;
}): ProtocolHandler {
  return (request) => dependencies.registry.respond(request);
}

function snapshotDescriptor(value: unknown): HistoryMediaDescriptorV1 {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw denied();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== descriptorKeys.length ||
    ownKeys.some((key) =>
      typeof key !== "string" ||
      !descriptorKeys.some((expected) => expected === key)
    ) ||
    descriptorKeys.some((key) =>
      descriptors[key] === undefined || !("value" in descriptors[key]!)
    )
  ) {
    throw denied();
  }
  return historyMediaDescriptorSchema.parse(Object.fromEntries(
    descriptorKeys.map((key) => [key, descriptors[key]!.value]),
  ));
}

function matchingManifestRecord(
  bytes: Uint8Array,
  descriptor: HistoryMediaDescriptorV1,
): ArtifactRecord {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw denied();
  }
  if (!isPlainObject(value) || !hasExactKeys(value, ["artifacts", "schema_version"])) {
    throw denied();
  }
  if (value.schema_version !== 1 || !Array.isArray(value.artifacts)) throw denied();
  const records = value.artifacts.map((record) => artifactRecordSchema.parse(record));
  const matches = records.filter((record) => record.path === descriptor.path);
  if (matches.length !== 1) throw denied();
  const record = matches[0]!;
  const expectedKind = descriptor.media_type === "video/mp4" ? "video" : "image";
  if (
    record.task_id !== descriptor.task_id ||
    record.kind !== expectedKind ||
    record.sha256 !== descriptor.digest ||
    record.size !== descriptor.size
  ) {
    throw denied();
  }
  return record;
}

function parseHistoryMediaUrl(value: string): ParsedHistoryMediaUrl {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return { status: "malformed" };
  }
  const prefix = "onepix-media://";
  if (!value.startsWith(prefix)) return { status: "malformed" };
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) return { status: "malformed" };
  const rawAuthority = value.slice(prefix.length, pathStart);
  const rawPath = value.slice(pathStart);
  if (rawAuthority.length === 0 || rawPath.includes("%")) {
    return { status: "malformed" };
  }
  const segments = rawPath.slice(1).split("/");
  if (segments.length !== 1 || segments[0]?.length === 0) {
    return { status: "malformed" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { status: "malformed" };
  }
  if (
    parsed.protocol !== "onepix-media:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.host !== parsed.hostname ||
    rawAuthority !== parsed.hostname
  ) {
    return { status: "malformed" };
  }
  if (!historyMediaIdPattern.test(parsed.hostname)) return { status: "not-found" };
  const match = /^([a-f0-9]{64})\.(jpg|mp4|png|webp)$/u.exec(segments[0]!);
  if (match?.[1] === undefined || match[2] === undefined) {
    return { status: "not-found" };
  }
  return {
    digest: match[1],
    extension: match[2],
    id: parsed.hostname,
    status: "ok",
  };
}

async function verifyMediaBytes(
  handle: HistoryMediaFileHandle,
  descriptor: HistoryMediaDescriptorV1,
  bodyRange?: { readonly end: number; readonly start: number },
): Promise<Uint8Array<ArrayBuffer> | null> {
  const size = descriptor.size;
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_ARTIFACT_BYTES ||
    (bodyRange !== undefined && (
      !Number.isSafeInteger(bodyRange.start) ||
      !Number.isSafeInteger(bodyRange.end) ||
      bodyRange.start < 0 ||
      bodyRange.end < bodyRange.start ||
      bodyRange.end >= size
    ))
  ) {
    throw denied();
  }
  const body = bodyRange === undefined
    ? null
    : new Uint8Array(bodyRange.end - bodyRange.start + 1);
  const chunk = new Uint8Array(Math.min(VERIFY_CHUNK_BYTES, size));
  const signature = new Uint8Array(Math.min(16, size));
  const digest = createHash("sha256");
  let position = 0;
  while (position < size) {
    const length = Math.min(chunk.byteLength, size - position);
    const { bytesRead } = await handle.read(chunk, 0, length, position);
    if (
      !Number.isSafeInteger(bytesRead) ||
      bytesRead <= 0 ||
      bytesRead > length
    ) {
      throw denied();
    }
    const readBytes = chunk.subarray(0, bytesRead);
    digest.update(readBytes);
    const signatureEnd = Math.min(position + bytesRead, signature.byteLength);
    if (position < signatureEnd) {
      signature.set(readBytes.subarray(0, signatureEnd - position), position);
    }
    if (body !== null && bodyRange !== undefined) {
      const copyStart = Math.max(position, bodyRange.start);
      const copyEnd = Math.min(position + bytesRead - 1, bodyRange.end);
      if (copyStart <= copyEnd) {
        body.set(
          readBytes.subarray(copyStart - position, copyEnd - position + 1),
          copyStart - bodyRange.start,
        );
      }
    }
    position += bytesRead;
  }
  if (
    digest.digest("hex") !== descriptor.digest ||
    !hasMediaSignature(signature, descriptor.media_type)
  ) {
    throw denied();
  }
  return body;
}

function hasMediaSignature(
  bytes: Uint8Array,
  mediaType: HistoryMediaDescriptorV1["media_type"],
): boolean {
  switch (mediaType) {
    case "video/mp4":
      return bytes.byteLength >= 12 &&
        bytes[4] === 102 && bytes[5] === 116 &&
        bytes[6] === 121 && bytes[7] === 112;
    case "image/png":
      return bytes.byteLength >= 8 &&
        [137, 80, 78, 71, 13, 10, 26, 10]
          .every((value, index) => bytes[index] === value);
    case "image/jpeg":
      return bytes.byteLength >= 3 &&
        bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/webp":
      return bytes.byteLength >= 12 &&
        String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
        String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  }
}

async function readExact(
  handle: HistoryMediaFileHandle,
  size: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesRead } = await handle.read(
      bytes,
      offset,
      bytes.byteLength - offset,
      offset,
    );
    if (
      !Number.isSafeInteger(bytesRead) ||
      bytesRead <= 0 ||
      bytesRead > bytes.byteLength - offset
    ) {
      throw denied();
    }
    offset += bytesRead;
  }
  return bytes;
}

function extensionFor(mediaType: HistoryMediaDescriptorV1["media_type"]): string {
  switch (mediaType) {
    case "image/jpeg": return "jpg";
    case "image/png": return "png";
    case "image/webp": return "webp";
    case "video/mp4": return "mp4";
  }
}

function extensionOf(path: string): string {
  const index = path.lastIndexOf(".");
  const extension = index < 0 ? "" : path.slice(index + 1).toLowerCase();
  return extension === "jpeg" ? "jpg" : extension;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

function directoryIdentity(metadata: FileMetadata): DirectoryIdentity {
  return { dev: metadata.dev, ino: metadata.ino };
}

function fileIdentity(metadata: FileMetadata): FileIdentity {
  return { dev: metadata.dev, ino: metadata.ino, size: metadata.size };
}

function sameDirectory(
  expected: DirectoryIdentity,
  actual: DirectoryIdentity,
): boolean {
  return expected.dev === actual.dev && expected.ino === actual.ino;
}

function sameFile(expected: FileIdentity, actual: FileIdentity): boolean {
  return sameDirectory(expected, actual) && expected.size === actual.size;
}

function fileHandleAdapter(handle: FileHandle): HistoryMediaFileHandle {
  return {
    close: () => handle.close(),
    read: async (buffer, offset, length, position) => {
      const result = await handle.read(buffer, offset, length, position);
      return { bytesRead: result.bytesRead };
    },
    stat: () => handle.stat(),
  };
}

function defaultHistoryMediaId(): string {
  return `history_media_${randomBytes(16).toString("hex").slice(0, 26)}`;
}

function denied(): Error {
  return new Error("History media access denied");
}
