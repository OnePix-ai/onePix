import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import {
  link,
  lstat,
  open,
  readdir,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  historyExportGrantSchema,
  historyExportResultSchema,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
} from "@onepix/contracts";
import type { ArtifactRecord, TaskId } from "@onepix/domain";
import {
  MAX_ARTIFACT_BYTES,
  MAX_JSON_BYTES,
  StorageFailure,
  type HistoryStoredBundle,
} from "@onepix/persistence";
import { ZipFile } from "yazl";

export const MAX_HISTORY_EXPORT_BYTES = 2 * 1_024 * 1_024 * 1_024;

const COPY_CHUNK_BYTES = 64 * 1_024;
const MAX_ARCHIVE_ENTRIES = 100_000;
const ZIP_MODE = 0o100600;
const ZIP_MTIME = new Date(1980, 0, 1, 0, 0, 0, 0);
const FINAL_ARTIFACT_CANDIDATES = [
  "video/final.mp4",
  "final/video.mp4",
  "final.mp4",
] as const;
const SENSITIVE_KEY = /(?:api.?key|authorization|credential|external.?task|secret|signed.?url|token)/iu;
const SENSITIVE_QUERY_KEY = /^(?:x-(?:amz|goog)-(?:credential|security-token|signature)|api[_-]?key|access[_-]?token|authorization|credential|security[_-]?token|sig|signature|token)$/iu;
const NATIVE_PATH = /^(?:\/|\\{2}|[a-z]:[\\/])/iu;

export interface HistoryExportRepository {
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
}

interface FileSnapshot {
  readonly ctimeMs: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly size: number;
}

interface VerifiedSource {
  readonly digest: string;
  readonly path: string;
  readonly snapshot: FileSnapshot;
}

interface BufferedEntry {
  readonly bytes: Buffer;
  readonly digest: string;
  readonly name: string;
  readonly size: number;
  readonly source?: undefined;
}

interface StreamedEntry {
  readonly digest: string;
  readonly name: string;
  readonly size: number;
  readonly source: VerifiedSource;
  readonly bytes?: undefined;
}

type ArchiveEntry = BufferedEntry | StreamedEntry;

interface ExistingDestination {
  readonly snapshot: FileSnapshot;
}

interface TemporaryFile {
  readonly handle: FileHandle;
  readonly identity: { readonly dev: number; readonly ino: number };
  readonly path: string;
}

export class HistoryExportService {
  readonly #repository: HistoryExportRepository;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, repository: HistoryExportRepository) {
    if (!isAbsolute(tasksRoot) || resolve(tasksRoot) !== tasksRoot) {
      throw new StorageFailure();
    }
    this.#tasksRoot = tasksRoot;
    this.#repository = repository;
  }

  async export(
    grantValue: HistoryExportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryExportResultV1> {
    let temporary: Omit<TemporaryFile, "handle"> | undefined;
    let published = false;
    try {
      signal.throwIfAborted();
      const grant = historyExportGrantSchema.parse(grantValue);
      const displayName = basename(grant.destination_path);
      const result = historyExportResultSchema.parse({
        display_name: displayName,
        schema_version: 1,
        status: "exported",
      });
      const parent = await canonicalDestinationParent(grant.destination_path);
      const existing = await inspectDestination(grant.destination_path);
      if (existing !== undefined && !grant.replace) throw new StorageFailure();

      const bundle = await this.#repository.load(grant.task_id);
      signal.throwIfAborted();
      if (bundle === undefined || bundle.run.task_id !== grant.task_id) {
        throw new StorageFailure();
      }
      const taskRoot = await canonicalTaskRoot(this.#tasksRoot, grant.task_id);
      const entries = await createArchiveEntries(taskRoot, bundle, signal);
      const created = await createTemporaryFile(parent, displayName);
      temporary = { identity: created.identity, path: created.path };
      await writeArchive(created, entries, signal);
      signal.throwIfAborted();
      await assertOwnedFile(temporary.path, temporary.identity, 1);

      if (existing !== undefined) {
        await assertDestinationUnchanged(grant.destination_path, existing);
        await rename(temporary.path, grant.destination_path);
      } else {
        await publishNoReplace(
          temporary.path,
          grant.destination_path,
          temporary.identity,
        );
      }
      published = true;
      await syncDirectory(parent);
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

async function createArchiveEntries(
  taskRoot: string,
  bundle: HistoryStoredBundle,
  signal: AbortSignal,
): Promise<readonly ArchiveEntry[]> {
  const entries = new Map<string, ArchiveEntry>();
  const addBuffer = (name: string, value: unknown): void => {
    const bytes = encodeStableJson(sanitizeJson(value));
    addEntry(entries, {
      bytes,
      digest: sha256(bytes),
      name,
      size: bytes.byteLength,
    });
  };

  addBuffer("artifacts.json", {
    artifacts: [...bundle.artifacts].sort((left, right) => compareText(left.path, right.path)),
    schema_version: 1,
  });
  if (bundle.metadata !== undefined) addBuffer("metadata.json", bundle.metadata);
  addBuffer("run.json", bundle.run);
  if (bundle.storyboard !== undefined) addBuffer("storyboard.json", bundle.storyboard);

  const finalArtifact = findFinalArtifact(bundle.artifacts);
  if (finalArtifact !== undefined) {
    await addVerifiedSource(entries, taskRoot, finalArtifact.path, "final.mp4", {
      digest: finalArtifact.sha256,
      size: finalArtifact.size,
    }, signal);
  }
  for (const artifact of [...bundle.artifacts]
    .filter(({ path }) => path.startsWith("frames/"))
    .sort((left, right) => compareText(left.path, right.path))) {
    await addVerifiedSource(entries, taskRoot, artifact.path, artifact.path, {
      digest: artifact.sha256,
      size: artifact.size,
    }, signal);
  }

  if (bundle.run.pipeline_id === "legacy-history") {
    if (finalArtifact === undefined && await pathExists(join(taskRoot, "final.mp4"))) {
      await addVerifiedSource(
        entries,
        taskRoot,
        "final.mp4",
        "final.mp4",
        undefined,
        signal,
      );
    }
    const framesRoot = join(taskRoot, "frames");
    if (await pathExists(framesRoot)) {
      const metadata = await lstat(framesRoot);
      if (metadata.isSymbolicLink() || !metadata.isDirectory() ||
        await realpath(framesRoot) !== framesRoot) throw new StorageFailure();
      const frames = await readdir(framesRoot, { withFileTypes: true });
      frames.sort((left, right) => compareText(left.name, right.name));
      for (const frame of frames) {
        signal.throwIfAborted();
        if (!frame.isFile()) throw new StorageFailure();
        const name = `frames/${frame.name}`;
        const existing = entries.get(name.toLocaleLowerCase("en-US"));
        if (existing === undefined) {
          await addVerifiedSource(entries, taskRoot, name, name, undefined, signal);
        } else if (existing.name !== name) {
          throw new StorageFailure();
        }
      }
    }
  }

  const contentEntries = [...entries.values()].sort((left, right) =>
    compareText(left.name, right.name)
  );
  const manifest = {
    created_at: bundle.run.created_at,
    files: contentEntries.map(({ digest, name, size }) => ({
      path: name,
      sha256: digest,
      size,
    })),
    schema_version: 1,
    task_id: bundle.run.task_id,
  };
  addBuffer("onepix-export.json", manifest);
  const archiveEntries = [...entries.values()].sort((left, right) =>
    compareText(left.name, right.name)
  );
  if (archiveEntries.length > MAX_ARCHIVE_ENTRIES) throw new StorageFailure();
  const total = archiveEntries.reduce((sum, entry) => sum + entry.size, 0);
  if (!Number.isSafeInteger(total) || total > MAX_HISTORY_EXPORT_BYTES) {
    throw new StorageFailure();
  }
  return Object.freeze(archiveEntries);
}

async function addVerifiedSource(
  entries: Map<string, ArchiveEntry>,
  taskRoot: string,
  relativePath: string,
  archiveName: string,
  expected: { readonly digest: string; readonly size: number } | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (!isPortableRelativePath(relativePath) || !isPortableRelativePath(archiveName)) {
    throw new StorageFailure();
  }
  const path = join(taskRoot, ...relativePath.split("/"));
  if (!isWithin(taskRoot, path)) throw new StorageFailure();
  const source = await inspectVerifiedSource(path, expected, signal);
  addEntry(entries, {
    digest: source.digest,
    name: archiveName,
    size: source.snapshot.size,
    source,
  });
}

function addEntry(entries: Map<string, ArchiveEntry>, entry: ArchiveEntry): void {
  const key = entry.name.toLocaleLowerCase("en-US");
  if (entries.has(key) || !isPortableRelativePath(entry.name)) {
    throw new StorageFailure();
  }
  entries.set(key, Object.freeze(entry));
}

async function inspectVerifiedSource(
  path: string,
  expected: { readonly digest: string; readonly size: number } | undefined,
  signal: AbortSignal,
): Promise<VerifiedSource> {
  const metadata = await lstat(path);
  const snapshot = snapshotFile(metadata);
  if (snapshot.size > MAX_ARTIFACT_BYTES || await realpath(path) !== path) {
    throw new StorageFailure();
  }
  const digest = await hashFile(path, snapshot, signal);
  if (expected !== undefined &&
    (expected.size !== snapshot.size || expected.digest !== digest)) {
    throw new StorageFailure();
  }
  return Object.freeze({ digest, path, snapshot });
}

async function hashFile(
  path: string,
  expected: FileSnapshot,
  signal: AbortSignal,
): Promise<string> {
  let handle: FileHandle | undefined;
  const hash = createHash("sha256");
  try {
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    assertSnapshot(expected, await handle.stat());
    const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let offset = 0;
    while (offset < expected.size) {
      signal.throwIfAborted();
      const length = Math.min(chunk.byteLength, expected.size - offset);
      const { bytesRead } = await handle.read(chunk, 0, length, offset);
      if (bytesRead !== length) throw new StorageFailure();
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
    assertSnapshot(expected, await handle.stat());
    assertSnapshot(expected, await lstat(path));
    return hash.digest("hex");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function verifiedReadable(source: VerifiedSource, signal: AbortSignal): Readable {
  return Readable.from((async function* () {
    let handle: FileHandle | undefined;
    const hash = createHash("sha256");
    try {
      handle = await open(source.path, constants.O_RDONLY | noFollowFlag());
      assertSnapshot(source.snapshot, await handle.stat());
      let offset = 0;
      while (offset < source.snapshot.size) {
        signal.throwIfAborted();
        const length = Math.min(COPY_CHUNK_BYTES, source.snapshot.size - offset);
        const chunk = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(chunk, 0, length, offset);
        if (bytesRead !== length) throw new StorageFailure();
        hash.update(chunk);
        offset += bytesRead;
        yield chunk;
      }
      assertSnapshot(source.snapshot, await handle.stat());
      assertSnapshot(source.snapshot, await lstat(source.path));
      if (hash.digest("hex") !== source.digest) throw new StorageFailure();
    } finally {
      await handle?.close().catch(() => undefined);
    }
  })());
}

async function writeArchive(
  temporary: TemporaryFile,
  entries: readonly ArchiveEntry[],
  signal: AbortSignal,
): Promise<void> {
  let handle: FileHandle | undefined = temporary.handle;
  try {
    const zip = new ZipFile();
    const outputStream = zip.outputStream as Readable;
    const forwardError = (error: Error): void => {
      outputStream.destroy(error);
    };
    zip.on("error", forwardError);
    const options = {
      compress: false,
      forceDosTimestamp: true,
      mode: ZIP_MODE,
      mtime: ZIP_MTIME,
    } as const;
    for (const entry of entries) {
      signal.throwIfAborted();
      if (entry.bytes !== undefined) {
        zip.addBuffer(entry.bytes, entry.name, options);
      } else {
        const source = verifiedReadable(entry.source, signal);
        source.on("error", forwardError);
        zip.addReadStream(source, entry.name, {
          ...options,
          size: entry.size,
        });
      }
    }
    let position = 0;
    const output = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        void writeAll(handle!, bytes, position).then((written) => {
          position += written;
          callback();
        }, callback);
      },
    });
    const writing = pipeline(outputStream, output, { signal });
    zip.end({ comment: "", forceZip64Format: false });
    await writing;
    await handle.sync();
    const opened = await handle.stat();
    if (opened.dev !== temporary.identity.dev || opened.ino !== temporary.identity.ino) {
      throw new StorageFailure();
    }
    await assertOwnedFile(temporary.path, temporary.identity, 1);
  } finally {
    await handle?.close().catch(() => undefined);
    handle = undefined;
  }
}

async function writeAll(
  handle: FileHandle,
  bytes: Buffer,
  start: number,
): Promise<number> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      start + offset,
    );
    if (bytesWritten === 0) throw new StorageFailure();
    offset += bytesWritten;
  }
  return offset;
}

async function canonicalTaskRoot(tasksRoot: string, taskId: TaskId): Promise<string> {
  const canonicalRoot = await realpath(tasksRoot);
  if (canonicalRoot !== tasksRoot) throw new StorageFailure();
  const taskRoot = join(canonicalRoot, taskId);
  const metadata = await lstat(taskRoot);
  if (metadata.isSymbolicLink() || !metadata.isDirectory() ||
    await realpath(taskRoot) !== taskRoot) throw new StorageFailure();
  return taskRoot;
}

async function canonicalDestinationParent(destination: string): Promise<string> {
  const parent = dirname(destination);
  const metadata = await lstat(parent);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new StorageFailure();
  const canonical = await realpath(parent);
  if (canonical !== parent) throw new StorageFailure();
  return canonical;
}

async function inspectDestination(
  destination: string,
): Promise<ExistingDestination | undefined> {
  try {
    return { snapshot: snapshotFile(await lstat(destination)) };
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
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
        0o600,
      );
      try {
        const metadata = await handle.stat();
        const snapshot = snapshotFile(metadata);
        return {
          handle,
          identity: { dev: snapshot.dev, ino: snapshot.ino },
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

async function publishNoReplace(
  temporary: string,
  destination: string,
  identity: { readonly dev: number; readonly ino: number },
): Promise<void> {
  await link(temporary, destination);
  try {
    await assertOwnedFile(destination, identity, 2);
    await assertOwnedFile(temporary, identity, 2);
    await unlink(temporary);
    await assertOwnedFile(destination, identity, 1);
  } catch (error) {
    await cleanupOwnedFile(destination, identity, 2);
    throw error;
  }
}

async function assertOwnedFile(
  path: string,
  identity: { readonly dev: number; readonly ino: number },
  expectedLinks: number,
): Promise<void> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.dev !== identity.dev ||
    metadata.ino !== identity.ino ||
    metadata.nlink !== expectedLinks ||
    await realpath(path) !== path
  ) throw new StorageFailure();
}

async function cleanupOwnedFile(
  path: string,
  identity: { readonly dev: number; readonly ino: number },
  expectedLinks = 1,
): Promise<void> {
  try {
    await assertOwnedFile(path, identity, expectedLinks);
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
  ) throw new StorageFailure();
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
  ) throw new StorageFailure();
}

function findFinalArtifact(
  artifacts: readonly ArtifactRecord[],
): ArtifactRecord | undefined {
  return FINAL_ARTIFACT_CANDIDATES
    .map((path) => artifacts.find((artifact) => artifact.path === path))
    .find((artifact): artifact is ArtifactRecord => artifact !== undefined);
}

function sanitizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeJson);
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    return shouldRedactString(value) ? "[redacted]" : value;
  }
  if (typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SENSITIVE_KEY.test(key))
    .map(([key, item]) => [key, sanitizeJson(item)]));
}

function shouldRedactString(value: string): boolean {
  if (NATIVE_PATH.test(value)) return true;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.username.length > 0 || url.password.length > 0 ||
      [...url.searchParams.keys()].some((key) => SENSITIVE_QUERY_KEY.test(key));
  } catch {
    return false;
  }
}

function encodeStableJson(value: unknown): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(sortJson(value), null, 2)}\n`, "utf8");
  if (bytes.byteLength > MAX_JSON_BYTES) throw new StorageFailure();
  return bytes;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .sort(([left], [right]) => compareText(left, right))
    .map(([key, item]) => [key, sortJson(item)]));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

function isPortableRelativePath(path: string): boolean {
  return path.length > 0 && !path.startsWith("/") && !path.includes("\\") &&
    !path.includes("\0") && path.split("/").every((segment) =>
      segment.length > 0 && segment !== "." && segment !== ".."
    );
}

function isWithin(root: string, candidate: string): boolean {
  const remainder = relative(root, candidate);
  return remainder === "" || (!remainder.startsWith(`..${sep}`) && remainder !== ".." &&
    !isAbsolute(remainder));
}

function noFollowFlag(): number {
  return process.platform === "win32" || typeof constants.O_NOFOLLOW !== "number"
    ? 0
    : constants.O_NOFOLLOW;
}

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" &&
      typeof Reflect.get(error, "code") === "string"
    ? Reflect.get(error, "code") as string
    : undefined;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
