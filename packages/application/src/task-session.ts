import {
  taskIdSchema,
  taskSessionIdSchema,
  taskSessionSchema,
  type ProjectId,
  type TaskConversationEventV1,
  type TaskId,
  type TaskSessionId,
  type TaskSessionPhase,
  type TaskSessionV1,
} from "@onepix/domain";

export interface TaskSessionListQuery {
  /** Omit for internal ownership, retention and recovery scans across both lists. */
  readonly archived?: boolean;
  readonly cursor?: TaskSessionId;
  readonly kind?: "agent" | "manual";
  readonly limit?: number;
  readonly phase?: TaskSessionPhase;
  readonly project_id?: ProjectId | null;
  readonly search?: string;
}

export interface TaskSessionPage {
  readonly items: readonly TaskSessionV1[];
  readonly next_cursor?: TaskSessionId;
}

export interface TaskSessionStore {
  get(taskSessionId: TaskSessionId): Promise<TaskSessionV1 | undefined>;
  list(query?: TaskSessionListQuery): Promise<TaskSessionPage>;
  remove(taskSessionId: TaskSessionId, expectedRevision: number): Promise<boolean>;
  save(value: TaskSessionV1, expectedRevision: number | null): Promise<boolean>;
  updateLatestUserMessage(taskSessionId: TaskSessionId, message: string): Promise<void>;
}

export interface TaskConversationPageQuery {
  readonly after_sequence?: number;
  readonly limit?: number;
}

export interface TaskConversationPage {
  readonly items: readonly TaskConversationEventV1[];
  readonly next_cursor?: number;
}

export interface TaskConversationAppendResult {
  readonly appended: boolean;
  readonly event: TaskConversationEventV1;
}

export interface TaskConversationStore {
  append(
    event: TaskConversationEventV1,
    expectedSequence: number | null,
  ): Promise<TaskConversationAppendResult>;
  page(
    taskSessionId: TaskSessionId,
    query?: TaskConversationPageQuery,
  ): Promise<TaskConversationPage>;
  remove(taskSessionId: TaskSessionId): Promise<boolean>;
}

export type TaskSessionServiceErrorCode =
  | "TASK_SESSION_CONFLICT"
  | "TASK_SESSION_NOT_FOUND";

export class TaskSessionServiceError extends Error {
  readonly code: TaskSessionServiceErrorCode;

  constructor(code: TaskSessionServiceErrorCode) {
    super(code);
    this.code = code;
    this.name = "TaskSessionServiceError";
  }
}

export interface TaskSessionClock {
  now(): Date;
}

export interface TaskSessionServiceDependencies {
  readonly clock: TaskSessionClock;
  readonly sessions: TaskSessionStore;
}

export class TaskSessionService {
  readonly #clock: TaskSessionClock;
  readonly #sessions: TaskSessionStore;

  constructor(dependencies: TaskSessionServiceDependencies) {
    this.#clock = dependencies.clock;
    this.#sessions = dependencies.sessions;
  }

  async create(rawSession: TaskSessionV1): Promise<TaskSessionV1> {
    const session = taskSessionSchema.parse(rawSession);
    if (session.revision !== 0 || !(await this.#sessions.save(session, null))) {
      throw new TaskSessionServiceError("TASK_SESSION_CONFLICT");
    }
    return session;
  }

  async linkRun(
    rawTaskSessionId: TaskSessionId,
    rawTaskId: TaskId,
    expectedRevision: number,
  ): Promise<TaskSessionV1> {
    const taskSessionId = taskSessionIdSchema.parse(rawTaskSessionId);
    const taskId = taskIdSchema.parse(rawTaskId);
    const current = await this.#sessions.get(taskSessionId);
    if (current === undefined) {
      throw new TaskSessionServiceError("TASK_SESSION_NOT_FOUND");
    }
    if (current.run_task_ids.includes(taskId)) return current;
    if (current.revision !== expectedRevision) {
      throw new TaskSessionServiceError("TASK_SESSION_CONFLICT");
    }
    const next = taskSessionSchema.parse({
      ...current,
      phase: "running",
      revision: current.revision + 1,
      run_task_ids: [...current.run_task_ids, taskId],
      updated_at: this.#clock.now().toISOString(),
    });
    if (!(await this.#sessions.save(next, expectedRevision))) {
      const reconciled = await this.#sessions.get(taskSessionId);
      if (reconciled?.run_task_ids.includes(taskId)) return reconciled;
      throw new TaskSessionServiceError("TASK_SESSION_CONFLICT");
    }
    return next;
  }
}
