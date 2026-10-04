import {
  chmod,
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import {
  storyboardSchema,
  taskMetadataSchema,
  taskRunSchema,
  type OnePixErrorRecord,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FsTaskStore,
  LegacyHistoryReader,
  writeAtomicJson,
} from "@onepix/persistence";
import { DirectoryGuard, validateTasksRoot } from "../src/atomic-json.js";

const fsAudit = vi.hoisted(() => ({
  afterClose: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterOpen: undefined as ((path: string) => Promise<boolean>) | undefined,
  afterRename: undefined as
    | ((from: string, to: string) => Promise<void> | undefined)
    | undefined,
  beforeMkdir: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  beforeOpen: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  beforeRename: undefined as
    | ((from: string, to: string) => Promise<void> | undefined)
    | undefined,
  descriptorPaths: new Map<number, string>(),
  failClose: undefined as { code: string; path: string } | undefined,
  failLstat: undefined as { code: string; path: string } | undefined,
  failNextRename: false,
  failOpen: undefined as { code: string; path: string } | undefined,
  failRenameAt: undefined as number | undefined,
  failStat: undefined as { code: string; path: string; remaining?: number } | undefined,
  failSync: undefined as { code: string; path: string } | undefined,
  fstatCounts: new Map<string, number>(),
  operations: [] as Array<
    | { kind: "close" | "mkdir" | "open" | "sync"; path: string }
    | { from: string; kind: "rename"; to: string }
  >,
  onOpen: undefined as ((path: string) => Promise<void> | void) | undefined,
  onMkdirResult: undefined as
    | ((path: string, outcome: "created" | "EEXIST" | "error") => void)
    | undefined,
  onSync: undefined as
    | ((path: string, identity: { dev: number; ino: number }) => Promise<void> | void)
    | undefined,
  renameCount: 0,
}));

const cryptoAudit = vi.hoisted(() => ({ nextUuid: undefined as string | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    fstatSync: (descriptor: number) => {
      const path = fsAudit.descriptorPaths.get(descriptor);
      if (path !== undefined) {
        fsAudit.fstatCounts.set(path, (fsAudit.fstatCounts.get(path) ?? 0) + 1);
      }
      if (path !== undefined && fsAudit.failStat?.path === path) {
        const failure = fsAudit.failStat;
        const { code } = failure;
        const remaining = failure.remaining ?? 1;
        if (remaining > 1) {
          failure.remaining = remaining - 1;
        } else {
          fsAudit.failStat = undefined;
        }
        throw Object.assign(new Error("audited stat failure"), { code });
      }
      return actual.fstatSync(descriptor);
    },
  };
});

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomUUID: () => {
      const nextUuid = cryptoAudit.nextUuid;
      cryptoAudit.nextUuid = undefined;
      return nextUuid ?? actual.randomUUID();
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const path = String(args[0]);
      if (fsAudit.failLstat?.path === path) {
        const { code } = fsAudit.failLstat;
        fsAudit.failLstat = undefined;
        throw Object.assign(new Error("audited lstat failure"), { code });
      }
      const result = await actual.lstat(...args);
      const afterLstat = fsAudit.afterLstat?.(path);
      if (afterLstat !== undefined) {
        fsAudit.afterLstat = undefined;
        await afterLstat;
      }
      return result;
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const path = String(args[0]);
      fsAudit.operations.push({ kind: "mkdir", path });
      await fsAudit.beforeMkdir?.(path);
      try {
        const result = await actual.mkdir(...args);
        fsAudit.onMkdirResult?.(path, "created");
        return result;
      } catch (error) {
        const code =
          error !== null && typeof error === "object"
            ? Reflect.get(error, "code")
            : undefined;
        fsAudit.onMkdirResult?.(path, code === "EEXIST" ? "EEXIST" : "error");
        throw error;
      }
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      fsAudit.operations.push({ kind: "open", path });
      await fsAudit.onOpen?.(path);
      if (fsAudit.failOpen?.path === path) {
        const { code } = fsAudit.failOpen;
        fsAudit.failOpen = undefined;
        throw Object.assign(new Error("audited open failure"), { code });
      }
      const beforeOpen = fsAudit.beforeOpen?.(path);
      if (beforeOpen !== undefined) {
        fsAudit.beforeOpen = undefined;
        await beforeOpen;
      }
      const handle = await actual.open(...args);
      const descriptor = handle.fd;
      fsAudit.descriptorPaths.set(descriptor, path);
      if (fsAudit.afterOpen !== undefined && await fsAudit.afterOpen(path)) {
        fsAudit.afterOpen = undefined;
      }
      const originalClose = handle.close.bind(handle);
      const originalStat = handle.stat.bind(handle);
      const originalSync = handle.sync.bind(handle);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            fsAudit.operations.push({ kind: "close", path });
            try {
              await originalClose();
            } finally {
              fsAudit.descriptorPaths.delete(descriptor);
            }
            const afterClose = fsAudit.afterClose?.(path);
            if (afterClose !== undefined) {
              fsAudit.afterClose = undefined;
              await afterClose;
            }
            if (fsAudit.failClose?.path === path) {
              const { code } = fsAudit.failClose;
              fsAudit.failClose = undefined;
              throw Object.assign(new Error("audited close failure"), { code });
            }
          },
        },
        stat: {
          configurable: true,
          value: async () => {
            if (fsAudit.failStat?.path === path) {
              const { code } = fsAudit.failStat;
              fsAudit.failStat = undefined;
              throw Object.assign(new Error("audited stat failure"), { code });
            }
            return originalStat();
          },
        },
        sync: {
          configurable: true,
          value: async () => {
            fsAudit.operations.push({ kind: "sync", path });
            if (fsAudit.onSync !== undefined) {
              const opened = await originalStat();
              await fsAudit.onSync(path, { dev: opened.dev, ino: opened.ino });
            }
            if (fsAudit.failSync?.path === path) {
              const { code } = fsAudit.failSync;
              fsAudit.failSync = undefined;
              throw Object.assign(new Error("audited sync failure"), { code });
            }
            return originalSync();
          },
        },
      });
      return handle;
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      fsAudit.renameCount += 1;
      const from = String(args[0]);
      const to = String(args[1]);
      fsAudit.operations.push({
        from,
        kind: "rename",
        to,
      });
      const beforeRename = fsAudit.beforeRename?.(from, to);
      if (beforeRename !== undefined) {
        fsAudit.beforeRename = undefined;
        await beforeRename;
      }
      if (fsAudit.failNextRename) {
        fsAudit.failNextRename = false;
        throw Object.assign(new Error("audited rename failure"), { code: "EIO" });
      }
      if (fsAudit.failRenameAt === fsAudit.renameCount) {
        fsAudit.failRenameAt = undefined;
        throw Object.assign(new Error("audited indexed rename failure"), { code: "EIO" });
      }
      const result = await actual.rename(...args);
      const afterRename = fsAudit.afterRename?.(from, to);
      if (afterRename !== undefined) {
        fsAudit.afterRename = undefined;
        await afterRename;
      }
      return result;
    },
  };
});

const TASK_ID = "task_alpha" as TaskId;
const FIXTURE_TASK_ID = "20250102_030405_abcd" as TaskId;
const FIXTURE_DIRECTORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tests/fixtures/compatibility/history/v1",
);

function makeRun(taskId: TaskId, status: TaskRunV1["status"] = "running"): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: "2026-07-13T12:00:00.000Z",
    pipeline_id: "fixture",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: "2026-07-13T12:00:00.000Z",
  });
}

function makeMetadata(taskId: TaskId = TASK_ID) {
  return taskMetadataSchema.parse({
    created_at: "2026-07-13T12:00:00.000Z",
    input: { title: "safe title" },
    status: "running",
    task_id: taskId,
  });
}

function makeStoryboard(taskId: TaskId = TASK_ID) {
  return storyboardSchema.parse({
    config: {
      api_video_params: { duration: 5 },
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
      task_id: taskId,
    },
    frames: [{ image_prompt: null, index: 0, narration: "safe narration" }],
    title: "Fixture",
  });
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

function expectSanitizedStorageFailure(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "STORAGE_FAILED",
    message: "Storage operation failed",
    retryable: false,
  });
  const rendered = String(error);
  for (const value of forbidden) {
    expect(rendered).not.toContain(value);
  }
}

function withProcessPlatform<T>(platform: NodeJS.Platform, operation: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) {
    throw new Error("process.platform descriptor is unavailable");
  }
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  try {
    return operation();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
  }
}

async function withProcessPlatformAsync<T>(
  platform: NodeJS.Platform,
  operation: () => Promise<T>,
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) {
    throw new Error("process.platform descriptor is unavailable");
  }
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  try {
    return await operation();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
  }
}

async function createFileSymlink(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, "file");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      error !== null &&
      typeof error === "object" &&
      Reflect.get(error, "code") === "EPERM"
    ) {
      return false;
    }
    throw error;
  }
}

async function createDirectorySymlink(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, "dir");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      error !== null &&
      typeof error === "object" &&
      Reflect.get(error, "code") === "EPERM"
    ) {
      return false;
    }
    throw error;
  }
}

describe("FsTaskStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-store-")));
    cryptoAudit.nextUuid = undefined;
    fsAudit.afterClose = undefined;
    fsAudit.afterLstat = undefined;
    fsAudit.afterOpen = undefined;
    fsAudit.afterRename = undefined;
    fsAudit.beforeMkdir = undefined;
    fsAudit.beforeOpen = undefined;
    fsAudit.beforeRename = undefined;
    fsAudit.descriptorPaths.clear();
    fsAudit.failClose = undefined;
    fsAudit.failLstat = undefined;
    fsAudit.failNextRename = false;
    fsAudit.failOpen = undefined;
    fsAudit.failRenameAt = undefined;
    fsAudit.failStat = undefined;
    fsAudit.failSync = undefined;
    fsAudit.fstatCounts.clear();
    fsAudit.operations.length = 0;
    fsAudit.onMkdirResult = undefined;
    fsAudit.onOpen = undefined;
    fsAudit.onSync = undefined;
    fsAudit.renameCount = 0;
  });

  afterEach(async () => {
    await chmod(tasksRoot, 0o700).catch(() => undefined);
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("preserves original creation origin across status writes and rejects rebinding or removal", async () => {
    const store = new FsTaskStore(tasksRoot);
    const run = { ...makeRun(TASK_ID), origin: { kind: "creation" as const, operation_id: "direct_original", task_session_id: "task_session_original" } };
    await store.saveRun(run);
    await store.saveRun({ ...run, status: "completed" });
    expect((await new FsTaskStore(tasksRoot).loadRun(TASK_ID))?.origin).toEqual(run.origin);
    await expect(store.saveRun({ ...run, origin: { kind: "standalone" } })).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(store.saveRun(makeRun(TASK_ID))).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect((await store.loadRun(TASK_ID))?.status).toBe("completed");
  });

  it("persists current run and metadata schemas and preserves only versioned config fields", async () => {
    const store = new FsTaskStore(tasksRoot);
    const run = makeRun(TASK_ID);
    const metadata = makeMetadata();
    const storyboard = makeStoryboard();

    await store.saveRun(run);
    await store.saveMetadata(TASK_ID, metadata);
    await store.saveStoryboard(TASK_ID, storyboard);
    await store.saveConfigSnapshot(TASK_ID, storyboard.config);

    await expect(store.loadRun(TASK_ID)).resolves.toEqual(run);
    await expect(store.loadMetadata(TASK_ID)).resolves.toEqual(metadata);
    await expect(store.loadStoryboard(TASK_ID)).resolves.toMatchObject({
      config: { api_video_params: null },
      frames: [{ image_prompt: null }],
    });

    const taskDirectory = join(tasksRoot, TASK_ID);
    const legacyPayload = JSON.parse(await readFile(join(taskDirectory, "storyboard.json"), "utf8"));
    const snapshotPayload = JSON.parse(
      await readFile(join(taskDirectory, "config.snapshot.json"), "utf8"),
    );
    expect(legacyPayload.config).not.toHaveProperty("api_video_params");
    expect(snapshotPayload).toEqual({
      config: storyboard.config,
      schema_version: 1,
      task_id: TASK_ID,
    });
    expect(snapshotPayload.config.api_video_params).toEqual({ duration: 5 });
  });

  it("preserves native canonical path casing when running with Windows semantics", async () => {
    const mixedCaseRoot = join(tasksRoot, "MixedCaseRoot");
    await mkdir(mixedCaseRoot);
    const nativeCanonicalRoot = await realpath(mixedCaseRoot);

    const validated = withProcessPlatform("win32", () =>
      validateTasksRoot(nativeCanonicalRoot),
    );

    expect(validated).toBe(nativeCanonicalRoot);
  });

  it("case-folds only Windows process-lock key roots", async () => {
    const lockModule: object = await import("../src/task-lock.js");
    const lockKeyRoot = Reflect.get(lockModule, "processTaskLockKeyRoot");

    expect(lockKeyRoot).toBeTypeOf("function");
    if (typeof lockKeyRoot !== "function") {
      return;
    }
    expect(lockKeyRoot("C:\\OnePix\\Tasks", "win32")).toBe("c:\\onepix\\tasks");
    expect(lockKeyRoot("/Volumes/OnePix/Tasks", "darwin")).toBe(
      "/Volumes/OnePix/Tasks",
    );
  });

  it("returns undefined only for the initial DirectoryGuard ENOENT", async () => {
    await expect(
      DirectoryGuard.tryOpen(join(tasksRoot, "missing-directory")),
    ).resolves.toBeUndefined();
  });

  it("converts a non-ENOENT initial DirectoryGuard lookup failure", async () => {
    const directory = join(tasksRoot, "initial-lookup-failure");
    await mkdir(directory);
    fsAudit.failLstat = { code: "EACCES", path: directory };

    expectSanitizedStorageFailure(
      await captureFailure(DirectoryGuard.tryOpen(directory)),
      "audited lstat failure",
    );
  });

  it("converts a DirectoryGuard open failure", async () => {
    const directory = join(tasksRoot, "open-failure");
    await mkdir(directory);
    fsAudit.failOpen = { code: "EIO", path: directory };

    expectSanitizedStorageFailure(
      await captureFailure(DirectoryGuard.tryOpen(directory)),
      "audited open failure",
    );
  });

  it("converts a DirectoryGuard handle-stat failure and closes the handle", async () => {
    const directory = join(tasksRoot, "handle-stat-failure");
    await mkdir(directory);
    fsAudit.failStat = { code: "EIO", path: directory };

    expectSanitizedStorageFailure(
      await captureFailure(DirectoryGuard.tryOpen(directory)),
      "audited stat failure",
    );
    expect(fsAudit.operations).toContainEqual({ kind: "close", path: directory });
  });

  it("converts a post-open DirectoryGuard ENOENT and closes the handle", async () => {
    const directory = join(tasksRoot, "post-open-missing");
    const movedDirectory = join(tasksRoot, "post-open-missing-moved");
    await mkdir(directory);
    fsAudit.afterOpen = async (path) => {
      if (path !== directory) {
        return false;
      }
      await rename(directory, movedDirectory);
      return true;
    };

    let error: unknown;
    try {
      error = await captureFailure(DirectoryGuard.tryOpen(directory));
    } finally {
      await rename(movedDirectory, directory);
    }

    expectSanitizedStorageFailure(error, directory);
    expect(fsAudit.operations).toContainEqual({ kind: "close", path: directory });
  });

  it("rejects api-key metadata without changing persisted bytes", async () => {
    const store = new FsTaskStore(tasksRoot);
    const metadataPath = join(tasksRoot, TASK_ID, "metadata.json");
    await store.saveMetadata(TASK_ID, makeMetadata());
    const before = await readFile(metadataPath);
    const unsafe = taskMetadataSchema.parse({
      ...makeMetadata(),
      input: { api_key: "provider-secret" },
    });

    expectSanitizedStorageFailure(
      await captureFailure(store.saveMetadata(TASK_ID, unsafe)),
      tasksRoot,
      "provider-secret",
    );
    expect(await readFile(metadataPath)).toEqual(before);
  });

  it("rejects raw provider responses in config snapshots without changing persisted bytes", async () => {
    const store = new FsTaskStore(tasksRoot);
    const storyboard = makeStoryboard();
    const snapshotPath = join(tasksRoot, TASK_ID, "config.snapshot.json");
    await store.saveConfigSnapshot(TASK_ID, storyboard.config);
    const before = await readFile(snapshotPath);
    const unsafe = {
      ...storyboard.config,
      template_params: { raw_model_response: { body: "provider-secret" } },
    };

    expectSanitizedStorageFailure(
      await captureFailure(store.saveConfigSnapshot(TASK_ID, unsafe)),
      tasksRoot,
      "provider-secret",
    );
    expect(await readFile(snapshotPath)).toEqual(before);
  });

  it("rejects mismatched and history-unsafe snapshots before filesystem mutation", async () => {
    const store = new FsTaskStore(tasksRoot);
    const config = makeStoryboard().config;
    const invalidConfigs = [
      { ...config, task_id: "task_other" },
      {
        ...config,
        template_params: { raw_model_response: { body: "provider-secret" } },
      },
    ];

    for (const invalid of invalidConfigs) {
      fsAudit.operations.length = 0;
      expectSanitizedStorageFailure(
        await captureFailure(store.saveConfigSnapshot(TASK_ID, invalid)),
        tasksRoot,
        "provider-secret",
      );
      expect(fsAudit.operations).toEqual([]);
      expect(await readdir(tasksRoot)).toEqual([]);
    }
  });

  it("rejects signed URLs in legacy storyboard writes without changing persisted bytes", async () => {
    const store = new FsTaskStore(tasksRoot);
    const storyboard = makeStoryboard();
    const storyboardPath = join(tasksRoot, TASK_ID, "storyboard.json");
    await store.saveStoryboard(TASK_ID, storyboard);
    const before = await readFile(storyboardPath);
    const unsafe = storyboardSchema.parse({
      ...storyboard,
      content_metadata: {
        cover_url: "https://media.example/item?X-Amz-Signature=signed-secret",
        title: "Unsafe",
      },
    });

    expectSanitizedStorageFailure(
      await captureFailure(store.saveStoryboard(TASK_ID, unsafe)),
      tasksRoot,
      "signed-secret",
    );
    expect(await readFile(storyboardPath)).toEqual(before);
  });

  it("rejects history-unsafe run errors before changing persisted bytes", async () => {
    const store = new FsTaskStore(tasksRoot);
    const runPath = join(tasksRoot, TASK_ID, "run.json");
    await store.saveRun(makeRun(TASK_ID));
    const before = await readFile(runPath);
    const unsafe = {
      ...makeRun(TASK_ID, "failed"),
      error: {
        code: "WORKFLOW_FAILED",
        message: "Authorization: Bearer provider-secret",
        retryable: false,
      },
    } as TaskRunV1;

    expectSanitizedStorageFailure(
      await captureFailure(store.saveRun(unsafe)),
      tasksRoot,
      "provider-secret",
    );
    expect(await readFile(runPath)).toEqual(before);
  });

  it("syncs each parent entry after first creating the tasks root and task directory", async () => {
    const futureRoot = join(tasksRoot, "future-tasks");
    const taskDirectory = join(futureRoot, TASK_ID);
    const store = new FsTaskStore(futureRoot);
    const durableParent = await realpath(tasksRoot);
    fsAudit.operations.length = 0;

    await store.saveRun(makeRun(TASK_ID));

    const rootMkdir = fsAudit.operations.findIndex(
      (entry) => entry.kind === "mkdir" && entry.path === futureRoot,
    );
    const parentSync = fsAudit.operations.findIndex(
      (entry) => entry.kind === "sync" && entry.path === durableParent,
    );
    const parentOpen = fsAudit.operations.findIndex(
      (entry, index) =>
        index > rootMkdir && entry.kind === "open" && entry.path === durableParent,
    );
    const taskMkdir = fsAudit.operations.findIndex(
      (entry) => entry.kind === "mkdir" && entry.path === taskDirectory,
    );
    const rootSync = fsAudit.operations.findIndex(
      (entry) => entry.kind === "sync" && entry.path === futureRoot,
    );
    const rootSyncOpen = fsAudit.operations.findIndex(
      (entry, index) =>
        index > taskMkdir && entry.kind === "open" && entry.path === futureRoot,
    );
    expect(rootMkdir).toBeGreaterThanOrEqual(0);
    const parentDurability = parentSync >= 0 ? parentSync : parentOpen;
    const rootDurability = rootSync >= 0 ? rootSync : rootSyncOpen;
    expect(parentDurability).toBeGreaterThan(rootMkdir);
    expect(taskMkdir).toBeGreaterThan(parentDurability);
    expect(rootDurability).toBeGreaterThan(taskMkdir);
    if (process.platform !== "win32") {
      expect(parentSync).toBeGreaterThan(rootMkdir);
      expect(rootSync).toBeGreaterThan(taskMkdir);
    }
  });

  it("fails before creating a tasks root when its parent guard cannot be acquired", async () => {
    const futureRoot = join(tasksRoot, "failed-tasks");
    const store = new FsTaskStore(futureRoot);
    fsAudit.failOpen = { code: "EIO", path: await realpath(tasksRoot) };

    expectSanitizedStorageFailure(
      await captureFailure(store.saveRun(makeRun(TASK_ID))),
      tasksRoot,
    );
    expect(await readdir(tasksRoot)).not.toContain("failed-tasks");
  });

  it("syncs each retained parent when two root creators race through EEXIST", async () => {
    const futureRoot = join(tasksRoot, "raced-tasks");
    const durableParent = await realpath(tasksRoot);
    const firstTask = "task_creator_a" as TaskId;
    const secondTask = "task_creator_b" as TaskId;
    const firstStore = new FsTaskStore(futureRoot);
    const secondStore = new FsTaskStore(futureRoot);
    let releaseMkdir: () => void = () => undefined;
    const mkdirGate = new Promise<void>((resolvePromise) => {
      releaseMkdir = resolvePromise;
    });
    let signalBothAtMkdir: () => void = () => undefined;
    const bothAtMkdir = new Promise<void>((resolvePromise) => {
      signalBothAtMkdir = resolvePromise;
    });
    let mkdirArrivals = 0;
    const mkdirOutcomes: Array<"created" | "EEXIST" | "error"> = [];
    let parentSyncAttempts = 0;
    fsAudit.beforeMkdir = (path) => {
      if (path !== futureRoot) {
        return;
      }
      mkdirArrivals += 1;
      if (mkdirArrivals === 2) {
        signalBothAtMkdir();
      }
      return mkdirGate;
    };
    fsAudit.onMkdirResult = (path, outcome) => {
      if (path === futureRoot) {
        mkdirOutcomes.push(outcome);
      }
    };
    fsAudit.onSync = (path) => {
      if (path === durableParent) {
        parentSyncAttempts += 1;
      }
    };

    const firstWrite = firstStore.saveRun(makeRun(firstTask));
    const secondWrite = secondStore.saveRun(makeRun(secondTask));
    await bothAtMkdir;
    releaseMkdir();
    await Promise.all([firstWrite, secondWrite]);

    expect(mkdirArrivals).toBe(2);
    expect(mkdirOutcomes.sort()).toEqual(["EEXIST", "created"]);
    expect(parentSyncAttempts).toBe(2);
    await expect(firstStore.loadRun(firstTask)).resolves.toEqual(makeRun(firstTask));
    await expect(secondStore.loadRun(secondTask)).resolves.toEqual(makeRun(secondTask));
  });

  it("syncs tasksRoot after a task-directory mkdir reports EEXIST", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    await store.saveRun(makeRun(TASK_ID));
    fsAudit.operations.length = 0;

    await store.saveRun(makeRun(TASK_ID));

    const taskMkdir = fsAudit.operations.findIndex(
      (entry) => entry.kind === "mkdir" && entry.path === taskDirectory,
    );
    const rootSync = fsAudit.operations.findIndex(
      (entry, index) =>
        index > taskMkdir && entry.kind === "sync" && entry.path === tasksRoot,
    );
    const rootOpen = fsAudit.operations.findIndex(
      (entry, index) =>
        index > taskMkdir && entry.kind === "open" && entry.path === tasksRoot,
    );
    expect(taskMkdir).toBeGreaterThanOrEqual(0);
    expect(rootSync >= 0 ? rootSync : rootOpen).toBeGreaterThan(taskMkdir);
    if (process.platform !== "win32") {
      expect(rootSync).toBeGreaterThan(taskMkdir);
    }
  });

  it("uses a same-directory restrictive temp, sync-close-rename-directory-sync order, and cleans it", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);

    fsAudit.operations.length = 0;
    await store.saveRun(makeRun(TASK_ID));

    const renameOperation = fsAudit.operations.find((entry) => entry.kind === "rename");
    expect(renameOperation).toBeDefined();
    if (renameOperation === undefined || renameOperation.kind !== "rename") {
      throw new Error("Expected rename audit entry");
    }
    const temporary = renameOperation.from;
    const target = renameOperation.to;
    expect(dirname(temporary)).toBe(taskDirectory);
    expect(temporary).toMatch(/\.run\.json\.[0-9a-f-]{36}\.tmp$/u);
    expect(target).toBe(join(taskDirectory, "run.json"));
    const temporarySyncIndex = fsAudit.operations.findIndex(
      (entry) => entry.kind === "sync" && entry.path === temporary,
    );
    const temporaryCloseIndex = fsAudit.operations.findIndex(
      (entry) => entry.kind === "close" && entry.path === temporary,
    );
    const renameIndex = fsAudit.operations.indexOf(renameOperation);
    expect(temporarySyncIndex).toBeGreaterThanOrEqual(0);
    expect(temporaryCloseIndex).toBeGreaterThanOrEqual(0);
    expect(renameIndex).toBeGreaterThanOrEqual(0);
    expect(temporarySyncIndex).toBeLessThan(temporaryCloseIndex);
    expect(temporaryCloseIndex).toBeLessThan(renameIndex);
    const directorySyncIndex = fsAudit.operations.findIndex(
      (entry) => entry.kind === "sync" && entry.path === taskDirectory,
    );
    if (process.platform === "win32" && directorySyncIndex === -1) {
      expect(directorySyncIndex).toBe(-1);
    } else {
      expect(directorySyncIndex).toBeGreaterThanOrEqual(0);
      expect(renameIndex).toBeLessThan(directorySyncIndex);
    }
    if (process.platform !== "win32") {
      expect((await stat(target)).mode & 0o077).toBe(0);
    }
    expect(await readdir(taskDirectory)).toEqual(["run.json"]);
  });

  it("removes its temp file when atomic replacement fails", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    fsAudit.failNextRename = true;

    const error = await captureFailure(store.saveMetadata(TASK_ID, makeMetadata()));

    expectSanitizedStorageFailure(error, tasksRoot, "safe title");
    expect(
      fsAudit.operations.some(
        (entry) =>
          entry.kind === "open" &&
          entry.path.startsWith(join(taskDirectory, ".metadata.json.")) &&
          entry.path.endsWith(".tmp"),
      ),
    ).toBe(true);
    expect(await readdir(taskDirectory)).toEqual([]);
  });

  it("retries a transient first temp identity failure and cleans the proven temp", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const uuid = "22222222-2222-4222-8222-222222222222";
    const temporary = join(taskDirectory, `.run.json.${uuid}.tmp`);
    await mkdir(taskDirectory);
    cryptoAudit.nextUuid = uuid;
    fsAudit.failStat = { code: "EIO", path: temporary };

    const error = await captureFailure(
      writeAtomicJson(taskDirectory, "run.json", makeRun(TASK_ID)),
    );

    expectSanitizedStorageFailure(error, "audited stat failure");
    expect(fsAudit.fstatCounts.get(temporary)).toBe(2);
    expect(fsAudit.operations).toContainEqual({ kind: "close", path: temporary });
    expect(await readdir(taskDirectory)).toEqual([]);
  });

  it("leaves a foreign single-link replacement when temp identity stays unknown", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const uuid = "44444444-4444-4444-8444-444444444444";
    const temporary = join(taskDirectory, `.run.json.${uuid}.tmp`);
    const replacementSource = join(tasksRoot, "foreign-single-link-replacement");
    const externalBytes = "foreign-single-link-bytes";
    await mkdir(taskDirectory);
    await writeFile(replacementSource, externalBytes);
    cryptoAudit.nextUuid = uuid;
    fsAudit.failStat = { code: "EIO", path: temporary, remaining: 2 };
    fsAudit.afterOpen = async (path) => {
      if (path !== temporary) {
        return false;
      }
      await unlink(temporary);
      await rename(replacementSource, temporary);
      return true;
    };

    const error = await captureFailure(
      writeAtomicJson(taskDirectory, "run.json", makeRun(TASK_ID)),
    );

    expectSanitizedStorageFailure(error, externalBytes);
    expect(await readFile(temporary, "utf8")).toBe(externalBytes);
    expect((await stat(temporary)).nlink).toBe(1);
    expect(fsAudit.fstatCounts.get(temporary)).toBe(2);
  });

  it("leaves a hardlink replacement untouched when first temp identity fails", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const uuid = "33333333-3333-4333-8333-333333333333";
    const temporary = join(taskDirectory, `.run.json.${uuid}.tmp`);
    const external = join(tasksRoot, "external-hardlink-replacement");
    const externalBytes = "external-hardlink-bytes";
    await mkdir(taskDirectory);
    await writeFile(external, externalBytes);
    cryptoAudit.nextUuid = uuid;
    fsAudit.failStat = { code: "EIO", path: temporary };
    fsAudit.afterOpen = async (path) => {
      if (path !== temporary) {
        return false;
      }
      await unlink(temporary);
      await link(external, temporary);
      return true;
    };

    const error = await captureFailure(
      writeAtomicJson(taskDirectory, "run.json", makeRun(TASK_ID)),
    );

    expectSanitizedStorageFailure(error, externalBytes);
    expect(await readFile(external, "utf8")).toBe(externalBytes);
    expect(await readFile(temporary, "utf8")).toBe(externalBytes);
    expect((await stat(temporary)).nlink).toBe(2);
  });

  it("does not unlink a foreign temp when exclusive creation reports EEXIST", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const uuid = "11111111-1111-4111-8111-111111111111";
    const foreignTemp = join(taskDirectory, `.run.json.${uuid}.tmp`);
    await mkdir(taskDirectory);
    await writeFile(foreignTemp, "foreign-temp-bytes");
    cryptoAudit.nextUuid = uuid;

    const error = await captureFailure(writeAtomicJson(taskDirectory, "run.json", makeRun(TASK_ID)));

    expectSanitizedStorageFailure(error, tasksRoot, "foreign-temp-bytes");
    expect(await readFile(foreignTemp, "utf8")).toBe("foreign-temp-bytes");
  });

  it("rejects a temp that gains a hard link before writing", async () => {
    const store = new FsTaskStore(tasksRoot);
    const outside = join(tasksRoot, "outside-temp-link");
    fsAudit.afterOpen = async (path) => {
      if (!/\.metadata\.json\.[0-9a-f-]{36}\.tmp$/u.test(path)) {
        return false;
      }
      await link(path, outside);
      return true;
    };

    const error = await captureFailure(store.saveMetadata(TASK_ID, makeMetadata()));

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(await readFile(outside, "utf8")).toBe("");
  });

  it("rejects malformed, oversized, mismatched, and traversal current data without disclosure", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    await mkdir(taskDirectory);
    const malformed = '{"schema_version":1,"secret":"provider-content"}';
    await writeFile(join(taskDirectory, "run.json"), malformed);

    expectSanitizedStorageFailure(
      await captureFailure(store.loadRun(TASK_ID)),
      tasksRoot,
      "provider-content",
    );

    await writeFile(join(taskDirectory, "run.json"), "x".repeat(1_048_577));
    expectSanitizedStorageFailure(await captureFailure(store.loadRun(TASK_ID)), tasksRoot);

    expectSanitizedStorageFailure(
      await captureFailure(store.saveMetadata(TASK_ID, makeMetadata("task_other" as TaskId))),
      tasksRoot,
    );
    expectSanitizedStorageFailure(
      await captureFailure(store.loadRun("../outside" as TaskId)),
      tasksRoot,
    );
  });

  it("enforces the strict 1 MiB JSON write cap before creating a temp file", async () => {
    const store = new FsTaskStore(tasksRoot);
    const oversized = taskMetadataSchema.parse({
      created_at: "2026-07-13T12:00:00.000Z",
      input: { blob: "x".repeat(1_048_576) },
      status: "running",
      task_id: TASK_ID,
    });

    expectSanitizedStorageFailure(
      await captureFailure(store.saveMetadata(TASK_ID, oversized)),
      tasksRoot,
    );
    const taskDirectory = join(tasksRoot, TASK_ID);
    expect(await readdir(taskDirectory)).toEqual([]);
  });

  it("rejects non-JSON atomic values and cross-task current documents", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    await mkdir(taskDirectory);

    expectSanitizedStorageFailure(
      await captureFailure(writeAtomicJson(taskDirectory, "undefined.json", undefined)),
    );

    await writeFile(
      join(taskDirectory, "metadata.json"),
      JSON.stringify(makeMetadata("task_other" as TaskId)),
    );
    expectSanitizedStorageFailure(await captureFailure(store.loadMetadata(TASK_ID)));

    await writeFile(
      join(taskDirectory, "storyboard.json"),
      JSON.stringify(makeStoryboard("task_other" as TaskId)),
    );
    expectSanitizedStorageFailure(await captureFailure(store.loadStoryboard(TASK_ID)));
  });

  it("fails closed when a current file disappears after its initial probe", async () => {
    const store = new FsTaskStore(tasksRoot);
    const runPath = join(tasksRoot, TASK_ID, "run.json");
    await store.saveRun(makeRun(TASK_ID));
    fsAudit.beforeOpen = (path) => {
      if (path !== runPath) {
        return undefined;
      }
      return unlink(runPath);
    };

    expectSanitizedStorageFailure(
      await captureFailure(store.loadRun(TASK_ID)),
      tasksRoot,
    );
  });

  it("fails closed when a task directory disappears after helper discovery", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedTask = join(tasksRoot, "moved-missing-task");
    await store.saveRun(makeRun(TASK_ID));
    fsAudit.beforeOpen = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return rename(taskDirectory, movedTask);
    };

    let error: unknown;
    try {
      error = await captureFailure(store.loadRun(TASK_ID));
    } finally {
      await rename(movedTask, taskDirectory);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
  });

  it("rejects a task-directory replacement after its first positive identity lookup", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = `${tasksRoot}-moved-task-acquisition`;
    const replacementDirectory = `${tasksRoot}-replacement-task-acquisition`;
    const replacementRun = join(replacementDirectory, "run.json");
    const replacementBytes = `${JSON.stringify(makeRun(TASK_ID, "completed"))}\n`;
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(replacementDirectory);
    await writeFile(replacementRun, replacementBytes);
    fsAudit.afterLstat = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(replacementDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.loadRun(TASK_ID));
    } finally {
      await rename(taskDirectory, replacementDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    const replacementAfter = await readFile(replacementRun, "utf8");
    await rm(replacementDirectory, { force: true, recursive: true });
    expectSanitizedStorageFailure(error, tasksRoot);
    expect(replacementAfter).toBe(replacementBytes);
  });

  it("fails closed instead of following a current-file symlink", async ({ skip }) => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const outside = join(tasksRoot, "outside-run.json");
    await mkdir(taskDirectory);
    await writeFile(outside, JSON.stringify(makeRun(TASK_ID)));
    if (!(await createFileSymlink(outside, join(taskDirectory, "run.json")))) {
      skip("Windows denied symlink creation with EPERM");
      return;
    }

    expectSanitizedStorageFailure(await captureFailure(store.loadRun(TASK_ID)), tasksRoot);
    expect(JSON.parse(await readFile(outside, "utf8"))).toEqual(makeRun(TASK_ID));
  });

  it("fails closed on a hard-linked current file without changing the outside inode", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const outside = join(tasksRoot, "outside-hardlink-run.json");
    const outsideBytes = JSON.stringify(makeRun(TASK_ID));
    await mkdir(taskDirectory);
    await writeFile(outside, outsideBytes);
    await link(outside, join(taskDirectory, "run.json"));

    expectSanitizedStorageFailure(await captureFailure(store.loadRun(TASK_ID)), tasksRoot);
    expect(await readFile(outside, "utf8")).toBe(outsideBytes);
  });

  it("fails closed when the task directory identity changes after file preflight", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-original-task");
    const outsideDirectory = join(tasksRoot, "outside-directory");
    const outsideRun = join(outsideDirectory, "run.json");
    const outsideBytes = JSON.stringify(makeRun(TASK_ID, "completed"));
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(outsideDirectory);
    await writeFile(outsideRun, outsideBytes);
    fsAudit.beforeOpen = (path) => {
      if (path !== join(taskDirectory, "run.json")) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.loadRun(TASK_ID));
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(await readFile(outsideRun, "utf8")).toBe(outsideBytes);
  });

  it("rejects a task-directory replacement between ensure and atomic write", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-handoff-task");
    const outsideDirectory = join(tasksRoot, "outside-handoff-directory");
    const outsideMetadata = join(outsideDirectory, "metadata.json");
    const outsideBytes = JSON.stringify(makeMetadata());
    await mkdir(taskDirectory);
    await mkdir(outsideDirectory);
    await writeFile(outsideMetadata, outsideBytes);
    fsAudit.afterClose = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.saveMetadata(TASK_ID, {
        ...makeMetadata(),
        input: { title: "replacement-write" },
      }));
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectSanitizedStorageFailure(error, tasksRoot, "replacement-write");
    expect(await readFile(outsideMetadata, "utf8")).toBe(outsideBytes);
  });

  it("marks only pending and running current runs interrupted in task-id order", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskA = "task_a" as TaskId;
    const taskC = "task_c" as TaskId;
    const taskZ = "task_z" as TaskId;
    await store.saveRun(makeRun(taskZ, "running"));
    await store.saveRun(makeRun(taskC, "completed"));
    await store.saveRun(makeRun(taskA, "pending"));
    await mkdir(join(tasksRoot, "task_legacy"));
    await writeFile(join(tasksRoot, "task_legacy", "metadata.json"), "{}");

    await expect(store.listInterrupted()).resolves.toEqual([]);

    const interrupted = await store.markUnfinishedInterrupted("2026-07-15T01:02:03.000Z");

    expect(interrupted).toEqual([taskA, taskZ]);
    await expect(store.listInterrupted()).resolves.toEqual([taskA, taskZ]);
    await expect(store.loadRun(taskA)).resolves.toMatchObject({
      status: "interrupted",
      updated_at: "2026-07-15T01:02:03.000Z",
    });
    await expect(store.loadRun(taskZ)).resolves.toMatchObject({ status: "interrupted" });
    await expect(store.loadRun(taskC)).resolves.toEqual(makeRun(taskC, "completed"));
  });

  it("preflights history safety for every interruption and rollback record before writing", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskA = "task_a" as TaskId;
    const taskB = "task_b" as TaskId;
    await store.saveRun(makeRun(taskA, "running"));
    const runAPath = join(tasksRoot, taskA, "run.json");
    const beforeA = await readFile(runAPath);
    await mkdir(join(tasksRoot, taskB));
    await writeFile(
      join(tasksRoot, taskB, "run.json"),
      JSON.stringify({
        ...makeRun(taskB, "running"),
        error: {
          code: "WORKFLOW_FAILED",
          message: "Authorization: Bearer unsafe-history",
          retryable: false,
        },
      }),
    );
    fsAudit.renameCount = 0;

    expectSanitizedStorageFailure(
      await captureFailure(store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z")),
      tasksRoot,
      "unsafe-history",
    );
    expect(await readFile(runAPath)).toEqual(beforeA);
    expect(fsAudit.renameCount).toBe(0);
  });

  it("fails closed when tasksRoot disappears after its initial helper probe", async () => {
    const store = new FsTaskStore(tasksRoot);
    const movedRoot = `${tasksRoot}-moved-probe`;
    await store.saveRun(makeRun(TASK_ID));
    fsAudit.beforeOpen = (path) => {
      if (path !== tasksRoot) {
        return undefined;
      }
      return rename(tasksRoot, movedRoot);
    };

    let error: unknown;
    try {
      error = await captureFailure(
        store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z"),
      );
    } finally {
      await rename(movedRoot, tasksRoot);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
  });

  it("rejects a tasksRoot replacement after its first positive identity lookup", async () => {
    const store = new FsTaskStore(tasksRoot);
    const movedOriginal = `${tasksRoot}-moved-root-acquisition`;
    const replacementRoot = `${tasksRoot}-replacement-root-acquisition`;
    const replacementRun = join(replacementRoot, TASK_ID, "run.json");
    const replacementBytes = `${JSON.stringify(makeRun(TASK_ID, "running"))}\n`;
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(join(replacementRoot, TASK_ID), { recursive: true });
    await writeFile(replacementRun, replacementBytes);
    fsAudit.afterLstat = (path) => {
      if (path !== tasksRoot) {
        return undefined;
      }
      return (async () => {
        await rename(tasksRoot, movedOriginal);
        await rename(replacementRoot, tasksRoot);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(
        store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z"),
      );
    } finally {
      await rename(tasksRoot, replacementRoot);
      await rename(movedOriginal, tasksRoot);
    }

    const replacementAfter = await readFile(replacementRun, "utf8");
    await rm(replacementRoot, { force: true, recursive: true });
    expectSanitizedStorageFailure(error, tasksRoot);
    expect(replacementAfter).toBe(replacementBytes);
  });

  it("retains tasksRoot identity across interruption discovery and task work", async () => {
    const store = new FsTaskStore(tasksRoot);
    const movedRoot = `${tasksRoot}-moved-handoff`;
    const outsideRoot = `${tasksRoot}-outside-handoff`;
    const outsideRun = join(outsideRoot, TASK_ID, "run.json");
    const outsideBytes = `${JSON.stringify(makeRun(TASK_ID, "running"))}\n`;
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(join(outsideRoot, TASK_ID), { recursive: true });
    await writeFile(outsideRun, outsideBytes);
    fsAudit.afterClose = (path) => {
      if (path !== tasksRoot) {
        return undefined;
      }
      return (async () => {
        await rename(tasksRoot, movedRoot);
        await rename(outsideRoot, tasksRoot);
      })();
    };

    let error: unknown;
    try {
      try {
        await store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z");
      } catch (caught) {
        error = caught;
      }
    } finally {
      await rename(tasksRoot, outsideRoot);
      await rename(movedRoot, tasksRoot);
    }

    const outsideAfter = await readFile(outsideRun, "utf8");
    await rm(outsideRoot, { force: true, recursive: true });
    expectSanitizedStorageFailure(error, tasksRoot);
    expect(outsideAfter).toBe(outsideBytes);
  });

  it("fails closed when a discovered task disappears during identity acquisition", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedTask = join(tasksRoot, "moved-mark-acquisition-task");
    await store.saveRun(makeRun(TASK_ID));
    fsAudit.beforeOpen = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return rename(taskDirectory, movedTask);
    };

    let error: unknown;
    try {
      try {
        await store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z");
      } catch (caught) {
        error = caught;
      }
    } finally {
      await rename(movedTask, taskDirectory);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
  });

  it("keeps the discovered task identity when its path is replaced after run read", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const runPath = join(taskDirectory, "run.json");
    const movedTask = join(tasksRoot, "moved-mark-read-task");
    const replacementTask = `${tasksRoot}-replacement-mark-read-task`;
    const replacementRun = join(replacementTask, "run.json");
    const replacementBytes = `${JSON.stringify(makeRun(TASK_ID, "completed"))}\n`;
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(replacementTask);
    await writeFile(replacementRun, replacementBytes);
    fsAudit.afterClose = (path) => {
      if (path !== runPath) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedTask);
        await rename(replacementTask, taskDirectory);
      })();
    };

    let error: unknown;
    let replacementAfter = "";
    try {
      try {
        await store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z");
      } catch (caught) {
        error = caught;
      }
    } finally {
      await rename(taskDirectory, replacementTask);
      replacementAfter = await readFile(replacementRun, "utf8");
      await rename(movedTask, taskDirectory);
      await rm(replacementTask, { force: true, recursive: true });
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(replacementAfter).toBe(replacementBytes);
  });

  it("does not recreate a discovered task that disappears after run read", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const runPath = join(taskDirectory, "run.json");
    const movedTask = join(tasksRoot, "moved-mark-read-disappeared-task");
    const originalBytes = await (async () => {
      await store.saveRun(makeRun(TASK_ID));
      return readFile(runPath);
    })();
    fsAudit.afterClose = (path) => {
      if (path !== runPath) {
        return undefined;
      }
      return rename(taskDirectory, movedTask);
    };

    let error: unknown;
    let recreated = false;
    let movedBytes = Buffer.alloc(0);
    try {
      try {
        await store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z");
      } catch (caught) {
        error = caught;
      }
      recreated = await stat(taskDirectory).then(
        () => true,
        () => false,
      );
      movedBytes = await readFile(join(movedTask, "run.json"));
    } finally {
      await rm(taskDirectory, { force: true, recursive: true });
      await rename(movedTask, taskDirectory);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(recreated).toBe(false);
    expect(movedBytes).toEqual(originalBytes);
  });

  it("does not overwrite a terminal save that entered the shared task lock first", async () => {
    const store = new FsTaskStore(tasksRoot);
    const running = makeRun(TASK_ID, "running");
    const completed = {
      ...makeRun(TASK_ID, "completed"),
      updated_at: "2026-07-15T01:00:00.000Z",
    };
    await store.saveRun(running);
    fsAudit.renameCount = 0;
    let releaseRename: () => void = () => undefined;
    const renameGate = new Promise<void>((resolvePromise) => {
      releaseRename = resolvePromise;
    });
    let signalRenameReached: () => void = () => undefined;
    const renameReached = new Promise<void>((resolvePromise) => {
      signalRenameReached = resolvePromise;
    });
    fsAudit.beforeRename = (_from, to) => {
      if (to !== join(tasksRoot, TASK_ID, "run.json")) {
        return undefined;
      }
      signalRenameReached();
      return renameGate;
    };

    const terminalSave = store.saveRun(completed);
    await renameReached;
    const interrupted = store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z");
    releaseRename();

    await terminalSave;
    await expect(interrupted).resolves.toEqual([]);
    await expect(store.loadRun(TASK_ID)).resolves.toEqual(completed);
  });

  it("rolls back already changed runs when a later interruption write fails", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskA = "task_a" as TaskId;
    const taskB = "task_b" as TaskId;
    const originalA = makeRun(taskA, "running");
    const originalB = makeRun(taskB, "pending");
    await store.saveRun(originalA);
    await store.saveRun(originalB);
    fsAudit.renameCount = 0;
    fsAudit.failRenameAt = 2;

    const error = await captureFailure(
      store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z"),
    );

    expectSanitizedStorageFailure(error, tasksRoot);
    await expect(store.loadRun(taskA)).resolves.toEqual(originalA);
    await expect(store.loadRun(taskB)).resolves.toEqual(originalB);
  });

  it("uses the preflight task identity when rollback follows a directory replacement", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskA = "task_a" as TaskId;
    const taskB = "task_b" as TaskId;
    const taskADirectory = join(tasksRoot, taskA);
    const taskBRun = join(tasksRoot, taskB, "run.json");
    const movedTaskA = join(tasksRoot, "moved-rollback-task-a");
    const replacementTaskA = `${tasksRoot}-replacement-rollback-task-a`;
    const replacementRun = join(replacementTaskA, "run.json");
    const replacementBytes = `${JSON.stringify(makeRun(taskA, "completed"))}\n`;
    await store.saveRun(makeRun(taskA, "running"));
    await store.saveRun(makeRun(taskB, "pending"));
    await mkdir(replacementTaskA);
    await writeFile(replacementRun, replacementBytes);
    fsAudit.renameCount = 0;
    fsAudit.failRenameAt = 2;
    fsAudit.beforeRename = (_from, to) => {
      if (fsAudit.renameCount !== 3 || to !== taskBRun) {
        return undefined;
      }
      return (async () => {
        await rename(taskADirectory, movedTaskA);
        await rename(replacementTaskA, taskADirectory);
      })();
    };

    let error: unknown;
    let replacementAfter = "";
    try {
      error = await captureFailure(
        store.markUnfinishedInterrupted("2026-07-15T02:00:00.000Z"),
      );
    } finally {
      await rename(taskADirectory, replacementTaskA);
      replacementAfter = await readFile(replacementRun, "utf8");
      await rename(movedTaskA, taskADirectory);
      await rm(replacementTaskA, { force: true, recursive: true });
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(replacementAfter).toBe(replacementBytes);
  });

  it("pins a constructor symlink alias to its original canonical tasks root", async ({ skip }) => {
    const actualRoot = join(tasksRoot, "actual-tasks");
    const replacementRoot = join(tasksRoot, "replacement-tasks");
    const aliasRoot = join(tasksRoot, "tasks-alias");
    await mkdir(actualRoot);
    await mkdir(replacementRoot);
    if (!(await createDirectorySymlink(actualRoot, aliasRoot))) {
      skip("Windows denied directory symlink creation with EPERM");
      return;
    }
    const store = new FsTaskStore(aliasRoot);
    await unlink(aliasRoot);
    await symlink(replacementRoot, aliasRoot, "dir");

    const run = makeRun(TASK_ID);
    await store.saveRun(run);

    expect(JSON.parse(await readFile(join(actualRoot, TASK_ID, "run.json"), "utf8"))).toEqual(run);
    expect(await readdir(replacementRoot)).toEqual([]);
  });

  it("does not recanonicalize a replaced canonical tasks-root path", async ({ skip }) => {
    const store = new FsTaskStore(tasksRoot);
    const movedOriginal = `${tasksRoot}-moved-canonical-root`;
    const replacementRoot = `${tasksRoot}-replacement-canonical-root`;
    await mkdir(replacementRoot);
    await rename(tasksRoot, movedOriginal);
    if (!(await createDirectorySymlink(replacementRoot, tasksRoot))) {
      await rename(movedOriginal, tasksRoot);
      await rm(replacementRoot, { force: true, recursive: true });
      skip("Windows denied directory symlink creation with EPERM");
      return;
    }

    let error: unknown;
    try {
      error = await captureFailure(store.saveRun(makeRun(TASK_ID)));
    } finally {
      await unlink(tasksRoot);
      await rename(movedOriginal, tasksRoot);
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(await readdir(replacementRoot)).toEqual([]);
    await rm(replacementRoot, { force: true, recursive: true });
  });

  it("cannot redirect missing-root mkdir through a retargeted parent alias", async ({ skip }) => {
    const actualParent = join(tasksRoot, "actual-parent");
    const replacementParent = join(tasksRoot, "replacement-parent");
    const aliasParent = join(tasksRoot, "parent-alias");
    await mkdir(actualParent);
    await mkdir(replacementParent);
    if (!(await createDirectorySymlink(actualParent, aliasParent))) {
      skip("Windows denied directory symlink creation with EPERM");
      return;
    }
    const actualRoot = join(actualParent, "future-tasks");
    const replacementRoot = join(replacementParent, "future-tasks");
    const store = new FsTaskStore(join(aliasParent, "future-tasks"));
    await unlink(aliasParent);
    await symlink(replacementParent, aliasParent, "dir");

    const run = makeRun(TASK_ID);
    await store.saveRun(run);

    expect(JSON.parse(await readFile(join(actualRoot, TASK_ID, "run.json"), "utf8"))).toEqual(run);
    await expect(readdir(replacementRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never syncs a replacement directory after an atomic rename", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const runPath = join(taskDirectory, "run.json");
    const movedOriginal = `${tasksRoot}-moved-retained-sync`;
    const replacementDirectory = `${tasksRoot}-replacement-retained-sync`;
    const replacementMarker = join(replacementDirectory, "marker.txt");
    const replacementBytes = "replacement-directory";
    await store.saveRun(makeRun(TASK_ID));
    await mkdir(replacementDirectory);
    await writeFile(replacementMarker, replacementBytes);
    const replacementIdentity = await stat(replacementDirectory);
    let renameCompleted = false;
    let swapped = false;
    let restored = false;
    let replacementSynced = false;
    fsAudit.afterRename = (_from, to) => {
      if (to === runPath) {
        renameCompleted = true;
      }
      return undefined;
    };
    fsAudit.afterLstat = (path) => {
      if (path !== runPath || !renameCompleted) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(replacementDirectory, taskDirectory);
        swapped = true;
      })();
    };
    fsAudit.onSync = async (_path, identity) => {
      if (identity.dev !== replacementIdentity.dev || identity.ino !== replacementIdentity.ino) {
        return;
      }
      replacementSynced = true;
      await rename(taskDirectory, replacementDirectory);
      await rename(movedOriginal, taskDirectory);
      restored = true;
    };

    let error: unknown;
    try {
      error = await captureFailure(store.saveRun(makeRun(TASK_ID, "completed")));
    } finally {
      if (swapped && !restored) {
        await rename(taskDirectory, replacementDirectory);
        await rename(movedOriginal, taskDirectory);
      }
    }

    expectSanitizedStorageFailure(error, tasksRoot);
    expect(replacementSynced).toBe(false);
    expect(await readFile(replacementMarker, "utf8")).toBe(replacementBytes);
    await rm(replacementDirectory, { force: true, recursive: true });
  });

  it("suppresses only explicit retained-directory sync unsupported errors", async () => {
    const directory = join(tasksRoot, "sync-directory");
    await mkdir(directory);

    fsAudit.failSync = { code: "EINVAL", path: directory };
    await expect(writeAtomicJson(directory, "unsupported.json", { value: 1 })).resolves.toBeUndefined();

    fsAudit.failStat = { code: "EINVAL", path: directory };
    expectSanitizedStorageFailure(
      await captureFailure(writeAtomicJson(directory, "stat-failure.json", { value: 1 })),
    );

    fsAudit.failClose = { code: "EINVAL", path: directory };
    expectSanitizedStorageFailure(
      await captureFailure(writeAtomicJson(directory, "close-failure.json", { value: 1 })),
    );

    fsAudit.failOpen = { code: "EPERM", path: directory };
    expectSanitizedStorageFailure(
      await captureFailure(writeAtomicJson(directory, "open-failure.json", { value: 1 })),
    );

    fsAudit.failSync = { code: "EIO", path: directory };
    expectSanitizedStorageFailure(
      await captureFailure(writeAtomicJson(directory, "sync-failure.json", { value: 1 })),
    );
  });

  it("suppresses retained-directory sync EPERM only under Windows semantics", async () => {
    const directory = join(tasksRoot, "windows-sync-directory");
    await mkdir(directory);
    fsAudit.failSync = { code: "EPERM", path: directory };

    await expect(
      withProcessPlatformAsync("win32", () =>
        writeAtomicJson(directory, "windows-eperm.json", { value: 1 }),
      ),
    ).resolves.toBeUndefined();
    expect(JSON.parse(await readFile(join(directory, "windows-eperm.json"), "utf8"))).toEqual({
      value: 1,
    });

    fsAudit.failSync = { code: "EPERM", path: directory };
    expectSanitizedStorageFailure(
      await captureFailure(
        withProcessPlatformAsync("darwin", () =>
          writeAtomicJson(directory, "darwin-eperm.json", { value: 2 }),
        ),
      ),
    );
  });

  it("requires a normalized absolute tasks root and never falls back to an ambient root", () => {
    expect(() => new FsTaskStore("relative/tasks")).toThrowError(
      expect.objectContaining({ code: "STORAGE_FAILED" }),
    );
    expect(() => new FsTaskStore(`${tasksRoot}\0suffix`)).toThrowError(
      expect.objectContaining({ code: "STORAGE_FAILED" }),
    );
  });
});

describe("LegacyHistoryReader", () => {
  let tasksRoot = "";
  let fixtureBefore = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-legacy-reader-")));
    const taskDirectory = join(tasksRoot, FIXTURE_TASK_ID);
    await mkdir(taskDirectory);
    await copyFile(join(FIXTURE_DIRECTORY, "metadata.json"), join(taskDirectory, "metadata.json"));
    await copyFile(join(FIXTURE_DIRECTORY, "storyboard.json"), join(taskDirectory, "storyboard.json"));
    fixtureBefore = await readFile(join(FIXTURE_DIRECTORY, "storyboard.json"), "utf8");
    fsAudit.afterClose = undefined;
    fsAudit.beforeOpen = undefined;
    fsAudit.onOpen = undefined;
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("applies exact legacy defaults, preserves null prompts, and canonicalizes aliases", async () => {
    const reader = new LegacyHistoryReader(tasksRoot);

    const loaded = await reader.loadStoryboard(FIXTURE_TASK_ID);

    expect(loaded?.config).toEqual({
      api_video_params: null,
      frame_template: "1080x1920/image_default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: 2,
      ref_audio: null,
      task_id: FIXTURE_TASK_ID,
      template_params: null,
      tts_inference_mode: "local",
      tts_speed: null,
      tts_workflow: null,
      video_fps: 30,
      voice_id: null,
    });
    expect(loaded?.config).not.toHaveProperty("image_width");
    expect(loaded?.config).not.toHaveProperty("image_height");
    expect(loaded?.config).not.toHaveProperty("image_workflow");
    expect(loaded?.frames[0]?.image_prompt).toBeNull();
    await expect(reader.loadMetadata(FIXTURE_TASK_ID)).resolves.toMatchObject({
      task_id: FIXTURE_TASK_ID,
      status: "completed",
    });
    expect(await readFile(join(FIXTURE_DIRECTORY, "storyboard.json"), "utf8")).toBe(fixtureBefore);
  });

  it("returns missing quietly and malformed as undefined with one fixed diagnostic", async () => {
    const diagnostics: OnePixErrorRecord[] = [];
    const reader = new LegacyHistoryReader(tasksRoot, (error) => diagnostics.push(error));

    await expect(reader.loadStoryboard("task_missing" as TaskId)).resolves.toBeUndefined();
    expect(diagnostics).toEqual([]);

    const malformed = "provider-secret-content {";
    await writeFile(join(tasksRoot, FIXTURE_TASK_ID, "storyboard.json"), malformed);
    await expect(reader.loadStoryboard(FIXTURE_TASK_ID)).resolves.toBeUndefined();
    expect(diagnostics).toEqual([
      { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false },
    ]);
    expect(JSON.stringify(diagnostics)).not.toMatch(/provider-secret|onepix-legacy-reader/u);
  });

  it("diagnoses a legacy file that disappears after its initial probe", async () => {
    const diagnostics: OnePixErrorRecord[] = [];
    const reader = new LegacyHistoryReader(tasksRoot, (error) => diagnostics.push(error));
    const metadataPath = join(tasksRoot, FIXTURE_TASK_ID, "metadata.json");
    fsAudit.beforeOpen = (path) => {
      if (path !== metadataPath) {
        return undefined;
      }
      return unlink(metadataPath);
    };

    await expect(reader.loadMetadata(FIXTURE_TASK_ID)).resolves.toBeUndefined();
    expect(diagnostics).toEqual([
      { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false },
    ]);
  });

  it("rejects a task-directory replacement between legacy discovery and read", async () => {
    const diagnostics: OnePixErrorRecord[] = [];
    const reader = new LegacyHistoryReader(tasksRoot, (error) => diagnostics.push(error));
    const taskDirectory = join(tasksRoot, FIXTURE_TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-legacy-task");
    const outsideDirectory = join(tasksRoot, "outside-legacy-directory");
    const outsideMetadata = join(outsideDirectory, "metadata.json");
    const outsideBytes = JSON.stringify(makeMetadata(FIXTURE_TASK_ID));
    await mkdir(outsideDirectory);
    await writeFile(outsideMetadata, outsideBytes);
    fsAudit.afterClose = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    let loaded;
    try {
      loaded = await reader.loadMetadata(FIXTURE_TASK_ID);
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expect(loaded).toBeUndefined();
    expect(diagnostics).toEqual([
      { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false },
    ]);
    expect(await readFile(outsideMetadata, "utf8")).toBe(outsideBytes);
  });
});
