import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TaskWorkspaceRecordV1 } from "@onepix/domain";
import { FsTaskWorkspaceStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const TASK_ID = "task_01k00000000000000000000000";
const CREATED_AT = "2026-08-12T09:00:00.000Z";
const UPDATED_AT = "2026-08-12T10:00:00.000Z";

function workspace(): TaskWorkspaceRecordV1 {
  return {
    created_at: CREATED_AT,
    display_title: "春季新品短片",
    output_policy: "project",
    project_id: "project_01k00000000000000000000000",
    schema_version: 1,
    task_id: TASK_ID,
    updated_at: CREATED_AT,
  };
}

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
    name: "StorageFailure",
    retryable: false,
  });
  for (const value of forbidden) expect(String(error)).not.toContain(value);
}

describe("FsTaskWorkspaceStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await mkdtemp(join(tmpdir(), "onepix-task-workspace-"));
  });

  afterEach(async () => {
    await chmod(tasksRoot, 0o700).catch(() => undefined);
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("creates one immutable task workspace artifact", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const record = workspace();

    await store.create(record);
    await expect(store.create({ ...record, display_title: "替换" })).rejects.toMatchObject({
      name: "StorageFailure",
    });

    expect(await store.load(record.task_id)).toEqual(record);
    expect((await stat(join(tasksRoot, TASK_ID, "workspace.json"))).mode & 0o777).toBe(0o600);
  });

  it("renames only the display title and update timestamp", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const record = workspace();
    await store.create(record);

    const renamed = await store.rename(TASK_ID, "新标题", UPDATED_AT);

    expect(renamed).toEqual({
      ...record,
      display_title: "新标题",
      updated_at: UPDATED_AT,
    });
    expect(renamed.project_id).toBe(record.project_id);
    expect(renamed.output_policy).toBe("project");
  });

  it("deletes only workspace.json and preserves sibling task artifacts", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const record = workspace();
    await store.create(record);
    const sibling = join(tasksRoot, TASK_ID, "keep.txt");
    await writeFile(sibling, "keep", "utf8");

    await expect(store.delete(TASK_ID)).resolves.toBe(true);

    expect(await readFile(sibling, "utf8")).toBe("keep");
    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    await expect(store.delete(TASK_ID)).resolves.toBe(false);
  });

  it("rejects invalid writes and malformed or mismatched persisted records", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const record = workspace();
    expectStorageFailure(await captureFailure(store.create({
      ...record,
      project_id: undefined,
    } as never)));
    await store.create(record);
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    await writeFile(
      workspacePath,
      JSON.stringify({ ...record, task_id: "task_other", secret: "provider-secret" }),
      "utf8",
    );

    expectStorageFailure(
      await captureFailure(store.load(TASK_ID)),
      "provider-secret",
      workspacePath,
    );
  });

  it("rejects rename of a missing workspace", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    expectStorageFailure(await captureFailure(store.rename(TASK_ID, "新标题", UPDATED_AT)));
  });
});
