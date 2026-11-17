import {NativeMaterialLifecycle} from "../../../../packages/node-engine/src/internal/utility/assets/material-lifecycle.js";
import {NativeMaterialFileCleanup} from "../../../../packages/node-engine/src/internal/utility/assets/material-file-cleanup.js";
import {NativeWorkspaceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/workspace-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {expect,it} from "vitest";
import {mkdir,rm,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {FileMaterialManagementStore,FileTaskSessionStore,materialSourceOwnerId} from "@onepix/persistence";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeManualMaterialService} from "../../../../packages/node-engine/src/internal/utility/assets/manual-materials.js";
const signal=new AbortController().signal,check=async()=>undefined;
const op=(n:number)=>`material_operation_${n.toString(16).padStart(32,"0")}`;
it("publishes user text and immutable revisions without creating Agent sessions, reconciles originals and refuses stale or foreign edits",async()=>{
 const t=await publishedAssetFixture();try{
 const clock={now:()=>new Date("2026-10-28T00:00:00Z")},store=new FileMaterialManagementStore(t.root),leaseRoot=join(t.root,"manual-leases");await mkdir(leaseRoot);
 const native=new NativeWorkspaceClient({leaseRoot,resolver:testRecordLeaseResolver}),scope={kind:"global" as const},binding=await t.managedStorage.binding(scope),packages=t.managedStorage.packages;
 const options={root:t.root,store,artifacts:t.artifacts,workspaces:t.workspaces,clock,verifyStaged:t.managedStorage.verifyStaged.bind(t.managedStorage),packages,rootBinding:t.managedStorage.binding.bind(t.managedStorage),inspect:async()=>{throw Error("text must not invoke decoder");}};
 const cleanup=new NativeMaterialFileCleanup({tasksRoot:t.tasksRoot,artifacts:t.artifacts,store,source:t.native.nativeSource,native});
 let interrupt=false;const lifecycle=new NativeMaterialLifecycle({root:t.root,store,packages,workspaces:t.workspaces,rootBinding:options.rootBinding,cleanup:{prepare:cleanup.prepare.bind(cleanup),remove:async(...args:Parameters<typeof cleanup.remove>)=>{await cleanup.remove(...args);if(interrupt){interrupt=false;throw Error("interrupted after actual file removal");}}}});
 const service=new NativeManualMaterialService({...options,deletion:lifecycle.execute});const context={actor:"user" as const,task_scope:binding.scope,operation_id:"user_create",timestamp:clock.now().toISOString()},create={kind:"create" as const,operation_id:op(1),name:"Guide",description:"one",text:"# Original\nKeep exact bytes"};
 const saved=await service.execute(create,context,signal,check);if(saved.kind!=="saved")throw Error("save missing");
 const detail=await service.execute({kind:"read",version:saved.version},context,signal,check);expect(detail).toMatchObject({kind:"detail",text:create.text,row:{source:"manual",name:"Guide"}});
 const edit={kind:"edit" as const,operation_id:op(2),version:saved.version,name:"Renamed",description:"two"};const renamed=await service.execute(edit,context,signal,check);if(renamed.kind!=="saved")throw Error("edit missing");expect(renamed.version.revision).toBe(2);
 expect(await new NativeManualMaterialService(options).execute(create,context,signal,check)).toEqual(saved);
 expect(await service.execute({kind:"read",version:saved.version},context,signal,check)).toMatchObject({text:create.text,row:{name:"Guide"},current_version:renamed.version});
 expect(await service.execute({...edit,operation_id:op(3)},context,signal,check)).toEqual({kind:"rejected",reason:"revision_conflict",applied:false});
 await expect(service.execute({...edit,operation_id:op(4)}, {...context,task_scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}},signal,check)).rejects.toThrow("scope");
 const replacement=await service.execute({...edit,version:renamed.version,operation_id:op(5),text:"Replacement"},context,signal,check);expect(replacement).toMatchObject({kind:"saved",version:{revision:3}});
 const page=await service.execute({kind:"list",filter:{query:"Renamed",kind:"all",source:"all",page_size:20}},context,signal,check);expect(page).toMatchObject({kind:"page",total_count:1,items:[{name:"Renamed"}]});
 const importId=op(6),handle=`material_import_${"6".repeat(32)}`,record=await t.artifacts.put({task_id:materialSourceOwnerId(importId),path:"source.txt",kind:"document",bytes:new TextEncoder().encode("Imported source")});
 await store.capture({schema_version:1,id:handle,operation_id:importId,scope:binding.scope,root_binding:binding,record,media_type:"text/plain",display_name:"source.txt",created_at:context.timestamp},check);
 const imported=await service.execute({kind:"import",operation_id:importId,handle,name:"Import",description:"captured"},context,signal,check);if(imported.kind!=="saved")throw Error("import missing");expect(await service.execute({kind:"read",version:imported.version},context,signal,check)).toMatchObject({text:"Imported source",row:{source:"imported"}});
 await expect(service.execute({kind:"import",operation_id:op(7),handle,name:"Wrong",description:""},context,signal,check)).rejects.toThrow("import_scope");
 expect((await new FileTaskSessionStore(t.root).list()).items).toEqual([]);
 const ownerId=materialSourceOwnerId(op(1));expect(await t.tasks.loadRun(ownerId)).toBeUndefined();
 const publication=await t.publications.findPublication(saved.version);const bytes=await readFile(join(t.tasksRoot,publication.publication_task_id,"material.txt"));expect(bytes.toString()).toBe(create.text);
 await expect(readFile(join(t.scopeRoot,"onepix-output",publication.publication_task_id,"media",publication.publication_task_id,"material.txt"))).rejects.toMatchObject({code:"ENOENT"});
 const currentHead=(replacement as {kind:"saved";version:typeof saved.version}).version,selectHead=service.catalog.select.bind(service.catalog);service.catalog.select=async()=>{throw Error("simulated catalog CAS conflict");};
 await expect(service.execute({kind:"edit",operation_id:op(99),version:currentHead,name:"Unindexed candidate",description:""},context,signal,check)).rejects.toThrow("catalog CAS conflict");service.catalog.select=selectHead;
 const unindexed=(await store.operation(op(99)))!.intent!.version,unindexedTask=`task_${"w".repeat(26)}`;await t.references.addEdges([{id:"unindexed_consumer",from:{kind:"work",id:"candidate_work",scope:binding.scope,task_id:unindexedTask},to:unindexed,relation:"selected"}]);
 await expect(t.references.beginDeletion(currentHead,"unindexed_delete",check,async()=>true)).rejects.toThrow("asset_referenced");await t.references.unregisterTask(unindexedTask);
 const current=(replacement as {kind:"saved";version:typeof saved.version}).version,deleteAction={kind:"delete" as const,operation_id:op(8),version:current};
 await t.references.addEdges([{id:"old_material_live",from:{kind:"work",id:"original_work",scope:binding.scope,task_id:t.fixture.request.target_task_id},to:saved.version,relation:"selected"}]);
 expect(await lifecycle.execute(deleteAction,context,signal,check)).toMatchObject({kind:"impact",deletable:false,blocking_task_count:1});expect(await packages.open(publication,signal)).toBeDefined();
 await t.references.unregisterTask(t.fixture.request.target_task_id);interrupt=true;await expect(lifecycle.execute(deleteAction,context,signal,check)).rejects.toThrow("interrupted");
 await expect(t.references.addEdges([{id:"late_material_reference",from:{kind:"work",id:"late_work",scope:binding.scope,task_id:`task_${"z".repeat(26)}`},to:saved.version,relation:"selected"}])).rejects.toThrow("deleted");
 const restartedLifecycle=new NativeMaterialLifecycle(lifecycle.options),restartedService=new NativeManualMaterialService({...options,deletion:restartedLifecycle.execute,recoverPending:(scope,active,recheck)=>restartedLifecycle.recoverPending(scope,active,recheck)});
 await restartedService.execute({kind:"list",filter:{query:"Renamed",kind:"all",source:"all",page_size:20}},context,signal,check);expect(await restartedService.execute({kind:"operation",operation_id:deleteAction.operation_id},context,signal,check)).toMatchObject({kind:"deleted",asset_id:current.asset_id});
 expect(await lifecycle.execute(deleteAction,context,signal,check)).toMatchObject({kind:"deleted",asset_id:current.asset_id});expect(await lifecycle.execute(deleteAction,context,signal,check)).toMatchObject({kind:"deleted"});
 await expect(readFile(join(t.tasksRoot,publication.publication_task_id,"material.txt"))).rejects.toThrow();
 expect((await service.execute({kind:"list",filter:{query:"Renamed",kind:"all",source:"all",page_size:20}},context,signal,check))).toMatchObject({total_count:0});
 const {readOnlyAssetRecord}=await import("../../../../packages/persistence/src/asset-evidence-read.js");const retired=await readOnlyAssetRecord(t.root,"manual-materials-v1",op(1),raw=>raw as {id:string;action?:unknown},raw=>raw.id);expect(retired).not.toHaveProperty("action");expect(await service.execute({kind:"operation",operation_id:op(1)},context,signal,check)).toMatchObject({kind:"deleted",asset_id:current.asset_id});expect(await service.execute(create,context,signal,check)).toMatchObject({kind:"deleted",asset_id:current.asset_id});await expect(service.execute({...create,text:"Changed nonce payload"},context,signal,check)).rejects.toThrow("operation_conflict");
 expect((await t.reader.open(t.publication,signal)).asset.asset_id).toBe("cup");expect(new TextDecoder().decode(await t.artifacts.getVerified(record))).toBe("Imported source");
 }finally{await rm(t.root,{recursive:true,force:true});}
},180_000);
it("fences a legacy manual mutation and authenticates central staged bytes before committing",async()=>{
 const t=await publishedAssetFixture();try{
 const clock={now:()=>new Date("2026-10-28T00:00:00Z")},store=new FileMaterialManagementStore(t.root),scope={kind:"global" as const},context={actor:"user" as const,task_scope:scope,operation_id:"user_create",timestamp:clock.now().toISOString()};
 const create={kind:"create" as const,operation_id:op(801),name:"Guide",description:"",text:"Exact text"};
 const legacy={...create,operation_id:op(800)};
 await store.reserve({id:legacy.operation_id,scope,root_binding:t.publication.root_binding,action:legacy,user_operation_id:context.operation_id,created_at:context.timestamp},check);
 let corrupt=true,path:string|undefined;
 const service=new NativeManualMaterialService({root:t.root,store,clock,artifacts:t.artifacts,workspaces:t.workspaces,packages:t.managedStorage.packages,rootBinding:t.managedStorage.binding.bind(t.managedStorage),inspect:async()=>{throw Error("unexpected decoder");},verifyStaged:async(intent,active)=>{
  path=join(t.tasksRoot,intent.publication_task_id,"material.txt");
  if(corrupt)await writeFile(path,"Other text");
  await t.managedStorage.verifyStaged(intent,active);
 }});
 await expect(service.execute(legacy,context,signal,check)).rejects.toThrow("asset_publication_requires_new_operation");
 expect((await store.operation(legacy.operation_id))?.intent).toBeUndefined();
 await expect(service.execute(create,context,signal,check)).rejects.toThrow("asset_package_changed");
 const intent=(await store.operation(create.operation_id))!.intent!;
 expect((await service.publications.load(intent.operation_id))?.receipt).toBeUndefined();
 expect(await service.publications.hasManagedEvidence(intent)).toBe(false);
 expect((await service.catalog.list(scope)).entries).toEqual([]);
 corrupt=false;
 await writeFile(path!,create.text);
 const saved=await service.execute(create,context,signal,check);
 expect(saved).toMatchObject({kind:"saved",version:intent.version});
 expect(await service.publications.hasManagedEvidence(intent)).toBe(true);
 expect(await service.execute({kind:"read",version:intent.version},context,signal,check)).toMatchObject({files_status:"available",text:create.text});
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);

it("recovers a fenced legacy delete against central bytes, preserving the legacy workspace copy",async()=>{
 const t=await publishedAssetFixture();try{
  const clock={now:()=>new Date("2026-10-28T00:00:00Z")},store=new FileMaterialManagementStore(t.root),leaseRoot=join(t.root,"legacy-delete-leases");await mkdir(leaseRoot);
  const native=new NativeWorkspaceClient({leaseRoot,resolver:testRecordLeaseResolver}),cleanup=new NativeMaterialFileCleanup({tasksRoot:t.tasksRoot,artifacts:t.artifacts,store,source:t.native.nativeSource,native});
  const {version,publication_task_id}=t.publication,scope=version.scope,binding=await t.managedStorage.binding(scope);
  const context={actor:"user" as const,task_scope:scope,operation_id:"user_delete",timestamp:clock.now().toISOString()},action={kind:"delete" as const,operation_id:op(900),version};
  let wrongRoot=false;
  const lifecycle=new NativeMaterialLifecycle({root:t.root,store,packages:t.managedStorage.packages,workspaces:t.workspaces,rootBinding:async()=>wrongRoot?{...binding,identity:t.publication.root_binding.identity}:binding,cleanup});
  await lifecycle.catalog.select(t.publication,t.fixture.manifest,0,signal);
  await store.reserve({id:action.operation_id,scope,root_binding:t.publication.root_binding,action,user_operation_id:context.operation_id,created_at:context.timestamp},check);
  const plan=await cleanup.prepare([{publication:t.publication,manifest:t.fixture.manifest}],signal);
  const workspacePath=`onepix-output/${publication_task_id}/media/${publication_task_id}/front.png`;
  const centralPath=join(t.tasksRoot,publication_task_id,"front.png"),workspaceFile=join(t.scopeRoot,workspacePath),originalBytes=await readFile(workspaceFile);
  const file=plan.files.find(row=>row.path.endsWith("/front.png"))!;
  await store.retainDeletion(action.operation_id,{...plan,files:[{...file,root:"workspace",path:workspacePath},...plan.files]},check);
  await expect(lifecycle.execute(action,context,signal,check)).rejects.toThrow("material_deletion_requires_new_operation");
  await expect(lifecycle.recoverPending(scope,signal,check)).resolves.toBe(0);
  expect(await readFile(centralPath)).toEqual(originalBytes);
  await t.references.beginDeletion(version,action.operation_id,check);
  wrongRoot=true;
  await expect(lifecycle.execute(action,context,signal,check)).rejects.toThrow("material_deletion_root_changed");
  expect(await readFile(centralPath)).toEqual(originalBytes);
  wrongRoot=false;
  expect(await lifecycle.execute(action,context,signal,check)).toMatchObject({kind:"deleted",operation_id:action.operation_id});
  await expect(readFile(centralPath)).rejects.toMatchObject({code:"ENOENT"});
  expect(await readFile(workspaceFile)).toEqual(originalBytes);
  expect((await store.operation(action.operation_id))?.deletion?.files.some(row=>row.root==="workspace")).toBe(true);
  expect(await lifecycle.execute(action,context,signal,check)).toMatchObject({kind:"deleted",operation_id:action.operation_id});
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
