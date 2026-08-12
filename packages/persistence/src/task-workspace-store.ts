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
  asStorageFailure,
  deleteAtomicJsonIfOwned,
  ensureTaskDirectory,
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
  readonly artifact: AtomicJsonOwnership;
  readonly task_id: TaskId;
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
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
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
        );
        const ownership = outcome.ownership === undefined
          ? undefined
          : freezeOwnership(record.task_id, outcome.ownership);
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

  async deleteIfOwned(ownership: TaskWorkspaceOwnership): Promise<boolean> {
    try {
      const taskId = validateTaskId(ownership.task_id);
      if (
        ownership === null ||
        typeof ownership !== "object" ||
        ownership.artifact === null ||
        typeof ownership.artifact !== "object" ||
        ownership.artifact.fileName !== WORKSPACE_FILE ||
        ownership.artifact.directory.realPath !== join(this.#tasksRoot, taskId)
      ) {
        throw new StorageFailure();
      }
      return await withProcessTaskLock(this.#tasksRoot, taskId, () =>
        deleteAtomicJsonIfOwned(ownership.artifact)
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) return undefined;
        const workspace = await readAtomicJson(
          directory.path,
          WORKSPACE_FILE,
          parseWorkspace,
          directory.identity,
        );
        if (workspace !== undefined && workspace.task_id !== parsedTaskId) {
          throw new StorageFailure();
        }
        return workspace;
      });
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
}

function freezeOwnership(
  taskId: TaskId,
  artifact: AtomicJsonOwnership,
): TaskWorkspaceOwnership {
  return Object.freeze({ artifact, task_id: taskId });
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
