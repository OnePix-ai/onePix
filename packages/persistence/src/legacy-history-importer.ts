import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  artifactRecordSchema,
  historyJsonValueSchema,
  storyboardSchema,
  taskIdSchema,
  taskMetadataSchema,
  taskRunSchema,
  type ArtifactRecord,
  type Storyboard,
  type TaskId,
  type TaskMetadata,
  type TaskRunV1,
} from "@onepix/domain";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import {
  asStorageFailure,
  errorCode,
  MAX_JSON_BYTES,
  noFollowFlag,
  StorageFailure,
  validateTasksRoot,
} from "./atomic-json.js";
import { MAX_ARTIFACT_BYTES } from "./artifact-store.js";
import { FsHistoryRepository } from "./history-repository.js";
import { withProcessRootLock, withProcessTaskLock } from "./task-lock.js";

const IMPORT_LOCK_SCOPE = "history-import";
const MAX_DISCOVERED_ENTRIES = 100_000;
const COPY_CHUNK_BYTES = 64 * 1_024;
const ALLOWED_TASK_FILES = new Set([
  "final.mp4",
  "frames",
  "index.json",
  "metadata.json",
  "storyboard.json",
]);

export type LegacyHistoryImportItem =
  | {
      readonly status: "already_imported" | "conflict" | "imported";
      readonly task_id: TaskId;
    }
  | {
      readonly diagnostic_code: "STORAGE_FAILED";
      readonly status: "invalid";
      readonly task_id: TaskId | null;
    };

export interface LegacyHistoryImportResult {
  readonly counts: {
    readonly already_imported: number;
    readonly conflict: number;
    readonly imported: number;
    readonly invalid: number;
    readonly total: number;
  };
  readonly items: readonly LegacyHistoryImportItem[];
  readonly schema_version: 1;
  readonly status: "completed";
}

interface SourceFile {
  readonly maxBytes: number;
  readonly path: string;
  readonly relativePath: string;
}

interface CopiedFile {
  readonly digest: string;
  readonly size: number;
}

interface InspectedTask {
  readonly canonicalDigest: string;
  readonly files: readonly SourceFile[];
  readonly metadata: TaskMetadata;
  readonly storyboard: Storyboard | undefined;
  readonly taskId: TaskId;
}

interface TaskCandidate {
  readonly directory: string;
  readonly taskIdHint: TaskId | null;
}

interface Discovery {
  readonly candidates: readonly TaskCandidate[];
  readonly invalidContainerEntries: number;
}

export class LegacyHistoryImporter {
  readonly #repository: FsHistoryRepository;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#repository = new FsHistoryRepository(this.#tasksRoot);
  }

  async importRoot(
    sourceRoot: string,
    signal: AbortSignal,
  ): Promise<LegacyHistoryImportResult> {
    try {
      signal.throwIfAborted();
      const source = await this.#validateSourceRoot(sourceRoot);
      const result = await withProcessRootLock(
        this.#tasksRoot,
        IMPORT_LOCK_SCOPE,
        async () => this.#importLocked(source, signal),
      );
      if (result.counts.imported > 0) {
        await this.#repository.reconcile(signal);
      }
      return result;
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      throw asStorageFailure(error);
    }
  }

  async #importLocked(
    sourceRoot: string,
    signal: AbortSignal,
  ): Promise<LegacyHistoryImportResult> {
    const discovery = await this.#discover(sourceRoot, signal);
    const items: LegacyHistoryImportItem[] = [];
    for (const candidate of discovery.candidates) {
      signal.throwIfAborted();
      try {
        const task = await this.#inspectTask(sourceRoot, candidate, signal);
        items.push(await withProcessTaskLock(
          this.#tasksRoot,
          task.taskId,
          () => this.#importTask(task, signal),
        ));
      } catch {
        if (signal.aborted) signal.throwIfAborted();
        items.push(invalidItem(candidate.taskIdHint));
      }
    }
    for (let index = 0; index < discovery.invalidContainerEntries; index += 1) {
      items.push(invalidItem(null));
    }
    return completedResult(items);
  }

  async #validateSourceRoot(sourceRoot: string): Promise<string> {
    if (
      typeof sourceRoot !== "string" ||
      sourceRoot.includes("\0") ||
      !isAbsolute(sourceRoot) ||
      resolve(sourceRoot) !== sourceRoot
    ) {
      throw new StorageFailure();
    }
    const before = await lstat(sourceRoot);
    if (before.isSymbolicLink() || !before.isDirectory()) {
      throw new StorageFailure();
    }
    const canonical = await realpath(sourceRoot);
    if (canonical !== sourceRoot) {
      throw new StorageFailure();
    }
    if (isWithin(this.#tasksRoot, canonical) || isWithin(canonical, this.#tasksRoot)) {
      throw new StorageFailure();
    }
    return canonical;
  }

  async #discover(sourceRoot: string, signal: AbortSignal): Promise<Discovery> {
    const entries = await readdir(sourceRoot, { withFileTypes: true });
    if (entries.length > MAX_DISCOVERED_ENTRIES) throw new StorageFailure();
    entries.sort((left, right) => compareText(left.name, right.name));
    if (entries.some(({ name }) => name === "metadata.json")) {
      return {
        candidates: [{ directory: sourceRoot, taskIdHint: null }],
        invalidContainerEntries: 0,
      };
    }

    const candidates: TaskCandidate[] = [];
    let invalidContainerEntries = 0;
    for (const entry of entries) {
      signal.throwIfAborted();
      const path = join(sourceRoot, entry.name);
      if (entry.name === "index.json" && entry.isFile()) {
        try {
          await readGuardedFile(path, MAX_JSON_BYTES, signal);
        } catch {
          if (signal.aborted) signal.throwIfAborted();
          invalidContainerEntries += 1;
        }
        continue;
      }
      const parsedTaskId = taskIdSchema.safeParse(entry.name);
      if (entry.isDirectory() && parsedTaskId.success) {
        try {
          await assertCanonicalDirectory(path, sourceRoot);
          candidates.push({ directory: path, taskIdHint: parsedTaskId.data });
        } catch {
          if (signal.aborted) signal.throwIfAborted();
          invalidContainerEntries += 1;
        }
        continue;
      }
      invalidContainerEntries += 1;
    }
    return { candidates, invalidContainerEntries };
  }

  async #inspectTask(
    sourceRoot: string,
    candidate: TaskCandidate,
    signal: AbortSignal,
  ): Promise<InspectedTask> {
    await assertCanonicalDirectory(candidate.directory, sourceRoot);
    const entries = await readdir(candidate.directory, { withFileTypes: true });
    if (entries.length > MAX_DISCOVERED_ENTRIES) throw new StorageFailure();
    entries.sort((left, right) => compareText(left.name, right.name));
    if (!entries.some(({ name }) => name === "metadata.json")) {
      throw new StorageFailure();
    }
    if (entries.some(({ name }) => !ALLOWED_TASK_FILES.has(name))) {
      throw new StorageFailure();
    }

    const metadataPath = join(candidate.directory, "metadata.json");
    const metadata = taskMetadataSchema.parse(
      parseJson(await readGuardedFile(metadataPath, MAX_JSON_BYTES, signal)),
    );
    if (candidate.taskIdHint !== null && metadata.task_id !== candidate.taskIdHint) {
      throw new StorageFailure();
    }

    const storyboardEntry = entries.find(({ name }) => name === "storyboard.json");
    const storyboard = storyboardEntry === undefined
      ? undefined
      : storyboardSchema.parse(parseJson(await readGuardedFile(
          join(candidate.directory, "storyboard.json"),
          MAX_JSON_BYTES,
          signal,
        )));
    if (
      storyboard?.config.task_id !== null &&
      storyboard?.config.task_id !== undefined &&
      storyboard.config.task_id !== metadata.task_id
    ) {
      throw new StorageFailure();
    }

    const files: SourceFile[] = [{
      maxBytes: MAX_JSON_BYTES,
      path: metadataPath,
      relativePath: "metadata.json",
    }];
    if (storyboardEntry !== undefined) {
      files.push({
        maxBytes: MAX_JSON_BYTES,
        path: join(candidate.directory, "storyboard.json"),
        relativePath: "storyboard.json",
      });
    }
    const indexEntry = entries.find(({ name }) => name === "index.json");
    if (indexEntry !== undefined) {
      await readGuardedFile(
        join(candidate.directory, "index.json"),
        MAX_JSON_BYTES,
        signal,
      );
    }
    const finalEntry = entries.find(({ name }) => name === "final.mp4");
    if (finalEntry !== undefined) {
      await inspectRegularFile(
        join(candidate.directory, "final.mp4"),
        MAX_ARTIFACT_BYTES,
      );
      files.push({
        maxBytes: MAX_ARTIFACT_BYTES,
        path: join(candidate.directory, "final.mp4"),
        relativePath: "final.mp4",
      });
    }
    const framesEntry = entries.find(({ name }) => name === "frames");
    if (framesEntry !== undefined) {
      if (!framesEntry.isDirectory()) throw new StorageFailure();
      const framesDirectory = join(candidate.directory, "frames");
      await assertCanonicalDirectory(framesDirectory, sourceRoot);
      const frames = await readdir(framesDirectory, { withFileTypes: true });
      if (frames.length > MAX_DISCOVERED_ENTRIES) throw new StorageFailure();
      frames.sort((left, right) => compareText(left.name, right.name));
      for (const frame of frames) {
        signal.throwIfAborted();
        if (!frame.isFile()) throw new StorageFailure();
        const path = join(framesDirectory, frame.name);
        await inspectRegularFile(path, MAX_ARTIFACT_BYTES);
        files.push({
          maxBytes: MAX_ARTIFACT_BYTES,
          path,
          relativePath: `frames/${frame.name}`,
        });
      }
    }

    const canonicalDigest = digestCanonical({
      metadata,
      storyboard: storyboard ?? null,
    });
    return { canonicalDigest, files, metadata, storyboard, taskId: metadata.task_id };
  }

  async #importTask(
    task: InspectedTask,
    signal: AbortSignal,
  ): Promise<LegacyHistoryImportItem> {
    const existing = await this.#compareExisting(task, signal);
    if (existing !== "missing") {
      return { status: existing, task_id: task.taskId };
    }

    const staging = await this.#createStaging();
    let published = false;
    try {
      const artifacts: ArtifactRecord[] = [];
      for (const source of task.files) {
        signal.throwIfAborted();
        if (source.relativePath.startsWith("frames/")) {
          await mkdir(join(staging, "frames"), { mode: 0o700, recursive: true });
        }
        const copied = await copyGuardedFile(
          source,
          join(staging, source.relativePath),
          signal,
        );
        if (source.maxBytes === MAX_ARTIFACT_BYTES) {
          artifacts.push(artifactRecordSchema.parse({
            created_at: task.metadata.created_at,
            kind: legacyArtifactKind(source.relativePath),
            path: source.relativePath,
            schema_version: 1,
            sha256: copied.digest,
            size: copied.size,
            task_id: task.taskId,
          }));
        }
      }
      await this.#validateStaging(task, staging, signal);
      await writeNewFile(
        join(staging, "artifacts.json"),
        encodeJson({ artifacts, schema_version: 1 }),
      );
      await writeNewFile(join(staging, "run.json"), encodeJson(deriveRun(task.metadata)));
      await syncDirectory(join(staging, "frames")).catch((error) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
      await syncDirectory(staging);
      signal.throwIfAborted();

      const rechecked = await this.#compareExisting(task, signal);
      if (rechecked !== "missing") {
        return { status: rechecked, task_id: task.taskId };
      }
      try {
        await rename(staging, join(this.#tasksRoot, task.taskId));
        published = true;
      } catch (error) {
        if (!new Set(["EEXIST", "ENOTEMPTY"]).has(errorCode(error) ?? "")) {
          throw error;
        }
        const raced = await this.#compareExisting(task, signal);
        if (raced === "missing") throw new StorageFailure();
        return { status: raced, task_id: task.taskId };
      }
      await syncDirectory(this.#tasksRoot);
      return { status: "imported", task_id: task.taskId };
    } finally {
      if (!published) {
        await rm(staging, { force: true, recursive: true }).catch(() => undefined);
      }
    }
  }

  async #compareExisting(
    source: InspectedTask,
    signal: AbortSignal,
  ): Promise<"already_imported" | "conflict" | "missing"> {
    const target = join(this.#tasksRoot, source.taskId);
    let metadata: Stats;
    try {
      metadata = await lstat(target);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return "missing";
      throw error;
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) return "conflict";
    try {
      const existingMetadata = taskMetadataSchema.parse(parseJson(
        await readGuardedFile(join(target, "metadata.json"), MAX_JSON_BYTES, signal),
      ));
      const storyboardPath = join(target, "storyboard.json");
      let existingStoryboard: Storyboard | undefined;
      try {
        existingStoryboard = storyboardSchema.parse(parseJson(
          await readGuardedFile(storyboardPath, MAX_JSON_BYTES, signal),
        ));
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      const digest = digestCanonical({
        metadata: existingMetadata,
        storyboard: existingStoryboard ?? null,
      });
      return digest === source.canonicalDigest ? "already_imported" : "conflict";
    } catch {
      if (signal.aborted) signal.throwIfAborted();
      return "conflict";
    }
  }

  async #validateStaging(
    source: InspectedTask,
    staging: string,
    signal: AbortSignal,
  ): Promise<void> {
    const metadata = taskMetadataSchema.parse(parseJson(
      await readGuardedFile(join(staging, "metadata.json"), MAX_JSON_BYTES, signal),
    ));
    let storyboard: Storyboard | undefined;
    if (source.storyboard !== undefined) {
      storyboard = storyboardSchema.parse(parseJson(
        await readGuardedFile(join(staging, "storyboard.json"), MAX_JSON_BYTES, signal),
      ));
    }
    if (
      metadata.task_id !== source.taskId ||
      (storyboard?.config.task_id !== null &&
        storyboard?.config.task_id !== undefined &&
        storyboard.config.task_id !== source.taskId) ||
      digestCanonical({ metadata, storyboard: storyboard ?? null }) !==
        source.canonicalDigest
    ) {
      throw new StorageFailure();
    }
  }

  async #createStaging(): Promise<string> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const path = join(this.#tasksRoot, `.import-${randomBytes(16).toString("hex")}`);
      try {
        await mkdir(path, { mode: 0o700 });
        return path;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    throw new StorageFailure();
  }
}

async function assertCanonicalDirectory(path: string, root: string): Promise<void> {
  if (!isWithin(root, path)) throw new StorageFailure();
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new StorageFailure();
  }
  if (await realpath(path) !== path) throw new StorageFailure();
}

async function inspectRegularFile(path: string, maxBytes: number): Promise<Stats> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0 ||
    metadata.size > maxBytes ||
    await realpath(path) !== path
  ) {
    throw new StorageFailure();
  }
  return metadata;
}

async function readGuardedFile(
  path: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted();
  const before = await inspectRegularFile(path, maxBytes);
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    const opened = await handle.stat();
    assertSameFile(before, opened, maxBytes);
    const bytes = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < bytes.byteLength) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        Math.min(COPY_CHUNK_BYTES, bytes.byteLength - offset),
        offset,
      );
      if (bytesRead === 0) throw new StorageFailure();
      offset += bytesRead;
    }
    const probe = Buffer.allocUnsafe(1);
    if ((await handle.read(probe, 0, 1, opened.size)).bytesRead !== 0) {
      throw new StorageFailure();
    }
    assertSameFile(before, await handle.stat(), maxBytes);
    assertSameFile(before, await lstat(path), maxBytes);
    if (await realpath(path) !== path) throw new StorageFailure();
    return bytes;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function copyGuardedFile(
  source: SourceFile,
  target: string,
  signal: AbortSignal,
): Promise<CopiedFile> {
  const before = await inspectRegularFile(source.path, source.maxBytes);
  let input: FileHandle | undefined;
  let output: FileHandle | undefined;
  const sourceHash = createHash("sha256");
  try {
    input = await open(source.path, constants.O_RDONLY | noFollowFlag());
    assertSameFile(before, await input.stat(), source.maxBytes);
    output = await open(
      target,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
      0o600,
    );
    const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let offset = 0;
    while (offset < before.size) {
      signal.throwIfAborted();
      const length = Math.min(chunk.byteLength, before.size - offset);
      const { bytesRead } = await input.read(chunk, 0, length, offset);
      if (bytesRead !== length) throw new StorageFailure();
      sourceHash.update(chunk.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        const result = await output.write(
          chunk,
          written,
          bytesRead - written,
          offset + written,
        );
        if (result.bytesWritten === 0) throw new StorageFailure();
        written += result.bytesWritten;
      }
      offset += bytesRead;
    }
    assertSameFile(before, await input.stat(), source.maxBytes);
    assertSameFile(before, await lstat(source.path), source.maxBytes);
    if (await realpath(source.path) !== source.path) throw new StorageFailure();
    await output.sync();
    await output.close();
    output = undefined;
    const digest = sourceHash.digest("hex");
    if (digest !== await hashGuardedFile(
      target,
      source.maxBytes,
      signal,
    )) throw new StorageFailure();
    return { digest, size: before.size };
  } finally {
    await input?.close().catch(() => undefined);
    await output?.close().catch(() => undefined);
  }
}

function legacyArtifactKind(path: string): string {
  const lower = path.toLocaleLowerCase("en-US");
  if (/\.(?:jpe?g|png|webp)$/u.test(lower)) return "image";
  if (/\.(?:mp4|mov|webm)$/u.test(lower)) return "video";
  if (/\.(?:mp3|wav|m4a)$/u.test(lower)) return "audio";
  return "legacy-media";
}

async function hashGuardedFile(
  path: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const before = await inspectRegularFile(path, maxBytes);
  let handle: FileHandle | undefined;
  const hash = createHash("sha256");
  try {
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    assertSameFile(before, await handle.stat(), maxBytes);
    const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let offset = 0;
    while (offset < before.size) {
      signal.throwIfAborted();
      const length = Math.min(chunk.byteLength, before.size - offset);
      const { bytesRead } = await handle.read(chunk, 0, length, offset);
      if (bytesRead !== length) throw new StorageFailure();
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
    assertSameFile(before, await handle.stat(), maxBytes);
    assertSameFile(before, await lstat(path), maxBytes);
    return hash.digest("hex");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function writeNewFile(path: string, bytes: Buffer): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
      0o600,
    );
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(
        bytes,
        offset,
        bytes.byteLength - offset,
        offset,
      );
      if (bytesWritten === 0) throw new StorageFailure();
      offset += bytesWritten;
    }
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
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

function parseJson(bytes: Buffer): unknown {
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return parseWithoutDuplicateKeys(decoded, false);
}

function deriveRun(metadata: TaskMetadata): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: metadata.created_at,
    pipeline_id: "legacy-history",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status: metadata.status,
    task_id: metadata.task_id,
    updated_at: metadata.completed_at ?? metadata.created_at,
  });
}

function encodeJson(value: unknown): Buffer {
  historyJsonValueSchema.parse(value);
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  if (bytes.byteLength > MAX_JSON_BYTES) throw new StorageFailure();
  return bytes;
}

function digestCanonical(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(sortJson(value))).digest("hex");
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) =>
    compareText(left, right)
  ).map(([key, item]) => [key, sortJson(item)]));
}

function assertSameFile(before: Stats, after: Stats, maxBytes: number): void {
  if (
    !after.isFile() ||
    after.nlink !== 1 ||
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    after.size > maxBytes
  ) {
    throw new StorageFailure();
  }
}

function completedResult(
  items: readonly LegacyHistoryImportItem[],
): LegacyHistoryImportResult {
  const counts = {
    already_imported: 0,
    conflict: 0,
    imported: 0,
    invalid: 0,
    total: items.length,
  };
  for (const item of items) counts[item.status] += 1;
  return Object.freeze({
    counts: Object.freeze(counts),
    items: Object.freeze([...items]),
    schema_version: 1,
    status: "completed",
  });
}

function invalidItem(taskId: TaskId | null): LegacyHistoryImportItem {
  return Object.freeze({
    diagnostic_code: "STORAGE_FAILED",
    status: "invalid",
    task_id: taskId,
  });
}

function isWithin(root: string, candidate: string): boolean {
  const remainder = relative(root, candidate);
  return remainder === "" || (!remainder.startsWith(`..${sep}`) && remainder !== ".." &&
    !isAbsolute(remainder));
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
