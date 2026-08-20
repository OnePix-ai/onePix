import {
  projectIdSchema,
  taskTemplateIdSchema,
  taskTemplateRecordSchema,
  type ProjectId,
  type TaskTemplateId,
  type TaskTemplateRecordV1,
} from "@onepix/domain";

import {
  ensureTasksRoot,
  getExistingTasksRoot,
  readAtomicJson,
  validateTasksRoot,
  writeAtomicCanonicalJson,
} from "./atomic-json.js";
import { withProcessRootLock } from "./task-lock.js";

const INDEX_FILE = "task-templates.json";
const INDEX_VERSION = "1.0" as const;
const LOCK_SCOPE = "task-template-index";

type TaskTemplateRepositoryErrorCode =
  | "TASK_TEMPLATE_CONFLICT"
  | "TASK_TEMPLATE_NAME_CONFLICT"
  | "TASK_TEMPLATE_STORAGE_UNAVAILABLE";

export class TaskTemplateRepositoryError extends Error {
  readonly retryable = false;

  constructor(readonly code: TaskTemplateRepositoryErrorCode) {
    super(code === "TASK_TEMPLATE_NAME_CONFLICT"
      ? "Task template name conflicts with an existing record"
      : code === "TASK_TEMPLATE_CONFLICT"
      ? "Task template revision conflict"
      : "Task template storage unavailable");
    this.name = "TaskTemplateRepositoryError";
  }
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

export interface TaskTemplateRepository {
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

interface TaskTemplateIndexV1 {
  readonly templates: readonly TaskTemplateRecordV1[];
  readonly version: typeof INDEX_VERSION;
}

export class FsTaskTemplateRepository implements TaskTemplateRepository {
  readonly #repositoryRoot: string;

  constructor(repositoryRoot: string) {
    this.#repositoryRoot = validateTasksRoot(repositoryRoot);
  }

  async create(value: TaskTemplateRecordV1): Promise<TaskTemplateRecordV1> {
    return this.#enqueue(async () => {
      try {
        const record = parseRecord(value);
        if (record.revision !== 0) throw conflict();
        const root = await ensureTasksRoot(this.#repositoryRoot);
        const current = await loadIndex(root.path, root.identity);
        if (current.templates.some(({ task_template_id }) =>
          task_template_id === record.task_template_id
        )) {
          throw conflict();
        }
        assertUniqueName(current.templates, record.project_id, record.display_name);
        await saveIndex(root.path, root.identity, [...current.templates, record]);
        return record;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  async get(idValue: TaskTemplateId): Promise<TaskTemplateRecordV1 | undefined> {
    try {
      const id = parseId(idValue);
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      if (root === undefined) return undefined;
      return (await loadIndex(root.path, root.identity)).templates.find(
        ({ task_template_id }) => task_template_id === id,
      );
    } catch (error) {
      throw closed(error);
    }
  }

  async list(projectIdValue?: ProjectId): Promise<readonly TaskTemplateRecordV1[]> {
    try {
      const projectId = projectIdValue === undefined
        ? undefined
        : parseProjectId(projectIdValue);
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      if (root === undefined) return Object.freeze([]);
      const records = (await loadIndex(root.path, root.identity)).templates;
      return projectId === undefined
        ? records
        : Object.freeze(records.filter((record) => record.project_id === projectId));
    } catch (error) {
      throw closed(error);
    }
  }

  async remove(idValue: TaskTemplateId, expectedRevision: number): Promise<boolean> {
    return this.#enqueue(async () => {
      try {
        const id = parseId(idValue);
        const revision = parseRevision(expectedRevision);
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) return false;
        const current = await loadIndex(root.path, root.identity);
        const existing = current.templates.find(({ task_template_id }) =>
          task_template_id === id
        );
        if (existing === undefined) return false;
        if (existing.revision !== revision) throw conflict();
        await saveIndex(
          root.path,
          root.identity,
          current.templates.filter(({ task_template_id }) => task_template_id !== id),
        );
        return true;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  async update(
    idValue: TaskTemplateId,
    expectedRevision: number,
    replacement: TaskTemplateUpdateRecordV1,
  ): Promise<TaskTemplateRecordV1> {
    return this.#enqueue(async () => {
      try {
        const id = parseId(idValue);
        const revision = parseRevision(expectedRevision);
        if (revision === Number.MAX_SAFE_INTEGER) throw conflict();
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) throw conflict();
        const current = await loadIndex(root.path, root.identity);
        const existing = current.templates.find(({ task_template_id }) =>
          task_template_id === id
        );
        if (existing === undefined || existing.revision !== revision) throw conflict();
        const updated = parseRecord({
          ...replacement,
          created_at: existing.created_at,
          project_id: existing.project_id,
          revision: revision + 1,
          task_template_id: existing.task_template_id,
        });
        assertUniqueName(
          current.templates,
          existing.project_id,
          updated.display_name,
          existing.task_template_id,
        );
        await saveIndex(root.path, root.identity, current.templates.map((record) =>
          record.task_template_id === id ? updated : record
        ));
        return updated;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  #enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
    return withProcessRootLock(this.#repositoryRoot, LOCK_SCOPE, operation);
  }
}

async function loadIndex(
  root: string,
  identity: Parameters<typeof readAtomicJson>[3],
): Promise<TaskTemplateIndexV1> {
  return await readAtomicJson(root, INDEX_FILE, parseIndex, identity) ??
    Object.freeze({ templates: Object.freeze([]), version: INDEX_VERSION });
}

async function saveIndex(
  root: string,
  identity: Parameters<typeof writeAtomicCanonicalJson>[3],
  templates: readonly TaskTemplateRecordV1[],
): Promise<void> {
  const sorted = [...templates].sort((left, right) =>
    compareText(left.task_template_id, right.task_template_id)
  );
  await writeAtomicCanonicalJson(
    root,
    INDEX_FILE,
    { templates: sorted, version: INDEX_VERSION },
    identity,
  );
}

function parseIndex(value: unknown): TaskTemplateIndexV1 {
  if (!isPlainObject(value) || !hasExactKeys(value, ["templates", "version"])) {
    throw unavailable();
  }
  if (value.version !== INDEX_VERSION || !Array.isArray(value.templates)) {
    throw unavailable();
  }
  const templates = value.templates.map(parseRecord);
  const ids = new Set<TaskTemplateId>();
  const names = new Set<string>();
  for (const record of templates) {
    const name = nameIdentity(record.project_id, record.display_name);
    if (ids.has(record.task_template_id) || names.has(name)) throw unavailable();
    ids.add(record.task_template_id);
    names.add(name);
  }
  templates.sort((left, right) => compareText(
    left.task_template_id,
    right.task_template_id,
  ));
  return Object.freeze({
    templates: Object.freeze(templates),
    version: INDEX_VERSION,
  });
}

function parseRecord(value: unknown): TaskTemplateRecordV1 {
  const parsed = taskTemplateRecordSchema.safeParse(value);
  if (!parsed.success) throw unavailable();
  return deepFreeze(parsed.data);
}

function parseId(value: unknown): TaskTemplateId {
  const parsed = taskTemplateIdSchema.safeParse(value);
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

function parseProjectId(value: unknown): ProjectId {
  const parsed = projectIdSchema.safeParse(value);
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

function parseRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw unavailable();
  }
  return value;
}

function assertUniqueName(
  templates: readonly TaskTemplateRecordV1[],
  projectId: ProjectId,
  displayName: string,
  excludedId?: TaskTemplateId,
): void {
  const identity = nameIdentity(projectId, displayName);
  if (templates.some((record) =>
    record.task_template_id !== excludedId &&
    nameIdentity(record.project_id, record.display_name) === identity
  )) {
    throw new TaskTemplateRepositoryError("TASK_TEMPLATE_NAME_CONFLICT");
  }
}

function nameIdentity(projectId: ProjectId, displayName: string): string {
  return `${projectId}\u0000${displayName.trim().normalize("NFC")}`;
}

function conflict(): TaskTemplateRepositoryError {
  return new TaskTemplateRepositoryError("TASK_TEMPLATE_CONFLICT");
}

function unavailable(): TaskTemplateRepositoryError {
  return new TaskTemplateRepositoryError("TASK_TEMPLATE_STORAGE_UNAVAILABLE");
}

function closed(error: unknown): TaskTemplateRepositoryError {
  return error instanceof TaskTemplateRepositoryError ? error : unavailable();
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(compareText);
  const sorted = [...expected].sort(compareText);
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
