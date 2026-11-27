import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import {resourceRefSchema} from "@onepix/domain";
import {parseCreationDecision} from "@onepix/agent-contracts";
import {PipelineRunner} from "@onepix/pipelines";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import {FsEventStore,FsCheckpointStore,FsTaskResourceUsageStore} from "@onepix/persistence";
import {DesktopCreationTaskInitializer} from "../../src/utility/task-session/creation-task-initializer.js";
import {createCreationAnalysisCommand} from "../../src/utility/task-session/creation-live-stage.js";
import {createUtilityAssetAnalysisTaskServiceFactory,verifyCreationAnalysis} from "../../src/utility/task-session/creation-asset-analysis.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {createTaskResourceUsageProviderHost,TaskResourceUsageRecorder} from "../../src/utility/task-resource-usage.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {textPdf,docx} from "./document-fixtures.js";
import {buildDocumentRuntime} from "../../src/build/document-runtime.js";
import {UtilityDocumentExtraction} from "../../src/utility/document-runtime.js";
import {mkdtemp,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import { DefaultTaskCoordinator,canonicalCreationValue } from "@onepix/application";
import { FsArtifactStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOperationStore, TaskResourceStore } from "@onepix/persistence";

import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { WorkspaceHost } from "../../src/main/workspace-host.js";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { createCreatorSourceCommands } from "../../src/utility/task-session/creation-source-adoption.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const packet = resolve("test-results/native-evidence");
const clock = { now: () => new Date("2026-10-01T00:00:00.000Z") };
const forbidden = (): never => { throw Error("Unrelated provider or native mutation"); };

it.each(["pdf","docx","scanned","cancelled"] as const)("analyzes a real imported %s document through the creator and original byte owner", async format => {
 const mode="plan_review";
 const evidence = await installCleanupNativeEvidence("local-document-analysis", { evidence_root: packet });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=evidence.path, tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);
  const bytes=format==="docx"?await docx():textPdf(format==="scanned");const filename=format==="docx"?"candidate.docx":"candidate.pdf";await writeFile(join(globalRoot,filename),bytes);
  const runtime=await realpath(await mkdtemp(join(tmpdir(),"onepix-document-creator-")));await evidence.record({event:"document_runtime_fixture",runtime});await buildDocumentRuntime(runtime);const workerRecords:Promise<void>[]=[];const worker=new UtilityDocumentExtraction(runtime,event=>{workerRecords.push(evidence.record({event:"document_worker",worker:event}));});const documents={extract:async(...args:Parameters<typeof worker.extract>)=>{expect(args[0].timeout_ms).toBeLessThanOrEqual(30000);const result=await worker.extract(...args);if(format==="cancelled")await entry.controller.cancel({task_session_id:`task_session_${"a".repeat(26)}`,operation_id:"cancel_after_document_worker"});return result;}};
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden} as never});
  const initial=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:[...model.capabilities,"vision"]}))})),defaults:{vision:selection}});
  const events=new FsEventStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),retained=new Map<string,typeof snapshot>();
  let entry!:DesktopCreationEntry;let visionCalls=0;
  const lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:[],workflow_catalog:[],release(){},resolveVision:()=>({analyze:async(request:import("@onepix/model-ports").VisionAnalysisRequest)=>{visionCalls++;expect(request.inputs[0]?.resource.task_id).toBe(request.task_id);expect((await resources.resolve(resourceRefSchema.parse(request.inputs[0]!.resource),signal)).mediaType).toBe("image/png");return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"text",response:"Actual scanned page contains colored squares."};}})} as unknown as ProviderRegistryLease;
  const wrapped=createTaskResourceUsageProviderHost({accounting:createCreationProviderAccounting({entry:()=>entry,resources}),recorder:new TaskResourceUsageRecorder({clock:{now:()=>1},epoch_id:`task_usage_epoch_${"a".repeat(26)}`,store:new FsTaskResourceUsageStore(tasksRoot)}),host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease}});
  const analysisFactory=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>entry,resources,documents});
  const completions:Promise<void>[]=[];
  const kernel=new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,initialization:new DesktopCreationTaskInitializer({root,tasksRoot}),publisher:{publish:async()=>{}},execution:{cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},resume:forbidden,start:async(taskId,request,_scope,observer)=>{
   const runner=new PipelineRunner({checkpointStore:checkpoints,clock,requestHasher:{hash:async value=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:forbidden}});
   const context=analysisFactory.create(wrapped.retainCurrent());
   try{const result=await runner.run({taskId,input:request.input,definition:context.definition,services:context.services,signal});return result.status === "awaiting_review" ? {status:result.status,review:result.review} : {status:"completed",output:result.output};}catch(error){await evidence.record({event:"analysis_kernel_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}
  }}});
  entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,events,kernel:{cancel:kernel.cancel.bind(kernel),startWithAcceptance:(...args:Parameters<typeof kernel.startWithAcceptance>)=>{const operation=kernel.startWithAcceptance(...args);completions.push(operation.completion);return operation;}},analysisSnapshot:async()=>({snapshot}),analysis:{verify:(admission,output)=>verifyCreationAnalysis({entry:()=>entry,resources},admission,output)},savedSnapshots:{loadForTask:async id=>retained.get(id)},snapshots:{retainForTasks:async(ids,_scope,options)=>{const original=options?.recoverySnapshot as typeof snapshot|undefined;if(!original||original.snapshot_id!==snapshot.snapshot_id)throw Error("Analysis must restore original snapshot");for(const id of ids)retained.set(id,original);return {snapshot:original,activate:async()=>{},release:async()=>{}};}}});
  try{
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode},capabilities:["creation.compose","asset.analysis"],analysis:{schema_version:1,modes:["document"],limits:{max_source_bytes:20971520,max_frames:12,max_pages:12,max_text_bytes:262144,max_duration_ms:format==="pdf"?120000:30000,max_provider_calls:12,max_output_tokens:8192}},budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
  let receivedAnalysis=false;let turnIndex=0;let importId="";let importedResource:unknown;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as Record<string,unknown>;if(value?.status==="committed"&&typeof value.operation_id==="string"){importId=value.operation_id;importedResource=value.resource;}}
   if(turnIndex===2){const value=turn.observations.find(item=>item.tool.id==="creation.asset.analyze")?.output as Record<string,unknown>|undefined;expect(value).toMatchObject({mode:"document",result_ref:expect.any(Object),text:expect.stringContaining(format==="scanned"?"Actual scanned":"onePix")});receivedAnalysis=true;}
   const input=turnIndex===1?{schema_version:2,document:importedResource,import_operation_id:importId,mode:"document",question:"Read the document and describe scanned pages."}:{schema_version:1,root_id:"root_global",operation:"import",path:filename,expected_sha256:sourceDigest};
   const tool={id:turnIndex===1?"creation.asset.analyze":"workspace.import",version:"1.0.0"};
   if(turnIndex++<2)return parseCreationDecision({schema_version:2,type:"command",tool,input,assistant_message:"Understand the actual document source"});
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [createCreationAnalysisCommand(),...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:"Use candidate.png in this work"});
  await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:5,tool_call_limit:5,signal});
  if(format==="cancelled"){await Promise.allSettled(completions);const state=(await entry.sessions.get(id))!,operation=state.operations.find(op=>op.capability==="asset.analysis")!,admission=(await entry.admissions.get(operation.id))!;expect((await events.read(admission.task_id)).some(value=>value.kind==="pipeline"&&value.event.type==="pipeline.completed"),"A cancelled document extraction must not publish a completed analysis").toBe(false);expect(visionCalls).toBe(0);const saved=JSON.parse(await readFile(join(tasksRoot,admission.task_id,"task-resources.json"),"utf8"));expect(saved.resources.filter((value:{media_type:string})=>value.media_type==="application/json"),"No new extraction/evidence publication after accepted cancellation").toHaveLength(0);return;}
  await Promise.all(completions);
  const analysisTask=(await metadata.get(id))!.run_task_ids.at(-1)!;
  expect((await tasks.loadRun(analysisTask))?.status).toBe("completed");
  await service.observeRunOutcome(analysisTask,"completed");
  const journalEvents:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>journalEvents.push(event));
  const observations=journalEvents.flatMap(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded"?[event.payload]:[]);
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1]).toMatchObject({status:"succeeded",output:{mode:"document",confidence:"unknown",source:{source:{kind:"workspace-document",proof:{resource:{digest:sourceDigest}}},target:{digest:sourceDigest}},document:{source_digest:sourceDigest}}});
  expect(visionCalls).toBe(format==="scanned"?1:0);expect(receivedAnalysis).toBe(true);
  const state=(await entry.sessions.get(id))!,operation=state.operations.find(op=>op.capability==="asset.analysis")!,admission=(await entry.admissions.get(operation.id))!;
  expect((await entry.journal.readHead(id))?.continuation?.status).not.toBe("active");
  expect((await entry.completedAnalysis(admission))?.source.target.digest).toBe(sourceDigest);
  expect((await entry.completedAnalysis(admission))?.text).toContain(format==="scanned"?"Actual scanned":"onePix");
  expect(visionCalls).toBe(format==="scanned"?1:0);
  if(format==="pdf"||format==="docx") {
   const {readNativeScreenplayExtraction}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-extraction.js");
   const verified=await entry.completedAnalysis(admission);if(!verified?.document)throw Error("Original extraction required");
   const extracted=await readNativeScreenplayExtraction({resources,entry:()=>entry},admission,verified.source.target,verified.document.extraction_ref,signal);
   expect(extracted.text).toContain("onePix");expect(extracted.locations.length).toBeGreaterThan(0);
   const before=visionCalls;await readNativeScreenplayExtraction({resources,entry:()=>entry},admission,verified.source.target,verified.document.extraction_ref,signal);expect(visionCalls).toBe(before);
  }
  }finally{await Promise.allSettled(completions);await Promise.all(workerRecords);}
 },{deadline_ms:180000});
},200000);
