import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it, vi } from "vitest";
import { FileCompositionExecutionStore, FileCompositionPreparationStore, FileCreationAdmissionStore, FileCreationCompositionStore, FileCreationSessionStore, FileStyleRenderAttemptStore, FileTaskSessionStore, FsArtifactStore, FsEventStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { FfmpegMediaExecutor, FfmpegRuntimeResolver } from "@onepix/media/node";
import { configureAgentRecordLeasePort } from "../../../../packages/persistence/src/agent-record-lease.js";
import { testRecordLeasePort, testRecordLeaseResolver } from "../../../../tests/support/configure-record-lease.js";
import { DesktopCompletedCompositionPublication } from "../../src/utility/composition/completed-publication.js";
import { DesktopCompositionPreparation } from "../../src/utility/composition/preparation.js";
import { CompositionExecutionService } from "../../src/utility/media/composition-execution-service.js";
import { DesktopCreationTaskInitializer } from "../../src/utility/task-session/creation-task-initializer.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";

const packet = resolve(".superpowers/sdd/2026-09-07-creation-entry-integration/runtime-latency-diagnostic");
const original = resolve("test-results/playwright/live-stage-app-27/visual-live-stage-app.elec-c5357-g-rounds-with-real-previews/app-profile/home/.onepix/data");
const taskId = "task_71c5ea2628dc168acc020c3e72";
const operationId = "efa61423-9ac3-4219-ab6a-452a5695e633";
const context = new AsyncLocalStorage<number>();
const spans: Array<{ id: number; parent: number | undefined; label: string; start_ms: number; duration_ms?: number; error?: string }> = [];
const blocked: string[] = [];
async function timed<T>(label: string, action: () => Promise<T>): Promise<T> {
  const span = { id: spans.length + 1, parent: context.getStore(), label, start_ms: performance.now() };
  spans.push(span);
  try { return await context.run(span.id, action); }
  catch (error) { Object.assign(span, { error: String(error) }); throw error; }
  finally { Object.assign(span, { duration_ms: performance.now() - span.start_ms }); }
}
function forbidden(label: string): never { blocked.push(label); throw Error(`readonly_diagnostic_forbidden:${label}`); }
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(directory: string) {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name), stat = await lstat(path);
      if (stat.isSymbolicLink()) throw Error("diagnostic_symlink_not_copied");
      if (stat.isDirectory()) await visit(path);
      else if (stat.isFile()) result[path.slice(root.length + 1)] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
  }
  await visit(root); return result;
}

it.skipIf(process.env.ONEPIX_READONLY_LATENCY_DIAGNOSTIC !== "1")("measures one retained completed verify and lookup without execution or writes", async () => {
  const data = join(packet, "data");
  await mkdir(packet, { recursive: true });
  const originalBefore = await snapshot(original);
  await cp(original, data, { recursive: true, force: false, errorOnExist: true });
  const before = await snapshot(data);
  expect(before).toEqual(originalBefore);
  await writeFile(join(packet, "before.json"), JSON.stringify(before, null, 2));
  const root = join(data, "agent"), tasksRoot = join(data, "tasks"), clock = { now: () => new Date() };
  const resources = new TaskResourceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock);
  const tasks = new FsTaskStore(tasksRoot), events = new FsEventStore(tasksRoot);
  const parent = (await new FileCreationAdmissionStore(root).get(operationId))!;
  const terminal = (await events.read(taskId)).findLast(event => event.kind === "pipeline" && event.event.type === "pipeline.completed");
  if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") throw Error("original_terminal_missing");
  const originalOutput = terminal.event.output;
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
  const common = new CompositionExecutionService({ store: new FileCompositionExecutionStore(root), resources: { resolve: (...args) => resources.resolve(...args), putJson: async () => forbidden("resources.putJson") },
    artifacts: { get: (...args) => artifacts.get(...args), list: (...args) => artifacts.list(...args), put: async () => forbidden("artifacts.put") },
    runtime, utilityRoot: join(packet, "unused-media"), authority: { resolve: async () => forbidden("active-authority.resolve") } });
  const completed = new DesktopCompletedCompositionPublication({ root, tasksRoot, resources, common });
  const entry = new DesktopCreationEntry({ root, clock, metadata: new FileTaskSessionStore(root), tasks, events, workspaces: new FsTaskWorkspaceStore(tasksRoot),
    artifacts: { get: (...args) => artifacts.get(...args), list: (...args) => artifacts.list(...args) },
    composition: completed, snapshots: { retainForTasks: async () => forbidden("snapshots.retain") },
    kernel: { startWithAcceptance: () => forbidden("kernel.start"), cancel: async () => forbidden("kernel.cancel") } });
  // Prototype wrappers keep original instances/private-field receivers and log no payloads.
  { const original = DesktopCompletedCompositionPublication.prototype.verify;
    vi.spyOn(DesktopCompletedCompositionPublication.prototype, "verify").mockImplementation(function(this: DesktopCompletedCompositionPublication, ...args) {
      return timed("DesktopCompletedCompositionPublication.verify", () => original.apply(this, args));
    }); }
  { const original = DesktopCreationTaskInitializer.prototype.completedOriginal;
    vi.spyOn(DesktopCreationTaskInitializer.prototype, "completedOriginal").mockImplementation(function(this: DesktopCreationTaskInitializer, ...args) {
      return timed("DesktopCreationTaskInitializer.completedOriginal", () => original.apply(this, args));
    }); }
  { const original = DesktopCompositionPreparation.prototype.get;
    vi.spyOn(DesktopCompositionPreparation.prototype, "get").mockImplementation(function(this: DesktopCompositionPreparation, ...args) {
      return timed("DesktopCompositionPreparation.get", () => original.apply(this, args));
    }); }
  { const original = CompositionExecutionService.prototype.verifyPublished;
    vi.spyOn(CompositionExecutionService.prototype, "verifyPublished").mockImplementation(function(this: CompositionExecutionService, ...args) {
      return timed("CompositionExecutionService.verifyPublished", () => original.apply(this, args));
    }); }
  { const original = FileCreationAdmissionStore.prototype.get;
    vi.spyOn(FileCreationAdmissionStore.prototype, "get").mockImplementation(function(this: FileCreationAdmissionStore, ...args) {
      return timed("FileCreationAdmissionStore.get", () => original.apply(this, args));
    }); }
  { const original = FileCreationSessionStore.prototype.get;
    vi.spyOn(FileCreationSessionStore.prototype, "get").mockImplementation(function(this: FileCreationSessionStore, ...args) {
      return timed("FileCreationSessionStore.get", () => original.apply(this, args));
    }); }
  { const original = FileCreationSessionStore.prototype.getDocument;
    vi.spyOn(FileCreationSessionStore.prototype, "getDocument").mockImplementation(function(this: FileCreationSessionStore, ...args) {
      return timed("FileCreationSessionStore.getDocument", () => original.apply(this, args));
    }); }
  { const original = FileCompositionPreparationStore.prototype.get;
    vi.spyOn(FileCompositionPreparationStore.prototype, "get").mockImplementation(function(this: FileCompositionPreparationStore, ...args) {
      return timed("FileCompositionPreparationStore.get", () => original.apply(this, args));
    }); }
  { const original = FileCompositionPreparationStore.prototype.getScenes;
    vi.spyOn(FileCompositionPreparationStore.prototype, "getScenes").mockImplementation(function(this: FileCompositionPreparationStore, ...args) {
      return timed("FileCompositionPreparationStore.getScenes", () => original.apply(this, args));
    }); }
  { const original = FileCreationCompositionStore.prototype.get;
    vi.spyOn(FileCreationCompositionStore.prototype, "get").mockImplementation(function(this: FileCreationCompositionStore, ...args) {
      return timed("FileCreationCompositionStore.get", () => original.apply(this, args));
    }); }
  { const original = FileCreationCompositionStore.prototype.getPublication;
    vi.spyOn(FileCreationCompositionStore.prototype, "getPublication").mockImplementation(function(this: FileCreationCompositionStore, ...args) {
      return timed("FileCreationCompositionStore.getPublication", () => original.apply(this, args));
    }); }
  { const original = FileCreationCompositionStore.prototype.getProbe;
    vi.spyOn(FileCreationCompositionStore.prototype, "getProbe").mockImplementation(function(this: FileCreationCompositionStore, ...args) {
      return timed("FileCreationCompositionStore.getProbe", () => original.apply(this, args));
    }); }
  { const original = FileCompositionExecutionStore.prototype.lookup;
    vi.spyOn(FileCompositionExecutionStore.prototype, "lookup").mockImplementation(function(this: FileCompositionExecutionStore, ...args) {
      return timed("FileCompositionExecutionStore.lookup", () => original.apply(this, args));
    }); }
  { const original = FileCompositionExecutionStore.prototype.get;
    vi.spyOn(FileCompositionExecutionStore.prototype, "get").mockImplementation(function(this: FileCompositionExecutionStore, ...args) {
      return timed("FileCompositionExecutionStore.get", () => original.apply(this, args));
    }); }
  { const original = FileStyleRenderAttemptStore.prototype.lookup;
    vi.spyOn(FileStyleRenderAttemptStore.prototype, "lookup").mockImplementation(function(this: FileStyleRenderAttemptStore, ...args) {
      return timed("FileStyleRenderAttemptStore.lookup", () => original.apply(this, args));
    }); }
  { const original = FsTaskStore.prototype.loadRun;
    vi.spyOn(FsTaskStore.prototype, "loadRun").mockImplementation(function(this: FsTaskStore, ...args) {
      return timed("FsTaskStore.loadRun", () => original.apply(this, args));
    }); }
  { const original = FsTaskStore.prototype.loadMetadata;
    vi.spyOn(FsTaskStore.prototype, "loadMetadata").mockImplementation(function(this: FsTaskStore, ...args) {
      return timed("FsTaskStore.loadMetadata", () => original.apply(this, args));
    }); }
  { const original = FsTaskWorkspaceStore.prototype.load;
    vi.spyOn(FsTaskWorkspaceStore.prototype, "load").mockImplementation(function(this: FsTaskWorkspaceStore, ...args) {
      return timed("FsTaskWorkspaceStore.load", () => original.apply(this, args));
    }); }
  { const original = TaskResourceStore.prototype.resolve;
    vi.spyOn(TaskResourceStore.prototype, "resolve").mockImplementation(function(this: TaskResourceStore, ...args) {
      return timed("TaskResourceStore.resolve", () => original.apply(this, args));
    }); }
  { const original = FsArtifactStore.prototype.get;
    vi.spyOn(FsArtifactStore.prototype, "get").mockImplementation(function(this: FsArtifactStore, ...args) {
      return timed("FsArtifactStore.get", () => original.apply(this, args));
    }); }
  { const original = FsArtifactStore.prototype.list;
    vi.spyOn(FsArtifactStore.prototype, "list").mockImplementation(function(this: FsArtifactStore, ...args) {
      return timed("FsArtifactStore.list", () => original.apply(this, args));
    }); }
  { const original = FsEventStore.prototype.read;
    vi.spyOn(FsEventStore.prototype, "read").mockImplementation(function(this: FsEventStore, ...args) {
      return timed("FsEventStore.read", () => original.apply(this, args));
    }); }
  const resolveNative = testRecordLeaseResolver.resolveForClient.bind(testRecordLeaseResolver);
  vi.spyOn(testRecordLeaseResolver, "resolveForClient").mockImplementation((...args) => timed("native.resolveForClient", () => resolveNative(...args)));
  const launchNative = testRecordLeaseResolver.launchForClient.bind(testRecordLeaseResolver);
  vi.spyOn(testRecordLeaseResolver, "launchForClient").mockImplementation((...args) => timed("native.launchForClient", () => launchNative(...args)));
  configureAgentRecordLeasePort({ acquire: request => timed(`native.acquire:${request.namespace}`, async () => {
    const guard = await testRecordLeasePort.acquire(request);
    return {
      write: async () => forbidden("record.write"), delete: async () => forbidden("record.delete"), quarantine: async () => forbidden("record.quarantine"),
      close: () => timed(`native.close:${request.namespace}`, () => guard.close()),
    };
  }) });
  vi.spyOn(FfmpegMediaExecutor.prototype, "execute").mockImplementation(async () => forbidden("ffmpeg.execute"));
  vi.spyOn(CompositionExecutionService.prototype, "reconcile").mockImplementation(async () => forbidden("common.reconcile"));
  vi.spyOn(CompositionExecutionService.prototype, "verify").mockImplementation(async () => forbidden("common.activeVerify"));
  vi.spyOn(TaskResourceStore.prototype, "putJson").mockImplementation(async () => forbidden("TaskResourceStore.putJson"));
  vi.spyOn(FsArtifactStore.prototype, "put").mockImplementation(async () => forbidden("FsArtifactStore.put"));
  let failure: string | undefined;
  try {
    const output = await timed("explicit.completed.verify", () => completed.verify(parent, originalOutput, new AbortController().signal));
    expect(output.final_video.digest).toBe("6918ce9a2d901ce803ba6db28c885345e3c2ae6b65db8169bd3924339e6c96d7");
    const result = await timed("explicit.entry.lookup", () => entry.lookup(parent));
    expect(result.status).toBe("succeeded");
    expect(blocked).toEqual([]);
  } catch (error) { failure = String(error); throw error; }
  finally {
    vi.restoreAllMocks();
    configureAgentRecordLeasePort(testRecordLeasePort);
    const after = await snapshot(data), originalAfter = await snapshot(original);
    await writeFile(join(packet, "after.json"), JSON.stringify(after, null, 2));
    const summary = Object.entries(Object.groupBy(spans, span => span.label)).map(([label, items]) => ({
      label, count: items!.length, inclusive_ms: items!.reduce((sum, span) => sum + (span.duration_ms ?? 0), 0),
    }));
    await writeFile(join(packet, "result.json"), JSON.stringify({ task_id: taskId, operation_id: operationId, failure, blocked,
      original_unchanged: JSON.stringify(originalBefore) === JSON.stringify(originalAfter),
      copy_unchanged: JSON.stringify(before) === JSON.stringify(after), files: Object.keys(before).length, spans, summary }, null, 2));
    expect(originalAfter).toEqual(originalBefore);
    expect(after).toEqual(before);
  }
}, 180000);
