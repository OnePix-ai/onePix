import {it,expect} from "vitest";
import {open,access,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeWorkspaceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/workspace-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
it("removes only the exact admitted immutable file and reconciles absence without touching same-name replacements",async()=>{
 const t=await publishedAssetFixture();try{
 const path=`onepix-output/${t.publication.publication_task_id}/media/${t.publication.publication_task_id}/${t.fixture.manifest.entries[0]!.path}`,target=join(t.scopeRoot,path),entry=t.fixture.manifest.entries[0]!,original=await open(target,"r");let identity="";try{identity=await t.native.nativeSource.inspect({root:t.scopeRoot,rootIdentity:t.native.globalRootIdentity,relativePath:path,original,kind:"file"});}finally{await original.close();}
 const native=new NativeWorkspaceClient({leaseRoot:join(t.root,"leases"),resolver:testRecordLeaseResolver}),request={project_root:t.scopeRoot,root_identity:t.native.globalRootIdentity,lease_id:"material-file-delete",operation_id:"d".repeat(64),files:[{path,identity,sha256:entry.digest,byte_count:entry.byte_count}]},signal=new AbortController().signal;
 await expect(native.removeOwnedFiles(request,signal)).resolves.toBeUndefined();await expect(access(target)).rejects.toThrow();await expect(native.removeOwnedFiles(request,signal)).resolves.toBeUndefined();
 await writeFile(target,t.fixture.bytes[entry.id as keyof typeof t.fixture.bytes]);await expect(native.removeOwnedFiles(request,signal)).rejects.toThrow();await expect(access(target)).resolves.toBeUndefined();
 await expect(native.removeOwnedFiles({...request,files:[{...request.files[0]!,path:"outside.txt"}]},signal)).rejects.toThrow();
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
