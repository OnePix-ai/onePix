import {freshOutputRoot} from "../../../tests/support/invocation-output.js";
import { fork, type ChildProcess } from "node:child_process";
import {
  cp,
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  authorityLstatCalls: 0,
  opendirCalls: 0,
  beforeDirectoryLstat: undefined as undefined | ((path: string) => Promise<void>),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (String(args[0]).includes("authority.json")) fsAudit.authorityLstatCalls += 1;
      await fsAudit.beforeDirectoryLstat?.(String(args[0]));
      return await actual.lstat(...args);
    },
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      fsAudit.opendirCalls += 1;
      return await actual.opendir(...args);
    },
  };
});

import {
  DirectoryGuard,
  readCreateOnlyAtomicJson,
  writeAtomicCanonicalJsonIfAbsent,
} from "../src/atomic-json.js";

const WORKER_WATCHDOG_MS = 30_000;
const WORKER_TEST_TIMEOUT_MS = WORKER_WATCHDOG_MS * 2 + 5_000;
const activeOperations = new Set<Promise<unknown>>();
const activeWorkers = new Set<ChildProcess>();

describe("create-only atomic JSON", () => {
  let directory = "";

  beforeEach(async () => {
    fsAudit.authorityLstatCalls = 0;
    fsAudit.opendirCalls = 0;
    fsAudit.beforeDirectoryLstat = undefined;
    directory = await realpath(await mkdtemp(join(tmpdir(), "onepix-create-only-")));
  });

  afterEach(async ({task}) => {
    const fixtureDirectory = directory;
    await terminateTrackedWorkers();
    await Promise.allSettled([...activeOperations]);
    if(task.result?.state==="fail")await cp(fixtureDirectory,join(freshOutputRoot("atomic-json-create-only-failed"),fixtureDirectory.split("/").pop()!),{recursive:true});
    await rm(fixtureDirectory, { force: true, recursive: true });
  });

  it("linearizes concurrent writers without replacing the winner", async () => {
    const outcomes = await Promise.all([
      writeAtomicCanonicalJsonIfAbsent(directory, "authority.json", { winner: "first" }),
      writeAtomicCanonicalJsonIfAbsent(directory, "authority.json", { winner: "second" }),
    ]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual(["created", "exists"]);
    const record = await readCreateOnlyAtomicJson(
      directory,
      "authority.json",
      (value) => value as { readonly winner: string },
    );
    expect(["first", "second"]).toContain(record?.winner);
    expect(await readFile(join(directory, "authority.json"), "utf8"))
      .toBe(`${JSON.stringify(record)}\n`);
  });

  it.each(["missing", "existing"] as const)("reads %s authority while an unrelated publication changes directory entries", async (state) => {
    const records = join(directory, "records");
    await mkdir(records, { mode: 0o700 });
    const record = { authority: "original" };
    if (state === "existing") await writeAtomicCanonicalJsonIfAbsent(records, "authority.json", record);
    const before = await lstat(records);
    const race = interleaveDirectoryRead(records, () => mkdir(join(records, "unrelated-publication"), { mode: 0o700 }));
    try {
      await expect(readCreateOnlyAtomicJson(records, "authority.json", value => value)).resolves.toEqual(state === "existing" ? record : undefined);
      expect(race.didRun()).toBe(true);
      const after = await lstat(records);
      expect({ dev: after.dev, ino: after.ino }).toEqual({ dev: before.dev, ino: before.ino });
      if (state === "existing") expect(await readFile(join(records, "authority.json"), "utf8")).toBe(`${JSON.stringify(record)}\n`);
      else await expect(lstat(join(records, "authority.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { race.restore(); }
  });

  it("rejects a replaced parent at the same directory read boundary", async () => {
    const records = join(directory, "records"), preserved = join(directory, "preserved-records");
    await mkdir(records, { mode: 0o700 });
    const record = { authority: "original" };
    await writeAtomicCanonicalJsonIfAbsent(records, "authority.json", record);
    const race = interleaveDirectoryRead(records, async () => {
      await rename(records, preserved);
      await mkdir(records, { mode: 0o700 });
      await writeFile(join(records, "authority.json"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    });
    try {
      await expect(readCreateOnlyAtomicJson(records, "authority.json", value => value)).rejects.toMatchObject({ code: "STORAGE_FAILED" });
      expect(race.didRun()).toBe(true);
      expect(await readFile(join(preserved, "authority.json"), "utf8")).toBe(`${JSON.stringify(record)}\n`);
    } finally { race.restore(); }
  });

  it.each([
    "atomic-create-boundary-before-sync",
    "atomic-create-boundary",
  ])("recovers the authoritative link after process death at %s", async (mode) => {
    const record = { authority: "prepared", schema_version: 1 };
    const worker = startCreateBoundaryWorker(mode, directory, record);
    await waitForWorkerMessage(worker, "linked");
    worker.kill("SIGKILL");
    await waitForWorkerExit(worker);

    await expect(readCreateOnlyAtomicJson(
      directory,
      "authority.json",
      (value) => value as typeof record,
    )).resolves.toEqual(record);
    expect((await lstat(join(directory, "authority.json"))).nlink).toBe(1);
    expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }, WORKER_TEST_TIMEOUT_MS);

  it("never adopts an orphan temporary file as authority", async () => {
    const temporary = join(
      directory,
      ".authority.json.create-00.tmp",
    );
    await writeFile(temporary, '{"authority":"foreign"}\n', { mode: 0o600 });

    await expect(readCreateOnlyAtomicJson(
      directory,
      "authority.json",
      (value) => value,
    )).resolves.toBeUndefined();
    await expect(lstat(join(directory, "authority.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(temporary, "utf8")).resolves.toBe('{"authority":"foreign"}\n');
  });

  it("recovers one exact link without deleting a foreign occupied slot", async () => {
    const target = join(directory, "authority.json");
    const exact = join(directory, ".authority.json.create-00.tmp");
    const foreign = join(directory, ".authority.json.create-01.tmp");
    await writeFile(target, '{"authority":"prepared"}\n', { mode: 0o600 });
    await link(target, exact);
    await writeFile(foreign, "foreign", { mode: 0o600 });

    await expect(readCreateOnlyAtomicJson(
      directory,
      "authority.json",
      (value) => value as { readonly authority: string },
    )).resolves.toEqual({ authority: "prepared" });
    expect((await lstat(target)).nlink).toBe(1);
    await expect(lstat(exact)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(foreign, "utf8")).resolves.toBe("foreign");
  });

  it("uses a fixed probe bound independent of unrelated directory entries", async () => {
    const fixtureDirectory = directory;
    await trackOperation((async () => {
      for (let index = 0; index < 128; index += 1) {
        await writeFile(
          join(fixtureDirectory, `unrelated-${index}.json`),
          "unrelated",
          { mode: 0o600 },
        );
      }
    })());
    fsAudit.authorityLstatCalls = 0;
    fsAudit.opendirCalls = 0;

    await expect(readCreateOnlyAtomicJson(
      fixtureDirectory,
      "authority.json",
      (value) => value,
    )).resolves.toBeUndefined();

    expect(fsAudit.opendirCalls).toBe(0);
    expect(fsAudit.authorityLstatCalls).toBe(34);
  });

  it("recovers simultaneous crash-boundary creates in separate authority namespaces", async () => {
    const authorities = [
      ["project-output-intent.committed.json", { state: "committed" }],
      ["project-output-intent.retained.json", { state: "retained" }],
    ] as const;
    const workers = authorities.map(([fileName, record]) => {
      const worker = startCreateBoundaryWorker("atomic-create-boundary", directory, record, fileName);
      return { linked: waitForWorkerMessage(worker, "linked"), worker };
    });
    await Promise.all(workers.map(({ linked }) => linked));
    for (const { worker } of workers) worker.kill("SIGKILL");
    await Promise.all(workers.map(({ worker }) => waitForWorkerExit(worker)));

    for (const [fileName, record] of authorities) {
      await expect(readCreateOnlyAtomicJson(
        directory,
        fileName,
        (value) => value as typeof record,
      )).resolves.toEqual(record);
      expect((await lstat(join(directory, fileName))).nlink).toBe(1);
    }
  }, WORKER_TEST_TIMEOUT_MS);

  it("bounds orphan slots and fails closed when all slots are occupied", async () => {
    for (let slot = 0; slot < 31; slot += 1) {
      await writeFile(
        join(directory, `.authority.json.create-${slot.toString().padStart(2, "0")}.tmp`),
        "orphan",
        { mode: 0o600 },
      );
    }
    await expect(writeAtomicCanonicalJsonIfAbsent(
      directory,
      "authority.json",
      { winner: "last-slot" },
    )).resolves.toMatchObject({ status: "created" });

    const full = join(directory, "full");
    await mkdir(full, { mode: 0o700 });
    for (let slot = 0; slot < 32; slot += 1) {
      await writeFile(
        join(full, `.authority.json.create-${slot.toString().padStart(2, "0")}.tmp`),
        "orphan",
        { mode: 0o600 },
      );
    }
    await expect(writeAtomicCanonicalJsonIfAbsent(
      full,
      "authority.json",
      { winner: "none" },
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(lstat(join(full, "authority.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed for a multiply-linked canonical recovery name", async () => {
    const target = join(directory, "authority.json");
    await writeFile(target, '{"authority":"prepared"}\n', { mode: 0o600 });
    await link(target, join(directory, ".authority.json.create-00.tmp"));
    await link(target, join(directory, ".authority.json.create-01.tmp"));

    await expect(readCreateOnlyAtomicJson(
      directory,
      "authority.json",
      (value) => value,
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("ignores noncanonical private-looking entries as nonauthority", async () => {
    const malformed = join(directory, "malformed");
    await mkdir(malformed, { mode: 0o700 });
    await writeFile(
      join(malformed, ".authority.json.create-32.tmp"),
      "foreign",
      { mode: 0o600 },
    );
    await expect(readCreateOnlyAtomicJson(
      malformed,
      "authority.json",
      (value) => value,
    )).resolves.toBeUndefined();
    await expect(readFile(
      join(malformed, ".authority.json.create-32.tmp"),
      "utf8",
    )).resolves.toBe("foreign");
  });
});

/** Interleave a real entry mutation between the held directory's fstat and pathname lstat. */
function interleaveDirectoryRead(directory: string, mutate: () => Promise<unknown>) {
  const seen = new Set<DirectoryGuard>(), original = DirectoryGuard.prototype.assertStable;
  let armed = false, ran = false;
  const spy = vi.spyOn(DirectoryGuard.prototype, "assertStable").mockImplementation(function (this: DirectoryGuard, allowEntryChurn = false) {
    seen.add(this);
    // Create-only reads first recover any exact publication link, then open their bounded read.
    if (seen.size === 2 && !armed) {
      armed = true;
      fsAudit.beforeDirectoryLstat = async path => {
        if (path !== directory) return;
        fsAudit.beforeDirectoryLstat = undefined;
        ran = true;
        await mutate();
      };
    }
    return original.call(this, allowEntryChurn);
  });
  return { didRun: () => ran, restore: () => { fsAudit.beforeDirectoryLstat = undefined; spy.mockRestore(); } };
}

function startCreateBoundaryWorker(
  mode: string,
  directory: string,
  record: unknown,
  fileName = "authority.json",
): ChildProcess {
  const worker = fork(
    new URL("./fixtures/project-output-intent-worker.ts", import.meta.url),
    [mode, directory, JSON.stringify(record), fileName],
    {
      execArgv: [
        "--import",
        join(process.cwd(), "scripts/register-typescript-relative-loader.mjs"),
      ],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    },
  );
  activeWorkers.add(worker);
  worker.once("exit", () => activeWorkers.delete(worker));
  return worker;
}

async function waitForWorkerMessage(worker: ChildProcess, expected: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // The relative TypeScript loader can take several seconds when the full
    // persistence/desktop gate is cold; the event remains the ready condition.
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

function trackOperation<T>(operation: Promise<T>): Promise<T> {
  activeOperations.add(operation);
  void operation.then(
    () => activeOperations.delete(operation),
    () => activeOperations.delete(operation),
  );
  return operation;
}

async function terminateTrackedWorkers(): Promise<void> {
  const workers = [...activeWorkers];
  for (const worker of workers) {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
  }
  await Promise.all(workers.map((worker) => waitForWorkerExit(worker)));
}
