import {
  link,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { taskRunSchema, type TaskId, type TaskRunV1 } from "@onepix/domain";
import { FsTaskIndex, MAX_JSON_BYTES } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readFileHandleBounded } from "../src/atomic-json.js";

const fsAudit = vi.hoisted(() => ({
  forbidReadFilePath: undefined as string | undefined,
  growOnReadPath: undefined as string | undefined,
  readCalls: 0,
  readFileCalls: 0,
  requestedBytes: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const handle = await actual.open(...args);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      Object.defineProperties(handle, {
        read: {
          configurable: true,
          value: async (
            buffer: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            if (fsAudit.growOnReadPath === path) {
              fsAudit.growOnReadPath = undefined;
              await actual.truncate(path, MAX_JSON_BYTES + 2);
            }
            fsAudit.readCalls += 1;
            fsAudit.requestedBytes += length;
            return originalRead(buffer, offset, length, position);
          },
        },
        readFile: {
          configurable: true,
          value: async (...readArgs: Parameters<typeof handle.readFile>) => {
            if (fsAudit.forbidReadFilePath === path) {
              fsAudit.readFileCalls += 1;
              throw Object.assign(new Error("audited unbounded readFile call"), { code: "EIO" });
            }
            return originalReadFile(...readArgs);
          },
        },
      });
      return handle;
    },
  };
});

function run(
  taskId: string,
  createdAt: string,
  status: TaskRunV1["status"] = "completed",
): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: createdAt,
    pipeline_id: "fixture",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: createdAt,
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

describe("FsTaskIndex", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-index-")));
    fsAudit.forbidReadFilePath = undefined;
    fsAudit.growOnReadPath = undefined;
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
    fsAudit.requestedBytes = 0;
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("defines a missing index as an empty list", async () => {
    const index = new FsTaskIndex(tasksRoot);

    await expect(index.list()).resolves.toEqual([]);
  });

  it("rejects an oversized initial stat before allocating or reading", async () => {
    const source = Buffer.from("0123456789");
    let bytesReturned = 0;
    const handle = {
      stat: async () => ({ size: source.byteLength }),
      read: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number,
      ) => {
        const bytesRead = Math.min(length, source.byteLength - position);
        source.copy(buffer, offset, position, position + bytesRead);
        bytesReturned += bytesRead;
        return { buffer, bytesRead };
      },
    } as unknown as FileHandle;
    const allocation = vi.spyOn(Buffer, "allocUnsafe");

    try {
      expectStorageFailure(await captureFailure(readFileHandleBounded(handle, 4)));
      expect(bytesReturned).toBe(0);
      expect(allocation).not.toHaveBeenCalled();
    } finally {
      allocation.mockRestore();
    }
  });

  it("allocates one exact content buffer plus a one-byte growth probe", async () => {
    const source = Buffer.alloc(96 * 1_024, 0x61);
    const handle = {
      stat: async () => ({ size: source.byteLength }),
      read: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number,
      ) => {
        const bytesRead = Math.min(length, Math.max(0, source.byteLength - position));
        if (bytesRead > 0) {
          source.copy(buffer, offset, position, position + bytesRead);
        }
        return { buffer, bytesRead };
      },
    } as unknown as FileHandle;
    const allocation = vi.spyOn(Buffer, "allocUnsafe");
    const concatenate = vi.spyOn(Buffer, "concat");

    try {
      await expect(readFileHandleBounded(handle, 128 * 1_024)).resolves.toEqual(source);
      expect(allocation.mock.calls.map(([size]) => size)).toEqual([source.byteLength, 1]);
      expect(concatenate).not.toHaveBeenCalled();
    } finally {
      allocation.mockRestore();
      concatenate.mockRestore();
    }
  });

  it("returns early EOF without allocating a second content buffer", async () => {
    const source = Buffer.from("abc");
    let statCalls = 0;
    const handle = {
      stat: async () => ({ size: statCalls++ === 0 ? 16 : source.byteLength }),
      read: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number,
      ) => {
        const bytesRead = Math.min(length, Math.max(0, source.byteLength - position));
        if (bytesRead > 0) {
          source.copy(buffer, offset, position, position + bytesRead);
        }
        return { buffer, bytesRead };
      },
    } as unknown as FileHandle;
    const allocation = vi.spyOn(Buffer, "allocUnsafe");

    try {
      const value = await readFileHandleBounded(handle, 16);

      expect(value).toEqual(source);
      expect(value.byteLength).toBe(source.byteLength);
      expect(allocation.mock.calls.map(([size]) => size)).toEqual([16, 1]);
    } finally {
      allocation.mockRestore();
    }
  });

  it("uses bounded handle reads for atomic JSON", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const value = run("bounded_index", "2026-07-15T00:00:00Z");
    await index.put(value);
    fsAudit.forbidReadFilePath = join(tasksRoot, ".index.json");

    await expect(index.list()).resolves.toEqual([value]);
    expect(fsAudit.readFileCalls).toBe(0);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
  });

  it("bounds an atomic JSON file that grows after its initial stat", async () => {
    const index = new FsTaskIndex(tasksRoot);
    await index.put(run("growing_index", "2026-07-15T00:00:00Z"));
    const indexPath = join(tasksRoot, ".index.json");
    fsAudit.forbidReadFilePath = indexPath;
    fsAudit.growOnReadPath = indexPath;

    expectStorageFailure(await captureFailure(index.list()));
    expect(fsAudit.readFileCalls).toBe(0);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
    expect(fsAudit.requestedBytes).toBeLessThanOrEqual(MAX_JSON_BYTES + 1);
    expect((await readFile(indexPath)).byteLength).toBe(MAX_JSON_BYTES + 2);
    await truncate(indexPath, 0);
  });

  it("sorts newest-first before status filtering and pagination", async () => {
    const index = new FsTaskIndex(tasksRoot);
    await index.put(run("old", "2026-07-13T00:00:00.000Z"));
    await index.put(run("middle", "2026-07-14T00:00:00.000Z", "failed"));
    await index.put(run("new", "2026-07-15T00:00:00.000Z"));

    expect((await index.list({ status: "completed", limit: 1, offset: 1 }))[0]?.task_id)
      .toBe("old");
    expect((await index.list()).map(({ task_id }) => task_id)).toEqual([
      "new",
      "middle",
      "old",
    ]);
    await expect(index.list({ limit: 0 })).resolves.toEqual([]);
  });

  it("persists a strict version 1.0 index and reloads it", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const value = run("task_index", "2026-07-15T00:00:00.000Z");
    await index.put(value);

    const persisted = JSON.parse(await readFile(join(tasksRoot, ".index.json"), "utf8"));
    expect(persisted).toEqual({ tasks: [value], version: "1.0" });
    await expect(new FsTaskIndex(tasksRoot).list()).resolves.toEqual([value]);
  });

  it("sorts mixed offsets by chronological instant and treats local timestamps as UTC", async () => {
    const index = new FsTaskIndex(tasksRoot);
    await Promise.all([
      index.put(run("offset_earlier", "2026-07-15T01:00:00+02:00")),
      index.put(run("local_middle", "2026-07-15T00:15:00")),
      index.put(run("zulu_newer", "2026-07-15T00:30:00Z")),
    ]);

    expect((await index.list()).map(({ task_id }) => task_id)).toEqual([
      "zulu_newer",
      "local_middle",
      "offset_earlier",
    ]);
  });

  it("serializes concurrent puts without losing entries", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const values = Array.from({ length: 32 }, (_, value) =>
      run(
        `task_${String(value).padStart(2, "0")}`,
        `2026-07-15T00:00:${String(value).padStart(2, "0")}.000Z`,
      ));

    await Promise.all(values.map((value) => index.put(value)));

    const entries = await index.list();
    expect(entries).toHaveLength(values.length);
    expect(new Set(entries.map(({ task_id }) => task_id)).size).toBe(values.length);
  }, 15_000);

  it("updates existing entries, removes entries, and preserves a usable queue after rejection", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const first = run("task_update", "2026-07-15T00:00:00.000Z", "running");
    await index.put(first);
    await index.put({ ...first, status: "completed" });
    expect((await index.list())[0]?.status).toBe("completed");

    expectStorageFailure(await captureFailure(index.put({ ...first, extra: true } as TaskRunV1)));
    await index.put(run("task_after_failure", "2026-07-16T00:00:00.000Z"));
    await index.remove("task_update" as TaskId);
    expect((await index.list()).map(({ task_id }) => task_id)).toEqual(["task_after_failure"]);
    await expect(index.remove("missing" as TaskId)).resolves.toBeUndefined();
  });

  it("uses task ID as a deterministic tie-breaker", async () => {
    const index = new FsTaskIndex(tasksRoot);
    await Promise.all([
      index.put(run("task_b", "2026-07-15T00:00:00.000Z")),
      index.put(run("task_a", "2026-07-15T00:00:00.000Z")),
    ]);

    expect((await index.list()).map(({ task_id }) => task_id)).toEqual(["task_a", "task_b"]);
  });

  it("uses task ID as the tie-breaker for differently formatted equal instants", async () => {
    const index = new FsTaskIndex(tasksRoot);
    await Promise.all([
      index.put(run("task_b", "2026-07-15T02:00:00+02:00")),
      index.put(run("task_a", "2026-07-15T00:00:00Z")),
    ]);

    expect((await index.list()).map(({ task_id }) => task_id)).toEqual(["task_a", "task_b"]);
  });

  it("rejects invalid queries and strict or oversized persisted indexes", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const invalidQueries = [
      { limit: -1 },
      { limit: 1.5 },
      { limit: 1001 },
      { offset: -1 },
      { offset: 1.5 },
      { limit: 1, unexpected: true },
    ];
    for (const query of invalidQueries) {
      expectStorageFailure(await captureFailure(index.list(query)));
    }

    await writeFile(
      join(tasksRoot, ".index.json"),
      JSON.stringify({ tasks: [], unexpected: true, version: "1.0" }),
    );
    expectStorageFailure(await captureFailure(index.list()), "unexpected");

    await writeFile(join(tasksRoot, ".index.json"), Buffer.alloc(MAX_JSON_BYTES + 1));
    expectStorageFailure(await captureFailure(index.list()), tasksRoot);
  });

  it("rejects symlink and hard-link index aliases", async () => {
    const index = new FsTaskIndex(tasksRoot);
    const path = join(tasksRoot, ".index.json");
    const outside = join(tasksRoot, "outside.json");
    await writeFile(outside, JSON.stringify({ tasks: [], version: "1.0" }));
    await symlink(outside, path, "file");
    expectStorageFailure(await captureFailure(index.list()), outside);

    await rm(path);
    await link(outside, path);
    expectStorageFailure(await captureFailure(index.list()), outside);
    expect(await readFile(outside, "utf8")).toContain("1.0");
  });
});
