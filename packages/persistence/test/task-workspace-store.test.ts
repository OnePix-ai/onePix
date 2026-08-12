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

import { deleteAtomicJsonIfOwned } from "../src/atomic-json.js";

const fsAudit = vi.hoisted(() => ({
  afterClose: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterSync: undefined as ((path: string) => Promise<void> | undefined) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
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
      return handle;
    },
  };
});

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
    fsAudit.afterClose = undefined;
    fsAudit.afterLstat = undefined;
    fsAudit.afterSync = undefined;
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

  it.each([
    "beforeRename",
    "afterRename",
    "beforeUnlink",
  ] as const)(
    "preserves replacement bytes injected %s during exact owned deletion",
    async (racePoint) => {
      const store = new FsTaskWorkspaceStore(tasksRoot);
      const outcome = await store.createOwned(workspace());
      if (outcome.status !== "created") throw outcome.error;
      const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
      const quarantinePath = join(
        outcome.ownership.artifact.quarantine.realPath,
        "workspace.json",
      );
      const movedOwned = join(tasksRoot, TASK_ID, `workspace-${racePoint}-owned.json`);
      const replacement = join(tasksRoot, TASK_ID, `workspace-${racePoint}-replacement.json`);
      const replacementBytes = `replacement-${racePoint}-bytes`;
      await writeFile(replacement, replacementBytes);
      const inject = async () => {
        const current = racePoint === "beforeRename" ? workspacePath : quarantinePath;
        await rename(current, movedOwned);
        await rename(replacement, current);
      };

      const deletion = deleteAtomicJsonIfOwned(outcome.ownership.artifact, {
        [racePoint]: inject,
      });

      if (racePoint === "beforeUnlink") {
        expectStorageFailure(await captureFailure(deletion));
      } else {
        await expect(deletion).resolves.toBe(false);
      }
      const replacementLocation = racePoint === "beforeRename"
        ? quarantinePath
        : quarantinePath;
      await expect(readFile(replacementLocation, "utf8")).resolves.toBe(replacementBytes);
      await expect(readFile(movedOwned)).resolves.toBeDefined();
    },
  );

  it("deletes only the moved owned artifact when the public path is recreated", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    const replacementBytes = "attacker-recreated-original";

    await expect(deleteAtomicJsonIfOwned(outcome.ownership.artifact, {
      afterRename: () => writeFile(workspacePath, replacementBytes),
    })).resolves.toBe(true);

    await expect(readFile(workspacePath, "utf8")).resolves.toBe(replacementBytes);
  });

  it.each(["beforeRename", "beforeUnlink"] as const)(
    "leaves the exact artifact recoverable after a %s failure",
    async (failurePoint) => {
      const store = new FsTaskWorkspaceStore(tasksRoot);
      const outcome = await store.createOwned(workspace());
      if (outcome.status !== "created") throw outcome.error;

      expectStorageFailure(await captureFailure(deleteAtomicJsonIfOwned(
        outcome.ownership.artifact,
        { [failurePoint]: async () => { throw new Error("injected failure"); } },
      )));
      await expect(deleteAtomicJsonIfOwned(outcome.ownership.artifact)).resolves.toBe(true);
      await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    },
  );

  it("keeps one bounded recoverable quarantine after repeated mismatch cleanup", async () => {
    const store = new FsTaskWorkspaceStore(tasksRoot);
    const outcome = await store.createOwned(workspace());
    if (outcome.status !== "created") throw outcome.error;
    const workspacePath = join(tasksRoot, TASK_ID, "workspace.json");
    const replacement = join(tasksRoot, TASK_ID, "workspace-mismatch.json");
    await writeFile(replacement, "mismatch-bytes");

    await expect(deleteAtomicJsonIfOwned(outcome.ownership.artifact, {
      beforeRename: async () => {
        await rename(workspacePath, `${workspacePath}.owned`);
        await rename(replacement, workspacePath);
      },
    })).resolves.toBe(false);
    await expect(deleteAtomicJsonIfOwned(outcome.ownership.artifact)).resolves.toBe(false);

    const entries = await import("node:fs/promises").then(({ readdir }) =>
      readdir(join(tasksRoot, TASK_ID))
    );
    expect(entries.filter((entry) => entry.endsWith(".owned-delete"))).toEqual([
      outcome.ownership.artifact.quarantine.realPath.split("/").at(-1),
    ]);
    await expect(readFile(
      join(outcome.ownership.artifact.quarantine.realPath, "workspace.json"),
      "utf8",
    )).resolves.toBe("mismatch-bytes");
  });
});
