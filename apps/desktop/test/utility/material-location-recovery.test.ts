import {it,expect,vi} from "vitest";
import {access,rm,unlink,rename,readFile} from "node:fs/promises";
import {join} from "node:path";
import {FileAssetCatalogStore,FileMaterialManagementStore} from "@onepix/persistence";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeManualMaterialService} from "../../../../packages/node-engine/src/internal/utility/assets/manual-materials.js";
import {NativeMaterialFileCleanup} from "../../../../packages/node-engine/src/internal/utility/assets/material-file-cleanup.js";
import {MaterialFileHost} from "../../../../packages/node-engine/src/internal/main/material-files.js";
const signal=new AbortController().signal,check=async()=>undefined;
async function setup(){
 const t=await publishedAssetFixture(),store=new FileMaterialManagementStore(t.root),clock={now:()=>new Date("2026-10-28T00:00:00Z")};
 await new FileAssetCatalogStore(t.root).select(t.publication,t.fixture.manifest,0,signal);
 const service=new NativeManualMaterialService({root:t.root,store,artifacts:t.artifacts,workspaces:t.workspaces,clock,verifyStaged:async()=>{throw Error("read must not publish");},packages:t.managedStorage.packages,rootBinding:t.managedStorage.binding.bind(t.managedStorage),inspect:async()=>{throw Error("read must not call a decoder");}}),context={actor:"user" as const,task_scope:t.publication.version.scope,operation_id:"read_current_material",timestamp:clock.now().toISOString()};
 return{...t,store,clock,service,context};
}
it("opens a migrated material from managed storage after its original folder is moved",async()=>{
 const t=await setup();try{
 const version=t.publication.version;
 const moved=join(t.root,"moved-project");
 await rename(t.scopeRoot,moved);
 expect(await t.service.execute({kind:"read",version},t.context,signal,check)).toMatchObject({files_status:"available"});
 expect(await t.publications.findPublication(version)).toEqual(t.publication);
 const opened=vi.fn(async()=>"");const host=new MaterialFileHost({root:t.root,artifacts:t.artifacts,native:t.native.nativeSource,storage:t.managedStorage,authorizeScope:async()=>undefined,picker:{showOpenDialog:async()=>{throw Error("no picker");}},clock:t.clock,preview:undefined,shell:{openPath:opened}});
 expect(await host.execute({kind:"open_file",scope:version.scope,version})).toEqual({kind:"opened"});expect(opened).toHaveBeenCalledWith(expect.stringContaining(t.tasksRoot));
 const cleanup=new NativeMaterialFileCleanup({tasksRoot:t.tasksRoot,artifacts:t.artifacts,store:t.store,source:t.native.nativeSource,native:{removeOwnedFiles:async()=>{throw Error("plan only");}}});
 const plan=await cleanup.prepare([{publication:t.publication,manifest:t.fixture.manifest}],signal);expect(plan.files.every(row=>row.root==="artifacts")).toBe(true);
 const original=join(moved,`onepix-output/${t.publication.publication_task_id}/media/${t.publication.publication_task_id}/${t.fixture.manifest.entries[0]!.path}`);expect((await readFile(original)).length).toBe(t.fixture.manifest.entries[0]!.byte_count);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
it("reports missing managed bytes without restoring them from the original folder",async()=>{
 const t=await setup();try{
  const version=t.publication.version,entry=t.fixture.manifest.entries[0]!,path=join(t.scopeRoot,`onepix-output/${t.publication.publication_task_id}/media/${t.publication.publication_task_id}/${entry.path}`),managedPath=join(t.tasksRoot,t.publication.publication_task_id,entry.path);
  const original=await readFile(path);
  await unlink(managedPath);
  expect(await t.service.execute({kind:"read",version},t.context,signal,check)).toMatchObject({files_status:"missing",manifest:t.fixture.manifest});
  await expect(access(managedPath)).rejects.toMatchObject({code:"ENOENT"});
  expect(await readFile(path)).toEqual(original);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
