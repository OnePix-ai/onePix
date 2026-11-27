import { taskSessionIdSchema } from "@onepix/domain";
import { canonicalCreationValue } from "@onepix/application";
import { z } from "zod";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "series-runs-v1";
const indexKey = "series_conversation_queue";
const operationIdSchema = z.string().min(1).max(128);
const statusSchema = z.enum(["queued", "accepted", "failed", "cancelled"]);
const referenceSchema = z.strictObject({
  family_id: taskSessionIdSchema,
  operation_id: operationIdSchema,
  task_session_id: taskSessionIdSchema,
});
const recordSchema = referenceSchema.omit({task_session_id:true}).extend({
  schema_version: z.literal(1),
  created_at: z.iso.datetime({offset:true}),
  work_id: z.string().min(1).max(128),
  request: z.unknown(),
  execution_request: z.unknown().optional(),
  status: statusSchema,
});
const entryKey = (family: string, operation: string) => `series_conversation_queue:${family}:${operation}`;
const referenceKey = (value: Pick<z.infer<typeof referenceSchema>, "family_id" | "operation_id">) =>
  entryKey(value.family_id, value.operation_id);
const indexSchema = z.strictObject({
  schema_version: z.literal(1),
  entries: z.array(referenceSchema),
}).refine(index => new Set(index.entries.map(referenceKey)).size === index.entries.length, "series_conversation_queue_index_conflict");

type RequestFields = {
  task_session_id: string;
  expected_revision: number;
  document_revision?: number;
  expected_metadata_revision?: number;
};
type QueueRequest = {kind:"new_intent";request:RequestFields & {operation_id:string}} |
  {kind:"send";request:RequestFields & {idempotency_key:string}};
export type SeriesConversationQueueRecord<T extends QueueRequest> = Omit<z.infer<typeof recordSchema>, "request" | "execution_request"> & {
  request: T;
  execution_request?: T;
};
type QueueIndex = z.infer<typeof indexSchema>;
type Admission = () => Promise<void>;

const equals = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);
const operationId = (value: QueueRequest) => value.kind === "new_intent" ? value.request.operation_id : value.request.idempotency_key;
function withoutRevisions(value: QueueRequest) {
  const {expected_revision:_revision, expected_metadata_revision:_metadata, document_revision:_document, ...request} = value.request;
  return {...value,request};
}

/** Native queue. The small index is published first so a crash can only leave a discoverable, empty reservation. */
export class FileSeriesConversationQueue<T extends QueueRequest> {
  private readonly root: string;
  private readonly parseRequest: (value: unknown) => T;

  constructor(root: string, parseRequest: (value: unknown) => T) {
    this.root = root;
    this.parseRequest = parseRequest;
  }

  private parse(raw: unknown): SeriesConversationQueueRecord<T> {
    const {request, execution_request, ...entry} = recordSchema.parse(raw);
    // In-memory IPC callers can explicitly assign optional fields undefined. Only JSON-safe parsed requests are durable.
    const normalize = (value: unknown) => JSON.parse(canonicalCreationValue(this.parseRequest(value))) as T;
    const initial = normalize(request);
    const execution = execution_request === undefined ? undefined : normalize(execution_request);
    if (operationId(initial) !== entry.operation_id ||
        execution && !equals(withoutRevisions(initial),withoutRevisions(execution))) {
      throw Error("series_conversation_queue_request_scope");
    }
    return {...entry,request:initial,...(execution ? {execution_request:execution} : {})};
  }

  private async index(): Promise<QueueIndex> {
    return (await readAgentRecord(this.root,namespace,indexKey,indexSchema.parse,() => indexKey)) ??
      {schema_version:1,entries:[]};
  }

  get(familyId: string, operation: string) {
    const key = entryKey(taskSessionIdSchema.parse(familyId),operationIdSchema.parse(operation));
    return readAgentRecord(this.root,namespace,key,raw => this.parse(raw),referenceKey);
  }

  async put(raw: SeriesConversationQueueRecord<T>, authorize?: Admission): Promise<SeriesConversationQueueRecord<T>> {
    const queued = this.parse(raw);
    if (queued.status !== "queued" || queued.execution_request) throw Error("series_conversation_queue_invalid_insert");
    const key = referenceKey(queued);
    return withAgentRecordLease(this.root,namespace,indexKey,async () => {
      const previous = await this.get(queued.family_id,queued.operation_id);
      if (previous) {
        if (previous.work_id !== queued.work_id || !equals(previous.request,queued.request)) {
          throw Error("series_conversation_queue_operation_conflict");
        }
        return previous;
      }
      const index = await this.index();
      const existing = index.entries.find(value => referenceKey(value) === key);
      const taskId = queued.request.request.task_session_id;
      if (existing && existing.task_session_id !== taskId) throw Error("series_conversation_queue_operation_conflict");
      if (!existing) await this.writeIndex({...index,entries:[...index.entries,{
        family_id:queued.family_id,operation_id:queued.operation_id,task_session_id:taskId,
      }]},authorize);
      await this.write(key,queued,authorize);
      return queued;
    });
  }

  async save(base: SeriesConversationQueueRecord<T>, raw: SeriesConversationQueueRecord<T>, authorize?: Admission): Promise<boolean> {
    const before = this.parse(base), next = this.parse(raw);
    if (referenceKey(next) !== referenceKey(before) || next.created_at !== before.created_at ||
        next.work_id !== before.work_id || !equals(next.request,before.request)) {
      throw Error("series_conversation_queue_operation_conflict");
    }
    return withAgentRecordLease(this.root,namespace,indexKey,async () => {
      const current = await this.get(before.family_id,before.operation_id);
      if (!current || !equals(current,before)) return false;
      if (equals(next,current)) return true;
      if (current.execution_request && (!next.execution_request || !equals(next.execution_request,current.execution_request))) {
        throw Error("series_conversation_queue_execution_changed");
      }
      if (current.status === "accepted" || current.status === "cancelled" ||
          current.status === "failed" && next.status !== "queued" && next.status !== "cancelled") {
        throw Error("series_conversation_queue_status_changed");
      }
      const key = referenceKey(next);
      await this.write(key,next,authorize);
      if (next.status === "accepted") {
        const index = await this.index();
        await this.writeIndex({...index,entries:index.entries.filter(row => referenceKey(row) !== key)},authorize);
      }
      return true;
    });
  }

  private write(key: string, entry: unknown, authorize?: Admission) {
    return writeAgentRecord(this.root,namespace,key,entry,
      authorize ? {check:authorize,assertActive:() => undefined} : undefined);
  }

  private writeIndex(index: QueueIndex, authorize?: Admission) {
    return this.write(indexKey,indexSchema.parse(index),authorize);
  }

  async list(familyId?: string, taskSessionId?: string): Promise<SeriesConversationQueueRecord<T>[]> {
    const family = familyId === undefined ? undefined : taskSessionIdSchema.parse(familyId);
    const task = taskSessionId === undefined ? undefined : taskSessionIdSchema.parse(taskSessionId);
    const references = (await this.index()).entries.filter(ref =>
      (family === undefined || ref.family_id === family) && (task === undefined || ref.task_session_id === task));
    const indexed = await Promise.all(references.map(async (ref, order) => {
      const entry = await this.get(ref.family_id,ref.operation_id);
      if (entry && entry.request.request.task_session_id !== ref.task_session_id) throw Error("series_conversation_queue_index_conflict");
      return entry && entry.status !== "accepted" ? {entry,order} : undefined;
    }));
    return indexed.flatMap(row => row ?? []).sort((a,b) =>
      Date.parse(a.entry.created_at)-Date.parse(b.entry.created_at) || a.order-b.order).map(({entry}) => entry);
  }

  async listPending(familyId?: string, taskSessionId?: string): Promise<SeriesConversationQueueRecord<T>[]> {
    return (await this.list(familyId,taskSessionId)).filter(entry => entry.status === "queued");
  }
}
