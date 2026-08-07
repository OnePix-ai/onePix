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

export async function withProcessRootLock<T>(
  tasksRoot: string,
  scope: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (!/^[a-z][a-z0-9-]{0,63}$/u.test(scope)) {
    throw new TypeError("Storage lock scope is invalid");
  }
  const key = `${processTaskLockKeyRoot(tasksRoot)}\u0000.root:${scope}`;
  return enqueue(key, operation);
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
