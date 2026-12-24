import { constants } from "node:fs";
import { lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import {
  parseCheckpoint,
  type CheckpointStore,
  type PipelineCheckpointV1,
} from "@onepix/application";
import { historyJsonValueSchema, type TaskId } from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readAtomicJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicJson,
} from "./atomic-json.js";
import { withCheckpointReadLock, withProcessTaskLock } from "./task-lock.js";

const CHECKPOINT_FILE = "checkpoint.json";

export class FsCheckpointStore implements CheckpointStore {
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async load(taskId: TaskId): Promise<PipelineCheckpointV1 | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withCheckpointReadLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) {
          return undefined;
        }
        const value = await readAtomicJson(
          directory.path,
          CHECKPOINT_FILE,
          parseSafeCheckpoint,
          directory.identity,
        );
        if (value !== undefined && value.task_id !== parsedTaskId) {
          throw new StorageFailure();
        }
        return value;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async save(checkpoint: PipelineCheckpointV1): Promise<void> {
    try {
      const parsed = parseSafeCheckpoint(checkpoint);
      await withProcessTaskLock(this.#tasksRoot, parsed.task_id, async () => {
        const directory = await ensureTaskDirectory(this.#tasksRoot, parsed.task_id);
        await writeAtomicJson(
          directory.path,
          CHECKPOINT_FILE,
          parsed,
          directory.identity,
        );
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async remove(taskId: TaskId): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) {
          return;
        }
        await removeCheckpoint(directory.path, directory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

function parseSafeCheckpoint(value: unknown): PipelineCheckpointV1 {
  const checkpoint = parseCheckpoint(value);
  historyJsonValueSchema.parse(checkpoint);
  return checkpoint;
}

async function removeCheckpoint(
  directory: string,
  expectedDirectory: Parameters<typeof withDirectoryGuard>[2],
): Promise<void> {
  const path = join(directory, CHECKPOINT_FILE);
  let handle: FileHandle | undefined;
  try {
    await withDirectoryGuard(directory, async (guard) => {
      let before: Awaited<ReturnType<typeof lstat>>;
      try {
        await guard.assertStable();
        before = await lstat(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          await guard.assertStable();
          return;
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
        before.dev !== opened.dev ||
        before.ino !== opened.ino ||
        before.dev !== afterOpen.dev ||
        before.ino !== afterOpen.ino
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
    }, expectedDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}
