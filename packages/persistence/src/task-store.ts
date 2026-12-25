import { readdir } from "node:fs/promises";

import type { TaskStore } from "@onepix/application";
import {
  configSnapshotSchema,
  historyJsonValueSchema,
  isoDateTimeSchema,
  storyboardSchema,
  taskIdSchema,
  taskMetadataSchema,
  taskRunSchema,
  type Storyboard,
  type StoryboardConfig,
  type TaskId,
  type TaskMetadata,
  type TaskRunV1,
} from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  getExistingTaskDirectory,
  getExistingTasksRoot,
  readAtomicJson,
  readObservedAtomicJson,
  replaceObservedAtomicJson,
  type OriginalJsonObservation,
  StorageFailure,
  type TaskDirectoryReference,
  type TasksRootReference,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicJson,
} from "./atomic-json.js";
import {
  withProcessTaskLock,
  withProcessTaskLocks,
  withRunRecoveryLock,
} from "./task-lock.js";

export class FsTaskStore implements TaskStore {
  readonly #tasksRoot: string;
  readonly #observations = new WeakMap<TaskRunRecoveryObservation, {run: TaskRunV1; original: OriginalJsonObservation}>();

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined> {
    const parsedTaskId = validateTaskId(taskId);
    const metadata = await this.#load(parsedTaskId, "metadata.json", (value) =>
      taskMetadataSchema.parse(value),
    );
    if (metadata !== undefined && metadata.task_id !== parsedTaskId) {
      throw new StorageFailure();
    }
    return metadata;
  }

  async loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined> {
    const parsedTaskId = validateTaskId(taskId);
    return this.#loadRun(parsedTaskId);
  }

  /** Only the two files captured by plan approval may precede this recovery.
   * Quarantined runs, interrupted publications, links and all execution outputs are evidence against it. */
  async isUnstartedApprovedWorkspace(taskId: TaskId): Promise<boolean> {
    const directory = await getExistingTaskDirectory(this.#tasksRoot, validateTaskId(taskId));
    if (!directory) return false;
    return withDirectoryGuard(directory.path, async guard => {
      await guard.assertStable();
      const entries = await readdir(directory.path, {withFileTypes:true});
      await guard.assertStable();
      return entries.length === 2 && entries.every(entry => entry.isFile() &&
        (entry.name === "workspace.json" || entry.name === "provider-snapshot.json"));
    }, directory.identity);
  }

  async observeRunForRecovery(taskId: TaskId): Promise<TaskRunRecoveryObservation | undefined> {
    const id = validateTaskId(taskId);
    const directory = await getExistingTaskDirectory(this.#tasksRoot, id);
    if (!directory) return undefined;
    const original = await readObservedAtomicJson(directory.path, "run.json", value => taskRunSchema.parse(value), directory.identity);
    if (!original) return undefined;
    if (original.value.task_id !== id) throw new StorageFailure();
    const observation = Object.freeze({run: Object.freeze(structuredClone(original.value))}) as TaskRunRecoveryObservation;
    this.#observations.set(observation, {run: structuredClone(original.value), original: original.observation});
    return observation;
  }

  async interruptObservedRun(observation: TaskRunRecoveryObservation, updatedAt: string, admit: () => Promise<void>, assertActive: () => void): Promise<void> {
    try {
      const state = this.#observations.get(observation);
      if (!state || (state.run.status !== "running" && state.run.status !== "pending")) throw new StorageFailure();
      const run = validateRunForWrite({...state.run, status: "interrupted", updated_at: updatedAt});
      await withRunRecoveryLock(this.#tasksRoot, run.task_id, () => replaceObservedAtomicJson(state.original, run, admit, assertActive));
      this.#observations.delete(observation);
    } catch (error) { throw asStorageFailure(error); }
  }

  async loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined> {
    const parsedTaskId = validateTaskId(taskId);
    const storyboard = await this.#load(parsedTaskId, "storyboard.json", (value) =>
      storyboardSchema.parse(value),
    );
    if (
      storyboard !== undefined &&
      storyboard.config.task_id !== null &&
      storyboard.config.task_id !== parsedTaskId
    ) {
      throw new StorageFailure();
    }
    return storyboard;
  }

  async listTaskIds(): Promise<readonly TaskId[]> {
    try {
      const root = await getExistingTasksRoot(this.#tasksRoot);
      if (root === undefined) return Object.freeze([]);
      return await withDirectoryGuard(root.path, async (rootGuard) => {
        await rootGuard.assertStable();
        const entries = await readdir(root.path, { withFileTypes: true });
        await rootGuard.assertStable();
        const taskIds: TaskId[] = [];
        for (const entry of entries) {
          const parsed = taskIdSchema.safeParse(entry.name);
          if (!parsed.success) continue;
          if (entry.isSymbolicLink()) throw new StorageFailure();
          if (entry.isDirectory()) taskIds.push(parsed.data);
        }
        taskIds.sort();
        await rootGuard.assertStable();
        return Object.freeze(taskIds);
      }, root.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async saveMetadata(taskId: TaskId, value: TaskMetadata): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const metadata = taskMetadataSchema.parse(value);
      historyJsonValueSchema.parse(metadata);
      if (metadata.task_id !== parsedTaskId) {
        throw new StorageFailure();
      }
      const directory = await ensureTaskDirectory(this.#tasksRoot, parsedTaskId);
      await writeAtomicJson(directory.path, "metadata.json", metadata, directory.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async saveRun(value: TaskRunV1): Promise<void> {
    try {
      const run = validateRunForWrite(value);
      await withProcessTaskLock(this.#tasksRoot, run.task_id, async () =>
        this.#saveRunUnlocked(run),
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async saveStoryboard(taskId: TaskId, value: Storyboard): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const storyboard = storyboardSchema.parse(value);
      historyJsonValueSchema.parse(storyboard);
      if (storyboard.config.task_id !== null && storyboard.config.task_id !== parsedTaskId) {
        throw new StorageFailure();
      }
      const directory = await ensureTaskDirectory(this.#tasksRoot, parsedTaskId);
      await writeAtomicJson(
        directory.path,
        "storyboard.json",
        storyboard,
        directory.identity,
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async saveConfigSnapshot(taskId: TaskId, value: StoryboardConfig): Promise<void> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const snapshot = configSnapshotSchema.parse({
        config: value,
        schema_version: 1,
        task_id: parsedTaskId,
      });
      historyJsonValueSchema.parse(snapshot);
      if (snapshot.config.task_id !== null && snapshot.config.task_id !== parsedTaskId) {
        throw new StorageFailure();
      }
      const directory = await ensureTaskDirectory(this.#tasksRoot, parsedTaskId);
      await writeAtomicJson(
        directory.path,
        "config.snapshot.json",
        snapshot,
        directory.identity,
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async listInterrupted(): Promise<readonly TaskId[]> {
    try {
      const root = await getExistingTasksRoot(this.#tasksRoot);
      if (root === undefined) {
        return [];
      }
      return await withDirectoryGuard(root.path, async (rootGuard) => {
        await rootGuard.assertStable();
        const entries = await readdir(root.path, { withFileTypes: true });
        await rootGuard.assertStable();
        const taskIds: TaskId[] = [];
        for (const entry of entries) {
          const parsed = taskIdSchema.safeParse(entry.name);
          if (!parsed.success) continue;
          if (entry.isSymbolicLink()) throw new StorageFailure();
          if (entry.isDirectory()) taskIds.push(parsed.data);
        }
        taskIds.sort();
        return await withProcessTaskLocks(this.#tasksRoot, taskIds, async () => {
          await rootGuard.assertStable();
          const interrupted: TaskId[] = [];
          for (const taskId of taskIds) {
            const { run } = await this.#loadDiscoveredRun(taskId, root);
            if (run?.status === "interrupted") interrupted.push(taskId);
          }
          await rootGuard.assertStable();
          return Object.freeze(interrupted);
        });
      }, root.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async markUnfinishedInterrupted(at: string): Promise<readonly TaskId[]> {
    try {
      const timestamp = isoDateTimeSchema.parse(at);
      const root = await getExistingTasksRoot(this.#tasksRoot);
      if (root === undefined) {
        return [];
      }
      return await withDirectoryGuard(root.path, async (rootGuard) => {
        await rootGuard.assertStable();
        const entries = await readdir(root.path, { withFileTypes: true });
        await rootGuard.assertStable();
        const taskIds: TaskId[] = [];
        for (const entry of entries) {
          const parsed = taskIdSchema.safeParse(entry.name);
          if (!parsed.success) {
            continue;
          }
          if (entry.isSymbolicLink()) {
            throw new StorageFailure();
          }
          if (entry.isDirectory()) {
            taskIds.push(parsed.data);
          }
        }
        taskIds.sort();
        return await withProcessTaskLocks(this.#tasksRoot, taskIds, async () => {
          await rootGuard.assertStable();
          const originals: Array<{
            directory: TaskDirectoryReference;
            run: TaskRunV1;
            taskId: TaskId;
          }> = [];
          for (const taskId of taskIds) {
            const { directory, run } = await this.#loadDiscoveredRun(taskId, root);
            if (run !== undefined && (run.status === "pending" || run.status === "running")) {
              originals.push({ directory, run, taskId });
            }
          }

          const plans = originals.map(({ directory, run, taskId }) => ({
            directory,
            interrupted: validateRunForWrite({
              ...run,
              status: "interrupted",
              updated_at: timestamp,
            }),
            original: validateRunForWrite(run),
            taskId,
          }));
          await rootGuard.assertStable();

          const changed: typeof plans = [];
          for (const plan of plans) {
            try {
              await this.#writeRunToDirectory(plan.interrupted, plan.directory);
              changed.push(plan);
            } catch {
              let rollbackFailed = false;
              for (const rollback of [...changed, plan].reverse()) {
                try {
                  await this.#writeRunToDirectory(rollback.original, rollback.directory);
                } catch {
                  rollbackFailed = true;
                }
              }
              if (rollbackFailed) {
                throw new StorageFailure();
              }
              throw new StorageFailure();
            }
          }
          return plans.map(({ taskId }) => taskId);
        });
      }, root.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async #load<T>(
    taskId: TaskId,
    fileName: string,
    parse: (value: unknown) => T,
    expectedRoot?: TasksRootReference,
  ): Promise<T | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const directory = await getExistingTaskDirectory(
        this.#tasksRoot,
        parsedTaskId,
        expectedRoot,
      );
      return directory === undefined
        ? undefined
        : await readAtomicJson(directory.path, fileName, parse, directory.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async #loadRun(
    taskId: TaskId,
  ): Promise<TaskRunV1 | undefined> {
    const run = await this.#load(
      taskId,
      "run.json",
      (value) => taskRunSchema.parse(value),
    );
    if (run !== undefined && run.task_id !== taskId) {
      throw new StorageFailure();
    }
    return run;
  }

  async #loadDiscoveredRun(
    taskId: TaskId,
    expectedRoot: TasksRootReference,
  ): Promise<{ directory: TaskDirectoryReference; run: TaskRunV1 | undefined }> {
    const directory = await getExistingTaskDirectory(
      this.#tasksRoot,
      taskId,
      expectedRoot,
    );
    if (directory === undefined) {
      throw new StorageFailure();
    }
    const run = await readAtomicJson(
      directory.path,
      "run.json",
      (value) => taskRunSchema.parse(value),
      directory.identity,
    );
    if (run !== undefined && run.task_id !== taskId) {
      throw new StorageFailure();
    }
    return { directory, run };
  }

  async #saveRunUnlocked(value: TaskRunV1): Promise<void> {
    const run = validateRunForWrite(value);
    const directory = await ensureTaskDirectory(this.#tasksRoot, run.task_id);
    await this.#writeRunToDirectory(run, directory);
  }

  async #writeRunToDirectory(
    value: TaskRunV1,
    directory: TaskDirectoryReference,
  ): Promise<void> {
    const run = validateRunForWrite(value);
    const previous = await readAtomicJson(directory.path, "run.json", value => taskRunSchema.parse(value), directory.identity);
    if (previous && JSON.stringify(previous.origin) !== JSON.stringify(run.origin)) throw new StorageFailure();
    await writeAtomicJson(directory.path, "run.json", run, directory.identity);
  }
}

declare const taskRunRecoveryBrand: unique symbol;
export interface TaskRunRecoveryObservation {
  readonly [taskRunRecoveryBrand]: true;
  readonly run: TaskRunV1;
}

function validateRunForWrite(value: TaskRunV1): TaskRunV1 {
  const run = taskRunSchema.parse(value);
  historyJsonValueSchema.parse(run);
  return run;
}
