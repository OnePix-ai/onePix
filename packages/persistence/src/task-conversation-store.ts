import {
  taskConversationEventSchema,
  taskSessionIdSchema,
  type TaskConversationEventV1,
  type TaskSessionId,
} from "@onepix/domain";
import type {
  TaskConversationAppendResult,
  TaskConversationPage,
  TaskConversationPageQuery,
  TaskConversationStore,
} from "@onepix/application";

import {
  AgentStoreError,
  canonicalAgentJson,
  deleteAgentRecord,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";
import { updateTaskSessionSearchProjection } from "./task-session-store.js";

const namespace = "task-conversations";
const EVENTS_PER_CHUNK = 64;

interface ConversationHeadV1 {
  readonly chunk_count: number;
  readonly event_count: number;
  readonly last_sequence: number;
  readonly record_id: string;
  readonly schema_version: 1;
  readonly task_session_id: TaskSessionId;
  readonly type: "head";
}

interface ConversationChunkV1 {
  readonly chunk_index: number;
  readonly events: readonly TaskConversationEventV1[];
  readonly record_id: string;
  readonly schema_version: 1;
  readonly task_session_id: TaskSessionId;
  readonly type: "chunk";
}

export type TaskConversationStoreErrorCode =
  | "TASK_CONVERSATION_CONFLICT"
  | "TASK_CONVERSATION_ID_CONFLICT";

export class TaskConversationStoreError extends Error {
  readonly code: TaskConversationStoreErrorCode;

  constructor(code: TaskConversationStoreErrorCode) {
    super(code);
    this.code = code;
    this.name = "TaskConversationStoreError";
  }
}

function parseTaskSessionId(value: unknown): TaskSessionId {
  const parsed = taskSessionIdSchema.safeParse(value);
  if (!parsed.success) throw new AgentStoreError("invalid_identifier");
  return parsed.data;
}

function headRecordId(taskSessionId: TaskSessionId): string {
  return `${taskSessionId}:head`;
}

function chunkRecordId(taskSessionId: TaskSessionId, index: number): string {
  return `${taskSessionId}:chunk:${String(index).padStart(8, "0")}`;
}

function plainRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentStoreError("invalid_conversation_record");
  }
  return value as Record<string, unknown>;
}

function parseHead(value: unknown): ConversationHeadV1 {
  const record = plainRecord(value);
  const taskSessionId = parseTaskSessionId(record.task_session_id);
  const expectedId = headRecordId(taskSessionId);
  if (
    record.schema_version !== 1 || record.type !== "head" ||
    record.record_id !== expectedId ||
    !Number.isSafeInteger(record.chunk_count) || (record.chunk_count as number) < 1 ||
    !Number.isSafeInteger(record.event_count) || (record.event_count as number) < 1 ||
    !Number.isSafeInteger(record.last_sequence) || (record.last_sequence as number) < 0
  ) {
    throw new AgentStoreError("invalid_conversation_record");
  }
  return Object.freeze({
    chunk_count: record.chunk_count as number,
    event_count: record.event_count as number,
    last_sequence: record.last_sequence as number,
    record_id: expectedId,
    schema_version: 1,
    task_session_id: taskSessionId,
    type: "head",
  });
}

function parseChunk(value: unknown): ConversationChunkV1 {
  const record = plainRecord(value);
  const taskSessionId = parseTaskSessionId(record.task_session_id);
  if (
    record.schema_version !== 1 || record.type !== "chunk" ||
    !Number.isSafeInteger(record.chunk_index) || (record.chunk_index as number) < 0 ||
    !Array.isArray(record.events) || record.events.length < 1 ||
    record.events.length > EVENTS_PER_CHUNK
  ) {
    throw new AgentStoreError("invalid_conversation_record");
  }
  const chunkIndex = record.chunk_index as number;
  const expectedId = chunkRecordId(taskSessionId, chunkIndex);
  if (record.record_id !== expectedId) {
    throw new AgentStoreError("invalid_conversation_record");
  }
  const events = Object.freeze(record.events.map((event) => {
    const parsed = taskConversationEventSchema.parse(event);
    if (parsed.task_session_id !== taskSessionId) {
      throw new AgentStoreError("invalid_conversation_record");
    }
    return parsed;
  }));
  return Object.freeze({
    chunk_index: chunkIndex,
    events,
    record_id: expectedId,
    schema_version: 1,
    task_session_id: taskSessionId,
    type: "chunk",
  });
}

async function readHead(root: string, taskSessionId: TaskSessionId) {
  const recordId = headRecordId(taskSessionId);
  return readAgentRecord(root, namespace, recordId, parseHead, (head) => head.record_id);
}

async function readChunk(root: string, taskSessionId: TaskSessionId, index: number) {
  const recordId = chunkRecordId(taskSessionId, index);
  return readAgentRecord(root, namespace, recordId, parseChunk, (chunk) => chunk.record_id);
}

async function readAllEvents(
  root: string,
  taskSessionId: TaskSessionId,
  head: ConversationHeadV1,
): Promise<readonly TaskConversationEventV1[]> {
  const chunks = await Promise.all(Array.from({ length: head.chunk_count }, (_, index) =>
    readChunk(root, taskSessionId, index)
  ));
  const events = chunks.flatMap((chunk) => chunk?.events ?? []);
  if (
    events.length < head.event_count ||
    events.length > head.event_count + 1 ||
    events[head.event_count - 1]?.sequence !== head.last_sequence ||
    events.some((event, index) => event.sequence !== index)
  ) {
    throw new AgentStoreError("invalid_conversation_journal");
  }
  return Object.freeze(events.slice(0, head.event_count));
}

export class FileTaskConversationStore implements TaskConversationStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async append(
    rawEvent: TaskConversationEventV1,
    expectedSequence: number | null,
  ): Promise<TaskConversationAppendResult> {
    const event = taskConversationEventSchema.parse(rawEvent);
    if (
      expectedSequence !== null &&
      (!Number.isSafeInteger(expectedSequence) || expectedSequence < 0)
    ) {
      throw new AgentStoreError("invalid_sequence");
    }
    let repairedInterruptedAppend = false;
    const result = await withAgentRecordLease(
      this.root,
      namespace,
      event.task_session_id,
      async () => {
        const head = await readHead(this.root, event.task_session_id);
        const events = head === undefined
          ? Object.freeze([])
          : await readAllEvents(this.root, event.task_session_id, head);
        const prior = events.find((candidate) => candidate.event_id === event.event_id);
        if (prior !== undefined) {
          if (canonicalAgentJson(prior) !== canonicalAgentJson(event)) {
            throw new TaskConversationStoreError("TASK_CONVERSATION_ID_CONFLICT");
          }
          return Object.freeze({ appended: false, event: prior });
        }
        const expectedLast = head?.last_sequence ?? null;
        if (
          expectedSequence !== expectedLast ||
          event.sequence !== (head === undefined ? 0 : head.last_sequence + 1)
        ) {
          throw new TaskConversationStoreError("TASK_CONVERSATION_CONFLICT");
        }
        const chunkIndex = Math.floor(event.sequence / EVENTS_PER_CHUNK);
        const currentChunk = await readChunk(this.root, event.task_session_id, chunkIndex);
        const chunkOffset = event.sequence % EVENTS_PER_CHUNK;
        const interruptedEvent = currentChunk?.events[chunkOffset];
        if (interruptedEvent !== undefined) {
          if (canonicalAgentJson(interruptedEvent) !== canonicalAgentJson(event)) {
            throw new TaskConversationStoreError(
              interruptedEvent.event_id === event.event_id
                ? "TASK_CONVERSATION_ID_CONFLICT"
                : "TASK_CONVERSATION_CONFLICT",
            );
          }
          const repairedHead: ConversationHeadV1 = Object.freeze({
            chunk_count: Math.max(head?.chunk_count ?? 0, chunkIndex + 1),
            event_count: (head?.event_count ?? 0) + 1,
            last_sequence: event.sequence,
            record_id: headRecordId(event.task_session_id),
            schema_version: 1,
            task_session_id: event.task_session_id,
            type: "head",
          });
          await writeAgentRecord(
            this.root,
            namespace,
            repairedHead.record_id,
            repairedHead,
          );
          repairedInterruptedAppend = true;
          return Object.freeze({ appended: false, event });
        }
        if ((currentChunk?.events.length ?? 0) !== chunkOffset) {
          throw new AgentStoreError("invalid_conversation_journal");
        }
        const nextChunk: ConversationChunkV1 = Object.freeze({
          chunk_index: chunkIndex,
          events: Object.freeze([...(currentChunk?.events ?? []), event]),
          record_id: chunkRecordId(event.task_session_id, chunkIndex),
          schema_version: 1,
          task_session_id: event.task_session_id,
          type: "chunk",
        });
        await writeAgentRecord(
          this.root,
          namespace,
          nextChunk.record_id,
          nextChunk,
        );
        const nextHead: ConversationHeadV1 = Object.freeze({
          chunk_count: Math.max(head?.chunk_count ?? 0, chunkIndex + 1),
          event_count: (head?.event_count ?? 0) + 1,
          last_sequence: event.sequence,
          record_id: headRecordId(event.task_session_id),
          schema_version: 1,
          task_session_id: event.task_session_id,
          type: "head",
        });
        await writeAgentRecord(
          this.root,
          namespace,
          nextHead.record_id,
          nextHead,
        );
        return Object.freeze({ appended: true, event });
      },
    );
    if (
      (result.appended || repairedInterruptedAppend) &&
      event.payload.type === "user.message"
    ) {
      await updateTaskSessionSearchProjection(
        this.root,
        event.task_session_id,
        event.payload.message,
      );
    }
    return result;
  }

  async page(
    rawTaskSessionId: TaskSessionId,
    query: TaskConversationPageQuery = {},
  ): Promise<TaskConversationPage> {
    const taskSessionId = parseTaskSessionId(rawTaskSessionId);
    const limit = query.limit ?? 50;
    const afterSequence = query.after_sequence ?? -1;
    if (
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(afterSequence) || afterSequence < -1
    ) {
      throw new AgentStoreError("invalid_page_query");
    }
    const head = await readHead(this.root, taskSessionId);
    if (head === undefined) return Object.freeze({ items: Object.freeze([]) });
    const all = await readAllEvents(this.root, taskSessionId, head);
    const remaining = all.filter((event) => event.sequence > afterSequence);
    const items = Object.freeze(remaining.slice(0, limit));
    return Object.freeze({
      items,
      ...(remaining.length > items.length && items.length > 0
        ? { next_cursor: items.at(-1)!.sequence }
        : {}),
    });
  }

  async remove(rawTaskSessionId: TaskSessionId): Promise<boolean> {
    const taskSessionId = parseTaskSessionId(rawTaskSessionId);
    return withAgentRecordLease(this.root, namespace, taskSessionId, async () => {
      const records = await listAgentRecords(
        this.root,
        namespace,
        (value) => {
          const record = plainRecord(value);
          return record.type === "head" ? parseHead(value) : parseChunk(value);
        },
        (record) => record.record_id,
      );
      const owned = records.filter((record) => record.task_session_id === taskSessionId);
      for (const record of owned) {
        await deleteAgentRecord(this.root, namespace, record.record_id);
      }
      return owned.length > 0;
    });
  }
}
