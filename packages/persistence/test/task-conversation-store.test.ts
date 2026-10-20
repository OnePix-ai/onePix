import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  taskConversationEventSchema,
  type TaskConversationEventV1,
} from "@onepix/domain";
import { FileTaskConversationStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeAgentRecord } from "../src/agent-record-file.js";

let root: string;
const taskSessionId = `task_session_${"a".repeat(26)}`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-task-conversations-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

function event(sequence: number, suffix: string): TaskConversationEventV1 {
  return taskConversationEventSchema.parse({
    event_id: `task_session_event_${suffix.repeat(26)}`,
    payload: { message: `message ${sequence}`, type: "user.message" },
    schema_version: 2,
    sequence,
    task_session_id: taskSessionId,
    timestamp: `2026-09-02T00:00:0${sequence}.000Z`,
  });
}

describe("FileTaskConversationStore", () => {
  it("appends monotonically, pages by cursor, and treats duplicate event ids idempotently", async () => {
    const journal = new FileTaskConversationStore(root);
    const first = event(0, "a");
    const second = event(1, "b");

    await expect(journal.append(first, null)).resolves.toMatchObject({
      appended: true,
      event: first,
    });
    await expect(journal.append(first, 0)).resolves.toMatchObject({
      appended: false,
      event: first,
    });
    await journal.append(second, 0);
    await expect(journal.page(taskSessionId, { limit: 1 })).resolves.toEqual({
      items: [first],
      next_cursor: 0,
    });
    await expect(journal.page(taskSessionId, {
      after_sequence: 0,
      limit: 1,
    })).resolves.toEqual({ items: [second] });
  });

  it("rejects stale sequence claims and conflicting reuse of an event id", async () => {
    const journal = new FileTaskConversationStore(root);
    const first = event(0, "a");
    await journal.append(first, null);

    await expect(journal.append(event(1, "b"), null)).rejects.toMatchObject({
      code: "TASK_CONVERSATION_CONFLICT",
    });
    await expect(journal.append(taskConversationEventSchema.parse({
      ...first,
      payload: { message: "conflict", type: "user.message" },
    }), 0)).rejects.toMatchObject({ code: "TASK_CONVERSATION_ID_CONFLICT" });
  });

  it("serializes concurrent appends from different store instances", async () => {
    const firstStore = new FileTaskConversationStore(root);
    const secondStore = new FileTaskConversationStore(root);
    await firstStore.append(event(0, "a"), null);

    const outcomes = await Promise.allSettled([
      firstStore.append(event(1, "b"), 0),
      secondStore.append(event(1, "c"), 0),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
  });

  it("repairs an interrupted append whose chunk committed before its head", async () => {
    const journal = new FileTaskConversationStore(root);
    const first = event(0, "a");
    const second = event(1, "b");
    await journal.append(first, null);
    const recordId = `${taskSessionId}:chunk:00000000`;
    await writeAgentRecord(root, "task-conversations", recordId, {
      chunk_index: 0,
      events: [first, second],
      record_id: recordId,
      schema_version: 1,
      task_session_id: taskSessionId,
      type: "chunk",
    });

    await expect(journal.append(second, 0)).resolves.toEqual({
      appended: false,
      event: second,
    });
    await expect(journal.page(taskSessionId)).resolves.toEqual({
      items: [first, second],
    });
  });
});
