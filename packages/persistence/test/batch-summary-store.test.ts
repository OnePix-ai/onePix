import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  batchAdmissionSchema,
  batchCreateOutputSchema,
  type BatchCreateOutputV1,
} from "@onepix/application/batch";
import {
  FsAgentBatchAdmissionStore,
  FsBatchSummaryStore,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function summary(
  batchId = "task_batch",
  statuses: readonly ("failed" | "succeeded")[] = ["succeeded"],
): BatchCreateOutputV1 {
  const items = statuses.map((status, index) => status === "succeeded"
    ? {
        index,
        output: { task_id: `task_child_${index}` },
        status,
        task_id: `task_child_${index}`,
        topic: `topic ${index}`,
      } as const
    : {
        error: {
          code: "WORKFLOW_FAILED" as const,
          message: "Batch item failed",
          retryable: false,
        },
        index,
        status,
        task_id: `task_child_${index}`,
        topic: `topic ${index}`,
      } as const);
  return batchCreateOutputSchema.parse({
    batch_id: batchId,
    counts: {
      cancelled: 0,
      failed: statuses.filter((status) => status === "failed").length,
      not_started: 0,
      succeeded: statuses.filter((status) => status === "succeeded").length,
      total: statuses.length,
    },
    items,
    schema_version: 1,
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
  for (const value of forbidden) expect(String(error)).not.toContain(value);
}

describe("FsBatchSummaryStore", () => {
  let batchesRoot = "";

  beforeEach(async () => {
    batchesRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-batches-")));
  });

  afterEach(async () => {
    await rm(batchesRoot, { force: true, recursive: true });
  });

  it("atomically saves and replaces one strict mode-0600 Batch summary", async () => {
    const store = new FsBatchSummaryStore(batchesRoot);
    const path = join(batchesRoot, "task_batch", "batch.json");
    await store.save("task_batch", summary());
    expect(batchCreateOutputSchema.parse(JSON.parse(await readFile(path, "utf8"))))
      .toEqual(summary());
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const replacement = summary("task_batch", ["failed"]);
    await store.save("task_batch", replacement);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(replacement);
    expect(await readdir(join(batchesRoot, "task_batch"))).toEqual(["batch.json"]);
    await expect(store.load("task_batch")).resolves.toEqual(replacement);
  });

  it("rejects invalid and mismatched Batch IDs without leaking them", async () => {
    const store = new FsBatchSummaryStore(batchesRoot);
    expectStorageFailure(
      await captureFailure(store.save("../outside", summary())),
      "../outside",
      batchesRoot,
    );
    expectStorageFailure(
      await captureFailure(store.save("task_other", summary())),
      "task_other",
      batchesRoot,
    );
  });

  it("rejects a schema-valid summary that exceeds the atomic JSON budget", async () => {
    const store = new FsBatchSummaryStore(batchesRoot);
    const items = Array.from({ length: 20 }, (_, index) => ({
      index,
      output: { task_id: `task_child_${index}` },
      status: "succeeded" as const,
      task_id: `task_child_${index}`,
      topic: "x".repeat(100_000),
    }));
    const oversized = batchCreateOutputSchema.parse({
      batch_id: "task_batch",
      counts: {
        cancelled: 0,
        failed: 0,
        not_started: 0,
        succeeded: items.length,
        total: items.length,
      },
      items,
      schema_version: 1,
    });
    expectStorageFailure(
      await captureFailure(store.save("task_batch", oversized)),
      batchesRoot,
    );
  });

  it("fails closed for symlinked Batch directories and target files", async () => {
    const store = new FsBatchSummaryStore(batchesRoot);
    const outside = await realpath(await mkdtemp(join(tmpdir(), "onepix-batch-outside-")));
    try {
      await symlink(outside, join(batchesRoot, "task_batch"), "dir");
      expectStorageFailure(
        await captureFailure(store.save("task_batch", summary())),
        outside,
        batchesRoot,
      );
      await rm(join(batchesRoot, "task_batch"));
      await store.save("task_batch", summary());
      const outsideFile = join(outside, "outside.json");
      await writeFile(outsideFile, "outside-secret");
      const target = join(batchesRoot, "task_batch", "batch.json");
      await rm(target);
      await symlink(outsideFile, target, "file");
      expectStorageFailure(
        await captureFailure(store.save("task_batch", summary())),
        outside,
        "outside-secret",
      );
      expect(await readFile(outsideFile, "utf8")).toBe("outside-secret");
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("rejects a symlinked root", async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), "onepix-batch-root-outside-")));
    const link = join(tmpdir(), `onepix-batch-root-link-${process.pid}-${Date.now()}`);
    try {
      await symlink(outside, link, "dir");
      expectStorageFailure(await captureFailure(Promise.resolve().then(() =>
        new FsBatchSummaryStore(link)
      )), outside);
    } finally {
      await rm(link, { force: true });
      await rm(outside, { force: true, recursive: true });
    }
  });
});

describe("FsAgentBatchAdmissionStore", () => {
  let batchesRoot = "";

  beforeEach(async () => {
    batchesRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-batch-admissions-")));
  });

  afterEach(async () => {
    await rm(batchesRoot, { force: true, recursive: true });
  });

  it("persists accepted work and hides it from recovery only after completion", async () => {
    const store = new FsAgentBatchAdmissionStore(batchesRoot);
    const admission = batchAdmissionSchema.parse({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0"],
      input: {
        configuration: {
          n_scenes: 3,
          speech: {
            mode: "direct",
            selection: {
              model_id: "speech-model",
              profile_id: "provider_profile_01k00000000000000000000003",
              provider_id: "provider",
            },
          },
          text_selection: {
            model_id: "text-model",
            profile_id: "provider_profile_01k00000000000000000000001",
            provider_id: "provider",
          },
          visual: {
            max_prompt_words: 60,
            min_prompt_words: 30,
            model_id: "visual-model",
            profile_id: "provider_profile_01k00000000000000000000002",
            provider_id: "provider",
          },
        },
        schema_version: 2,
        topics: ["topic"],
      },
      provider_snapshot: {
        snapshot_id: `provider_snapshot_${"e".repeat(64)}`,
      },
      provider_snapshot_id: `provider_snapshot_${"e".repeat(64)}`,
      schema_version: 1,
      source: {
        agent_session_id: `agt_${"a".repeat(32)}`,
        approval_id: "approval-persisted",
        bundle_digest: "b".repeat(64),
        context_digest: "c".repeat(64),
        plan_id: `pln_${"d".repeat(32)}`,
      },
    });

    await store.save(admission);
    const restartedStore = new FsAgentBatchAdmissionStore(batchesRoot);
    await expect(restartedStore.list()).resolves.toEqual([admission]);
    expect((await stat(join(batchesRoot, "task_batch", "agent-batch-admission.json"))).mode & 0o777)
      .toBe(0o600);

    await restartedStore.complete("task_batch");
    await expect(new FsAgentBatchAdmissionStore(batchesRoot).list()).resolves.toEqual([]);
    expect((await stat(join(batchesRoot, "task_batch", "agent-batch-completed.json"))).mode & 0o777)
      .toBe(0o600);
  });

  it("persists a valid admission larger than the generic one MiB JSON limit", async () => {
    const store = new FsAgentBatchAdmissionStore(batchesRoot);
    const snapshotId = `provider_snapshot_${"e".repeat(64)}`;
    const admission = batchAdmissionSchema.parse({
      batch_id: "task_large_batch",
      child_task_ids: ["task_large_child_0"],
      input: {
        configuration: {
          n_scenes: 3,
          speech: {
            mode: "direct",
            selection: {
              model_id: "speech-model",
              profile_id: "provider_profile_01k00000000000000000000003",
              provider_id: "provider",
            },
          },
          text_selection: {
            model_id: "text-model",
            profile_id: "provider_profile_01k00000000000000000000001",
            provider_id: "provider",
          },
          visual: {
            max_prompt_words: 60,
            min_prompt_words: 30,
            model_id: "visual-model",
            profile_id: "provider_profile_01k00000000000000000000002",
            provider_id: "provider",
          },
        },
        schema_version: 2,
        topics: ["topic"],
      },
      provider_snapshot: {
        padding: "x".repeat(1_100_000),
        snapshot_id: snapshotId,
      },
      provider_snapshot_id: snapshotId,
      schema_version: 1,
      source: {
        agent_session_id: `agt_${"a".repeat(32)}`,
        approval_id: "approval-large-admission",
        bundle_digest: "b".repeat(64),
        context_digest: "c".repeat(64),
        plan_id: `pln_${"d".repeat(32)}`,
      },
    });

    await store.save(admission);
    await expect(new FsAgentBatchAdmissionStore(batchesRoot).list())
      .resolves.toEqual([admission]);
  });
});
