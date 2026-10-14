import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, writeFile, rename, mkdir, link } from "node:fs/promises";
import * as fs from "node:fs/promises";
import * as atomicJson from "../src/atomic-json.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DirectoryGuard } from "../src/atomic-json.js";
import { TaskResourceStore } from "../src/task-resource-store.js";
import { FsTaskStore } from "../src/task-store.js";
import { FsTaskWorkspaceStore } from "../src/task-workspace-store.js";

const roots: string[] = [];
const task = `task_${"j".repeat(26)}`, timestamp = "2026-09-08T00:00:00Z";
vi.mock("node:fs/promises", async importActual => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-json-"))); roots.push(root);
  await new FsTaskWorkspaceStore(root).create({ schema_version: 1, task_id: task, display_title: "Actual preview", output_policy: "global", created_at: timestamp, updated_at: timestamp });
  await new FsTaskStore(root).saveMetadata(task, { task_id: task, status: "pending", created_at: timestamp, input: { kind: "style-preview" } });
  return { root, store: new TaskResourceStore(root) };
}

it("returns the fully validated original JSON snapshot without opening its file a second time", async () => {
  const test = await setup(), ref = await test.store.putJson(task, { content: "original 一素", amount: 1 });
  const path = join(test.root, task, "resources", `j${ref.digest.slice(0, 58)}.json`), bytes = await readFile(path);
  const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).open;
  let opened = false;
  const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[0] === path) {
      if (opened) throw Error("original_snapshot_reopened");
      opened = true;
    }
    return actual(...args);
  });
  try {
    const result = await new TaskResourceStore(test.root).resolve(ref);
    expect(opened).toBe(true); expect(Buffer.from(result.bytes)).toEqual(bytes);
    expect(createHash("sha256").update(result.bytes).digest("hex")).toBe(ref.digest);
    expect(await readFile(path)).toEqual(bytes);
  } finally { spy.mockRestore(); }
});

it("returns original JSON bytes including whitespace and numeric spelling rather than serialized parsed values", async () => {
  const test = await setup(), directory = join(test.root, task), bytes = Buffer.from('{ "z": 1.0, "a": "一素" }\n');
  await writeFile(join(directory, "original.json"), bytes);
  const api = atomicJson as unknown as { readCreateOnlyAtomicJsonBytes: (directory: string, name: string, parse: (value: unknown) => unknown) => Promise<{ value: unknown; bytes: Uint8Array } | undefined> };
  expect(api.readCreateOnlyAtomicJsonBytes).toBeTypeOf("function");
  const result = await api.readCreateOnlyAtomicJsonBytes(directory, "original.json", value => value);
  expect(result?.value).toEqual({ z: 1, a: "一素" }); expect(Buffer.from(result!.bytes)).toEqual(bytes);
  expect(result!.bytes).not.toEqual(Buffer.from(JSON.stringify(result!.value)));
});

it("retains original create-only link recovery for JSON snapshots", async () => {
  const test = await setup(), ref = await test.store.putJson(task, { content: "original" });
  const directory = join(test.root, task, "resources"), name = `j${ref.digest.slice(0, 58)}.json`;
  const path = join(directory, name), temporary = join(directory, `.${name}.create-00.tmp`), bytes = await readFile(path);
  await link(path, temporary);
  const result = await new TaskResourceStore(test.root).resolve(ref);
  expect(Buffer.from(result.bytes)).toEqual(bytes); expect((await lstat(path)).nlink).toBe(1);
  await expect(lstat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["cancelled", "replaced-directory"] as const)("refuses a JSON snapshot when its original read is %s", async mode => {
  const test = await setup(), ref = await test.store.putJson(task, { content: "original" });
  const directory = join(test.root, task, "resources"), name = `j${ref.digest.slice(0, 58)}.json`, path = join(directory, name);
  const bytes = await readFile(path), controller = new AbortController(), cancelled = Error("original_json_read_cancelled");
  const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).open;
  let changed = false;
  const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await actual(...args);
    if (args[0] === path && !changed) {
      changed = true;
      if (mode === "cancelled") controller.abort(cancelled);
      else { await rename(directory, `${directory}-preserved`); await mkdir(directory); await writeFile(path, bytes); }
    }
    return handle;
  });
  try {
    const read = new TaskResourceStore(test.root).resolve(ref, controller.signal);
    if (mode === "cancelled") await expect(read).rejects.toBe(cancelled);
    else await expect(read).rejects.toThrow();
    expect(changed).toBe(true); expect(await readFile(path)).toEqual(bytes);
    if (mode === "replaced-directory") expect(await readFile(join(`${directory}-preserved`, name))).toEqual(bytes);
  } finally { spy.mockRestore(); }
});

it.each([
  Buffer.from('{"content":1,"content":2}\n'),
  Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125]),
  Buffer.from('{"content":"' + "x".repeat(1_000_001) + '"}\n'),
])("rejects invalid JSON bytes even when their current resource size and digest match", async bytes => {
  const test = await setup(), ref = await test.store.putJson(task, { content: "original" });
  const directory = join(test.root, task, "resources"), oldPath = join(directory, `j${ref.digest.slice(0, 58)}.json`);
  const digest = createHash("sha256").update(bytes).digest("hex"), path = join(directory, `j${digest.slice(0, 58)}.json`);
  await rename(oldPath, `${oldPath}-preserved`); await writeFile(path, bytes);
  const manifestPath = join(test.root, task, "task-resources.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.resources[0].digest = digest; manifest.resources[0].size = bytes.length;
  await writeFile(manifestPath, JSON.stringify(manifest));
  await expect(new TaskResourceStore(test.root).resolve({ ...ref, digest })).rejects.toThrow();
  expect(await readFile(path)).toEqual(bytes);
});

it("publishes task-owned JSON bytes and resolves the same exact ref after restart and reordered-object replay", async () => {
  const test = await setup();
  const value = { schema_version: 1, content: '一素 <&> "光" \\', bounds: [{ x: 22, y: 50, width: 232.3515625, height: 86.5 }] };
  const ref = await test.store.putJson(task, value);
  const read = await new TaskResourceStore(test.root).resolve(ref);
  expect(read.mediaType).toBe("application/json");
  expect(JSON.parse(new TextDecoder().decode(read.bytes))).toEqual(value);
  expect(createHash("sha256").update(read.bytes).digest("hex")).toBe(ref.digest);
  expect(await new TaskResourceStore(test.root).putJson(task, { bounds: value.bounds, content: value.content, schema_version: 1 })).toEqual(ref);
  expect(ref.task_id).toBe(task);
  expect(ref.id).toMatch(/^res_[a-z0-9]{26}$/u);
  expect(await readdir(join(test.root, task, "resources"))).toHaveLength(1);
});

it("replays committed JSON without directory writes and rechecks its current bytes", async () => {
  const test = await setup(), value = { schema_version: 1, observed: "original" };
  const reference = await test.store.putJson(task, value);
  const manifest = await readFile(join(test.root, task, "task-resources.json"));
  const resources = join(test.root, task, "resources"), [name] = await readdir(resources);
  const path = join(resources, name!), bytes = await readFile(path);
  const sync = vi.spyOn(DirectoryGuard.prototype, "sync");
  try {
    expect(await new TaskResourceStore(test.root).putJson(task, value)).toEqual(reference);
    expect(sync).not.toHaveBeenCalled();
    expect(await readFile(join(test.root, task, "task-resources.json"))).toEqual(manifest);
    await writeFile(path, bytes.toString().replace("original", "tampered"));
    await expect(new TaskResourceStore(test.root).putJson(task, value)).rejects.toThrow();
    expect(await readFile(path)).not.toEqual(bytes);
  } finally { sync.mockRestore(); }
});

it("does not recreate missing committed JSON directories during replay", async () => {
  const test = await setup(), value = { schema_version: 1, observed: "original" };
  await test.store.putJson(task, value);
  const resources = join(test.root, task, "resources");
  await rm(resources, { recursive: true });
  await expect(new TaskResourceStore(test.root).putJson(task, value)).rejects.toThrow();
  await expect(lstat(resources)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recovers exact orphan JSON after manifest publication failure without rewriting its bytes", async () => {
  const test = await setup();
  const interrupted = new TaskResourceStore(test.root, { hooks: { beforeJsonManifest: async () => { throw new Error("interrupted before manifest"); } } });
  await expect(interrupted.putJson(task, { schema_version: 1, measured: true })).rejects.toThrow();
  const orphanFiles = await readdir(join(test.root, task, "resources"));
  expect(orphanFiles).toHaveLength(1);
  const orphan = await readFile(join(test.root, task, "resources", orphanFiles[0]!));
  const ref = await test.store.putJson(task, { schema_version: 1, measured: true });
  const resolved = await test.store.resolve(ref);
  expect(JSON.parse(new TextDecoder().decode(resolved.bytes))).toEqual({ schema_version: 1, measured: true });
  const files = await readdir(join(test.root, task, "resources"));
  expect(files).toHaveLength(1);
  const path = join(test.root, task, "resources", files[0]!);
  const original = await readFile(path);
  expect(original).toEqual(orphan);
  await writeFile(path, original.toString().replace("true", "null"));
  await expect(test.store.resolve(ref)).rejects.toThrow();
  await expect(test.store.putJson(task, { schema_version: 1, measured: true })).rejects.toThrow();
});

it("requires a persisted task and rejects cancelled, oversized and accessor-bearing JSON before publication", async () => {
  const test = await setup();
  await expect(test.store.putJson(`task_${"z".repeat(26)}`, { x: 1 })).rejects.toThrow();
  await expect(test.store.putJson(task, { x: 1 }, AbortSignal.abort(new Error("cancelled")))).rejects.toThrow("cancelled");
  await expect(test.store.putJson(task, { content: "x".repeat(1_000_001) })).rejects.toThrow();
  let reads = 0;
  await expect(test.store.putJson(task, { get content() { reads++; return "substituted"; } })).rejects.toThrow();
  expect(reads).toBe(0);
  expect(await readdir(join(test.root, task))).toEqual(expect.arrayContaining(["metadata.json", "workspace.json"]));
  expect(await readdir(join(test.root, task))).not.toContain("task-resources.json");
});

it("rechecks trusted work authority at JSON manifest publication and retains observed orphan bytes",async()=>{
 const test=await setup();let revoked=false;
 const store=new TaskResourceStore(test.root,{hooks:{beforeJsonManifest:async()=>{revoked=true;}}});
 await expect(store.putJson(task,{schema_version:1,observed:"actual"},new AbortController().signal,async()=>{if(revoked)throw Error("work_revoked");})).rejects.toThrow();
 expect(await readdir(join(test.root,task))).not.toContain("task-resources.json");
 expect(await readdir(join(test.root,task,"resources"))).toHaveLength(1);
});
