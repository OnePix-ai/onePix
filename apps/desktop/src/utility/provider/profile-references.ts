import type { TaskIndex } from "@onepix/application";
import {
  taskIdSchema,
  taskRunSchema,
  type TaskId,
} from "@onepix/domain";
import {
  credentialRefSchema,
  providerConfigSnapshotSchema,
  providerProfileIdSchema,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
} from "@onepix/model-ports";

interface ProviderSnapshotReferenceStore {
  loadForTask(taskId: TaskId): Promise<ProviderConfigSnapshot | undefined>;
}

export interface ProviderRetainedReferenceIndexDependencies {
  readonly snapshots: ProviderSnapshotReferenceStore;
  readonly tasks: TaskIndex;
}

export interface ProviderRetainedReferenceQueries {
  hasCredentialReferences(
    credentialRef: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
  hasProfileReferences(
    profileId: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
}

export class ProviderRetainedReferenceIndex
implements ProviderRetainedReferenceQueries {
  readonly #snapshots: ProviderSnapshotReferenceStore;
  readonly #tasks: TaskIndex;

  constructor(dependencies: ProviderRetainedReferenceIndexDependencies) {
    this.#snapshots = dependencies.snapshots;
    this.#tasks = dependencies.tasks;
  }

  async hasProfileReferences(
    profileIdValue: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean> {
    const parsed = providerProfileIdSchema.safeParse(profileIdValue);
    if (!parsed.success) return true;
    return this.#hasReferences(activeTaskIds, (snapshot) =>
      snapshot.profiles.some(({ profile_id }) => profile_id === parsed.data)
    );
  }

  async hasCredentialReferences(
    credentialRefValue: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean> {
    const parsed = credentialRefSchema.safeParse(credentialRefValue);
    if (!parsed.success) return true;
    return this.#hasReferences(activeTaskIds, (snapshot) =>
      snapshot.profiles.some(
        ({ credential_ref }) => credential_ref === parsed.data,
      )
    );
  }

  async #hasReferences(
    activeTaskIdValues: readonly TaskId[],
    matches: (snapshot: ProviderConfigSnapshot) => boolean,
  ): Promise<boolean> {
    try {
      if (!Array.isArray(activeTaskIdValues)) return true;
      const activeTaskIds = activeTaskIdValues.map((value) =>
        taskIdSchema.parse(value)
      );
      if (new Set(activeTaskIds).size !== activeTaskIds.length) return true;
      const runs = (await this.#tasks.list()).map((value) =>
        taskRunSchema.parse(value)
      );
      const indexedTaskIds = new Set<TaskId>();
      const retainedTaskIds = new Set<TaskId>(activeTaskIds);
      for (const run of runs) {
        if (indexedTaskIds.has(run.task_id)) return true;
        indexedTaskIds.add(run.task_id);
        if (
          run.status === "pending" ||
          run.status === "running" ||
          run.status === "failed" ||
          run.status === "interrupted"
        ) {
          retainedTaskIds.add(run.task_id);
        }
      }
      for (const taskId of [...retainedTaskIds].sort()) {
        const stored = await this.#snapshots.loadForTask(taskId);
        if (stored === undefined) return true;
        const snapshot = providerConfigSnapshotSchema.parse(stored);
        if (matches(snapshot)) return true;
      }
      return false;
    } catch {
      return true;
    }
  }
}
