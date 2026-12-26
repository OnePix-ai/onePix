import {z} from "zod";
import {taskSessionDeletionReceiptSchema} from "./task-session-deletion-receipt.js";
import {FileAssetReferenceStore} from "./asset-reference-store.js";
import {FileWorkspaceOwnerStore} from "./workspace-owner-store.js";
import {
  taskSessionIdSchema,
  taskSessionSchema,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";
import type {
  TaskSessionListQuery,
  TaskSessionPage,
  TaskSessionStore,
} from "@onepix/application";

import {
  AgentStoreError,
  AgentRecordParseCache,
  canonicalAgentJson,
  deleteAgentRecord,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const sessionNamespace = "task-sessions";
const searchNamespace = "task-session-search";
const MAX_SEARCH_MESSAGE_CODE_POINTS = 2_048;
const storedSessionSchema=z.union([taskSessionSchema,taskSessionDeletionReceiptSchema]);
type StoredSession=z.infer<typeof storedSessionSchema>;
const parseSessionRecord = (value: unknown): StoredSession => storedSessionSchema.parse(value);

interface TaskSessionSearchProjectionV1 {
  readonly display_title: string;
  readonly latest_user_message?: string;
  readonly schema_version: 1;
  readonly task_session_id: TaskSessionId;
  readonly updated_at: string;
}

function parseTaskSessionId(value: unknown): TaskSessionId {
  const parsed = taskSessionIdSchema.safeParse(value);
  if (!parsed.success) throw new AgentStoreError("invalid_identifier");
  return parsed.data;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function parseSearchProjection(value: unknown): TaskSessionSearchProjectionV1 {
  if (!isPlainRecord(value) || Object.keys(value).some((key) => ![
    "display_title",
    "latest_user_message",
    "schema_version",
    "task_session_id",
    "updated_at",
  ].includes(key))) {
    throw new AgentStoreError("invalid_search_projection");
  }
  const taskSessionId = parseTaskSessionId(value.task_session_id);
  if (
    value.schema_version !== 1 ||
    typeof value.display_title !== "string" ||
    value.display_title.length === 0 ||
    typeof value.updated_at !== "string" ||
    Number.isNaN(Date.parse(value.updated_at)) ||
    (value.latest_user_message !== undefined && typeof value.latest_user_message !== "string")
  ) {
    throw new AgentStoreError("invalid_search_projection");
  }
  return Object.freeze({
    display_title: value.display_title,
    ...(value.latest_user_message === undefined
      ? {}
      : { latest_user_message: value.latest_user_message }),
    schema_version: 1,
    task_session_id: taskSessionId,
    updated_at: value.updated_at,
  });
}

async function readSearchProjection(
  root: string,
  taskSessionId: TaskSessionId,
): Promise<TaskSessionSearchProjectionV1 | undefined> {
  return readAgentRecord(
    root,
    searchNamespace,
    taskSessionId,
    parseSearchProjection,
    (projection) => projection.task_session_id,
  );
}

async function writeSessionProjection(root: string, session: TaskSessionV1): Promise<void> {
  await withAgentRecordLease(root, searchNamespace, session.task_session_id, async () => {
    const current = await readSearchProjection(root, session.task_session_id);
    await writeAgentRecord(root, searchNamespace, session.task_session_id, {
      display_title: session.display_title,
      ...(current?.latest_user_message === undefined
        ? {}
        : { latest_user_message: current.latest_user_message }),
      schema_version: 1,
      task_session_id: session.task_session_id,
      updated_at: session.updated_at,
    } satisfies TaskSessionSearchProjectionV1);
  });
}

export async function updateTaskSessionSearchProjection(
  root: string,
  rawTaskSessionId: TaskSessionId,
  message: string,
): Promise<void> {
  const taskSessionId = parseTaskSessionId(rawTaskSessionId);
  const boundedMessage = [...message].slice(0, MAX_SEARCH_MESSAGE_CODE_POINTS).join("");
  await withAgentRecordLease(root, searchNamespace, taskSessionId, async () => {
    const current = await readSearchProjection(root, taskSessionId);
    if (current === undefined) return;
    await writeAgentRecord(root, searchNamespace, taskSessionId, {
      ...current,
      latest_user_message: boundedMessage,
    } satisfies TaskSessionSearchProjectionV1);
  });
}

function validateListQuery(query: TaskSessionListQuery): {
  readonly archived?: boolean;
  readonly cursor?: TaskSessionId;
  readonly kind?: "agent" | "manual";
  readonly limit: number;
  readonly phase?: TaskSessionListQuery["phase"];
  readonly project_id?: TaskSessionListQuery["project_id"];
  readonly search?: string;
} {
  const limit = query.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new AgentStoreError("invalid_page_limit");
  }
  if (query.search !== undefined && (
    typeof query.search !== "string" || [...query.search].length > 256
  )) {
    throw new AgentStoreError("invalid_search_query");
  }
  return {
    ...(query.archived === undefined ? {} : { archived: query.archived }),
    ...(query.cursor === undefined ? {} : { cursor: parseTaskSessionId(query.cursor) }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    limit,
    ...(query.phase === undefined ? {} : { phase: query.phase }),
    ...(!("project_id" in query) ? {} : { project_id: query.project_id }),
    ...(query.search === undefined ? {} : { search: query.search.trim().toLocaleLowerCase() }),
  };
}

export class FileTaskSessionStore implements TaskSessionStore {
  readonly root: string;
  readonly #sessionsCache = new AgentRecordParseCache<StoredSession>();
  readonly #searchCache = new AgentRecordParseCache<TaskSessionSearchProjectionV1>();

  constructor(root: string) {
    this.root = root;
  }

  async get(rawTaskSessionId: TaskSessionId): Promise<TaskSessionV1 | undefined> {
    const taskSessionId = parseTaskSessionId(rawTaskSessionId);
    const record=await readAgentRecord(
      this.root,
      sessionNamespace,
      taskSessionId,
      parseSessionRecord,
      (session) => session.task_session_id,
    );
    return record&&!("deleted"in record)?record:undefined;
  }

  async list(rawQuery: TaskSessionListQuery = {}): Promise<TaskSessionPage> {
    const query = validateListQuery(rawQuery);
    const [sessions, projections] = await Promise.all([
      listAgentRecords(
        this.root,
        sessionNamespace,
        parseSessionRecord,
        (session) => session.task_session_id,
        undefined,
        this.#sessionsCache,
      ),
      query.search ? listAgentRecords(
        this.root,
        searchNamespace,
        parseSearchProjection,
        (projection) => projection.task_session_id,
        undefined,
        this.#searchCache,
      ) : Promise.resolve([]),
    ]);
    const projectionById = new Map(projections.map((projection) => [
      projection.task_session_id,
      projection,
    ]));
    const filtered = sessions.filter((session):session is TaskSessionV1=>!("deleted"in session)).filter((session) => {
      if (query.archived !== undefined && (session.archived_at !== undefined) !== query.archived) return false;
      if (query.kind !== undefined && session.kind !== query.kind) return false;
      if (query.phase !== undefined && session.phase !== query.phase) return false;
      if ("project_id" in query) {
        if (query.project_id === null && session.project_id !== undefined) return false;
        if (query.project_id !== null && session.project_id !== query.project_id) return false;
      }
      if (query.search === undefined || query.search.length === 0) return true;
      const projection = projectionById.get(session.task_session_id);
      return [
        session.task_session_id,
        session.display_title,
        projection?.latest_user_message ?? "",
      ].some((value) => value.toLocaleLowerCase().includes(query.search!));
    }).sort((left, right) =>
      (query.archived ? Date.parse(right.archived_at!) - Date.parse(left.archived_at!) : 0) ||
      right.updated_at.localeCompare(left.updated_at) ||
      left.task_session_id.localeCompare(right.task_session_id)
    );
    const start = query.cursor === undefined
      ? 0
      : filtered.findIndex((session) => session.task_session_id === query.cursor) + 1;
    if (query.cursor !== undefined && start === 0) {
      throw new AgentStoreError("invalid_page_cursor");
    }
    const items = Object.freeze(filtered.slice(start, start + query.limit));
    const hasMore = start + items.length < filtered.length;
    return Object.freeze({
      items,
      ...(hasMore && items.length > 0
        ? { next_cursor: items.at(-1)!.task_session_id }
        : {}),
    });
  }

  async remove(rawTaskSessionId: TaskSessionId, expectedRevision: number): Promise<boolean> {
    const taskSessionId = parseTaskSessionId(rawTaskSessionId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new AgentStoreError("invalid_revision");
    }
    const snapshot=await this.get(taskSessionId);if(!snapshot||snapshot.revision!==expectedRevision)return false;
    const owner=await new FileWorkspaceOwnerStore(this.root).get(taskSessionId);const taskIds=[...new Set([...snapshot.run_task_ids,...(owner?[owner.task_id]:[])])];
    const removed = await new FileAssetReferenceStore(this.root).withSessionRetirement(taskSessionId,expectedRevision,taskIds,()=>withAgentRecordLease(
      this.root,
      sessionNamespace,
      taskSessionId,
      async () => {
        const current = await this.get(taskSessionId);
        if (current?.revision !== expectedRevision) return false;
        await writeAgentRecord(this.root,sessionNamespace,taskSessionId,taskSessionDeletionReceiptSchema.parse({schema_version:1,deleted:true,task_session_id:taskSessionId,revision:expectedRevision,task_ids:taskIds}));return true;
      },
    ));
    if (removed) await deleteAgentRecord(this.root, searchNamespace, taskSessionId);
    return removed;
  }

  async save(
    rawSession: TaskSessionV1,
    expectedRevision: number | null,
  ): Promise<boolean> {
    const session = taskSessionSchema.parse(rawSession);
    if (
      expectedRevision !== null &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    ) {
      throw new AgentStoreError("invalid_revision");
    }
    const saved = await withAgentRecordLease(
      this.root,
      sessionNamespace,
      session.task_session_id,
      async () => {
        const stored=await readAgentRecord(this.root,sessionNamespace,session.task_session_id,parseSessionRecord,row=>row.task_session_id);if(stored&&"deleted"in stored)return false;
        const current = stored;
        if (expectedRevision === null) {
          if (current !== undefined || session.revision !== 0) return false;
        } else if (
          current?.revision !== expectedRevision ||
          session.revision !== expectedRevision + 1
        ) {
          return false;
        }
        // Preserve the prior complete task snapshot before a real selection change.
        // A crash after this append can only leave extra history, never destroy the old selection.
        if(current && canonicalAgentJson(current.agent_composition??null)!==canonicalAgentJson(session.agent_composition??null)){
          const identity=`${current.task_session_id}.revision.${current.revision}`;
          const history=await readAgentRecord(this.root,"task-session-composition-history",identity,value=>taskSessionSchema.parse(value),value=>`${value.task_session_id}.revision.${value.revision}`);
          if(history && canonicalAgentJson(history)!==canonicalAgentJson(current))throw new AgentStoreError("composition_history_conflict");
          if(!history)await writeAgentRecord(this.root,"task-session-composition-history",identity,current);
        }
        await writeAgentRecord(
          this.root,
          sessionNamespace,
          session.task_session_id,
          session,
        );
        return true;
      },
    );
    if (saved) await writeSessionProjection(this.root, session);
    return saved;
  }

  async updateLatestUserMessage(
    taskSessionId: TaskSessionId,
    message: string,
  ): Promise<void> {
    await updateTaskSessionSearchProjection(this.root, taskSessionId, message);
  }
}
