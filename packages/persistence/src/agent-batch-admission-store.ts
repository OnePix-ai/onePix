import { readdir } from "node:fs/promises";

import {
  batchAdmissionSchema,
  episodeAdmissionSchema,
  type EpisodeAdmission,
  MAX_BATCH_ADMISSION_BYTES,
  type BatchAdmissionStore,
  type BatchAdmissionV1,
} from "@onepix/application/batch";
import { taskIdSchema, type TaskId } from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  getExistingTaskDirectory,
  getExistingTasksRoot,
  readCreateOnlyAtomicJson,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicCanonicalJsonIfAbsent,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

const ADMISSION_FILE = "agent-batch-admission.json";
const COMPLETED_FILE = "agent-batch-completed.json";
interface CompletedAgentBatchAdmission {
  readonly batch_id: TaskId;
  readonly schema_version: 1;
  readonly state: "completed";
}

export class FsAgentBatchAdmissionStore implements BatchAdmissionStore {
  readonly #batchesRoot: string;

  constructor(batchesRoot: string) {
    const validatedRoot = validateTasksRoot(batchesRoot);
    if (validatedRoot !== batchesRoot) throw new StorageFailure();
    this.#batchesRoot = validatedRoot;
  }

  async save(value: BatchAdmissionV1): Promise<void> {
    return this.#save(value, false);
  }

  async saveEpisodes(value: EpisodeAdmission): Promise<void> {
    return this.#save(value, true);
  }

  async #save(value: BatchAdmissionV1 | EpisodeAdmission, episodes: boolean): Promise<void> {
    try {
      const admission = episodes ? episodeAdmissionSchema.parse(value) : batchAdmissionSchema.parse(value);
      await withProcessTaskLock(this.#batchesRoot, admission.batch_id, async () => {
        const directory = await ensureTaskDirectory(this.#batchesRoot, admission.batch_id);
        if (
          await readAdmission(directory.path, directory.identity) !== undefined ||
          await readCompleted(directory.path, directory.identity) !== undefined
        ) throw new StorageFailure();
        const outcome = await writeAtomicCanonicalJsonIfAbsent(
          directory.path,
          ADMISSION_FILE,
          admission,
          directory.identity,
          {},
          MAX_BATCH_ADMISSION_BYTES,
        );
        if (outcome.status !== "created") throw new StorageFailure();
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async complete(batchId: TaskId): Promise<void> {
    try {
      const parsedId = validateTaskId(batchId);
      await withProcessTaskLock(this.#batchesRoot, parsedId, async () => {
        const directory = await getExistingTaskDirectory(this.#batchesRoot, parsedId);
        if (directory === undefined) throw new StorageFailure();
        const admission = await readAdmission(directory.path, directory.identity);
        if (admission === undefined || "kind" in admission || admission.batch_id !== parsedId) {
          throw new StorageFailure();
        }
        const existing = await readCompleted(directory.path, directory.identity);
        if (existing !== undefined) {
          if (existing.batch_id !== parsedId) throw new StorageFailure();
          return;
        }
        const outcome = await writeAtomicCanonicalJsonIfAbsent(
          directory.path,
          COMPLETED_FILE,
          { batch_id: parsedId, schema_version: 1, state: "completed" },
          directory.identity,
        );
        if (outcome.status !== "created") {
          const completed = await readCompleted(directory.path, directory.identity);
          if (completed?.batch_id !== parsedId) throw new StorageFailure();
        }
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async list(): Promise<readonly BatchAdmissionV1[]> {
    return (await this.#list()).filter((entry): entry is BatchAdmissionV1 => !("kind" in entry));
  }

  async listEpisodes(): Promise<readonly EpisodeAdmission[]> {
    return (await this.#list()).filter((entry): entry is EpisodeAdmission => "kind" in entry);
  }

  async getEpisodes(batchId: TaskId): Promise<EpisodeAdmission | undefined> {
    try {
      const directory = await getExistingTaskDirectory(this.#batchesRoot, validateTaskId(batchId));
      if (!directory) return;
      const entry = await readAdmission(directory.path, directory.identity);
      if (entry && entry.batch_id !== batchId) throw new StorageFailure();
      return entry && "kind" in entry ? entry : undefined;
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async #list(): Promise<readonly (BatchAdmissionV1 | EpisodeAdmission)[]> {
    try {
      const root = await getExistingTasksRoot(this.#batchesRoot);
      if (root === undefined) return Object.freeze([]);
      const taskIds = await withDirectoryGuard(root.path, async (guard) => {
        await guard.assertStable();
        const entries = await readdir(root.path, { withFileTypes: true });
        await guard.assertStable();
        const ids: TaskId[] = [];
        for (const entry of entries) {
          const parsed = taskIdSchema.safeParse(entry.name);
          if (!parsed.success) continue;
          if (entry.isSymbolicLink() || !entry.isDirectory()) throw new StorageFailure();
          ids.push(parsed.data);
        }
        ids.sort();
        return ids;
      }, root.identity);
      const admissions: (BatchAdmissionV1 | EpisodeAdmission)[] = [];
      for (const taskId of taskIds) {
        const directory = await getExistingTaskDirectory(this.#batchesRoot, taskId, root);
        if (directory === undefined) throw new StorageFailure();
        const completed = await readCompleted(directory.path, directory.identity);
        if (completed !== undefined) {
          if (completed.batch_id !== taskId) throw new StorageFailure();
          continue;
        }
        const admission = await readAdmission(directory.path, directory.identity);
        if (admission === undefined) continue;
        if (admission.batch_id !== taskId) throw new StorageFailure();
        admissions.push(admission);
      }
      return Object.freeze(admissions);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

function readAdmission(
  directory: string,
  identity: Parameters<typeof readCreateOnlyAtomicJson>[3],
): Promise<BatchAdmissionV1 | EpisodeAdmission | undefined> {
  return readCreateOnlyAtomicJson(
    directory,
    ADMISSION_FILE,
    (value) => typeof value === "object" && value && "kind" in value
      ? episodeAdmissionSchema.parse(value) : batchAdmissionSchema.parse(value),
    identity,
    MAX_BATCH_ADMISSION_BYTES,
  );
}

function readCompleted(
  directory: string,
  identity: Parameters<typeof readCreateOnlyAtomicJson>[3],
): Promise<CompletedAgentBatchAdmission | undefined> {
  return readCreateOnlyAtomicJson(
    directory,
    COMPLETED_FILE,
    parseCompleted,
    identity,
  );
}

function parseCompleted(value: unknown): CompletedAgentBatchAdmission {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).sort().join("\0") !== "batch_id\0schema_version\0state"
  ) throw new StorageFailure();
  const candidate = value as Record<string, unknown>;
  const batchId = taskIdSchema.safeParse(candidate.batch_id);
  if (
    !batchId.success ||
    candidate.schema_version !== 1 ||
    candidate.state !== "completed"
  ) throw new StorageFailure();
  return Object.freeze({
    batch_id: batchId.data,
    schema_version: 1,
    state: "completed",
  });
}
