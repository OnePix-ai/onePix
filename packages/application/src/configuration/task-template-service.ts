import {
  projectIdSchema,
  taskTemplateCreateInputSchema,
  taskTemplateIdSchema,
  taskTemplateRemoveInputSchema,
  taskTemplateUpdateInputSchema,
  type ProjectId,
  type TaskTemplateCreateInputV1,
  type TaskTemplateId,
  type TaskTemplateRecordV1,
  type TaskTemplateRemoveInputV1,
  type TaskTemplateUpdateInputV1,
} from "@onepix/domain";

export type TaskTemplateServiceErrorCode =
  | "TASK_TEMPLATE_CONFLICT"
  | "TASK_TEMPLATE_NAME_CONFLICT"
  | "TASK_TEMPLATE_NOT_FOUND"
  | "TASK_TEMPLATE_PROJECT_NOT_FOUND"
  | "TASK_TEMPLATE_STORAGE_UNAVAILABLE";

export class TaskTemplateServiceError extends Error {
  readonly retryable = false;

  constructor(readonly code: TaskTemplateServiceErrorCode) {
    super("Task template operation failed");
    this.name = "TaskTemplateServiceError";
  }
}

export interface TaskTemplateProjectPort {
  get(projectId: ProjectId): Promise<{ readonly project_id: ProjectId } | undefined>;
  list(): Promise<readonly { readonly project_id: ProjectId }[]>;
}

export type TaskTemplateUpdateRecordV1 = Readonly<Pick<
  TaskTemplateRecordV1,
  | "description"
  | "display_name"
  | "draft"
  | "schema_version"
  | "task_display_title"
  | "updated_at"
>>;

export interface TaskTemplateRepositoryPort {
  create(record: TaskTemplateRecordV1): Promise<TaskTemplateRecordV1>;
  get(id: TaskTemplateId): Promise<TaskTemplateRecordV1 | undefined>;
  list(projectId?: ProjectId): Promise<readonly TaskTemplateRecordV1[]>;
  remove(id: TaskTemplateId, expectedRevision: number): Promise<boolean>;
  update(
    id: TaskTemplateId,
    expectedRevision: number,
    replacement: TaskTemplateUpdateRecordV1,
  ): Promise<TaskTemplateRecordV1>;
}

export interface TaskTemplateServiceDependencies {
  readonly clock: { now(): Date };
  readonly nextTaskTemplateId: () => string;
  readonly projects: TaskTemplateProjectPort;
  readonly templates: TaskTemplateRepositoryPort;
}

export class TaskTemplateService {
  readonly #dependencies: TaskTemplateServiceDependencies;
  #lastNow = 0;

  constructor(dependencies: TaskTemplateServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async list(
    projectIdValue?: ProjectId,
    signal?: AbortSignal,
  ): Promise<readonly TaskTemplateRecordV1[]> {
    try {
      signal?.throwIfAborted();
      if (projectIdValue !== undefined) {
        const projectId = projectIdSchema.parse(projectIdValue);
        if (await this.#dependencies.projects.get(projectId) === undefined) {
          throw projectNotFound();
        }
        signal?.throwIfAborted();
        return await this.#dependencies.templates.list(projectId);
      }
      const [records, projects] = await Promise.all([
        this.#dependencies.templates.list(),
        this.#dependencies.projects.list(),
      ]);
      signal?.throwIfAborted();
      const currentProjects = new Set(projects.map(({ project_id }) => project_id));
      return Object.freeze(records.filter(({ project_id }) => currentProjects.has(project_id)));
    } catch (error) {
      throw closed(error);
    }
  }

  async create(
    inputValue: TaskTemplateCreateInputV1,
    signal?: AbortSignal,
  ): Promise<TaskTemplateRecordV1> {
    try {
      signal?.throwIfAborted();
      const input = taskTemplateCreateInputSchema.parse(inputValue);
      if (await this.#dependencies.projects.get(input.project_id) === undefined) {
        throw projectNotFound();
      }
      signal?.throwIfAborted();
      const taskTemplateId = taskTemplateIdSchema.parse(
        this.#dependencies.nextTaskTemplateId(),
      );
      const timestamp = new Date(this.#now()).toISOString();
      const created = await this.#dependencies.templates.create({
        ...input,
        created_at: timestamp,
        revision: 0,
        schema_version: 1,
        task_template_id: taskTemplateId,
        updated_at: timestamp,
      });
      signal?.throwIfAborted();
      return created;
    } catch (error) {
      throw closed(error);
    }
  }

  async update(
    inputValue: TaskTemplateUpdateInputV1,
    signal?: AbortSignal,
  ): Promise<TaskTemplateRecordV1> {
    try {
      signal?.throwIfAborted();
      const input = taskTemplateUpdateInputSchema.parse(inputValue);
      const current = await this.#dependencies.templates.get(input.task_template_id);
      if (current === undefined) throw notFound();
      if (await this.#dependencies.projects.get(current.project_id) === undefined) {
        throw projectNotFound();
      }
      signal?.throwIfAborted();
      const updated = await this.#dependencies.templates.update(
        input.task_template_id,
        input.expected_revision,
        {
          description: input.description,
          display_name: input.display_name,
          draft: input.draft,
          schema_version: 1,
          task_display_title: input.task_display_title,
          updated_at: new Date(this.#now()).toISOString(),
        },
      );
      signal?.throwIfAborted();
      return updated;
    } catch (error) {
      throw closed(error);
    }
  }

  async remove(
    inputValue: TaskTemplateRemoveInputV1,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    try {
      signal?.throwIfAborted();
      const input = taskTemplateRemoveInputSchema.parse(inputValue);
      if (await this.#dependencies.templates.get(input.task_template_id) === undefined) {
        throw notFound();
      }
      signal?.throwIfAborted();
      const removed = await this.#dependencies.templates.remove(
        input.task_template_id,
        input.expected_revision,
      );
      signal?.throwIfAborted();
      if (!removed) throw notFound();
      return Object.freeze({ removed: true as const });
    } catch (error) {
      throw closed(error);
    }
  }

  #now(): number {
    try {
      const value = this.#dependencies.clock.now();
      if (Object.getPrototypeOf(value) !== Date.prototype) throw unavailable();
      const timestamp = value.getTime();
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
      this.#lastNow = Math.max(this.#lastNow, timestamp);
      return this.#lastNow;
    } catch {
      throw unavailable();
    }
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
}

function closed(error: unknown): unknown {
  if (error instanceof TaskTemplateServiceError || isAbortError(error)) return error;
  switch (errorCode(error)) {
    case "TASK_TEMPLATE_CONFLICT":
      return new TaskTemplateServiceError("TASK_TEMPLATE_CONFLICT");
    case "TASK_TEMPLATE_NAME_CONFLICT":
      return new TaskTemplateServiceError("TASK_TEMPLATE_NAME_CONFLICT");
    default:
      return unavailable();
  }
}

function isAbortError(error: unknown): boolean {
  return error !== null && typeof error === "object" && "name" in error &&
    error.name === "AbortError";
}

function notFound(): TaskTemplateServiceError {
  return new TaskTemplateServiceError("TASK_TEMPLATE_NOT_FOUND");
}

function projectNotFound(): TaskTemplateServiceError {
  return new TaskTemplateServiceError("TASK_TEMPLATE_PROJECT_NOT_FOUND");
}

function unavailable(): TaskTemplateServiceError {
  return new TaskTemplateServiceError("TASK_TEMPLATE_STORAGE_UNAVAILABLE");
}
