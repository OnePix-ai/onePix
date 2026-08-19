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
import type {
  ProjectRepository,
  TaskTemplateRepository,
} from "@onepix/persistence";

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

interface TaskTemplateServiceDependencies {
  readonly clock: { now(): Date };
  readonly nextTaskTemplateId: () => string;
  readonly projects: ProjectRepository;
  readonly templates: TaskTemplateRepository;
}

export class TaskTemplateService {
  readonly #clock: TaskTemplateServiceDependencies["clock"];
  #lastNow = 0;
  readonly #nextTaskTemplateId: TaskTemplateServiceDependencies["nextTaskTemplateId"];
  readonly #projects: ProjectRepository;
  readonly #templates: TaskTemplateRepository;

  constructor(dependencies: TaskTemplateServiceDependencies) {
    this.#clock = dependencies.clock;
    this.#nextTaskTemplateId = dependencies.nextTaskTemplateId;
    this.#projects = dependencies.projects;
    this.#templates = dependencies.templates;
  }

  async list(
    projectIdValue?: ProjectId,
    signal?: AbortSignal,
  ): Promise<readonly TaskTemplateRecordV1[]> {
    try {
      signal?.throwIfAborted();
      if (projectIdValue !== undefined) {
        const projectId = projectIdSchema.parse(projectIdValue);
        if (await this.#projects.get(projectId) === undefined) throw projectNotFound();
        signal?.throwIfAborted();
        return await this.#templates.list(projectId);
      }
      const [records, projects] = await Promise.all([
        this.#templates.list(),
        this.#projects.list(),
      ]);
      signal?.throwIfAborted();
      const currentProjects = new Set(projects.map(({ project_id }) => project_id));
      return Object.freeze(records.filter(({ project_id }) =>
        currentProjects.has(project_id)
      ));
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
      if (await this.#projects.get(input.project_id) === undefined) {
        throw projectNotFound();
      }
      signal?.throwIfAborted();
      const taskTemplateId = taskTemplateIdSchema.parse(this.#nextTaskTemplateId());
      const timestamp = new Date(this.#now()).toISOString();
      const created = await this.#templates.create({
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
      const current = await this.#templates.get(input.task_template_id);
      if (current === undefined) throw notFound();
      if (await this.#projects.get(current.project_id) === undefined) {
        throw projectNotFound();
      }
      signal?.throwIfAborted();
      const updated = await this.#templates.update(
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
      if (await this.#templates.get(input.task_template_id) === undefined) {
        throw notFound();
      }
      signal?.throwIfAborted();
      const removed = await this.#templates.remove(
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
    let timestamp: number;
    try {
      const value = this.#clock.now();
      if (Object.getPrototypeOf(value) !== Date.prototype) throw unavailable();
      timestamp = value.getTime();
    } catch {
      throw unavailable();
    }
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
    this.#lastNow = Math.max(this.#lastNow, timestamp);
    return this.#lastNow;
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
}

function closed(error: unknown): TaskTemplateServiceError | unknown {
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
