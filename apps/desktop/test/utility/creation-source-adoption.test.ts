import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {tmpdir} from "node:os";
import {NativeSourceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {registerNativeGlobalWorkspace} from "@onepix/persistence";
import {createDesktopCompositionHost} from "../../src/utility/composition/host.js";
import {FsCheckpointStore} from "@onepix/persistence";
import { createHash } from "node:crypto";
import { mkdir,  writeFile, rename, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import { compositionRequestSchema } from "@onepix/application";
import { FsArtifactStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOperationStore, TaskResourceStore } from "@onepix/persistence";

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
const packet = resolve(tmpdir(),"windows-native-source-adoption");
const clock = { now: () => new Date("2026-10-01T00:00:00.000Z") };
const forbidden = (): never => { throw Error("Unrelated provider or native mutation"); };

it("adopts an actual committed workspace import into a work artifact and composition origin", async () => {
 const evidence = await installCleanupNativeEvidence("local-source-first", { evidence_root: packet });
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
  let turnIndex=0;let importId="";let replay:(()=>Promise<unknown>)|undefined;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as Record<string,unknown>;if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   const input=turnIndex===0?{schema_version:1,root_id:"root_global",operation:"import",path:"candidate.png",expected_sha256:sourceDigest}:{schema_version:1,import_operation_id:importId};
   const tool={id:turnIndex===0?"workspace.import":"creation.source.adopt",version:"1.0.0"};
   if(turnIndex++<2)return {schema_version:2,type:"command",tool,input,assistant_message:"Use the observed local source"};
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{replay=()=>command.lookup!(input,context);return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:"Use candidate.png in this work"});
  await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:5,tool_call_limit:5,signal});
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
  const observations=events.filter(event=>event.payload.type==="action.observation").map(event=>(event.payload as Extract<typeof event.payload,{type:"action.observation"}>));
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1],"The real imported ResourceRef needs a host adoption receipt, not an invented producer").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:"image",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  const adopted=observations[1]!.output as unknown as {artifact:import("@onepix/domain").ArtifactRef;record:import("@onepix/domain").ArtifactRecord;origin:{workspace_adoption:{id:string;receipt_digest:string}}};
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  await expect(replay!()).resolves.toMatchObject({status:"succeeded",output:{artifact:adopted.artifact}});
  const {createNativeWorkspaceAssetSources}=await import("../../../../packages/node-engine/src/internal/utility/assets/native-workspace-sources.js"),sources=createNativeWorkspaceAssetSources({root,entry:()=>entry,resources,artifacts,inspectImage:async()=>({width:1,height:1,exif_orientation:1}),series:{resolve:async()=>{throw Error("No series grant");}}}),original=await sources.options.readOriginal(adopted.origin.workspace_adoption.id,new AbortController().signal);expect(original.artifact).toEqual(adopted.artifact);expect(original.bytes).toEqual(bytes);const actor={task_session_id:id,task_id:adopted.artifact.task_id,scope:"global",document:(await entry.sessions.get(id))!.document};await sources.options.assertScope(actor as never,original,new AbortController().signal);await expect(sources.options.assertReference(actor as never,{task_id:"task_foreign"} as never,adopted.artifact.task_id,new AbortController().signal)).rejects.toThrow("asset_source_scope_denied");
  const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],false,true);
  await expect(sources.options.assertScope(actor as never,original,new AbortController().signal)).rejects.toThrow("asset_source_scope_denied");
  await authority.updateGrant(id,grant.revision+1,[],false);
  expect((await authority.viewGrant(id)).source_read_revoked).toBe(true);
  await rename(globalRoot,join(root,"source-offline"));
  const retained=await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,adopted.artifact);
  expect(retained?.artifact).toEqual(adopted.artifact);
  // The real host assembly must use this same historical owner, even with the external source offline.
  const concrete=createDesktopCompositionHost({root,tasksRoot,utilityRoot:root,tasks,workspaces,checkpoints:new FsCheckpointStore(tasksRoot),admissions:entry.admissions,sessions:entry.sessions.store,artifacts,resources,runtime:{} as never,runtimeResolver:forbidden,styles:{get:forbidden,readRevision:forbidden},catalog:{getDefault:forbidden},files:{readRange:forbidden} as never,packagedResourcesRoot:resolve("resources"),managedPlaneRoot:root,bridge:{render:forbidden},ids:{nextRenderRequestId:forbidden,nextCorrelationId:forbidden},clock});
  expect(concrete.sourceAuthority.options.workspaceSource).toBeTypeOf("function");
  expect(await concrete.sourceAuthority.options.workspaceSource!(id,adopted.artifact)).toEqual(retained);

  await expect(replay!()).resolves.toMatchObject({status:"succeeded"});
  const access=await authority.viewGrant(id);await authority.updateGrant(id,access.revision,[],true);
  await expect(resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,adopted.artifact)).rejects.toThrow("work_access_denied");
  await expect(concrete.sourceAuthority.options.workspaceSource!(id,adopted.artifact)).rejects.toThrow("work_access_denied");

  expect(compositionRequestSchema.safeParse({schema_version:1,id:"compose_source",parent_operation_id:"compose_parent",expected_parent_digest:"a".repeat(64),task_session_id:id,work:{kind:"existing",revision:0},variant:{id:"authored",revision:0,purpose:"preview",kind:"authored",policy_version:"composition-v1",title_policy:"first_visual_shot"},styles:[],origins:[{artifact:{id:"local_source",revision:0},...adopted.origin}]}).success).toBe(true);
 },{deadline_ms:180000});
},200000);
