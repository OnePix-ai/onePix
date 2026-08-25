import {
  batchCreateOutputSchema,
  type BatchCreateOutputV1,
  type BatchSummaryReader,
  type BatchSummaryStore,
} from "@onepix/application/batch";
import type { TaskId } from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  getExistingTaskDirectory,
  readAtomicJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  writeAtomicJson,
} from "./atomic-json.js";

export class FsBatchSummaryStore implements BatchSummaryReader, BatchSummaryStore {
  readonly #batchesRoot: string;

  constructor(batchesRoot: string) {
    const validatedRoot = validateTasksRoot(batchesRoot);
    if (validatedRoot !== batchesRoot) throw new StorageFailure();
    this.#batchesRoot = validatedRoot;
  }

  async load(batchId: TaskId): Promise<BatchCreateOutputV1 | undefined> {
    try {
      const parsedId = validateTaskId(batchId);
      const directory = await getExistingTaskDirectory(this.#batchesRoot, parsedId);
      if (directory === undefined) return undefined;
      const summary = await readAtomicJson(
        directory.path,
        "batch.json",
        (value) => batchCreateOutputSchema.parse(value),
        directory.identity,
      );
      if (summary !== undefined && summary.batch_id !== parsedId) {
        throw new StorageFailure();
      }
      return summary;
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async save(batchId: TaskId, value: BatchCreateOutputV1): Promise<void> {
    try {
      const parsedId = validateTaskId(batchId);
      const parsed = batchCreateOutputSchema.parse(value);
      if (parsed.batch_id !== parsedId) throw new StorageFailure();
      const directory = await ensureTaskDirectory(this.#batchesRoot, parsedId);
      await writeAtomicJson(
        directory.path,
        "batch.json",
        parsed,
        directory.identity,
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}
