import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
import {StandardMediaService,StandardArtifactManifestRegistry} from "../../src/utility/standard/media-service.js";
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
import { mkdir,  writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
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

// Two independent native import/adoption paths run before the shared vision request.
for (const compare of [false,true]) it(compare ? "compares two authorized native clips through the actual creator" :
 "analyzes sampled native video frames and cut candidates through the actual creator", async()=>{
 const mode="direct";
 const evidence = await installCleanupNativeEvidence(compare?"local-video-comparison":"local-video-analysis", { evidence_root: packet });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=evidence.path, tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);
  const h=await harness();await evidence.record({event:"media_fixture",root:h.root});
  const video=await h.run(["-f","lavfi","-i","color=c=red:s=64x48:r=4:d=1","-f","lavfi","-i","color=c=blue:s=64x48:r=4:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0,setpts=PTS+5/TB[v]","-map","[v]","-fps_mode","passthrough","-c:v","libx264","-copyts"],"mp4");
  const bytes=video.bytes;await writeFile(join(globalRoot,"candidate.mp4"),bytes);
  const sourceDigest=createHash("sha256").update(bytes).digest("hex");
  let alternateDigest="";
  if(compare){
   const alternate=await h.run(["-f","lavfi","-i","color=c=blue:s=64x48:r=4:d=2","-c:v","libx264"],"mp4");
   alternateDigest=createHash("sha256").update(alternate.bytes).digest("hex");
   await writeFile(join(globalRoot,"alternate.mp4"),alternate.bytes);
  }
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden} as never});
  const initial=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:[...model.capabilities,"vision"]}))})),defaults:{vision:selection}});
  const events=new FsEventStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),retained=new Map<string,typeof snapshot>();
  let entry!:DesktopCreationEntry;let visionCalls=0;
  const lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:[],workflow_catalog:[],release(){},resolveVision:()=>({analyze:async(request:import("@onepix/model-ports").VisionAnalysisRequest)=>{visionCalls++;expect(request.response_format).toBe("json");const frames=[];for(const [sample_index,input] of request.inputs.entries()){expect(input.resource.task_id).toBe(request.task_id);const image=PNG.sync.read(Buffer.from((await resources.resolve(resourceRefSchema.parse(input.resource),signal)).bytes)),color=image.data[0]!>image.data[2]! ? "red" : "blue";frames.push({sample_index,description:`Actual sampled frame is ${color}.`});}
   if(compare){
    expect(frames.map(frame=>frame.description)).toEqual(["red","red","blue","blue","blue","blue"].map(color=>"Actual sampled frame is "+color+"."));
    return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:{
     frames:frames.slice(0,3),continuity:[],comparisons:[{comparison_index:0,primary_indices:[0,2],candidate_indices:[0,2],status:"prefer-candidate",explanation:"The comparison stays blue."}],
    }};
   }
   return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:{frames,continuity:[]}};}})} as unknown as ProviderRegistryLease;
  const wrapped=createTaskResourceUsageProviderHost({accounting:createCreationProviderAccounting({entry:()=>entry,resources}),recorder:new TaskResourceUsageRecorder({clock:{now:()=>1},epoch_id:`task_usage_epoch_${"a".repeat(26)}`,store:new FsTaskResourceUsageStore(tasksRoot)}),host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease}});
  const media=new StandardMediaService({artifactManifest:new StandardArtifactManifestRegistry(),artifactStore:artifacts,runtimeResolver:async()=>h.runtime,utilityRoot:h.root,resourceBytes:{resolve:async(reference,signal)=>({reference,bytes:(await resources.resolve(reference,signal)).bytes})}});
  const analysisFactory=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>entry,resources,media});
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
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode},capabilities:["creation.compose","asset.analysis"],analysis:{schema_version:1,modes:["video"],limits:{max_source_bytes:20971520,max_frames:compare?6:3,max_pages:12,max_text_bytes:262144,max_duration_ms:30000,max_provider_calls:12,max_output_tokens:8192}},budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
  let sawAnalysis=false;let turnIndex=0;let importId="";let sourceArtifact:unknown,alternateArtifact:unknown;const analysisTurn=compare?4:2;
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){const value=observation.output as Record<string,unknown>;if(value?.artifact){
    if((value.artifact as {digest:string}).digest===alternateDigest)alternateArtifact=value.artifact;
    else sourceArtifact=value.artifact;
   }if(value?.status==="committed"&&typeof value.operation_id==="string")importId=value.operation_id;}
   if(turnIndex===analysisTurn+1){const value=turn.observations.find(item=>item.tool.id==="creation.asset.analyze")?.output as Record<string,unknown>|undefined;expect(value).toMatchObject({mode:"video",coverage:{kind:"sampled-video",complete:false},video:{scenes:expect.any(Array)}});sawAnalysis=true;}
   const analyzing=turnIndex===analysisTurn,importing=turnIndex%2===0;
   const input=analyzing?{schema_version:2,artifact:sourceArtifact,mode:"video",question:"Read the actual picture text and describe its color.",
    ...(compare?{comparisons:[{role:"candidate",purpose:"appearance",artifact:alternateArtifact}]}:{})}
    :importing?{schema_version:1,root_id:"root_global",operation:"import",path:turnIndex===0?"candidate.mp4":"alternate.mp4",expected_sha256:turnIndex===0?sourceDigest:alternateDigest}
    :{schema_version:1,import_operation_id:importId};
   const tool={id:analyzing?"creation.asset.analyze":importing?"workspace.import":"creation.source.adopt",version:"1.0.0"};
   if(turnIndex++<=analysisTurn)return parseCreationDecision({schema_version:2,type:"command",tool,input,assistant_message:"Use the observed local source"});
   return {schema_version:2,type:"reply",assistant_message:"The source was adopted",rolling_summary:"Local source"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact:async()=>{},commands:async(_state,binding)=>{
   await authority.describe(id);
   return [createCreationAnalysisCommand(),...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"choose_local_source",text:compare?"Compare candidate.mp4 and alternate.mp4, prefer a blue background":"Use candidate.mp4 in this work"});
  await entry.controller.continue({task_session_id:id,continuation_id:"source_run",model_call_limit:compare?8:5,tool_call_limit:compare?8:5,signal});
  await Promise.all(completions);
  const analysisTask=(await metadata.get(id))!.run_task_ids.at(-1)!;
  expect((await tasks.loadRun(analysisTask))?.status).toBe("completed");
  await service.observeRunOutcome(analysisTask,"completed");
  const journalEvents:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>journalEvents.push(event));
  const observations=journalEvents.flatMap(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded"?[event.payload]:[]);
  expect(observations[0]).toMatchObject({status:"succeeded",output:{status:"committed",resource:{digest:sourceDigest}}});
  expect(observations[1],"The real imported ResourceRef needs a host adoption receipt, not an invented producer").toMatchObject({status:"succeeded",output:{schema_version:1,artifact:{kind:"video",digest:sourceDigest},origin:{workspace_adoption:{id:expect.any(String),receipt_digest:expect.any(String)}}}});
  expect(visionCalls).toBe(1);
  expect(observations[analysisTurn]).toMatchObject({status:"succeeded",output:{mode:"video",basis:"model-derived",confidence:"unknown",description:expect.stringContaining("Actual sampled")}});

  if(compare)expect(observations[analysisTurn]).toMatchObject({output:{video:{comparisons:[{artifact:{digest:alternateDigest},status:"prefer-candidate"}]}}});
  expect(sawAnalysis).toBe(true);
  const state=(await entry.sessions.get(id))!,operation=state.operations.find(op=>op.capability==="asset.analysis")!,admission=(await entry.admissions.get(operation.id))!;
  expect((await entry.journal.readHead(id))?.continuation?.status).not.toBe("active");
  expect((await entry.completedAnalysis(admission))?.source.target.digest).toBe(sourceDigest);
  expect((await entry.completedAnalysis(admission))?.text).toContain("Actual sampled");
  expect(visionCalls).toBe(1);
  }finally{await Promise.allSettled(completions);}
 },{deadline_ms:compare?360000:180000});
},compare?380000:200000);
