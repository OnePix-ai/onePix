import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import {
  link,
  lstat,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve,
  sep,
} from "node:path";

import {
  historyVideoSaveGrantSchema,
  historyVideoSaveResultSchema,
  type HistoryVideoSaveGrantV1,
  type HistoryVideoSaveResultV1,
} from "@onepix/contracts";
import type { ArtifactRecord, TaskId, TaskStatus } from "@onepix/domain";
import {
  MAX_ARTIFACT_BYTES,
  StorageFailure,
  type HistoryStoredBundle,
} from "@onepix/persistence";

const COPY_CHUNK_BYTES = 64 * 1_024;
const FINAL_ARTIFACT_CANDIDATES = [
  "video/final.mp4",
  "final/video.mp4",
  "final.mp4",
] as const;
const TERMINAL_STATUSES = new Set<TaskStatus>([
  "cancelled",
  "completed",
  "failed",
  "interrupted",
]);

interface FileSnapshot {
  readonly ctimeMs: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly size: number;
}

interface ExistingDestination {
  readonly snapshot: FileSnapshot;
}

interface TemporaryFile {
  readonly handle: FileHandle;
  readonly identity: { readonly dev: number; readonly ino: number };
  readonly path: string;
}

export interface HistoryVideoSaveRepository {
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
}

export class HistoryVideoSaveService {
  readonly #repository: HistoryVideoSaveRepository;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, repository: HistoryVideoSaveRepository) {
    if (!isAbsolute(tasksRoot) || resolve(tasksRoot) !== tasksRoot) {
      throw new StorageFailure();
    }
    this.#repository = repository;
    this.#tasksRoot = tasksRoot;
  }

  async save(
    grantValue: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1> {
    let temporary: Omit<TemporaryFile, "handle"> | undefined;
    let published = false;
    try {
      signal.throwIfAborted();
      const grant = historyVideoSaveGrantSchema.parse(grantValue);
      const displayName = basename(grant.destination_path);
      const result = historyVideoSaveResultSchema.parse({
        display_name: displayName,
        schema_version: 1,
        status: "saved",
      });
      const destinationParent = await canonicalDirectory(
        dirname(grant.destination_path),
      );
      const existing = await inspectDestination(grant.destination_path);
      if (existing !== undefined && !grant.replace) throw new StorageFailure();

      const bundle = await this.#repository.load(grant.task_id);
      signal.throwIfAborted();
      if (
        bundle === undefined ||
        bundle.run.task_id !== grant.task_id ||
        !TERMINAL_STATUSES.has(bundle.run.status)
      ) {
        throw new StorageFailure();
      }
      const artifact = finalArtifact(bundle.artifacts, grant.task_id);
      const taskRoot = await canonicalTaskRoot(this.#tasksRoot, grant.task_id);
      const sourcePath = join(taskRoot, ...artifact.path.split("/"));
      if (!isWithin(taskRoot, sourcePath)) throw new StorageFailure();
      const source = await inspectSource(sourcePath, artifact);

      const created = await createTemporaryFile(destinationParent, displayName);
      temporary = { identity: created.identity, path: created.path };
      await copyVerified(sourcePath, source, artifact, created, signal);
      signal.throwIfAborted();

      if (existing === undefined) {
        await publishNoReplace(
          temporary.path,
          grant.destination_path,
          temporary.identity,
          artifact.size,
        );
      } else {
        await assertDestinationUnchanged(grant.destination_path, existing);
        await rename(temporary.path, grant.destination_path);
        await assertOwnedFile(
          grant.destination_path,
          temporary.identity,
          1,
          artifact.size,
        );
      }
      published = true;
      await syncDirectory(destinationParent);
      return result;
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      if (error instanceof StorageFailure) throw error;
      throw new StorageFailure();
    } finally {
      if (!published && temporary !== undefined) {
        await cleanupOwnedFile(temporary.path, temporary.identity);
      }
    }
  }
}

async function canonicalTaskRoot(
  tasksRoot: string,
  taskId: TaskId,
): Promise<string> {
  const canonicalRoot = await canonicalDirectory(tasksRoot);
  if (canonicalRoot !== tasksRoot) throw new StorageFailure();
  const taskRoot = join(canonicalRoot, taskId);
  const canonicalTask = await canonicalDirectory(taskRoot);
  if (canonicalTask !== taskRoot) throw new StorageFailure();
  return canonicalTask;
}

async function canonicalDirectory(path: string): Promise<string> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new StorageFailure();
  }
  const canonical = await realpath(path);
  if (canonical !== path) throw new StorageFailure();
  return canonical;
}

function finalArtifact(
  artifacts: readonly ArtifactRecord[],
  taskId: TaskId,
): ArtifactRecord {
  const artifact = FINAL_ARTIFACT_CANDIDATES
    .map((path) => artifacts.find((candidate) => candidate.path === path))
    .find((candidate): candidate is ArtifactRecord => candidate !== undefined);
  if (
    artifact === undefined ||
    artifact.kind !== "video" ||
    artifact.task_id !== taskId ||
    artifact.size <= 0 ||
    artifact.size > MAX_ARTIFACT_BYTES
  ) {
    throw new StorageFailure();
  }
  return artifact;
}

async function inspectSource(
  path: string,
  artifact: ArtifactRecord,
): Promise<FileSnapshot> {
  const snapshot = snapshotFile(await lstat(path));
  if (
    snapshot.size !== artifact.size ||
    snapshot.size > MAX_ARTIFACT_BYTES ||
    await realpath(path) !== path
  ) {
    throw new StorageFailure();
  }
  return snapshot;
}

async function copyVerified(
  sourcePath: string,
  source: FileSnapshot,
  artifact: ArtifactRecord,
  temporary: TemporaryFile,
  signal: AbortSignal,
): Promise<void> {
  let sourceHandle: FileHandle | undefined;
  let destinationHandle: FileHandle | undefined = temporary.handle;
  const digest = createHash("sha256");
  try {
    sourceHandle = await open(
      sourcePath,
      constants.O_RDONLY | noFollowFlag(),
    );
    assertSnapshot(source, await sourceHandle.stat());
    let offset = 0;
    while (offset < source.size) {
      signal.throwIfAborted();
      const length = Math.min(COPY_CHUNK_BYTES, source.size - offset);
      const chunk = Buffer.allocUnsafe(length);
      const { bytesRead } = await sourceHandle.read(chunk, 0, length, offset);
      if (bytesRead !== length) throw new StorageFailure();
      digest.update(chunk);
      await writeAll(destinationHandle, chunk, offset);
      offset += bytesRead;
    }
    assertSnapshot(source, await sourceHandle.stat());
    assertSnapshot(source, await lstat(sourcePath));
    if (digest.digest("hex") !== artifact.sha256) throw new StorageFailure();
    await destinationHandle.sync();
    const destination = await destinationHandle.stat();
    if (
      destination.dev !== temporary.identity.dev ||
      destination.ino !== temporary.identity.ino ||
      destination.size !== artifact.size
    ) {
      throw new StorageFailure();
    }
    await assertOwnedFile(
      temporary.path,
      temporary.identity,
      1,
      artifact.size,
    );
  } finally {
    await sourceHandle?.close().catch(() => undefined);
    await destinationHandle?.close().catch(() => undefined);
    sourceHandle = undefined;
    destinationHandle = undefined;
  }
}

async function writeAll(
  handle: FileHandle,
  bytes: Buffer,
  start: number,
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      start + offset,
    );
    if (bytesWritten <= 0) throw new StorageFailure();
    offset += bytesWritten;
  }
}

async function createTemporaryFile(
  parent: string,
  displayName: string,
): Promise<TemporaryFile> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const path = join(
      parent,
      `.${displayName}.onepix-${randomBytes(16).toString("hex")}.tmp`,
    );
    try {
      const handle = await open(
        path,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY |
          noFollowFlag(),
        0o600,
      );
      try {
        const metadata = snapshotFile(await handle.stat());
        return {
          handle,
          identity: { dev: metadata.dev, ino: metadata.ino },
          path,
        };
      } catch (error) {
        await handle.close().catch(() => undefined);
        throw error;
      }
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }
  throw new StorageFailure();
}

async function inspectDestination(
  destination: string,
): Promise<ExistingDestination | undefined> {
  try {
    const snapshot = snapshotFile(await lstat(destination));
    if (await realpath(destination) !== destination) throw new StorageFailure();
    return { snapshot };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function assertDestinationUnchanged(
  destination: string,
  expected: ExistingDestination,
): Promise<void> {
  assertSnapshot(expected.snapshot, await lstat(destination));
  if (await realpath(destination) !== destination) throw new StorageFailure();
}

async function publishNoReplace(
  temporary: string,
  destination: string,
  identity: { readonly dev: number; readonly ino: number },
  size: number,
): Promise<void> {
  await link(temporary, destination);
  try {
    await assertOwnedFile(destination, identity, 2, size);
    await assertOwnedFile(temporary, identity, 2, size);
    await unlink(temporary);
    await assertOwnedFile(destination, identity, 1, size);
  } catch (error) {
    await cleanupOwnedFile(destination, identity, 2);
    throw error;
  }
}

async function assertOwnedFile(
  path: string,
  identity: { readonly dev: number; readonly ino: number },
  expectedLinks: number,
  expectedSize: number,
): Promise<void> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.dev !== identity.dev ||
    metadata.ino !== identity.ino ||
    metadata.nlink !== expectedLinks ||
    metadata.size !== expectedSize ||
    await realpath(path) !== path
  ) {
    throw new StorageFailure();
  }
}

async function cleanupOwnedFile(
  path: string,
  identity: { readonly dev: number; readonly ino: number },
  expectedLinks = 1,
): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.dev !== identity.dev ||
      metadata.ino !== identity.ino ||
      metadata.nlink !== expectedLinks ||
      await realpath(path) !== path
    ) {
      return;
    }
    await unlink(path);
  } catch {
    // Cleanup never follows or removes a path whose ownership changed.
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function snapshotFile(metadata: Stats): FileSnapshot {
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0
  ) {
    throw new StorageFailure();
  }
  return Object.freeze({
    ctimeMs: metadata.ctimeMs,
    dev: metadata.dev,
    ino: metadata.ino,
    mtimeMs: metadata.mtimeMs,
    size: metadata.size,
  });
}

function assertSnapshot(expected: FileSnapshot, actual: Stats): void {
  const current = snapshotFile(actual);
  if (
    current.ctimeMs !== expected.ctimeMs ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino ||
    current.mtimeMs !== expected.mtimeMs ||
    current.size !== expected.size
  ) {
    throw new StorageFailure();
  }
}

function isWithin(root: string, path: string): boolean {
  return path.startsWith(`${root}${sep}`);
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object"
    ? Reflect.get(error, "code")
    : undefined;
}
