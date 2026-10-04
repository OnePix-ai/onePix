import type { TaskIndex, TaskIndexListQuery } from "@onepix/application";
import {
  historyJsonValueSchema,
  taskRunSchema,
  taskStatusSchema,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  getExistingTasksRoot,
  readAtomicRootIndexJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  writeAtomicRootIndexJson,
} from "./atomic-json.js";

const INDEX_VERSION = "1.0" as const;
const MAX_LIST_LIMIT = 1_000;
const MAX_LIST_OFFSET = 1_000_000;

interface TaskIndexFile {
  readonly tasks: readonly TaskRunV1[];
  readonly version: typeof INDEX_VERSION;
}

interface ParsedQuery {
  readonly limit: number | undefined;
  readonly offset: number;
  readonly status: TaskRunV1["status"] | undefined;
}

export class FsTaskIndex implements TaskIndex {
  readonly #tasksRoot: string;
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async put(value: TaskRunV1): Promise<void> {
    return this.#enqueue(async () => {
      try {
        const run = parseRun(value);
        await ensureTaskDirectory(this.#tasksRoot, run.task_id);
        const root = await getExistingTasksRoot(this.#tasksRoot);
        if (root === undefined) {
          throw new StorageFailure();
        }
        const current = await loadIndex(root.path, root.identity);
        const tasks = current.tasks.filter(({ task_id }) => task_id !== run.task_id);
        tasks.push(run);
        tasks.sort(compareRuns);
        await writeAtomicRootIndexJson(
          root.path,
          { tasks, version: INDEX_VERSION },
          root.identity,
        );
      } catch (error) {
        throw asStorageFailure(error);
      }
    });
  }

  async remove(taskId: TaskId): Promise<void> {
    return this.#enqueue(async () => {
      try {
        const parsedTaskId = validateTaskId(taskId);
        const root = await getExistingTasksRoot(this.#tasksRoot);
        if (root === undefined) {
          return;
        }
        const current = await readAtomicRootIndexJson(
          root.path,
          parseIndex,
          root.identity,
        );
        if (current === undefined) {
          return;
        }
        const tasks = current.tasks.filter(({ task_id }) => task_id !== parsedTaskId);
        if (tasks.length === current.tasks.length) {
          return;
        }
        await writeAtomicRootIndexJson(
          root.path,
          { tasks, version: INDEX_VERSION },
          root.identity,
        );
      } catch (error) {
        throw asStorageFailure(error);
      }
    });
  }

  async list(query: TaskIndexListQuery = {}): Promise<readonly TaskRunV1[]> {
    try {
      const parsedQuery = parseQuery(query);
      const root = await getExistingTasksRoot(this.#tasksRoot);
      if (root === undefined) {
        return [];
      }
      const tasks = [...(await loadIndex(root.path, root.identity)).tasks]
        .sort(compareRuns);
      const filtered = parsedQuery.status === undefined
        ? tasks
        : tasks.filter(({ status }) => status === parsedQuery.status);
      const end = parsedQuery.limit === undefined
        ? undefined
        : parsedQuery.offset + parsedQuery.limit;
      return filtered.slice(parsedQuery.offset, end);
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

async function loadIndex(
  root: string,
  identity: Parameters<typeof readAtomicRootIndexJson>[2],
): Promise<TaskIndexFile> {
  return (
    await readAtomicRootIndexJson(root, parseIndex, identity)
  ) ?? { tasks: [], version: INDEX_VERSION };
}

function parseIndex(value: unknown): TaskIndexFile {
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

function parseQuery(value: TaskIndexListQuery): ParsedQuery {
  if (!isPlainObject(value)) {
    throw new StorageFailure();
  }
  const allowed = new Set(["limit", "offset", "status"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new StorageFailure();
  }
  const limitValue: unknown = value.limit;
  const offsetValue: unknown = value.offset ?? 0;
  if (
    (limitValue !== undefined &&
      (typeof limitValue !== "number" ||
        !Number.isInteger(limitValue) ||
        limitValue < 0 ||
        limitValue > MAX_LIST_LIMIT)) ||
    typeof offsetValue !== "number" ||
    !Number.isInteger(offsetValue) ||
    offsetValue < 0 ||
    offsetValue > MAX_LIST_OFFSET
  ) {
    throw new StorageFailure();
  }
  const statusValue: unknown = value.status;
  const status = statusValue === undefined
    ? undefined
    : taskStatusSchema.parse(statusValue);
  return { limit: limitValue, offset: offsetValue, status };
}

function compareRuns(left: TaskRunV1, right: TaskRunV1): number {
  const leftTimestamp = chronologicalTimestamp(left.created_at);
  const rightTimestamp = chronologicalTimestamp(right.created_at);
  if (leftTimestamp !== rightTimestamp) {
    return leftTimestamp > rightTimestamp ? -1 : 1;
  }
  return compareText(left.task_id, right.task_id);
}

function chronologicalTimestamp(value: string): number {
  // Domain local timestamps have no zone; interpret them as UTC so ordering is host-independent.
  const timestamp = Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value) ? value : `${value}Z`);
  if (!Number.isFinite(timestamp)) {
    throw new StorageFailure();
  }
  return timestamp;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const expectedKeys = [...expected].sort(compareText);
  const keys = Object.keys(value).sort(compareText);
  return keys.length === expectedKeys.length && keys.every((key, index) => key === expectedKeys[index]);
}
