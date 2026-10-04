import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { join } from "node:path";

import {
  taskIdSchema,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";

import {
  asStorageFailure,
  errorCode,
  StorageFailure,
  validateTasksRoot,
} from "./atomic-json.js";
import { FsHistoryRepository } from "./history-repository.js";
import { LegacyHistoryReader } from "./legacy-history.js";
import { FsTaskIndex } from "./task-index.js";
import { withProcessRootLock, withProcessTaskLock } from "./task-lock.js";
import { FsTaskStore } from "./task-store.js";

const DELETE_LOCK_SCOPE = "history-delete";
const MAX_TRASH_ENTRIES = 100_000;
const TERMINAL_STATUSES = new Set([
  "cancelled",
  "completed",
  "failed",
  "interrupted",
]);

export interface HistoryDeletionIndex {
  removeFromIndex(taskId: TaskId): Promise<void>;
}

export interface HistoryDeletionFileSystem {
  lstat(path: string): Promise<Stats>;
  mkdir(path: string, options: { readonly mode: number }): Promise<unknown>;
  readdir(path: string, options: { readonly withFileTypes: true }): Promise<Dirent[]>;
  realpath(path: string): Promise<string>;
  removeTree(path: string): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
}

export interface HistoryDeletionOptions {
  readonly cleanup?: HistoryDeletionRepositoryCleanup;
  readonly filesystem?: Partial<HistoryDeletionFileSystem>;
  readonly index?: HistoryDeletionIndex;
  readonly nextTrashId?: () => string;
}

export interface HistoryDeletionRepositoryCleanup {
  deleteResourceUsage(taskId: TaskId): Promise<unknown>;
  deleteWorkspace(taskId: TaskId): Promise<unknown>;
}

export interface HistoryTrashCleanupResult {
  readonly removed: number;
  readonly schema_version: 1;
}

export interface HistoryDeletedResult {
  readonly persistence_warning?: true;
  readonly schema_version: 1;
  readonly status: "deleted";
  readonly task_id: TaskId;
}

const nodeFileSystem: HistoryDeletionFileSystem = {
  lstat,
  mkdir: (path, options) => mkdir(path, options),
  readdir: (path, options) => readdir(path, options),
  realpath,
  removeTree: (path) => rm(path, { force: true, recursive: true }),
  rename,
};

export class FsHistoryDeletion {
  readonly #cleanup: HistoryDeletionRepositoryCleanup | undefined;
  readonly #deleted = new Set<TaskId>();
  readonly #deletionWarnings = new Set<TaskId>();
  readonly #filesystem: HistoryDeletionFileSystem;
  readonly #index: HistoryDeletionIndex;
  readonly #legacy: LegacyHistoryReader;
  readonly #nextTrashId: () => string;
  readonly #taskIndex: FsTaskIndex;
  readonly #taskStore: FsTaskStore;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, options: HistoryDeletionOptions = {}) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#cleanup = options.cleanup;
    this.#filesystem = { ...nodeFileSystem, ...options.filesystem };
    this.#index = options.index ?? new FsHistoryRepository(this.#tasksRoot);
    this.#nextTrashId = options.nextTrashId ?? (() => randomBytes(16).toString("hex"));
    this.#taskStore = new FsTaskStore(this.#tasksRoot);
    this.#taskIndex = new FsTaskIndex(this.#tasksRoot);
    this.#legacy = new LegacyHistoryReader(this.#tasksRoot);
  }

  async delete(taskIdValue: TaskId, signal: AbortSignal): Promise<HistoryDeletedResult> {
    try {
      const taskId = taskIdSchema.parse(taskIdValue);
      signal.throwIfAborted();
      if (this.#deleted.has(taskId)) {
        return deletedResult(taskId, this.#deletionWarnings.has(taskId));
      }
      let committedTrash: string | undefined;
      await withProcessRootLock(this.#tasksRoot, DELETE_LOCK_SCOPE, () =>
        withProcessTaskLock(this.#tasksRoot, taskId, async () => {
          if (this.#deleted.has(taskId)) return;
          signal.throwIfAborted();
          const run = await this.#loadCurrentRun(taskId);
          if (run === undefined || !TERMINAL_STATUSES.has(run.status)) {
            throw new StorageFailure();
          }
          const taskRoot = await this.#canonicalTaskRoot(taskId);
          const trashRoot = await this.#ensureTrashRoot();
          const trashId = this.#nextTrashId();
          if (!/^[a-z0-9_-]{1,128}$/u.test(trashId)) throw new StorageFailure();
          const trashPath = join(trashRoot, `${taskId}-${trashId}`);
          await assertMissing(this.#filesystem, trashPath);
          signal.throwIfAborted();
          await this.#filesystem.rename(taskRoot, trashPath);
          let committed = false;
          try {
            signal.throwIfAborted();
            await this.#index.removeFromIndex(taskId);
            committed = true;
            committedTrash = trashPath;
            this.#deleted.add(taskId);
          } finally {
            if (!committed) {
              try {
                await assertMissing(this.#filesystem, taskRoot);
                await this.#filesystem.rename(trashPath, taskRoot);
              } catch {
                throw new StorageFailure();
              }
            }
          }
        })
      );
      if (committedTrash !== undefined) {
        const cleanupWarning = await this.#cleanupRepositoryRecords(taskId);
        if (cleanupWarning) this.#deletionWarnings.add(taskId);
        await this.#filesystem.removeTree(committedTrash).catch(() => undefined);
      }
      return deletedResult(taskId, this.#deletionWarnings.has(taskId));
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      throw asStorageFailure(error);
    }
  }

  async #cleanupRepositoryRecords(taskId: TaskId): Promise<boolean> {
    if (this.#cleanup === undefined) return false;
    let warning = false;
    try {
      await this.#cleanup.deleteWorkspace(taskId);
    } catch {
      warning = true;
    }
    try {
      await this.#cleanup.deleteResourceUsage(taskId);
    } catch {
      warning = true;
    }
    return warning;
  }

  async cleanupTrash(signal: AbortSignal): Promise<HistoryTrashCleanupResult> {
    try {
      return await withProcessRootLock(
        this.#tasksRoot,
        DELETE_LOCK_SCOPE,
        async () => {
          const trashRoot = await this.#ensureTrashRoot();
          const entries = await this.#filesystem.readdir(trashRoot, {
            withFileTypes: true,
          });
          if (entries.length > MAX_TRASH_ENTRIES) throw new StorageFailure();
          entries.sort((left, right) => compareText(left.name, right.name));
          let removed = 0;
          for (const entry of entries) {
            signal.throwIfAborted();
            try {
              await this.#filesystem.removeTree(join(trashRoot, entry.name));
              removed += 1;
            } catch {
              if (signal.aborted) signal.throwIfAborted();
            }
          }
          return { removed, schema_version: 1 };
        },
      );
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      throw asStorageFailure(error);
    }
  }

  async #loadCurrentRun(taskId: TaskId): Promise<TaskRunV1 | undefined> {
    const stored = await this.#taskStore.loadRun(taskId);
    const run = stored ?? (await this.#taskIndex.list()).find(
      (candidate) => candidate.task_id === taskId,
    );
    if (run?.pipeline_id === "legacy-history" && stored === undefined) {
      const metadata = await this.#legacy.loadMetadata(taskId);
      if (metadata === undefined || metadata.status !== run.status) {
        throw new StorageFailure();
      }
    }
    return run;
  }

  async #canonicalTaskRoot(taskId: TaskId): Promise<string> {
    const path = join(this.#tasksRoot, taskId);
    const metadata = await this.#filesystem.lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new StorageFailure();
    }
    if (await this.#filesystem.realpath(path) !== path) throw new StorageFailure();
    return path;
  }

  async #ensureTrashRoot(): Promise<string> {
    const path = join(this.#tasksRoot, ".trash");
    try {
      await this.#filesystem.mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    const metadata = await this.#filesystem.lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new StorageFailure();
    }
    if (await this.#filesystem.realpath(path) !== path) throw new StorageFailure();
    return path;
  }
}

async function assertMissing(
  filesystem: HistoryDeletionFileSystem,
  path: string,
): Promise<void> {
  try {
    await filesystem.lstat(path);
    throw new StorageFailure();
  } catch (error) {
    if (error instanceof StorageFailure || errorCode(error) !== "ENOENT") throw error;
  }
}

function deletedResult(taskId: TaskId, warning = false): HistoryDeletedResult {
  return Object.freeze({
    ...(warning ? { persistence_warning: true as const } : {}),
    schema_version: 1,
    status: "deleted",
    task_id: taskId,
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
