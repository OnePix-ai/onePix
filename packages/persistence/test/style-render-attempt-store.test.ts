import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FileStyleRenderAttemptStore } from "../src/style-render-attempt-store.js";
import * as records from "../src/agent-record-file.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const task = `task_${"s".repeat(26)}`;
const ref = (letter: string) => ({ schema_version: 1 as const, task_id: task, id: `res_${letter.repeat(26)}`, digest: letter.repeat(64) });
const budget = {
  schema_version: 1 as const, id: "style_render_budget_preview", task_id: task, scope: { kind: "global" as const },
  parent: { kind: "representative" as const, id: "resource_operation_preview", digest: "a".repeat(64) },
  policy_version: 1 as const, created_at: "2026-09-08T00:00:00Z", max_attempts: 2, max_bytes: 1000, max_duration_ms: 2000,
};
const attempt = {
  schema_version: 1 as const, plane_id: "shot_1_title", binding_digest: "b".repeat(64), request: ref("c"),
  request_id: `render_${"a".repeat(26)}`, correlation_id: `correlation_${"a".repeat(26)}`,
  max_bytes: 500, max_duration_ms: 1000,
};
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "onepix-style-attempt-")); roots.push(root);
  return { root, store: new FileStyleRenderAttemptStore(root) };
}

it("retains original requests, spent reservations and terminal evidence across restart", async () => {
  const { root, store } = await setup();
  await store.admit(budget);
  const first = await store.reserve(budget, attempt);
  expect(first.status).toBe("reserved");
  expect(first.attempt.request_id).toBe(attempt.request_id);
  const restarted = new FileStyleRenderAttemptStore(root);
  expect(await restarted.lookup(budget, attempt.plane_id, attempt.binding_digest)).toEqual(first.attempt);
  expect((await restarted.reserve(budget, attempt)).status).toBe("existing");
  await expect(restarted.reserve(budget, { ...attempt, request_id: `render_${"b".repeat(26)}` })).rejects.toThrow(/conflict/);
  const terminal = ref("d");
  const completed = await restarted.complete(budget, attempt, terminal);
  expect(completed.terminal).toEqual(terminal);
  expect(await new FileStyleRenderAttemptStore(root).complete(budget, attempt, terminal)).toEqual(completed);
  await expect(store.complete(budget, attempt, ref("e"))).rejects.toThrow(/conflict/);
  const second = { ...attempt, plane_id: "shot_1_caption", request: ref("e"), request_id: `render_${"b".repeat(26)}`, correlation_id: `correlation_${"b".repeat(26)}` };
  expect((await store.reserve(budget, second)).status).toBe("reserved");
  await expect(restarted.reserve(budget, { ...second, plane_id: "shot_2_caption" })).rejects.toThrow(/budget/);
  await expect(restarted.admit({ ...budget, max_attempts: 3 })).rejects.toThrow(/conflict/);
});

it("rereads an existing exact style budget without taking a write lease or changing its spent attempts", async () => {
  const { root, store } = await setup();
  await store.admit(budget);
  const reserved = await store.reserve(budget, attempt);
  await store.complete(budget, attempt, ref("d"));
  const directory = await records.agentRecordNamespaceReference(root, "style-render-attempts-v1");
  const path = join(directory.path, records.recordFileName(budget.id)), before = await readFile(path);
  const lease = vi.spyOn(records, "withAgentRecordLease").mockRejectedValue(new Error("Unexpected write lease for original style budget"));
  try {
    const restarted = new FileStyleRenderAttemptStore(root), found = await restarted.admit(budget);
    expect(found).toEqual(budget);
    found.max_bytes++;
    expect(await restarted.admit(budget)).toEqual(budget);
    expect(await restarted.lookup(budget, attempt.plane_id, attempt.binding_digest)).toEqual({ ...reserved.attempt, terminal: ref("d") });
    await expect(restarted.admit({ ...budget, parent: { ...budget.parent, digest: "f".repeat(64) } })).rejects.toThrow(/conflict/);
    expect(await readFile(path)).toEqual(before);
    expect(lease).not.toHaveBeenCalled();
  } finally { lease.mockRestore(); }
});

it("reserves atomically across owners and counts unknown attempts against byte and time bounds", async () => {
  const { root, store } = await setup();
  const limited = { ...budget, max_attempts: 8, max_bytes: 600, max_duration_ms: 1500 };
  await store.admit(limited);
  const outcomes = await Promise.allSettled([
    store.reserve(limited, attempt),
    new FileStyleRenderAttemptStore(root).reserve(limited, { ...attempt, plane_id: "other", request_id: `render_${"b".repeat(26)}` }),
  ]);
  expect(outcomes.filter(value => value.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter(value => value.status === "rejected")).toHaveLength(1);
  const found = await store.lookup(limited, attempt.plane_id, attempt.binding_digest);
  const remaining = found ? "other" : attempt.plane_id;
  await expect(store.reserve(limited, { ...attempt, plane_id: remaining, max_bytes: 100, max_duration_ms: 501 })).rejects.toThrow(/budget/);
});

it("rejects missing admission, changed parent or plane binding and foreign task evidence", async () => {
  const { store } = await setup();
  await expect(store.reserve(budget, attempt)).rejects.toThrow(/admission/);
  await store.admit(budget); await store.reserve(budget, attempt);
  await expect(store.lookup({ ...budget, parent: { ...budget.parent, digest: "f".repeat(64) } }, attempt.plane_id, attempt.binding_digest)).rejects.toThrow(/conflict/);
  await expect(store.lookup(budget, attempt.plane_id, "a".repeat(64))).rejects.toThrow(/conflict/);
  await expect(store.complete(budget, attempt, { ...ref("d"), task_id: `task_${"z".repeat(26)}` })).rejects.toThrow(/task/);
  await expect(store.reserve(budget, { ...attempt, plane_id: "foreign", request: { ...ref("c"), task_id: `task_${"z".repeat(26)}` } })).rejects.toThrow(/task/);
});
