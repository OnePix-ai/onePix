import {it,expect,vi} from "vitest";
import {cp,mkdir,rm,writeFile,readFile} from "node:fs/promises";
import {join} from "node:path";
import {FileAssetCatalogStore,FileMaterialManagementStore} from "@onepix/persistence";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeManualMaterialService} from "../../../../packages/node-engine/src/internal/utility/assets/manual-materials.js";
import {NativeAssetPackageReader} from "../../../../packages/node-engine/src/internal/utility/assets/package-reader.js";
import {NativeMaterialFileCleanup} from "../../../../packages/node-engine/src/internal/utility/assets/material-file-cleanup.js";
import {MaterialFileHost} from "../../../../packages/node-engine/src/internal/main/material-files.js";
const signal=new AbortController().signal,check=async()=>undefined;
async function setup(){
 const t=await publishedAssetFixture(),currentRoot=join(t.root,"current-workspace");await mkdir(currentRoot);await cp(join(t.scopeRoot,"onepix-output"),join(currentRoot,"onepix-output"),{recursive:true});
 const identity=await t.native.nativeSource.root(currentRoot),binding={...t.publication.root_binding,identity},store=new FileMaterialManagementStore(t.root),clock={now:()=>new Date("2026-10-28T00:00:00Z")};await new FileAssetCatalogStore(t.root).select(t.publication,t.fixture.manifest,0,signal);
 const packages=new NativeAssetPackageReader({source:t.native.nativeSource,locate:async publication=>({path:currentRoot,identity,revision:0,binding:(await t.publications.loadLocation(publication.version)).binding})}),service=new NativeManualMaterialService({root:t.root,store,artifacts:t.artifacts,workspaces:t.workspaces,clock,publisher:{complete:async()=>{throw Error("rebind must not publish");}},intents:{load:async()=>undefined},packages,rootBinding:async()=>binding,inspect:async()=>{throw Error("rebind must not call models");}}),context={actor:"user" as const,task_scope:binding.scope,operation_id:"repair_current_material",timestamp:clock.now().toISOString()};
 return{...t,currentRoot,identity,binding,store,clock,packages,service,context};
}
it("keeps metadata and maintenance available for an unbound original, then verifies and rebinds its exact closure",async()=>{
 const t=await setup();try{
 const version=t.publication.version,detail=await t.service.execute({kind:"read",version},t.context,signal,check);expect(detail).toMatchObject({kind:"detail",files_status:"root-unbound",location_revision:0,row:{name:t.fixture.manifest.name},manifest:t.fixture.manifest});
 const repaired=await t.service.execute({kind:"rebind",version,expected_location_revision:0},t.context,signal,check);expect(repaired).toEqual({kind:"rebound",version});expect(await t.service.execute({kind:"rebind",version,expected_location_revision:0},t.context,signal,check)).toEqual(repaired);
 expect(await t.service.execute({kind:"read",version},t.context,signal,check)).toMatchObject({files_status:"available",location_revision:1});expect((await t.publications.findPublication(version)).root_binding).toEqual(t.publication.root_binding);
 const opened=vi.fn(async()=>"");const host=new MaterialFileHost({root:t.root,artifacts:t.artifacts,native:t.native.nativeSource,files:{workspaceRoot:async()=>({canonical:t.currentRoot,root_identity:t.identity,revision:0})},picker:{showOpenDialog:async()=>{throw Error("no picker");}},clock:t.clock,preview:undefined,shell:{openPath:opened}});
 expect(await host.execute({kind:"open_file",scope:version.scope,version})).toEqual({kind:"opened"});expect(opened).toHaveBeenCalledWith(expect.stringContaining(t.currentRoot));
 const cleanup=new NativeMaterialFileCleanup({tasksRoot:t.tasksRoot,artifacts:t.artifacts,store:t.store,source:t.native.nativeSource,native:{removeOwnedFiles:async()=>{throw Error("plan only");}},locate:async()=>({path:t.currentRoot,identity:t.identity,revision:0}),binding:async ref=>(await t.publications.loadLocation(ref)).binding});
 const plan=await cleanup.prepare([{publication:t.publication,manifest:t.fixture.manifest}],signal);expect(plan.files.some(row=>row.root==="workspace"&&row.path.endsWith("asset-manifest.v1.json"))).toBe(true);
 const original=join(t.scopeRoot,`onepix-output/${t.publication.publication_task_id}/media/${t.publication.publication_task_id}/${t.fixture.manifest.entries[0]!.path}`);expect((await readFile(original)).length).toBe(t.fixture.manifest.entries[0]!.byte_count);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
it("never rebinds modified media or silently replaces the original location proof",async()=>{
 const t=await setup();try{const version=t.publication.version,entry=t.fixture.manifest.entries[0]!,path=join(t.currentRoot,`onepix-output/${t.publication.publication_task_id}/media/${t.publication.publication_task_id}/${entry.path}`);await writeFile(path,new Uint8Array(entry.byte_count).fill(9));
 await expect(t.service.execute({kind:"rebind",version,expected_location_revision:0},t.context,signal,check)).rejects.toThrow();expect((await t.publications.loadLocation(version)).revision).toBe(0);expect(await t.service.execute({kind:"read",version},t.context,signal,check)).toMatchObject({files_status:"root-unbound",manifest:t.fixture.manifest});
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
