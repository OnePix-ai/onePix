import {expect,it} from "vitest";
import {mkdir,rm,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {FileMaterialManagementStore,FsProjectOutputIntentStore,FsProjectRepository,FileTaskSessionStore,materialSourceOwnerId} from "@onepix/persistence";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeManualMaterialService} from "../../../../packages/node-engine/src/internal/utility/assets/manual-materials.js";
import {AssetPublicationWorkspaceOwner} from "../../../../packages/node-engine/src/internal/utility/assets/publication-owner.js";
import {ProjectOutputPublisher} from "../../../../packages/node-engine/src/internal/utility/project-output-publisher.js";
import {NativeFsGuardClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "../../../../packages/node-engine/src/internal/native-fs-guard/startup.js";
const signal=new AbortController().signal,check=async()=>undefined;
const op=(n:number)=>`material_operation_${n.toString(16).padStart(32,"0")}`;
it("publishes user text and immutable revisions without creating Agent sessions, reconciles originals and refuses stale or foreign edits",async()=>{
 const t=await publishedAssetFixture();try{
 const clock={now:()=>new Date("2026-10-28T00:00:00Z")},store=new FileMaterialManagementStore(t.root),intents=new FsProjectOutputIntentStore(t.tasksRoot,clock),leaseRoot=join(t.root,"manual-leases");await mkdir(leaseRoot);
 let service:NativeManualMaterialService;const owner=new AssetPublicationWorkspaceOwner({store:t.publications,workspaces:t.workspaces,verify:intent=>service.verifyIntent(intent)}),target=nativeFsGuardTarget(process.platform,process.arch);
 const publisher=new ProjectOutputPublisher({artifacts:t.artifacts,workspaces:t.workspaces,projects:new FsProjectRepository(join(t.root,"projects")),intents,globalWorkspaceRoot:t.scopeRoot,globalRootIdentity:async()=>t.native.globalRootIdentity,outputOwner:{resolve:async id=>{const value=await owner.resolve(id);if(!value)throw Error("missing owner");return value;}},nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",target),target})});
 const binding={scope:{kind:"global" as const},root_id:"root_global",identity:t.native.globalRootIdentity,revision:0},options={root:t.root,store,artifacts:t.artifacts,workspaces:t.workspaces,clock,publisher,intents,packages:t.reader,rootBinding:async()=>binding,inspect:async()=>{throw Error("text must not invoke decoder");}};
 service=new NativeManualMaterialService(options);const context={actor:"user" as const,task_scope:binding.scope,operation_id:"user_create",timestamp:clock.now().toISOString()},create={kind:"create" as const,operation_id:op(1),name:"Guide",description:"one",text:"# Original\nKeep exact bytes"};
 const saved=await service.execute(create,context,signal,check);if(saved.kind!=="saved")throw Error("save missing");
 const detail=await service.execute({kind:"read",version:saved.version},context,signal,check);expect(detail).toMatchObject({kind:"detail",text:create.text,row:{source:"manual",name:"Guide"}});
 const edit={kind:"edit" as const,operation_id:op(2),version:saved.version,name:"Renamed",description:"two"};const renamed=await service.execute(edit,context,signal,check);if(renamed.kind!=="saved")throw Error("edit missing");expect(renamed.version.revision).toBe(2);
 expect(await new NativeManualMaterialService(options).execute(create,context,signal,check)).toEqual(saved);
 expect(await service.execute({kind:"read",version:saved.version},context,signal,check)).toMatchObject({text:create.text,row:{name:"Guide"},current_version:renamed.version});
 await expect(service.execute({...edit,operation_id:op(3)},context,signal,check)).rejects.toThrow("head_conflict");
 await expect(service.execute({...edit,operation_id:op(4)}, {...context,task_scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}},signal,check)).rejects.toThrow("scope");
 const replacement=await service.execute({...edit,version:renamed.version,operation_id:op(5),text:"Replacement"},context,signal,check);expect(replacement).toMatchObject({kind:"saved",version:{revision:3}});
 const page=await service.execute({kind:"list",filter:{query:"Renamed",kind:"all",source:"all",page_size:20}},context,signal,check);expect(page).toMatchObject({kind:"page",total_count:1,items:[{name:"Renamed"}]});
 const importId=op(6),handle=`material_import_${"6".repeat(32)}`,record=await t.artifacts.put({task_id:materialSourceOwnerId(importId),path:"source.txt",kind:"document",bytes:new TextEncoder().encode("Imported source")});
 await store.capture({schema_version:1,id:handle,operation_id:importId,scope:binding.scope,root_binding:binding,record,media_type:"text/plain",display_name:"source.txt",created_at:context.timestamp},check);
 const imported=await service.execute({kind:"import",operation_id:importId,handle,name:"Import",description:"captured"},context,signal,check);if(imported.kind!=="saved")throw Error("import missing");expect(await service.execute({kind:"read",version:imported.version},context,signal,check)).toMatchObject({text:"Imported source",row:{source:"imported"}});
 await expect(service.execute({kind:"import",operation_id:op(7),handle,name:"Wrong",description:""},context,signal,check)).rejects.toThrow("import_scope");
 expect((await new FileTaskSessionStore(t.root).list()).items).toEqual([]);
 const ownerId=materialSourceOwnerId(op(1));expect(await t.tasks.loadRun(ownerId)).toBeUndefined();
 const publication=await t.publications.findPublication(saved.version);const bytes=await readFile(join(t.scopeRoot,`onepix-output/${publication.publication_task_id}/media/${publication.publication_task_id}/material.txt`));expect(bytes.toString()).toBe(create.text);
 }finally{await rm(t.root,{recursive:true,force:true});}
},180_000);
