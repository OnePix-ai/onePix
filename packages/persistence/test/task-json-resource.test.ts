import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { TaskResourceStore } from "../src/task-resource-store.js";
import { FsTaskStore } from "../src/task-store.js";
import { FsTaskWorkspaceStore } from "../src/task-workspace-store.js";

const roots: string[] = [];
const task = `task_${"j".repeat(26)}`, timestamp = "2026-09-08T00:00:00Z";
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "onepix-task-json-")); roots.push(root);
  await new FsTaskWorkspaceStore(root).create({ schema_version: 1, task_id: task, display_title: "Actual preview", output_policy: "global", created_at: timestamp, updated_at: timestamp });
  await new FsTaskStore(root).saveMetadata(task, { task_id: task, status: "pending", created_at: timestamp, input: { kind: "style-preview" } });
  return { root, store: new TaskResourceStore(root) };
}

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
