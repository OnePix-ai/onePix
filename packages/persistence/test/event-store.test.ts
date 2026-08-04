import { constants } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  taskEventRecordSchema,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
} from "@onepix/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FsEventStore } from "@onepix/persistence";
import { ensureTaskDirectory } from "../src/atomic-json.js";

const eventFsAudit = vi.hoisted(() => ({
  afterClose: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  afterLstatError: undefined as
    | ((path: string, code: string | undefined) => Promise<void> | undefined)
    | undefined,
  beforeOpen: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  beforeSync: undefined as ((path: string) => Promise<void> | void) | undefined,
  beforeTruncate: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  beforeWrite: undefined as ((path: string) => Promise<void> | undefined) | undefined,
  failOpen: undefined as { code: string; path: string } | undefined,
  failRealpathSync: undefined as { code: string; path: string } | undefined,
  failSync: undefined as { code: string; path: string } | undefined,
  operations: [] as Array<{
    flags?: number | string;
    kind: "close" | "open" | "sync" | "truncate" | "write";
    path: string;
  }>,
  onOpen: undefined as ((path: string) => Promise<void> | void) | undefined,
  onSync: undefined as ((path: string) => Promise<void> | void) | undefined,
  rejectTruncateOnAppend: false,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const auditedRealpathSync = ((...args: Parameters<typeof actual.realpathSync>) =>
    actual.realpathSync(...args)) as typeof actual.realpathSync;
  auditedRealpathSync.native = ((...args: Parameters<typeof actual.realpathSync.native>) => {
    const path = String(args[0]);
    if (eventFsAudit.failRealpathSync?.path === path) {
      const { code } = eventFsAudit.failRealpathSync;
      eventFsAudit.failRealpathSync = undefined;
      throw Object.assign(new Error(`audited canonicalization failure: ${path}`), { code, path });
    }
    return actual.realpathSync.native(...args);
  }) as typeof actual.realpathSync.native;
  return { ...actual, realpathSync: auditedRealpathSync };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const path = String(args[0]);
      let result: Awaited<ReturnType<typeof actual.lstat>>;
      try {
        result = await actual.lstat(...args);
      } catch (error) {
        const code =
          error !== null && typeof error === "object"
            ? Reflect.get(error, "code")
            : undefined;
        const afterLstatError = eventFsAudit.afterLstatError?.(
          path,
          typeof code === "string" ? code : undefined,
        );
        if (afterLstatError !== undefined) {
          eventFsAudit.afterLstatError = undefined;
          await afterLstatError;
        }
        throw error;
      }
      const afterLstat = eventFsAudit.afterLstat?.(path);
      if (afterLstat !== undefined) {
        eventFsAudit.afterLstat = undefined;
        await afterLstat;
      }
      return result;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const flags = args[1];
      eventFsAudit.operations.push({
        ...(flags === undefined ? {} : { flags }),
        kind: "open",
        path,
      });
      await eventFsAudit.onOpen?.(path);
      const beforeOpen = eventFsAudit.beforeOpen?.(path);
      if (beforeOpen !== undefined) {
        eventFsAudit.beforeOpen = undefined;
        await beforeOpen;
      }
      if (eventFsAudit.failOpen?.path === path) {
        const { code } = eventFsAudit.failOpen;
        eventFsAudit.failOpen = undefined;
        throw Object.assign(new Error("audited open failure"), { code });
      }
      const handle = await actual.open(...args);
      const originalClose = handle.close.bind(handle);
      const originalSync = handle.sync.bind(handle);
      const originalTruncate = handle.truncate.bind(handle);
      const originalWriteFile = handle.writeFile.bind(handle);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            eventFsAudit.operations.push({ kind: "close", path });
            await originalClose();
            const afterClose = eventFsAudit.afterClose?.(path);
            if (afterClose !== undefined) {
              eventFsAudit.afterClose = undefined;
              await afterClose;
            }
          },
        },
        sync: {
          configurable: true,
          value: async () => {
            eventFsAudit.operations.push({ kind: "sync", path });
            await eventFsAudit.beforeSync?.(path);
            if (eventFsAudit.failSync?.path === path) {
              const { code } = eventFsAudit.failSync;
              eventFsAudit.failSync = undefined;
              throw Object.assign(new Error("audited sync failure"), { code });
            }
            const result = await originalSync();
            await eventFsAudit.onSync?.(path);
            return result;
          },
        },
        truncate: {
          configurable: true,
          value: async (...truncateArgs: Parameters<typeof handle.truncate>) => {
            eventFsAudit.operations.push({ kind: "truncate", path });
            const beforeTruncate = eventFsAudit.beforeTruncate?.(path);
            if (beforeTruncate !== undefined) {
              eventFsAudit.beforeTruncate = undefined;
              await beforeTruncate;
            }
            if (
              eventFsAudit.rejectTruncateOnAppend &&
              typeof flags === "number" &&
              (flags & constants.O_APPEND) !== 0
            ) {
              throw Object.assign(
                new Error("audited Windows append-handle truncate rejection"),
                { code: "EPERM", path, syscall: "ftruncate" },
              );
            }
            return originalTruncate(...truncateArgs);
          },
        },
        writeFile: {
          configurable: true,
          value: async (...writeArgs: Parameters<typeof handle.writeFile>) => {
            eventFsAudit.operations.push({ kind: "write", path });
            const beforeWrite = eventFsAudit.beforeWrite?.(path);
            if (beforeWrite !== undefined) {
              eventFsAudit.beforeWrite = undefined;
              await beforeWrite;
            }
            return originalWriteFile(...writeArgs);
          },
        },
      });
      return handle;
    },
  };
});

const TASK_ID = "task_events" as TaskId;

function pipelinePayload(sequence: number): TaskEventPayloadV1 {
  return {
    event: {
      pipeline_id: "fixture",
      pipeline_version: "1.0.0",
      schema_version: 1,
      sequence,
      timestamp: "2026-07-13T12:00:00.000Z",
      type: "pipeline.started",
    },
    kind: "pipeline",
  };
}

function tracePayload(sequence: number, attributes: Record<string, unknown> = {}): TaskEventPayloadV1 {
  return {
    event: {
      attributes,
      name: `trace-${sequence}`,
      schema_version: 1,
      sequence,
      timestamp: "2026-07-13T12:00:00.000Z",
    },
    kind: "trace",
  } as TaskEventPayloadV1;
}

function record(journalSequence: number, payload: TaskEventPayloadV1): TaskEventRecordV1 {
  return taskEventRecordSchema.parse({
    ...payload,
    journal_sequence: journalSequence,
    schema_version: 1,
    task_id: TASK_ID,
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

describe("FsEventStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-event-store-")));
    eventFsAudit.afterClose = undefined;
    eventFsAudit.afterLstat = undefined;
    eventFsAudit.afterLstatError = undefined;
    eventFsAudit.beforeOpen = undefined;
    eventFsAudit.beforeSync = undefined;
    eventFsAudit.beforeTruncate = undefined;
    eventFsAudit.beforeWrite = undefined;
    eventFsAudit.failOpen = undefined;
    eventFsAudit.failRealpathSync = undefined;
    eventFsAudit.failSync = undefined;
    eventFsAudit.operations.length = 0;
    eventFsAudit.onOpen = undefined;
    eventFsAudit.onSync = undefined;
    eventFsAudit.rejectTruncateOnAppend = false;
  });

  afterEach(async () => {
    await chmod(tasksRoot, 0o700).catch(() => undefined);
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("allocates one journal sequence across interleaved payload kinds and returns exact persisted records", async () => {
    const store = new FsEventStore(tasksRoot);
    const payloads = [pipelinePayload(0), tracePayload(0), pipelinePayload(1)];

    const returned = [];
    for (const payload of payloads) {
      returned.push(await store.append(TASK_ID, payload));
    }

    expect(returned.map((entry) => entry.journal_sequence)).toEqual([0, 1, 2]);
    const source = await readFile(join(tasksRoot, TASK_ID, "events.ndjson"), "utf8");
    const persisted = source.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(persisted).toEqual(returned);
    await expect(store.read(TASK_ID)).resolves.toEqual(returned);
  });

  it("serializes concurrent appends without interleaving or loss", async () => {
    const store = new FsEventStore(tasksRoot);
    const count = 64;

    const returned = await Promise.all(
      Array.from({ length: count }, (_, index) => store.append(TASK_ID, tracePayload(index))),
    );
    const persisted = await store.read(TASK_ID);

    expect(returned.map((entry) => entry.journal_sequence)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(persisted).toHaveLength(count);
    expect(persisted.map((entry) => entry.journal_sequence)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(new Set(persisted.map((entry) => entry.event.sequence)).size).toBe(count);
  }, 15_000);

  it("serializes 64 concurrent appends across two adapter instances", async () => {
    const first = new FsEventStore(tasksRoot);
    const second = new FsEventStore(tasksRoot);
    const count = 64;

    const returned = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        (index % 2 === 0 ? first : second).append(TASK_ID, tracePayload(index)),
      ),
    );
    const restarted = new FsEventStore(tasksRoot);
    const persisted = await restarted.read(TASK_ID);

    expect(returned.map((entry) => entry.journal_sequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(persisted.map((entry) => entry.journal_sequence)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(new Set(persisted.map((entry) => entry.event.sequence)).size).toBe(count);
    expect((await restarted.append(TASK_ID, pipelinePayload(count))).journal_sequence).toBe(count);
  }, 15_000);

  it("serializes concurrent first appends through symlink aliases of a future tasks root", async ({ skip }) => {
    const actualParent = join(tasksRoot, "actual-parent");
    const aliasParent = join(tasksRoot, "alias-parent");
    await mkdir(actualParent);
    try {
      await symlink(actualParent, aliasParent, "dir");
    } catch (error) {
      if (
        process.platform === "win32" &&
        error !== null &&
        typeof error === "object" &&
        Reflect.get(error, "code") === "EPERM"
      ) {
        skip("Windows denied directory symlink creation with EPERM");
        return;
      }
      throw error;
    }
    const actualRoot = join(actualParent, "future-tasks");
    const aliasRoot = join(aliasParent, "future-tasks");
    const first = new FsEventStore(actualRoot);
    const second = new FsEventStore(aliasRoot);
    const count = 64;

    const settled = await Promise.allSettled(
      Array.from({ length: count }, (_, index) =>
        (index % 2 === 0 ? first : second).append(TASK_ID, tracePayload(index)),
      ),
    );
    expect(settled.every((result) => result.status === "fulfilled")).toBe(true);
    const returned = settled.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const persisted = await new FsEventStore(actualRoot).read(TASK_ID);

    expect(returned.map((entry) => entry.journal_sequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(persisted.map((entry) => entry.journal_sequence)).toEqual(
      Array.from({ length: count }, (_, index) => index),
    );
    expect(new Set(persisted.map((entry) => entry.event.sequence)).size).toBe(count);
  }, 15_000);

  it("syncs a newly-created journal file before its containing task directory", async () => {
    const store = new FsEventStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    eventFsAudit.operations.length = 0;

    await store.append(TASK_ID, pipelinePayload(0));

    const journalSync = eventFsAudit.operations.findIndex(
      (entry) => entry.kind === "sync" && entry.path === journal,
    );
    const taskDirectorySync = eventFsAudit.operations.findIndex(
      (entry, index) =>
        index > journalSync && entry.kind === "sync" && entry.path === taskDirectory,
    );
    const taskDirectoryOpen = eventFsAudit.operations.findIndex(
      (entry, index) =>
        index > journalSync && entry.kind === "open" && entry.path === taskDirectory,
    );
    expect(journalSync).toBeGreaterThanOrEqual(0);
    expect(taskDirectorySync).toBeGreaterThan(journalSync);
    expect(taskDirectoryOpen).toBe(-1);
  });

  it("surfaces a newly-created journal directory-sync failure as fixed storage failure", async () => {
    const store = new FsEventStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    let journalDataSynced = false;
    let postJournalDirectorySyncAttempts = 0;
    eventFsAudit.onSync = (path) => {
      if (path === journal) {
        journalDataSynced = true;
      }
    };
    eventFsAudit.beforeSync = (path) => {
      if (path !== taskDirectory || !journalDataSynced) {
        return;
      }
      postJournalDirectorySyncAttempts += 1;
      throw Object.assign(new Error("audited post-journal directory sync failure"), {
        code: "EIO",
      });
    };

    expectStorageFailure(
      await captureFailure(store.append(TASK_ID, pipelinePayload(0))),
      tasksRoot,
      "audited post-journal directory sync failure",
    );
    expect(journalDataSynced).toBe(true);
    expect(postJournalDirectorySyncAttempts).toBe(1);
    expect(await readFile(journal, "utf8")).toBe(`${JSON.stringify(record(0, pipelinePayload(0)))}\n`);
  });

  it.each(["ENOSPC", "EIO"] as const)(
    "retries task-directory durability after a previous %s append sync failure",
    async (failureCode) => {
      const store = new FsEventStore(tasksRoot);
      const taskDirectory = join(tasksRoot, TASK_ID);
      const journal = join(taskDirectory, "events.ndjson");
      let journalDataSynced = false;
      let directorySyncAttempts = 0;
      eventFsAudit.onSync = (path) => {
        if (path === journal) {
          journalDataSynced = true;
        }
      };
      eventFsAudit.beforeSync = (path) => {
        if (path !== taskDirectory || !journalDataSynced) {
          return;
        }
        journalDataSynced = false;
        directorySyncAttempts += 1;
        if (directorySyncAttempts === 1) {
          throw Object.assign(new Error("audited first directory sync failure"), {
            code: failureCode,
          });
        }
      };

      expectStorageFailure(
        await captureFailure(store.append(TASK_ID, pipelinePayload(0))),
        tasksRoot,
        "audited first directory sync failure",
      );
      await expect(store.append(TASK_ID, tracePayload(0))).resolves.toMatchObject({
        journal_sequence: 1,
      });
      expect(directorySyncAttempts).toBe(2);
      expect((await readFile(journal, "utf8")).trimEnd().split("\n")).toHaveLength(2);
    },
  );

  it("syncs an existing journal's task directory after journal data", async () => {
    const store = new FsEventStore(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    await store.append(TASK_ID, pipelinePayload(0));
    let journalDataSynced = false;
    let postDataDirectorySyncAttempts = 0;
    eventFsAudit.onSync = (path) => {
      if (path === journal) {
        journalDataSynced = true;
      }
    };
    eventFsAudit.beforeSync = (path) => {
      if (path !== taskDirectory || !journalDataSynced) {
        return;
      }
      postDataDirectorySyncAttempts += 1;
      throw Object.assign(new Error("audited existing journal directory sync failure"), {
        code: "EIO",
      });
    };

    expectStorageFailure(
      await captureFailure(store.append(TASK_ID, tracePayload(0))),
      tasksRoot,
      "audited existing journal directory sync failure",
    );
    expect(journalDataSynced).toBe(true);
    expect(postDataDirectorySyncAttempts).toBe(1);
    expect((await readFile(journal, "utf8")).trimEnd().split("\n")).toHaveLength(2);
  });

  it("performs its own tasksRoot sync before appending to a concurrently visible task", async () => {
    const store = new FsEventStore(tasksRoot);
    let signalTaskVisible: () => void = () => undefined;
    const taskVisible = new Promise<void>((resolvePromise) => {
      signalTaskVisible = resolvePromise;
    });
    let releaseFirstRootSync: () => void = () => undefined;
    const firstRootSyncGate = new Promise<void>((resolvePromise) => {
      releaseFirstRootSync = resolvePromise;
    });
    let rootSyncAttempts = 0;
    eventFsAudit.beforeSync = (path) => {
      if (path !== tasksRoot) {
        return;
      }
      rootSyncAttempts += 1;
      if (rootSyncAttempts === 1) {
        signalTaskVisible();
        return firstRootSyncGate;
      }
      throw Object.assign(new Error("audited independent tasksRoot sync failure"), {
        code: "EIO",
      });
    };

    const firstCreator = ensureTaskDirectory(tasksRoot, TASK_ID);
    await taskVisible;
    let appendError: unknown;
    try {
      try {
        await store.append(TASK_ID, pipelinePayload(0));
      } catch (caught) {
        appendError = caught;
      }
    } finally {
      releaseFirstRootSync();
      await firstCreator;
    }

    expectStorageFailure(
      appendError,
      tasksRoot,
      "audited independent tasksRoot sync failure",
    );
    expect(rootSyncAttempts).toBe(2);
  });

  it("rejects history-unsafe event payloads before creating journal bytes", async () => {
    const store = new FsEventStore(tasksRoot);
    const unsafe = tracePayload(0, { api_key: "provider-secret" });

    expectStorageFailure(
      await captureFailure(store.append(TASK_ID, unsafe)),
      tasksRoot,
      "provider-secret",
    );
    expect(await readdir(tasksRoot)).toEqual([]);
  });

  it("returns empty only for an initially missing journal and fails after discovery", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const store = new FsEventStore(tasksRoot);
    await mkdir(taskDirectory);
    await expect(store.read(TASK_ID)).resolves.toEqual([]);
    await writeFile(journal, `${JSON.stringify(record(0, pipelinePayload(0)))}\n`);
    eventFsAudit.beforeOpen = (path) => {
      if (path !== journal) {
        return undefined;
      }
      return unlink(journal);
    };

    expectStorageFailure(await captureFailure(store.read(TASK_ID)), tasksRoot);
  });

  it("revalidates the task guard before returning an absent journal", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const movedOriginal = `${tasksRoot}-moved-absent-journal`;
    const replacementDirectory = `${tasksRoot}-replacement-absent-journal`;
    const replacementMarker = join(replacementDirectory, "marker.txt");
    const replacementBytes = "replacement-directory";
    await mkdir(taskDirectory);
    await mkdir(replacementDirectory);
    await writeFile(replacementMarker, replacementBytes);
    const store = new FsEventStore(tasksRoot);
    eventFsAudit.afterLstatError = (path, code) => {
      if (path !== journal || code !== "ENOENT") {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(replacementDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.read(TASK_ID));
    } finally {
      await rename(taskDirectory, replacementDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectStorageFailure(error, tasksRoot);
    expect(await readFile(replacementMarker, "utf8")).toBe(replacementBytes);
    await rm(replacementDirectory, { force: true, recursive: true });
  });

  it("does not recreate a journal removed after positive append discovery", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const store = new FsEventStore(tasksRoot);
    await store.append(TASK_ID, pipelinePayload(0));
    eventFsAudit.beforeOpen = (path) => {
      if (path !== journal) {
        return undefined;
      }
      return unlink(journal);
    };

    expectStorageFailure(
      await captureFailure(store.append(TASK_ID, tracePayload(0))),
      tasksRoot,
    );
    expect(await readdir(taskDirectory)).not.toContain("events.ndjson");
  });

  it("continues from the validated tail after a simulated process restart", async () => {
    const firstProcess = new FsEventStore(tasksRoot);
    await firstProcess.append(TASK_ID, pipelinePayload(0));
    await firstProcess.append(TASK_ID, tracePayload(0));

    const restartedProcess = new FsEventStore(tasksRoot);
    const appended = await restartedProcess.append(TASK_ID, pipelinePayload(1));

    expect(appended.journal_sequence).toBe(2);
    await expect(restartedProcess.read(TASK_ID)).resolves.toHaveLength(3);
  });

  it("repairs only one bounded unterminated crash tail before appending", async () => {
    const store = new FsEventStore(tasksRoot);
    const first = await store.append(TASK_ID, pipelinePayload(0));
    const journal = join(tasksRoot, TASK_ID, "events.ndjson");
    await writeFile(journal, `${JSON.stringify(first)}\n{\"schema_version\":1`);
    eventFsAudit.rejectTruncateOnAppend = true;
    eventFsAudit.operations.length = 0;

    const restarted = new FsEventStore(tasksRoot);
    const second = await restarted.append(TASK_ID, tracePayload(0));

    const journalOpens = eventFsAudit.operations.filter(
      (operation) => operation.kind === "open" && operation.path === journal,
    );
    expect(journalOpens).toHaveLength(2);
    expect(journalOpens[0]?.flags).toEqual(expect.any(Number));
    expect(journalOpens[1]?.flags).toEqual(expect.any(Number));
    const repairFlags = journalOpens[0]?.flags as number;
    const appendFlags = journalOpens[1]?.flags as number;
    expect(repairFlags & constants.O_RDWR).toBe(constants.O_RDWR);
    expect(repairFlags & constants.O_APPEND).toBe(0);
    expect(appendFlags & constants.O_WRONLY).toBe(constants.O_WRONLY);
    expect(appendFlags & constants.O_APPEND).toBe(constants.O_APPEND);
    expect(second.journal_sequence).toBe(1);
    expect(await readFile(journal, "utf8")).toBe(
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`,
    );
  });

  it("fails closed on malformed complete or non-final lines and sequence regression", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    await mkdir(taskDirectory);
    const valid = record(0, pipelinePayload(0));
    await writeFile(journal, `${JSON.stringify(valid)}\nnot-json\npartial`);

    const malformedStore = new FsEventStore(tasksRoot);
    expectStorageFailure(
      await captureFailure(malformedStore.append(TASK_ID, tracePayload(0))),
      tasksRoot,
      "not-json",
    );

    await writeFile(journal, `${JSON.stringify(valid)}\n${JSON.stringify(valid)}\n`);
    const regressedStore = new FsEventStore(tasksRoot);
    expectStorageFailure(await captureFailure(regressedStore.read(TASK_ID)), tasksRoot);
  });

  it("does not repair a parseable unterminated tail with a regressed sequence", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const first = record(0, pipelinePayload(0));
    const regressedTail = record(0, tracePayload(0));
    await mkdir(taskDirectory);
    await writeFile(journal, `${JSON.stringify(first)}\n${JSON.stringify(regressedTail)}`);

    const store = new FsEventStore(tasksRoot);

    expectStorageFailure(await captureFailure(store.append(TASK_ID, pipelinePayload(1))));
    expect(await readFile(journal, "utf8")).toBe(
      `${JSON.stringify(first)}\n${JSON.stringify(regressedTail)}`,
    );
  });

  it("fails closed on a parseable valid-sequence unterminated tail", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const first = record(0, pipelinePayload(0));
    const validTail = record(1, tracePayload(0));
    const source = `${JSON.stringify(first)}\n${JSON.stringify(validTail)}`;
    await mkdir(taskDirectory);
    await writeFile(journal, source);

    const store = new FsEventStore(tasksRoot);

    expectStorageFailure(await captureFailure(store.append(TASK_ID, pipelinePayload(1))));
    expect(await readFile(journal, "utf8")).toBe(source);
  });

  it("fails closed on sequence gaps and task-id mismatches", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    const first = record(0, pipelinePayload(0));
    const gap = record(2, tracePayload(0));
    await mkdir(taskDirectory);
    await writeFile(journal, `${JSON.stringify(first)}\n${JSON.stringify(gap)}\n`);

    const store = new FsEventStore(tasksRoot);
    expectStorageFailure(await captureFailure(store.read(TASK_ID)));

    const mismatch = { ...record(1, tracePayload(0)), task_id: "task_other" };
    await writeFile(journal, `${JSON.stringify(first)}\n${JSON.stringify(mismatch)}\n`);
    expectStorageFailure(await captureFailure(store.read(TASK_ID)));
  });

  it("rejects appended and persisted lines over 256 KiB", async () => {
    const store = new FsEventStore(tasksRoot);
    const oversized = tracePayload(0, { detail: "x".repeat(256 * 1_024) });

    expectStorageFailure(await captureFailure(store.append(TASK_ID, oversized)), "xxxx");

    const taskDirectory = join(tasksRoot, TASK_ID);
    const journal = join(taskDirectory, "events.ndjson");
    await mkdir(taskDirectory, { recursive: true });
    await writeFile(journal, `${"x".repeat(256 * 1_024 + 1)}\n`);
    expectStorageFailure(await captureFailure(store.read(TASK_ID)), tasksRoot);
  });

  it("recovers its per-task queue after a rejected append", async () => {
    const store = new FsEventStore(tasksRoot);
    const invalid = {
      ...tracePayload(0),
      extra: "invalid",
    } as unknown as TaskEventPayloadV1;

    expectStorageFailure(await captureFailure(store.append(TASK_ID, invalid)));
    const persisted = await store.append(TASK_ID, pipelinePayload(0));

    expect(persisted.journal_sequence).toBe(0);
    await expect(store.read(TASK_ID)).resolves.toEqual([persisted]);
  });

  it("fails closed on a journal symlink without modifying its target", async ({ skip }) => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const outside = join(tasksRoot, "outside-events.ndjson");
    const outsideSource = `${JSON.stringify(record(0, pipelinePayload(0)))}\n`;
    await mkdir(taskDirectory);
    await writeFile(outside, outsideSource);
    try {
      await symlink(outside, join(taskDirectory, "events.ndjson"), "file");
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

    const store = new FsEventStore(tasksRoot);
    expectStorageFailure(await captureFailure(store.append(TASK_ID, tracePayload(0))), tasksRoot);
    expect(await readFile(outside, "utf8")).toBe(outsideSource);
  });

  it("fails closed on a hard-linked journal without modifying the outside inode", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const outside = join(tasksRoot, "outside-hardlink-events.ndjson");
    const outsideSource = `${JSON.stringify(record(0, pipelinePayload(0)))}\nmalformed-tail`;
    await mkdir(taskDirectory);
    await writeFile(outside, outsideSource);
    await link(outside, join(taskDirectory, "events.ndjson"));

    const store = new FsEventStore(tasksRoot);
    expectStorageFailure(await captureFailure(store.append(TASK_ID, tracePayload(0))), tasksRoot);
    expect(await readFile(outside, "utf8")).toBe(outsideSource);
  });

  it.runIf(process.platform !== "win32")(
    "detects a task-directory swap around append and leaves external bytes unchanged",
    async () => {
    const store = new FsEventStore(tasksRoot);
    await store.append(TASK_ID, pipelinePayload(0));
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-event-task");
    const outsideDirectory = join(tasksRoot, "outside-event-directory");
    const outsideJournal = join(outsideDirectory, "events.ndjson");
    const outsideBytes = `${JSON.stringify(record(0, pipelinePayload(99)))}\n`;
    await mkdir(outsideDirectory);
    await writeFile(outsideJournal, outsideBytes);
    eventFsAudit.beforeWrite = (path) => {
      if (path !== join(taskDirectory, "events.ndjson")) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.append(TASK_ID, tracePayload(0)));
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectStorageFailure(error, tasksRoot);
    expect(await readFile(outsideJournal, "utf8")).toBe(outsideBytes);
    },
  );

  it.runIf(process.platform !== "win32")(
    "detects a task-directory swap around crash truncation and leaves external bytes unchanged",
    async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-truncate-task");
    const outsideDirectory = join(tasksRoot, "outside-truncate-directory");
    const journal = join(taskDirectory, "events.ndjson");
    const outsideJournal = join(outsideDirectory, "events.ndjson");
    const first = record(0, pipelinePayload(0));
    const outsideBytes = `${JSON.stringify(record(0, pipelinePayload(99)))}\n`;
    await mkdir(taskDirectory);
    await mkdir(outsideDirectory);
    await writeFile(journal, `${JSON.stringify(first)}\nmalformed-tail`);
    await writeFile(outsideJournal, outsideBytes);
    eventFsAudit.beforeTruncate = (path) => {
      if (path !== journal) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    const store = new FsEventStore(tasksRoot);
    let error: unknown;
    try {
      error = await captureFailure(store.append(TASK_ID, tracePayload(0)));
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectStorageFailure(error, tasksRoot);
    expect(await readFile(outsideJournal, "utf8")).toBe(outsideBytes);
    },
  );

  it.runIf(process.platform === "win32")(
    "fails closed when Windows denies a live guarded directory swap",
    async () => {
      const store = new FsEventStore(tasksRoot);
      await store.append(TASK_ID, pipelinePayload(0));
      const taskDirectory = join(tasksRoot, TASK_ID);
      const movedOriginal = join(tasksRoot, "moved-windows-event-task");
      const outsideDirectory = join(tasksRoot, "outside-windows-event-directory");
      const outsideJournal = join(outsideDirectory, "events.ndjson");
      const outsideBytes = `${JSON.stringify(record(0, pipelinePayload(99)))}\n`;
      await mkdir(outsideDirectory);
      await writeFile(outsideJournal, outsideBytes);
      let moved = false;
      let swapped = false;
      let nativeRenameCode: unknown;
      eventFsAudit.beforeWrite = (path) => {
        if (path !== join(taskDirectory, "events.ndjson")) {
          return undefined;
        }
        return (async () => {
          try {
            await rename(taskDirectory, movedOriginal);
            moved = true;
            await rename(outsideDirectory, taskDirectory);
            swapped = true;
          } catch (error) {
            nativeRenameCode =
              error !== null && typeof error === "object"
                ? Reflect.get(error, "code")
                : undefined;
            throw error;
          }
        })();
      };

      let error: unknown;
      try {
        error = await captureFailure(store.append(TASK_ID, tracePayload(0)));
      } finally {
        if (swapped) {
          await rename(taskDirectory, outsideDirectory);
        }
        if (moved) {
          await rename(movedOriginal, taskDirectory);
        }
      }

      expect(nativeRenameCode).toBe("EPERM");
      expectStorageFailure(error, tasksRoot);
      expect(await readFile(outsideJournal, "utf8")).toBe(outsideBytes);
    },
  );

  it("rejects a task-directory replacement between ensure and journal open", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = join(tasksRoot, "moved-event-handoff-task");
    const outsideDirectory = join(tasksRoot, "outside-event-handoff-directory");
    const outsideJournal = join(outsideDirectory, "events.ndjson");
    const outsideBytes = `${JSON.stringify(record(0, pipelinePayload(99)))}\n`;
    await mkdir(taskDirectory);
    await mkdir(outsideDirectory);
    await writeFile(outsideJournal, outsideBytes);
    eventFsAudit.afterClose = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(outsideDirectory, taskDirectory);
      })();
    };

    const store = new FsEventStore(tasksRoot);
    let error: unknown;
    try {
      error = await captureFailure(store.append(TASK_ID, tracePayload(0)));
    } finally {
      await rename(taskDirectory, outsideDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    expectStorageFailure(error, tasksRoot);
    expect(await readFile(outsideJournal, "utf8")).toBe(outsideBytes);
  });

  it("rejects an ensured task replacement after its first positive identity lookup", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    const movedOriginal = `${tasksRoot}-moved-ensure-acquisition`;
    const replacementDirectory = `${tasksRoot}-replacement-ensure-acquisition`;
    const replacementJournal = join(replacementDirectory, "events.ndjson");
    const replacementBytes = `${JSON.stringify(record(0, pipelinePayload(99)))}\n`;
    await mkdir(taskDirectory);
    await mkdir(replacementDirectory);
    await writeFile(replacementJournal, replacementBytes);
    eventFsAudit.afterLstat = (path) => {
      if (path !== taskDirectory) {
        return undefined;
      }
      return (async () => {
        await rename(taskDirectory, movedOriginal);
        await rename(replacementDirectory, taskDirectory);
      })();
    };

    const store = new FsEventStore(tasksRoot);
    let error: unknown;
    try {
      error = await captureFailure(store.append(TASK_ID, tracePayload(0)));
    } finally {
      await rename(taskDirectory, replacementDirectory);
      await rename(movedOriginal, taskDirectory);
    }

    const replacementAfter = await readFile(replacementJournal, "utf8");
    await rm(replacementDirectory, { force: true, recursive: true });
    expectStorageFailure(error, tasksRoot);
    expect(replacementAfter).toBe(replacementBytes);
  });

  it("sanitizes constructor canonicalization failures", () => {
    for (const code of ["ELOOP", "EACCES"]) {
      eventFsAudit.failRealpathSync = { code, path: tasksRoot };
      let error: unknown;
      try {
        new FsEventStore(tasksRoot);
      } catch (caught) {
        error = caught;
      }
      expectStorageFailure(error, tasksRoot, "audited canonicalization failure");
    }
  });

  it("validates roots and task ids before filesystem access", async () => {
    expect(() => new FsEventStore("relative/tasks")).toThrowError(
      expect.objectContaining({ code: "STORAGE_FAILED" }),
    );
    const store = new FsEventStore(tasksRoot);
    expectStorageFailure(
      await captureFailure(store.read("../outside" as TaskId)),
      tasksRoot,
    );
  });
});
