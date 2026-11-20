import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "@onepix/application";
import type { RelativeArtifactPath, TaskId } from "@onepix/domain";
import {
  FsArtifactStore,
  MAX_ARTIFACT_BYTES,
  MAX_JSON_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  artifactLinkSources: [] as string[],
  artifactLinkTargets: [] as string[],
  artifactRenameTargets: [] as string[],
  beforeArtifactLink: undefined as
    | ((from: string, to: string) => Promise<void>)
    | undefined,
  failMetadataDirectorySync: false,
  failMetadataRename: false,
  failArtifactTempUnlink: false,
  forbidReadFilePath: undefined as string | undefined,
  metadataRenamed: false,
  readCalls: 0,
  readFileCalls: 0,
  openPaths: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      const from = String(args[0]);
      const to = String(args[1]);
      fsAudit.artifactLinkSources.push(from);
      fsAudit.artifactLinkTargets.push(to);
      if (fsAudit.beforeArtifactLink !== undefined) {
        const callback = fsAudit.beforeArtifactLink;
        fsAudit.beforeArtifactLink = undefined;
        await callback(from, to);
      }
      return actual.link(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      fsAudit.openPaths.push(path);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      const originalSync = handle.sync.bind(handle);
      Object.defineProperties(handle, {
        read: {
          configurable: true,
          value: async (
            buffer: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            fsAudit.readCalls += 1;
            return originalRead(buffer, offset, length, position);
          },
        },
        readFile: {
          configurable: true,
          value: async (...readArgs: Parameters<typeof handle.readFile>) => {
            if (fsAudit.forbidReadFilePath === path) {
              fsAudit.readFileCalls += 1;
              throw Object.assign(new Error("audited unbounded artifact readFile call"), {
                code: "EIO",
              });
            }
            return originalReadFile(...readArgs);
          },
        },
        sync: {
          configurable: true,
          value: async () => {
            if (fsAudit.failMetadataDirectorySync && fsAudit.metadataRenamed) {
              fsAudit.failMetadataDirectorySync = false;
              fsAudit.metadataRenamed = false;
              throw Object.assign(new Error("audited metadata directory sync failure"), {
                code: "EIO",
              });
            }
            return originalSync();
          },
        },
      });
      return handle;
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (fsAudit.failMetadataRename && String(args[1]).endsWith("artifacts.json")) {
        fsAudit.failMetadataRename = false;
        throw Object.assign(new Error("audited metadata rename failure"), { code: "EIO" });
      }
      const result = await actual.rename(...args);
      fsAudit.artifactRenameTargets.push(String(args[1]));
      if (
        fsAudit.failMetadataDirectorySync &&
        String(args[1]).endsWith("artifacts.json")
      ) {
        fsAudit.metadataRenamed = true;
      }
      return result;
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      const path = String(args[0]);
      if (fsAudit.failArtifactTempUnlink && path.endsWith(".tmp")) {
        fsAudit.failArtifactTempUnlink = false;
        throw Object.assign(new Error("audited artifact temp unlink failure"), { code: "EIO" });
      }
      return actual.unlink(...args);
    },
  };
});

const TASK_ID = "task_a" as TaskId;
const FIXTURE_HASH = "f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d";
const clock: Clock = {
  now: () => new Date("2026-07-15T01:02:03.000Z"),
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

describe("FsArtifactStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-artifacts-")));
    fsAudit.artifactLinkSources.length = 0;
    fsAudit.artifactLinkTargets.length = 0;
    fsAudit.artifactRenameTargets.length = 0;
    fsAudit.beforeArtifactLink = undefined;
    fsAudit.failArtifactTempUnlink = false;
    fsAudit.forbidReadFilePath = undefined;
    fsAudit.failMetadataDirectorySync = false;
    fsAudit.failMetadataRename = false;
    fsAudit.metadataRenamed = false;
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
    fsAudit.openPaths.length = 0;
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("writes bytes with complete SHA-256 provenance and reads them back", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);

    const record = await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });

    expect(record).toEqual({
      created_at: "2026-07-15T01:02:03.000Z",
      kind: "fixture",
      path: "frames/01.txt",
      schema_version: 1,
      sha256: FIXTURE_HASH,
      size: 7,
      task_id: TASK_ID,
    });
    await expect(artifacts.get(TASK_ID, "frames/01.txt")).resolves.toEqual(
      Buffer.from("fixture"),
    );
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([record]);
  });

  it("uses bounded handle reads for artifact bytes", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });
    fsAudit.forbidReadFilePath = join(tasksRoot, TASK_ID, "frames", "01.txt");

    await expect(artifacts.get(TASK_ID, "frames/01.txt")).resolves.toEqual(
      Buffer.from("fixture"),
    );
    expect(fsAudit.readFileCalls).toBe(0);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
  });

  it("reads the complete expected artifact record and bytes from one fresh manifest", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const record = await artifacts.put({ task_id: TASK_ID, path: "frames/verified.txt", kind: "fixture", bytes: Buffer.from("fixture") });
    fsAudit.openPaths.length = 0;
    fsAudit.forbidReadFilePath = join(tasksRoot, TASK_ID, record.path);
    await expect(artifacts.getVerified(record)).resolves.toEqual(Buffer.from("fixture"));
    expect(fsAudit.openPaths.filter(path => path === join(tasksRoot, TASK_ID, "artifacts.json"))).toHaveLength(1);
    expect(fsAudit.readFileCalls).toBe(0);
    for (const changed of [
      { ...record, created_at: "2026-07-15T01:02:04.000Z" }, { ...record, kind: "other" },
      { ...record, path: "frames/missing.txt" }, { ...record, sha256: "f".repeat(64) },
      { ...record, size: record.size + 1 }, { ...record, task_id: "task_other" },
    ]) await expect(artifacts.getVerified(changed)).resolves.toBeUndefined();
    expectStorageFailure(await captureFailure(artifacts.getVerified({ ...record, schema_version: 2 } as never)));
    const manifestPath = join(tasksRoot, TASK_ID, "artifacts.json");
    await writeFile(manifestPath, JSON.stringify({ schema_version: 1, artifacts: [{ ...record, created_at: "2026-07-15T01:02:04.000Z" }] }));
    await expect(artifacts.getVerified(record)).resolves.toBeUndefined();
    await writeFile(manifestPath, JSON.stringify({ schema_version: 1, artifacts: [record] }));
    await writeFile(join(tasksRoot, TASK_ID, record.path), "changed");
    expectStorageFailure(await captureFailure(artifacts.getVerified(record)));
    await rm(join(tasksRoot, TASK_ID, record.path));
    expectStorageFailure(await captureFailure(artifacts.getVerified(record)));
  });

  it("rejects links and invalid directories during expected-record reads", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const record = await artifacts.put({ task_id: TASK_ID, path: "frames/verified.txt", kind: "fixture", bytes: Buffer.from("fixture") });
    const path = join(tasksRoot, TASK_ID, record.path), outside = join(tasksRoot, "outside.txt");
    await writeFile(outside, "fixture");
    await rm(path); await symlink(outside, path);
    expectStorageFailure(await captureFailure(artifacts.getVerified(record)));
    await rm(path); await link(outside, path);
    expectStorageFailure(await captureFailure(artifacts.getVerified(record)));
    await rm(path); await mkdir(path);
    expectStorageFailure(await captureFailure(artifacts.getVerified(record)));
    expect(await readFile(outside, "utf8")).toBe("fixture");
  });

  it("returns the verified Buffer without a Uint8Array boundary copy", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });
    const original = globalThis.Uint8Array;
    const constructorCalls: unknown[][] = [];
    const audited = new Proxy(original, {
      construct(target, argumentsList, newTarget) {
        constructorCalls.push(argumentsList);
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });
    vi.stubGlobal("Uint8Array", audited);

    try {
      const bytes = await artifacts.get(TASK_ID, "frames/01.txt");

      expect(Buffer.isBuffer(bytes)).toBe(true);
      expect(bytes).toEqual(Buffer.from("fixture"));
      expect(constructorCalls).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns undefined and an empty list for a missing task", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);

    await expect(artifacts.get(TASK_ID, "frames/01.txt")).resolves.toBeUndefined();
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([]);
  });

  it("makes duplicate puts idempotent only when bytes and hash match", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    const first = await artifacts.put(request);

    await expect(artifacts.put(request)).resolves.toEqual(first);
    expectStorageFailure(
      await captureFailure(artifacts.put({
        ...request,
        kind: "conflicting-kind",
      })),
      "conflicting-kind",
      tasksRoot,
    );
    expectStorageFailure(
      await captureFailure(artifacts.put({
        ...request,
        bytes: new TextEncoder().encode("changed"),
      })),
      "changed",
      tasksRoot,
    );
    await expect(artifacts.get(TASK_ID, request.path)).resolves.toEqual(Buffer.from(request.bytes));
  });

  it("serializes conflicting concurrent puts to the same path", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const firstBytes = new TextEncoder().encode("first");
    const secondBytes = new TextEncoder().encode("second");

    const outcomes = await Promise.allSettled([
      artifacts.put({
        bytes: firstBytes,
        kind: "fixture",
        path: "frames/shared.txt",
        task_id: TASK_ID,
      }),
      artifacts.put({
        bytes: secondBytes,
        kind: "fixture",
        path: "frames/shared.txt",
        task_id: TASK_ID,
      }),
    ]);

    expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const record = (await artifacts.list(TASK_ID))[0];
    expect(record).toBeDefined();
    const bytes = await artifacts.get(TASK_ID, "frames/shared.txt");
    expect(bytes).toBeDefined();
    expect([firstBytes, secondBytes].some((candidate) =>
      Buffer.from(candidate).equals(Buffer.from(bytes ?? []))))
      .toBe(true);
    expect(record?.size).toBe(bytes?.byteLength);
  });

  it("serializes concurrent metadata updates without losing records", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const requests = Array.from({ length: 24 }, (_, index) => ({
      bytes: new TextEncoder().encode(`frame-${index}`),
      kind: "frame",
      path: `frames/${String(index).padStart(2, "0")}.txt` as RelativeArtifactPath,
      task_id: TASK_ID,
    }));

    await Promise.all(requests.map((request) => artifacts.put(request)));

    const records = await artifacts.list(TASK_ID);
    expect(records).toHaveLength(requests.length);
    expect(records.map(({ path }) => path)).toEqual(requests.map(({ path }) => path).sort());
  }, 15_000);

  it("rejects traversal and invalid request metadata before filesystem mutation", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const invalidPaths = [
      "../outside.txt",
      "/absolute.txt",
      "frames\\escape.txt",
      "a//b",
      "frames/file.txt:stream",
      "frames/con.txt",
      "frames/trailing.",
      "frames/trailing ",
    ];

    for (const path of invalidPaths) {
      expectStorageFailure(await captureFailure(artifacts.put({
        bytes: new Uint8Array([1]),
        kind: "fixture",
        path: path as RelativeArtifactPath,
        task_id: TASK_ID,
      })), path);
    }
    await expect(realpath(join(tasksRoot, TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects case-only artifact path collisions", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/Case.txt",
      task_id: TASK_ID,
    });

    expectStorageFailure(await captureFailure(artifacts.put({
      bytes: new TextEncoder().encode("other"),
      kind: "fixture",
      path: "frames/case.txt",
      task_id: TASK_ID,
    })));
    await expect(artifacts.list(TASK_ID)).resolves.toHaveLength(1);
  });

  it("rejects puts larger than its own artifact read bound", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const bytes = new Uint8Array(0);
    Object.defineProperty(bytes, "byteLength", { value: MAX_ARTIFACT_BYTES + 1 });

    expectStorageFailure(await captureFailure(artifacts.put({
      bytes,
      kind: "oversized",
      path: "oversized.bin",
      task_id: TASK_ID,
    })));
    await expect(realpath(join(tasksRoot, TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed when artifacts.json is corrupt or a symlink", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });
    const metadataPath = join(tasksRoot, TASK_ID, "artifacts.json");
    await writeFile(metadataPath, "{not-json");
    expectStorageFailure(await captureFailure(artifacts.list(TASK_ID)), "not-json");
    expectStorageFailure(await captureFailure(artifacts.get(TASK_ID, "frames/01.txt")));

    const outside = join(tasksRoot, "outside-artifacts.json");
    await writeFile(outside, JSON.stringify({ artifacts: [], schema_version: 1 }));
    await rm(metadataPath);
    await symlink(outside, metadataPath, "file");
    expectStorageFailure(await captureFailure(artifacts.list(TASK_ID)), outside);
    expectStorageFailure(await captureFailure(artifacts.put({
      bytes: new TextEncoder().encode("other"),
      kind: "fixture",
      path: "frames/02.txt",
      task_id: TASK_ID,
    })), outside);
  });

  it("adopts an exact orphan retry and rejects conflicting immutable metadata", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    fsAudit.failMetadataRename = true;

    expectStorageFailure(
      await captureFailure(artifacts.put(request)),
      "audited metadata rename failure",
      tasksRoot,
    );

    await expect(readFile(join(tasksRoot, TASK_ID, "frames", "01.txt")))
      .resolves.toEqual(Buffer.from("fixture"));
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([]);
    expectStorageFailure(await captureFailure(artifacts.put({
      ...request,
      kind: "conflicting-kind",
    })));
    expectStorageFailure(await captureFailure(artifacts.put({
      ...request,
      bytes: new TextEncoder().encode("changed"),
    })));

    const adopted = await artifacts.put(request);

    expect(adopted).toMatchObject({ kind: "fixture", path: request.path, sha256: FIXTURE_HASH });
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([adopted]);
    await expect(artifacts.get(TASK_ID, request.path)).resolves.toEqual(Buffer.from(request.bytes));
    expect((await readdir(join(tasksRoot, TASK_ID, "frames"))).filter((name) => name.endsWith(".tmp")))
      .toEqual([]);
  });

  it("requires pending metadata for the same path to equal every immutable committed field", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    const record = await artifacts.put(request);
    const pendingPath = join(tasksRoot, TASK_ID, "artifact-pending.json");
    const mismatches = [
      { ...record, created_at: "2026-07-15T01:02:04.000Z" },
      { ...record, kind: "other-kind" },
      { ...record, path: "frames/01.TXT" },
      { ...record, schema_version: 2 },
      { ...record, sha256: "0".repeat(64) },
      { ...record, size: record.size + 1 },
      { ...record, task_id: "task_b" },
    ];

    for (const artifact of mismatches) {
      await writeFile(
        pendingPath,
        JSON.stringify({ artifact, schema_version: 1 }),
      );

      expectStorageFailure(await captureFailure(artifacts.put(request)));
      expect(JSON.parse(await readFile(pendingPath, "utf8"))).toEqual({
        artifact,
        schema_version: 1,
      });
    }
  });

  it("preserves a binary when manifest rename succeeded but directory sync failed", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    fsAudit.failMetadataDirectorySync = true;

    expectStorageFailure(
      await captureFailure(artifacts.put(request)),
      "audited metadata directory sync failure",
      tasksRoot,
    );

    await expect(readFile(join(tasksRoot, TASK_ID, "frames", "01.txt")))
      .resolves.toEqual(Buffer.from("fixture"));
    const persisted = JSON.parse(
      await readFile(join(tasksRoot, TASK_ID, "artifacts.json"), "utf8"),
    );
    expect(persisted.artifacts).toHaveLength(1);
    await expect(artifacts.get(TASK_ID, request.path)).resolves.toEqual(Buffer.from(request.bytes));
    await expect(artifacts.put(request)).resolves.toMatchObject({ path: request.path });
  });

  it("publishes the final artifact with an atomic no-clobber link", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const artifactPath = join(tasksRoot, TASK_ID, "frames", "01.txt");

    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });

    expect(fsAudit.artifactLinkTargets).toContain(artifactPath);
    expect(fsAudit.artifactRenameTargets).not.toContain(artifactPath);
  });

  it("does not clobber a target inserted immediately before publication", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const artifactPath = join(tasksRoot, TASK_ID, "frames", "01.txt");
    fsAudit.beforeArtifactLink = async (_from, to) => {
      await writeFile(to, "concurrent-winner");
    };

    expectStorageFailure(await captureFailure(artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    })));

    await expect(readFile(artifactPath, "utf8")).resolves.toBe("concurrent-winner");
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([]);
  });

  it("recovers a leftover target/temp hardlink pair on exact retry", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    fsAudit.failArtifactTempUnlink = true;

    expectStorageFailure(await captureFailure(artifacts.put(request)));
    const frames = join(tasksRoot, TASK_ID, "frames");
    expect((await readdir(frames)).filter((name) => name.endsWith(".tmp"))).toHaveLength(1);

    await expect(artifacts.put(request)).resolves.toMatchObject({ path: request.path });
    expect((await readdir(frames)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect((await stat(join(frames, "01.txt"))).nlink).toBe(1);
  });

  it("recovers one exact nlink-one temp left before publication", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    fsAudit.beforeArtifactLink = async () => {
      throw Object.assign(new Error("audited pre-link crash"), { code: "EIO" });
    };
    fsAudit.failArtifactTempUnlink = true;

    expectStorageFailure(await captureFailure(artifacts.put(request)), "audited pre-link crash");
    const frames = join(tasksRoot, TASK_ID, "frames");
    const temporaryNames = (await readdir(frames)).filter((name) => name.endsWith(".tmp"));
    expect(temporaryNames).toHaveLength(1);
    const temporaryPath = join(frames, temporaryNames[0]!);
    await expect(readFile(join(frames, "01.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    await expect(artifacts.put(request)).resolves.toMatchObject({ path: request.path });
    expect(fsAudit.artifactLinkSources.at(-1)).toBe(temporaryPath);
    expect((await readdir(frames)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await expect(readFile(join(frames, "01.txt"))).resolves.toEqual(Buffer.from("fixture"));
  });

  it("reuses the same pre-link temp across repeated recovery crashes", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    const failBeforeLink = async () => {
      throw Object.assign(new Error("audited repeated pre-link crash"), { code: "EIO" });
    };
    fsAudit.beforeArtifactLink = failBeforeLink;
    fsAudit.failArtifactTempUnlink = true;
    expectStorageFailure(await captureFailure(artifacts.put(request)));

    const frames = join(tasksRoot, TASK_ID, "frames");
    const [temporaryName] = (await readdir(frames)).filter((name) => name.endsWith(".tmp"));
    expect(temporaryName).toBeDefined();
    const temporaryPath = join(frames, temporaryName!);
    fsAudit.beforeArtifactLink = failBeforeLink;

    expectStorageFailure(await captureFailure(artifacts.put(request)));
    expect((await readdir(frames)).filter((name) => name.endsWith(".tmp")))
      .toEqual([temporaryName]);
    expect(fsAudit.artifactLinkSources).toEqual([temporaryPath, temporaryPath]);

    await expect(artifacts.put(request)).resolves.toMatchObject({ path: request.path });
    expect(fsAudit.artifactLinkSources).toEqual([
      temporaryPath,
      temporaryPath,
      temporaryPath,
    ]);
    expect((await readdir(frames)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("fails closed on mismatched or aliased pre-link temp candidates", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const request = {
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt" as RelativeArtifactPath,
      task_id: TASK_ID,
    };
    fsAudit.beforeArtifactLink = async () => {
      throw Object.assign(new Error("audited pre-link crash"), { code: "EIO" });
    };
    fsAudit.failArtifactTempUnlink = true;
    expectStorageFailure(await captureFailure(artifacts.put(request)));

    const frames = join(tasksRoot, TASK_ID, "frames");
    const [temporaryName] = (await readdir(frames)).filter((name) => name.endsWith(".tmp"));
    expect(temporaryName).toBeDefined();
    await writeFile(join(frames, temporaryName!), "changed");

    expectStorageFailure(await captureFailure(artifacts.put(request)));
    await expect(readFile(join(frames, "01.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(join(frames, ".01.TXT.00000000-0000-4000-8000-000000000000.tmp"), "fixture");
    expectStorageFailure(await captureFailure(artifacts.put(request)));
    await expect(artifacts.list(TASK_ID)).resolves.toEqual([]);
  });

  it("rejects an intermediate artifact directory symlink", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const taskDirectory = join(tasksRoot, TASK_ID);
    const outsideDirectory = join(tasksRoot, "outside-frames");
    await Promise.all([mkdir(taskDirectory), mkdir(outsideDirectory)]);
    await symlink(outsideDirectory, join(taskDirectory, "frames"), "dir");

    expectStorageFailure(await captureFailure(artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    })), outsideDirectory);
    await expect(readFile(join(outsideDirectory, "01.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects oversized metadata and artifact reads", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });
    const artifactPath = join(tasksRoot, TASK_ID, "frames", "01.txt");
    await truncate(artifactPath, MAX_ARTIFACT_BYTES + 1);
    expectStorageFailure(await captureFailure(artifacts.get(TASK_ID, "frames/01.txt")));

    await writeFile(join(tasksRoot, TASK_ID, "artifacts.json"), Buffer.alloc(MAX_JSON_BYTES + 1));
    expectStorageFailure(await captureFailure(artifacts.list(TASK_ID)));
  });

  it("rejects symlink, hard-link, and non-regular artifact reads", async () => {
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    await artifacts.put({
      bytes: new TextEncoder().encode("fixture"),
      kind: "fixture",
      path: "frames/01.txt",
      task_id: TASK_ID,
    });
    const artifactPath = join(tasksRoot, TASK_ID, "frames", "01.txt");
    const outside = join(tasksRoot, "outside.txt");
    await writeFile(outside, "outside-secret");

    await rm(artifactPath);
    await symlink(outside, artifactPath, "file");
    expectStorageFailure(await captureFailure(artifacts.get(TASK_ID, "frames/01.txt")), "outside-secret");

    await rm(artifactPath);
    await link(outside, artifactPath);
    expectStorageFailure(await captureFailure(artifacts.get(TASK_ID, "frames/01.txt")), "outside-secret");

    await rm(artifactPath);
    await mkdir(artifactPath);
    expectStorageFailure(await captureFailure(artifacts.get(TASK_ID, "frames/01.txt")));
    expect(await readFile(outside, "utf8")).toBe("outside-secret");
  });
});
