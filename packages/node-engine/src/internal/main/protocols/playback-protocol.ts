import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { isProxy } from "node:util/types";

import {
  artifactRecordSchema,
  artifactRefSchema,
  playbackRefSchema,
  previewMediaExtensions,
  videoTypeFromPath,
  videoTypeFromSignature,
  relativeArtifactPathSchema,
  taskIdSchema,
  type ArtifactRecord,
  type ArtifactRef,
  type PlaybackRef,
  type RelativeArtifactPath,
} from "@onepix/domain";
import { MAX_ARTIFACT_BYTES } from "@onepix/persistence";

import type { ProtocolHandler, ProtocolRequest } from "../protocols.js";
import {
  isReadMethod,
  prepareByteRange,
  preparedBytesResponse,
  protocolResponse,
} from "./render-protocol.js";

const MAX_PLAYBACK_TTL_MS = 30 * 60_000;
const MAX_MANIFEST_BYTES = 4 * 1_024 * 1_024;
const VERIFY_CHUNK_BYTES = 64 * 1_024;
const playbackIdPattern = /^playback_[a-z0-9]{26}$/u;

interface FileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

interface PlaybackFileHandle {
  close(): Promise<void>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<FileMetadata>;
}

interface PlaybackFileSystem {
  lstat(path: string): Promise<FileMetadata>;
  open(path: string, flags: number): Promise<PlaybackFileHandle>;
  realpath(path: string): Promise<string>;
}

interface PlaybackAccessRegistryDependencies {
  readonly clock?: { now(): Date };
  readonly filesystem?: PlaybackFileSystem;
  readonly nextPlaybackId?: () => string;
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

interface PlaybackAccessRecord {
  active: boolean;
  readonly artifact: ArtifactRef;
  readonly artifactPath: RelativeArtifactPath;
  readonly expiresAt: number;
  readonly expectedSize: number;
  readonly file: FileIdentity;
  readonly id: string;
  readonly manifest: FileIdentity;
  readonly playback: PlaybackRef;
  readonly taskDirectory: DirectoryIdentity;
}

interface VerifiedPlayback {
  readonly body: Uint8Array<ArrayBuffer> | null;
  readonly file: FileIdentity;
  readonly manifest: FileIdentity;
  readonly taskDirectory: DirectoryIdentity;
}

interface ParsedPlaybackUrl {
  readonly digest?: string;
  readonly extension?: string;
  readonly id?: string;
  readonly status: "malformed" | "not-found" | "ok";
}

export interface ActivePlaybackAccess {}

export interface AuthorizedPlayback {
  readonly access: ActivePlaybackAccess;
  readonly playback: PlaybackRef;
}

const nodeFileSystem: PlaybackFileSystem = {
  lstat,
  async open(path, flags) {
    return fileHandleAdapter(await open(path, flags));
  },
  realpath,
};

export class PlaybackAccessRegistry {
  readonly #accesses = new WeakMap<ActivePlaybackAccess, PlaybackAccessRecord>();
  readonly #clock: { now(): Date };
  readonly #filesystem: PlaybackFileSystem;
  #lastNow = 0;
  readonly #nextPlaybackId: () => string;
  readonly #pending = new Set<string>();
  readonly #records = new Map<string, PlaybackAccessRecord>();
  readonly #rootCanonical: string;
  readonly #rootIdentity: DirectoryIdentity;
  readonly #rootPath: string;

  private constructor(
    rootPath: string,
    rootCanonical: string,
    rootIdentity: DirectoryIdentity,
    dependencies: PlaybackAccessRegistryDependencies,
  ) {
    this.#clock = dependencies.clock ?? { now: () => new Date() };
    this.#filesystem = dependencies.filesystem ?? nodeFileSystem;
    this.#nextPlaybackId = dependencies.nextPlaybackId ?? defaultPlaybackId;
    this.#rootCanonical = rootCanonical;
    this.#rootIdentity = rootIdentity;
    this.#rootPath = rootPath;
  }

  static async create(
    tasksRoot: string,
    dependencies: PlaybackAccessRegistryDependencies = {},
  ): Promise<PlaybackAccessRegistry> {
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
      return new PlaybackAccessRegistry(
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
    artifactValue: ArtifactRef,
    pathValue: string,
    expectedSizeValue: number,
    ownerTaskId: string,
  ): Promise<AuthorizedPlayback> {
    try {
      const artifact = snapshotArtifactRef(artifactValue);
      const artifactPath = relativeArtifactPathSchema.parse(pathValue);
      const mediaType = videoTypeFromPath(artifactPath);
      if (
        artifact.kind !== "video" ||
        mediaType === undefined ||
        !Number.isSafeInteger(expectedSizeValue) ||
        expectedSizeValue <= 0 ||
        expectedSizeValue > MAX_ARTIFACT_BYTES ||
        !taskIdSchema.safeParse(ownerTaskId).success ||
        artifact.task_id !== ownerTaskId
      ) {
        throw denied();
      }
      const id = this.#nextId();
      this.#pending.add(id);
      try {
        const verified = await this.#verify(
          artifact,
          artifactPath,
          expectedSizeValue,
        );
        const now = this.#now();
        const expiresAt = now + MAX_PLAYBACK_TTL_MS;
        if (!Number.isSafeInteger(expiresAt)) {
          throw denied();
        }
        const playback = playbackRefSchema.parse({
          digest: artifact.digest,
          expires_at: new Date(expiresAt).toISOString(),
          id,
          media_type: mediaType,
          schema_version: 1,
          task_id: artifact.task_id,
          url: `onepix-media://${id}/${artifact.digest}.${previewMediaExtensions[mediaType]}`,
        });
        const record: PlaybackAccessRecord = {
          active: true,
          artifact,
          artifactPath,
          expiresAt,
          expectedSize: expectedSizeValue,
          file: verified.file,
          id,
          manifest: verified.manifest,
          playback,
          taskDirectory: verified.taskDirectory,
        };
        const access = Object.freeze({}) as ActivePlaybackAccess;
        this.#records.set(id, record);
        this.#accesses.set(access, record);
        return Object.freeze({ access, playback });
      } finally {
        this.#pending.delete(id);
      }
    } catch {
      throw denied();
    }
  }

  revoke(access: ActivePlaybackAccess): void {
    if (access === null || typeof access !== "object" || isProxy(access)) {
      return;
    }
    const record = this.#accesses.get(access);
    if (record === undefined) {
      return;
    }
    this.#accesses.delete(access);
    if (this.#records.get(record.id) === record) {
      this.#records.delete(record.id);
    }
    record.active = false;
  }

  urlFor(access: ActivePlaybackAccess): string {
    const record = this.#recordForAccess(access);
    if (record === undefined) {
      throw denied();
    }
    return record.playback.url;
  }

  async respond(request: ProtocolRequest): Promise<Response> {
    if (!isReadMethod(request)) {
      return protocolResponse(405);
    }
    const parsed = parsePlaybackUrl(request.url);
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    try {
      const record = this.#activeRecord(parsed.id!);
      if (
        record === undefined ||
        record.artifact.digest !== parsed.digest ||
        previewMediaExtensions[record.playback.media_type] !== parsed.extension
      ) {
        return protocolResponse(404);
      }
      const prepared = prepareByteRange(
        record.expectedSize,
        record.playback.media_type,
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
        record.artifact,
        record.artifactPath,
        record.expectedSize,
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

  #activeRecord(id: string): PlaybackAccessRecord | undefined {
    const record = this.#records.get(id);
    if (record === undefined || !record.active) {
      return undefined;
    }
    if (this.#now() >= record.expiresAt) {
      this.#records.delete(id);
      record.active = false;
      return undefined;
    }
    return record;
  }

  #recordForAccess(access: ActivePlaybackAccess): PlaybackAccessRecord | undefined {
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
      id = this.#nextPlaybackId();
    } catch {
      throw denied();
    }
    if (
      !playbackIdPattern.test(id) ||
      this.#pending.has(id) ||
      this.#activeRecord(id) !== undefined
    ) {
      throw denied();
    }
    return id;
  }

  async #verify(
    artifact: ArtifactRef,
    artifactPath: RelativeArtifactPath,
    expectedSize: number,
    bodyRange?: { readonly end: number; readonly start: number },
  ): Promise<VerifiedPlayback> {
    await this.#assertRoot();
    const taskPath = join(this.#rootPath, artifact.task_id);
    const taskCanonical = join(this.#rootCanonical, artifact.task_id);
    const taskDirectory = await this.#directory(taskPath, taskCanonical);
    const manifestPath = join(taskPath, "artifacts.json");
    const manifestCanonical = join(taskCanonical, "artifacts.json");
    const manifest = await this.#readManifest(
      manifestPath,
      manifestCanonical,
      artifact,
      artifactPath,
      expectedSize,
    );
    const target = join(taskPath, ...artifactPath.split("/"));
    const targetCanonical = join(taskCanonical, ...artifactPath.split("/"));
    const before = await this.#regularFile(target, MAX_ARTIFACT_BYTES);
    if (
      before.size !== expectedSize ||
      manifest.record.size !== expectedSize ||
      (await this.#filesystem.realpath(target)) !== targetCanonical
    ) {
      throw denied();
    }

    let handle: PlaybackFileHandle | undefined;
    try {
      handle = await this.#filesystem.open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const opened = await this.#openedFile(handle, before, MAX_ARTIFACT_BYTES);
      if (opened.size !== expectedSize) {
        throw denied();
      }
      const verifiedBytes = await verifyArtifactBytes(
        handle,
        expectedSize,
        artifact.digest,
        artifactPath,
        bodyRange,
      );
      const afterOpened = await this.#openedFile(handle, opened, MAX_ARTIFACT_BYTES);
      const afterPath = await this.#regularFile(target, MAX_ARTIFACT_BYTES);
      const afterManifest = await this.#readManifest(
        manifestPath,
        manifestCanonical,
        artifact,
        artifactPath,
        expectedSize,
      );
      if (
        !sameFile(opened, afterOpened) ||
        !sameFile(opened, afterPath) ||
        !sameFile(manifest.file, afterManifest.file) ||
        (await this.#filesystem.realpath(target)) !== targetCanonical ||
        afterManifest.record.size !== expectedSize
      ) {
        throw denied();
      }
      await this.#assertRoot();
      const finalTask = await this.#directory(taskPath, taskCanonical, taskDirectory);
      await handle.close();
      handle = undefined;
      return {
        body: verifiedBytes,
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
    artifact: ArtifactRef,
    artifactPath: RelativeArtifactPath,
    expectedSize: number,
  ): Promise<{ readonly file: FileIdentity; readonly record: ArtifactRecord }> {
    const before = await this.#regularFile(path, MAX_MANIFEST_BYTES);
    if ((await this.#filesystem.realpath(path)) !== canonical) {
      throw denied();
    }
    let handle: PlaybackFileHandle | undefined;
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
      const record = matchingManifestRecord(
        bytes,
        artifact,
        artifactPath,
        expectedSize,
      );
      return { file: opened, record };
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
    if (expected !== undefined && !sameDirectory(expected, identity)) {
      throw denied();
    }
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
    handle: PlaybackFileHandle,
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
    if (!sameFile(expected, identity)) {
      throw denied();
    }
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
    if (!Number.isSafeInteger(value) || value < 0) {
      throw denied();
    }
    this.#lastNow = Math.max(this.#lastNow, value);
    return this.#lastNow;
  }
}

export function createPlaybackAccessRegistry(
  tasksRoot: string,
  dependencies: PlaybackAccessRegistryDependencies = {},
): Promise<PlaybackAccessRegistry> {
  return PlaybackAccessRegistry.create(tasksRoot, dependencies);
}

export function createPlaybackProtocolHandler(dependencies: {
  readonly registry: PlaybackAccessRegistry;
}): ProtocolHandler {
  return (request) => dependencies.registry.respond(request);
}

function matchingManifestRecord(
  bytes: Uint8Array,
  artifact: ArtifactRef,
  artifactPath: RelativeArtifactPath,
  expectedSize: number,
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
  if (value.schema_version !== 1 || !Array.isArray(value.artifacts)) {
    throw denied();
  }
  const records = value.artifacts.map((record) => artifactRecordSchema.parse(record));
  const matches = records.filter((record) => record.path === artifactPath);
  if (matches.length !== 1) {
    throw denied();
  }
  const record = matches[0]!;
  if (
    record.task_id !== artifact.task_id ||
    record.kind !== artifact.kind ||
    record.sha256 !== artifact.digest ||
    record.size !== expectedSize
  ) {
    throw denied();
  }
  return record;
}

function parsePlaybackUrl(value: string): ParsedPlaybackUrl {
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
  if (!value.startsWith(prefix)) {
    return { status: "malformed" };
  }
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) {
    return { status: "malformed" };
  }
  const rawAuthority = value.slice(prefix.length, pathStart);
  const rawPath = value.slice(pathStart);
  if (rawAuthority.length === 0 || rawPath.includes("%")) {
    return { status: "malformed" };
  }
  const rawSegments = rawPath.slice(1).split("/");
  if (rawSegments.length !== 1 || rawSegments[0]?.length === 0) {
    return { status: "malformed" };
  }
  let parsed: URL;
  let segment: string;
  try {
    parsed = new URL(value);
    segment = decodeURIComponent(rawSegments[0]!);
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
    rawAuthority !== parsed.hostname ||
    segment.includes("%") ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.normalize("NFC") !== segment
  ) {
    return { status: "malformed" };
  }
  if (!playbackIdPattern.test(parsed.hostname)) {
    return { status: "not-found" };
  }
  const match = /^([a-f0-9]{64})\.(mp4|mov)$/u.exec(segment);
  if (match?.[1] === undefined) {
    return { status: "not-found" };
  }
  return { digest: match[1], extension: match[2]!, id: parsed.hostname, status: "ok" };
}

function snapshotArtifactRef(value: unknown): ArtifactRef {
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
  const keys = ["digest", "id", "kind", "schema_version", "task_id"] as const;
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some(
      (key) =>
        typeof key !== "string" ||
        !keys.some((expected) => expected === key),
    ) ||
    keys.some((key) => descriptors[key] === undefined || !("value" in descriptors[key]!))
  ) {
    throw denied();
  }
  return artifactRefSchema.parse(
    Object.fromEntries(keys.map((key) => [key, descriptors[key]!.value])),
  );
}

async function readExact(
  handle: PlaybackFileHandle,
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

async function verifyArtifactBytes(
  handle: PlaybackFileHandle,
  size: number,
  expectedDigest: string,
  artifactPath: RelativeArtifactPath,
  bodyRange?: { readonly end: number; readonly start: number },
): Promise<Uint8Array<ArrayBuffer> | null> {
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
  const signature = new Uint8Array(Math.min(12, size));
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
  if (digest.digest("hex") !== expectedDigest || videoTypeFromSignature(signature) !== videoTypeFromPath(artifactPath)) {
    throw denied();
  }
  return body;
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

function fileHandleAdapter(handle: FileHandle): PlaybackFileHandle {
  return {
    close: () => handle.close(),
    read: async (buffer, offset, length, position) => {
      const result = await handle.read(buffer, offset, length, position);
      return { bytesRead: result.bytesRead };
    },
    stat: () => handle.stat(),
  };
}

function defaultPlaybackId(): string {
  return `playback_${randomBytes(16).toString("hex").slice(0, 26)}`;
}

function denied(): Error {
  return new Error("Playback access denied");
}
