import { constants } from "node:fs";
import { lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import type { TaskId } from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";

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
import { withProcessTaskLock } from "./task-lock.js";

const PROVIDER_SNAPSHOT_FILE = "provider-snapshot.json";

export interface ProviderSnapshotVerifier {
  verify(value: unknown): ProviderConfigSnapshot;
}

export class FsProviderSnapshotStore {
  readonly #tasksRoot: string;
  readonly #verifier: ProviderSnapshotVerifier;

  constructor(tasksRoot: string, verifier: ProviderSnapshotVerifier) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#verifier = verifier;
  }

  async loadForTask(taskId: TaskId): Promise<ProviderConfigSnapshot | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) {
          return undefined;
        }
        return await readAtomicJson(
          directory.path,
          PROVIDER_SNAPSHOT_FILE,
          (value) => this.#verifier.verify(value),
          directory.identity,
        );
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async saveForTask(taskId: TaskId, snapshot: ProviderConfigSnapshot): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const verified = this.#verifier.verify(snapshot);
      await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await ensureTaskDirectory(this.#tasksRoot, parsedTaskId);
        await writeAtomicJson(
          directory.path,
          PROVIDER_SNAPSHOT_FILE,
          verified,
          directory.identity,
        );
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async removeForTask(taskId: TaskId): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) {
          return;
        }
        await removeSnapshot(directory.path, directory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

async function removeSnapshot(
  directory: string,
  expectedDirectory: Parameters<typeof withDirectoryGuard>[2],
): Promise<void> {
  const path = join(directory, PROVIDER_SNAPSHOT_FILE);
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
