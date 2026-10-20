import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const namespaceReadBoundary = vi.hoisted(() => ({
  beforeDirectoryLstat: undefined as undefined | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: async (...args: Parameters<typeof actual.lstat>) => {
    await namespaceReadBoundary.beforeDirectoryLstat?.(String(args[0]));
    return actual.lstat(...args);
  } };
});
import { z } from "zod";
import { systemResourceBindingSchema, unwrapResource, type SystemResourceAvailability } from "@onepix/application";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { testRecordLeasePort } from "../../../tests/support/configure-record-lease.js";
import * as atomic from "../src/atomic-json.js";
import { configureAgentRecordLeasePort } from "../src/agent-record-lease.js";
import {
  agentRecordNamespaceReference, getExistingAgentRecordNamespaceReference, canonicalAgentJson, listAgentRecords, readAgentRecord, recordFileName,
  withAgentRecordLease, writeAgentRecord,
} from "../src/agent-record-file.js";
import { FileSystemResourceAvailabilityStore } from "../src/system-resource-availability-store.js";
import { FileSystemStylePreparationStore } from "../src/system-style-preparation-store.js";
import { FileStyleRenderAttemptStore } from "../src/style-render-attempt-store.js";
import { FileCompositionExecutionStore } from "../src/composition-execution-store.js";
import { FilePipelineRunCompositionStore } from "../src/pipeline-run-composition-store.js";
import { FilePipelineSourceStore } from "../src/pipeline-source-store.js";
import { FilePipelineTerminalStore } from "../src/pipeline-terminal-store.js";

const namespace = "creation-journals-v2";
const recordSchema = z.object({ id: z.literal("owner"), value: z.string() }).strict();
const read = (root: string, ns = namespace, expected?: atomic.DirectoryIdentityToken) =>
  readAgentRecord(root, ns, "owner", value => recordSchema.parse(value), value => value.id, expected);
const seed = (root: string, ns = namespace) =>
  writeAgentRecord(root, ns, "owner", { id: "owner", value: "original" });
const list = (root: string, expected?: atomic.DirectoryIdentityToken) => listAgentRecords(root, namespace, value => recordSchema.parse(value), value => value.id, expected);
const originalPath = (root: string) => join(root, namespace, recordFileName("owner"));
async function root() {
  // Keep original fixtures for failed-run inspection; no cleanup worker or new timer.
  return realpath(await mkdtemp(join(tmpdir(), "onepix-namespace-scope-")));
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function interleaveNamespaceEntry(directory: string, mutate: () => Promise<void>) {
  const original = atomic.DirectoryGuard.prototype.assertStable;
  let armed = false, mutated = false;
  const observer = vi.spyOn(atomic.DirectoryGuard.prototype, "assertStable").mockImplementation(function (this: atomic.DirectoryGuard, allowEntryChurn = false) {
    if (!armed && this.identityToken().realPath === directory) {
      armed = true;
      // Keep the real fstat snapshot, then mutate before the pathname lstat.
      namespaceReadBoundary.beforeDirectoryLstat = async target => {
        if (target !== directory) return;
        namespaceReadBoundary.beforeDirectoryLstat = undefined;
        await mutate();
        mutated = true;
      };
    }
    return original.call(this, allowEntryChurn);
  });
  return { didRun: () => mutated, restore: () => { namespaceReadBoundary.beforeDirectoryLstat = undefined; observer.mockRestore(); } };
}
function observeEnsures() {
  const original = atomic.ensureTasksRoot;
  const calls: { path: string; elapsed_ms: number; outcome: "ok" | "error" }[] = [];
  const spy = vi.spyOn(atomic, "ensureTasksRoot").mockImplementation(async path => {
    const began = performance.now();
    let outcome: "ok" | "error" = "error";
    try {
      const result = await original(path); // Real mkdir, guards, parent fsync and close.
      outcome = "ok";
      return result;
    } finally { calls.push({ path, elapsed_ms: performance.now() - began, outcome }); }
  });
  return { calls, restore: () => spy.mockRestore() };
}
afterEach(() => {
  namespaceReadBoundary.beforeDirectoryLstat = undefined;
  vi.restoreAllMocks();
  configureAgentRecordLeasePort(testRecordLeasePort);
});

const availabilityBinding = systemResourceBindingSchema.parse({
  ref: { kind: "style", id: "onepix-neutral", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) },
  policy_key: "b".repeat(64),
});
const renderBudget = styleRenderBudgetSchema.parse({
  schema_version: 1, id: "style_render_budget_read", task_id: `task_${"s".repeat(26)}`, scope: { kind: "global" },
  parent: { kind: "representative", id: "resource_operation_read", digest: "a".repeat(64) },
  policy_version: 1, created_at: "2026-09-08T00:00:00Z", max_attempts: 2, max_bytes: 1000, max_duration_ms: 2000,
});
const ownerReads: readonly {
  label: string; namespace: string; key: string; missingError?: RegExp;
  read: (path: string) => Promise<unknown>;
}[] = [
  { label: "system availability", namespace: "system-resource-availability-v1", key: createHash("sha256").update(canonicalAgentJson(availabilityBinding)).digest("hex"), read: async path => {
    return unwrapResource(await new FileSystemResourceAvailabilityStore(path).get(availabilityBinding));
  } },
  { label: "system style", namespace: "system-style-preparations-v1", key: "owner", read: path => new FileSystemStylePreparationStore(path).get("owner") },
  { label: "style budget", namespace: "style-render-attempts-v1", key: renderBudget.id, missingError: /admission/iu, read: path => new FileStyleRenderAttemptStore(path).lookup(renderBudget, "plane", "b".repeat(64)) },
  { label: "composition execution", namespace: "composition-executions-v1", key: "execution:execution1", read: path => new FileCompositionExecutionStore(path).lookup({ execution_id: "execution1", owner: { kind: "representative", admission_id: "owner1" } }) },
  { label: "composition owner", namespace: "pipeline-run-compositions-v1", key: "owner", read: path => new FilePipelineRunCompositionStore(path).get("owner") },
  { label: "production child", namespace: "pipeline-run-compositions-v1", key: "production:owner", read: path => new FilePipelineRunCompositionStore(path).getProduction("owner") },
  { label: "source owner", namespace: "pipeline-source-materializations-v1", key: "owner", read: path => new FilePipelineSourceStore(path).get("owner") },
  { label: "terminal owner", namespace: "pipeline-terminal-captures-v1", key: "owner", read: path => new FilePipelineTerminalStore(path).get("owner") },
];

it.each(["admit", "lookup"] as const)("discovers an existing style budget during legitimate directory entry churn for %s", async operation => {
  const path = await root(), directory = join(path, "style-render-attempts-v1");
  const store = new FileStyleRenderAttemptStore(path);
  await store.admit(renderBudget);
  const recordPath = join(directory, recordFileName(renderBudget.id)), originalBytes = await readFile(recordPath), before = await lstat(directory);
  const boundary = interleaveNamespaceEntry(directory, () => mkdir(join(directory, "concurrent-publication")));
  try {
    if (operation === "admit") await expect(store.admit(renderBudget)).resolves.toEqual(renderBudget);
    else await expect(store.lookup(renderBudget, "missing-plane", "b".repeat(64))).resolves.toBeUndefined();
    expect(boundary.didRun()).toBe(true);
    const after = await lstat(directory);
    expect({ dev: after.dev, ino: after.ino }).toEqual({ dev: before.dev, ino: before.ino });
    expect(await readFile(recordPath)).toEqual(originalBytes);
    expect((await readdir(directory)).some(name => name.endsWith(".bad"))).toBe(false);
  } finally { boundary.restore(); }
});

it.each(["replacement", "symlink"] as const)("rejects namespace %s during initial discovery while preserving both records", async replacement => {
  const path = await root(), foreign = await root();
  await seed(path); await seed(foreign);
  const directory = join(path, namespace), foreignDirectory = join(foreign, namespace), retained = join(path, "retained-original");
  const originalBytes = await readFile(originalPath(path)), foreignBytes = await readFile(originalPath(foreign));
  const boundary = interleaveNamespaceEntry(directory, async () => {
    await rename(directory, retained);
    if (replacement === "replacement") await rename(foreignDirectory, directory);
    else await symlink(foreignDirectory, directory, "dir");
  });
  try {
    await expect(read(path)).rejects.toThrow();
    expect(boundary.didRun()).toBe(true);
    expect(await readFile(join(retained, recordFileName("owner")))).toEqual(originalBytes);
    expect(await readFile(join(replacement === "replacement" ? directory : foreignDirectory, recordFileName("owner")))).toEqual(foreignBytes);
    expect((await readdir(directory)).some(name => name.endsWith(".bad"))).toBe(false);
  } finally { boundary.restore(); }
});

it.each(ownerReads)("does not create owner namespaces while reading missing $label", async owner => {
  for (const path of [await root(), join(await root(), "missing-root")]) {
    if (owner.missingError) await expect(owner.read(path)).rejects.toThrow(owner.missingError);
    else expect(await owner.read(path)).toBeUndefined();
    await expect(lstat(join(path, owner.namespace))).rejects.toMatchObject({ code: "ENOENT" });
    if (path.endsWith("missing-root")) await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it.each(ownerReads)("retains quarantined $label evidence without preparing or syncing its directory", async owner => {
  const path = await root(), directory = join(path, owner.namespace);
  await mkdir(directory);
  const marker = join(directory, `${recordFileName(owner.key)}.original.bad`);
  const bytes = Buffer.from("preserved original quarantined bytes");
  await writeFile(marker, bytes);
  const measured = observeEnsures(), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
  try {
    await expect(owner.read(path)).rejects.toThrow(/quarantined/iu);
    expect(measured.calls).toEqual([]); expect(sync).not.toHaveBeenCalled();
    expect(await readFile(marker)).toEqual(bytes);
    expect(await readdir(directory)).toEqual([`${recordFileName(owner.key)}.original.bad`]);
  } finally { measured.restore(); sync.mockRestore(); }
});

it.each(ownerReads)("pins the original $label namespace across its quarantine scan and actual record read", async owner => {
  const path = await root(), foreign = await root(), directory = join(path, owner.namespace), foreignDirectory = join(foreign, owner.namespace);
  await mkdir(directory); await mkdir(foreignDirectory);
  const bytes = Buffer.from("foreign directory bytes must remain unchanged");
  await writeFile(join(foreignDirectory, "foreign.json"), bytes);
  const open = atomic.DirectoryGuard.tryOpen;
  let replaced = false;
  vi.spyOn(atomic.DirectoryGuard, "tryOpen").mockImplementation(async (target, expected) => {
    const original = await open(target, expected);
    if (target === directory && !replaced) {
      expect(original).toBeDefined();
      const close = original!.close.bind(original);
      vi.spyOn(original!, "close").mockImplementation(async () => {
        await close();
        if (!replaced) {
          replaced = true;
          await rename(directory, join(path, "saved-original")); await rename(foreignDirectory, directory);
        }
      });
    }
    return original;
  });
  await expect(owner.read(path)).rejects.toThrow();
  expect(replaced).toBe(true);
  expect(await readdir(directory)).toEqual(["foreign.json"]);
  expect(await readFile(join(directory, "foreign.json"))).toEqual(bytes);
});

it("reads actual availability receipts without sync and observes a later original durable publication", async () => {
  const path = await root(), store = new FileSystemResourceAvailabilityStore(path);
  const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_read", timestamp: "2026-09-08T00:00:00Z" };
  const writing = observeEnsures(), writeSync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
  let original!: SystemResourceAvailability;
  try {
    original = unwrapResource(await store.admit(availabilityBinding, context));
    expect(writing.calls.length).toBeGreaterThan(0); expect(writeSync).toHaveBeenCalled();
  } finally { writing.restore(); writeSync.mockRestore(); }
  const measured = observeEnsures(), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
  try {
    expect(unwrapResource(await store.get(availabilityBinding))).toEqual(original);
    expect(unwrapResource(await new FileSystemResourceAvailabilityStore(path).get(availabilityBinding))).toEqual(original);
    expect(measured.calls).toEqual([]); expect(sync).not.toHaveBeenCalled();
  } finally { measured.restore(); sync.mockRestore(); }
  const next = unwrapResource(await store.validation(availabilityBinding, 0, { validation: { state: "passed", issues: [] }, projection_required: false }));
  expect(next.revision).toBe(1);
  expect(unwrapResource(await store.get(availabilityBinding))).toEqual(next);
});

it("does not create a missing root or namespace for ordinary record reads and lists", async () => {
  for (const path of [await root(), join(await root(), "missing-root")]) {
    expect(await read(path)).toBeUndefined(); expect(await list(path)).toEqual([]);
    await expect(lstat(join(path, namespace))).rejects.toMatchObject({ code: "ENOENT" });
    if (path.endsWith("missing-root")) await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    await seed(path);
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
  }
});
it("reads and lists actual unleased records without directory creation or sync and refreshes later bytes", async () => {
  const path = await root(); await seed(path);
  const measured = observeEnsures(), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
  try {
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
    expect(await list(path)).toEqual([{ id: "owner", value: "original" }]);
    expect(measured.calls).toEqual([]); expect(sync).not.toHaveBeenCalled();
  } finally { measured.restore(); sync.mockRestore(); }
  await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "changed" });
  expect(await read(path)).toEqual({ id: "owner", value: "changed" });
  expect(await list(path)).toEqual([{ id: "owner", value: "changed" }]);
});
it.each(["read", "list"] as const)("does not recreate a missing explicitly pinned namespace for %s", async operation => {
  const path = await root(); await seed(path); const reference = await agentRecordNamespaceReference(path, namespace);
  await rename(join(path, namespace), join(path, "saved-original"));
  await expect(operation === "read" ? read(path, namespace, reference.identity) : list(path, reference.identity)).rejects.toThrow();
  await expect(lstat(join(path, namespace))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(path, "saved-original", recordFileName("owner")))).toBeDefined();
});
it.each((["read", "list"] as const).flatMap(operation => (["before", "after"] as const).map(boundary => ({ operation, boundary }))))("refuses an unleased $operation namespace replacement $boundary the actual JSON read", async ({ operation, boundary }) => {
  const path = await root(), foreign = await root(); await seed(path); await seed(foreign);
  const directory = join(path, namespace), foreignBytes = await readFile(originalPath(foreign));
  const foreignNames = (await readdir(join(foreign, namespace))).sort();
  const foreignFiles = await Promise.all(foreignNames.map(async name => ({ name, bytes: await readFile(join(foreign, namespace, name)) })));
  let swapped = false;
  const replace = async () => { swapped = true; await rename(directory, join(path, "saved-original")); await rename(join(foreign, namespace), directory); };
  const original = atomic.readAtomicJson;
  vi.spyOn(atomic, "readAtomicJson").mockImplementation(async (...args) => {
    if (args[0] === directory && !swapped && boundary === "before") await replace();
    const result = await original(...args);
    if (args[0] === directory && !swapped && boundary === "after") await replace();
    return result;
  });
  await expect(operation === "read" ? read(path) : list(path)).rejects.toThrow();
  expect(await readFile(originalPath(path))).toEqual(foreignBytes);
  expect((await readdir(directory)).sort()).toEqual(foreignNames);
  for (const file of foreignFiles) expect(await readFile(join(directory, file.name))).toEqual(file.bytes);
});

it.each(["read", "list", "reference"] as const)("rejects a missing %s when callback exit falls between lookup and the public return", async operation => {
  const path = await root(), outer = "creation-source-adoptions-v1";
  const releaseCallback = gate(), closing = gate(), releaseClose = gate();
  const open = atomic.DirectoryGuard.tryOpen;
  const observer = vi.spyOn(atomic.DirectoryGuard, "tryOpen").mockImplementation(async (directory, expected) => {
    const result = await open(directory, expected);
    if (directory === join(path, namespace)) {
      expect(result).toBeUndefined();
      // Resolve the owner before the helper continuation. The helper's check runs
      // before owner exit; the public caller resumes after owner exit.
      queueMicrotask(releaseCallback.resolve);
    }
    return result;
  });
  configureAgentRecordLeasePort({ acquire: async request => {
    const native = await testRecordLeasePort.acquire(request);
    return {
      ...(native.read ? { read: native.read.bind(native) } : {}),
      write: native.write.bind(native), delete: native.delete.bind(native), quarantine: native.quarantine.bind(native),
      close: async () => { closing.resolve(); await releaseClose.promise; await native.close(); },
    };
  } });
  let tail!: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>;
  const owner = withAgentRecordLease(path, outer, "owner", () => {
    tail = (operation === "read" ? read(path) : operation === "list" ? list(path) : getExistingAgentRecordNamespaceReference(path, namespace)).then(
      value => ({ ok: true as const, value }), error => ({ ok: false as const, error }),
    ).then(result => {
      // A real lookup failure must also release the original owner so finally
      // can join its Native close; normal lookup releases earlier in its microtask.
      releaseCallback.resolve(); return result;
    });
    return releaseCallback.promise;
  });
  const settled = owner.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
  try {
    await Promise.race([closing.promise, settled.then(() => { throw Error("missing_lookup_owner_closed_early"); })]);
    expect(await tail).toMatchObject({ ok: false, error: { message: "record_lease_expired" } });
    await expect(lstat(join(path, namespace))).rejects.toMatchObject({ code: "ENOENT" });
    releaseClose.resolve(); expect(await settled).toEqual({ ok: true });
  } finally { releaseCallback.resolve(); releaseClose.resolve(); await settled; await tail; observer.mockRestore(); }
});

it("rejects an empty list whose real directory close crosses callback exit", async () => {
  const path = await root(), outer = "creation-source-adoptions-v1", directory = join(path, namespace);
  await mkdir(directory);
  const entered = gate(), releaseListClose = gate(), closing = gate(), releaseNativeClose = gate();
  const originalOpen = atomic.DirectoryGuard.tryOpen, originalClose = atomic.DirectoryGuard.prototype.close;
  let targetGuard: atomic.DirectoryGuard | undefined, opens = 0;
  vi.spyOn(atomic.DirectoryGuard, "tryOpen").mockImplementation(async (...args) => {
    const guard = await originalOpen(...args);
    if (args[0] === directory && ++opens === 2) targetGuard = guard;
    return guard;
  });
  vi.spyOn(atomic.DirectoryGuard.prototype, "close").mockImplementation(async function (this: atomic.DirectoryGuard) {
    await originalClose.call(this);
    if (this === targetGuard) { entered.resolve(); await releaseListClose.promise; }
  });
  configureAgentRecordLeasePort({ acquire: async request => {
    const native = await testRecordLeasePort.acquire(request);
    return {
      ...(native.read ? { read: native.read.bind(native) } : {}),
      write: native.write.bind(native), delete: native.delete.bind(native), quarantine: native.quarantine.bind(native),
      close: async () => { closing.resolve(); await releaseNativeClose.promise; await native.close(); },
    };
  } });
  let tail!: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>;
  const owner = withAgentRecordLease(path, outer, "owner", async () => {
    tail = list(path).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
    await Promise.race([entered.promise, tail.then(() => { throw Error("empty_list_close_not_observed"); })]);
  });
  const settled = owner.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
  try {
    await Promise.race([closing.promise, settled.then(() => { throw Error("empty_list_owner_closed_early"); })]);
    releaseListClose.resolve();
    expect(await tail).toMatchObject({ ok: false, error: { message: "record_lease_expired" } });
    expect(await readdir(directory)).toEqual([]);
    releaseNativeClose.resolve(); expect(await settled).toEqual({ ok: true });
  } finally { releaseListClose.resolve(); releaseNativeClose.resolve(); await settled; await tail; }
});

it("measures one durable namespace setup for a write lease and none for subsequent reads", async () => {
  const path = await root();
  await seed(path);
  const measured = observeEnsures();
  const started = performance.now();
  let inScope = 0;
  try {
    await withAgentRecordLease(path, namespace, "outer", async () => {
      expect(await read(path)).toEqual({ id: "owner", value: "original" });
      await withAgentRecordLease(path, namespace, "inner", async () => {
        expect(await read(path)).toEqual({ id: "owner", value: "original" });
        expect(await read(path)).toEqual({ id: "owner", value: "original" });
      });
      // Inner completion must not expire the still-owned outer namespace.
      expect(await read(path)).toEqual({ id: "owner", value: "original" });
      inScope = measured.calls.length;
    });
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
    // Record baseline even when the test fails against the current implementation.
    console.info("namespace-scope-ensure-measurement", JSON.stringify({
      in_scope_calls: inScope, total_calls: measured.calls.length,
      ensure_elapsed_ms: measured.calls.reduce((sum, call) => sum + call.elapsed_ms, 0),
      operation_elapsed_ms: performance.now() - started,
      samples: measured.calls.map(({ elapsed_ms, outcome }) => ({ elapsed_ms, outcome })),
    }));
    expect(inScope).toBe(1);
    expect(measured.calls).toHaveLength(1);
    expect(measured.calls.every(call => call.path === join(path, namespace))).toBe(true);
  } finally { measured.restore(); }
});

it("does not reuse a reference for another namespace or root, or for a later public call", async () => {
  const path = await root(), other = await root();
  const outer = "creation-source-adoptions-v1";
  await seed(path, outer);
  await seed(path);
  await seed(other);
  const measured = observeEnsures();
  try {
    await withAgentRecordLease(path, outer, "outer", async () => {
      await withAgentRecordLease(path, namespace, "inner", async () => {
        expect(await read(path)).toEqual({ id: "owner", value: "original" });
        expect(await read(path)).toEqual({ id: "owner", value: "original" });
      });
      // An ordinary read of another root performs a fresh lookup without ensuring it.
      expect(await read(other)).toEqual({ id: "owner", value: "original" });
      expect(await read(path, outer)).toEqual({ id: "owner", value: "original" });
    });
    expect(measured.calls.map(call => call.path)).toEqual([
      join(path, outer), join(path, namespace),
    ]);
    await withAgentRecordLease(path, namespace, "later", async () => {
      expect(await read(path)).toEqual({ id: "owner", value: "original" });
    });
    expect(measured.calls.map(call => call.path)).toEqual([
      join(path, outer), join(path, namespace), join(path, namespace),
    ]);
  } finally { measured.restore(); }
});

it.each(["return", "throw"] as const)(
  "expires escaped reads and writes on callback %s before actual Native close, retaining the original directory handle",
  async exit => {
    const path = await root();
    await seed(path);
    const before = await readFile(originalPath(path));
    const closeEntered = gate(), releaseClose = gate(), releaseTail = gate();
    let originalHandle: import("node:fs/promises").FileHandle | undefined;
    let tail!: Promise<PromiseSettledResult<unknown>[]>;
    const callbackFailure = Error("original_callback_failure");
    const closeOrder: string[] = [];
    configureAgentRecordLeasePort({ acquire: async request => {
      const native = await testRecordLeasePort.acquire(request);
      originalHandle = request.originalHandle;
      return {
        ...(native.read ? { read: native.read.bind(native) } : {}),
        write: native.write.bind(native), delete: native.delete.bind(native),
        quarantine: native.quarantine.bind(native),
        close: async () => {
          closeEntered.resolve();
          await releaseClose.promise;
          await native.close(); // Join the original, real helper close.
          closeOrder.push("native-closed");
          expect((await request.originalHandle.stat()).isDirectory()).toBe(true);
          closeOrder.push("original-directory-still-open");
        },
      };
    } });
    const measured = observeEnsures();
    const original = withAgentRecordLease(path, namespace, "owner", async () => {
      tail = releaseTail.promise.then(() => Promise.allSettled([
        read(path),
        writeAgentRecord(path, namespace, "owner", { id: "owner", value: "escaped" }),
      ]));
      if (exit === "throw") throw callbackFailure;
    });
    const outcome = original.then(
      () => ({ ok: true as const }),
      error => ({ ok: false as const, error }),
    );
    try {
      await Promise.race([
        closeEntered.promise,
        outcome.then(() => { throw Error("owner_finished_before_close_observation"); }),
      ]);
      const callsAtExit = measured.calls.length;
      expect((await originalHandle!.stat()).isDirectory()).toBe(true);
      releaseTail.resolve();
      const results = await tail;
      expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
      for (const result of results) {
        if (result.status === "rejected") expect(result.reason).toMatchObject({ message: "record_lease_expired" });
      }
      expect(measured.calls).toHaveLength(callsAtExit);
      expect(await readFile(originalPath(path))).toEqual(before);
      releaseClose.resolve();
      const result = await outcome;
      if (exit === "throw") expect(result).toEqual({ ok: false, error: callbackFailure });
      else expect(result).toEqual({ ok: true });
      expect(closeOrder).toEqual(["native-closed", "original-directory-still-open"]);
      await expect(originalHandle!.stat()).rejects.toThrow();
    } finally {
      releaseTail.resolve();
      releaseClose.resolve();
      await outcome;
      await tail;
      measured.restore();
    }
  },
);

it("does not let a returned namespace reference rewrite the active original identity", async () => {
  const path = await root();
  await seed(path);
  await withAgentRecordLease(path, namespace, "owner", async () => {
    const reference = await agentRecordNamespaceReference(path, namespace);
    const original = { path: reference.path, identity: { ...reference.identity } };
    // A consumer receives its own copy; the private pinned reference cannot be poisoned.
    Object.assign(reference, { path: join(path, "foreign") });
    Object.assign(reference.identity, { ino: -1, realPath: join(path, "foreign") });
    expect(await agentRecordNamespaceReference(path, namespace)).toEqual(original);
    await expect(read(path, namespace, { ...original.identity, ino: -1 })).rejects.toThrow();
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
  });
});

it("does not capture a replacement namespace or write into it while the original lease is active", async () => {
  const path = await root(), foreign = await root();
  await seed(path);
  await seed(foreign);
  const directory = join(path, namespace), replacement = join(foreign, namespace);
  const retained = join(path, "retained-original");
  const before = await readFile(originalPath(path)), foreignBefore = await readFile(originalPath(foreign));
  let moved = false;
  await withAgentRecordLease(path, namespace, "owner", async () => {
    if (process.platform === "win32") {
      // The actual retained Windows ancestor/namespace handles prevent the rename.
      await expect(rename(directory, retained)).rejects.toThrow();
      expect(await read(path)).toEqual({ id: "owner", value: "original" });
      return;
    }
    await rename(directory, retained);
    moved = true;
    await rename(replacement, directory);
    try {
      await expect(read(path)).rejects.toThrow();
      await expect(writeAgentRecord(path, namespace, "owner", { id: "owner", value: "forbidden" })).rejects.toThrow();
      expect(await readFile(originalPath(path))).toEqual(foreignBefore);
      expect(await readFile(join(retained, recordFileName("owner")))).toEqual(before);
    } finally {
      await rename(directory, replacement);
      await rename(retained, directory);
      moved = false;
    }
  });
  expect(moved).toBe(false);
  expect(await readFile(originalPath(foreign))).toEqual(foreignBefore);
});

it("re-reads real bytes and quarantines new corruption rather than caching an earlier valid record", async () => {
  const path = await root();
  await seed(path);
  await withAgentRecordLease(path, namespace, "owner", async () => {
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
    await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "updated" });
    expect(await read(path)).toEqual({ id: "owner", value: "updated" });
    await writeFile(originalPath(path), "{broken");
    await expect(read(path)).rejects.toMatchObject({ code: "record_quarantined" });
    const files = await readdir(join(path, namespace));
    const isolated = files.filter(name => name.startsWith(recordFileName("owner") + ".") && name.endsWith(".bad"));
    expect(isolated).toHaveLength(1);
    expect(await readFile(join(path, namespace, isolated[0]!), "utf8")).toBe("{broken");
    await expect(readFile(originalPath(path))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("keeps the original repair-before-quarantine reread when entering a new namespace scope", async () => {
  const path = await root();
  await seed(path);
  const file = originalPath(path), valid = await readFile(file);
  await writeFile(file, "{broken");
  let quarantined = 0;
  configureAgentRecordLeasePort({ acquire: async request => {
    const native = await testRecordLeasePort.acquire(request);
    await writeFile(file, valid);
    return {
      ...(native.read ? { read: native.read.bind(native) } : {}),
      write: native.write.bind(native), delete: native.delete.bind(native),
      close: native.close.bind(native),
      quarantine: async name => { quarantined++; return native.quarantine(name); },
    };
  } });
  expect(await read(path)).toEqual({ id: "owner", value: "original" });
  expect(quarantined).toBe(0);
  expect(await readFile(file)).toEqual(valid);
  expect((await readdir(join(path, namespace))).some(name => name.endsWith(".bad"))).toBe(false);
});


it("measures one durable ensure for an explicit namespace reference and reads fresh bytes on every call", async () => {
  const path = await root();
  await seed(path);
  const measured = observeEnsures();
  try {
    const reference = await agentRecordNamespaceReference(path, namespace);
    expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "original" });
    expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "original" });
    console.info("explicit-reference-ensure-measurement", JSON.stringify({ calls: measured.calls }));
    // The reference already performed the original mkdir/EEXIST + parent fsync.
    expect(measured.calls.map(call => call.path)).toEqual([join(path, namespace)]);
    expect(await read(path)).toEqual({ id: "owner", value: "original" });
    expect(measured.calls.map(call => call.path)).toEqual([join(path, namespace)]);
  } finally { measured.restore(); }
  const reference = await agentRecordNamespaceReference(path, namespace);
  await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "later" });
  expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "later" });
});

it("rejects a missing explicitly pinned namespace without recreating it", async () => {
  const path = await root();
  await seed(path);
  const reference = await agentRecordNamespaceReference(path, namespace);
  const original = await readFile(originalPath(path));
  const retained = join(path, "explicit-retained");
  await rename(join(path, namespace), retained);
  try {
    await expect(read(path, namespace, reference.identity)).rejects.toThrow();
    expect(await readdir(path)).toEqual(["explicit-retained"]);
    expect(await readFile(join(retained, recordFileName("owner")))).toEqual(original);
  } finally { await rename(retained, join(path, namespace)); }
});

it("rejects a replacement explicitly pinned namespace without reading or quarantining the replacement record", async () => {
  const path = await root(), other = await root();
  await seed(path); await seed(other);
  const reference = await agentRecordNamespaceReference(path, namespace);
  const original = await readFile(originalPath(path)), foreign = await readFile(originalPath(other));
  const retained = join(path, "explicit-retained");
  await rename(join(path, namespace), retained);
  await rename(join(other, namespace), join(path, namespace));
  let parsed = 0;
  try {
    await expect(readAgentRecord(path, namespace, "owner", value => {
      parsed++; return recordSchema.parse(value);
    }, value => value.id, reference.identity)).rejects.toThrow();
    expect(parsed).toBe(0);
    expect(await readFile(originalPath(path))).toEqual(foreign);
    expect(await readFile(join(retained, recordFileName("owner")))).toEqual(original);
    expect((await readdir(join(path, namespace))).some(name => name.endsWith(".bad"))).toBe(false);
  } finally {
    await rename(join(path, namespace), join(other, namespace));
    await rename(retained, join(path, namespace));
  }
});

it("does not admit an explicit identity from another root or namespace", async () => {
  const path = await root(), other = await root();
  const alternate = "creation-source-adoptions-v1";
  await seed(path); await seed(other); await seed(path, alternate);
  const reference = await agentRecordNamespaceReference(path, namespace);
  await expect(read(other, namespace, reference.identity)).rejects.toThrow();
  await expect(read(path, alternate, reference.identity)).rejects.toThrow();
  expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "original" });
});

it.each(["digest", "schema", "identifier", "malformed"] as const)(
  "rejects and retains actual %s corruption during an explicitly pinned read",
  async corruption => {
    const path = await root(); await seed(path);
    const reference = await agentRecordNamespaceReference(path, namespace);
    const file = originalPath(path);
    let bytes: string;
    if (corruption === "malformed") bytes = "{broken";
    else if (corruption === "digest") {
      const envelope = JSON.parse(await readFile(file, "utf8")) as { digest: string };
      bytes = JSON.stringify({ ...envelope, digest: "0".repeat(64) });
    } else {
      // Use the real writer for a valid envelope, then challenge schema/key checks.
      await writeAgentRecord(path, namespace, "owner", corruption === "schema"
        ? { id: "owner", value: 17 } : { id: "foreign", value: "wrong key" });
      bytes = await readFile(file, "utf8");
    }
    await writeFile(file, bytes);
    const parse = (value: unknown) => z.object({ id: z.string(), value: z.string() }).strict().parse(value);
    await expect(readAgentRecord(path, namespace, "owner", parse, value => value.id, reference.identity))
      .rejects.toMatchObject({ code: "record_quarantined" });
    const isolated = (await readdir(join(path, namespace))).filter(name => name.startsWith(recordFileName("owner") + ".") && name.endsWith(".bad"));
    expect(isolated).toHaveLength(1);
    expect(await readFile(join(path, namespace, isolated[0]!), "utf8")).toBe(bytes);
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("rechecks actual repair under the native lease before quarantining an explicitly pinned record", async () => {
  const path = await root(); await seed(path);
  const reference = await agentRecordNamespaceReference(path, namespace);
  const file = originalPath(path), valid = await readFile(file);
  await writeFile(file, "{broken");
  let acquired = 0, quarantined = 0;
  configureAgentRecordLeasePort({ acquire: async request => {
    const native = await testRecordLeasePort.acquire(request);
    acquired++;
    await writeFile(file, valid);
    return {
      ...(native.read ? { read: native.read.bind(native) } : {}),
      write: native.write.bind(native), delete: native.delete.bind(native), close: native.close.bind(native),
      quarantine: async name => { quarantined++; return native.quarantine(name); },
    };
  } });
  expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "original" });
  expect(acquired).toBe(1); expect(quarantined).toBe(0);
  expect(await readFile(file)).toEqual(valid);
  expect((await readdir(join(path, namespace))).some(name => name.endsWith(".bad"))).toBe(false);
});

it.each(["return", "throw"] as const)(
  "rejects escaped explicit reads of the same and another namespace after callback %s before native close",
  async exit => {
    const path = await root(), alternate = "creation-source-adoptions-v1";
    await seed(path); await seed(path, alternate);
    const reference = await agentRecordNamespaceReference(path, namespace);
    const otherReference = await agentRecordNamespaceReference(path, alternate);
    const before = await readFile(originalPath(path));
    const closeEntered = gate(), releaseClose = gate(), releaseTail = gate();
    let tail!: Promise<PromiseSettledResult<unknown>[]>;
    const failure = Error("explicit_callback_failure");
    const order: string[] = [];
    let handle: import("node:fs/promises").FileHandle | undefined;
    configureAgentRecordLeasePort({ acquire: async request => {
      const native = await testRecordLeasePort.acquire(request); handle = request.originalHandle;
      return {
        ...(native.read ? { read: native.read.bind(native) } : {}),
        write: native.write.bind(native), delete: native.delete.bind(native), quarantine: native.quarantine.bind(native),
        close: async () => {
          closeEntered.resolve(); await releaseClose.promise; await native.close(); order.push("native-closed");
          expect((await request.originalHandle.stat()).isDirectory()).toBe(true); order.push("original-open");
        },
      };
    } });
    const original = withAgentRecordLease(path, namespace, "owner", async () => {
      tail = releaseTail.promise.then(() => Promise.allSettled([
        read(path, namespace, reference.identity), read(path, alternate, otherReference.identity),
      ]));
      if (exit === "throw") throw failure;
    });
    const outcome = original.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
    try {
      await Promise.race([closeEntered.promise, outcome.then(() => { throw Error("explicit_owner_closed_early"); })]);
      releaseTail.resolve();
      const results = await tail;
      expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
      for (const result of results) if (result.status === "rejected") expect(result.reason.message).toBe("record_lease_expired");
      expect(await readFile(originalPath(path))).toEqual(before);
      releaseClose.resolve();
      expect(await outcome).toEqual(exit === "throw" ? { ok: false, error: failure } : { ok: true });
      expect(order).toEqual(["native-closed", "original-open"]);
      await expect(handle!.stat()).rejects.toThrow();
    } finally { releaseTail.resolve(); releaseClose.resolve(); await outcome; await tail; }
  },
);

it("rejects an explicit read whose real directory open crosses callback exit", async () => {
  const path = await root(); await seed(path);
  const reference = await agentRecordNamespaceReference(path, namespace);
  const entered = gate(), releaseOpen = gate(), closing = gate(), releaseClose = gate();
  const originalOpen = atomic.DirectoryGuard.tryOpen;
  let armed = false, intercepted = false;
  const observer = vi.spyOn(atomic.DirectoryGuard, "tryOpen").mockImplementation(async (directory, expected) => {
    const guard = await originalOpen(directory, expected);
    if (armed && !intercepted && directory === join(path, namespace) && expected !== undefined) {
      intercepted = true; entered.resolve(); await releaseOpen.promise;
    }
    return guard;
  });
  configureAgentRecordLeasePort({ acquire: async request => {
    const native = await testRecordLeasePort.acquire(request);
    return {
      ...(native.read ? { read: native.read.bind(native) } : {}),
      write: native.write.bind(native), delete: native.delete.bind(native), quarantine: native.quarantine.bind(native),
      close: async () => { closing.resolve(); await releaseClose.promise; await native.close(); },
    };
  } });
  let tail!: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>;
  const original = withAgentRecordLease(path, namespace, "owner", async () => {
    armed = true;
    tail = read(path, namespace, reference.identity).then(
      value => ({ ok: true as const, value }), error => ({ ok: false as const, error }),
    );
    await Promise.race([entered.promise, tail.then(() => { throw Error("explicit_open_not_observed"); })]);
  });
  const settled = original.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
  try {
    await Promise.race([closing.promise, settled.then(() => { throw Error("explicit_close_not_observed"); })]);
    releaseOpen.resolve();
    expect(await tail).toMatchObject({ ok: false, error: { message: "record_lease_expired" } });
    releaseClose.resolve(); expect(await settled).toEqual({ ok: true });
    expect(await read(path, namespace, reference.identity)).toEqual({ id: "owner", value: "original" });
  } finally { releaseOpen.resolve(); releaseClose.resolve(); await settled; await tail; observer.mockRestore(); }
});


it.each(["before-read", "after-read"] as const)(
  "rejects an explicit namespace moved %s without recreating it or accepting a returned stale record",
  async boundary => {
    const path = await root(), other = await root();
    await seed(path); await seed(other);
    const reference = await agentRecordNamespaceReference(path, namespace);
    const originalBytes = await readFile(originalPath(path)), foreignBytes = await readFile(originalPath(other));
    const directory = join(path, namespace), retained = join(path, "barrier-retained");
    const reached = gate(), release = gate();
    const originalRead = atomic.readAtomicJson;
    let intercepted = false, completedRead = false;
    const observer = vi.spyOn(atomic, "readAtomicJson").mockImplementation(async <T,>(
      actualDirectory: string, name: string, parse: (value: unknown) => T,
      expected?: atomic.DirectoryIdentityToken,
    ): Promise<T | undefined> => {
      if (!intercepted && actualDirectory === directory && name === recordFileName("owner")) {
        intercepted = true;
        if (boundary === "after-read") {
          const value = await originalRead(actualDirectory, name, parse, expected);
          completedRead = true; reached.resolve(); await release.promise;
          return value; // Original parsed bytes, held only at the call-through await boundary.
        }
        reached.resolve(); await release.promise;
      }
      return originalRead(actualDirectory, name, parse, expected);
    });
    const outcome = read(path, namespace, reference.identity).then(
      value => ({ ok: true as const, value }), error => ({ ok: false as const, error }),
    );
    let moved = false, replaced = false;
    try {
      await Promise.race([reached.promise, outcome.then(() => { throw Error("explicit_read_barrier_not_reached"); })]);
      expect(completedRead).toBe(boundary === "after-read");
      // The explicit entry guard is already closed. No open-handle rename exception is needed.
      await rename(directory, retained); moved = true;
      if (boundary === "after-read") { await rename(join(other, namespace), directory); replaced = true; }
      release.resolve();
      expect((await outcome).ok).toBe(false);
      expect(await readFile(join(retained, recordFileName("owner")))).toEqual(originalBytes);
      if (boundary === "before-read") {
        // Quarantine must not call the namespace-creating lease path after the read retries fail.
        expect(await readdir(path)).toEqual(["barrier-retained"]);
      } else {
        expect(await readFile(originalPath(path))).toEqual(foreignBytes);
        expect((await readdir(directory)).some(name => name.endsWith(".bad"))).toBe(false);
      }
    } finally {
      release.resolve(); await outcome; observer.mockRestore();
      if (replaced) await rename(directory, join(other, namespace));
      else if (moved && (await readdir(path)).includes(namespace)) {
        // Preserve an incorrectly recreated directory from the causal RED; never delete it.
        await rename(directory, join(path, "unexpected-recreated-preserved"));
      }
      if (moved) await rename(retained, directory);
    }
  },
);
