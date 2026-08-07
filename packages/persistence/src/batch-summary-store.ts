import {
  batchCreateOutputSchema,
  type BatchCreateOutputV1,
  type BatchSummaryStore,
} from "@onepix/application/batch";
import type { TaskId } from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  writeAtomicJson,
} from "./atomic-json.js";

export class FsBatchSummaryStore implements BatchSummaryStore {
  readonly #batchesRoot: string;

  constructor(batchesRoot: string) {
    const validatedRoot = validateTasksRoot(batchesRoot);
    if (validatedRoot !== batchesRoot) throw new StorageFailure();
    this.#batchesRoot = validatedRoot;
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
