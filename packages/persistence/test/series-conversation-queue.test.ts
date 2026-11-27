import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { FileSeriesConversationQueue, type SeriesConversationQueueRecord } from "../src/series-conversation-queue.js";
import { writeAgentRecord } from "../src/agent-record-file.js";

const requestSchema = z.strictObject({
  kind: z.literal("new_intent"),
  request: z.strictObject({
    task_session_id: z.string(),
    operation_id: z.string(),
    expected_revision: z.number(),
    expected_metadata_revision: z.number(),
    document_revision: z.number(),
    message: z.string(),
  }),
});
type Request = z.infer<typeof requestSchema>;
type Record = SeriesConversationQueueRecord<Request>;
const id = (char: string) => `task_session_${char.repeat(26)}`;
const date = "2026-01-01T00:00:00.000Z";

function queued(operationId: string, taskId = id("a"), familyId = id("r"), created_at = date): Record {
  return {
    schema_version: 1, family_id: familyId, operation_id: operationId, created_at, work_id: "work",
    status: "queued",
    request: { kind: "new_intent", request: {
      task_session_id: taskId, operation_id: operationId, expected_revision: 0, expected_metadata_revision: 0,
      document_revision: 0, message: "Add another background music track",
    }},
  };
}

it("persists FIFO order, retries original submissions, and scopes each projection on restart", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "series-queue-")));
  try {
    const original = new FileSeriesConversationQueue(root, requestSchema.parse);
    const first = queued("z-first"), second = queued("a-second", id("b")), earlier = queued("earlier", id("x"), id("y"), "2025-12-31T00:00:00.000Z");
    await original.put(first);
    await original.put(second);
    await original.put(earlier);
    const reopened = new FileSeriesConversationQueue(root, requestSchema.parse);
    expect(await reopened.put({ ...first, created_at: "2026-01-02T00:00:00.000Z" })).toEqual(first);
    expect(await reopened.listPending()).toEqual([earlier, first, second]);
    expect(await reopened.list(id("r"), id("b"))).toEqual([second]);
    expect(await reopened.get(id("y"), first.operation_id)).toBeUndefined();
    await expect(reopened.put({...first, work_id:"other"})).rejects.toThrow("series_conversation_queue_operation_conflict");
    expect(await reopened.get(id("r"), first.operation_id)).toEqual(first);
  } finally {
    await rm(root, {recursive:true,force:true});
  }
});

it("pins the effective revisions once, rejects a changed payload, and retains terminal acknowledgements", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "series-queue-")));
  try {
    const queue = new FileSeriesConversationQueue(root, requestSchema.parse);
    const original = queued("original");
    await queue.put(original);
    const execution_request = { ...original.request, request: { ...original.request.request, expected_revision: 10, document_revision: 12 } };
    const pinned = { ...original, execution_request };
    expect(await queue.save(original,pinned)).toBe(true);
    expect(await queue.save(original,{...original,status:"cancelled"})).toBe(false);
    await expect(queue.save(pinned,{...pinned,execution_request:{...execution_request,request:{...execution_request.request,expected_revision:15}}}))
      .rejects.toThrow("series_conversation_queue_execution_changed");
    await expect(queue.save(pinned,original)).rejects.toThrow("series_conversation_queue_execution_changed");
    await expect(queue.save(pinned,{...pinned,request:{...original.request,request:{...original.request.request,message:"Changed"}}}))
      .rejects.toThrow();
    const accepted = {...pinned,status:"accepted" as const};
    expect(await queue.save(pinned,accepted)).toBe(true);
    expect(await queue.put(original)).toEqual(accepted);
    expect(await queue.listPending()).toEqual([]);
    expect(await queue.list(id("r"))).toEqual([]);
    const cancelled = queued("second");
    await queue.put(cancelled);
    expect(await queue.save(cancelled,{...cancelled,status:"cancelled"})).toBe(true);
    expect(await queue.list()).toEqual([{...cancelled,status:"cancelled"}]);
  } finally {
    await rm(root, {recursive:true,force:true});
  }
});

it("does not schedule an index reservation interrupted before the request became durable", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "series-queue-")));
  try {
    const entry = queued("interrupted");
    await writeAgentRecord(root,"series-runs-v1","series_conversation_queue",{schema_version:1,entries:[
      {family_id:entry.family_id,operation_id:entry.operation_id,task_session_id:entry.request.request.task_session_id},
    ]});
    const reopened = new FileSeriesConversationQueue(root,requestSchema.parse);
    expect(await reopened.listPending()).toEqual([]);
    expect(await reopened.put(entry)).toEqual(entry);
    expect(await reopened.listPending()).toEqual([entry]);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
