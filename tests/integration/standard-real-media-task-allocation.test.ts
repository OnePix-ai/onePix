import { mkdir, mkdtemp, readFile, readdir, rm, symlink, lstat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { FileStylePreviewTaskOwner, FsTaskStore } from "@onepix/persistence";
import { createStandardRealMediaFixtureIds, createStandardRealMediaOwnerFixture, joinStandardMediaChild, joinStandardMediaInitialization } from "../support/standard-real-media-owner-fixture.js";
import { StandaloneRenderHost } from "../../packages/node-engine/src/render.js";
import * as resourceSources from "../../apps/desktop/src/utility/resources/sources.js";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const originalTask = "task_00000000000000000000000001";
const futureInput = "task_00000000000000000000000002";
const fresh = `task_${"a".repeat(26)}`, second = `task_${"b".repeat(26)}`;
const context: ResourceMutationContext = { actor: "system", task_scope: { kind: "global" }, allow_global: true,
  operation_id: "resource_operation_fixture_allocation", timestamp: "2026-09-08T00:00:00Z" };
const request = { schema_version: 1 as const, purpose: "representative" as const,
  style: { kind: "style" as const, id: "onepix-neutral", scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) },
  scene_digest: "b".repeat(64), budget: { max_render_attempts: 4, max_duration_ms: 60_000 },
  media_budget: { policy_version: 1 as const,
    composition: { max_attempts: 1 as const, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 120_000 },
    thumbnail: { max_attempts: 1 as const, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 } } };
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "onepix-media-task-allocation-")); roots.push(root);
  const tasksRoot = join(root, "tasks"); await mkdir(tasksRoot);
  return { root, tasksRoot, projects: { get: async () => undefined }, tasks: new FsTaskStore(tasksRoot) };
}
function candidates(values: readonly string[]) {
  let index = 0;
  return () => { const value = values[index++]; if (value === undefined) throw Error("Fixture candidate sequence exhausted"); return value; };
}
it("closes the actual render owner when initialization rejects before transferring ownership", async () => {
  const fixture = await setup();
  const resourcesRoot = resolve("resources");
  const originalFailure = Error("controlled_media_owner_initialization_failure");
  const close = vi.spyOn(StandaloneRenderHost.prototype, "close");
  const originalAvailable = StandaloneRenderHost.prototype.available;
  const available = vi.spyOn(StandaloneRenderHost.prototype, "available").mockImplementation(async function (this: StandaloneRenderHost) {
    const result = await originalAvailable.call(this); expect(result).toBe(true); throw originalFailure;
  });
  try {
    const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
    await expect(createStandardRealMediaOwnerFixture({ home: fixture.root, repositoryRoot: resolve("."), resourcesRoot, runtime, clock: { now: () => new Date(context.timestamp) }, fixtureVideoBytes: new Uint8Array() })).rejects.toBe(originalFailure);
    expect(available).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { close.mockRestore(); available.mockRestore(); }
});
it("passes the original initialization cancellation to resource sources and closes the render owner", async () => {
  const fixture = await setup(), controller = new AbortController();
  const originalFailure = Error("controlled_resource_initialization_cancellation");
  let observedSignal: AbortSignal | undefined;
  const sources = vi.spyOn(resourceSources, "createDesktopCreationResourceSources").mockImplementation(async options => {
    observedSignal = options.signal;
    controller.abort(originalFailure);
    options.signal.throwIfAborted();
    throw Error("Resource source initialization lost its original cancellation");
  });
  const close = vi.spyOn(StandaloneRenderHost.prototype, "close");
  try {
    const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
    await expect(createStandardRealMediaOwnerFixture({ home: fixture.root, repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), runtime, clock: { now: () => new Date(context.timestamp) },
      fixtureVideoBytes: new Uint8Array(), initializationSignal: controller.signal })).rejects.toBe(originalFailure);
    expect(observedSignal).toBe(controller.signal);
    expect(sources).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { sources.mockRestore(); close.mockRestore(); }
});
it("joins actual child close after an early abort rejection", async () => {
  const fixture = await setup(), releasePath = join(fixture.root, "release-child"), stoppingPath = join(fixture.root, "stopping-child");
  const controller = new AbortController();
  const original = promisify(execFile)(process.execPath, ["-e", "const fs=require('node:fs');process.on('SIGTERM',()=>{fs.writeFileSync(process.argv[2],'stopping');setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(0)},10)});process.stdout.write('ready');setInterval(()=>{},1000)", releasePath, stoppingPath], { signal: controller.signal, timeout: 5_000 });
  let closed = false, joinedSettled = false, ready!: () => void;
  const readyPromise = new Promise<void>(resolve => { ready = resolve; });
  const actualClose = new Promise<void>(resolve => { original.child.once("close", () => { closed = true; resolve(); }); });
  original.child.stdout!.on("data", (data: Buffer) => { if (data.toString().includes("ready")) ready(); });
  const joined = joinStandardMediaChild(original, original.child).then(value => { joinedSettled = true; return { value }; }, error => { joinedSettled = true; return { error }; });
  try {
    await Promise.race([readyPromise, original.then(() => { throw Error("Fixture child exited before ready"); })]); controller.abort();
    await expect(original).rejects.toMatchObject({ code: "ABORT_ERR" });
    await vi.waitFor(async () => { expect(await readFile(stoppingPath, "utf8")).toBe("stopping"); }, { timeout: 2_000, interval: 10 });
    expect(closed).toBe(false);
    expect(joinedSettled).toBe(false);
  } finally { controller.abort(); await writeFile(releasePath, "release"); await Promise.all([actualClose, joined]); }
  expect(closed).toBe(true);
  expect(await joined).toMatchObject({ error: { code: "ABORT_ERR" } });
});
it("joins a late initializer and owner before restoring suite boundaries", async () => {
  const events: string[] = []; let releaseInit!: () => void, releaseClose!: () => void, closeStarted!: () => void;
  const initGate = new Promise<void>(resolve => { releaseInit = resolve; }), closeGate = new Promise<void>(resolve => { releaseClose = resolve; }), closing = new Promise<void>(resolve => { closeStarted = resolve; });
  const initialization = (async () => { await initGate; events.push("initialized"); })();
  const joined = joinStandardMediaInitialization(initialization, async () => { events.push("close"); closeStarted(); await closeGate; events.push("closed"); }, () => { events.push("restored"); });
  try {
    await new Promise<void>(resolve => setImmediate(resolve)); expect(events).toEqual([]);
    releaseInit(); await closing; expect(events).toEqual(["initialized", "close"]);
  } finally { releaseInit(); releaseClose(); await joined; }
  expect(events).toEqual(["initialized", "close", "closed", "restored"]);
});
it("preserves initializer and cleanup errors while restoring boundaries last", async () => {
  const failure = Error("original initializer"), cleanup = Error("actual close");
  const events: string[] = [];
  const result = await joinStandardMediaInitialization(Promise.reject(failure), async () => { events.push("close"); throw cleanup; }, () => { events.push("restore"); }).catch(error => error);
  expect(result).toBeInstanceOf(AggregateError); expect(result.errors).toEqual([failure, cleanup]); expect(events).toEqual(["close", "restore"]);
});
it("allocates a real style-preview owner without claiming the original pipeline task", async () => {
  const fixture = await setup();
  const original = { task_id: originalTask, status: "pending" as const, created_at: context.timestamp, input: { original: "pipeline task" } };
  await fixture.tasks.saveMetadata(originalTask, original);
  const path = join(fixture.tasksRoot, originalTask, "metadata.json"), bytes = await readFile(path);
  const ids = createStandardRealMediaFixtureIds(fixture.tasksRoot, candidates([originalTask, fresh]));
  ids.reserveTaskId(originalTask);
  const owner = new FileStylePreviewTaskOwner({ ...fixture, ids });
  const result = await owner.ensure(context, request);
  expect(await readFile(path)).toEqual(bytes);
  expect(await readdir(join(fixture.tasksRoot, originalTask))).toEqual(["metadata.json"]);
  expect(result.status).toBe("ok");
  const admission = unwrapResource(result); expect(admission.task_id).toBe(fresh);
  expect((unwrapResource(await owner.verify(context))).admission).toEqual(admission);
  expect((await fixture.tasks.loadMetadata(fresh))?.input.admission).toEqual(admission);
  expect(await fixture.tasks.loadRun(fresh)).toBeUndefined();
});
it("reserves uncreated caller inputs and allocated IDs and refuses a later caller collision", async () => {
  const fixture = await setup();
  const ids = createStandardRealMediaFixtureIds(fixture.tasksRoot, candidates([futureInput, fresh, fresh, second]));
  ids.reserveTaskId(futureInput); ids.reserveTaskId(futureInput);
  expect(ids.nextTaskId()).toBe(fresh); expect(ids.nextTaskId()).toBe(second);
  expect(() => ids.reserveTaskId(fresh)).toThrow("Standard fixture input task ID is already allocated internally");
  expect(await readdir(fixture.tasksRoot)).toEqual([]);
});
it("skips actual task files and dangling links without following or modifying them", async () => {
  const fixture = await setup(), file = `task_${"c".repeat(26)}`, link = `task_${"d".repeat(26)}`;
  await writeFile(join(fixture.tasksRoot, file), "original occupied file");
  const absent = join(fixture.tasksRoot, "absent-target"); await symlink(absent, join(fixture.tasksRoot, link));
  const ids = createStandardRealMediaFixtureIds(fixture.tasksRoot, candidates([file, link, fresh]));
  expect(ids.nextTaskId()).toBe(fresh);
  expect(await readFile(join(fixture.tasksRoot, file), "utf8")).toBe("original occupied file");
  expect((await lstat(join(fixture.tasksRoot, link))).isSymbolicLink()).toBe(true);
  await expect(lstat(absent)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await readdir(fixture.tasksRoot)).sort()).toEqual([file, link].sort());
});
it("keeps the real occupied guard when another writer wins after allocation and skips it on restart", async () => {
  const fixture = await setup(), ids = createStandardRealMediaFixtureIds(fixture.tasksRoot, candidates([fresh]));
  const foreign = Buffer.from("original competing task bytes");
  const result = await new FileStylePreviewTaskOwner({ ...fixture, ids, hooks: { afterAdmission: async () => {
    await mkdir(join(fixture.tasksRoot, fresh)); await writeFile(join(fixture.tasksRoot, fresh, "foreign.bin"), foreign);
  } } }).ensure(context, request);
  expect(result).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await readFile(join(fixture.tasksRoot, fresh, "foreign.bin"))).toEqual(foreign);
  expect(await readdir(join(fixture.tasksRoot, fresh))).toEqual(["foreign.bin"]);
  const restarted = createStandardRealMediaFixtureIds(fixture.tasksRoot, candidates([fresh, second]));
  const owner = new FileStylePreviewTaskOwner({ ...fixture, ids: restarted });
  const recovery = { ...context, operation_id: "resource_operation_fixture_allocation_second" };
  expect(unwrapResource(await owner.ensure(recovery, request)).task_id).toBe(second);
  expect(await readFile(join(fixture.tasksRoot, fresh, "foreign.bin"))).toEqual(foreign);
});
it("refuses non-ENOENT task path errors and invalid candidates without allocation effects", async () => {
  const fixture = await setup(), fileRoot = join(fixture.tasksRoot, "not-a-directory"); await writeFile(fileRoot, "original root entry");
  const ids = createStandardRealMediaFixtureIds(fileRoot, () => fresh);
  expect(() => ids.nextTaskId()).toThrow(expect.objectContaining({ code: "ENOTDIR" }));
  const invalid = createStandardRealMediaFixtureIds(fixture.tasksRoot, () => "../outside");
  expect(() => invalid.nextTaskId()).toThrow();
  expect(await readFile(fileRoot, "utf8")).toBe("original root entry");
  expect(await readdir(fixture.tasksRoot)).toEqual(["not-a-directory"]);
});
it("stops after thirty-two reserved candidate attempts without creating any directory", async () => {
  const fixture = await setup(); let calls = 0;
  const ids = createStandardRealMediaFixtureIds(fixture.tasksRoot, () => { calls++; return futureInput; });
  ids.reserveTaskId(futureInput);
  expect(() => ids.nextTaskId()).toThrow("Standard fixture task allocation exhausted");
  expect(calls).toBe(32); expect(await readdir(fixture.tasksRoot)).toEqual([]);
});
