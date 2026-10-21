import {expect,it} from "vitest";
import {join} from "node:path";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {loadCurrentScriptToVideoSkill} from "../../../../tests/support/current-planning-skill.js";
import {FileTaskSessionStore,FsProjectRepository,TaskResourceStore,FileAssetCatalogStore} from "@onepix/persistence";
import {ProjectFileService} from "../../src/main/project-file-service.js";
import {ProjectPreviewProtocol} from "../../src/main/project-preview-protocol.js";
import {WorkspaceAuthority} from "../../src/main/workspace-authority.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {DesktopCreationRunnerFactory} from "../../src/utility/task-session/creation-runner-factory.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {createCreatorAssetCommands} from "../../../../packages/node-engine/src/internal/utility/assets/commands.js";
const forbidden=():never=>{throw Error("unrelated paid effect");};
it.each([false,true])("the normal creator queries and adopts a published version through original Main action authority (technical=%s)",async technical=>{
 let configure:Parameters<typeof publishedAssetFixture>[0];
 if(technical){
  const {assetHostFixture}=await import("./asset-preparation-host-fixture.js"),{compileAssetPackagePublication}=await import("@onepix/application"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),f=await assetHostFixture(),signal=new AbortController().signal,host=f.context.services.assets,pkg=(await host.prepare(f.f.admission.task_id,f.input,await host.normalize(f.f.admission.task_id,f.input,signal),signal))[0]!,compiled=await compileAssetPackagePublication(pkg,1,{verifyPackage:async()=>{},read:async ref=>{if("kind"in ref){const record=f.nativeOptions.manifest.resolve(ref)!,bytes=(await f.nativeOptions.artifacts.get(ref.task_id,record.path))!;return{bytes,media_type:"image/png",metadata:{kind:"image",width:32,height:32}};}const value=await f.nativeOptions.resources.resolve(ref,signal);return{bytes:value.bytes,media_type:"application/json",metadata:{kind:"json"}};}},signal);
  configure=fixture=>{fixture.manifest={...compiled.manifest,name:"Cup"};fixture.publication.version={...fixture.manifest.asset,digest:productionDigest(fixture.manifest)};Object.assign(fixture.bytes,Object.fromEntries(compiled.payloads));};
 }
 const t=await publishedAssetFixture(configure),clock={now:()=>new Date("2026-10-20T00:00:00.000Z")},resources=new TaskResourceStore(t.tasksRoot),projects=new FsProjectRepository(join(t.root,"projects")),metadata=new FileTaskSessionStore(t.root);
 await new FileAssetCatalogStore(t.root).select(t.publication,t.fixture.manifest,0,new AbortController().signal);
 const files=new ProjectFileService({...t.native,globalWorkspaceRoot:t.scopeRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({...t.native,globalWorkspaceRoot:t.scopeRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
 const authority=new WorkspaceAuthority({root:t.root,tasksRoot:t.tasksRoot,files,now:()=>clock.now().getTime()});
 const entry=new DesktopCreationEntry({root:t.root,sourceTasksRoot:t.tasksRoot,clock,metadata,tasks:t.tasks,workspaces:t.workspaces,artifacts:t.artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
 const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}}),id=`task_session_${"a".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Reuse a cup",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
 const nativeErrors:string[]=[];let index=0,chosen=t.publication.version;
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
  for(const observation of turn.observations){const value=observation.output as {items?:{version:typeof chosen}[]};if(value?.items?.[0])chosen=value.items[0].version;}
  if(index++===0)return{schema_version:2,type:"command",tool:{id:"assets.query",version:"1.0.0"},input:{schema_version:1,operation:"query",query:{schema_version:1,name:"Cup",limit:50,cursor:null,required_views:[]}},assistant_message:"Find the selected asset"};
  if(index===2)return{schema_version:2,type:"command",tool:{id:"assets.adopt",version:"1.0.0"},input:{schema_version:1,operation:"adopt",version:chosen},assistant_message:"Adopt the exact published version"};
  return{schema_version:2,type:"reply",assistant_message:"Asset adopted",rolling_summary:"Reused a cup"};
 }});
 const skill=await loadCurrentScriptToVideoSkill();
 entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{await authority.describe(id);return createCreatorAssetCommands({root:t.root,binding,bridge:{assetAdmission:(request,signal)=>authority.assetAdmission(request,signal)},packages:t.reader,resources,artifacts:t.artifacts}).map(command=>({...command,execute:async(input,context)=>{try{return await command.execute(input,context);}catch(error){nativeErrors.push(error instanceof Error?error.message:String(error));throw error;}}}));}});
 await entry.controller.send({task_session_id:id,event_id:"reuse_asset",text:"Find Cup and adopt its exact version"});
 await entry.controller.continue({task_session_id:id,continuation_id:"asset_run",model_call_limit:5,tool_call_limit:5,signal:new AbortController().signal});
 const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
 const observations=events.flatMap(event=>event.payload.type==="action.observation"?[event.payload]:[]);
 expect(nativeErrors).toEqual([]);expect(observations[0]).toMatchObject({status:"succeeded",output:{items:[{version:t.publication.version,assessment:"unassessed"}]}});
 expect(observations[1]).toMatchObject({status:"succeeded",output:{version:t.publication.version,entries:expect.any(Array)}});
 const receipt=observations[1]!.output as unknown as import("@onepix/domain").AssetAdoptionReceiptV1;
 if(technical){const ref=(observations[1]!.output as {asset_package:import("@onepix/domain").ResourceRef}).asset_package;expect(ref.task_id).toBe(receipt.target_task_id);const pkg=JSON.parse(new TextDecoder().decode((await resources.resolve(ref,new AbortController().signal)).bytes));expect(pkg.derived_from).toEqual(t.publication.version);expect(pkg.view_set.views).toHaveLength(3);expect(pkg.view_set.views.every((view:{media:{task_id:string}})=>view.media.task_id===receipt.target_task_id)).toBe(true);const {NativeWorkspaceAssetAnalysisSources}=await import("../../../../packages/node-engine/src/internal/utility/assets/workspace-analysis-sources.js"),analysis=new NativeWorkspaceAssetAnalysisSources({root:t.root,entry:()=>entry,resources,artifacts:t.artifacts}),source=await analysis.source(id,pkg.view_set.views[0].media,new AbortController().signal);expect(source?.kind).toBe("asset-version-adoption");expect(source?.proof.version).toEqual(t.publication.version);expect(source?.proof.selection.status).toBe("candidate");const original=(await entry.sessions.get(id))!;await analysis.verify({task_session_id:id} as never,source!,new AbortController().signal,"current");await expect(analysis.source(`task_session_${"z".repeat(26)}`,pkg.view_set.views[0].media,new AbortController().signal)).resolves.toBeUndefined();expect((await entry.sessions.get(id))!.revision).toBe(original.revision);}
 expect(receipt.entries.every(entry=>entry.target.task_id===receipt.target_task_id&&entry.target.task_id!==t.publication.publication_task_id)).toBe(true);
 const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],true);
 await expect(authority.assetAdmission({session_id:id,action_id:"invented_action",command:{schema_version:1,operation:"adopt",version:chosen}},new AbortController().signal)).rejects.toThrow();
},180000);
