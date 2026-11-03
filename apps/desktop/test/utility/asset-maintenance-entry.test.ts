import {expect,it} from "vitest";
import {z} from "zod";
import {mkdir,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {PNG} from "pngjs";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {assetFixtureByteHash,assetFixtureHash} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {productEntryNativeFixture} from "../../../../tests/support/product-entry-native-fixture.js";
import {loadCurrentScriptToVideoSkill} from "../../../../tests/support/current-planning-skill.js";
import {FileTaskSessionStore,FsProjectRepository,TaskResourceStore,FileAssetCatalogStore,FsProjectOutputIntentStore,FsHistoryDeletion} from "@onepix/persistence";
import {assetWorkspaceCommandSchema,type CreationJournalEventV2} from "@onepix/agent-contracts";
import type {AssetVersionRefV1,ResourceRef} from "@onepix/domain";
import {ProjectFileService} from "../../src/main/project-file-service.js";
import {ProjectPreviewProtocol} from "../../src/main/project-preview-protocol.js";
import {WorkspaceAuthority} from "../../src/main/workspace-authority.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {DesktopCreationRunnerFactory,type CreationResourceExecution} from "../../src/utility/task-session/creation-runner-factory.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {createCreatorAssetCommands} from "../../../../packages/node-engine/src/internal/utility/assets/commands.js";
import {NativeAssetCommandFlows} from "../../../../packages/node-engine/src/internal/utility/assets/command-flows.js";
import {AssetPublicationWorkspaceOwner} from "../../../../packages/node-engine/src/internal/utility/assets/publication-owner.js";
import {NativeAssetPackageReader} from "../../../../packages/node-engine/src/internal/utility/assets/package-reader.js";
import {AssetRetentionOwner} from "../../../../packages/node-engine/src/internal/utility/assets/retention-owner.js";
import {createNativeAssetMediaInspector} from "../../../../packages/node-engine/src/internal/utility/assets/media-inspector.js";
import {ProjectOutputPublisher} from "../../../../packages/node-engine/src/internal/utility/project-output-publisher.js";
import {NativeFsGuardClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "../../../../packages/node-engine/src/internal/native-fs-guard/startup.js";
const forbidden=():never=>{throw Error("unrelated paid effect");};
const png=(size:number)=>{const image=new PNG({width:size,height:size});image.data.fill(255);return PNG.sync.write(image);};
it("maintains immutable assets through creator/native authority and retains exact results after source history deletion",async()=>{
 const t=await publishedAssetFixture(fixture=>{fixture.bytes.front=new Uint8Array(png(2));const front=fixture.manifest.entries.find(row=>row.id==="front")!;front.digest=assetFixtureByteHash(fixture.bytes.front);front.byte_count=fixture.bytes.front.length;front.metadata={kind:"image",width:2,height:2};fixture.publication.version={...fixture.manifest.asset,digest:assetFixtureHash(fixture.manifest)};}),media=await harness(),signal=AbortSignal.timeout(600_000);
 try{
  const clock={now:()=>new Date("2026-10-20T00:00:00Z")},resources=new TaskResourceStore(t.tasksRoot),projects=new FsProjectRepository(join(t.root,"projects")),metadata=new FileTaskSessionStore(t.root),projectId=`project_${"a".repeat(26)}`,projectPath=join(t.root,"project");
  await mkdir(projectPath);const projectNative=await productEntryNativeFixture(projectPath);await projects.create({schema_version:1,project_id:projectId,display_name:"Project",root_path:projectPath,root_identity:projectNative.globalRootIdentity,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
  await new FileAssetCatalogStore(t.root).select(t.publication,t.fixture.manifest,0,signal);
  const files=new ProjectFileService({...t.native,globalWorkspaceRoot:t.scopeRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({...t.native,globalWorkspaceRoot:t.scopeRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}}),authority=new WorkspaceAuthority({root:t.root,tasksRoot:t.tasksRoot,files,now:()=>clock.now().getTime()});
  const entry=new DesktopCreationEntry({root:t.root,sourceTasksRoot:t.tasksRoot,clock,metadata,tasks:t.tasks,workspaces:t.workspaces,artifacts:t.artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}}),service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}}),intents=new FsProjectOutputIntentStore(t.tasksRoot,clock);
  const reader=new NativeAssetPackageReader({source:t.native.nativeSource,locate:async publication=>publication.version.scope.kind==="global"?{path:t.scopeRoot,identity:t.native.globalRootIdentity,revision:0}:{path:projectPath,identity:projectNative.globalRootIdentity,revision:0}});
  let flows:NativeAssetCommandFlows;const owner=new AssetPublicationWorkspaceOwner({store:t.publications,workspaces:t.workspaces,verify:intent=>flows.verifyIntent(intent)}),leaseRoot=join(t.root,"maintenance-leases");await mkdir(leaseRoot);
  const publisher=new ProjectOutputPublisher({artifacts:t.artifacts,workspaces:t.workspaces,projects,intents,globalWorkspaceRoot:t.scopeRoot,globalRootIdentity:async()=>t.native.globalRootIdentity,outputOwner:{resolve:async task=>{const value=await owner.resolve(task);if(!value)throw Error("missing_asset_owner");return value;}},nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",nativeFsGuardTarget(process.platform,process.arch)),target:nativeFsGuardTarget(process.platform,process.arch)})});
  let inspections=0;flows=new NativeAssetCommandFlows({root:t.root,resources,artifacts:t.artifacts,packages:reader,workspaces:t.workspaces,clock,publisher,intents,admit:(request,active)=>authority.assetAdmission(request,active),inspect:async(...args)=>{inspections++;return createNativeAssetMediaInspector({artifacts:t.artifacts,runtime:async()=>media.runtime,utilityRoot:media.root})(...args);}});
  const id=`task_session_${"m".repeat(26)}`;await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"m".repeat(26)}`,display_title:"Maintain assets",output_policy:"project",project_id:projectId,creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:30,cost_policy:{kind:"unknown_allowed"}}}});
  let step=0,copied:AssetVersionRefV1|undefined,edited:AssetVersionRefV1|undefined,logo:AssetVersionRefV1|undefined,replaced:AssetVersionRefV1|undefined,foreign:AssetVersionRefV1|undefined,replacement:ResourceRef|undefined,execution:CreationResourceExecution|undefined,taskId="";
  const command=(operation:string,input:unknown)=>({schema_version:2 as const,type:"command" as const,tool:{id:`assets.${operation}`,version:"1.0.0" as const},input:z.json().parse(input),assistant_message:operation});
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as {publication?:{version:AssetVersionRefV1}};if(value?.publication){const version=value.publication.version;if(version.asset_id==="copied_cup"){if(version.revision===1)copied=version;else edited=version;}if(version.asset_id==="foreign_logo")foreign=version;if(version.asset_id==="logo"){if(version.revision===1)logo=version;else replaced=version;}}}
   const current=step++;if(current===0)return command("copy",{schema_version:1,operation:"copy",version:t.publication.version,asset_id:"copied_cup"});
   if(current===1)return command("edit",{schema_version:1,operation:"edit",version:copied,name:"Renamed cup",metadata:{description:"Reusable cup",tags:["cup"]}});
   if(current===2)return command("archive",{schema_version:1,operation:"archive",version:edited,expected_lifecycle_revision:0});
   if(current===3)return command("restore",{schema_version:1,operation:"restore",version:edited,expected_lifecycle_revision:1});
   if(current===4)return command("impact",{schema_version:1,operation:"impact",version:copied});
   if(current===5){const resource=await resources.putDerivedMedia(taskId,{bytes:png(2),mediaType:"image/png",displayName:"logo.png"},async()=>undefined,signal);return command("register",{schema_version:1,operation:"register",asset_id:"logo",name:"Logo",resource});}
   if(current===6){replacement=await resources.putDerivedMedia(taskId,{bytes:png(3),mediaType:"image/png",displayName:"replacement.png"},async()=>undefined,signal);return command("edit",{schema_version:1,operation:"edit",version:logo,replacement:{resource:replacement}});}
   if(current===7)return command("copy",{schema_version:1,operation:"copy",version:replaced,asset_id:"foreign_logo"});
   if(current===8)return command("copy",{schema_version:1,operation:"copy",version:t.publication.version,asset_id:"copied_cup"});
   if(current===9)return command("archive",{schema_version:1,operation:"archive",version:edited,expected_lifecycle_revision:0});
   if(current===10)return command("edit",{schema_version:1,operation:"edit",version:foreign,replacement:{resource:{...replacement,task_id:t.publication.source_task_id}}});
   return{schema_version:2,type:"reply",assistant_message:"Maintenance complete",rolling_summary:"Exact revisions retained"};
  }});
  const skill=await loadCurrentScriptToVideoSkill(),errors:string[]=[];
  entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>undefined,commands:async(_state,binding)=>{taskId=(await authority.describe(id)).task_id;return createCreatorAssetCommands({root:t.root,binding,bridge:{assetAdmission:(request,active)=>authority.assetAdmission(request,active)},packages:reader,resources,artifacts:t.artifacts,flows}).map(definition=>({...definition,execute:async(input,context)=>{try{if(definition.id==="assets.copy"&&!execution)execution=await binding.resolve(context,"execute");return await definition.execute(input,context);}catch(error){errors.push(`${definition.id}: ${error instanceof Error?error.message:String(error)}`);throw error;}}}));}});
  await entry.controller.send({task_session_id:id,event_id:"maintain_assets",text:"Copy Cup into copied_cup in the asset library, edit copied_cup to Renamed cup, archive copied_cup and restore copied_cup. Register logo and edit logo to replace its media, copy logo as foreign_logo and edit foreign_logo asset."});
  await entry.controller.continue({task_session_id:id,continuation_id:"maintenance_run",model_call_limit:20,tool_call_limit:20,signal});
  const replayEvents:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>replayEvents.push(event));
  expect(replayEvents.filter(event=>event.payload.type==="action.observation")).toHaveLength(10);
  expect(replayEvents.at(-1)?.payload).toMatchObject({type:"continuation.yield",reason:"repeated_success_no_progress"});
  expect(errors).toEqual([]);
  // Exact replay receipts are not progress. A fresh original user request authorizes the remaining scope check.
  await entry.controller.send({task_session_id:id,event_id:"reject_foreign_resource",text:"Edit foreign_logo asset to replace its media."});
  await entry.controller.continue({task_session_id:id,continuation_id:"maintenance_run",model_call_limit:20,tool_call_limit:20,signal});
  const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));const rows=events.flatMap(event=>event.payload.type==="action.observation"?[event.payload]:[]);
  expect(errors).toEqual(["assets.edit: asset_command_resource_scope"]);expect(rows).toHaveLength(11);expect(rows.slice(0,10).filter(row=>row.status!=="succeeded")).toEqual([]);expect(rows[10]?.status).not.toBe("succeeded");expect(rows[8]).toMatchObject({status:"succeeded",output:{publication:{version:copied}}});expect(rows[9]).toMatchObject({status:"succeeded",output:{status:"archived",after:{revision:1,archived:true}}});expect(await t.references.lifecycle(edited!)).toMatchObject({revision:2,archived:false});expect(inspections).toBe(2);
  expect(rows[8]?.output).toEqual(rows[0]?.output);expect(rows[9]?.output).toEqual(rows[2]?.output);expect(rows[0]).toMatchObject({output:{management_receipt:{schema_version:1,original_user_event_id:"maintain_assets",original_action_id:rows[0]?.action_event_id,request_digest:expect.stringMatching(/^[a-f0-9]{64}$/u)}}});
  expect(rows[2]).toMatchObject({output:{status:"archived",before:{revision:0,archived:false},after:{revision:1,archived:true}}});expect(rows[3]).toMatchObject({output:{status:"restored",after:{revision:2,archived:false}}});expect(rows[4]).toMatchObject({output:{references:expect.arrayContaining([{kind:"visible",edge:expect.objectContaining({relation:"derived"})}])}});
  const originalPublication=await t.publications.findPublication(copied!),editedPublication=await t.publications.findPublication(edited!),original=await reader.open(originalPublication,signal),current=await reader.open(editedPublication,signal);
  expect(original.name).toBe("Cup");expect(current.name).toBe("Renamed cup");expect(current.metadata).toEqual({description:"Reusable cup",tags:["cup"]});const definition=current.entries.find(row=>row.role==="definition")!;expect(JSON.parse(new TextDecoder().decode(await reader.readEntry(editedPublication,definition,signal))).name).toBe("Renamed cup");
  expect((await reader.open(await t.publications.findPublication(logo!),signal)).entries[0]?.metadata).toEqual({kind:"image",width:2,height:2});expect((await reader.open(await t.publications.findPublication(replaced!),signal)).entries[0]?.metadata).toEqual({kind:"image",width:3,height:3});
  const catalog=await new FileAssetCatalogStore(t.root).list({kind:"project",project_id:projectId});expect(catalog.entries.filter(row=>row.version.asset_id==="copied_cup"&&row.selected).map(row=>row.version)).toEqual([edited]);
  await t.tasks.saveRun({schema_version:1,task_id:taskId,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
  await new FsHistoryDeletion(t.tasksRoot,{retention:new AssetRetentionOwner({references:t.references,publications:t.publications,closure:reader}),index:{removeFromIndex:async()=>undefined}}).delete(taskId,signal);
  expect((await reader.open(originalPublication,signal)).name).toBe("Cup");expect((await reader.open(editedPublication,signal)).name).toBe("Renamed cup");
  expect(await flows.lookup(assetWorkspaceCommandSchema.parse({schema_version:1,operation:"copy",version:t.publication.version,asset_id:"copied_cup"}),execution!)).toMatchObject({status:"succeeded",output:{publication:{version:copied}}});
 }finally{await rm(t.root,{recursive:true,force:true});await rm(media.root,{recursive:true,force:true});}
},660_000);
