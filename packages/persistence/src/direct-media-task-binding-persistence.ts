import {
  asStorageFailure,
  StorageFailure,
  ensureTasksRoot,
  getExistingTasksRoot,
  readAtomicJson,
  validateTasksRoot,
  writeAtomicJson,
} from "./atomic-json.js";
import type { ProviderBindingCommitLeasePort } from "./provider-binding-commit-lease.js";
import { withProcessRootLock } from "./task-lock.js";

const BINDINGS_FILE = "direct-media-bindings.json";
const LOCK_SCOPE = "direct-media-task-bindings";

export class FsDirectMediaTaskBindingPersistence {
  readonly #tasksRoot: string;
  readonly #commitLease: ProviderBindingCommitLeasePort | undefined;

  constructor(tasksRoot: string, commitLease?: ProviderBindingCommitLeasePort) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#commitLease = commitLease;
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
    const port = this.#commitLease;
    let original;
    try {
      if (!port) throw new StorageFailure();
      original = port.capture();
      original.assertActive();
    } catch (error) {
      throw asStorageFailure(error);
    }
    return withProcessRootLock(this.#tasksRoot, LOCK_SCOPE, () =>
      port.withLease(this.#tasksRoot, LOCK_SCOPE, original, async (guard) => {
        await guard.verify();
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
          await guard.verify();
          guard.assertActive();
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
            () => guard.verify(),
            () => guard.assertActive(),
          );
        } catch (error) {
          throw asStorageFailure(error);
        }
      }),
    );
  }
}
