import {expect,it,vi} from "vitest";
import {join} from "node:path";
import {rm,writeFile} from "node:fs/promises";
import {publishedAssetFixture,seedMigratedAssetLocation} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {loadCurrentScriptToVideoSkill} from "../../../../tests/support/current-planning-skill.js";
import {FileTaskSessionStore,FsProjectRepository,TaskResourceStore,FileAssetCatalogStore,FileWorkspaceOwnerStore,FileCreationJournalStore,FileAssetPublicationStore} from "@onepix/persistence";
import {ProjectFileService} from "../../src/main/project-file-service.js";
import {ProjectPreviewProtocol} from "../../src/main/project-preview-protocol.js";
import {WorkspaceAuthority} from "../../src/main/workspace-authority.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {DesktopCreationRunnerFactory} from "../../src/utility/task-session/creation-runner-factory.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {createCreatorAssetCommands} from "../../../../packages/node-engine/src/internal/utility/assets/commands.js";
const forbidden=():never=>{throw Error("unrelated paid effect");};
it.each([false,true,"plain","plain-interrupted","plain-malformed","package-interrupted","maintenance","unbound","missing","changed","interrupted-unbound","managed"] as const)("the normal creator queries and adopts a published version through original Main action authority (technical=%s)",async variant=>{
 const technical=variant===true||variant==="package-interrupted",maintenanceCase=variant==="maintenance",unboundCase=variant==="unbound"||variant==="interrupted-unbound",unavailableCase=unboundCase||variant==="missing"||variant==="changed";
 let configure:Parameters<typeof publishedAssetFixture>[0];
 if(variant==="plain"||variant==="plain-interrupted"||variant==="plain-malformed"){
  const {PNG}=await import("pngjs"),{compileMediaAssetManifest,canonicalCreationValue}=await import("@onepix/application"),{createHash}=await import("node:crypto"),bytes=variant==="plain-malformed"?new Uint8Array([1,2,3]):PNG.sync.write(new PNG({width:1,height:1})),digest=createHash("sha256").update(bytes).digest("hex");
  configure=fixture=>{fixture.manifest=compileMediaAssetManifest({asset:{asset_id:"cup",revision:1,scope:{kind:"global"}},name:"Cup",entry:{id:"front",path:"front.png",digest,byte_count:bytes.length,media_type:"image/png",role:"media",required:true,metadata:{kind:"image",width:1,height:1}}});fixture.publication.version={...fixture.manifest.asset,digest:createHash("sha256").update(canonicalCreationValue(fixture.manifest)).digest("hex")};fixture.bytes.front=new Uint8Array(bytes);};
 }
 if(technical){
  const {assetHostFixture}=await import("./asset-preparation-host-fixture.js"),{compileAssetPackagePublication}=await import("@onepix/application"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),f=await assetHostFixture(),signal=new AbortController().signal,host=f.context.services.assets,pkg=(await host.prepare(f.f.admission.task_id,f.input,await host.normalize(f.f.admission.task_id,f.input,signal),signal))[0]!,compiled=await compileAssetPackagePublication(pkg,1,{verifyPackage:async()=>{},read:async ref=>{if("kind"in ref){const record=f.nativeOptions.manifest.resolve(ref)!,bytes=(await f.nativeOptions.artifacts.get(ref.task_id,record.path))!;return{bytes,media_type:"image/png",metadata:{kind:"image",width:32,height:32}};}const value=await f.nativeOptions.resources.resolve(ref,signal);return{bytes:value.bytes,media_type:"application/json",metadata:{kind:"json"}};}},signal);
  configure=fixture=>{fixture.manifest={...compiled.manifest,name:"Cup"};fixture.publication.version={...fixture.manifest.asset,digest:productionDigest(fixture.manifest)};Object.assign(fixture.bytes,Object.fromEntries(compiled.payloads));};
 }
 const t=await publishedAssetFixture(configure),clock={now:()=>new Date("2026-10-20T00:00:00.000Z")},resources=new TaskResourceStore(t.tasksRoot),projects=new FsProjectRepository(join(t.root,"projects")),metadata=new FileTaskSessionStore(t.root);
 await new FileAssetCatalogStore(t.root).select(t.publication,t.fixture.manifest,0,new AbortController().signal);
 const assetStorage=t.managedStorage;
 if(unboundCase){
  const binding=await assetStorage.binding(t.publication.version.scope);
  await seedMigratedAssetLocation(t.root,t.publication.version,{...binding,identity:t.publication.root_binding.identity});
 }
 const front=join(t.tasksRoot,t.publication.publication_task_id,"front.png");
 if(variant==="missing")await rm(front);if(variant==="changed")await writeFile(front,new Uint8Array([9,9,9]));
 if(variant==="managed")await rm(join(t.scopeRoot,"onepix-output"),{recursive:true});
 const files=new ProjectFileService({...t.native,globalWorkspaceRoot:t.scopeRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({...t.native,globalWorkspaceRoot:t.scopeRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
 const authority=new WorkspaceAuthority({root:t.root,tasksRoot:t.tasksRoot,files,assetStorage,now:()=>clock.now().getTime()});
 let cachedRequest:Parameters<WorkspaceAuthority["assetAdmission"]>[0]|undefined,cacheChecked=false;
 const admission=authority.assetAdmission.bind(authority),visits=variant===false?vi.spyOn(FileCreationJournalStore.prototype,"snapshot"):undefined;
 if(variant===false)authority.assetAdmission=async(request,signal)=>{
  const proof=await admission(request,signal);
  if(request.command.operation!=="adopt"||request.preflight_only||cacheChecked)return proof;
  cacheChecked=true;
  cachedRequest=request;
  const firstVisitCount=visits!.mock.calls.length;
  expect(await admission(request,signal)).toEqual(proof);
  expect(visits!.mock.calls.length-firstVisitCount).toBe(0);
  const detached=structuredClone(proof);
  proof.target_root.root_id="root_caller_mutation";
  try { expect(await admission(request,signal)).toEqual(detached); }
  finally { proof.target_root.root_id=detached.target_root.root_id; }
  const unavailable=vi.spyOn(FileAssetPublicationStore.prototype,"findPublication").mockRejectedValue(Error("original source unavailable"));
  try { await expect(admission(request,signal)).rejects.toThrow("original source unavailable"); }
  finally { unavailable.mockRestore(); }
  const ordinaryWorkspace=vi.spyOn(files,"workspaceRoot").mockRejectedValue(Error("ordinary workspace unavailable"));
  try {
   await expect(admission(request,signal)).resolves.toEqual(detached);
   expect(ordinaryWorkspace).not.toHaveBeenCalled();
  } finally { ordinaryWorkspace.mockRestore(); }
  const managedRoot=vi.spyOn(assetStorage,"binding").mockRejectedValue(Error("asset_root_unbound"));
  try { await expect(admission(request,signal)).rejects.toThrow("asset_root_unbound"); }
  finally { managedRoot.mockRestore(); }
  const expiredClock=vi.spyOn(clock,"now").mockReturnValue(new Date("2026-10-20T01:00:00.000Z"));
  try { await expect(admission(request,signal)).rejects.toThrow("workspace_time_expired"); }
  finally { expiredClock.mockRestore(); }
  return proof;
 };
 const entryOptions={root:t.root,sourceTasksRoot:t.tasksRoot,clock,metadata,tasks:t.tasks,workspaces:t.workspaces,artifacts:t.artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}};let entry=new DesktopCreationEntry(entryOptions);
 const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}}),id=`task_session_${"a".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Reuse a cup",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
 const nativeErrors:string[]=[];let index=0,adoptDispatches=0,chosen=t.publication.version;
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
  for(const observation of turn.observations){const value=observation.output as {items?:{version:typeof chosen}[]};if(value?.items?.[0])chosen=value.items[0].version;}
  if(index++===0)return{schema_version:2,type:"command",tool:{id:"assets.query",version:"1.0.0"},input:{schema_version:1,operation:"query",query:{schema_version:1,name:"Cup",limit:50,cursor:null,required_views:[]}},assistant_message:"Find the selected asset"};
  if(index===2)return{schema_version:2,type:"command",tool:{id:"assets.adopt",version:"1.0.0"},input:{schema_version:1,operation:"adopt",version:chosen},assistant_message:"Adopt the exact published version"};
  if(maintenanceCase&&index===4)return{schema_version:2,type:"command",tool:{id:"assets.restore",version:"1.0.0"},input:{schema_version:1,operation:"restore",version:chosen,expected_lifecycle_revision:1},assistant_message:"Restore the original exact version"};
  if(unavailableCase){expect(turn.observations.at(-1)).toMatchObject({status:"failed",output:{code:variant==="changed"?"asset_source_invalid":"asset_source_unavailable",applied:false}});return{schema_version:2,type:"reply",assistant_message:"The source must be located or replaced with an adoptable asset",rolling_summary:"Unavailable source reported"};}
  if(variant==="plain-malformed"){expect(turn.observations.at(-1)).toMatchObject({status:"failed",output:{code:"asset_adopted_image_invalid",retryable:true,original_derivation_terminal:true,adoption_committed:true}});return{schema_version:2,type:"reply",assistant_message:"Replace the malformed source image",rolling_summary:"Malformed original settled"};}
  if(index===3)return{schema_version:2,type:"command",tool:{id:"assets.archive",version:"1.0.0"},input:{schema_version:1,operation:"archive",version:chosen,expected_lifecycle_revision:0},assistant_message:"User authorized archiving Cup"};
  return{schema_version:2,type:"reply",assistant_message:"Asset adopted",rolling_summary:"Reused a cup"};
 }});
 const skill=await loadCurrentScriptToVideoSkill();
 const checkedLookups=new Set<"dispatch"|"recovery">();
 let reopened=false;
 const runners=()=>new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{await authority.describe(id);
  const checkedBinding:typeof binding={...binding,async resolve(context,phase){
   const owned=await binding.resolve(context,phase);
   const origin=reopened?"recovery":"dispatch";
   if(phase==="lookup"&&context.request.command.id==="assets.adopt"&&
      (variant===false||variant==="plain-interrupted")&&!checkedLookups.has(origin)){
    // A compose-only dispatch excludes the reviewer. A new recovery runner
    // admits the original tool set for receipt lookup only.
    expect(context.task.allowed_commands.some(ref=>ref.id==="creation.review.delegate")).toBe(reopened);
    expect(owned.phase).toBe("lookup");
    await owned.revalidate();
    await expect(binding.resolve({...context,approval:{...context.approval,bundle_digest:"f".repeat(64)}},"lookup")).rejects.toThrow("creation_resource_authority_mismatch");
    if(reopened)await expect(binding.resolve(context,"execute")).rejects.toThrow();
    checkedLookups.add(origin);
   }
   return owned;
  }};
  return createCreatorAssetCommands({root:t.root,binding:checkedBinding,bridge:{assetAdmission:(request,signal)=>authority.assetAdmission(request,signal)},packages:assetStorage.packages,resources,artifacts:t.artifacts}).map(command=>({...command,...(command.reconcile?{reconcile:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{return await command.reconcile!(input,context);}catch(error){nativeErrors.push(`reconcile:${error instanceof Error?error.message:String(error)}`);throw error;}}}:{}),execute:async(input,context)=>{try{if(command.id==="assets.adopt"){adoptDispatches++;if(variant==="interrupted-unbound")throw Error("asset_root_unbound");}if(maintenanceCase){const owned=await binding.resolve(context,"execute");expect(owned.original.local_tool_policy?.asset_access?.write_global).toBe(false);}if(technical&&command.id==="assets.archive"){const owned=await binding.resolve(context,"execute");return await authority.assetAdmission({session_id:id,action_id:owned.action.event_id,command:input as import("@onepix/agent-contracts").AssetWorkspaceCommandV1},context.signal);}return await command.execute(input,context);}catch(error){nativeErrors.push(error instanceof Error?error.message:String(error));throw error;}}}));}});
 const {NativeAssetPackageHydration}=await import("../../../../packages/node-engine/src/internal/utility/assets/hydration-owner.js");
 const {NativeAdoptedImages}=await import("../../../../packages/node-engine/src/internal/utility/assets/adopted-image-sources.js"),prepareInterrupted=variant==="plain-interrupted"||variant==="plain-malformed"||variant==="package-interrupted"?vi.spyOn(variant==="package-interrupted"?NativeAssetPackageHydration.prototype:NativeAdoptedImages.prototype,"prepare").mockRejectedValueOnce(Error("fixture_after_original_adoption_commit")):undefined;
 const interrupted=variant==="plain-interrupted"||variant==="plain-malformed"||variant==="package-interrupted",appendOriginal=entry.journal.append.bind(entry.journal),crashBeforeObservation=interrupted?vi.spyOn(entry.journal,"append").mockImplementation(async(event,revision)=>{if(event.payload.type==="action.observation"&&event.payload.status==="unknown")throw Error("fixture_process_crash_before_observation");return appendOriginal(event,revision);}):undefined;
 entry.controller.dependencies.runners=runners();
 await entry.controller.send({task_session_id:id,event_id:"reuse_asset",text:maintenanceCase?"Find Cup, adopt its exact version, archive Cup asset and restore Cup asset in the library":"Find Cup and adopt its exact version"});
 const firstContinue=entry.controller.continue({task_session_id:id,continuation_id:"asset_run",model_call_limit:5,tool_call_limit:5,signal:new AbortController().signal});if(interrupted)await expect(firstContinue).resolves.toEqual({status:"blocked",reason:"fixture_process_crash_before_observation"});else await firstContinue;crashBeforeObservation?.mockRestore();
 if(variant==="plain-interrupted"||variant==="plain-malformed"||variant==="package-interrupted"){prepareInterrupted!.mockRestore();reopened=true;entry=new DesktopCreationEntry(entryOptions);entry.controller.dependencies.runners=runners();await entry.controller.continue({task_session_id:id,continuation_id:"asset_run",model_call_limit:5,tool_call_limit:5,signal:new AbortController().signal});}
 if(variant===false)expect([...checkedLookups]).toEqual(["dispatch"]);
 if(variant==="plain-interrupted")expect([...checkedLookups]).toEqual(["dispatch","recovery"]);
 if(variant==="interrupted-unbound")await entry.controller.continue({task_session_id:id,continuation_id:"asset_run",model_call_limit:5,tool_call_limit:5,signal:new AbortController().signal});
 const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
 const observations=events.flatMap(event=>event.payload.type==="action.observation"||event.payload.type==="action.reconciliation"?[event.payload]:[]);
 if(variant==="package-interrupted"){const settled=observations.find(row=>row.status==="succeeded"&&!!row.output&&typeof row.output==="object"&&"asset_package"in row.output)!;expect(settled).toBeDefined();expect(observations.map(row=>row.status)).toEqual(["succeeded","succeeded","failed"]);expect(observations[1]).toEqual(settled);}
 if(unavailableCase){
  expect(observations[0]).toMatchObject({status:"succeeded",output:{items:[{availability:unboundCase?"root-unbound":variant,adoptable:false}]}});
  expect(observations.at(-1)).toMatchObject({status:"failed",output:{code:variant==="changed"?"asset_source_invalid":"asset_source_unavailable",applied:false,phase:"preflight"}});
  expect(observations).toHaveLength(variant==="interrupted-unbound"?3:2);expect(index).toBe(3);expect(adoptDispatches).toBe(1);
  expect(await t.artifacts.list((await new FileWorkspaceOwnerStore(t.root).get(id))!.task_id)).toEqual([]);
  return;
 }
 if(variant==="plain-malformed"){expect(nativeErrors.filter(value=>value!=="fixture_after_original_adoption_commit")).toEqual([]);expect(adoptDispatches).toBe(1);expect(observations.some(row=>row.status==="failed"&&!!row.output&&typeof row.output==="object"&&"code"in row.output&&row.output.code==="asset_adopted_image_invalid")).toBe(true);expect(index).toBe(3);return;}
 if(variant==="plain"||variant==="plain-interrupted"){expect(nativeErrors.filter(value=>value!=="fixture_after_original_adoption_commit")).toEqual([]);expect(adoptDispatches).toBe(1);const adopted=observations.find(row=>row.status==="succeeded"&&!!row.output&&typeof row.output==="object"&&"adopted_images"in row.output)!;expect(adopted).toBeDefined();const receipt=adopted?.output as unknown as import("@onepix/domain").AssetAdoptionReceiptV1;expect(adopted).toMatchObject({status:"succeeded",output:{adopted_images:[{entry_id:"front",artifact:{task_id:receipt.target_task_id,kind:"image",digest:receipt.entries[0]!.target.digest}}]}});return;}
 expect(nativeErrors).toEqual(variant==="package-interrupted"?["fixture_after_original_adoption_commit","creation_management_action_not_authorized"]:maintenanceCase||!technical?[]:["creation_management_action_not_authorized"]);if(maintenanceCase){expect(observations[2]).toMatchObject({status:"succeeded",output:{status:"archived"}});expect(observations[3]).toMatchObject({status:"succeeded",output:{status:"restored"}});expect(await t.references.lifecycle(t.publication.version)).toMatchObject({revision:2,archived:false});}else{expect(observations[2]).toMatchObject({status:"failed",output:{schema_version:1,saved:false,applied:false,rejection:{code:"scope_denied",reason:"creation_management_action_not_authorized"}}});expect((await t.references.lifecycle(t.publication.version)).archived).toBe(false);}expect(observations[0]).toMatchObject({status:"succeeded",output:{items:[{version:t.publication.version,assessment:"unassessed"}]}});
 expect(observations[1]).toMatchObject({status:"succeeded",output:{version:t.publication.version,entries:expect.any(Array)}});
 expect((await t.publications.loadLocation(t.publication.version)).binding).toEqual(await assetStorage.binding(t.publication.version.scope));
 const receipt=observations[1]!.output as unknown as import("@onepix/domain").AssetAdoptionReceiptV1;
 if(technical){
  const output=observations[1]!.output as unknown as {adopted_images:{entry_id:string;artifact:import("@onepix/domain").ArtifactRef;binding:import("@onepix/domain").AssetSourceBindingV1}[]};
  expect(output.adopted_images).toHaveLength(3);
  for(const image of output.adopted_images)expect(image.binding).toMatchObject({source:image.artifact,origin:{kind:"asset-version",version:receipt.version},subject:{kind:"unresolved"},known_view:expect.any(String)});
  const {resolveCreationAdoptedImage,resolveCreationAdoptedImages}=await import("../../../../packages/node-engine/src/internal/utility/assets/adopted-image-sources.js");
  const before=await t.artifacts.list(receipt.target_task_id);
  const current=(await entry.sessions.get(id))!;
  const document={...current.document,revision:current.document.revision+1,artifacts:[...current.document.artifacts,...output.adopted_images.map((image,index)=>({id:`selected_view_${index}`,revision:0,kind:"image" as const,digest:image.artifact.digest,dependencies:[],content:image.artifact}))]};
  await entry.sessions.reviseDocument({task_session_id:id,operation_id:"select_subject_views",expected_revision:current.revision,document});
  const planningImages=await resolveCreationAdoptedImages({root:t.root,resources,artifacts:t.artifacts,sessions:entry.sessions.store,journal:entry.journal},id,document.revision,new AbortController().signal);
  const savedAdoption=await new (await import("@onepix/persistence")).FileAssetAdoptionStore(t.root).load(receipt.id);
  const pkg=JSON.parse(new TextDecoder().decode((await resources.resolve(savedAdoption!.hydration!.package,new AbortController().signal)).bytes));
  const definition=JSON.parse(new TextDecoder().decode((await resources.resolve(pkg.definition,new AbortController().signal)).bytes));
  expect(planningImages).toEqual(output.adopted_images.map(image=>({...image,version:receipt.version,asset:{definition,recipe:pkg.view_set.recipe}})));
  for(const image of output.adopted_images){
   const source=await resolveCreationAdoptedImage({root:t.root,resources,artifacts:t.artifacts,sessions:entry.sessions.store,journal:entry.journal},id,image.artifact);
   expect(source).toMatchObject({adoption_id:receipt.id,entry_id:image.entry_id,artifact:image.artifact,version:receipt.version,binding:image.binding});
   await expect(resolveCreationAdoptedImage({root:t.root,resources,artifacts:t.artifacts,sessions:entry.sessions.store,journal:entry.journal},id,image.artifact,undefined,undefined,{...image,binding:{...image.binding,known_view:"bottom"}})).resolves.toBeUndefined();
   await expect(resolveCreationAdoptedImage({root:t.root,resources,artifacts:t.artifacts,sessions:entry.sessions.store,journal:entry.journal},id,{...image.artifact,digest:"f".repeat(64)})).resolves.toBeUndefined();
  }
  expect(await t.artifacts.list(receipt.target_task_id)).toEqual(before);
 }
 if(technical){if(variant==="package-interrupted")expect(adoptDispatches).toBe(1);const ref=(observations[1]!.output as {asset_package:import("@onepix/domain").ResourceRef}).asset_package;expect(ref.task_id).toBe(receipt.target_task_id);const pkg=JSON.parse(new TextDecoder().decode((await resources.resolve(ref,new AbortController().signal)).bytes));expect(pkg.derived_from).toEqual(t.publication.version);expect(pkg.view_set.views).toHaveLength(3);expect(pkg.view_set.views.every((view:{media:{task_id:string}})=>view.media.task_id===receipt.target_task_id)).toBe(true);const {NativeWorkspaceAssetAnalysisSources}=await import("../../../../packages/node-engine/src/internal/utility/assets/workspace-analysis-sources.js"),analysis=new NativeWorkspaceAssetAnalysisSources({root:t.root,entry:()=>entry,resources,artifacts:t.artifacts}),source=await analysis.source(id,pkg.view_set.views[0].media,new AbortController().signal);expect(source?.kind).toBe("asset-version-adoption");expect(source?.proof.version).toEqual(t.publication.version);expect(source?.proof.selection.status).toBe("candidate");const original=(await entry.sessions.get(id))!;await analysis.verify({task_session_id:id} as never,source!,new AbortController().signal,"current");await expect(analysis.source(`task_session_${"z".repeat(26)}`,pkg.view_set.views[0].media,new AbortController().signal)).resolves.toBeUndefined();expect((await entry.sessions.get(id))!.revision).toBe(original.revision);}
 expect(receipt.entries.every(entry=>entry.target.task_id===receipt.target_task_id&&entry.target.task_id!==t.publication.publication_task_id)).toBe(true);
 expect(await authority.assetDirectoryAdmission({session_id:id,read_version:chosen},new AbortController().signal)).toMatchObject({task_session_id:id,source_scopes:[{kind:"global"}],source_root:{scope:{kind:"global"}}});
 if(cachedRequest)await expect(admission(cachedRequest,new AbortController().signal)).rejects.toThrow();
 visits?.mockRestore();
 const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],true);
 await expect(authority.assetDirectoryAdmission({session_id:id,read_version:chosen},new AbortController().signal)).rejects.toThrow();
 await expect(authority.assetAdmission({session_id:id,action_id:"invented_action",command:{schema_version:1,operation:"adopt",version:chosen}},new AbortController().signal)).rejects.toThrow();
},300000);
