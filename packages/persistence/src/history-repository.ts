import { opendir } from "node:fs/promises";

import {
  historyJsonValueSchema,
  taskIdSchema,
  taskRunSchema,
  type ArtifactRecord,
  type Storyboard,
  type TaskEventRecordV1,
  type TaskId,
  type TaskMetadata,
  type TaskRunV1,
} from "@onepix/domain";

import {
  asStorageFailure,
  getExistingTasksRoot,
  readAtomicRootIndexJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicRootIndexJson,
} from "./atomic-json.js";
import { FsArtifactStore } from "./artifact-store.js";
import { FsEventStore } from "./event-store.js";
import { LegacyHistoryReader } from "./legacy-history.js";
import { FsTaskIndex } from "./task-index.js";
import { withProcessRootLock } from "./task-lock.js";
import { FsTaskStore } from "./task-store.js";

const INDEX_VERSION = "1.0" as const;
const MAX_DISCOVERED_ENTRIES = 100_000;
const ROOT_LOCK_SCOPE = "history-index";

export interface HistoryDirectoryEntry {
  readonly kind: "directory" | "other" | "symlink";
  readonly name: string;
}

export interface HistoryDirectoryPort {
  entries(root: string): AsyncIterable<HistoryDirectoryEntry>;
}

export interface HistoryRepositoryOptions {
  readonly directory?: HistoryDirectoryPort;
}

export interface HistoryReconcileResult {
  readonly indexed: number;
  readonly legacy_derived: number;
  readonly repaired_index: boolean;
  readonly schema_version: 1;
  readonly skipped_invalid: number;
}

export interface HistoryStoredBundle {
  readonly artifacts: readonly ArtifactRecord[];
  readonly events: readonly TaskEventRecordV1[];
  readonly metadata: TaskMetadata | undefined;
  readonly run: TaskRunV1;
  readonly storyboard: Storyboard | undefined;
}

interface TaskIndexFile {
  readonly tasks: readonly TaskRunV1[];
  readonly version: typeof INDEX_VERSION;
}

const nodeDirectoryPort: HistoryDirectoryPort = {
  async *entries(root) {
    const directory = await opendir(root);
    for await (const entry of directory) {
      yield {
        kind: entry.isSymbolicLink()
          ? "symlink"
          : entry.isDirectory()
          ? "directory"
          : "other",
        name: entry.name,
      };
    }
  },
};

export class FsHistoryRepository {
  readonly #artifacts: FsArtifactStore;
  readonly #directory: HistoryDirectoryPort;
  readonly #events: FsEventStore;
  readonly #index: FsTaskIndex;
  readonly #legacy: LegacyHistoryReader;
  readonly #store: FsTaskStore;
  readonly #tasksRoot: string;
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(tasksRoot: string, options: HistoryRepositoryOptions = {}) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#directory = options.directory ?? nodeDirectoryPort;
    this.#index = new FsTaskIndex(this.#tasksRoot);
    this.#store = new FsTaskStore(this.#tasksRoot);
    this.#legacy = new LegacyHistoryReader(this.#tasksRoot);
    this.#artifacts = new FsArtifactStore(this.#tasksRoot, {
      now: () => new Date(0),
    });
    this.#events = new FsEventStore(this.#tasksRoot);
  }

  async reconcile(signal: AbortSignal): Promise<HistoryReconcileResult> {
    return this.#enqueue(() =>
      withProcessRootLock(this.#tasksRoot, ROOT_LOCK_SCOPE, async () => {
        try {
          signal.throwIfAborted();
          const root = await getExistingTasksRoot(this.#tasksRoot);
          if (root === undefined) {
            return {
              indexed: 0,
              legacy_derived: 0,
              repaired_index: false,
              schema_version: 1,
              skipped_invalid: 0,
            };
          }

          const discovered: TaskRunV1[] = [];
          const taskIds = new Set<TaskId>();
          let entryCount = 0;
          let legacyDerived = 0;
          let skippedInvalid = 0;

          await withDirectoryGuard(root.path, async (rootGuard) => {
            await rootGuard.assertStable();
            for await (const entry of this.#directory.entries(root.path)) {
              signal.throwIfAborted();
              entryCount += 1;
              if (entryCount > MAX_DISCOVERED_ENTRIES) {
                throw new StorageFailure();
              }
              const taskIdResult = taskIdSchema.safeParse(entry.name);
              if (!taskIdResult.success) {
                continue;
              }
              const taskId = taskIdResult.data;
              if (
                entry.kind !== "directory" ||
                taskIds.has(taskId)
              ) {
                skippedInvalid += 1;
                continue;
              }
              taskIds.add(taskId);
              try {
                const current = await this.#store.loadRun(taskId);
                if (current !== undefined) {
                  discovered.push(current);
                  continue;
                }
                const legacy = await this.#legacy.loadBundle(taskId);
                if (legacy === undefined) {
                  skippedInvalid += 1;
                  continue;
                }
                discovered.push(deriveLegacyRun(legacy.metadata));
                legacyDerived += 1;
              } catch {
                if (signal.aborted) {
                  signal.throwIfAborted();
                }
                skippedInvalid += 1;
              }
            }
            await rootGuard.assertStable();
          }, root.identity);

          discovered.sort(compareRuns);
          const canonical: TaskIndexFile = {
            tasks: Object.freeze(discovered),
            version: INDEX_VERSION,
          };
          let persisted: TaskIndexFile | undefined;
          let corruptIndex = false;
          try {
            persisted = await readAtomicRootIndexJson(
              root.path,
              parseTaskIndex,
              root.identity,
            );
          } catch {
            corruptIndex = true;
          }
          const repairedIndex =
            corruptIndex ||
            (persisted === undefined
              ? discovered.length > 0
              : JSON.stringify(persisted) !== JSON.stringify(canonical));
          if (repairedIndex) {
            await writeAtomicRootIndexJson(root.path, canonical, root.identity);
          }
          return {
            indexed: discovered.length,
            legacy_derived: legacyDerived,
            repaired_index: repairedIndex,
            schema_version: 1,
            skipped_invalid: skippedInvalid,
          };
        } catch (error) {
          if (signal.aborted) {
            signal.throwIfAborted();
          }
          throw asStorageFailure(error);
        }
      })
    );
  }

  async listRuns(): Promise<readonly TaskRunV1[]> {
    return this.#index.list();
  }

  async load(taskId: TaskId): Promise<HistoryStoredBundle | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const storedRun = await this.#store.loadRun(parsedTaskId);
      const run = storedRun ?? (await this.#index.list()).find(
        ({ task_id }) => task_id === parsedTaskId,
      );
      if (run === undefined) {
        return undefined;
      }

      let metadata: TaskMetadata | undefined;
      let storyboard: Storyboard | undefined;
      if (run.pipeline_id === "legacy-history") {
        const legacy = await this.#legacy.loadBundle(parsedTaskId);
        metadata = legacy?.metadata;
        storyboard = legacy?.storyboard;
      } else {
        [metadata, storyboard] = await Promise.all([
          this.#store.loadMetadata(parsedTaskId),
          this.#store.loadStoryboard(parsedTaskId),
        ]);
      }
      const [artifacts, events] = await Promise.all([
        this.#artifacts.list(parsedTaskId),
        this.#events.read(parsedTaskId),
      ]);
      return Object.freeze({
        artifacts: Object.freeze([...artifacts]),
        events: Object.freeze([...events]),
        metadata,
        run,
        storyboard,
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async putDerivedRun(run: TaskRunV1): Promise<void> {
    try {
      const parsed = parseRun(run);
      return await this.#enqueue(() =>
        withProcessRootLock(this.#tasksRoot, ROOT_LOCK_SCOPE, () =>
          this.#index.put(parsed)
        )
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async removeFromIndex(taskId: TaskId): Promise<void> {
    try {
      const parsed = validateTaskId(taskId);
      return await this.#enqueue(() =>
        withProcessRootLock(this.#tasksRoot, ROOT_LOCK_SCOPE, () =>
          this.#index.remove(parsed)
        )
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function deriveLegacyRun(metadata: TaskMetadata): TaskRunV1 {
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

function parseTaskIndex(value: unknown): TaskIndexFile {
  if (!isPlainObject(value) || !hasExactKeys(value, ["tasks", "version"])) {
    throw new StorageFailure();
  }
  if (value.version !== INDEX_VERSION || !Array.isArray(value.tasks)) {
    throw new StorageFailure();
  }
  const tasks = value.tasks.map(parseRun);
  const taskIds = new Set<TaskId>();
  for (const task of tasks) {
    if (taskIds.has(task.task_id)) {
      throw new StorageFailure();
    }
    taskIds.add(task.task_id);
  }
  return Object.freeze({ tasks: Object.freeze(tasks), version: INDEX_VERSION });
}

function parseRun(value: unknown): TaskRunV1 {
  const run = taskRunSchema.parse(value);
  historyJsonValueSchema.parse(run);
  return run;
}

function compareRuns(left: TaskRunV1, right: TaskRunV1): number {
  const timeDifference = chronologicalTimestamp(right.created_at) -
    chronologicalTimestamp(left.created_at);
  return timeDifference === 0
    ? compareText(left.task_id, right.task_id)
    : timeDifference;
}

function chronologicalTimestamp(value: string): number {
  const timestamp = Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value)
    ? value
    : `${value}Z`);
  if (!Number.isFinite(timestamp)) {
    throw new StorageFailure();
  }
  return timestamp;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value).sort(compareText);
  const expectedKeys = [...expected].sort(compareText);
  return keys.length === expectedKeys.length &&
    keys.every((key, index) => key === expectedKeys[index]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
