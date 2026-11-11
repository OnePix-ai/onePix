import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAX_AGENT_ACTIVITIES,
  agentActivityEventSchema,
  agentGoalRequestSchema,
  agentSessionSchema,
  agentTraceLinkSchema,
} from "@onepix/agent-contracts";
import {
  FileAgentActivityStore,
  FileAgentSessionStore,
  FileAgentTraceStore,
  FileDocumentStore,
  recoverInterruptedAgentStoreWrites,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  AgentStoreError,
  canonicalAgentJson,
  recordFileName,
  writeAgentRecord,
} from "../src/agent-record-file.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-agent-stores-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

const sessionId = `agt_${"1".repeat(32)}`;
const goal = agentGoalRequestSchema.parse({
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 10_000,
    max_time_ms: 60_000,
    max_tool_calls: 2,
  },
  capability_requirements: ["video-generation"],
  constraints: { language: "en" },
  context_scopes: [{ id: "launch", kind: "project" }],
  desired_artifact_kinds: ["video"],
  goal: "Create a reviewed launch video.",
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});

function session(revision: number, status: "idle" | "planning" = "idle") {
  return agentSessionSchema.parse({
    agent_session_id: sessionId,
    created_at: "2026-08-05T00:00:00.000Z",
    goal_request: goal,
    revision,
    schema_version: 1,
    status,
    updated_at: `2026-08-05T00:00:0${revision}.000Z`,
  });
}

function activity(
  activityId: string,
  sequence: number,
  status: "completed" | "failed" | "interrupted" | "running" | "skipped",
) {
  return agentActivityEventSchema.parse({
    activity_id: activityId,
    agent_session_id: sessionId,
    detail: { request_count: 1 },
    ...(status === "failed"
      ? {
          error: {
            code: "provider_error",
            retryable: true,
          },
        }
      : {}),
    kind: "plan_generation",
    schema_version: 1,
    sequence,
    status,
    timestamp: `2026-08-05T00:01:${String(sequence).padStart(2, "0")}.000Z`,
  });
}

async function corruptNextFileRead(path: string): Promise<{
  readonly injected: () => boolean;
  readonly restore: () => void;
}> {
  const probe = await open(path, "r");
  const prototype = Object.getPrototypeOf(probe) as object;
  const originalRead = Reflect.get(prototype, "read") as (
    ...arguments_: unknown[]
  ) => Promise<{ readonly bytesRead: number }>;
  await probe.close();
  let injected = false;
  Reflect.set(prototype, "read", async function(
    this: unknown,
    ...arguments_: unknown[]
  ) {
    const result = await Reflect.apply(originalRead, this, arguments_);
    const [buffer, offset] = arguments_ as [Buffer, number];
    if (!injected && result.bytesRead > 0) {
      buffer[offset] = buffer[offset]! ^ 0xff;
      injected = true;
    }
    return result;
  });
  return {
    injected: () => injected,
    restore: () => {
      Reflect.set(prototype, "read", originalRead);
    },
  };
}

describe("file-backed Agent stores", () => {
  test("persists canonical 0600 session envelopes with compare-and-swap", async () => {
    const store = new FileAgentSessionStore(root);
    expect(await store.save(session(0), null)).toBe(true);
    expect(await store.save(session(1, "planning"), 0)).toBe(true);
    expect(await store.save(session(1), 0)).toBe(false);
    await expect(store.get(sessionId)).resolves.toEqual(session(1, "planning"));

    const directory = join(root, "agent-sessions");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = join(directory, fileName!);
    const bytes = await readFile(path, "utf8");
    expect(bytes.endsWith("\n")).toBe(true);
    expect(bytes.slice(0, -1)).not.toMatch(/\n|  /u);
    expect(Object.keys(JSON.parse(bytes))).toEqual(["digest", "record", "schema_version"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("round-trips a failed session with only a bounded diagnostic", async () => {
    const expected = agentSessionSchema.parse({
      ...session(0),
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      status: "failed",
    });
    const store = new FileAgentSessionStore(root);

    await expect(store.save(expected, null)).resolves.toBe(true);
    await expect(store.get(sessionId)).resolves.toEqual(expected);

    const bytes = await readFile(
      join(root, "agent-sessions", recordFileName(sessionId)),
      "utf8",
    );
    expect(bytes).toContain('"reason":"provider_request_failed"');
    expect(bytes).not.toContain("sk-secret-value");
  });

  test("retries one transient record read before quarantining a valid session", async () => {
    const store = new FileAgentSessionStore(root);
    const expected = session(0);
    await store.save(expected, null);
    const directory = join(root, "agent-sessions");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const fault = await corruptNextFileRead(join(directory, fileName!));
    try {
      await expect(store.get(sessionId)).resolves.toEqual(expected);
      expect(fault.injected()).toBe(true);
      expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(false);
    } finally {
      fault.restore();
    }
  });

  test("retries one transient record read while listing sessions for recovery", async () => {
    const store = new FileAgentSessionStore(root);
    const expected = session(0);
    await store.save(expected, null);
    const directory = join(root, "agent-sessions");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const fault = await corruptNextFileRead(join(directory, fileName!));
    try {
      await expect(store.list()).resolves.toEqual([expected]);
      expect(fault.injected()).toBe(true);
      expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(false);
    } finally {
      fault.restore();
    }
  });

  test("serializes concurrent approval claims and rejects invalid identifiers", async () => {
    const store = new FileAgentSessionStore(root);
    await store.save(session(0), null);
    const claims = await Promise.all([
      store.save(session(1, "planning"), 0),
      store.save(session(1, "planning"), 0),
    ]);

    expect(claims.sort()).toEqual([false, true]);
    await expect(store.get("../../escape")).rejects.toThrow("invalid_identifier");
  });

  test("lists validated sessions in deterministic identifier order for recovery", async () => {
    const store = new FileAgentSessionStore(root);
    const secondId = `agt_${"2".repeat(32)}`;
    const second = agentSessionSchema.parse({
      ...session(0),
      agent_session_id: secondId,
    });
    await store.save(second, null);
    await store.save(session(0), null);

    await expect(store.list()).resolves.toEqual([session(0), second]);
  });

  test("keeps trace links immutable and idempotent", async () => {
    const store = new FileAgentTraceStore(root);
    const event = agentTraceLinkSchema.parse({
      agent_session_id: sessionId,
      bundle_digest: "a".repeat(64),
      pipeline_task_id: "task_agent_pipeline",
      plan_id: `pln_${"2".repeat(32)}`,
      schema_version: 1,
      type: "agent.pipeline-linked",
    });

    await store.append(event);
    await store.append(event);
    await expect(store.append({ ...event, bundle_digest: "b".repeat(64) }))
      .rejects.toThrow("immutable_trace_conflict");
    await expect(store.get(sessionId)).resolves.toEqual(event);
  });

  test("Agent activity journals create, replace, and isolate session snapshots", async () => {
    const store = new FileAgentActivityStore(root);
    const secondSessionId = `agt_${"2".repeat(32)}`;

    await expect(store.append(activity("plan", 1, "running"))).resolves.toMatchObject({
      activities: [activity("plan", 1, "running")],
      agent_session_id: sessionId,
      last_sequence: 1,
    });
    await store.append(activity("validation", 2, "completed"));
    await expect(store.append(activity("plan", 3, "completed"))).resolves.toMatchObject({
      activities: [
        activity("validation", 2, "completed"),
        activity("plan", 3, "completed"),
      ],
      last_sequence: 3,
    });
    await store.append({
      ...activity("other-plan", 1, "completed"),
      agent_session_id: secondSessionId,
    });

    await expect(store.get(sessionId)).resolves.toMatchObject({
      activities: [
        activity("validation", 2, "completed"),
        activity("plan", 3, "completed"),
      ],
      agent_session_id: sessionId,
      last_sequence: 3,
    });
    await expect(store.get(secondSessionId)).resolves.toMatchObject({
      agent_session_id: secondSessionId,
      last_sequence: 1,
    });
  });

  test("Agent activity journals reject stale sequences and terminal regression", async () => {
    const store = new FileAgentActivityStore(root);
    await store.append(activity("plan", 1, "running"));

    await expect(store.append(activity("validation", 1, "completed")))
      .rejects.toMatchObject({ code: "stale_activity_sequence" });
    await store.append(activity("plan", 2, "completed"));
    await expect(store.append(activity("plan", 3, "running")))
      .rejects.toMatchObject({ code: "terminal_activity_regression" });
  });

  test("Agent activity journals enforce the unique activity bound", async () => {
    const store = new FileAgentActivityStore(root);
    for (let index = 1; index <= MAX_AGENT_ACTIVITIES; index += 1) {
      await store.append(activity(`activity-${index}`, index, "completed"));
    }

    await expect(store.append(activity(
      "activity-overflow",
      MAX_AGENT_ACTIVITIES + 1,
      "completed",
    ))).rejects.toMatchObject({ code: "activity_limit_exceeded" });
  }, 15_000);

  test("Agent activity journals interrupt all open activities with new sequences", async () => {
    const store = new FileAgentActivityStore(root);
    await store.append(activity("request", 1, "completed"));
    await store.append(activity("knowledge", 2, "running"));
    await store.append(activity("retrieval", 3, "running"));

    await expect(store.interruptOpen(
      sessionId,
      "2026-08-05T00:02:00.000Z",
    )).resolves.toMatchObject({
      activities: [
        activity("request", 1, "completed"),
        {
          activity_id: "knowledge",
          sequence: 4,
          status: "interrupted",
          timestamp: "2026-08-05T00:02:00.000Z",
        },
        {
          activity_id: "retrieval",
          sequence: 5,
          status: "interrupted",
          timestamp: "2026-08-05T00:02:00.000Z",
        },
      ],
      last_sequence: 5,
    });
    await expect(store.interruptOpen(
      `agt_${"3".repeat(32)}`,
      "2026-08-05T00:02:00.000Z",
    )).resolves.toBeUndefined();
  });

  test("Agent activity journals retain historical telemetry while interrupting current work", async () => {
    const store = new FileAgentActivityStore(root);
    const running = activity("planning", 1, "running");
    const retired = {
      ...activity("retired-telemetry", 2, "running"),
      kind: "memory_loading",
      detail: { item_count: 0, scopes: [] },
    };
    const original = { activities: [running, retired], agent_session_id: sessionId, last_sequence: 2, schema_version: 1 };
    await writeAgentRecord(root, "agent-activities", sessionId, original);
    await expect(store.get(sessionId)).resolves.toEqual(original);

    const timestamp = "2026-08-05T00:02:00.000Z";
    await expect(store.interruptOpen(sessionId, timestamp)).resolves.toEqual({
      ...original,
      last_sequence: 3,
      activities: [retired, { ...running, sequence: 3, status: "interrupted", timestamp }],
    });
  });

  test("Agent activity journals reject forged strict records", async () => {
    const store = new FileAgentActivityStore(root);
    await store.append(activity("plan", 1, "completed"));
    const path = join(root, "agent-activities", recordFileName(sessionId));
    const envelope = JSON.parse(await readFile(path, "utf8")) as {
      digest: string;
      record: Record<string, unknown>;
    };
    envelope.record.unexpected = true;
    envelope.digest = createHash("sha256")
      .update(canonicalAgentJson(envelope.record), "utf8")
      .digest("hex");
    await writeFile(path, `${canonicalAgentJson(envelope)}\n`, { mode: 0o600 });

    await expect(store.get(sessionId)).rejects.toThrow();
    expect((await readdir(join(root, "agent-activities")))
      .some((name) => name.endsWith(".bad"))).toBe(true);
  });

  test("deletes every stored chunk for one public document identifier", async () => {
    const store = new FileDocumentStore(root);
    const document = (id: string, documentId: string, content: string) => ({
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: `${documentId}.md`,
      document_id: documentId,
      id,
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "a".repeat(64),
    });
    await store.put(document("agent-document.chunk-0001", "agent-document", "first"));
    await store.put(document("agent-document.chunk-0002", "agent-document", "second"));
    await store.put(document("other-document.chunk-0001", "other-document", "other"));

    await expect(store.deleteDocument("agent-document")).resolves.toBe(true);
    await expect(store.get("agent-document.chunk-0001")).resolves.toBeUndefined();
    await expect(store.get("agent-document.chunk-0002")).resolves.toBeUndefined();
    await expect(store.get("other-document.chunk-0001")).resolves.toBeDefined();
    await expect(store.deleteDocument("agent-document")).resolves.toBe(false);
  });

  test("deletes only exact library-owned projections across revisions and scopes", async () => {
    const store = new FileDocumentStore(root);
    const document = (
      documentId: string,
      content: string,
      scope: "user:global" | "user:local" | `project:${string}` = "user:local",
    ) => ({
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: `${documentId}.md`,
      document_id: documentId,
      id: `${documentId}.chunk-0001`,
      schema_version: 1 as const,
      scope,
      source_sha256: "a".repeat(64),
    });
    const foreign = document("managed-note", "foreign exact-id import");
    const first = document("managed-note.r0", "revision zero", "user:global");
    const second = document("managed-note.r12", "revision twelve", "project:owned");
    await store.put(foreign);
    await store.putManagedDocumentProjection({
      documents: [first],
      record_id: "managed-note",
      revision: 0,
      scope: "user:global",
    });
    await store.putManagedDocumentProjection({
      documents: [second],
      record_id: "managed-note",
      revision: 12,
      scope: "project:owned",
    });

    await expect(store.deleteManagedDocumentProjections("managed-note")).resolves.toBe(true);
    await expect(store.get(first.id)).resolves.toBeUndefined();
    await expect(store.get(second.id)).resolves.toBeUndefined();
    await expect(store.get(foreign.id)).resolves.toEqual(foreign);
    await expect(store.deleteManagedDocumentProjections("managed-note")).resolves.toBe(false);
    await expect(store.putManagedDocumentProjection({
      documents: [first],
      record_id: "managed-note",
      revision: Number.MAX_SAFE_INTEGER + 1,
      scope: "user:global",
    })).rejects.toThrow("invalid_document_projection");
  });

  test("persists registration before writes and cleans an interrupted projection after restart", async () => {
    const content = "interrupted";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "interrupted.md",
      document_id: "interrupted.r0",
      id: "interrupted.r0.chunk-0001",
      schema_version: 1 as const,
      scope: "user:global" as const,
      source_sha256: "a".repeat(64),
    };
    const store = new FileDocumentStore(root, {
      beforeManagedProjectionWrite: async () => { throw new Error("simulated_crash"); },
    });
    await expect(store.putManagedDocumentProjection({
      documents: [document],
      record_id: "interrupted",
      revision: 0,
      scope: "user:global",
    })).rejects.toThrow("storage_failed");

    const restarted = new FileDocumentStore(root);
    await expect(restarted.deleteManagedDocumentProjections("interrupted")).resolves.toBe(false);
    await expect(restarted.deleteManagedDocumentProjections("interrupted")).resolves.toBe(false);
  });

  test("rolls back a published chunk when put reports failure with ownership", async () => {
    const content = "published before durability failure";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "failed-owned.md",
      document_id: "failed-owned.r0",
      id: "failed-owned.r0.chunk-0001",
      schema_version: 1 as const,
      scope: "user:global" as const,
      source_sha256: "a".repeat(64),
    };
    let store: FileDocumentStore;
    store = new FileDocumentStore(root, {
      managedProjectionPutOwned: async (candidate) => {
        const published = await store.putOwned(candidate);
        if (published.status !== "created") return published;
        return {
          error: new AgentStoreError("storage_failed"),
          ownership: published.ownership,
          status: "failed" as const,
        };
      },
    });

    await expect(store.putManagedDocumentProjection({
      documents: [document],
      record_id: "failed-owned",
      revision: 0,
      scope: "user:global",
    })).rejects.toThrow("storage_failed");
    await expect(store.get(document.id)).resolves.toBeUndefined();
    await expect(store.deleteManagedDocumentProjections("failed-owned")).resolves.toBe(false);
  });

  test("fails closed on a corrupt managed projection index", async () => {
    const content = "indexed chunk must survive index corruption";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "corrupt-index.md",
      document_id: "corrupt-index.r0",
      id: "corrupt-index.r0.chunk-0001",
      schema_version: 1 as const,
      scope: "user:global" as const,
      source_sha256: "a".repeat(64),
    };
    const store = new FileDocumentStore(root);
    await store.putManagedDocumentProjection({
      documents: [document],
      record_id: "corrupt-index",
      revision: 0,
      scope: "user:global",
    });
    await writeFile(join(
      root,
      "managed-library-document-projections",
      recordFileName("corrupt-index.r0"),
    ), "{}", { mode: 0o600 });

    await expect(store.deleteManagedDocumentProjections("corrupt-index"))
      .rejects.toThrow("record_quarantined");
    await expect(store.get(document.id)).resolves.toEqual(document);
  });

  test("fails closed if the repository root is replaced during projection deletion", async () => {
    const movedRoot = `${root}-family-delete-observed`;
    const content = "original";
    const replacementContent = "replacement";
    const document = (value: string) => ({
      content: value,
      content_sha256: createHash("sha256").update(value, "utf8").digest("hex"),
      display_label: "root-replacement.md",
      document_id: "root-replacement.r0",
      id: "root-replacement.r0.chunk-0001",
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "a".repeat(64),
    });
    let replaced = false;
    const store = new FileDocumentStore(root, {
      beforeOwnedDelete: async () => {
        if (replaced) return;
        replaced = true;
        await rename(root, movedRoot);
        await mkdir(root);
        await new FileDocumentStore(root).put(document(replacementContent));
      },
    });
    await store.putManagedDocumentProjection({
      documents: [document(content)],
      record_id: "root-replacement",
      revision: 0,
      scope: "user:local",
    });

    try {
      await expect(store.deleteManagedDocumentProjections("root-replacement")).rejects.toThrow(
        "storage_failed",
      );
      await expect(new FileDocumentStore(root).get(document(content).id)).resolves.toMatchObject({
        content: replacementContent,
      });
    } finally {
      await rm(movedRoot, { force: true, recursive: true });
    }
  });

  test("deletes an exact repository-owned document chunk by receipt", async () => {
    const store = new FileDocumentStore(root);
    const content = "owned chunk";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "owned.md",
      document_id: "owned-document",
      id: "owned-document.chunk-0001",
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "b".repeat(64),
    };
    const outcome = await store.putOwned(document);
    if (outcome.status !== "created") throw outcome.error;
    expect(await readdir(root)).not.toContain(".onepix-owned-delete");

    const receipt = store.createReceipt(document.document_id, [outcome.ownership]);
    expect(() => store.createReceipt(document.document_id, [outcome.ownership]))
      .toThrowError("invalid_ownership");
    expect(Object.keys(receipt)).toEqual([]);
    expect(JSON.stringify(receipt)).toBe("{}");
    expect(Reflect.ownKeys(receipt)).toEqual([]);
    expect(() => structuredClone(receipt)).not.toThrow();
    await expect(store.deleteIfOwned(structuredClone(receipt))).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    await expect(store.deleteIfOwned(Object.freeze(Object.create(null)))).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    const otherStore = new FileDocumentStore(root);
    await expect(otherStore.deleteIfOwned(receipt)).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    await expect(() => otherStore.createReceipt(document.document_id, [outcome.ownership]))
      .toThrowError("invalid_ownership");
    await expect(store.get(document.id)).resolves.toEqual(document);
    await expect(store.deleteIfOwned(receipt)).resolves.toBe(true);
    await expect(store.deleteIfOwned(receipt)).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    await expect(store.get(document.id)).resolves.toBeUndefined();
  });

  test("claims a document receipt before awaiting exact chunk deletion", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const deleteEntries: string[] = [];
    const store = new FileDocumentStore(root, {
      beforeOwnedDelete: async (identifier) => {
        deleteEntries.push(identifier);
        entered.resolve();
        await release.promise;
      },
    });
    const content = "concurrent owned chunk";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "concurrent.md",
      document_id: "concurrent-document",
      id: "concurrent-document.chunk-0001",
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "e".repeat(64),
    };
    const outcome = await store.putOwned(document);
    if (outcome.status !== "created") throw outcome.error;
    const receipt = store.createReceipt(document.document_id, [outcome.ownership]);

    const first = store.deleteIfOwned(receipt);
    await entered.promise;
    let secondStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const second = store.deleteIfOwned(receipt);
    void second.then(
      () => { secondStatus = "fulfilled"; },
      () => { secondStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondStatus).toBe("rejected");
      expect(deleteEntries).toEqual([document.id]);
    } finally {
      release.resolve();
    }

    await expect(first).resolves.toBe(true);
    await expect(second).rejects.toMatchObject({ code: "invalid_ownership" });
    await expect(store.deleteIfOwned(receipt)).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    expect(deleteEntries).toEqual([document.id]);
  });

  test("races only one retry over the exact chunks retained by partial cleanup", async () => {
    const retryEntered = Promise.withResolvers<void>();
    const retryRelease = Promise.withResolvers<void>();
    const attempts: string[] = [];
    let failMiddle = true;
    let pauseRetry = false;
    const store = new FileDocumentStore(root, {
      beforeOwnedDelete: async (identifier) => {
        attempts.push(identifier);
        if (identifier.endsWith("0002") && failMiddle) {
          failMiddle = false;
          throw new Error("transient cleanup failure");
        }
        if (identifier.endsWith("0002") && pauseRetry) {
          retryEntered.resolve();
          await retryRelease.promise;
        }
      },
    });
    const ownerships: Array<Parameters<FileDocumentStore["createReceipt"]>[1][number]> = [];
    for (const [index, content] of ["first", "second", "third"].entries()) {
      const identifier = `partial-document.chunk-${String(index + 1).padStart(4, "0")}`;
      const outcome = await store.putOwned({
        content,
        content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        display_label: "partial.md",
        document_id: "partial-document",
        id: identifier,
        schema_version: 1,
        scope: "user:local",
        source_sha256: "f".repeat(64),
      });
      if (outcome.status !== "created") throw outcome.error;
      ownerships.push(outcome.ownership);
    }
    const receipt = store.createReceipt("partial-document", ownerships);

    await expect(store.deleteIfOwned(receipt)).rejects.toMatchObject({
      code: "storage_failed",
    });
    expect(attempts.map((identifier) => identifier.slice(-4)))
      .toEqual(["0003", "0002", "0001"]);
    await expect(store.get("partial-document.chunk-0001")).resolves.toBeUndefined();
    await expect(store.get("partial-document.chunk-0002")).resolves.toBeDefined();
    await expect(store.get("partial-document.chunk-0003")).resolves.toBeUndefined();

    pauseRetry = true;
    const firstRetry = store.deleteIfOwned(receipt);
    await retryEntered.promise;
    let secondRetryStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const secondRetry = store.deleteIfOwned(receipt);
    void secondRetry.then(
      () => { secondRetryStatus = "fulfilled"; },
      () => { secondRetryStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondRetryStatus).toBe("rejected");
      expect(attempts.map((identifier) => identifier.slice(-4)))
        .toEqual(["0003", "0002", "0001", "0002"]);
    } finally {
      retryRelease.resolve();
    }

    await expect(firstRetry).resolves.toBe(true);
    await expect(secondRetry).rejects.toMatchObject({ code: "invalid_ownership" });
    await expect(store.deleteIfOwned(receipt)).rejects.toMatchObject({
      code: "invalid_ownership",
    });
    await expect(store.get("partial-document.chunk-0002")).resolves.toBeUndefined();
  });

  test("preserves a replacement document and compensates remaining owned chunks", async () => {
    const store = new FileDocumentStore(root);
    const makeDocument = (id: string, content: string) => ({
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "multi.md",
      document_id: "multi-document",
      id,
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "c".repeat(64),
    });
    const first = await store.putOwned(makeDocument("multi-document.chunk-0001", "first"));
    const second = await store.putOwned(makeDocument("multi-document.chunk-0002", "second"));
    if (first.status !== "created" || second.status !== "created") {
      throw new Error("fixture ownership unavailable");
    }
    const firstPath = join(
      root,
      "agent-documents",
      recordFileName("multi-document.chunk-0001"),
    );
    const movedOwned = `${firstPath}.owned`;
    const replacementBytes = "replacement-document-bytes";
    await rename(firstPath, movedOwned);
    await writeFile(firstPath, replacementBytes);

    await expect(store.deleteIfOwned(store.createReceipt(
      "multi-document",
      [first.ownership, second.ownership],
    ))).resolves.toBe(true);
    await expect(readFile(firstPath, "utf8")).resolves.toBe(replacementBytes);
    await expect(store.get("multi-document.chunk-0002")).resolves.toBeUndefined();
    await expect(readFile(movedOwned)).resolves.toBeDefined();
  });

  test("returns no ownership for a preexisting document conflict", async () => {
    const store = new FileDocumentStore(root);
    const content = "preexisting";
    const document = {
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      display_label: "preexisting.md",
      document_id: "preexisting-document",
      id: "preexisting-document.chunk-0001",
      schema_version: 1 as const,
      scope: "user:local" as const,
      source_sha256: "d".repeat(64),
    };
    await store.put(document);

    const outcome = await store.putOwned({ ...document, display_label: "replacement.md" });

    expect(outcome.status).toBe("failed");
    expect(outcome.ownership).toBeUndefined();
    await expect(store.get(document.id)).resolves.toEqual(document);
  });

  test("quarantines interrupted temporary files during recovery", async () => {
    const store = new FileAgentSessionStore(root);
    await store.save(session(0), null);
    const directory = join(root, "agent-sessions");
    await writeFile(
      join(directory, ".r1111111111111111111111111111111111111111111111111111111111.json.fixture.tmp"),
      "partial",
      { mode: 0o600 },
    );

    await expect(recoverInterruptedAgentStoreWrites(root)).resolves.toEqual({ quarantined: 1 });
    expect((await readdir(directory)).some((name) => name.endsWith(".tmp"))).toBe(false);
  });
});
