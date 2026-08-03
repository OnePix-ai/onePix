import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  rename,
  rm,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import {
  resourceRefSchema,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";

import {
  asStorageFailure,
  DirectoryGuard,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readAtomicJson,
  StorageFailure,
  type DirectoryIdentityToken,
  type TaskDirectoryReference,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicJson,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

export const MAX_TASK_RESOURCE_BYTES = 16 * 1_024 * 1_024;
export const TASK_RESOURCE_CHUNK_BYTES = 64 * 1_024;

const MANIFEST_FILE = "task-resources.json";
const RESOURCES_DIRECTORY = "resources";
const RESOURCE_ID = /^res_[a-z0-9]{26}$/u;
const MEDIA_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
]);

interface FileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
  isFile(): boolean;
}

export interface TaskResourceImportHandle {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
  stat(): Promise<FileMetadata>;
}

export interface TaskResourceImportSource {
  readonly assertIdentity: () => Promise<void>;
  readonly displayName: string;
  readonly handle: TaskResourceImportHandle;
  readonly mediaType: string;
}

export interface TaskResourceResolution {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly mediaType: string;
  readonly reference: ResourceRef;
  readonly size: number;
}

interface TaskResourceRecord {
  readonly digest: string;
  readonly display_name: string;
  readonly id: string;
  readonly media_type: string;
  readonly schema_version: 1;
  readonly size: number;
  readonly task_id: TaskId;
}

interface TaskResourceManifest {
  readonly resources: readonly TaskResourceRecord[];
  readonly schema_version: 1;
}

interface ResourceDirectoryReference {
  readonly identity: DirectoryIdentityToken;
  readonly path: string;
}

interface SourceSnapshot {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly size: number;
}

export interface TaskResourceStoreOptions {
  readonly nextResourceId?: () => string;
}

export class TaskResourceStore {
  readonly #nextResourceId: () => string;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, options: TaskResourceStoreOptions = {}) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#nextResourceId = options.nextResourceId ?? (() =>
      `res_${randomBytes(16).toString("hex").slice(0, 26)}`);
  }

  async import(
    taskIdValue: TaskId,
    sourceValue: TaskResourceImportSource,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ResourceRef> {
    try {
      const taskId = validateTaskId(taskIdValue);
      const source = parseSource(sourceValue);
      throwIfAborted(signal);
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        throwIfAborted(signal);
        const taskDirectory = await ensureTaskDirectory(this.#tasksRoot, taskId);
        const resourceDirectory = await ensureResourceDirectory(taskDirectory);
        const manifest = await loadManifest(taskDirectory, taskId);
        return importResource(
          taskDirectory,
          resourceDirectory,
          manifest,
          taskId,
          source,
          signal,
          this.#nextResourceId,
        );
      });
    } catch (error) {
      if (isAbort(error, signal)) {
        throw abortReason(signal);
      }
      throw asStorageFailure(error);
    }
  }

  async resolve(
    referenceValue: ResourceRef,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<TaskResourceResolution> {
    try {
      const reference = resourceRefSchema.parse(referenceValue);
      throwIfAborted(signal);
      return await withProcessTaskLock(
        this.#tasksRoot,
        reference.task_id,
        async () => {
          const taskDirectory = await getExistingTaskDirectory(
            this.#tasksRoot,
            reference.task_id,
          );
          if (taskDirectory === undefined) {
            throw new StorageFailure();
          }
          const manifest = await loadManifest(taskDirectory, reference.task_id);
          const matches = manifest.resources.filter((record) =>
            record.task_id === reference.task_id &&
            record.id === reference.id &&
            record.digest === reference.digest &&
            record.schema_version === reference.schema_version
          );
          if (matches.length !== 1) {
            throw new StorageFailure();
          }
          const record = matches[0]!;
          const directory = await getResourceDirectory(taskDirectory);
          if (directory === undefined) {
            throw new StorageFailure();
          }
          const bytes = await readResource(directory, record, signal);
          return Object.freeze({
            bytes,
            displayName: record.display_name,
            mediaType: record.media_type,
            reference,
            size: record.size,
          });
        },
      );
    } catch (error) {
      if (isAbort(error, signal)) {
        throw abortReason(signal);
      }
      throw asStorageFailure(error);
    }
  }

  async remove(taskIdValue: TaskId): Promise<void> {
    try {
      const taskId = validateTaskId(taskIdValue);
      await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        const taskDirectory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
        if (taskDirectory === undefined) {
          return;
        }
        await withDirectoryGuard(taskDirectory.path, async (guard) => {
          await guard.assertStable(true);
          await rm(join(taskDirectory.path, RESOURCES_DIRECTORY), {
            force: true,
            recursive: true,
          });
          await rm(join(taskDirectory.path, MANIFEST_FILE), { force: true });
          await guard.sync(true);
        }, taskDirectory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

async function importResource(
  taskDirectory: TaskDirectoryReference,
  resourceDirectory: ResourceDirectoryReference,
  manifest: TaskResourceManifest,
  taskId: TaskId,
  source: TaskResourceImportSource,
  signal: AbortSignal,
  nextResourceId: () => string,
): Promise<ResourceRef> {
  await source.assertIdentity();
  const initial = sourceSnapshot(await source.handle.stat());
  const temporaryPath = join(
    resourceDirectory.path,
    `.resource-${randomUUID()}.tmp`,
  );
  let temporary: FileHandle | undefined;
  let temporaryCreated = false;
  let publishedPath: string | undefined;
  try {
    temporary = await open(
      temporaryPath,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        noFollowFlag(),
      0o600,
    );
    temporaryCreated = true;
    const hash = createHash("sha256");
    let position = 0;
    while (position < initial.size) {
      throwIfAborted(signal);
      await assertSourceStable(source, initial);
      const length = Math.min(
        TASK_RESOURCE_CHUNK_BYTES,
        initial.size - position,
      );
      const chunk = Buffer.allocUnsafe(length);
      const { bytesRead } = await source.handle.read(
        chunk,
        0,
        length,
        position,
      );
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) {
        throw new StorageFailure();
      }
      const bytes = chunk.subarray(0, bytesRead);
      await writeAll(temporary, bytes, position);
      hash.update(bytes);
      position += bytesRead;
      await assertSourceStable(source, initial);
    }
    const probe = Buffer.allocUnsafe(1);
    const { bytesRead: probeBytes } = await source.handle.read(
      probe,
      0,
      1,
      initial.size,
    );
    if (probeBytes !== 0 || position !== initial.size) {
      throw new StorageFailure();
    }
    await assertSourceStable(source, initial);
    throwIfAborted(signal);
    await temporary.sync();
    await temporary.close();
    temporary = undefined;

    const digest = hash.digest("hex");
    const existing = manifest.resources.filter((record) =>
      record.digest === digest
    );
    if (existing.length > 1) {
      throw new StorageFailure();
    }
    if (existing.length === 1) {
      await unlink(temporaryPath);
      temporaryCreated = false;
      const record = existing[0]!;
      await readResource(resourceDirectory, record, signal);
      return resourceRefSchema.parse({
        digest: record.digest,
        id: record.id,
        schema_version: 1,
        task_id: record.task_id,
      });
    }

    const id = nextResourceId();
    if (!RESOURCE_ID.test(id)) {
      throw new StorageFailure();
    }
    const targetPath = join(resourceDirectory.path, `${digest}.bin`);
    await withDirectoryGuard(resourceDirectory.path, async (guard) => {
      await guard.assertStable();
      try {
        await lstat(targetPath);
        throw new StorageFailure();
      } catch (error) {
        if (error instanceof StorageFailure || errorCode(error) !== "ENOENT") {
          throw error;
        }
      }
      await rename(temporaryPath, targetPath);
      temporaryCreated = false;
      publishedPath = targetPath;
      await guard.sync();
    }, resourceDirectory.identity);

    const record: TaskResourceRecord = Object.freeze({
      digest,
      display_name: source.displayName,
      id,
      media_type: source.mediaType,
      schema_version: 1,
      size: initial.size,
      task_id: taskId,
    });
    const resources = [...manifest.resources, record].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    );
    await writeAtomicJson(
      taskDirectory.path,
      MANIFEST_FILE,
      { resources, schema_version: 1 },
      taskDirectory.identity,
    );
    publishedPath = undefined;
    return resourceRefSchema.parse({
      digest,
      id,
      schema_version: 1,
      task_id: taskId,
    });
  } catch (error) {
    await temporary?.close().catch(() => undefined);
    if (temporaryCreated) {
      await unlink(temporaryPath).catch(() => undefined);
    }
    if (publishedPath !== undefined) {
      await unlink(publishedPath).catch(() => undefined);
    }
    throw error;
  }
}

function parseSource(value: TaskResourceImportSource): TaskResourceImportSource {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.assertIdentity !== "function" ||
    typeof value.handle?.read !== "function" ||
    typeof value.handle?.stat !== "function" ||
    typeof value.displayName !== "string" ||
    value.displayName.trim().length === 0 ||
    Buffer.byteLength(value.displayName, "utf8") > 255 ||
    value.displayName.includes("/") ||
    value.displayName.includes("\\") ||
    value.displayName.includes("\u0000") ||
    typeof value.mediaType !== "string" ||
    !MEDIA_TYPES.has(value.mediaType)
  ) {
    throw new StorageFailure();
  }
  return value;
}

function sourceSnapshot(metadata: FileMetadata): SourceSnapshot {
  if (
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0 ||
    metadata.size > MAX_TASK_RESOURCE_BYTES
  ) {
    throw new StorageFailure();
  }
  return { dev: metadata.dev, ino: metadata.ino, size: metadata.size };
}

async function assertSourceStable(
  source: TaskResourceImportSource,
  expected: SourceSnapshot,
): Promise<void> {
  await source.assertIdentity();
  const current = sourceSnapshot(await source.handle.stat());
  if (
    current.dev !== expected.dev ||
    current.ino !== expected.ino ||
    current.size !== expected.size
  ) {
    throw new StorageFailure();
  }
}

async function writeAll(
  handle: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<void> {
  let written = 0;
  while (written < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      written,
      bytes.byteLength - written,
      position + written,
    );
    if (result.bytesWritten <= 0) {
      throw new StorageFailure();
    }
    written += result.bytesWritten;
  }
}

async function loadManifest(
  taskDirectory: TaskDirectoryReference,
  taskId: TaskId,
): Promise<TaskResourceManifest> {
  return (
    await readAtomicJson(
      taskDirectory.path,
      MANIFEST_FILE,
      (value) => parseManifest(value, taskId),
      taskDirectory.identity,
    )
  ) ?? { resources: [], schema_version: 1 };
}

function parseManifest(value: unknown, taskId: TaskId): TaskResourceManifest {
  const manifest = exactObject(value, ["resources", "schema_version"]);
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.resources)) {
    throw new StorageFailure();
  }
  const resources = manifest.resources.map((value) => {
    const record = exactObject(value, [
      "digest",
      "display_name",
      "id",
      "media_type",
      "schema_version",
      "size",
      "task_id",
    ]);
    const reference = resourceRefSchema.parse({
      digest: record.digest,
      id: record.id,
      schema_version: record.schema_version,
      task_id: record.task_id,
    });
    if (
      reference.task_id !== taskId ||
      typeof record.display_name !== "string" ||
      record.display_name.trim().length === 0 ||
      Buffer.byteLength(record.display_name, "utf8") > 255 ||
      record.display_name.includes("/") ||
      record.display_name.includes("\\") ||
      typeof record.media_type !== "string" ||
      !MEDIA_TYPES.has(record.media_type) ||
      typeof record.size !== "number" ||
      !Number.isSafeInteger(record.size) ||
      record.size < 0 ||
      record.size > MAX_TASK_RESOURCE_BYTES
    ) {
      throw new StorageFailure();
    }
    return Object.freeze({
      digest: reference.digest,
      display_name: record.display_name,
      id: reference.id,
      media_type: record.media_type,
      schema_version: 1 as const,
      size: record.size,
      task_id: reference.task_id,
    });
  });
  const identities = new Set<string>();
  const digests = new Set<string>();
  for (const record of resources) {
    if (identities.has(record.id) || digests.has(record.digest)) {
      throw new StorageFailure();
    }
    identities.add(record.id);
    digests.add(record.digest);
  }
  return Object.freeze({
    resources: Object.freeze(resources),
    schema_version: 1,
  });
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new StorageFailure();
  }
  const entries = Object.entries(value);
  if (
    entries.length !== keys.length ||
    entries.some(([key]) => !keys.includes(key))
  ) {
    throw new StorageFailure();
  }
  return value as Record<string, unknown>;
}

async function ensureResourceDirectory(
  taskDirectory: TaskDirectoryReference,
): Promise<ResourceDirectoryReference> {
  const path = join(taskDirectory.path, RESOURCES_DIRECTORY);
  return withDirectoryGuard(taskDirectory.path, async (parent) => {
    await parent.assertStable(true);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      throw new StorageFailure();
    }
    try {
      assertDirectChild(taskDirectory, child.identityToken(), RESOURCES_DIRECTORY);
      await child.assertStable();
      await parent.sync(true);
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, taskDirectory.identity);
}

async function getResourceDirectory(
  taskDirectory: TaskDirectoryReference,
): Promise<ResourceDirectoryReference | undefined> {
  const path = join(taskDirectory.path, RESOURCES_DIRECTORY);
  return withDirectoryGuard(taskDirectory.path, async (parent) => {
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      await parent.assertStable();
      return undefined;
    }
    try {
      assertDirectChild(taskDirectory, child.identityToken(), RESOURCES_DIRECTORY);
      await child.assertStable();
      await parent.assertStable();
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, taskDirectory.identity);
}

function assertDirectChild(
  parent: TaskDirectoryReference,
  child: DirectoryIdentityToken,
  name: string,
): void {
  const descendant = relative(parent.identity.realPath, child.realPath);
  if (descendant !== name || isAbsolute(descendant) || descendant.includes(sep)) {
    throw new StorageFailure();
  }
}

async function readResource(
  directory: ResourceDirectoryReference,
  record: TaskResourceRecord,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const path = join(directory.path, `${record.digest}.bin`);
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(directory.path, async (guard) => {
      throwIfAborted(signal);
      const before = await lstat(path);
      if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
        throw new StorageFailure();
      }
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== record.size
      ) {
        throw new StorageFailure();
      }
      const bytes = Buffer.allocUnsafe(record.size);
      const hash = createHash("sha256");
      let position = 0;
      while (position < record.size) {
        throwIfAborted(signal);
        const length = Math.min(TASK_RESOURCE_CHUNK_BYTES, record.size - position);
        const result = await handle.read(bytes, position, length, position);
        if (result.bytesRead <= 0 || result.bytesRead > length) {
          throw new StorageFailure();
        }
        hash.update(bytes.subarray(position, position + result.bytesRead));
        position += result.bytesRead;
      }
      const probe = Buffer.allocUnsafe(1);
      const { bytesRead } = await handle.read(probe, 0, 1, record.size);
      const [after, final] = await Promise.all([lstat(path), handle.stat()]);
      if (
        bytesRead !== 0 ||
        position !== record.size ||
        after.isSymbolicLink() ||
        !after.isFile() ||
        after.nlink !== 1 ||
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        final.dev !== before.dev ||
        final.ino !== before.ino ||
        final.size !== record.size ||
        hash.digest("hex") !== record.digest
      ) {
        throw new StorageFailure();
      }
      await guard.assertStable();
      await handle.close();
      handle = undefined;
      return new Uint8Array(bytes);
    }, directory.identity);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw error;
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw abortReason(signal);
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && (
    error === signal.reason ||
    (error instanceof Error && error.name === "AbortError")
  );
}
