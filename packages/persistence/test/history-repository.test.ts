import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  storyboardSchema,
  taskMetadataSchema,
  taskRunSchema,
  type OnePixErrorRecord,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import {
  FsHistoryRepository,
  FsTaskStore,
  LegacyHistoryReader,
  type HistoryDirectoryEntry,
  type HistoryDirectoryPort,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE_TASK_ID = "20250102_030405_abcd" as TaskId;
const CURRENT_TASK_ID = "task_history_current" as TaskId;
const INVALID_TASK_ID = "task_history_invalid" as TaskId;
const FIXTURE_DIRECTORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tests/fixtures/compatibility/history/v1",
);
const SIGNAL = new AbortController().signal;

function currentRun(
  taskId: TaskId = CURRENT_TASK_ID,
  createdAt = "2026-08-04T08:00:00.000Z",
): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: createdAt,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status: "completed",
    task_id: taskId,
    updated_at: createdAt,
  });
}

function currentMetadata(taskId: TaskId = CURRENT_TASK_ID) {
  return taskMetadataSchema.parse({
    completed_at: "2026-08-04T08:00:10.000Z",
    created_at: "2026-08-04T08:00:00.000Z",
    input: { title: "Current history" },
    status: "completed",
    task_id: taskId,
  });
}

function currentStoryboard(taskId: TaskId = CURRENT_TASK_ID) {
  return storyboardSchema.parse({
    config: {
      media_height: 1080,
      media_width: 1920,
      task_id: taskId,
    },
    frames: [{ image_prompt: null, index: 0, narration: "Current frame" }],
    title: "Current history",
  });
}

function fixedDirectoryPort(
  entries: readonly HistoryDirectoryEntry[],
): HistoryDirectoryPort {
  return {
    async *entries() {
      yield* entries;
    },
  };
}

async function copyLegacyFixture(tasksRoot: string): Promise<void> {
  const target = join(tasksRoot, FIXTURE_TASK_ID);
  await mkdir(target);
  await copyFile(join(FIXTURE_DIRECTORY, "metadata.json"), join(target, "metadata.json"));
  await copyFile(
    join(FIXTURE_DIRECTORY, "storyboard.json"),
    join(target, "storyboard.json"),
  );
}

describe("FsHistoryRepository", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-history-repo-")));
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("keeps workspace output reservations out of rebuilt video history without removing their metadata", async () => {
    const store = new FsTaskStore(tasksRoot);
    const taskId = "task_01k00000000000000000000000";
    await store.saveMetadata(taskId, { task_id: taskId, created_at: "2026-09-12T09:00:00.000Z", status: "pending", input: { schema_version: 1, kind: "creation-workspace", task_session_id: "task_session_01k00000000000000000000000", original_sha256: "a".repeat(64) } });
    expect(await new LegacyHistoryReader(tasksRoot).loadBundle(taskId)).toBeUndefined();
    const repository = new FsHistoryRepository(tasksRoot);
    await repository.reconcile(SIGNAL);
    expect(await repository.listRuns()).toEqual([]);
    expect((await store.loadMetadata(taskId))?.input.kind).toBe("creation-workspace");
  });

  it("reconciles current and legacy tasks into one canonical index", async () => {
    const store = new FsTaskStore(tasksRoot);
    await store.saveRun(currentRun());
    await store.saveMetadata(CURRENT_TASK_ID, currentMetadata());
    await store.saveStoryboard(CURRENT_TASK_ID, currentStoryboard());
    await copyLegacyFixture(tasksRoot);
    await mkdir(join(tasksRoot, INVALID_TASK_ID));
    await writeFile(join(tasksRoot, INVALID_TASK_ID, "run.json"), "{ invalid");

    const sourceMetadataBefore = await readFile(
      join(FIXTURE_DIRECTORY, "metadata.json"),
      "utf8",
    );
    const copiedStoryboardBefore = await readFile(
      join(tasksRoot, FIXTURE_TASK_ID, "storyboard.json"),
      "utf8",
    );
    const repository = new FsHistoryRepository(tasksRoot);

    await expect(repository.reconcile(SIGNAL)).resolves.toEqual({
      indexed: 2,
      legacy_derived: 1,
      repaired_index: true,
      schema_version: 1,
      skipped_invalid: 1,
    });
    expect((await repository.listRuns()).map(({ task_id }) => task_id)).toEqual([
      CURRENT_TASK_ID,
      FIXTURE_TASK_ID,
    ]);

    const persisted = JSON.parse(await readFile(join(tasksRoot, ".index.json"), "utf8"));
    expect(persisted).toMatchObject({ version: "1.0" });
    expect(persisted.tasks.map(({ task_id }: { task_id: string }) => task_id)).toEqual([
      CURRENT_TASK_ID,
      FIXTURE_TASK_ID,
    ]);
    expect(await readFile(join(FIXTURE_DIRECTORY, "metadata.json"), "utf8"))
      .toBe(sourceMetadataBefore);
    expect(await readFile(join(tasksRoot, FIXTURE_TASK_ID, "storyboard.json"), "utf8"))
      .toBe(copiedStoryboardBefore);
  });

  it("loads guarded current and legacy bundles with exact legacy aliases", async () => {
    const store = new FsTaskStore(tasksRoot);
    await store.saveRun(currentRun());
    await store.saveMetadata(CURRENT_TASK_ID, currentMetadata());
    await store.saveStoryboard(CURRENT_TASK_ID, currentStoryboard());
    await copyLegacyFixture(tasksRoot);
    const repository = new FsHistoryRepository(tasksRoot);
    await repository.reconcile(SIGNAL);

    await expect(repository.load(CURRENT_TASK_ID)).resolves.toMatchObject({
      artifacts: [],
      events: [],
      metadata: { task_id: CURRENT_TASK_ID },
      run: { pipeline_id: "standard", task_id: CURRENT_TASK_ID },
      storyboard: { title: "Current history" },
    });
    const legacy = await repository.load(FIXTURE_TASK_ID);
    expect(legacy?.run).toEqual({
      created_at: "2025-01-02T03:04:05",
      pipeline_id: "legacy-history",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      schema_version: 1,
      status: "completed",
      task_id: FIXTURE_TASK_ID,
      updated_at: "2025-01-02T03:05:06",
    });
    expect(legacy?.storyboard?.config).toMatchObject({
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
    });
    await expect(repository.load("task_missing" as TaskId)).resolves.toBeUndefined();
  });

  it("does not rewrite an already canonical index and repairs a corrupt one", async () => {
    const store = new FsTaskStore(tasksRoot);
    await store.saveRun(currentRun());
    const repository = new FsHistoryRepository(tasksRoot);
    await repository.reconcile(SIGNAL);
    const canonical = await readFile(join(tasksRoot, ".index.json"), "utf8");

    await expect(repository.reconcile(SIGNAL)).resolves.toMatchObject({
      repaired_index: false,
    });
    expect(await readFile(join(tasksRoot, ".index.json"), "utf8")).toBe(canonical);

    await writeFile(join(tasksRoot, ".index.json"), "{ corrupt");
    await expect(repository.reconcile(SIGNAL)).resolves.toMatchObject({
      indexed: 1,
      repaired_index: true,
    });
    expect(await readFile(join(tasksRoot, ".index.json"), "utf8")).toBe(canonical);
  });

  it("isolates link, duplicate, and ownership-invalid task entries", async () => {
    const store = new FsTaskStore(tasksRoot);
    await store.saveRun(currentRun());
    const wrongOwner = "task_wrong_owner" as TaskId;
    await mkdir(join(tasksRoot, INVALID_TASK_ID));
    await writeFile(
      join(tasksRoot, INVALID_TASK_ID, "metadata.json"),
      JSON.stringify(currentMetadata(wrongOwner)),
    );
    const repository = new FsHistoryRepository(tasksRoot, {
      directory: fixedDirectoryPort([
        { kind: "directory", name: CURRENT_TASK_ID },
        { kind: "directory", name: CURRENT_TASK_ID },
        { kind: "symlink", name: "task_link" },
        { kind: "directory", name: INVALID_TASK_ID },
        { kind: "other", name: "notes.txt" },
      ]),
    });

    await expect(repository.reconcile(SIGNAL)).resolves.toEqual({
      indexed: 1,
      legacy_derived: 0,
      repaired_index: true,
      schema_version: 1,
      skipped_invalid: 3,
    });
    expect((await repository.listRuns()).map(({ task_id }) => task_id)).toEqual([
      CURRENT_TASK_ID,
    ]);
  });

  it("rejects ownership mismatch in legacy single-file reads", async () => {
    const wrongOwner = "task_wrong_owner" as TaskId;
    await mkdir(join(tasksRoot, INVALID_TASK_ID));
    await writeFile(
      join(tasksRoot, INVALID_TASK_ID, "metadata.json"),
      JSON.stringify(currentMetadata(wrongOwner)),
    );
    await writeFile(
      join(tasksRoot, INVALID_TASK_ID, "storyboard.json"),
      JSON.stringify(currentStoryboard(wrongOwner)),
    );
    const diagnostics: OnePixErrorRecord[] = [];
    const reader = new LegacyHistoryReader(
      tasksRoot,
      (diagnostic) => diagnostics.push(diagnostic),
    );

    await expect(reader.loadMetadata(INVALID_TASK_ID)).resolves.toBeUndefined();
    await expect(reader.loadStoryboard(INVALID_TASK_ID)).resolves.toBeUndefined();
    expect(diagnostics).toEqual([
      { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false },
      { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false },
    ]);
  });

  it("updates the index through sanitized mutation helpers", async () => {
    const store = new FsTaskStore(tasksRoot);
    await store.saveRun(currentRun());
    const repository = new FsHistoryRepository(tasksRoot);

    await repository.putDerivedRun(currentRun());
    expect((await repository.listRuns()).map(({ task_id }) => task_id)).toEqual([
      CURRENT_TASK_ID,
    ]);
    await expect(repository.putDerivedRun({
      ...currentRun(),
      private_path: "/private/history",
    } as TaskRunV1)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      message: "Storage operation failed",
      retryable: false,
    });
    await repository.removeFromIndex(CURRENT_TASK_ID);
    await expect(repository.listRuns()).resolves.toEqual([]);
  });

  it("enforces the discovery cap and observes cancellation between entries", async () => {
    const overLimit: HistoryDirectoryPort = {
      async *entries() {
        for (let index = 0; index <= 100_000; index += 1) {
          yield { kind: "other", name: `entry_${index}` } as const;
        }
      },
    };
    const limited = new FsHistoryRepository(tasksRoot, { directory: overLimit });
    await expect(limited.reconcile(SIGNAL)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      message: "Storage operation failed",
      retryable: false,
    });

    const controller = new AbortController();
    const cancelling: HistoryDirectoryPort = {
      async *entries() {
        yield { kind: "other", name: "first" } as const;
        controller.abort(new DOMException("Cancelled", "AbortError"));
        yield { kind: "other", name: "second" } as const;
      },
    };
    const cancelled = new FsHistoryRepository(tasksRoot, { directory: cancelling });
    await expect(cancelled.reconcile(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
