import { fork, type ChildProcess } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TaskWorkspaceRecordV1 } from "@onepix/domain";
import { FsTaskWorkspaceStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ensureTasksRoot,
  type AtomicJsonDeletePaths,
} from "../src/atomic-json.js";

const fsAudit = vi.hoisted(() => ({
  afterClose: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterHandleStat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterSync: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  failMkdir: undefined as ((path: string) => boolean) | undefined,
  failRename: undefined as ((source: string, target: string) => boolean) | undefined,
  failRmdir: undefined as ((path: string) => boolean) | undefined,
  failUnlink: undefined as ((path: string) => boolean) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      if (fsAudit.failMkdir?.(String(args[0]))) throw Object.assign(new Error("mkdir failed"), {
        code: "EIO",
      });
      return actual.mkdir(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (fsAudit.failRename?.(String(args[0]), String(args[1]))) {
        throw Object.assign(new Error("rename failed"), { code: "EIO" });
      }
      return actual.rename(...args);
    },
    rmdir: async (...args: Parameters<typeof actual.rmdir>) => {
      if (fsAudit.failRmdir?.(String(args[0]))) throw Object.assign(new Error("rmdir failed"), {
        code: "EIO",
      });
      return actual.rmdir(...args);
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (fsAudit.failUnlink?.(String(args[0]))) throw Object.assign(new Error("unlink failed"), {
        code: "EIO",
      });
      return actual.unlink(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const path = String(args[0]);
      const result = await actual.lstat(...args);
      const afterLstat = fsAudit.afterLstat?.(path);
      if (afterLstat !== undefined) {
        fsAudit.afterLstat = undefined;
        await afterLstat;
      }
      return result;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const handle = await actual.open(...args);
      const originalClose = handle.close.bind(handle);
      const originalStat = handle.stat.bind(handle);
      const originalSync = handle.sync.bind(handle);
      Object.defineProperty(handle, "close", {
        configurable: true,
        value: async () => {
          await originalClose();
          const afterClose = fsAudit.afterClose?.(path);
          if (afterClose !== undefined) {
            fsAudit.afterClose = undefined;
            await afterClose;
          }
        },
      });
      Object.defineProperty(handle, "sync", {
        configurable: true,
        value: async () => {
          await originalSync();
          const afterSync = fsAudit.afterSync?.(path);
          if (afterSync !== undefined) await afterSync;
        },
      });
      Object.defineProperty(handle, "stat", {
        configurable: true,
        value: async (...statArgs: Parameters<typeof originalStat>) => {
          const result = await originalStat(...statArgs);
          const afterHandleStat = fsAudit.afterHandleStat?.(path);
          if (afterHandleStat !== undefined) {
            fsAudit.afterHandleStat = undefined;
            await afterHandleStat;
          }
          return result;
        },
      });
      return handle;
    },
  };
});

const TASK_ID = "task_01k00000000000000000000000";
const CREATED_AT = "2026-08-12T09:00:00.000Z";
const UPDATED_AT = "2026-08-12T10:00:00.000Z";

function workspace(taskId = TASK_ID): TaskWorkspaceRecordV1 {
  return {
    created_at: CREATED_AT,
    display_title: "春季新品短片",
    output_policy: "project",
    project_id: "project_01k00000000000000000000000",
    schema_version: 1,
    task_id: taskId,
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
    fsAudit.afterClose = undefined;
    fsAudit.afterHandleStat = undefined;
    fsAudit.afterLstat = undefined;
    fsAudit.afterSync = undefined;
    fsAudit.failMkdir = undefined;
    fsAudit.failRename = undefined;
    fsAudit.failRmdir = undefined;
    fsAudit.failUnlink = undefined;
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-workspace-")));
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
    expect(Object.isFrozen(await store.load(record.task_id))).toBe(true);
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
    expect(Object.isFrozen(renamed)).toBe(true);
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

  it("rejects a symlink workspace alias without deleting outside data", async ({ skip }) => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const workspacePath = join(taskDirectory, "workspace.json");
    const outside = join(tasksRoot, "outside-workspace.json");
    const outsideBytes = "outside-workspace-bytes";
    await mkdir(taskDirectory);
    await writeFile(outside, outsideBytes);
    try {
      await symlink(outside, workspacePath, "file");
    } catch (error) {
      if (
        process.platform === "win32" &&
        error !== null &&
        typeof error === "object" &&
        Reflect.get(error, "code") === "EPERM"
      ) {
        skip("Windows denied symlink creation with EPERM");
        return;
      }
      throw error;
    }
    expectStorageFailure(await captureFailure(store.delete(TASK_ID)), outside);
    expect(await readFile(outside, "utf8")).toBe(outsideBytes);
  });

  it("rejects a hard-link workspace alias without deleting outside data", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const workspacePath = join(taskDirectory, "workspace.json");
    const outside = join(tasksRoot, "outside-hardlink-workspace.json");
    const outsideBytes = "outside-hardlink-workspace-bytes";
    await mkdir(taskDirectory);
    await writeFile(outside, outsideBytes);

    await link(outside, workspacePath);
    expectStorageFailure(await captureFailure(store.delete(TASK_ID)), outside);
    expect(await readFile(outside, "utf8")).toBe(outsideBytes);
  });

  it("rejects task-directory replacement and preserves the replacement workspace", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = `${tasksRoot}-moved-task`;
    const replacementDirectory = `${tasksRoot}-replacement-task`;
    const replacementWorkspace = join(replacementDirectory, "workspace.json");
    const replacementBytes = "replacement-task-workspace";
    await store.create(workspace());
    await mkdir(replacementDirectory);
    await writeFile(replacementWorkspace, replacementBytes);
    fsAudit.afterLstat = (path) => {
      if (path !== taskDirectory) return undefined;
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(replacementDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.delete(TASK_ID));
    } finally {
      await rename(taskDirectory, `${replacementDirectory}-observed`);
      await rename(movedOriginal, taskDirectory);
    }
    expectStorageFailure(error, tasksRoot);
    expect(await readFile(join(`${replacementDirectory}-observed`, "workspace.json"), "utf8"))
      .toBe(replacementBytes);
    await rm(`${replacementDirectory}-observed`, { force: true, recursive: true });
  });

  it("rejects tasks-root replacement and preserves the replacement workspace", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const movedOriginal = `${tasksRoot}-moved-root`;
    const replacementRoot = `${tasksRoot}-replacement-root`;
    const replacementWorkspace = join(replacementRoot, TASK_ID, "workspace.json");
    const replacementBytes = "replacement-root-workspace";
    await store.create(workspace());
    await mkdir(join(replacementRoot, TASK_ID), { recursive: true });
    await writeFile(replacementWorkspace, replacementBytes);
    fsAudit.afterLstat = (path) => {
      if (path !== tasksRoot) return undefined;
      return (async () => {
        await rename(tasksRoot, movedOriginal);
        await rename(replacementRoot, tasksRoot);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.delete(TASK_ID));
    } finally {
      await rename(tasksRoot, `${replacementRoot}-observed`);
      await rename(movedOriginal, tasksRoot);
    }
    expectStorageFailure(error, tasksRoot);
    expect(await readFile(
      join(`${replacementRoot}-observed`, TASK_ID, "workspace.json"),
      "utf8",
    )).toBe(replacementBytes);
    await rm(`${replacementRoot}-observed`, { force: true, recursive: true });
  });

  it("rejects workspace replacement after identity checks and preserves replacement bytes", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    const movedOriginal = join(tasksRoot, TASK_ID, "workspace-original.json");
    const replacement = join(tasksRoot, TASK_ID, "workspace-replacement.json");
    const replacementBytes = "replacement-workspace-bytes";
    await store.create(workspace());
    await writeFile(replacement, replacementBytes);
    fsAudit.afterClose = (path) => {
      if (path !== workspacePath) return undefined;
      return (async () => {
        await rename(workspacePath, movedOriginal);
        await rename(replacement, workspacePath);
      })();
    };

    expectStorageFailure(await captureFailure(store.delete(TASK_ID)), tasksRoot);
    expect(await readFile(workspacePath, "utf8")).toBe(replacementBytes);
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

  it("allows only one concurrent create across workspace store instances", async () => {
    const first = new FsTaskWorkspaceStore(tasksRoot);
    const second = new FsTaskWorkspaceStore(tasksRoot);
    const results = await Promise.allSettled([
      first.create(workspace()),
      second.create({ ...workspace(), display_title: "并发替换" }),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const loaded = await first.load(TASK_ID);
    expect(["春季新品短片", "并发替换"]).toContain(loaded?.display_title);
  });

  it("keeps an existing tasks-root guard stable across legitimate child entry churn", async () => {
    let tasksRootStats = 0;
    fsAudit.afterHandleStat = (path) => {
      if (path !== tasksRoot || ++tasksRootStats !== 2) return undefined;
      return mkdir(join(tasksRoot, "concurrent-child"), { mode: 0o700 });
    };

    await expect(ensureTasksRoot(tasksRoot)).resolves.toMatchObject({ path: tasksRoot });
  });

  it("returns ownership when the final directory sync rejects after publication", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const workspacePath = join(taskDirectory, "workspace.json");
    fsAudit.afterSync = (path) => {
      if (path !== taskDirectory) return undefined;
      return readFile(workspacePath).then(() => {
        fsAudit.afterSync = undefined;
        throw new Error("final sync failed");
      }).catch((error: unknown) => {
        if (
          error !== null &&
          typeof error === "object" &&
          Reflect.get(error, "code") === "ENOENT"
        ) return;
        throw error;
      });
    };

    const outcome = await store.createOwned(workspace());

    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.ownership).toBeDefined();
    await expect(store.deleteIfOwned(outcome.ownership!)).resolves.toBe(true);
    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
  });

  it("never returns ownership for a preexisting workspace conflict", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const original = workspace();
    await store.create(original);

    const outcome = await store.createOwned({
      ...original,
      display_title: "不得替换",
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.ownership).toBeUndefined();
    expect(await store.load(TASK_ID)).toEqual(original);
  });

  it("does not delete a workspace that replaced the owned artifact", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    const movedOwned = join(tasksRoot, TASK_ID, "workspace-owned.json");
    const replacement = join(tasksRoot, TASK_ID, "workspace-replacement.json");
    await writeFile(replacement, "replacement-bytes");
    await rename(workspacePath, movedOwned);
    await rename(replacement, workspacePath);

    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(false);
    await expect(readFile(workspacePath, "utf8")).resolves.toBe(
      "replacement-bytes",
    );
  });

  it("creates no recovery directories during long-run accepted creation", async () => {
    for (let index = 0; index < 40; index += 1) {
      const taskId = `task_${index.toString(36).padStart(26, "0")}` as const;
      const store = new FsTaskWorkspaceStore(tasksRoot);
      await store.create({ ...workspace(), task_id: taskId });
    }

    expect((await import("node:fs/promises").then(({ readdir }) => readdir(tasksRoot))))
      .not.toContain(".onepix-owned-delete");
  }, 15_000);

  it("returns a runtime-opaque path-free ownership receipt and rejects forgeries", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;

    expect(Object.keys(outcome.ownership)).toEqual([]);
    expect(Reflect.ownKeys(outcome.ownership)).toEqual([]);
    expect(JSON.stringify(outcome.ownership)).toBe("{}");
    const clone = structuredClone(outcome.ownership);
    expect(JSON.stringify(clone)).not.toContain(tasksRoot);
    await expect(store.deleteIfOwned(clone)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    await expect(store.deleteIfOwned(Object.freeze(Object.create(null)))).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    await expect(new FsTaskWorkspaceStore(tasksRoot).deleteIfOwned(outcome.ownership))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(store.load(TASK_ID)).resolves.toEqual(workspace());
    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
    await expect(store.deleteIfOwned(outcome.ownership)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
  });

  it("claims an ownership receipt before awaiting its exact deletion", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let deleteEntries = 0;
    const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeSlotReserve: async () => {
        deleteEntries += 1;
        entered.resolve();
        await release.promise;
      },
    } });
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;

    const first = store.deleteIfOwned(outcome.ownership);
    await entered.promise;
    let secondStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const second = store.deleteIfOwned(outcome.ownership);
    void second.then(
      () => { secondStatus = "fulfilled"; },
      () => { secondStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondStatus).toBe("rejected");
      expect(deleteEntries).toBe(1);
    } finally {
      release.resolve();
    }

    await expect(first).resolves.toBe(true);
    await expect(second).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(store.deleteIfOwned(outcome.ownership)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(deleteEntries).toBe(1);
  });

  it("lets only one retry reclaim an exact ownership after deletion fails", async () => {
    const retryEntered = Promise.withResolvers<void>();
    const retryRelease = Promise.withResolvers<void>();
    let failFirst = true;
    let pauseRetry = false;
    let deleteEntries = 0;
    const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeRename: async () => {
        deleteEntries += 1;
        if (failFirst) {
          failFirst = false;
          throw new Error("transient cleanup failure");
        }
        if (pauseRetry) {
          retryEntered.resolve();
          await retryRelease.promise;
        }
      },
    } });
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));

    pauseRetry = true;
    const firstRetry = store.deleteIfOwned(outcome.ownership);
    await retryEntered.promise;
    let secondRetryStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const secondRetry = store.deleteIfOwned(outcome.ownership);
    void secondRetry.then(
      () => { secondRetryStatus = "fulfilled"; },
      () => { secondRetryStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondRetryStatus).toBe("rejected");
      expect(deleteEntries).toBe(2);
    } finally {
      retryRelease.resolve();
    }

    await expect(firstRetry).resolves.toBe(true);
    await expect(secondRetry).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(store.deleteIfOwned(outcome.ownership)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
  });

  it.each(["mkdir", "rename", "unlink", "rmdir", "fsync"] as const)(
    "fails closed across a real %s deletion failure without deleting replacement data",
    async (operation) => {
      const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: operation === "fsync"
        ? { beforeUnlink: async () => {
            fsAudit.afterSync = (path) => {
              if (!path.includes(".onepix-owned-delete")) return undefined;
              fsAudit.afterSync = undefined;
              throw Object.assign(new Error("fsync failed"), { code: "EIO" });
            };
          } }
        : {} });
      const outcome = await store.createOwned(workspace());
      if (outcome.status !== "created") throw outcome.error;
      const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
      const recovery = join(tasksRoot, ".onepix-owned-delete");
      if (operation === "mkdir") fsAudit.failMkdir = (path) => path === recovery;
      if (operation === "rename") {
        fsAudit.failRename = (source) => source === workspacePath;
      }
      if (operation === "unlink") {
        fsAudit.failUnlink = (path) => path.endsWith("/workspace.json");
      }
      if (operation === "rmdir") {
        fsAudit.failRmdir = (path) => path.includes(".onepix-owned-delete");
      }
      expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
      fsAudit.failMkdir = undefined;
      fsAudit.failRename = undefined;
      fsAudit.failUnlink = undefined;
      fsAudit.failRmdir = undefined;
      fsAudit.afterSync = undefined;
      if (operation === "fsync" || operation === "rmdir" || operation === "mkdir") {
        await expect(store.deleteIfOwned(outcome.ownership)).rejects.toMatchObject({
          code: "STORAGE_FAILED",
        });
      } else {
        await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
      }
      await expect(store.deleteIfOwned(outcome.ownership)).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      });
    },
  );

  it("retries the exact reserved slot after private-directory mkdir fails", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    let failed = false;
    fsAudit.failMkdir = (path) => {
      if (failed || !path.includes("/slot-") || !path.includes("/private-")) return false;
      failed = true;
      return true;
    };

    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toHaveLength(1);

    fsAudit.failMkdir = undefined;
    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toEqual([]);
  });

  it("retains its exact slot when validation fails immediately after slot mkdir", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    fsAudit.afterLstat = (path) => {
      if (!path.endsWith("slot-00")) return undefined;
      fsAudit.afterLstat = undefined;
      throw Object.assign(new Error("lstat failed"), { code: "EIO" });
    };

    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toEqual(["slot-00"]);

    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toEqual([]);
  });

  it("retries the exact reserved slot after its root fsync fails", async () => {
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    let failed = false;
    const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeSlotReserve: async () => {
        fsAudit.afterSync = (path) => {
          if (failed || path !== recovery) return undefined;
          failed = true;
          fsAudit.afterSync = undefined;
          throw Object.assign(new Error("fsync failed"), { code: "EIO" });
        };
      },
    } });
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;

    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toHaveLength(1);

    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toEqual([]);
  });

  it("fails before moving when the bounded recovery root is at capacity", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    await mkdir(recovery, { mode: 0o700 });
    for (let index = 0; index < 32; index += 1) {
      await mkdir(join(
        recovery,
        fixedRecoverySlot(index),
      ), { mode: 0o700 });
    }

    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
    await expect(store.load(TASK_ID)).resolves.toEqual(workspace());
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toHaveLength(32);
  });

  it("retries its exact retained slot before rejecting general capacity", async () => {
    let failOnce = true;
    const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeUnlink: async () => {
        if (!failOnce) return;
        failOnce = false;
        throw new Error("interrupt after move");
      },
    } });
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    const [retained] = await import("node:fs/promises").then(({ readdir }) =>
      readdir(recovery)
    );
    expect(retained).toBeDefined();
    for (let index = 0; index < 32; index += 1) {
      const slot = fixedRecoverySlot(index);
      if (slot !== retained) await mkdir(join(recovery, slot), { mode: 0o700 });
    }

    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
      .resolves.toHaveLength(31);
  });

  it("atomically limits two processes contending for the final recovery slot", async () => {
    const recovery = join(tasksRoot, ".onepix-owned-delete");
    await mkdir(recovery, { mode: 0o700 });
    for (let index = 0; index < 31; index += 1) {
      await mkdir(join(recovery, fixedRecoverySlot(index)), { mode: 0o700 });
    }
    const workers = [
      startCapacityWorker(tasksRoot, "task_01k00000000000000000000001"),
      startCapacityWorker(tasksRoot, "task_01k00000000000000000000002"),
    ];
    const messages: CapacityWorkerMessage[] = [];
    for (const worker of workers) {
      worker.on("message", (message) => messages.push(message as CapacityWorkerMessage));
    }
    try {
      await vi.waitFor(() => {
        expect(messages.filter(({ type }) => type === "prepared")).toHaveLength(2);
      }, { timeout: 10_000 });
      for (const worker of workers) worker.send("start");
      await vi.waitFor(() => {
        expect(messages.filter(({ type }) => type === "contending")).toHaveLength(2);
      }, { timeout: 10_000 });
      for (const worker of workers) worker.send("reserve");
      await vi.waitFor(() => {
        const terminal = messages.filter(({ type }) =>
          type === "reserved" || type === "failed"
        );
        expect(terminal).toHaveLength(2);
      }, { timeout: 10_000 });

      expect(messages.filter(({ type }) => type === "reserved")).toHaveLength(1);
      expect(messages.filter(({ type }) => type === "failed")).toHaveLength(1);
      await expect(import("node:fs/promises").then(({ readdir }) => readdir(recovery)))
        .resolves.toHaveLength(32);
    } finally {
      for (const worker of workers) {
        if (worker.connected) worker.send("release");
      }
      await Promise.all(workers.map(waitForWorkerExit));
    }
  }, 30_000);

  it("atomically caps 33 concurrent store instances at 32 recovery slots", async () => {
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const taskIds = Array.from({ length: 33 }, (_, index) =>
      `task_${(index + 1).toString(36).padStart(26, "0")}` as const
    );
    const outcomes = await Promise.all(taskIds.map(async (taskId) => {
      const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
        beforeUnlink: async () => {
          await paused;
        },
      } });
      const outcome = await store.createOwned(workspace(taskId));
      if (outcome.status !== "created") throw outcome.error;
      return { outcome, store };
    }));

    const results: Array<"fulfilled" | "rejected"> = [];
    const deletions = outcomes.map(({ outcome, store }) => store
      .deleteIfOwned(outcome.ownership)
      .then(() => { results.push("fulfilled"); })
      .catch(() => { results.push("rejected"); }));
    try {
      await vi.waitFor(() => {
        expect(results.filter((status) => status === "rejected")).toHaveLength(1);
      }, { timeout: 10_000 });
      await expect(import("node:fs/promises").then(({ readdir }) => readdir(
        join(tasksRoot, ".onepix-owned-delete"),
      ))).resolves.toHaveLength(32);
    } finally {
      release();
    }
    await Promise.all(deletions);
    expect(results.filter((status) => status === "fulfilled")).toHaveLength(32);
  }, 30_000);

  it("keeps simultaneous legitimate store instances in distinct private slots", async () => {
    let firstPath = "";
    let secondPath = "";
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstPaused = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondPaused = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const first = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeUnlink: async ({ quarantined }) => {
        firstPath = quarantined;
        await firstPaused;
      },
    } });
    const second = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeUnlink: async ({ quarantined }) => {
        secondPath = quarantined;
        await secondPaused;
      },
    } });
    const firstOutcome = await first.createOwned(workspace(
      "task_01k00000000000000000000001",
    ));
    const secondOutcome = await second.createOwned(workspace(
      "task_01k00000000000000000000002",
    ));
    if (firstOutcome.status !== "created" || secondOutcome.status !== "created") {
      throw new Error("fixture ownership unavailable");
    }
    const firstDeletion = first.deleteIfOwned(firstOutcome.ownership);
    let secondDeletion: Promise<boolean> | undefined;
    try {
      await vi.waitFor(() => expect(firstPath).not.toBe(""));
      secondDeletion = second.deleteIfOwned(secondOutcome.ownership);
      await vi.waitFor(() => expect(secondPath).not.toBe(""));
      const firstSlot = firstPath.match(/[/\\](slot-\d{2})[/\\]private-/u)?.[1];
      const secondSlot = secondPath.match(/[/\\](slot-\d{2})[/\\]private-/u)?.[1];
      expect(firstSlot).toBeDefined();
      expect(secondSlot).toBeDefined();
      expect(firstSlot).not.toBe(secondSlot);
      await expect(second.deleteIfOwned(firstOutcome.ownership)).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      });
    } finally {
      releaseFirst();
      releaseSecond();
    }
    await expect(firstDeletion).resolves.toBe(true);
    await expect(secondDeletion!).resolves.toBe(true);
  });

  it.each([
    "beforeRename",
    "afterRename",
    "beforeUnlink",
  ] as const)(
    "preserves replacement bytes injected %s during exact owned deletion",
    async (racePoint) => {
      let quarantinePath = "";
      const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
        [racePoint]: async ({ quarantined, target }: AtomicJsonDeletePaths) => {
          quarantinePath = quarantined;
          const current = racePoint === "beforeRename" ? target : quarantined;
          await rename(current, movedOwned);
          await rename(replacement, current);
        },
      } });
      const outcome = await store.createOwned(workspace());
      if (outcome.status !== "created") throw outcome.error;
      const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
      const movedOwned = join(tasksRoot, TASK_ID, `workspace-${racePoint}-owned.json`);
      const replacement = join(tasksRoot, TASK_ID, `workspace-${racePoint}-replacement.json`);
      const replacementBytes = `replacement-${racePoint}-bytes`;
      await writeFile(replacement, replacementBytes);
      const deletion = store.deleteIfOwned(outcome.ownership);

      await expect(deletion).resolves.toBe(false);
      if (racePoint === "beforeRename") {
        await expect(readFile(workspacePath, "utf8")).resolves.toBe(replacementBytes);
      } else if (racePoint === "afterRename") {
        await expect(readFile(workspacePath, "utf8")).resolves.toBe(replacementBytes);
        await expect(readFile(quarantinePath)).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        await expect(readFile(workspacePath, "utf8")).resolves.toBe(replacementBytes);
        await expect(readFile(quarantinePath)).rejects.toMatchObject({ code: "ENOENT" });
      }
      await expect(readFile(movedOwned)).resolves.toBeDefined();
    },
  );

  it("deletes only the moved owned artifact when the public path is recreated", async () => {
    const replacementBytes = "attacker-recreated-original";
    const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      afterRename: ({ target }) => writeFile(target, replacementBytes),
    } });
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");

    await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);

    await expect(readFile(workspacePath, "utf8")).resolves.toBe(replacementBytes);
  });

  it.each(["beforeRename", "beforeUnlink"] as const)(
    "leaves the exact artifact recoverable after a %s failure",
    async (failurePoint) => {
      let failOnce = true;
      const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
        [failurePoint]: async () => {
          if (!failOnce) return;
          failOnce = false;
          throw new Error("injected failure");
        },
      } });
      const outcome = await store.createOwned(workspace());
      if (outcome.status !== "created") throw outcome.error;

      expectStorageFailure(await captureFailure(store.deleteIfOwned(outcome.ownership)));
      await expect(store.deleteIfOwned(outcome.ownership)).resolves.toBe(true);
      await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    },
  );

  it("keeps one bounded recoverable quarantine after repeated mismatch cleanup", async () => {
    let recoveryRoot = "";
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    const replacement = join(tasksRoot, TASK_ID, "workspace-mismatch.json");
    const publicOccupant = join(tasksRoot, TASK_ID, "workspace-public.json");

    const occupiedStore = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
      beforeRename: async ({ target }) => {
        await rename(target, `${target}.owned`);
        await rename(replacement, target);
      },
      afterRename: async ({ recoveryRoot: root, target }) => {
        recoveryRoot = root;
        await rename(publicOccupant, target);
      },
    } });
    const outcome = await occupiedStore.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    await writeFile(replacement, "mismatch-bytes");
    await writeFile(publicOccupant, "public-occupant");

    expectStorageFailure(await captureFailure(occupiedStore.deleteIfOwned(outcome.ownership)));

    const entries = await import("node:fs/promises").then(({ readdir }) =>
      readdir(recoveryRoot)
    );
    expect(entries).toHaveLength(1);
    const [privateEntry] = await import("node:fs/promises").then(({ readdir }) =>
      readdir(join(recoveryRoot, entries[0]!))
    );
    expect(privateEntry).toBeDefined();
    await expect(readFile(workspacePath, "utf8")).resolves.toBe("public-occupant");
    await expect(readFile(
      join(recoveryRoot, entries[0]!, privateEntry!, "workspace.json"),
      "utf8",
    ))
      .resolves.toBe("mismatch-bytes");
    await rm(workspacePath);
    await expect(occupiedStore.deleteIfOwned(outcome.ownership)).resolves.toBe(false);
    await expect(import("node:fs/promises").then(({ readdir }) => readdir(recoveryRoot)))
      .resolves.toEqual([]);
  });
});

function fixedRecoverySlot(index: number): string {
  return `slot-${index.toString().padStart(2, "0")}`;
}

type CapacityWorkerMessage = {
  readonly type: "contending" | "failed" | "prepared" | "reserved";
};

function startCapacityWorker(tasksRoot: string, taskId: string): ChildProcess {
  return fork(
    new URL("./fixtures/owned-delete-cap-worker.ts", import.meta.url),
    [tasksRoot, taskId],
    {
      execArgv: [
        "--import",
        join(process.cwd(), "scripts/register-typescript-relative-loader.mjs"),
      ],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    },
  );
}

async function waitForWorkerExit(worker: ChildProcess): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      worker.kill();
      resolve();
    }, 5_000);
    worker.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}
