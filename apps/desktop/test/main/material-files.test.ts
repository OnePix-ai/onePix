import {it,expect} from "vitest";
import {mkdir,rename,writeFile,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {MaterialFileHost} from "../../../../packages/node-engine/src/internal/main/material-files.js";
import {ManagedAssetStorage} from "../../../../packages/node-engine/src/internal/shared/managed-asset-storage.js";
import {FileMaterialManagementStore,materialSourceOwnerId} from "@onepix/persistence";
it("captures selected text for an authorized project without resolving its workspace folder",async()=>{
 const t=await publishedAssetFixture();try{
 const folder=join(t.root,"user-originals");await mkdir(folder);const path=join(folder,"note.txt");await writeFile(path,"Original file");
 const project={kind:"project" as const,project_id:`project_${"p".repeat(26)}`};
 const identity=await t.native.nativeSource.root(t.tasksRoot);
 let picks=0;
 const host=new MaterialFileHost({root:t.root,artifacts:t.artifacts,native:t.native.nativeSource,
  storage:{binding:async scope=>({scope,root_id:"root_managed_assets",identity,revision:0}),locate:async()=>{throw Error("locate unavailable");}},
  authorizeScope:async scope=>{if(scope.kind!=="project"||scope.project_id!==project.project_id)throw Error("material_scope_denied");},
  picker:{showOpenDialog:async()=>{picks++;return{canceled:false,filePaths:[path]};}},clock:{now:()=>new Date("2026-10-28T00:00:00Z")},preview:undefined,shell:{openPath:async()=>""}});
 const request={kind:"pick_import" as const,scope:project,operation_id:`material_operation_${"1".repeat(32)}`};const result=await host.execute(request);
 expect(result).toMatchObject({kind:"picked",name:"note.txt",media_type:"text/plain"});expect(JSON.stringify(result)).not.toContain(folder);
 if(result.kind!=="picked")throw Error("pick missing");const stored=await new FileMaterialManagementStore(t.root).imported(result.handle);expect(stored?.record.task_id).toBe(materialSourceOwnerId(request.operation_id));expect(new TextDecoder().decode(await t.artifacts.getVerified(stored!.record))).toBe("Original file");
 expect(stored?.root_binding).toEqual({scope:project,root_id:"root_managed_assets",identity,revision:0});
 await expect(host.execute({...request,scope:{kind:"global"}})).rejects.toThrow("material_scope_denied");
 await writeFile(path,"Changed outside");expect(await host.execute(request)).toEqual(result);expect(picks).toBe(1);expect(await readFile(path,"utf8")).toBe("Changed outside");
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);

it("opens an exact managed material file and package folder after the workspace folder moves",async()=>{
 const t=await publishedAssetFixture();
 try{
  await rename(t.scopeRoot,join(t.root,"moved-workspace"));
  const storage=new ManagedAssetStorage({root:t.root,tasksRoot:t.tasksRoot,source:t.native.nativeSource,artifacts:t.artifacts});
  const paths:string[]=[];
  const host=new MaterialFileHost({
   root:t.root,artifacts:t.artifacts,native:t.native.nativeSource,storage,authorizeScope:async()=>undefined,
   picker:{showOpenDialog:async()=>{throw Error("picker must not open");}},clock:{now:()=>new Date()},
   preview:undefined,shell:{openPath:async path=>{paths.push(path);return "";}},
  });
  const {version,publication_task_id}=t.publication;
  await expect(host.execute({kind:"open_file",scope:version.scope,version,entry_id:"unknown"})).rejects.toThrow("material_entry_missing");
  await expect(host.execute({kind:"open_file",scope:{kind:"project",project_id:`project_${"q".repeat(26)}`},version})).rejects.toThrow("material_scope_denied");
  await expect(host.execute({kind:"open_file",scope:version.scope,version,entry_id:"front"})).resolves.toEqual({kind:"opened"});
  await expect(host.execute({kind:"open_folder",scope:version.scope,version})).resolves.toEqual({kind:"opened"});
  const packagePath=join(t.tasksRoot,publication_task_id);
  expect(paths).toEqual([join(packagePath,"front.png"),packagePath]);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
