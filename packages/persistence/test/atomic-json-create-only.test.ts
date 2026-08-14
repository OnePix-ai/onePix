import { fork, type ChildProcess } from "node:child_process";
import {
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  authorityLstatCalls: 0,
  opendirCalls: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (String(args[0]).includes("authority.json")) fsAudit.authorityLstatCalls += 1;
      return await actual.lstat(...args);
    },
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      fsAudit.opendirCalls += 1;
      return await actual.opendir(...args);
    },
  };
});

import {
  readCreateOnlyAtomicJson,
  writeAtomicCanonicalJsonIfAbsent,
} from "../src/atomic-json.js";

describe("create-only atomic JSON", () => {
  let directory = "";

  beforeEach(async () => {
    fsAudit.authorityLstatCalls = 0;
    fsAudit.opendirCalls = 0;
    directory = await realpath(await mkdtemp(join(tmpdir(), "onepix-create-only-")));
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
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
  }, 10_000);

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
    for (let index = 0; index < 2_000; index += 1) {
      await writeFile(join(directory, `unrelated-${index}.json`), "unrelated", { mode: 0o600 });
    }
    fsAudit.authorityLstatCalls = 0;
    fsAudit.opendirCalls = 0;

    await expect(readCreateOnlyAtomicJson(
      directory,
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
    const workers = authorities.map(([fileName, record]) =>
      startCreateBoundaryWorker("atomic-create-boundary", directory, record, fileName)
    );
    await Promise.all(workers.map((worker) => waitForWorkerMessage(worker, "linked")));
    for (const worker of workers) worker.kill("SIGKILL");
    await Promise.all(workers.map((worker) => waitForWorkerExit(worker)));

    for (const [fileName, record] of authorities) {
      await expect(readCreateOnlyAtomicJson(
        directory,
        fileName,
        (value) => value as typeof record,
      )).resolves.toEqual(record);
      expect((await lstat(join(directory, fileName))).nlink).toBe(1);
    }
  }, 10_000);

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

function startCreateBoundaryWorker(
  mode: string,
  directory: string,
  record: unknown,
  fileName = "authority.json",
): ChildProcess {
  return fork(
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
}

async function waitForWorkerMessage(worker: ChildProcess, expected: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("worker message timeout")), 5_000);
    worker.once("error", reject);
    worker.on("message", (message: unknown) => {
      if (message !== expected) return;
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function waitForWorkerExit(worker: ChildProcess): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  await new Promise<void>((resolve) => worker.once("exit", () => resolve()));
}
