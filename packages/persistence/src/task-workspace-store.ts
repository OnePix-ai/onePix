import { constants } from "node:fs";
import { lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import {
  isoDateTimeSchema,
  taskWorkspaceRecordSchema,
  type TaskId,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";

import {
  AtomicJsonRetryableDeleteFailure,
  asStorageFailure,
  deleteAtomicJsonIfOwned,
  ensureTaskDirectory,
  ensureTasksRoot,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readAtomicJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicCanonicalJson,
  writeAtomicCanonicalJsonOwned,
  type AtomicJsonOwnership,
  type AtomicJsonDeleteHooks,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

const WORKSPACE_FILE = "workspace.json";

export interface TaskWorkspaceStore {
  create(record: TaskWorkspaceRecordV1): Promise<void>;
  createOwned(record: TaskWorkspaceRecordV1): Promise<TaskWorkspaceCreateOutcome>;
  delete(taskId: TaskId): Promise<boolean>;
  deleteIfOwned(ownership: TaskWorkspaceOwnership): Promise<boolean>;
  load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
  rename(taskId: TaskId, displayTitle: string, at: string): Promise<TaskWorkspaceRecordV1>;
}

export interface TaskWorkspaceOwnership {
  readonly [taskWorkspaceOwnershipBrand]: true;
}

declare const taskWorkspaceOwnershipBrand: unique symbol;
interface TaskWorkspaceOwnershipState {
  readonly artifact: AtomicJsonOwnership;
  readonly taskId: TaskId;
  status: "available" | "consumed" | "in_flight";
}

export type TaskWorkspaceCreateOutcome =
  | {
      readonly ownership: TaskWorkspaceOwnership;
      readonly status: "created";
    }
  | {
      readonly error: Error;
      readonly ownership?: TaskWorkspaceOwnership;
      readonly status: "failed";
    };

export class FsTaskWorkspaceStore implements TaskWorkspaceStore {
  readonly #deleteHooks: AtomicJsonDeleteHooks;
  readonly #ownerships = new WeakMap<object, TaskWorkspaceOwnershipState>();
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, options: { readonly deleteHooks?: AtomicJsonDeleteHooks } = {}) {
    this.#deleteHooks = options.deleteHooks ?? {};
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async create(rawRecord: TaskWorkspaceRecordV1): Promise<void> {
    const outcome = await this.createOwned(rawRecord);
    if (outcome.status === "failed") throw outcome.error;
  }

  async createOwned(
    rawRecord: TaskWorkspaceRecordV1,
  ): Promise<TaskWorkspaceCreateOutcome> {
    let record: TaskWorkspaceRecordV1;
    try {
      record = parseWorkspace(rawRecord);
    } catch (error) {
      return failedCreate(asStorageFailure(error));
    }
    return withProcessTaskLock(this.#tasksRoot, record.task_id, async () => {
      try {
        const root = await ensureTasksRoot(this.#tasksRoot);
        const directory = await ensureTaskDirectory(this.#tasksRoot, record.task_id);
        if (
          await readAtomicJson(
            directory.path,
            WORKSPACE_FILE,
            parseWorkspace,
            directory.identity,
          ) !== undefined
        ) {
          throw new StorageFailure();
        }
        const outcome = await writeAtomicCanonicalJsonOwned(
          directory.path,
          WORKSPACE_FILE,
          record,
          directory.identity,
          root.identity,
        );
        const ownership = outcome.ownership === undefined
          ? undefined
          : this.#freezeOwnership(record.task_id, outcome.ownership);
        return outcome.status === "created"
          ? Object.freeze({ ownership: ownership!, status: "created" as const })
          : failedCreate(outcome.error, ownership);
      } catch (error) {
        return failedCreate(asStorageFailure(error));
      }
    });
  }

  async delete(taskId: TaskId): Promise<boolean> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) return false;
        return removeWorkspace(directory.path, directory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async deleteIfOwned(
    ownership: TaskWorkspaceOwnership,
  ): Promise<boolean> {
    const state = this.#ownerships.get(ownership);
    if (state === undefined || state.status !== "available") {
      throw new StorageFailure();
    }
    state.status = "in_flight";
    try {
      const taskId = validateTaskId(state.taskId);
      const result = await withProcessTaskLock(this.#tasksRoot, taskId, () =>
        deleteAtomicJsonIfOwned(state.artifact, this.#deleteHooks)
      );
      state.status = "consumed";
      return result;
    } catch (error) {
      if (error instanceof AtomicJsonRetryableDeleteFailure) {
        state.status = "available";
        throw new TaskWorkspaceRetryableDeleteError();
      }
      state.status = "consumed";
      throw asStorageFailure(error);
    }
  }

  async load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, () => this.loadSnapshot(parsedTaskId));
    } catch (error) { throw asStorageFailure(error); }
  }

  /** Guarded atomic read for admission that may already hold this task's write queue. Never creates state. */
  async loadSnapshot(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
      if (directory === undefined) return undefined;
      const workspace = await readAtomicJson(directory.path, WORKSPACE_FILE, parseWorkspace, directory.identity);
      if (workspace !== undefined && workspace.task_id !== parsedTaskId) throw new StorageFailure();
      return workspace;
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async rename(
    taskId: TaskId,
    displayTitle: string,
    at: string,
  ): Promise<TaskWorkspaceRecordV1> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const timestamp = isoDateTimeSchema.parse(at);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) throw new StorageFailure();
        const current = await readAtomicJson(
          directory.path,
          WORKSPACE_FILE,
          parseWorkspace,
          directory.identity,
        );
        if (current === undefined || current.task_id !== parsedTaskId) {
          throw new StorageFailure();
        }
        const renamed = parseWorkspace({
          ...current,
          display_title: displayTitle,
          updated_at: timestamp,
        });
        await writeAtomicCanonicalJson(
          directory.path,
          WORKSPACE_FILE,
          renamed,
          directory.identity,
        );
        return renamed;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  #freezeOwnership(
    taskId: TaskId,
    artifact: AtomicJsonOwnership,
  ): TaskWorkspaceOwnership {
    const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
    this.#ownerships.set(ownership, { artifact, status: "available", taskId });
    return ownership;
  }
}

export class TaskWorkspaceRetryableDeleteError extends StorageFailure {
  constructor() {
    super();
    this.name = "StorageFailure";
  }
}

function failedCreate(
  error: Error,
  ownership?: TaskWorkspaceOwnership,
): TaskWorkspaceCreateOutcome {
  return Object.freeze({
    error,
    ...(ownership === undefined ? {} : { ownership }),
    status: "failed" as const,
  });
}

function parseWorkspace(value: unknown): TaskWorkspaceRecordV1 {
  return Object.freeze(taskWorkspaceRecordSchema.parse(value));
}

async function removeWorkspace(
  directory: string,
  expectedDirectory: Parameters<typeof withDirectoryGuard>[2],
): Promise<boolean> {
  const path = join(directory, WORKSPACE_FILE);
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(directory, async (guard) => {
      let before: Awaited<ReturnType<typeof lstat>>;
      try {
        await guard.assertStable();
        before = await lstat(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          await guard.assertStable();
          return false;
        }
        throw error;
      }
      if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
        throw new StorageFailure();
      }
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      const opened = await handle.stat();
      const afterOpen = await lstat(path);
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        afterOpen.isSymbolicLink() ||
        !afterOpen.isFile() ||
        afterOpen.nlink !== 1 ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        afterOpen.dev !== before.dev ||
        afterOpen.ino !== before.ino
      ) {
        throw new StorageFailure();
      }
      await handle.close();
      handle = undefined;
      await guard.assertStable();
      const beforeUnlink = await lstat(path);
      if (
        beforeUnlink.isSymbolicLink() ||
        !beforeUnlink.isFile() ||
        beforeUnlink.nlink !== 1 ||
        beforeUnlink.dev !== before.dev ||
        beforeUnlink.ino !== before.ino
      ) {
        throw new StorageFailure();
      }
      await unlink(path);
      await guard.sync();
      return true;
    }, expectedDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}
