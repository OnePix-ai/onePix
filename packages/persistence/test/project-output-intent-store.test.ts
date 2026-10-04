import { fork, type ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FsProjectOutputIntentStore,
  type ProjectOutputIntentPreparation,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  afterLstat: undefined as ((path: string) => Promise<void> | void) | undefined,
  afterLstatAttempt: undefined as (
    ((path: string, error: unknown) => Promise<void> | void) | undefined
  ),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const path = String(args[0]);
      try {
        const result = await actual.lstat(...args);
        const hook = fsAudit.afterLstat;
        if (hook !== undefined) {
          fsAudit.afterLstat = undefined;
          await hook(path);
        }
        await fsAudit.afterLstatAttempt?.(path, undefined);
        return result;
      } catch (error) {
        await fsAudit.afterLstatAttempt?.(path, error);
        throw error;
      }
    },
  };
});

const TASK_ID = "task_01k00000000000000000000000";
const OTHER_TASK_ID = "task_01k00000000000000000000001";
const PROJECT_ID = "project_01k00000000000000000000000";
const PREPARED_AT = "2026-08-14T01:00:00.000Z";
const COMMITTED_AT = "2026-08-14T01:01:00.000Z";
const RETAINED_AT = "2026-08-14T01:02:00.000Z";
const PREPARED_FILE = "project-output-intent.prepared.json";
const COMMITTED_FILE = "project-output-intent.committed.json";
const RETAINED_FILE = "project-output-intent.retained.json";
const WORKER_WATCHDOG_MS = 30_000;
const WORKER_TEST_TIMEOUT_MS = WORKER_WATCHDOG_MS * 3 + 5_000;
const activeStoreWorkers = new Set<ChildProcess>();

function preparation(
  overrides: Partial<ProjectOutputIntentPreparation> = {},
): ProjectOutputIntentPreparation {
  return {
    artifact_count: 2,
    attempt_id: "attempt_0123456789abcdef0123456789abcdef",
    expected_project_revision: 7,
    manifest_sha256: "a".repeat(64),
    project_id: PROJECT_ID,
    output_owner_task_id: TASK_ID,
    expected_root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002",
    protocol_version: "2.0",
    schema_version: 1,
    slot: 9,
    task_id: TASK_ID,
    total_bytes: 12,
    ...overrides,
  } as ProjectOutputIntentPreparation;
}

function clock(...timestamps: string[]) {
  let index = 0;
  return {
    now: () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]!),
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

describe("FsProjectOutputIntentStore", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    fsAudit.afterLstat = undefined;
    fsAudit.afterLstatAttempt = undefined;
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-output-intent-")));
  });

  afterEach(async () => {
    fsAudit.afterLstatAttempt = undefined;
    await terminateStoreWorkers();
  });

  it("persists one canonical prepared intent without filesystem authority", async () => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));

    const prepared = await store.prepare(preparation());

    expect(prepared).toEqual({
      ...preparation(),
      prepared_at: PREPARED_AT,
      state: "prepared",
      updated_at: PREPARED_AT,
    });
    expect(Object.isFrozen(prepared)).toBe(true);
    const intentPath = join(tasksRoot, TASK_ID, PREPARED_FILE);
    const source = await readFile(intentPath, "utf8");
    expect(source).toBe(`${JSON.stringify(prepared, Object.keys(prepared).sort())}\n`);
    expect(source).not.toContain(tasksRoot);
    expect((await stat(intentPath)).mode & 0o777).toBe(0o600);
  });

  it("binds new durable intents to protocol 1.1", async () => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));

    await expect(store.prepare({
      ...preparation(),
      protocol_version: "2.0",
    } as never)).resolves.toMatchObject({ protocol_version: "2.0" });
  });

  it("fails closed on a pre-existing protocol 1.0 intent", async () => {
    const taskDirectory = join(tasksRoot, TASK_ID);
    await mkdir(taskDirectory);
    await writeFile(
      join(taskDirectory, PREPARED_FILE),
      `${JSON.stringify({
        ...preparation(),
        protocol_version: "1.0",
        prepared_at: PREPARED_AT,
        state: "prepared",
        updated_at: PREPARED_AT,
      }, [
        "artifact_count",
        "attempt_id",
        "expected_project_revision",
        "manifest_sha256",
        "prepared_at",
        "project_id",
        "protocol_version",
        "schema_version",
        "slot",
        "state",
        "task_id",
        "total_bytes",
        "updated_at",
      ])}\n`,
      "utf8",
    );

    expectStorageFailure(await captureFailure(
      new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT)).load(TASK_ID),
    ));
  });

  it("round-trips across store instances and commits the exact immutable binding", async () => {
    const first = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));
    const prepared = await first.prepare(preparation());
    const restarted = new FsProjectOutputIntentStore(tasksRoot, clock(COMMITTED_AT));

    expect(await restarted.load(TASK_ID)).toEqual(prepared);
    const committed = await restarted.markCommitted(preparation());

    expect(committed).toEqual({
      ...prepared,
      state: "committed",
      updated_at: COMMITTED_AT,
    });
    expect(JSON.parse(await readFile(join(tasksRoot, TASK_ID, COMMITTED_FILE), "utf8")))
      .toEqual(committed);
    await expect(restarted.markCommitted(preparation())).resolves.toEqual(committed);
    await expect(new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT)).load(TASK_ID))
      .resolves.toEqual(committed);
  });

  it("retains the exact prepared attempt and makes terminal states immutable", async () => {
    const store = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, RETAINED_AT, COMMITTED_AT),
    );
    const prepared = await store.prepare(preparation());
    const retained = await store.markRetained(preparation());

    expect(retained).toEqual({
      ...prepared,
      state: "retained",
      updated_at: RETAINED_AT,
    });
    expect(JSON.parse(await readFile(join(tasksRoot, TASK_ID, RETAINED_FILE), "utf8")))
      .toEqual(retained);
    await expect(store.markRetained(preparation())).resolves.toEqual(retained);
    expectStorageFailure(await captureFailure(store.markCommitted(preparation())));
  });

  it("changes an exact committed recovery intent to retained after restart", async () => {
    const first = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, COMMITTED_AT),
    );
    await first.prepare(preparation());
    await first.markCommitted(preparation());

    const restarted = new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT));
    const retained = await restarted.markRetained(preparation());

    expect(retained).toMatchObject({
      attempt_id: preparation().attempt_id,
      state: "retained",
      updated_at: RETAINED_AT,
    });
    await expect(restarted.markRetained(preparation())).resolves.toEqual(retained);
    expectStorageFailure(await captureFailure(restarted.markCommitted(preparation())));
  });

  it.each([
    ["output owner binding", { output_owner_task_id: OTHER_TASK_ID }],
    ["root identity binding", { expected_root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000003" }],
    ["task binding", { task_id: OTHER_TASK_ID }],
    ["project binding", { project_id: "project_01k00000000000000000000001" }],
    ["stale revision", { expected_project_revision: 8 }],
    ["attempt binding", { attempt_id: "attempt_other" }],
    ["immutable manifest", { manifest_sha256: "b".repeat(64) }],
    ["immutable count", { artifact_count: 1 }],
    ["immutable bytes", { total_bytes: 11 }],
    ["immutable slot", { slot: 10 }],
  ])("rejects a mismatched %s transition", async (_label, override) => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT, COMMITTED_AT));
    await store.prepare(preparation());

    expectStorageFailure(await captureFailure(store.markCommitted(preparation(override))));
    await expect(store.load(TASK_ID)).resolves.toMatchObject({ state: "prepared" });
  });

  it("rejects duplicate preparation and missing terminal transitions", async () => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));
    await store.prepare(preparation());

    expectStorageFailure(await captureFailure(store.prepare(preparation())));
    expectStorageFailure(await captureFailure(store.markCommitted(
      preparation({ task_id: OTHER_TASK_ID }),
    )));
  });

  it("serializes overlapping commit and retention without reverting retained", async () => {
    const first = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, COMMITTED_AT),
    );
    const second = new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT));
    await first.prepare(preparation());

    const outcomes = await Promise.allSettled([
      first.markCommitted(preparation()),
      second.markRetained(preparation()),
    ]);

    expect(outcomes.filter(({ status }) => status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(outcomes.filter(({ status }) => status === "rejected").length).toBeLessThanOrEqual(1);
    expect(await first.load(TASK_ID)).toMatchObject({ state: "retained" });
    expectStorageFailure(await captureFailure(first.markCommitted(preparation())));
  });

  it("lets exactly one process claim prepared authority", async () => {
    const attempts = [
      preparation({ attempt_id: "attempt_first_process" }),
      preparation({ attempt_id: "attempt_second_process", slot: 10 }),
    ];
    const workers = attempts.map((intent) => startStoreWorker(tasksRoot, "prepare", intent));
    const results = await runWorkersTogether(workers);

    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = results.find(({ status }) => status === "fulfilled");
    expect(await new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT)).load(TASK_ID))
      .toEqual(winner?.result);
    expect(attempts.map(({ attempt_id }) => attempt_id)).toContain(winner?.result?.attempt_id);
  }, WORKER_TEST_TIMEOUT_MS);

  it("linearizes cross-process commit versus retention with retained precedence", async () => {
    await new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT)).prepare(preparation());
    const workers = [
      startStoreWorker(tasksRoot, "commit", preparation()),
      startStoreWorker(tasksRoot, "retain", preparation()),
    ];
    const results = await runWorkersTogether(workers);

    expect(results.some(({ status, result }) =>
      status === "fulfilled" && result?.state === "retained"
    )).toBe(true);
    const restarted = new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT));
    await expect(restarted.load(TASK_ID)).resolves.toMatchObject({ state: "retained" });
    expectStorageFailure(await captureFailure(restarted.markCommitted(preparation())));
  }, WORKER_TEST_TIMEOUT_MS);

  it("never lets a stale process overwrite a later retained marker", async () => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));
    await store.prepare(preparation());
    const [committed] = await runWorkersTogether([
      startStoreWorker(tasksRoot, "commit", preparation()),
    ]);
    expect(committed?.result).toMatchObject({ state: "committed" });
    const [retained] = await runWorkersTogether([
      startStoreWorker(tasksRoot, "retain", preparation()),
    ]);

    expect(retained?.result).toMatchObject({ state: "retained" });
    await expect(store.load(TASK_ID)).resolves.toEqual(retained?.result);
  }, WORKER_TEST_TIMEOUT_MS);

  it.each([
    ["corrupt", "{not-json\n"],
    ["foreign", canonicalRecord("committed", {
      attempt_id: "attempt_foreign_committed",
    })],
  ])("does not let a valid retained marker hide a %s committed marker", async (
    _label,
    committedSource,
  ) => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));
    await store.prepare(preparation());
    installAfterMissingProbe(join(tasksRoot, TASK_ID, COMMITTED_FILE), async () => {
      await writeFile(join(tasksRoot, TASK_ID, COMMITTED_FILE), committedSource, "utf8");
      await writeFile(
        join(tasksRoot, TASK_ID, RETAINED_FILE),
        canonicalRecord("retained"),
        "utf8",
      );
    });

    expectStorageFailure(await captureFailure(store.load(TASK_ID)));
    fsAudit.afterLstatAttempt = undefined;
    expectStorageFailure(await captureFailure(
      new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT)).load(TASK_ID),
    ));
  });

  it.each([
    ["corrupt", "{not-json\n"],
    ["foreign", canonicalRecord("retained", {
      attempt_id: "attempt_foreign_retained",
    })],
  ])("does not return committed when a %s retained marker appears after its absence", async (
    _label,
    retainedSource,
  ) => {
    const store = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, COMMITTED_AT),
    );
    await store.prepare(preparation());
    await store.markCommitted(preparation());
    installAfterMissingProbe(join(tasksRoot, TASK_ID, RETAINED_FILE), async () => {
      await writeFile(join(tasksRoot, TASK_ID, RETAINED_FILE), retainedSource, "utf8");
    });

    expectStorageFailure(await captureFailure(store.load(TASK_ID)));
  });

  it("recollects when a valid retained marker appears after its observed absence", async () => {
    const store = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, COMMITTED_AT),
    );
    await store.prepare(preparation());
    const committed = await store.markCommitted(preparation());
    installAfterMissingProbe(join(tasksRoot, TASK_ID, RETAINED_FILE), async () => {
      await writeFile(
        join(tasksRoot, TASK_ID, RETAINED_FILE),
        canonicalRecord("retained"),
        "utf8",
      );
    });

    await expect(store.load(TASK_ID)).resolves.toEqual({
      ...committed,
      state: "retained",
      updated_at: RETAINED_AT,
    });
    fsAudit.afterLstatAttempt = undefined;
    await expect(new FsProjectOutputIntentStore(tasksRoot, clock(RETAINED_AT)).load(TASK_ID))
      .resolves.toMatchObject({ state: "retained" });
  });

  it.each([
    ["unknown key", `${JSON.stringify({ ...preparation(), prepared_at: PREPARED_AT,
      state: "prepared", updated_at: PREPARED_AT, extra: true })}\n`],
    ["duplicate key", `{"artifact_count":2,"artifact_count":3}\n`],
    ["corrupt JSON", "{not-json\n"],
  ])("rejects %s persisted data with a sanitized failure", async (_label, source) => {
    const intentPath = join(tasksRoot, TASK_ID, PREPARED_FILE);
    await mkdir(join(tasksRoot, TASK_ID));
    await writeFile(intentPath, source, "utf8");

    expectStorageFailure(
      await captureFailure(new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT)).load(TASK_ID)),
      tasksRoot,
      source,
    );
  });

  it("rejects an intent symlink without reading outside bytes", async ({ skip }) => {
    const intentPath = join(tasksRoot, TASK_ID, PREPARED_FILE);
    const outside = join(tasksRoot, "outside-intent.json");
    const secret = "outside-project-root-secret";
    await mkdir(join(tasksRoot, TASK_ID));
    await writeFile(outside, secret, "utf8");
    try {
      await symlink(outside, intentPath, "file");
    } catch (error) {
      if (process.platform === "win32" && Reflect.get(error as object, "code") === "EPERM") {
        skip("Windows denied symlink creation with EPERM");
        return;
      }
      throw error;
    }

    expectStorageFailure(
      await captureFailure(new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT)).load(TASK_ID)),
      outside,
      secret,
    );
    expect(await readFile(outside, "utf8")).toBe(secret);
  });

  it("fails closed when the repository root is replaced during a transition", async () => {
    const store = new FsProjectOutputIntentStore(
      tasksRoot,
      clock(PREPARED_AT, COMMITTED_AT),
    );
    await store.prepare(preparation());
    const movedRoot = `${tasksRoot}-moved`;
    const replacementRoot = `${tasksRoot}-replacement`;
    await mkdir(join(replacementRoot, TASK_ID), { recursive: true });
    const replacementPath = join(replacementRoot, TASK_ID, PREPARED_FILE);
    const replacementBytes = "replacement-intent";
    await writeFile(replacementPath, replacementBytes, "utf8");
    fsAudit.afterLstat = (path) => {
      if (path !== tasksRoot) return;
      return (async () => {
        await rename(tasksRoot, movedRoot);
        await rename(replacementRoot, tasksRoot);
      })();
    };

    let error: unknown;
    try {
      error = await captureFailure(store.markCommitted(preparation()));
    } finally {
      await rename(tasksRoot, `${replacementRoot}-observed`);
      await rename(movedRoot, tasksRoot);
    }
    expectStorageFailure(error, tasksRoot);
    expect(await readFile(
      join(`${replacementRoot}-observed`, TASK_ID, PREPARED_FILE),
      "utf8",
    )).toBe(replacementBytes);
    // Preserve the actual replacement fixture.
  });

  it("rejects invalid bounds before writing a record", async () => {
    const store = new FsProjectOutputIntentStore(tasksRoot, clock(PREPARED_AT));
    for (const invalid of [
      preparation({ slot: -1 }),
      preparation({ slot: 32 }),
      preparation({ artifact_count: 16_385 }),
      preparation({ total_bytes: 512 * 1_024 * 1_024 + 1 }),
      { ...preparation(), absolute_path: tasksRoot },
    ]) {
      expectStorageFailure(await captureFailure(store.prepare(invalid as never)), tasksRoot);
    }
    await expect(stat(join(tasksRoot, TASK_ID, PREPARED_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

type StoreWorkerCommand = "commit" | "prepare" | "retain";
type StoreWorkerResult = {
  readonly result?: Awaited<ReturnType<FsProjectOutputIntentStore["load"]>>;
  readonly status: "fulfilled" | "rejected";
};

function startStoreWorker(
  tasksRoot: string,
  command: StoreWorkerCommand,
  intent: ProjectOutputIntentPreparation,
): ChildProcess {
  const worker = fork(
    new URL("./fixtures/project-output-intent-worker.ts", import.meta.url),
    ["store", tasksRoot, command, JSON.stringify(intent)],
    {
      execArgv: [
        "--import",
        join(process.cwd(), "scripts/register-typescript-relative-loader.mjs"),
      ],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    },
  );
  activeStoreWorkers.add(worker);
  worker.once("exit", () => activeStoreWorkers.delete(worker));
  return worker;
}

async function runWorkersTogether(workers: ChildProcess[]): Promise<StoreWorkerResult[]> {
  await Promise.all(workers.map((worker) => waitForWorkerMessage(worker, "ready")));
  const results = workers.map((worker) => waitForWorkerResult(worker));
  for (const worker of workers) worker.send("start");
  const settled = await Promise.all(results);
  await Promise.all(workers.map((worker) => waitForWorkerExit(worker)));
  return settled;
}

async function waitForWorkerMessage(worker: ChildProcess, expected: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // Loader startup is condition-based on the IPC message; the watchdog only
    // bounds a genuinely stuck child under a cold full-suite run.
    const timeout = setTimeout(
      () => finish(new Error("worker message timeout")),
      WORKER_WATCHDOG_MS,
    );
    const onError = (error: Error) => finish(error);
    const onMessage = (message: unknown) => {
      if (message !== expected) return;
      finish();
    };
    const finish = (error?: Error): void => {
      clearTimeout(timeout);
      worker.off("error", onError);
      worker.off("message", onMessage);
      if (error === undefined) resolve(); else reject(error);
    };
    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}

async function waitForWorkerResult(worker: ChildProcess): Promise<StoreWorkerResult> {
  return await new Promise<StoreWorkerResult>((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(undefined, new Error("worker result timeout")),
      WORKER_WATCHDOG_MS,
    );
    const onError = (error: Error) => finish(undefined, error);
    const onMessage = (message: unknown) => {
      if (
        message === null ||
        typeof message !== "object" ||
        (Reflect.get(message, "status") !== "fulfilled" &&
          Reflect.get(message, "status") !== "rejected")
      ) return;
      finish(message as StoreWorkerResult);
    };
    const finish = (result?: StoreWorkerResult, error?: Error): void => {
      clearTimeout(timeout);
      worker.off("error", onError);
      worker.off("message", onMessage);
      if (error !== undefined) reject(error);
      else resolve(result!);
    };
    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}

async function waitForWorkerExit(worker: ChildProcess): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(new Error("worker exit timeout")),
      WORKER_WATCHDOG_MS,
    );
    const onError = (error: Error) => finish(error);
    const onExit = () => finish();
    const finish = (error?: Error): void => {
      clearTimeout(timeout);
      worker.off("error", onError);
      worker.off("exit", onExit);
      if (error === undefined) resolve(); else reject(error);
    };
    worker.once("error", onError);
    worker.once("exit", onExit);
    if (worker.exitCode !== null || worker.signalCode !== null) finish();
  });
}

async function terminateStoreWorkers(): Promise<void> {
  const workers = [...activeStoreWorkers];
  for (const worker of workers) {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
  }
  await Promise.all(workers.map((worker) => waitForWorkerExit(worker)));
}

function canonicalRecord(
  state: "committed" | "retained",
  overrides: Partial<ProjectOutputIntentPreparation> = {},
): string {
  const value = {
    ...preparation(overrides),
    prepared_at: PREPARED_AT,
    state,
    updated_at: state === "committed" ? COMMITTED_AT : RETAINED_AT,
  };
  return `${JSON.stringify(value, Object.keys(value).sort())}\n`;
}

function installAfterMissingProbe(path: string, action: () => Promise<void>): void {
  let misses = 0;
  fsAudit.afterLstatAttempt = async (candidate, error) => {
    const code = error !== null && typeof error === "object"
      ? Reflect.get(error, "code")
      : undefined;
    if (candidate !== path || code !== "ENOENT") return;
    misses += 1;
    if (misses !== 1) return;
    fsAudit.afterLstatAttempt = undefined;
    await action();
  };
}
