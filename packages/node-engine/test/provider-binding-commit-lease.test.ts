import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../src/internal/shared/onepix-user-data-layout.js";
import {tmpdir} from "node:os";
import childProcess, { fork, type ChildProcess } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { FsWorkflowTaskBindingPersistence, type ProviderBindingCommitGuard } from "@onepix/persistence";
import { createDirectMediaProtocolBinding, createProfileFromTemplate, createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { NativeExecutionOwnership } from "../src/execution-ownership.js";
import { NativeProviderBindingCommitLease } from "../src/internal/utility/provider/binding-commit-lease.js";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });
const signal = () => new AbortController().signal;
const resources = resolve(".cache/native-fs-guard", `${process.platform}-${process.arch}`);
async function setup() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "onepix-binding-native-")));
  homes.push(home);
  const onePixRoot = join(home, ".onepix"), tasksRoot = createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).tasksRoot;
  await mkdir(tasksRoot, { recursive: true });
  const options = { onePixRoot, nativeFsGuardResourcesRoot: resources, executionMode: "development" as const };
  const owner = new NativeExecutionOwnership(options);
  const port = new NativeProviderBindingCommitLease({ tasksRoot, ownership: owner, ...options });
  return { tasksRoot, owner, port, options };
}

it("commits a provider receipt while two session/task lifetimes remain active", async () => {
  const { owner, port, tasksRoot } = await setup();
  const controller = new AbortController(), release = Promise.withResolvers<void>();
  const firstReady = Promise.withResolvers<void>(), secondReady = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  const first = owner.withSession(`task_session_${"s".repeat(26)}`, controller.signal, () =>
    owner.withTask(`task_${"s".repeat(26)}`, controller.signal, async () => {
      firstReady.resolve();
      await secondReady.promise;
      await port.withLease(tasksRoot, "direct-media-task-bindings", port.capture(), async guard => {
        await guard.verify();
        committed.resolve();
      });
      await release.promise;
    }));
  const second = owner.withSession(`task_session_${"t".repeat(26)}`, controller.signal, () =>
    owner.withTask(`task_${"t".repeat(26)}`, controller.signal, async () => {
      secondReady.resolve();
      await release.promise;
    }));
  // Observe all owned promises even when the deadline proves a liveness failure.
  const settled = Promise.allSettled([first, second]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.all([firstReady.promise, secondReady.promise]);
    await Promise.race([committed.promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(Error("receipt commit starved by execution owners")), 5_000);
    })]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    release.resolve();
    await settled;
  }
}, 20_000);
function binding(kind: "workflow" | "direct", taskId: string, index: number) {
  if (kind === "workflow") return {
    adapter: { id: "workflow-test", version: "1.0.0" }, client_id: "client_onepix",
    external_task_ref: `original-${index}`, profile_id: `provider_profile_${"b".repeat(26)}`,
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`, submitted_at: "2026-10-04T00:00:00.000Z",
    task_id: taskId, workflow_digest: "c".repeat(64),
  };
  const base = createProfileFromTemplate({ alias: "onePix binding regression", profile_id: `provider_profile_${"b".repeat(26)}`, template_id: "dashscope-media" });
  const profile = { ...base, enabled: true, credential_ref: `credential_${"b".repeat(26)}` as const };
  const model = profile.models.find(value => value.model_id === "wan2.7-image")!;
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] });
  return {
    credential_ref: profile.credential_ref, external_task_ref: `dashscope/original-${index}`, model, profile, snapshot, task_id: taskId,
    protocol: createDirectMediaProtocolBinding({ adapter: model.adapter, capability: "image", input_roles: ["reference_image"], model_id: model.model_id, model_version: model.version, operation: "dashscope-image", output_policy: "dashscope-managed", protocol: "dashscope-image-2.7-async", provider_id: model.provider_id, submission: "async-task", supports_cancel: true, version: "1.0.0" }),
  };
}
function child(request: { onePixRoot: string; kind: "workflow" | "direct"; taskId: string; hold: boolean; binding: unknown }) {
  const observer = Reflect.get(globalThis, "__onepixCliObserverModule") as unknown;
  const observerArgs = typeof observer === "string" ? ["--import", fileURLToPath(observer)] : [];
  const process = fork(fileURLToPath(new URL("./fixtures/provider-binding-commit-child.mjs", import.meta.url)), [JSON.stringify(request)], {
    execArgv: ["--experimental-transform-types", "--import", resolve("scripts/register-typescript-relative-loader.mjs"), ...observerArgs],
    stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...globalThis.process.env, NODE_OPTIONS: "" },
  });
  const messages: Array<{ type: string; code?: string }> = [], waiters: Array<() => void> = [];
  let stderr = "", stdout = "";
  process.stderr!.on("data", value => { stderr += value; if (Buffer.byteLength(stderr) > 1_048_576) process.kill(); });
  process.stdout!.on("data", value => { stdout += value; if (Buffer.byteLength(stdout) > 1_048_576) process.kill(); });
  process.on("message", value => { messages.push(value as { type: string }); for (const notify of waiters.splice(0)) notify(); });
  const closed = new Promise<number | null>((yes, no) => { process.once("error", no); process.once("close", yes); });
  async function wait(type: string) {
    for (;;) {
      if (messages.some(message => message.type === "failed")) throw Error(`original_binding_child_failed:${stderr}`);
      if (messages.some(message => message.type === type)) return;
      await Promise.race([new Promise<void>(yes => waiters.push(yes)), closed.then(() => { throw Error(`original_binding_child_closed_before_${type}:${stderr}`); })]);
    }
  }
  return { process, wait, closed, messages };
}
it.each(["workflow", "direct"] as const)("serializes real different-task %s binding commits across separate processes", async kind => {
  const context = await setup(), firstId = `task_${"a".repeat(26)}`, secondId = `task_${"b".repeat(26)}`;
  const first = child({ onePixRoot: context.options.onePixRoot, kind, taskId: firstId, hold: true, binding: binding(kind, firstId, 1) });
  let second: ReturnType<typeof child> | undefined;
  try {
    await first.wait("document-acquired");
    second = child({ onePixRoot: context.options.onePixRoot, kind, taskId: secondId, hold: false, binding: binding(kind, secondId, 2) });
    await second.wait("owner-acquired");
    await new Promise(yes => setTimeout(yes, 100));
    expect(second.messages.some(message => message.type === "document-acquired")).toBe(false);
  } finally { first.process.send({ type: "release" }); }
  expect(await first.closed).toBe(0);
  expect(await second!.closed).toBe(0);
  const path = join(context.tasksRoot, kind === "workflow" ? "workflow-task-bindings.json" : "direct-media-bindings.json");
  const document = JSON.parse(await readFile(path, "utf8")) as { bindings: Array<{ binding?: { task_id: string }; identity?: { task_id: string } }> };
  expect(document.bindings.map(value => value.binding?.task_id ?? value.identity?.task_id).sort()).toEqual([firstId, secondId]);
}, 30_000);

it("refuses stale original owners and forged commit captures after native release/reacquisition", async () => {
  const { owner, port, tasksRoot } = await setup(), task = `task_${"c".repeat(26)}`;
  let original: ProviderBindingCommitGuard | undefined;
  await owner.withTask(task, signal(), async () => { original = port.capture(); });
  await owner.withTask(task, signal(), async () => {
    await expect(port.withLease(tasksRoot, "workflow-task-bindings", original!, async () => {})).rejects.toThrow("execution_owner_expired");
    const current = port.capture();
    await expect(port.withLease(tasksRoot, "workflow-task-bindings", { ...current }, async () => {})).rejects.toThrow("binding_commit_authority_invalid");
    await port.withLease(tasksRoot, "workflow-task-bindings", current, async guard => guard.verify());
  });
  expect(() => port.capture()).toThrow("execution_owner_unavailable");
});

it.each(["owner", "helper"] as const)("preserves exact original binding bytes after real %s loss at atomic commit", async loss => {
  const { owner, port, tasksRoot } = await setup(), original = '{"schema_version":3,"bindings":[]}\n', path = join(tasksRoot, "workflow-task-bindings.json");
  await writeFile(path, original);
  const controller = new AbortController(), nativeSpawn = childProcess.spawn;
  let helper: ChildProcess | undefined, helperClosed: Promise<void> | undefined;
  childProcess.spawn = (function (command: string, ...rest: unknown[]) {
    const spawned = Reflect.apply(nativeSpawn, childProcess, [command, ...rest]) as ChildProcess;
    if (Array.isArray(rest[0]) && rest[0][0] === "lease" && rest[0].includes(join(tasksRoot, ".provider-binding-commit-leases-v1"))) {
      helper = spawned; helperClosed = new Promise(yes => spawned.once("close", () => yes()));
    }
    return spawned;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try {
    await owner.withTask(`task_${"d".repeat(26)}`, controller.signal, async () => {
      await expect(new FsWorkflowTaskBindingPersistence(tasksRoot, port).update(() => {
        if (loss === "owner") controller.abort();
        else { expect(helper).toBeDefined(); helper!.kill("SIGTERM"); }
        return { schema_version: 3, bindings: ["unowned replacement"] };
      })).rejects.toMatchObject({ code: "STORAGE_FAILED" });
      expect(await readFile(path, "utf8")).toBe(original);
    });
    await helperClosed;
  } finally { childProcess.spawn = nativeSpawn; syncBuiltinESMExports(); }
});
