import { requireVideoCreationDocument } from "@onepix/domain";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {tmpdir} from "node:os";
import {NativeSourceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {registerNativeGlobalWorkspace} from "@onepix/persistence";
import { createHash } from "node:crypto";
import { mkdir,  writeFile, rename, realpath } from "node:fs/promises";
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
const packet = resolve(tmpdir(),"windows-native-source-refresh");
const clock = { now: () => new Date("2026-10-01T00:00:00.000Z") };
const forbidden = (): never => { throw Error("Unrelated provider or native mutation"); };

it.each(["changes","replacement","snapshot-corrupt"] as const)("refreshes %s without changing immutable adoption or reviving the old import", async scenario => {
 const evidence = await installCleanupNativeEvidence("local-source-refresh", { evidence_root: packet });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=await realpath(evidence.path), tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);
  const png=new PNG({width:4,height:4});png.data.fill(127);const bytes=PNG.sync.write(png);await writeFile(join(globalRoot,"candidate.png"),bytes);
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const nativeSource=new NativeSourceClient(testRecordLeaseResolver);const globalRootIdentity=await registerNativeGlobalWorkspace(root,globalRoot,expected=>nativeSource.root(globalRoot,expected));
  const files=new ProjectFileService({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden} as never});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
  let sourceReads=0;const sourceStatus=files.sourceStatus.bind(files);files.sourceStatus=async request=>{sourceReads++;return sourceStatus(request);};let readsAtRevocation=0;let originalReceipt:string|undefined;
  let turnIndex=0;let importId="";let adoptionId="";let replay:(()=>Promise<unknown>)|undefined;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as Record<string,unknown>;if(value?.origin)adoptionId=(value.origin as {workspace_adoption:{id:string}}).workspace_adoption.id;if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   if(turnIndex>=2){const saved=turn.source_links?.items.find(item=>item.path==="candidate.png");expect(saved,"New turns discover source identity and refresh revision from the host view").toBeDefined();adoptionId=saved!.adoption_id;expect(saved!.refresh_revision).toBe(Math.min(4,turnIndex-2));}
   if(turnIndex===3){originalReceipt=JSON.stringify((await new FileCreationSourceAdoptionStore(root).get(adoptionId))!.receipt);if(scenario==="replacement"){await rename(join(globalRoot,"candidate.png"),join(globalRoot,"original.png"));await writeFile(join(globalRoot,"candidate.png"),bytes);}else await writeFile(join(globalRoot,"candidate.png"),Buffer.from("changed source bytes"));}
   if(turnIndex===4)await rename(join(globalRoot,"candidate.png"),join(globalRoot,"external-name.png"));
   if(turnIndex===5){const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],false,true);await rename(globalRoot,join(root,"offline"));readsAtRevocation=sourceReads;}
   const input=turnIndex>=2?{schema_version:1,adoption_id:adoptionId,expected_revision:turnIndex-2}:turnIndex===0?{schema_version:1,root_id:"root_global",operation:"import",path:"candidate.png",expected_sha256:sourceDigest}:{schema_version:1,import_operation_id:importId};
   const tool={id:turnIndex>=2?"creation.source.refresh":turnIndex===0?"workspace.import":"creation.source.adopt",version:"1.0.0"};
   if(turnIndex++<6)return {schema_version:2,type:"command",tool,input,assistant_message:"Use the observed local source"};
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal),sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{replay=()=>command.lookup!(input,context);return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:"Use candidate.png in this work"});
  await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:8,tool_call_limit:8,signal});
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
  const observations=events.filter(event=>event.payload.type==="action.observation").map(event=>(event.payload as Extract<typeof event.payload,{type:"action.observation"}>));
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1],"The real imported ResourceRef needs a host adoption receipt, not an invented producer").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:"image",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  const adopted=observations[1]!.output as unknown as {artifact:import("@onepix/domain").ArtifactRef;record:import("@onepix/domain").ArtifactRecord;origin:{workspace_adoption:{id:string;receipt_digest:string}}};
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);

  expect(observations[2]).toMatchObject({status:"succeeded",output:{schema_version:1,status:"unchanged",revision:1,receipt_digest:adopted.origin.workspace_adoption.receipt_digest,affected_shots:[]}});
  expect(observations[3]).toMatchObject({status:"succeeded",output:{status:scenario==="replacement"?"unresolved":"changed",revision:2}});
  expect(observations[4]).toMatchObject({status:"succeeded",output:{status:"missing",revision:3,path:"candidate.png"}});
  expect(observations[5]).toMatchObject({status:"succeeded",output:{status:"permission-revoked",revision:4}});
  expect(sourceReads).toBe(readsAtRevocation);
  expect(JSON.stringify((await new FileCreationSourceAdoptionStore(root).get(adoptionId))!.receipt)).toBe(originalReceipt);
  await expect(replay!()).resolves.toMatchObject({status:"succeeded",output:{status:"permission-revoked",revision:4}});
  expect(sourceReads).toBe(readsAtRevocation);
  expect((await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,adopted.artifact))?.artifact).toEqual(adopted.artifact);

  entry.controller.dependencies.runners=new DesktopCreationRunnerFactory(runner.dependencies);
  await entry.controller.send({task_session_id:id,event_id:"inspect_saved_sources",text:"Report the saved source status without reading the external directory."});
  await entry.controller.continue({task_session_id:id,continuation_id:"fresh_saved_source_turn",model_call_limit:2,tool_call_limit:1,signal});
  if(scenario==="snapshot-corrupt"){
   const state=(await entry.sessions.get(id))!,document=structuredClone(state.document);document.revision++;requireVideoCreationDocument(document).brief.output.duration_frames=30;
   document.artifacts=[{id:"selected_source",revision:0,kind:"image",digest:adopted.artifact.digest,dependencies:[],content:adopted.artifact}];
   requireVideoCreationDocument(document).shots=[{id:"shot_selected",intent:"Use the proven retained source",duration_frames:30,candidates:[{id:"selected_source",revision:0}],selected_visual:{id:"selected_source",revision:0},locked:{visual:false,duration:false,caption:false}}];
   requireVideoCreationDocument(document).timeline={clips:[{id:"selected_clip",shot_id:"shot_selected",artifact:{id:"selected_source",revision:0},start_frame:0,duration_frames:30,source_in_frame:0}]};
   await entry.sessions.reviseDocument({task_session_id:id,operation_id:"select_proven_retained_source",expected_revision:state.revision,document});
  }
  const detail=await service.get({schema_version:1,task_session_id:id});
  expect(detail.creation_source_links).toMatchObject([{adoption_id:adoptionId,status:"permission-revoked",refresh_revision:4,artifact:adopted.artifact,snapshot_status:"retained"}]);
  if(scenario==="snapshot-corrupt"){
   await writeFile(join(tasksRoot,adopted.artifact.task_id,adopted.record.path),Buffer.from("corrupt retained snapshot"));
   await expect(replay!()).rejects.toThrow();
   expect((await service.get({schema_version:1,task_session_id:id})).creation_source_links).toMatchObject([{adoption_id:adoptionId,status:"snapshot-unavailable",snapshot_status:"unavailable",affected_shots:["shot_selected"],artifact:adopted.artifact,refresh_revision:4}]);
  }
  const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],true);await expect(replay!()).rejects.toThrow("work_access_denied");
  expect(compositionRequestSchema.safeParse({schema_version:1,id:"compose_source",parent_operation_id:"compose_parent",expected_parent_digest:"a".repeat(64),task_session_id:id,work:{kind:"existing",revision:0},variant:{id:"authored",revision:0,purpose:"preview",kind:"authored",policy_version:"composition-v1",title_policy:"first_visual_shot"},styles:[],origins:[{artifact:{id:"local_source",revision:0},...adopted.origin}]}).success).toBe(true);
 },{deadline_ms:180000});
},200000);
