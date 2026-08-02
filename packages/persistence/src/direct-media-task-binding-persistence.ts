import {
  asStorageFailure,
  ensureTasksRoot,
  getExistingTasksRoot,
  readAtomicJson,
  validateTasksRoot,
  writeAtomicJson,
} from "./atomic-json.js";
import { withProcessRootLock } from "./task-lock.js";

const BINDINGS_FILE = "direct-media-bindings.json";
const LOCK_SCOPE = "direct-media-task-bindings";

export class FsDirectMediaTaskBindingPersistence {
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async load(): Promise<unknown | undefined> {
    return withProcessRootLock(this.#tasksRoot, LOCK_SCOPE, async () => {
      try {
        const root = await getExistingTasksRoot(this.#tasksRoot);
        if (root === undefined) return undefined;
        return await readAtomicJson(
          root.path,
          BINDINGS_FILE,
          (value) => value,
          root.identity,
        );
      } catch (error) {
        throw asStorageFailure(error);
      }
    });
  }

  async update(
    transform: (current: unknown | undefined) => unknown,
  ): Promise<void> {
    return withProcessRootLock(this.#tasksRoot, LOCK_SCOPE, async () => {
      let root;
      let current: unknown;
      try {
        root = await ensureTasksRoot(this.#tasksRoot);
        current = await readAtomicJson(
          root.path,
          BINDINGS_FILE,
          (value) => value,
          root.identity,
        );
      } catch (error) {
        throw asStorageFailure(error);
      }

      const next = transform(current);

      try {
        await writeAtomicJson(
          root.path,
          BINDINGS_FILE,
          next,
          root.identity,
        );
      } catch (error) {
        throw asStorageFailure(error);
      }
    });
  }
}
