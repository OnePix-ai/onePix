import { mkdir, readFile, open } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { testRecordLeaseResolver } from "./support/configure-record-lease.js";
import * as support from "./support/configuration-cleanup-native-evidence.js";
import { acquireNativeTestPowerGuard } from "./support/native-test-power-guard.js";

const executeFile = promisify(execFile);

test.skipIf(process.platform !== "darwin")("fails a protected check when its power helper dies before close notification arrives", async () => {
  const guard = await acquireNativeTestPowerGuard();
  expect(guard.childPid).toBeTypeOf("number");
  process.kill(guard.childPid!, "SIGKILL");
  // The native close event cannot be delivered until this synchronous turn yields.
  guard.assertActive();
  await expect(guard.release()).rejects.toThrow("native_test_power_guard_lost");
});

test.skipIf(process.platform !== "darwin").each(["success", "body-error", "shutdown-error", "deadline"])(
  "native owner prevents idle sleep through shutdown and drain, then releases its assertion: %s",
  async outcome => {
    let powerPid: number | undefined;
    const stages: string[] = [];
    const assertProtected = async (stage: string) => {
      expect(powerPid, "Native owner must acquire an OS idle-sleep assertion before doing work").toBeTypeOf("number");
      const { stdout } = await executeFile("/usr/bin/pmset", ["-g", "assertions"]);
      expect(stdout).toMatch(new RegExp(`pid ${powerPid}\\(caffeinate\\)`));
      stages.push(stage);
    };
    const evidence = {
      record: async (value: Record<string, unknown>) => {
        if (value.event === "owner_power_guard") powerPid = Number(value.child_pid);
      },
      drain: async () => { await assertProtected("drain"); },
    };
    const work = support.runCleanupOwnerOperation(evidence, async signal => {
      await assertProtected("body");
      if (outcome === "body-error") throw Error("body_error");
      if (outcome === "deadline") await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }, {
      deadline_ms: outcome === "deadline" ? 100 : 30_000,
      shutdown: async () => {
        await assertProtected("shutdown");
        if (outcome === "shutdown-error") throw Error("shutdown_error");
      },
    });
    if (outcome === "success") await work;
    else await expect(work).rejects.toThrow(outcome === "deadline" ? "cleanup_owner_deadline" : `${outcome.replace("-error", "")}_error`);
    expect(stages).toEqual(["body", "shutdown", "drain"]);
    const { stdout } = await executeFile("/usr/bin/pmset", ["-g", "assertions"]);
    expect(stdout).not.toMatch(new RegExp(`pid ${powerPid}\\(caffeinate\\)`));
  },
);

test("original launch and original wait settlement persist before final aggregate", async () => {
  const path = resolve("test-results/native-evidence", `streamed-native-observer-${process.pid}-${Date.now()}`);
  await mkdir(path,{recursive:true});
  let resolveExit!: (result: { code: number; signal: null }) => void;
  const originalExit = new Promise<{ code: number; signal: null }>(resolve => { resolveExit = resolve; });
  const journal = new support.NativeEvidenceJournal(path);
  await journal.track({ argv: ["record", "--lease-root", path], cwd: process.cwd() }, { waitForExit: () => originalExit });
  const initial = (await readFile(resolve(path, "native-child-events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(initial).toMatchObject([{ event: "launch", child_index: 0, argv: ["record", "--lease-root", path] }]);
  resolveExit({ code: 1, signal: null });
  await journal.flushObserved();
  const observed = (await readFile(resolve(path, "native-child-events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(observed[1]).toMatchObject({ event: "terminal", child_index: 0, terminal: { result: { code: 1, signal: null } } });
  expect(await readFile(resolve(path, "native-children.json"), "utf8").catch(() => null)).toBeNull();
  await journal.drain();
  expect(JSON.parse(await readFile(resolve(path, "native-children.json"), "utf8"))).toMatchObject([{ terminal: { result: { code: 1, signal: null } } }]);
});


test("owner deadline aborts original operation and waits shutdown before native drain", async () => {
  const events: string[] = [];
  const evidence = { record: async (value: Record<string, unknown>) => { events.push(String(value.event)); }, drain: async () => { events.push("drain"); } };
  await expect(support.runCleanupOwnerOperation(evidence, async signal => {
    await new Promise<void>(resolve => { signal.addEventListener("abort", () => { events.push("original-aborted"); resolve(); }, { once: true }); });
    events.push("original-settled");
  }, { deadline_ms: 10, shutdown: async () => { events.push("shutdown"); } })).rejects.toThrow("cleanup_owner_deadline");
  expect(events).toContain("owner_deadline");
  expect(events.indexOf("original-settled")).toBeLessThan(events.indexOf("shutdown"));
  expect(events.indexOf("shutdown")).toBeLessThan(events.indexOf("drain"));
});


test("deadline cancels an original owned await before shutdown without an operation abort listener", async () => {
  const events: string[] = [];
  let release!: () => void;
  const originalAwait = new Promise<void>(resolve => { release = resolve; });
  const fallback = setTimeout(release, 60);
  const evidence = {
    record: async (value: Record<string, unknown>) => { events.push(String(value.event)); },
    cancelOwned: async () => { events.push("original-child-cancel"); release(); },
    drain: async () => { events.push("original-child-drain"); },
  };
  try {
    await expect(support.runCleanupOwnerOperation(evidence, async () => {
      await originalAwait;
      events.push("original-await-settled");
    }, { deadline_ms: 10, shutdown: () => { events.push("shutdown"); } })).rejects.toThrow("cleanup_owner_deadline");
    expect(events).toContain("original-child-cancel");
    expect(events.indexOf("original-child-cancel")).toBeLessThan(events.indexOf("original-await-settled"));
    expect(events.indexOf("original-await-settled")).toBeLessThan(events.indexOf("shutdown"));
  } finally {
    clearTimeout(fallback);
  }
});


test("journal cancellation uses the original child handle and consumes its original exit", async () => {
  const path = resolve("test-results/native-evidence", `cancel-original-child-${process.pid}-${Date.now()}`);
  await mkdir(path,{recursive:true});
  let resolveExit!: (result: { code: null; signal: "SIGTERM" }) => void;
  const originalExit = new Promise<{ code: null; signal: "SIGTERM" }>(resolve => { resolveExit = resolve; });
  const signals: string[] = [];
  const journal = new support.NativeEvidenceJournal(path);
  await journal.track({ argv: ["original-owned-record"], cwd: process.cwd() }, {
    waitForExit: () => originalExit,
    kill: signal => { signals.push(signal); resolveExit({ code: null, signal: "SIGTERM" }); return true; },
  });
  await journal.cancelOwned();
  await journal.drain();
  expect(signals).toEqual(["SIGTERM"]);
  const rows = JSON.parse(await readFile(resolve(path, "native-children.json"), "utf8"));
  expect(rows).toMatchObject([{ terminal: { result: { code: null, signal: "SIGTERM" } } }]);
});


test("own deadline cancels the actual installed native child and consumes its original wait", async () => {
  const path = resolve("test-results/native-evidence", `actual-original-cancel-${process.pid}-${Date.now()}`);
  const directory = resolve(path, "agent-memory");
  await mkdir(directory, { recursive: true });
  const journal = new support.NativeEvidenceJournal(path);
  const identity = Object.freeze({});
  const authority = await testRecordLeaseResolver.resolveForClient(identity);
  const originalHandle=await open(directory,"r");
  const request = {
    originalHandle,
    argv: ["record", "--lease-root", path, "--project-root", directory],
    options: { detached: false, env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  } as const;
  const child = await testRecordLeaseResolver.launchForClient(authority, identity, request);
  await journal.track({ argv: request.argv, cwd: process.cwd() }, child);
  try {
    await expect(support.runCleanupOwnerOperation(journal, async () => {
      await child.waitForExit();
    }, { deadline_ms: 10 })).rejects.toThrow("cleanup_owner_deadline");
  } finally { await child.waitForClose();await originalHandle.close(); }
  const events = (await readFile(resolve(path, "native-child-events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(events).toContainEqual(expect.objectContaining({ event: "original_child_cancel", child_index: 0, signal: "SIGTERM" }));
  const rows = JSON.parse(await readFile(resolve(path, "native-children.json"), "utf8"));
  expect(rows).toHaveLength(1);
  expect(rows[0].terminal).toMatchObject({ result: { signal: "SIGTERM" } });
});

test("owner deadline remains active while shutdown awaits the actual original producer", async () => {
  const events: string[] = [];
  const original = Promise.withResolvers<void>();
  const fallback = setTimeout(() => original.resolve(), 80);
  const evidence = {
    record: async (value: Record<string, unknown>) => { events.push(String(value.event)); },
    cancelOwned: async () => { events.push("original-cancel"); original.resolve(); },
    drain: async () => { events.push("original-drain"); },
  };
  try {
    await expect(support.runCleanupOwnerOperation(evidence, async () => "body-completed", {
      deadline_ms: 10,
      shutdown: async () => { await original.promise; events.push("original-shutdown-settled"); },
    })).rejects.toThrow("cleanup_owner_deadline");
    expect(events).toContain("original-cancel");
    expect(events.indexOf("original-shutdown-settled")).toBeLessThan(events.indexOf("original-drain"));
  } finally {
    clearTimeout(fallback);
  }
});

test("shutdown failure still drains originals and retains the original body failure", async () => {
  const bodyError = Error("original_body_failure");
  const cleanupError = Error("original_shutdown_failure");
  let drained = false;
  const evidence = { record: async () => undefined, drain: async () => { drained = true; } };
  let caught: unknown;
  try {
    await support.runCleanupOwnerOperation(evidence, async () => { throw bodyError; }, {
      deadline_ms: 1000, shutdown: async () => { throw cleanupError; },
    });
  } catch (error) { caught = error; }
  expect(drained).toBe(true);
  expect(caught).toBeInstanceOf(AggregateError);
  expect((caught as AggregateError).errors).toEqual([bodyError, cleanupError]);
});

test("routes explicit historical packet roots outside every sealed packet",async()=>{
 expect(support.nativeEvidenceRoot(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/provider-fixtures")).toBe(resolve("test-results/native-evidence"));
 expect(support.nativeEvidenceRoot()).toBe(resolve("test-results/native-evidence"));
 expect(support.nativeEvidenceRoot("test-results/custom-native")).toBe(resolve("test-results/custom-native"));
 const output=await support.installCleanupNativeEvidence("explicit-packet-routing",{evidence_root:".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/provider-fixtures"});
 expect(output.path.startsWith(resolve("test-results/native-evidence")+"/")).toBe(true);
 await output.drain();
 expect(await readFile(resolve(output.path,"native-child-events.jsonl"),"utf8")).toContain('"event":"evidence_output_binding"');
});
