import { isCreationConversationEvent } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-conversation.js";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {tmpdir} from "node:os";
import {NativeSourceClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../../tests/support/configure-record-lease.js";
import {registerNativeGlobalWorkspace} from "@onepix/persistence";
import {createDesktopCompositionHost} from "../../src/utility/composition/host.js";
import {FsCheckpointStore} from "@onepix/persistence";
import { createHash } from "node:crypto";
import { mkdir,  writeFile, rename, realpath, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import { defaultCreationLocalToolPolicy } from "@onepix/agent-contracts";
import { compositionRequestSchema, shortDramaPipelineInputSchema } from "@onepix/application";
import { FsArtifactStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOperationStore, FileCreationSourceAdoptionStore, TaskResourceStore } from "@onepix/persistence";

import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { WorkspaceHost } from "../../src/main/workspace-host.js";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { createCreatorSourceCommands, resolveCreationWorkspaceArtifact } from "../../src/utility/task-session/creation-source-adoption.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";
import { NativeAdoptedAssetSources } from "../../../../packages/node-engine/src/internal/utility/assets/adopted-sources.js";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { canonicalCreationValue } from "@onepix/application";
import { creationModelFixture } from "./creation-model-fixture.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { productionAuthoringFixture } from "../../../../packages/application/test/production-authoring-fixture.js";
import { productionFixture } from "../../../../packages/application/test/production-snapshot-fixture.js";
const packet = resolve(tmpdir(),"windows-native-source-adoption");
const clock = { now: () => new Date("2026-10-01T00:00:00.000Z") };
const forbidden = (): never => { throw Error("Unrelated provider or native mutation"); };

it.each(["complete", "interrupted", "missing", "large video", "short drama","batch","resume batch"])("adopts an actual committed workspace import into a work artifact and composition origin (%s)", async mode => {
 const evidence = await installCleanupNativeEvidence("local-source-first", { evidence_root: packet });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=await realpath(evidence.path), tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);
  const png=new PNG({width:4,height:4});png.data.fill(127);const large = mode === "large video";
  const bytes = large ? Buffer.alloc(17 * 1024 * 1024) : PNG.sync.write(png);
  const filename = large ? "candidate.mp4" : "candidate.png";
  if (large) bytes.write("ftypisom", 4);
  await writeFile(join(globalRoot,filename),bytes);
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  const batch = mode === "batch" || mode === "resume batch";
  const batchFiles=[{root_id:"root_global",path:filename,id:"character"},{root_id:"root_global",path:"第二张.png",id:"scene"}];
  if(batch){png.data.fill(32);await writeFile(join(globalRoot,"第二张.png"),PNG.sync.write(png));}
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const nativeSource=new NativeSourceClient(testRecordLeaseResolver);const globalRootIdentity=await registerNativeGlobalWorkspace(root,globalRoot,expected=>nativeSource.root(globalRoot,expected));
  const files=new ProjectFileService({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({nativeSource,globalRootIdentity,globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  let authorityClockOffset=0;
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()+authorityClockOffset});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden} as never});
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
  let turnIndex=0;let importId="";let replay:(()=>Promise<unknown>)|undefined;let reconcile:(()=>Promise<unknown>)|undefined;let foreignReconcile:(()=>Promise<unknown>)|undefined;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as Record<string,unknown>;if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   if(batch){
    if(turnIndex++===0)return {schema_version:2,type:"command",tool:{id:"workspace.stat",version:"1.0.0"},
     input:{schema_version:1,root_id:"root_global",operation:"stat",path:filename},
     assistant_message:"准备两张参考图",source_batch:{schema_version:1,files:batchFiles}};
    return {schema_version:2,type:"reply",assistant_message:"已完成",rolling_summary:"Prepared"};
   }
   const input=turnIndex===0?{schema_version:1,root_id:"root_global",operation:"import",path:filename,expected_sha256:sourceDigest}:{schema_version:1,import_operation_id:importId};
   const tool={id:turnIndex===0?"workspace.import":"creation.source.adopt",version:"1.0.0"};
   if(turnIndex++<2)return {schema_version:2,type:"command",tool,input,assistant_message:"Use the observed local source"};
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async(session,ref)=>
   (await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},session,ref))?.artifact,commands:async(_state,binding)=>{
   await authority.describe(id);
   return [...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{replay=()=>command.lookup!(input,context);reconcile=()=>command.reconcile!(input,context);foreignReconcile=()=>command.reconcile!(input,{...context,request:{...context.request,idempotency_key:"e".repeat(64)}});return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  if(mode==="missing"||mode==="interrupted"){
   const put=artifacts.put.bind(artifacts);
   vi.spyOn(artifacts,"put").mockImplementationOnce(async input=>{
    if(mode==="missing")throw Error("publication_response_lost");
    return put({...input,admit:async()=>{await input.admit?.();if(await artifacts.readSnapshot(input.task_id,input.path))throw Error("publication_response_lost");}});
   });
  }
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:batch?"Use candidate.png and 第二张.png as work references":`Use ${filename} in this work`});
  if(mode==="resume batch"){
   const append=entry.journal.append.bind(entry.journal);
   let actions=0;
   const crash=vi.spyOn(entry.journal,"append").mockImplementation(async (event,rev)=>{
    const result=await append(event,rev);
    if(event.payload.type==="action.intent" && ++actions===3)throw Error("test_after_adopt_intent");
    return result;
   });
   await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:2,tool_call_limit:7,signal});
   crash.mockRestore();
   const before=(await entry.sessions.get(id))!;
   const cursor=(await entry.journal.readHead(id))!.continuation!;
   expect(cursor.active_decision?.source_batch?.index).toBe(2);
   expect(cursor.active_action).toBeDefined();
   const resume={schema_version:1 as const,task_session_id:id,expected_revision:before.revision,document_revision:before.document.revision,operation_id:`task_session_operation_${"b".repeat(26)}`};
   await service.creationContinue(resume);
   await service.creationContinue(resume);
  } else {
   await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:batch?2:5,tool_call_limit:batch?7:5,signal});
  }
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
  const observations=events.filter(event=>event.payload.type==="action.observation").map(event=>(event.payload as Extract<typeof event.payload,{type:"action.observation"}>));
  if(batch){
   expect(observations.map(o=>o.status==="succeeded"?o.status:o.output)).toEqual(Array(7).fill("succeeded"));
   expect(events.filter(e=>e.payload.type==="model.request")).toHaveLength(2);
   expect(events.filter(e=>e.payload.type==="model.decision"&&isCreationConversationEvent(e))).toHaveLength(2);
   expect(events.filter(e=>e.payload.type==="action.intent"&&isCreationConversationEvent(e))).toHaveLength(7);
   expect(events.filter(e=>e.payload.type==="application.receipt")).toHaveLength(1);
   expect(turnIndex).toBe(2);
   const saved=(await entry.sessions.get(id))!;
   expect(saved.document.artifacts.map(a=>a.id)).toEqual(["character","scene"]);
   const docs=saved.document.artifacts;
   expect(docs[0]!.digest).toBe(sourceDigest);
   expect(docs[1]!.digest).not.toBe(sourceDigest);
   for(const a of docs)expect(await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,a.content,signal)).toMatchObject({artifact:a.content});
   return;
  }
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  if(mode==="missing"||mode==="interrupted"){
   expect(observations[1]).toMatchObject({status:"unknown",output:{reason:"source_adoption_incomplete"}});
   await expect(replay!()).resolves.toMatchObject({status:"unknown"});
  }
  if(mode==="missing"){
   const sourceTask=(observations[0]!.output as {resource:{task_id:string}}).resource.task_id;
   expect(await artifacts.list(sourceTask)).toEqual([]);
   await expect(foreignReconcile!()).rejects.toThrow("source_adoption_original_conflict");
   await rename(join(globalRoot,filename),join(globalRoot,"original-offline"));
   await expect(reconcile!()).rejects.toThrow("source_adoption_source_changed");
   await writeFile(join(globalRoot,filename),bytes);
   await expect(reconcile!()).rejects.toThrow("source_adoption_authority_changed");
   await rename(join(globalRoot,filename),join(globalRoot,"replacement-same-content"));
   await rename(join(globalRoot,"original-offline"),join(globalRoot,filename));
   authorityClockOffset=60*60*1000;
   await expect(reconcile!()).rejects.toThrow("workspace_time_expired");
   authorityClockOffset=0;
   expect(await artifacts.list(sourceTask)).toEqual([]);
  }
  if(mode==="interrupted"){
   await expect(foreignReconcile!()).rejects.toThrow("source_adoption_original_conflict");
   const task=(observations[0]!.output as {resource:{task_id:string}}).resource.task_id;
   const record=(await artifacts.list(task))[0]!,id=record.path.slice("adopted/".length,-4);
   const receipts=new FileCreationSourceAdoptionStore(root);
   expect(JSON.parse(await readFile(join(tasksRoot,task,"artifact-pending.json"),"utf8")).artifact.path).toBe(record.path);
   await writeFile(join(tasksRoot,task,record.path),new Uint8Array(bytes.length).fill(1));
   await expect(reconcile!()).rejects.toThrow();
   expect((await receipts.get(id))?.receipt).toBeUndefined();
   await writeFile(join(tasksRoot,task,record.path),bytes);
   await rename(globalRoot,join(root,"source-temporarily-offline"));
  }
  let adoption:unknown=observations[1];
  if(mode==="interrupted"||mode==="missing"){
   const before=(await entry.sessions.get(id))!;
   await service.creationContinue({schema_version:1,task_session_id:id,expected_revision:before.revision,document_revision:before.document.revision,operation_id:`task_session_operation_${"b".repeat(26)}`});
   const recovered:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>recovered.push(event));
   adoption=recovered.findLast(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded"&&event.payload.output!==null&&typeof event.payload.output==="object"&&"origin" in event.payload.output)?.payload;
  }
  if(mode==="interrupted"){
   await rename(join(root,"source-temporarily-offline"),globalRoot);
   const task=(observations[0]!.output as {resource:{task_id:string}}).resource.task_id;
   await expect(readFile(join(tasksRoot,task,"artifact-pending.json"))).rejects.toMatchObject({code:"ENOENT"});
   expect(await artifacts.list(task)).toHaveLength(1);
  }
  expect(adoption,"The committed import must produce a single verified artifact under the original adoption").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:large?"video":"image",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  const adopted=(adoption as {output:unknown}).output as unknown as {artifact:import("@onepix/domain").ArtifactRef;record:import("@onepix/domain").ArtifactRecord;origin:{workspace_adoption:{id:string;receipt_digest:string}}};
  if (large) {
   expect(adopted.record).toMatchObject({size:bytes.length, sha256:sourceDigest, kind:"video"});
   expect((await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,adopted.artifact))?.record).toEqual(adopted.record);
   expect(await replay!()).toMatchObject({status:"succeeded"});
   return;
  }
  expect(await artifacts.get(adopted.artifact.task_id,adopted.record.path)).toEqual(bytes);
  await expect(replay!()).resolves.toMatchObject({status:"succeeded",output:{artifact:adopted.artifact}});
  const {createNativeWorkspaceAssetSources}=await import("../../../../packages/node-engine/src/internal/utility/assets/native-workspace-sources.js"),sources=createNativeWorkspaceAssetSources({root,entry:()=>entry,resources,artifacts,inspectImage:async()=>({width:1,height:1,exif_orientation:1}),series:{resolve:async()=>{throw Error("No series grant");}}}),original=await sources.options.readOriginal(adopted.origin.workspace_adoption.id,new AbortController().signal);expect(original.artifact).toEqual(adopted.artifact);expect(original.bytes).toEqual(bytes);const actor={task_session_id:id,task_id:adopted.artifact.task_id,scope:"global",document:(await entry.sessions.get(id))!.document};await sources.options.assertScope(actor as never,original,new AbortController().signal);await expect(sources.options.assertReference(actor as never,{task_id:"task_foreign"} as never,adopted.artifact.task_id,new AbortController().signal)).rejects.toThrow("asset_source_scope_denied");
  // The current pipeline owner is isolated from the real native import/adoption evidence.
  const prepared=await assetHostFixture(),admission=prepared.f.admission,owner=(await new FileWorkspaceOwnerStore(root).get(id))!;
  admission.task_session_id=id;admission.scope="global";delete admission.project_id;
  const currentDocument = (await entry.sessions.get(id))!.document;
  admission.document.id=currentDocument.id;admission.document.revision=currentDocument.revision;
  if(admission.document.work_kind!=="asset_preparation"||"kind"in admission.request)throw Error("fixture_asset_document_required");
  if (mode === "short drama") {
   const drama = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
   const document = productionFixture().document;
   document.id = currentDocument.id;
   document.revision = currentDocument.revision;
   const original = { id: "workspace_portrait", revision: 0 };
   const pin = drama.characters[0]!.role_id;
   document.artifacts.push({ ...original, kind: "image", digest: adopted.artifact.digest, dependencies: [], content: adopted.artifact });
   document.continuity = { schema_version: 1, visual_pins: [{ id: pin, kind: "character", artifact: original, locked: true }], voice_pins: [] };
   document.shots[0]!.continuity = { visuals: [{ pin_id: pin, role: "reference_image" }] };
   drama.work = { id: document.id, revision: document.revision, digest: createHash("sha256").update(canonicalCreationValue(document)).digest("hex") };
   drama.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact = adopted.artifact;
   admission.document = document;
   admission.request = { ...admission.request, pipeline_id: "short-drama", input: JSON.parse(JSON.stringify(drama)) };
   admission.local_tool_policy = { ...defaultCreationLocalToolPolicy, asset_access: { read_global: false, write_global: false } };
  } else {
   prepared.input.plan.assets[0]!.nodes[0]!.reference_artifact=adopted.artifact;
   admission.document.preparation=prepared.input.plan;
   prepared.input.work={id:admission.document.id,revision:admission.document.revision,digest:createHash("sha256").update(canonicalCreationValue(admission.document)).digest("hex")};
   admission.request.input=JSON.parse(JSON.stringify(prepared.input));
  }
  admission.workspace_output_owner={schema_version:1,task_session_id:id,task_id:owner.task_id,original_sha256:owner.original_sha256};
  prepared.f.state.document=admission.document;
  const conditioning=new NativeAdoptedAssetSources({root,resources,artifacts,manifest:forbidden,entry:()=>({dependencies:entry.dependencies,originalAdmission:async()=>admission,sessions:{get:async()=>prepared.f.state,store:entry.sessions.store}} as unknown as DesktopCreationEntry)});
  await expect(conditioning.conditioningReference(admission,adopted.artifact,signal)).resolves.toMatchObject({record:adopted.record,media_type:"image/png"});
  const narrowed=await authority.viewGrant(id);
  await authority.updateGrant(id,narrowed.revision,[],false,false,[{schema_version:1,path:"candidate.png",read:false}]);
  await expect(conditioning.assertConditioningOwner(admission,adopted.artifact,signal)).rejects.toThrow("asset_conditioning_reference_scope_denied");
  await authority.updateGrant(id,narrowed.revision+1,[],false,false,[]);
  const grant=await authority.viewGrant(id);await authority.updateGrant(id,grant.revision,[],false,true);
  await expect(conditioning.assertConditioningOwner(admission,adopted.artifact,signal)).rejects.toThrow("asset_source_scope_denied");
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
