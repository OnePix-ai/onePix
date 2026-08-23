import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { taskRunSchema, type TaskId } from "@onepix/domain";
import {
  LegacyHistoryImporter,
  MAX_JSON_BYTES,
  StorageFailure,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const LEGACY_TASK = "20250102_030405_abcd" as TaskId;
const SECOND_TASK = "20250102_030406_efgh" as TaskId;
const FIXTURE_DIRECTORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tests/fixtures/compatibility/history/v1",
);
const SIGNAL = new AbortController().signal;

async function copyFixture(target: string, taskId = LEGACY_TASK): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const name of ["metadata.json", "storyboard.json", "index.json"] as const) {
    const source = JSON.parse(await readFile(join(FIXTURE_DIRECTORY, name), "utf8"));
    const rewritten = JSON.stringify(rewriteTaskId(source, taskId), null, 2);
    await writeFile(join(target, name), `${rewritten}\n`);
  }
}

function rewriteTaskId(value: unknown, taskId: string): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteTaskId(item, taskId));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    key === "task_id" && typeof item === "string"
      ? taskId
      : rewriteTaskId(item, taskId),
  ]));
}

async function digestTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  await digestEntry(root, ".", hash);
  return hash.digest("hex");
}

async function digestEntry(
  root: string,
  relative: string,
  hash: ReturnType<typeof createHash>,
): Promise<void> {
  const path = relative === "." ? root : join(root, relative);
  const metadata = await lstat(path);
  hash.update(`${relative}:${metadata.mode & 0o7777}:${metadata.size}:`);
  if (metadata.isSymbolicLink()) {
    hash.update("symlink");
    return;
  }
  if (metadata.isFile()) {
    hash.update(await readFile(path));
    return;
  }
  const entries = await readdir(path);
  entries.sort();
  for (const entry of entries) {
    await digestEntry(root, relative === "." ? entry : join(relative, entry), hash);
  }
}

async function makeReadOnly(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await makeReadOnly(path);
      await chmod(path, 0o555);
    } else {
      await chmod(path, 0o444);
    }
  }
  await chmod(root, 0o555);
}

async function makeWritable(root: string): Promise<void> {
  await chmod(root, 0o755).catch(() => undefined);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await makeWritable(path);
    } else if (!entry.isSymbolicLink()) {
      await chmod(path, 0o644).catch(() => undefined);
    }
  }
}

describe("LegacyHistoryImporter", () => {
  let sandbox = "";
  let sourceRoot = "";
  let tasksRoot = "";

  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), "onepix-legacy-import-")));
    sourceRoot = join(sandbox, "source");
    tasksRoot = join(sandbox, "tasks");
    await mkdir(sourceRoot);
    await mkdir(tasksRoot);
  });

  afterEach(async () => {
    await makeWritable(sourceRoot);
    await rm(sandbox, { force: true, recursive: true });
  });

  it("imports the exact legacy single-task fixture without mutating a read-only source", async () => {
    await copyFixture(sourceRoot);
    await writeFile(join(sourceRoot, "final.mp4"), "legacy-video");
    await mkdir(join(sourceRoot, "frames"));
    await writeFile(join(sourceRoot, "frames", "frame-0001.png"), "legacy-frame");
    await writeFile(join(sourceRoot, "frames", "frame-0002.png"), "legacy-frame-2");
    await makeReadOnly(sourceRoot);
    const before = await digestTree(sourceRoot);

    const result = await new LegacyHistoryImporter(tasksRoot).importRoot(
      sourceRoot,
      SIGNAL,
    );

    expect(result).toEqual({
      counts: {
        already_imported: 0,
        conflict: 0,
        imported: 1,
        invalid: 0,
        total: 1,
      },
      items: [{ status: "imported", task_id: LEGACY_TASK }],
      schema_version: 1,
      status: "completed",
    });
    expect(await digestTree(sourceRoot)).toBe(before);
    expect(await readFile(join(tasksRoot, LEGACY_TASK, "final.mp4"), "utf8"))
      .toBe("legacy-video");
    expect(await readFile(
      join(tasksRoot, LEGACY_TASK, "frames", "frame-0001.png"),
      "utf8",
    )).toBe("legacy-frame");
    expect(await readFile(
      join(tasksRoot, LEGACY_TASK, "frames", "frame-0002.png"),
      "utf8",
    )).toBe("legacy-frame-2");
    expect(JSON.parse(
      await readFile(join(tasksRoot, LEGACY_TASK, "artifacts.json"), "utf8"),
    )).toEqual({
      artifacts: [
        {
          created_at: "2025-01-02T03:04:05",
          kind: "video",
          path: "final.mp4",
          schema_version: 1,
          sha256: createHash("sha256").update("legacy-video").digest("hex"),
          size: Buffer.byteLength("legacy-video"),
          task_id: LEGACY_TASK,
        },
        {
          created_at: "2025-01-02T03:04:05",
          kind: "image",
          path: "frames/frame-0001.png",
          schema_version: 1,
          sha256: createHash("sha256").update("legacy-frame").digest("hex"),
          size: Buffer.byteLength("legacy-frame"),
          task_id: LEGACY_TASK,
        },
        {
          created_at: "2025-01-02T03:04:05",
          kind: "image",
          path: "frames/frame-0002.png",
          schema_version: 1,
          sha256: createHash("sha256").update("legacy-frame-2").digest("hex"),
          size: Buffer.byteLength("legacy-frame-2"),
          task_id: LEGACY_TASK,
        },
      ],
      schema_version: 1,
    });
    expect(taskRunSchema.parse(JSON.parse(
      await readFile(join(tasksRoot, LEGACY_TASK, "run.json"), "utf8"),
    ))).toEqual({
      created_at: "2025-01-02T03:04:05",
      pipeline_id: "legacy-history",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      schema_version: 1,
      status: "completed",
      task_id: LEGACY_TASK,
      updated_at: "2025-01-02T03:05:06",
    });
    expect(JSON.parse(await readFile(join(tasksRoot, ".index.json"), "utf8")))
      .toMatchObject({ tasks: [{ task_id: LEGACY_TASK }], version: "1.0" });
    await expect(readFile(join(tasksRoot, LEGACY_TASK, "index.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("imports direct task children and isolates invalid container and task entries", async () => {
    const valid = join(sourceRoot, LEGACY_TASK);
    const invalidUnknown = join(sourceRoot, SECOND_TASK);
    const invalidNested = join(sourceRoot, "task_nested");
    await copyFixture(valid);
    await copyFixture(invalidUnknown, SECOND_TASK);
    await writeFile(join(invalidUnknown, "notes.txt"), "not allowed");
    await copyFixture(invalidNested, "task_nested" as TaskId);
    await mkdir(join(invalidNested, "frames", "nested"), { recursive: true });
    await writeFile(join(sourceRoot, "README.txt"), "not a task");

    const result = await new LegacyHistoryImporter(tasksRoot).importRoot(
      sourceRoot,
      SIGNAL,
    );

    expect(result.status).toBe("completed");
    if (result.status !== "completed") throw new Error("unexpected cancellation");
    expect(result.items).toEqual([
      { status: "imported", task_id: LEGACY_TASK },
      { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: SECOND_TASK },
      { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: "task_nested" },
      { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: null },
    ]);
    expect(result.counts).toEqual({
      already_imported: 0,
      conflict: 0,
      imported: 1,
      invalid: 3,
      total: 4,
    });
  });

  it("is idempotent for canonical JSON and never overwrites conflicting targets", async () => {
    await copyFixture(sourceRoot);
    const importer = new LegacyHistoryImporter(tasksRoot);
    await importer.importRoot(sourceRoot, SIGNAL);
    const targetBefore = await digestTree(join(tasksRoot, LEGACY_TASK));

    const metadata = JSON.parse(await readFile(join(sourceRoot, "metadata.json"), "utf8"));
    await writeFile(join(sourceRoot, "metadata.json"), JSON.stringify(metadata));
    await expect(importer.importRoot(sourceRoot, SIGNAL)).resolves.toMatchObject({
      items: [{ status: "already_imported", task_id: LEGACY_TASK }],
    });

    metadata.input.title = "Conflicting title";
    await writeFile(join(sourceRoot, "metadata.json"), JSON.stringify(metadata, null, 2));
    await expect(importer.importRoot(sourceRoot, SIGNAL)).resolves.toMatchObject({
      items: [{ status: "conflict", task_id: LEGACY_TASK }],
    });
    expect(await digestTree(join(tasksRoot, LEGACY_TASK))).toBe(targetBefore);
  });

  it("rejects symlinks, hard links, and oversized JSON at task granularity", async () => {
    const symlinkTask = join(sourceRoot, LEGACY_TASK);
    const hardlinkTask = join(sourceRoot, SECOND_TASK);
    const oversizedTask = join(sourceRoot, "task_oversized");
    await mkdir(symlinkTask);
    await symlink(join(FIXTURE_DIRECTORY, "metadata.json"), join(symlinkTask, "metadata.json"));
    await copyFixture(hardlinkTask, SECOND_TASK);
    await link(
      join(hardlinkTask, "metadata.json"),
      join(sourceRoot, "metadata-hardlink.json"),
    );
    await copyFixture(oversizedTask, "task_oversized" as TaskId);
    await writeFile(
      join(oversizedTask, "metadata.json"),
      `{\"padding\":\"${"x".repeat(MAX_JSON_BYTES)}\"}`,
    );

    const result = await new LegacyHistoryImporter(tasksRoot).importRoot(
      sourceRoot,
      SIGNAL,
    );

    expect(result).toMatchObject({
      counts: { imported: 0, invalid: 4, total: 4 },
      items: [
        { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: LEGACY_TASK },
        { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: SECOND_TASK },
        { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: "task_oversized" },
        { diagnostic_code: "STORAGE_FAILED", status: "invalid", task_id: null },
      ],
    });
    expect((await readdir(tasksRoot)).filter((entry) => entry.startsWith(".import-")))
      .toEqual([]);
  });

  it("honors cancellation, rejects unsafe roots, and leaves no staging directory", async () => {
    await copyFixture(sourceRoot);
    const importer = new LegacyHistoryImporter(tasksRoot);
    const cancelled = new AbortController();
    cancelled.abort();

    await expect(importer.importRoot(sourceRoot, cancelled.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(importer.importRoot("relative/history", SIGNAL))
      .rejects.toBeInstanceOf(StorageFailure);
    await expect(importer.importRoot("bad\0history", SIGNAL))
      .rejects.toBeInstanceOf(StorageFailure);
    expect(await readdir(tasksRoot)).toEqual([]);
  });

  it("cleans an active staging copy when the caller cancels", async () => {
    await copyFixture(sourceRoot);
    const media = await open(join(sourceRoot, "final.mp4"), "w", 0o600);
    await media.truncate(64 * 1_024 * 1_024);
    await media.close();
    const controller = new AbortController();
    const importing = new LegacyHistoryImporter(tasksRoot).importRoot(
      sourceRoot,
      controller.signal,
    );
    let stagingSeen = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const entries = await readdir(tasksRoot);
      if (entries.some((entry) => entry.startsWith(".import-"))) {
        stagingSeen = true;
        break;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(stagingSeen).toBe(true);
    controller.abort();

    await expect(importing).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(tasksRoot)).toEqual([]);
  });
});
