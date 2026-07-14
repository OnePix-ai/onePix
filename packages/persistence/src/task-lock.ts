import process from "node:process";

const processTaskQueues = new Map<string, Promise<void>>();

export function processTaskLockKeyRoot(
  tasksRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? tasksRoot.toLowerCase() : tasksRoot;
}

export async function withProcessTaskLock<T>(
  tasksRoot: string,
  taskId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = `${processTaskLockKeyRoot(tasksRoot)}\u0000${taskId}`;
  return enqueue(key, operation);
}

export async function withProcessTaskLocks<T>(
  tasksRoot: string,
  taskIds: readonly string[],
  operation: () => Promise<T>,
): Promise<T> {
  const root = processTaskLockKeyRoot(tasksRoot);
  const keys = [...new Set(taskIds.map((taskId) => `${root}\u0000${taskId}`))].sort();
  const acquire = (index: number): Promise<T> => {
    const key = keys[index];
    return key === undefined
      ? operation()
      : enqueue(key, async () => acquire(index + 1));
  };
  return acquire(0);
}

function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = processTaskQueues.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  processTaskQueues.set(key, settled);
  void settled.then(() => {
    if (processTaskQueues.get(key) === settled) {
      processTaskQueues.delete(key);
    }
  });
  return result;
}
