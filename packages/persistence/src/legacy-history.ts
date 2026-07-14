import {
  storyboardSchema,
  taskMetadataSchema,
  type OnePixErrorRecord,
  type Storyboard,
  type TaskId,
  type TaskMetadata,
} from "@onepix/domain";

import {
  getExistingTaskDirectory,
  readAtomicJson,
  storageFailureRecord,
  validateTasksRoot,
} from "./atomic-json.js";

export type LegacyDiagnosticCallback = (error: OnePixErrorRecord) => void;

export class LegacyHistoryReader {
  readonly #diagnostic: LegacyDiagnosticCallback | undefined;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, diagnostic?: LegacyDiagnosticCallback) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#diagnostic = diagnostic;
  }

  async loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined> {
    return this.#load(taskId, "metadata.json", (value) => taskMetadataSchema.parse(value));
  }

  async loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined> {
    return this.#load(taskId, "storyboard.json", (value) => storyboardSchema.parse(value));
  }

  async #load<T>(
    taskId: TaskId,
    fileName: string,
    parse: (value: unknown) => T,
  ): Promise<T | undefined> {
    try {
      const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
      return directory === undefined
        ? undefined
        : await readAtomicJson(directory.path, fileName, parse, directory.identity);
    } catch {
      try {
        this.#diagnostic?.(storageFailureRecord());
      } catch {}
      return undefined;
    }
  }
}
