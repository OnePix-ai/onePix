import {it,expect} from "vitest";
import {open,access,readFile,rename,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeWorkspaceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/workspace-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {FileMaterialManagementStore} from "@onepix/persistence";
import {NativeMaterialFileCleanup} from "../../../../packages/node-engine/src/internal/utility/assets/material-file-cleanup.js";

it("deletes only the central asset files after the old output folder has moved",async()=>{
 const t=await publishedAssetFixture();
 try {
  const detached=join(t.root,"moved-project");
  await rename(t.scopeRoot,detached);
  const native=new NativeWorkspaceClient({leaseRoot:join(t.root,"leases"),resolver:testRecordLeaseResolver});
  const cleanup=new NativeMaterialFileCleanup({tasksRoot:t.tasksRoot,artifacts:t.artifacts,store:new FileMaterialManagementStore(t.root),source:t.native.nativeSource,native});
  const signal=new AbortController().signal;
  const plan=await cleanup.prepare([{publication:t.publication,manifest:t.fixture.manifest}],signal);
  expect(plan.files.every(file=>file.root==="artifacts")).toBe(true);
  await cleanup.remove(plan,t.publication.version.scope,"delete_central_asset",signal,async()=>undefined);
  await cleanup.remove(plan,t.publication.version.scope,"delete_central_asset",signal,async()=>undefined);
  const entry=t.fixture.manifest.entries[0]!;
  const task=t.publication.publication_task_id;
  await expect(access(join(t.tasksRoot,task,entry.path))).rejects.toThrow();
  await expect(readFile(join(detached,"onepix-output",task,"media",task,entry.path)))
   .resolves.toEqual(Buffer.from(t.fixture.bytes[entry.id as keyof typeof t.fixture.bytes]));
 } finally {await rm(t.root,{recursive:true,force:true});}
},60_000);
it("removes only exact managed files and rejects legacy workspace targets and same-name replacements", async () => {
 const t = await publishedAssetFixture();
 try {
  const taskId = t.publication.publication_task_id;
  const entry = t.fixture.manifest.entries[0]!;
  const bytes = Buffer.from(t.fixture.bytes[entry.id as keyof typeof t.fixture.bytes]);
  const native = new NativeWorkspaceClient({leaseRoot:join(t.root,"leases"),resolver:testRecordLeaseResolver});
  const signal = new AbortController().signal;
  const requestFor = async (root: string, path: string) => {
   const rootIdentity = await t.native.nativeSource.root(root);
   const original = await open(join(root,path),"r");
   try {
    const identity = await t.native.nativeSource.inspect({root,rootIdentity,relativePath:path,original,kind:"file"});
    return { project_root:root,root_identity:rootIdentity,lease_id:"material-file-delete",operation_id:"d".repeat(64),
     files:[{path,identity,sha256:entry.digest,byte_count:entry.byte_count}] };
   } finally { await original.close(); }
  };

  const legacyPath = `onepix-output/${taskId}/media/${taskId}/${entry.path}`;
  const legacyRequest = await requestFor(t.scopeRoot,legacyPath);
  await expect(native.removeOwnedFiles(legacyRequest,signal)).rejects.toThrow();
  await expect(readFile(join(t.scopeRoot,legacyPath))).resolves.toEqual(bytes);

  const path = `${taskId}/${entry.path}`, target = join(t.tasksRoot,path);
  const request = await requestFor(t.tasksRoot,path);
  await native.removeOwnedFiles(request,signal);
  await expect(access(target)).rejects.toThrow();
  await native.removeOwnedFiles(request,signal);
  await writeFile(target,bytes);
  await expect(native.removeOwnedFiles(request,signal)).rejects.toThrow();
  await expect(readFile(target)).resolves.toEqual(bytes);
  await expect(native.removeOwnedFiles({...request,files:[{...request.files[0]!,path:"outside.txt"}]},signal)).rejects.toThrow();
 } finally { await rm(t.root,{recursive:true,force:true}); }
},60_000);

it("batches large asset histories within the native deletion byte limit on every retry", async () => {
 const identity = "nfi1:darwin:0000000001000004:010000040000001a:00000000000000000000000000000001";
 const tasksRoot = "/tasks";
 const task = `task_${"a".repeat(26)}`;
 const calls: Parameters<NativeWorkspaceClient["removeOwnedFiles"]>[0][] = [];
 const cleanup = new NativeMaterialFileCleanup({
  tasksRoot, artifacts: {} as never, store: new FileMaterialManagementStore("/agent"),
  source: { root: async () => identity, withFile: async () => { throw Error("unexpected read"); } },
  native: { removeOwnedFiles: async request => { calls.push(request); } },
 });
 const files = Array.from({ length: 5 }, (_, index) => ({
  root: "artifacts" as const, path: `${task}/media-${index}.mp4`, identity, sha256: "d".repeat(64), byte_count: 512 * 1024 ** 2,
 }));
 const plan = { artifact_root_identity: identity, source_operations: [], files };
 const signal = new AbortController().signal;
 for (let attempt = 0; attempt < 2; attempt++) {
  await cleanup.remove(plan, { kind: "global" }, "delete_large_asset", signal, async () => undefined);
 }
 expect(calls.map(entry => entry.files.length)).toEqual([4, 1, 4, 1]);
 expect(calls.slice(0, 2)).toEqual(calls.slice(2));
 expect(calls[0]?.operation_id).not.toBe(calls[1]?.operation_id);
});
