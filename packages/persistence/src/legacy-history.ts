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
  StorageFailure,
  storageFailureRecord,
  validateTasksRoot,
} from "./atomic-json.js";

export type LegacyDiagnosticCallback = (error: OnePixErrorRecord) => void;

export interface LegacyHistoryBundle {
  readonly metadata: TaskMetadata;
  readonly storyboard: Storyboard | undefined;
}

export class LegacyHistoryReader {
  readonly #diagnostic: LegacyDiagnosticCallback | undefined;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, diagnostic?: LegacyDiagnosticCallback) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#diagnostic = diagnostic;
  }

  async loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined> {
    return this.#load(taskId, "metadata.json", (value) => {
      const metadata = taskMetadataSchema.parse(value);
      if (metadata.task_id !== taskId) {
        throw new StorageFailure();
      }
      return metadata;
    });
  }

  async loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined> {
    return this.#load(taskId, "storyboard.json", (value) => {
      const storyboard = storyboardSchema.parse(value);
      if (
        storyboard.config.task_id !== null &&
        storyboard.config.task_id !== taskId
      ) {
        throw new StorageFailure();
      }
      return storyboard;
    });
  }

  async loadBundle(taskId: TaskId): Promise<LegacyHistoryBundle | undefined> {
    try {
      const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
      if (directory === undefined) {
        return undefined;
      }
      const metadata = await readAtomicJson(
        directory.path,
        "metadata.json",
        (value) => taskMetadataSchema.parse(value),
        directory.identity,
      );
      if (metadata === undefined || isWorkspaceReservation(metadata.input)) {
        return undefined;
      }
      const storyboard = await readAtomicJson(
        directory.path,
        "storyboard.json",
        (value) => storyboardSchema.parse(value),
        directory.identity,
      );
      if (
        metadata.task_id !== taskId ||
        (storyboard?.config.task_id !== null &&
          storyboard?.config.task_id !== undefined &&
          storyboard.config.task_id !== taskId)
      ) {
        throw new StorageFailure();
      }
      return Object.freeze({ metadata, storyboard });
    } catch {
      this.#reportDiagnostic();
      return undefined;
    }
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
      this.#reportDiagnostic();
      return undefined;
    }
  }

  #reportDiagnostic(): void {
    try {
      this.#diagnostic?.(storageFailureRecord());
    } catch {}
  }
}

/** Internal file ownership metadata is never a video job or a legacy video bundle. */
function isWorkspaceReservation(input: unknown): boolean {
  return typeof input === "object" && input !== null &&
    "schema_version" in input && input.schema_version === 1 &&
    "kind" in input && input.kind === "creation-workspace";
}
