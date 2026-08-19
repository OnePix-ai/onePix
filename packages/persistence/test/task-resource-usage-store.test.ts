import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FsTaskResourceUsageStore,
  type TaskResourceUsageMutationV1,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  afterLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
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
  };
});

const TASK_ID = "task_resource_usage";
const EPOCH = `task_usage_epoch_${"a".repeat(26)}`;
const RESTART_EPOCH = `task_usage_epoch_${"e".repeat(26)}`;
const REQUEST = `task_usage_request_${"b".repeat(64)}`;
const LATER_REQUEST = `task_usage_request_${"f".repeat(64)}`;
const requestObservation = `task_usage_observation_${"c".repeat(64)}`;
const responseObservation = `task_usage_observation_${"d".repeat(64)}`;

function requestMutation(
  overrides: Partial<Extract<TaskResourceUsageMutationV1, { kind: "generation-request" }>> = {},
): TaskResourceUsageMutationV1 {
  return {
    epoch_id: EPOCH,
    idempotency_key: requestObservation,
    kind: "generation-request",
    monotonic_ms: 100,
    request_key: REQUEST,
    token_applicable: true,
    ...overrides,
  };
}

function responseMutation(
  overrides: Partial<Extract<TaskResourceUsageMutationV1, { kind: "generation-response" }>> = {},
): TaskResourceUsageMutationV1 {
  return {
    epoch_id: EPOCH,
    idempotency_key: responseObservation,
    kind: "generation-response",
    monotonic_ms: 145,
    request_key: REQUEST,
    usage: { input_tokens: 7, output_tokens: 3 },
    ...overrides,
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

describe("FsTaskResourceUsageStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    fsAudit.afterLstat = undefined;
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-usage-")));
  });

  afterEach(async () => {
    fsAudit.afterLstat = undefined;
    await rm(tasksRoot, { force: true, recursive: true });
    await rm(`${tasksRoot}-moved`, { force: true, recursive: true });
    await rm(`${tasksRoot}-replacement`, { force: true, recursive: true });
    await rm(`${tasksRoot}-observed`, { force: true, recursive: true });
  });

  it("persists canonical strict snapshots and restores them after restart", async () => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    await store.observe(TASK_ID, requestMutation());
    await store.observe(TASK_ID, responseMutation());

    await expect(new FsTaskResourceUsageStore(tasksRoot).load(TASK_ID)).resolves.toEqual({
      active_execution_ms: 0,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: 45,
      generation_requests: 1,
      input_tokens: 7,
      output_tokens: 3,
      schema_version: 1,
      token_reporting: "complete",
    });
    const bytes = await readFile(join(tasksRoot, TASK_ID, "resource-usage.json"), "utf8");
    expect(bytes).toMatch(/^\{"active_interval":/u);
    expect(bytes.endsWith("\n")).toBe(true);
    expect(bytes.slice(0, -1)).not.toMatch(/[\n\r\t]/u);

    type StoredFixture = {
      first_request: unknown;
      requests: Array<Record<string, unknown>>;
      snapshot: Record<string, unknown>;
      token_reported_requests: number;
    };
    const path = join(tasksRoot, TASK_ID, "resource-usage.json");
    const missingFirstRequest = JSON.parse(bytes) as StoredFixture;
    missingFirstRequest.first_request = null;
    await writeFile(path, `${JSON.stringify(missingFirstRequest)}\n`);
    expectStorageFailure(await captureFailure(store.load(TASK_ID)));

    const responseWithoutEvidence = JSON.parse(bytes) as StoredFixture;
    responseWithoutEvidence.requests[0]!.usage_recorded = false;
    responseWithoutEvidence.requests[0]!.validated = false;
    responseWithoutEvidence.requests[0]!.response_epoch_id = null;
    responseWithoutEvidence.requests[0]!.response_monotonic_ms = null;
    responseWithoutEvidence.snapshot.input_tokens = null;
    responseWithoutEvidence.snapshot.output_tokens = null;
    responseWithoutEvidence.snapshot.token_reporting = "partial";
    responseWithoutEvidence.token_reported_requests = 0;
    await writeFile(path, `${JSON.stringify(responseWithoutEvidence)}\n`);
    expectStorageFailure(await captureFailure(store.load(TASK_ID)));
  });

  it("rejects unknown fields, inconsistent bounds, duplicate JSON keys, and corrupt records", async () => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    expectStorageFailure(await captureFailure(store.observe(TASK_ID, {
      ...requestMutation(),
      provider_payload: "secret-token",
    } as never)), "secret-token");
    expectStorageFailure(await captureFailure(store.observe(TASK_ID, requestMutation({
      monotonic_ms: Number.MAX_SAFE_INTEGER + 1,
    }))));

    await store.observe(TASK_ID, requestMutation());
    const path = join(tasksRoot, TASK_ID, "resource-usage.json");
    await writeFile(path, '{"schema_version":1,"schema_version":1,"secret":"provider-secret"}\n');
    expectStorageFailure(
      await captureFailure(store.load(TASK_ID)),
      path,
      "provider-secret",
    );
  });

  it("serializes concurrent store instances and replays an observation exactly once", async () => {
    const first = new FsTaskResourceUsageStore(tasksRoot);
    const second = new FsTaskResourceUsageStore(tasksRoot);

    const snapshots = await Promise.all([
      first.observe(TASK_ID, requestMutation()),
      second.observe(TASK_ID, requestMutation()),
      first.observe(TASK_ID, requestMutation()),
    ]);

    expect(snapshots.at(-1)?.generation_requests).toBe(1);
    await second.observe(TASK_ID, responseMutation());
    await second.observe(TASK_ID, responseMutation());
    await new FsTaskResourceUsageStore(tasksRoot).observe(TASK_ID, requestMutation({
      epoch_id: RESTART_EPOCH,
      monotonic_ms: 10_000,
    }));
    await new FsTaskResourceUsageStore(tasksRoot).observe(TASK_ID, responseMutation({
      epoch_id: RESTART_EPOCH,
      monotonic_ms: 10_045,
    }));
    expect(await first.load(TASK_ID)).toMatchObject({
      generation_requests: 1,
      input_tokens: 7,
      output_tokens: 3,
    });
    expectStorageFailure(await captureFailure(second.observe(TASK_ID, {
      ...requestMutation({ token_applicable: false }),
      idempotency_key: requestObservation,
    })));
  });

  it("refreshes an active replay anchor after restart without duplicating the interval", async () => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    const startObservation = `task_usage_observation_${"1".repeat(64)}`;
    const stopObservation = `task_usage_observation_${"2".repeat(64)}`;
    const intervalKey = `task_usage_interval_${"3".repeat(64)}`;
    await store.observe(TASK_ID, {
      epoch_id: EPOCH,
      idempotency_key: startObservation,
      interval_key: intervalKey,
      kind: "active-start",
      monotonic_ms: 100,
    });

    await new FsTaskResourceUsageStore(tasksRoot).observe(TASK_ID, {
      epoch_id: RESTART_EPOCH,
      idempotency_key: startObservation,
      interval_key: intervalKey,
      kind: "active-start",
      monotonic_ms: 10_000,
    });
    const snapshot = await store.observe(TASK_ID, {
      epoch_id: RESTART_EPOCH,
      idempotency_key: stopObservation,
      kind: "active-stop",
      monotonic_ms: 10_025,
    });

    expect(snapshot.active_execution_ms).toBe(25);
    const record = JSON.parse(await readFile(
      join(tasksRoot, TASK_ID, "resource-usage.json"),
      "utf8",
    )) as { applied_observations: unknown[]; interval_keys: unknown[] };
    expect(record.applied_observations).toHaveLength(2);
    expect(record.interval_keys).toEqual([intervalKey]);
  });

  it("derives first-request evidence from monotonic order rather than lock order", async () => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    await store.observe(TASK_ID, requestMutation({
      idempotency_key: `task_usage_observation_${"4".repeat(64)}`,
      monotonic_ms: 101,
      request_key: LATER_REQUEST,
    }));
    await store.observe(TASK_ID, responseMutation({
      idempotency_key: `task_usage_observation_${"5".repeat(64)}`,
      monotonic_ms: 145,
      request_key: LATER_REQUEST,
    }));
    const snapshot = await store.observe(TASK_ID, requestMutation({ monotonic_ms: 100 }));

    expect(snapshot.first_response_ms).toBe(45);

    const path = join(tasksRoot, TASK_ID, "resource-usage.json");
    const corrupt = JSON.parse(await readFile(path, "utf8")) as {
      first_request: Record<string, unknown>;
      snapshot: Record<string, unknown>;
    };
    corrupt.first_request = {
      epoch_id: EPOCH,
      monotonic_ms: 101,
      request_key: LATER_REQUEST,
    };
    corrupt.snapshot.first_response_ms = 44;
    await writeFile(path, `${JSON.stringify(corrupt)}\n`);

    expectStorageFailure(await captureFailure(store.load(TASK_ID)));
  });

  it("rejects symlink aliases and root replacement without exposing paths", async ({ skip }) => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    await store.observe(TASK_ID, requestMutation());
    const outside = join(tasksRoot, "outside.json");
    const linkedTask = "task_resource_usage_link";
    await writeFile(outside, "outside-secret");
    try {
      await symlink(outside, join(tasksRoot, TASK_ID, "resource-usage-link.json"));
      await mkdir(join(tasksRoot, linkedTask));
      await symlink(outside, join(tasksRoot, linkedTask, "resource-usage.json"));
    } catch (error) {
      if (process.platform === "win32" && Reflect.get(Object(error), "code") === "EPERM") {
        skip("Windows denied symlink creation with EPERM");
        return;
      }
      throw error;
    }
    expectStorageFailure(await captureFailure(store.delete(linkedTask)), outside);
    expectStorageFailure(await captureFailure(store.load(linkedTask)), outside);
    expect(await readFile(outside, "utf8")).toBe("outside-secret");

    const taskDirectory = join(tasksRoot, TASK_ID);
    await mkdir(`${tasksRoot}-replacement`);
    fsAudit.afterLstat = (path) => {
      if (path !== taskDirectory) return undefined;
      return (async () => {
        await rename(tasksRoot, `${tasksRoot}-moved`);
        await rename(`${tasksRoot}-replacement`, tasksRoot);
      })();
    };
    let failure: unknown;
    try {
      failure = await captureFailure(store.load(TASK_ID));
    } finally {
      await rename(tasksRoot, `${tasksRoot}-observed`);
      await rename(`${tasksRoot}-moved`, tasksRoot);
    }
    expectStorageFailure(failure, tasksRoot);
  });

  it("deletes only the resource snapshot and preserves sibling task files", async () => {
    const store = new FsTaskResourceUsageStore(tasksRoot);
    await store.observe(TASK_ID, requestMutation());
    const sibling = join(tasksRoot, TASK_ID, "keep.txt");
    await writeFile(sibling, "keep");

    await expect(store.delete(TASK_ID)).resolves.toBe(true);
    await expect(store.load(TASK_ID)).resolves.toBeUndefined();
    expect(await readFile(sibling, "utf8")).toBe("keep");
  });
});
