import {
  link,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  pipelineCheckpointSchema,
  type PipelineCheckpointV1,
} from "@onepix/application";
import type { TaskId } from "@onepix/domain";
import {
  FsCheckpointStore,
  MAX_JSON_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const TASK_ID = "task_checkpoint" as TaskId;

function checkpoint(
  overrides: Partial<PipelineCheckpointV1> = {},
): PipelineCheckpointV1 {
  return pipelineCheckpointSchema.parse({
    completed_stage: "generate_content",
    context: { title: "Fixture" },
    external_task_refs: { image: "provider-task-1" },
    next_stage: "determine_title",
    pipeline_id: "fixture",
    pipeline_version: "1.0.0",
    request_sha256: "a".repeat(64),
    schema_version: 1,
    task_id: TASK_ID,
    updated_at: "2026-07-15T01:02:03.000Z",
    ...overrides,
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

describe("FsCheckpointStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-checkpoints-")));
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("returns undefined for missing checkpoints and removes missing checkpoints", async () => {
    const store = new FsCheckpointStore(tasksRoot);

    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    await expect(store.remove(TASK_ID)).resolves.toBeUndefined();
  });

  it("atomically persists and loads a strict checkpoint", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    const value = checkpoint();

    await store.save(value);

    await expect(store.load(TASK_ID)).resolves.toEqual(value);
    expect(JSON.parse(await readFile(join(tasksRoot, TASK_ID, "checkpoint.json"), "utf8")))
      .toEqual(value);
  });

  it("rejects invalid writes before creating a task directory", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    const invalid = { ...checkpoint(), unexpected: true } as PipelineCheckpointV1;

    expectStorageFailure(await captureFailure(store.save(invalid)), "unexpected");
    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
  });

  it("rejects secret-bearing checkpoint context before filesystem mutation", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    const unsafe = checkpoint({ context: { api_key: "provider-secret" } });

    expectStorageFailure(await captureFailure(store.save(unsafe)), "provider-secret", tasksRoot);
    await expect(realpath(join(tasksRoot, TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed when a persisted checkpoint contains secret-bearing history data", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    await store.save(checkpoint());
    const path = join(tasksRoot, TASK_ID, "checkpoint.json");
    await writeFile(path, JSON.stringify(checkpoint({
      context: { source_url: "https://example.test/file?X-Amz-Signature=provider-secret" },
    })));

    expectStorageFailure(await captureFailure(store.load(TASK_ID)), "provider-secret", tasksRoot);
  });

  it("rejects persisted checkpoints whose identity does not match the requested task", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    await store.save(checkpoint());
    const path = join(tasksRoot, TASK_ID, "checkpoint.json");
    await writeFile(path, JSON.stringify(checkpoint({ task_id: "task_other" as TaskId })));

    expectStorageFailure(await captureFailure(store.load(TASK_ID)), "task_other");
  });

  it("rejects oversized checkpoint files", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    await store.save(checkpoint());
    await writeFile(
      join(tasksRoot, TASK_ID, "checkpoint.json"),
      Buffer.alloc(MAX_JSON_BYTES + 1),
    );

    expectStorageFailure(await captureFailure(store.load(TASK_ID)), tasksRoot);
  });

  it("rejects symlink and hard-link checkpoint aliases", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    await store.save(checkpoint());
    const path = join(tasksRoot, TASK_ID, "checkpoint.json");
    const outside = join(tasksRoot, "outside.json");
    await writeFile(outside, JSON.stringify(checkpoint()));
    await rm(path);
    await symlink(outside, path, "file");
    expectStorageFailure(await captureFailure(store.load(TASK_ID)), outside);

    await rm(path);
    await link(outside, path);
    expectStorageFailure(await captureFailure(store.remove(TASK_ID)), outside);
    expect(await readFile(outside, "utf8")).toContain("task_checkpoint");
  });

  it("removes a checkpoint without removing its task directory", async () => {
    const store = new FsCheckpointStore(tasksRoot);
    await store.save(checkpoint());

    await store.remove(TASK_ID);

    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    await expect(realpath(join(tasksRoot, TASK_ID))).resolves.toBe(join(tasksRoot, TASK_ID));
  });
});
