import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  taskRunSchema,
  type TaskId,
  type TaskStatus,
} from "@onepix/domain";
import {
  FsHistoryDeletion,
  FsTaskStore,
  type HistoryDeletionFileSystem,
  type HistoryDeletionIndex,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SIGNAL = new AbortController().signal;
const CREATED_AT = "2026-08-04T08:00:00.000Z";

async function createTask(
  tasksRoot: string,
  taskId: TaskId,
  status: TaskStatus,
): Promise<void> {
  await new FsTaskStore(tasksRoot).saveRun(taskRunSchema.parse({
    created_at: CREATED_AT,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: CREATED_AT,
  }));
  await writeFile(join(tasksRoot, taskId, "payload.bin"), "payload");
}

describe("FsHistoryDeletion", () => {
  let sandbox = "";
  let tasksRoot = "";

  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), "onepix-history-delete-")));
    tasksRoot = join(sandbox, "tasks");
    await mkdir(tasksRoot);
  });

  afterEach(async () => {
    await rm(sandbox, { force: true, recursive: true });
  });

  for (const status of ["completed", "failed", "cancelled", "interrupted"] as const) {
    it(`atomically deletes ${status} tasks and removes the index entry`, async () => {
      const taskId = `task_delete_${status}` as TaskId;
      await createTask(tasksRoot, taskId, status);
      const removed: TaskId[] = [];
      const deletion = new FsHistoryDeletion(tasksRoot, {
        index: { removeFromIndex: async (id) => void removed.push(id) },
        nextTrashId: () => "trash_0001",
      });

      await expect(deletion.delete(taskId, SIGNAL)).resolves.toEqual({
        schema_version: 1,
        status: "deleted",
        task_id: taskId,
      });
      await expect(access(join(tasksRoot, taskId))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(removed).toEqual([taskId]);
      expect(await readdir(join(tasksRoot, ".trash"))).toEqual([]);
      await expect(deletion.delete(taskId, SIGNAL)).resolves.toEqual({
        schema_version: 1,
        status: "deleted",
        task_id: taskId,
      });
      expect(removed).toEqual([taskId]);
    });
  }

  it("rejects pending, running, unknown, and symlink task directories", async () => {
    const pending = "task_delete_pending" as TaskId;
    const running = "task_delete_running" as TaskId;
    await createTask(tasksRoot, pending, "pending");
    await createTask(tasksRoot, running, "running");
    const deletion = new FsHistoryDeletion(tasksRoot);

    for (const taskId of [pending, running, "task_delete_unknown" as TaskId]) {
      await expect(deletion.delete(taskId, SIGNAL)).rejects.toMatchObject({
        code: "STORAGE_FAILED",
        retryable: false,
      });
    }
    const outside = join(sandbox, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "keep");
    const linked = "task_delete_symlink" as TaskId;
    await symlink(outside, join(tasksRoot, linked));
    await expect(deletion.delete(linked, SIGNAL)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(await access(join(outside, "keep.txt")).then(() => true)).toBe(true);
  });

  it("rolls the task directory back when index removal fails", async () => {
    const taskId = "task_delete_index_failure" as TaskId;
    await createTask(tasksRoot, taskId, "completed");
    const index: HistoryDeletionIndex = {
      async removeFromIndex() {
        throw new Error("index failed");
      },
    };
    const deletion = new FsHistoryDeletion(tasksRoot, {
      index,
      nextTrashId: () => "trash_index_failure",
    });

    await expect(deletion.delete(taskId, SIGNAL)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(await access(join(tasksRoot, taskId)).then(() => true)).toBe(true);
    expect(await readdir(join(tasksRoot, ".trash"))).toEqual([]);
  });

  it("does not touch the task when the atomic trash rename fails", async () => {
    const taskId = "task_delete_rename_failure" as TaskId;
    await createTask(tasksRoot, taskId, "completed");
    const filesystem: Partial<HistoryDeletionFileSystem> = {
      async rename() {
        throw new Error("rename failed");
      },
    };
    const deletion = new FsHistoryDeletion(tasksRoot, { filesystem });

    await expect(deletion.delete(taskId, SIGNAL)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(await access(join(tasksRoot, taskId)).then(() => true)).toBe(true);
  });

  it("retains cleanup failures in private trash and retries them at startup", async () => {
    const taskId = "task_delete_cleanup_retry" as TaskId;
    await createTask(tasksRoot, taskId, "completed");
    let cleanupAttempts = 0;
    const filesystem: Partial<HistoryDeletionFileSystem> = {
      rename,
      async removeTree() {
        cleanupAttempts += 1;
        throw new Error("cleanup failed");
      },
    };
    const deletion = new FsHistoryDeletion(tasksRoot, {
      filesystem,
      nextTrashId: () => "trash_cleanup_retry",
    });

    await expect(deletion.delete(taskId, SIGNAL)).resolves.toMatchObject({
      status: "deleted",
    });
    expect(cleanupAttempts).toBe(1);
    expect(await readdir(join(tasksRoot, ".trash"))).toEqual([
      `${taskId}-trash_cleanup_retry`,
    ]);

    const outside = join(sandbox, "outside-cleanup.txt");
    await writeFile(outside, "keep");
    await symlink(outside, join(tasksRoot, ".trash", "stale-link"));
    await expect(new FsHistoryDeletion(tasksRoot).cleanupTrash(SIGNAL)).resolves.toEqual({
      removed: 2,
      schema_version: 1,
    });
    expect(await readdir(join(tasksRoot, ".trash"))).toEqual([]);
    expect(await readFile(outside, "utf8")).toBe("keep");
  });

  it("commits History deletion before workspace and resource-usage cleanup", async () => {
    const taskId = "task_delete_resource_usage" as TaskId;
    await createTask(tasksRoot, taskId, "completed");
    const order: string[] = [];
    const deletion = new FsHistoryDeletion(tasksRoot, {
      cleanup: {
        async deleteResourceUsage(id) {
          order.push(`usage:${id}`);
        },
        async deleteWorkspace(id) {
          order.push(`workspace:${id}`);
        },
      },
      index: {
        async removeFromIndex(id) {
          order.push(`commit:${id}`);
        },
      },
      nextTrashId: () => "trash_resource_usage",
    });

    await expect(deletion.delete(taskId, SIGNAL)).resolves.toEqual({
      schema_version: 1,
      status: "deleted",
      task_id: taskId,
    });
    expect(order).toEqual([
      `commit:${taskId}`,
      `workspace:${taskId}`,
      `usage:${taskId}`,
    ]);
  });

  it("keeps deletion committed and returns a bounded warning when post-commit cleanup fails", async () => {
    const taskId = "task_delete_cleanup_warning" as TaskId;
    await createTask(tasksRoot, taskId, "completed");
    const cleanupCalls: string[] = [];
    const deletion = new FsHistoryDeletion(tasksRoot, {
      cleanup: {
        async deleteResourceUsage() {
          cleanupCalls.push("usage");
        },
        async deleteWorkspace() {
          cleanupCalls.push("workspace");
          throw new Error("/private/provider-secret");
        },
      },
      nextTrashId: () => "trash_cleanup_warning",
    });

    await expect(deletion.delete(taskId, SIGNAL)).resolves.toEqual({
      persistence_warning: true,
      schema_version: 1,
      status: "deleted",
      task_id: taskId,
    });
    expect(cleanupCalls).toEqual(["workspace", "usage"]);
    await expect(access(join(tasksRoot, taskId))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
