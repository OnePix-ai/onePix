import {
  link,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  taskRunSchema,
  type TaskId,
} from "@onepix/domain";
import {
  providerConfigSnapshotSchema,
  type ProviderConfigSnapshot,
} from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import {
  FsProviderSnapshotStore,
  FsTaskStore,
  type ProviderSnapshotVerifier,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const TASK_ID = "task_provider_snapshot" as TaskId;
const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 1,
});
const SNAPSHOT_FILE = "provider-snapshot.json";

const verifier: ProviderSnapshotVerifier = {
  verify(value: unknown): ProviderConfigSnapshot {
    const parsed = providerConfigSnapshotSchema.parse(value) as ProviderConfigSnapshot;
    const expected = createProviderConfigSnapshot({
      defaults: parsed.defaults,
      profiles: parsed.profiles,
      revision: parsed.revision,
      schema_version: parsed.schema_version,
    });
    if (expected.snapshot_id !== parsed.snapshot_id) {
      throw new Error("Provider snapshot digest mismatch");
    }
    return parsed;
  },
};

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

function expectStorageFailure(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "STORAGE_FAILED",
    message: "Storage operation failed",
    retryable: false,
  });
  for (const value of forbidden) {
    expect(String(error)).not.toContain(value);
  }
}

describe("FsProviderSnapshotStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-provider-snapshots-")));
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("round-trips only a digest-valid safe snapshot under the owned task", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);

    await store.saveForTask(TASK_ID, SNAPSHOT);

    await expect(store.loadForTask(TASK_ID)).resolves.toEqual(SNAPSHOT);
    expect(await readFile(join(tasksRoot, TASK_ID, SNAPSHOT_FILE), "utf8"))
      .not.toMatch(/api.?key|authorization|provider-secret/iu);
  });

  it("rejects secret-shaped snapshot input before creating task storage", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);
    const unsafe = { ...SNAPSHOT, api_key: "provider-secret" } as ProviderConfigSnapshot;

    expectStorageFailure(
      await captureFailure(store.saveForTask(TASK_ID, unsafe)),
      "provider-secret",
      tasksRoot,
    );
    await expect(realpath(join(tasksRoot, TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns missing snapshots quietly and removes them idempotently", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);

    await expect(store.loadForTask(TASK_ID)).resolves.toBeUndefined();
    await expect(store.removeForTask(TASK_ID)).resolves.toBeUndefined();
    await store.saveForTask(TASK_ID, SNAPSHOT);
    await store.removeForTask(TASK_ID);
    await expect(store.removeForTask(TASK_ID)).resolves.toBeUndefined();
    await expect(store.loadForTask(TASK_ID)).resolves.toBeUndefined();
    await expect(realpath(join(tasksRoot, TASK_ID))).resolves.toBe(join(tasksRoot, TASK_ID));
  });

  it("rejects traversal task IDs without creating files outside the owned root", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);
    const outside = join(tasksRoot, "outside.json");

    expectStorageFailure(
      await captureFailure(store.saveForTask("../outside" as TaskId, SNAPSHOT)),
      "../outside",
      tasksRoot,
    );
    await expect(readFile(outside, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed for malformed UTF-8, JSON, unknown keys, and digest mismatches", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);
    await store.saveForTask(TASK_ID, SNAPSHOT);
    const path = join(tasksRoot, TASK_ID, SNAPSHOT_FILE);

    await writeFile(path, Buffer.from([0xff, 0xfe]));
    expectStorageFailure(await captureFailure(store.loadForTask(TASK_ID)), tasksRoot);

    await writeFile(path, "{provider-secret");
    expectStorageFailure(await captureFailure(store.loadForTask(TASK_ID)), "provider-secret", tasksRoot);

    await writeFile(path, JSON.stringify({ ...SNAPSHOT, unexpected: true }));
    expectStorageFailure(await captureFailure(store.loadForTask(TASK_ID)), "unexpected");

    await writeFile(path, JSON.stringify({ ...SNAPSHOT, snapshot_id: "provider_snapshot_" + "0".repeat(64) }));
    expectStorageFailure(await captureFailure(store.loadForTask(TASK_ID)), tasksRoot);
  });

  it("refuses symlink and hard-link replacement without reading or deleting outside content", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);
    await store.saveForTask(TASK_ID, SNAPSHOT);
    const path = join(tasksRoot, TASK_ID, SNAPSHOT_FILE);
    const outside = join(tasksRoot, "outside-snapshot.json");
    const outsideBytes = "provider-secret-content";
    await writeFile(outside, outsideBytes);

    await rm(path);
    await symlink(outside, path, "file");
    expectStorageFailure(await captureFailure(store.loadForTask(TASK_ID)), outside, "provider-secret-content");

    await rm(path);
    await link(outside, path);
    expectStorageFailure(await captureFailure(store.removeForTask(TASK_ID)), outside, "provider-secret-content");
    expect(await readFile(outside, "utf8")).toBe(outsideBytes);
  });

  it("serializes concurrent save and remove in invocation order", async () => {
    const store = new FsProviderSnapshotStore(tasksRoot, verifier);

    const save = store.saveForTask(TASK_ID, SNAPSHOT);
    const remove = store.removeForTask(TASK_ID);
    await Promise.all([save, remove]);

    await expect(store.loadForTask(TASK_ID)).resolves.toBeUndefined();
  });

  it("retains a task-bound snapshot after an interrupted task is recorded", async () => {
    const snapshots = new FsProviderSnapshotStore(tasksRoot, verifier);
    const tasks = new FsTaskStore(tasksRoot);
    await snapshots.saveForTask(TASK_ID, SNAPSHOT);
    await tasks.saveRun(taskRunSchema.parse({
      created_at: "2026-07-28T01:02:03.000Z",
      pipeline_id: "fixture",
      pipeline_version: "1.0.0",
      schema_version: 1,
      status: "running",
      task_id: TASK_ID,
      updated_at: "2026-07-28T01:02:03.000Z",
    }));

    await expect(tasks.markUnfinishedInterrupted("2026-07-28T02:03:04.000Z"))
      .resolves.toEqual([TASK_ID]);

    await expect(snapshots.loadForTask(TASK_ID)).resolves.toEqual(SNAPSHOT);
  });
});
