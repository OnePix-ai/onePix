import { requireVideoCreationDocument } from "@onepix/domain";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {tmpdir} from "node:os";
import {NativeSourceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {registerNativeGlobalWorkspace} from "@onepix/persistence";
import {NativeWorkspaceClient} from "../../src/native-fs-guard/workspace-client.js";
import {NativeFsGuardResolver} from "../../src/native-fs-guard/resolver.js";
import {nativeFsGuardTarget} from "../../src/native-fs-guard/startup.js";
import { createHash } from "node:crypto";
import { mkdir,  writeFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import { compositionRequestSchema } from "@onepix/application";
import { FileCreationSourceAdoptionStore, FsArtifactStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOperationStore, TaskResourceStore } from "@onepix/persistence";

import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { WorkspaceHost } from "../../src/main/workspace-host.js";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { createCreatorSourceCommands, resolveCreationWorkspaceArtifact } from "../../src/utility/task-session/creation-source-adoption.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const packet = resolve(tmpdir(),"windows-native-source-native-refresh");
const smoke=process.env.ONEPIX_REFRESH_SMOKE==="1";
const turnLimit=smoke?3:45;
const clock = { now: () => new Date("2026-10-01T00:00:00.000Z") };
const forbidden = (): never => { throw Error("Unrelated provider or native mutation"); };

it("joins actual native move, trash and restore receipts while retaining the original source artifact", async () => {
 const evidence = await installCleanupNativeEvidence("local-source-native-transitions", { evidence_root: packet, boundary_trace: true });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=await realpath(evidence.path), tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);await mkdir(join(globalRoot,"source"));await mkdir(join(root,"workspace-leases"));
  const png=new PNG({width:4,height:4});png.data.fill(127);const bytes=PNG.sync.write(png);await writeFile(join(globalRoot,"source/candidate.png"),bytes);
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const nativeSource=new NativeSourceClient(testRecordLeaseResolver);const globalRootIdentity=await registerNativeGlobalWorkspace(root,globalRoot,expected=>nativeSource.root(globalRoot,expected));
  const files=new ProjectFileService({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const target=nativeFsGuardTarget(process.platform,process.arch),resolver=new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)});
  const nativeChildren:Promise<Readonly<{code:number|null;signal:NodeJS.Signals|null}>>[]=[];let childIndex=0;
  const native=new NativeWorkspaceClient({leaseRoot:join(root,"workspace-leases"),resolver:{resolveForClient:identity=>resolver.resolveForClient(identity),launchForClient:async(authority,identity,request)=>{const started_at=new Date().toISOString(),cwd=process.cwd(),child=await resolver.launchForClient(authority,identity,request),index=childIndex++;await evidence.record({event:"workspace_native_child",phase:"launch",index,argv:request.argv,cwd,started_at});const completion=child.waitForExit().then(async result=>{await evidence.record({event:"workspace_native_child",phase:"terminal",index,argv:request.argv,cwd,started_at,terminal_at:new Date().toISOString(),result});return result;});nativeChildren.push(completion);return {...child,waitForExit:()=>completion};}}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime(),observeOriginalMutations:(requests,trash,signal)=>host.observeOriginalMutations(requests,trash,signal),lookupOriginalMutation:(request,signal)=>host.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>host.readOriginalMutationBinding(request,signal)});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  // Source lifecycle coverage needs all 45 checks and their model replies; total-call limits are tested separately.
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:null,cost_policy:{kind:"unknown_allowed"}}}});
  const initialGrant=await authority.viewGrant(id);await authority.updateGrant(id,initialGrant.revision,["source"],false);
  try{
  let selectedDocument:import("@onepix/domain").VideoCreationDocumentV2|undefined;let adoptedForSelection:import("@onepix/domain").ArtifactRef|undefined;
  let turnIndex=0,commandsThisTurn=0;let firstReplay:(()=>Promise<unknown>)|undefined;let tamperedReplay:(()=>Promise<unknown>)|undefined;let importId="";let adoptionId="";let trashId="";let replay:(()=>Promise<unknown>)|undefined;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){expect(observation.status).toBe("succeeded");const value=observation.output as Record<string,unknown>;if(value?.origin)adoptedForSelection=value.artifact as import("@onepix/domain").ArtifactRef;if(value?.origin)adoptionId=(value.origin as {workspace_adoption:{id:string}}).workspace_adoption.id;if(observation.tool.id==="workspace.trash"&&value?.status==="committed")trashId=String(value.operation_id);if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   if(turnIndex===2&&!selectedDocument)return {schema_version:2,type:"reply",assistant_message:"The actual source is ready for selection",rolling_summary:"Retained actual adoption"};
   const source={schema_version:1,root_id:"root_global",source_kind:"file",expected_sha256:sourceDigest};
   if(commandsThisTurn++===6||turnIndex>=turnLimit){commandsThisTurn=0;return {schema_version:2,type:"reply",assistant_message:"Continue the bounded source inspection",rolling_summary:"Retained source"};}
   const ordinal=turnIndex++;
   if(ordinal>=2&&ordinal<36)return {schema_version:2,type:"command",tool:{id:"creation.source.refresh",version:"1.0.0"},input:{schema_version:1,adoption_id:adoptionId,expected_revision:ordinal-2},assistant_message:"Check the same immutable source"};
   if(ordinal>=42){
    if(ordinal===42)await writeFile(join(globalRoot,"source/moved.png"),Buffer.from("Changed after 37 checks"));
    if(ordinal>=43){const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,["source"],false,ordinal===43);}
    return {schema_version:2,type:"command",tool:{id:"creation.source.refresh",version:"1.0.0"},input:{schema_version:1,adoption_id:adoptionId,expected_revision:ordinal-5},assistant_message:"Observe current change or read grant"};
   }
   const step=ordinal<2?ordinal:ordinal-34;
   const input=step===0?{schema_version:1,root_id:"root_global",operation:"import",path:"source/candidate.png",expected_sha256:sourceDigest}:step===1?{schema_version:1,import_operation_id:importId}:step===2?{...source,operation:"move",path:"source/candidate.png",destination:"source/moved.png"}:step===4?{...source,operation:"trash",path:"source/moved.png"}:step===6?{...source,operation:"restore",path:"source/moved.png",trash_operation_id:trashId}:{schema_version:1,adoption_id:adoptionId,expected_revision:34+(step-3)/2};
   const tool={id:step===0?"workspace.import":step===1?"creation.source.adopt":step===2?"workspace.move":step===4?"workspace.trash":step===6?"workspace.restore":"creation.source.refresh",version:"1.0.0"};
   if(step<8)return {schema_version:2,type:"command",tool,input,assistant_message:"Inspect only exact native source transitions"};
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{replay=()=>command.lookup!(input,{...context,signal});if(command.id==="creation.source.refresh"&&!firstReplay){firstReplay=replay;tamperedReplay=()=>command.lookup!({...input as object,expected_revision:1},{...context,signal});}return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:"Use candidate.png in this work"});
  for(let phase=0;turnIndex<turnLimit;phase++){signal.throwIfAborted();const before=turnIndex;const outcome=await entry.controller.continue({task_session_id:id,continuation_id:`source_run_${phase}`,model_call_limit:8,tool_call_limit:6,signal});expect(outcome.status,JSON.stringify(outcome)).toBe("yielded");expect(turnIndex,"No-progress continuation must stop the original fixture").toBeGreaterThan(before);
   if(turnIndex===2&&!selectedDocument){
    const state=(await entry.sessions.get(id))!,document=structuredClone(state.document);document.revision++;requireVideoCreationDocument(document).brief.output.duration_frames=30;
    document.artifacts=[{id:"selected_source",revision:0,kind:"image",digest:adoptedForSelection!.digest,dependencies:[],content:adoptedForSelection!}];
    requireVideoCreationDocument(document).shots=[{id:"shot_selected",intent:"Retain the actual adopted image",duration_frames:30,candidates:[{id:"selected_source",revision:0}],selected_visual:{id:"selected_source",revision:0},locked:{visual:true,duration:true,caption:false}}];
    requireVideoCreationDocument(document).timeline={clips:[{id:"selected_clip",shot_id:"shot_selected",artifact:{id:"selected_source",revision:0},start_frame:0,duration_frames:30,source_in_frame:0}]};
    await entry.sessions.reviseDocument({task_session_id:id,operation_id:"select_actual_source_before_refresh",expected_revision:state.revision,document});selectedDocument=requireVideoCreationDocument(structuredClone((await entry.sessions.get(id))!.document));
   }
  }
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
  const observations=events.filter(event=>event.payload.type==="action.observation").map(event=>(event.payload as Extract<typeof event.payload,{type:"action.observation"}>));
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1],"The real imported ResourceRef needs a host adoption receipt, not an invented producer").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:"image",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  const adopted=observations[1]!.output as unknown as {artifact:import("@onepix/domain").ArtifactRef;record:import("@onepix/domain").ArtifactRecord;origin:{workspace_adoption:{id:string;receipt_digest:string}}};
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  if(smoke){
   expect(observations).toHaveLength(3);expect(observations[2]).toMatchObject({status:"succeeded",output:{revision:1,status:"unchanged",affected_shots:["shot_selected"]}});
   expect((await entry.sessions.get(id))!.document).toEqual(selectedDocument);await expect(firstReplay!()).resolves.toMatchObject({status:"succeeded",output:{revision:1,status:"unchanged"}});
   await evidence.record({event:"selected_refresh_smoke",document:selectedDocument,artifact:adoptedForSelection,revision:1});return;
  }
  expect(observations[36]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[37]).toMatchObject({status:"succeeded",output:{status:"unchanged",path:"source/moved.png",revision:35,transitions:[{operation:"move"}]}});
  expect(observations[38]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[39]).toMatchObject({status:"succeeded",output:{status:"missing",revision:36,transitions:[{operation:"move"},{operation:"trash"}]}});
  expect(observations[40]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[41]).toMatchObject({status:"succeeded",output:{status:"unchanged",path:"source/moved.png",revision:37,receipt_digest:adopted.origin.workspace_adoption.receipt_digest,transitions:[{operation:"move"},{operation:"trash"},{operation:"restore"}]}});
  expect(observations[42]).toMatchObject({status:"succeeded",output:{revision:38,status:"changed"}});
  expect(observations[43]).toMatchObject({status:"succeeded",output:{revision:39,status:"permission-revoked"}});
  expect(observations[44]).toMatchObject({status:"succeeded",output:{revision:40,status:"changed"}});
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  expect((await entry.sessions.get(id))!.document).toEqual(selectedDocument);
  for(const observation of observations.filter((_,index)=>index>=2&&index<36||[37,39,41,42,43,44].includes(index)))expect(observation.output).toMatchObject({affected_shots:["shot_selected"]});
  await evidence.record({event:"continuing_refresh_selected_document",document:selectedDocument,artifact:adoptedForSelection,revision:40});
  expect((await new FileCreationSourceAdoptionStore(root).get(adoptionId))!.refresh_history).toHaveLength(32);
  await expect(firstReplay!()).resolves.toMatchObject({status:"succeeded",output:{revision:1,status:"unchanged"}});await expect(tamperedReplay!()).rejects.toThrow("original_conflict");
  await expect(replay!()).resolves.toMatchObject({status:"succeeded",output:{status:"changed",revision:40}});
  expect((await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,adopted.artifact))?.artifact).toEqual(adopted.artifact);

  expect(compositionRequestSchema.safeParse({schema_version:1,id:"compose_source",parent_operation_id:"compose_parent",expected_parent_digest:"a".repeat(64),task_session_id:id,work:{kind:"existing",revision:0},variant:{id:"authored",revision:0,purpose:"preview",kind:"authored",policy_version:"composition-v1",title_policy:"first_visual_shot"},styles:[],origins:[{artifact:{id:"local_source",revision:0},...adopted.origin}]}).success).toBe(true);
  }finally{await Promise.allSettled(nativeChildren);}
 },{deadline_ms:smoke?180000:2700000});
},smoke?200000:2820000);

// Match the existing 45-check and three-check smoke fixtures' native work allowance.
const focusedHistoryCheckCount=7,focusedHistoryDeadlineMs=focusedHistoryCheckCount*60_000;
it("refreshes first after actual move then trash, then restores with no intermediate observation", async () => {
 const turnLimit=focusedHistoryCheckCount;
 const evidence = await installCleanupNativeEvidence("local-source-native-history-focused", { evidence_root: packet, boundary_trace: true });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=await realpath(evidence.path), tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);await mkdir(join(globalRoot,"source"));await mkdir(join(root,"workspace-leases"));
  const png=new PNG({width:4,height:4});png.data.fill(127);const bytes=PNG.sync.write(png);await writeFile(join(globalRoot,"source/candidate.png"),bytes);
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const nativeSource=new NativeSourceClient(testRecordLeaseResolver);const globalRootIdentity=await registerNativeGlobalWorkspace(root,globalRoot,expected=>nativeSource.root(globalRoot,expected));
  const files=new ProjectFileService({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const target=nativeFsGuardTarget(process.platform,process.arch),resolver=new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)});
  const nativeChildren:Promise<Readonly<{code:number|null;signal:NodeJS.Signals|null}>>[]=[];let childIndex=0;
  const native=new NativeWorkspaceClient({leaseRoot:join(root,"workspace-leases"),resolver:{resolveForClient:identity=>resolver.resolveForClient(identity),launchForClient:async(authority,identity,request)=>{const started_at=new Date().toISOString(),cwd=process.cwd(),child=await resolver.launchForClient(authority,identity,request),index=childIndex++;await evidence.record({event:"workspace_native_child",phase:"launch",index,argv:request.argv,cwd,started_at});const completion=child.waitForExit().then(async result=>{await evidence.record({event:"workspace_native_child",phase:"terminal",index,argv:request.argv,cwd,started_at,terminal_at:new Date().toISOString(),result});return result;});nativeChildren.push(completion);return {...child,waitForExit:()=>completion};}}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime(),observeOriginalMutations:(requests,trash,signal)=>host.observeOriginalMutations(requests,trash,signal),lookupOriginalMutation:(request,signal)=>host.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>host.readOriginalMutationBinding(request,signal)});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
  const initialGrant=await authority.viewGrant(id);await authority.updateGrant(id,initialGrant.revision,["source"],false);
  try{
  let selectedDocument:import("@onepix/domain").VideoCreationDocumentV2|undefined;let adoptedForSelection:import("@onepix/domain").ArtifactRef|undefined;
  let turnIndex=0,commandsThisTurn=0;let firstReplay:(()=>Promise<unknown>)|undefined;let tamperedReplay:(()=>Promise<unknown>)|undefined;let importId="";let adoptionId="";let trashId="";let replay:(()=>Promise<unknown>)|undefined;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){expect(observation.status).toBe("succeeded");const value=observation.output as Record<string,unknown>;if(value?.origin)adoptedForSelection=value.artifact as import("@onepix/domain").ArtifactRef;if(value?.origin)adoptionId=(value.origin as {workspace_adoption:{id:string}}).workspace_adoption.id;if(observation.tool.id==="workspace.trash"&&value?.status==="committed")trashId=String(value.operation_id);if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   if(turnIndex===2&&!selectedDocument)return {schema_version:2,type:"reply",assistant_message:"The actual source is ready for selection",rolling_summary:"Retained actual adoption"};
   const source={schema_version:1,root_id:"root_global",source_kind:"file",expected_sha256:sourceDigest};
   if(commandsThisTurn++===6||turnIndex>=turnLimit){commandsThisTurn=0;return {schema_version:2,type:"reply",assistant_message:"Continue the bounded source inspection",rolling_summary:"Retained source"};}
   const ordinal=turnIndex++;
   const input=ordinal===0?{schema_version:1,root_id:"root_global",operation:"import",path:"source/candidate.png",expected_sha256:sourceDigest}:ordinal===1?{schema_version:1,import_operation_id:importId}:ordinal===2?{...source,operation:"move",path:"source/candidate.png",destination:"source/moved.png"}:ordinal===3?{...source,operation:"trash",path:"source/moved.png"}:ordinal===5?{...source,operation:"restore",path:"source/moved.png",trash_operation_id:trashId}:{schema_version:1,adoption_id:adoptionId,expected_revision:ordinal===4?0:1};
   const tool={id:ordinal===0?"workspace.import":ordinal===1?"creation.source.adopt":ordinal===2?"workspace.move":ordinal===3?"workspace.trash":ordinal===5?"workspace.restore":"creation.source.refresh",version:"1.0.0"};
   if(ordinal<7)return {schema_version:2,type:"command",tool,input,assistant_message:"Observe actual historical transitions"};
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{replay=()=>command.lookup!(input,{...context,signal});if(command.id==="creation.source.refresh"&&!firstReplay){firstReplay=replay;tamperedReplay=()=>command.lookup!({...input as object,expected_revision:1},{...context,signal});}return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:"Use candidate.png in this work"});
  for(let phase=0;turnIndex<turnLimit;phase++){
   signal.throwIfAborted();const before=turnIndex;
   await evidence.record({event:"source_refresh_continuation",phase:"begin",index:phase,completed_checks:before,total_checks:turnLimit});
   const outcome=await entry.controller.continue({task_session_id:id,continuation_id:`source_run_${phase}`,model_call_limit:8,tool_call_limit:6,signal});
   await evidence.record({event:"source_refresh_continuation",phase:"end",index:phase,completed_checks:turnIndex,outcome:outcome.status});
   expect(outcome.status,JSON.stringify(outcome)).toBe("yielded");expect(turnIndex,"No-progress continuation must stop the original fixture").toBeGreaterThan(before);
   if(turnIndex===2&&!selectedDocument){
    const state=(await entry.sessions.get(id))!,document=structuredClone(state.document);document.revision++;requireVideoCreationDocument(document).brief.output.duration_frames=30;
    document.artifacts=[{id:"selected_source",revision:0,kind:"image",digest:adoptedForSelection!.digest,dependencies:[],content:adoptedForSelection!}];
    requireVideoCreationDocument(document).shots=[{id:"shot_selected",intent:"Retain the actual adopted image",duration_frames:30,candidates:[{id:"selected_source",revision:0}],selected_visual:{id:"selected_source",revision:0},locked:{visual:true,duration:true,caption:false}}];
    requireVideoCreationDocument(document).timeline={clips:[{id:"selected_clip",shot_id:"shot_selected",artifact:{id:"selected_source",revision:0},start_frame:0,duration_frames:30,source_in_frame:0}]};
    await entry.sessions.reviseDocument({task_session_id:id,operation_id:"select_actual_source_before_refresh",expected_revision:state.revision,document});selectedDocument=requireVideoCreationDocument(structuredClone((await entry.sessions.get(id))!.document));
   }
  }
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
  const observations=events.filter(event=>event.payload.type==="action.observation").map(event=>(event.payload as Extract<typeof event.payload,{type:"action.observation"}>));
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1],"The real imported ResourceRef needs a host adoption receipt, not an invented producer").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:"image",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  const adopted=observations[1]!.output as unknown as {artifact:import("@onepix/domain").ArtifactRef;record:import("@onepix/domain").ArtifactRecord;origin:{workspace_adoption:{id:string;receipt_digest:string}}};
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  expect(observations).toHaveLength(7);
  expect(observations[2]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[3]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[4]).toMatchObject({status:"succeeded",output:{status:"missing",revision:1,path:"source/moved.png",transitions:[{operation:"move"},{operation:"trash"}],affected_shots:["shot_selected"]}});
  expect(observations[5]).toMatchObject({status:"succeeded",output:{status:"committed"}});
  expect(observations[6]).toMatchObject({status:"succeeded",output:{status:"unchanged",revision:2,transitions:[{operation:"move"},{operation:"trash"},{operation:"restore"}]}});
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  expect((await entry.sessions.get(id))!.document).toEqual(selectedDocument);
  await expect(firstReplay!()).resolves.toMatchObject({status:"succeeded",output:{status:"missing",revision:1}});
  await expect(tamperedReplay!()).rejects.toThrow("original_conflict");
  }finally{await Promise.allSettled(nativeChildren);}
 },{deadline_ms:focusedHistoryDeadlineMs});
},focusedHistoryDeadlineMs+20_000);
