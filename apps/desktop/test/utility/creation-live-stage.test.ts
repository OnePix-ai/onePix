import { canonicalJson } from "@onepix/agent-planning";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { ProjectOutputPublisher } from "../../src/utility/project-output-publisher.js";
import { NativeFsGuardClient } from "../../src/native-fs-guard/client.js";
import { nativeFsGuardTarget } from "../../src/native-fs-guard/startup.js";
import { createDesktopCompositionHost } from "../../src/utility/composition/host.js";
import { DesktopSystemStylePreparation } from "../../src/utility/resources/system-style-preparation.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { desktopCreationResourcePolicyKeys } from "../../src/utility/resources/creation-access.js";
import { createCreatorResourceCommands } from "../../src/utility/resources/creator-commands.js";
import { loadCreationResources } from "../../src/utility/task-session/creation-resources.js";
import { createCreationComposeCommand } from "../../src/utility/task-session/creation-live-stage.js";
import { createCreationCompositionDefinition } from "@onepix/pipelines/creation-composition";
import { DesktopCreationTaskInitializer } from "../../src/utility/task-session/creation-task-initializer.js";
import { WorkspacePublicationOwnerResolver } from "../../src/utility/task-session/workspace-publication-owner.js";
import { creationAdmissionIdentity, parseCreationDecision, type CreationDecisionV1 } from "@onepix/agent-contracts";
import { mkdtemp, rm, readFile, mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, describe, afterAll, beforeEach, afterEach } from "vitest";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { createPipelineCommandDefinition } from "@onepix/agent-execution";
import { createStandardInput, DefaultTaskCoordinator, pipelineRunCompositionIdentitySchema, unwrapResource } from "@onepix/application";
import { FsProjectRepository, FsProjectOutputIntentStore, TaskResourceStore, FsArtifactStore, FsCheckpointStore, FsEventStore, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FileProducerCheckpointStore, FileCreationJournalStore, FilePipelineRunCompositionStore } from "@onepix/persistence";
import { PipelineRunner, createStandardDefinition, standardProviderSnapshotTraceSchema, type StandardServices } from "@onepix/pipelines";
import { skillManifestSchema } from "@onepix/skills";
import { SkillResourceOwner } from "@onepix/library-management";
import { creationDocumentSchema, artifactRefSchema, templateBundleRefSchema } from "@onepix/domain";
import { DesktopProducerCheckpointStore } from "../../src/utility/composition/producer-checkpoint-store.js";
import { DesktopPipelineTerminalOwner } from "../../src/utility/composition/pipeline-terminal-owner.js";
import { DesktopCreationCompositionAuthority, compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { StandardMediaService, StandardArtifactManifestRegistry } from "../../src/utility/standard/media-service.js";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { imageBytes, imagePlan } from "../../../../packages/media/test/composition-fixture.js";
import { renderTextMeasurementsSchema } from "@onepix/media";

const clock = { now: () => new Date("2026-09-12T00:00:00.000Z") };
let phaseSignal:AbortSignal=new AbortController().signal;
const signal = () => phaseSignal;
const forbidden = (): never => { throw Error("Unexpected external transport"); };
const selection = { profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "openai-compatible", model_id: "model-b" };

// External speech and static-render transports return deterministic real bytes.
// The standard definition, coordinator, runner, ledger, stores and media executor are production owners.
describe.sequential("live stage and common composition with one original owner",()=>{
 let root:string|undefined,composePhase:(()=>Promise<void>)|undefined,observeComposePhase:(()=>Promise<void>)|undefined,cancelPhase:(()=>Promise<void>)|undefined,closeStyle:(()=>Promise<void>)|undefined;
 let phaseController=new AbortController(),deadline:ReturnType<typeof setTimeout>|undefined,failed=false,deadlineFired=false,started=0;
 const pending=new Set<Promise<unknown>>(),timings:{phase:string;elapsed_ms:number;outcome?:string}[]=[];
 const watch=<T,>(running:Promise<T>):Promise<T>=>{pending.add(running);void running.then(()=>pending.delete(running),()=>pending.delete(running));return running;};
 const timed=async<T,>(phase:string,run:()=>Promise<T>):Promise<T>=>{
  timings.push({phase:`${phase}:begin`,elapsed_ms:Math.round(performance.now()-started)});
  try{const result=await watch(run());timings.push({phase:`${phase}:end`,elapsed_ms:Math.round(performance.now()-started)});return result;}
  catch(error){failed=true;timings.push({phase:`${phase}:error`,elapsed_ms:Math.round(performance.now()-started),outcome:error instanceof Error?error.message:String(error)});throw error;}
 };
 beforeEach(context=>{
  if(failed)throw Error("Previous media phase failed; retain original evidence without new effects");
  phaseController=new AbortController();phaseSignal=phaseController.signal;started=performance.now();timings.length=0;deadlineFired=false;
  const limit=context.task.name.startsWith("publishes")?170000:100000;
  deadline=setTimeout(()=>{failed=true;deadlineFired=true;console.info("media-phase-deadline",JSON.stringify({case:context.task.name,timings}));phaseController.abort(Error("Bounded media test expired"));},limit);
 });
 afterEach(async context=>{
  if(deadline)clearTimeout(deadline);
  if(context.task.result?.state==="fail"){failed=true;phaseController.abort(Error("Media test failed"));}
  while(pending.size)await Promise.allSettled([...pending]);
  console.info("media-phase-settled",JSON.stringify({case:context.task.name,root,failed,timings}));
  if(failed&&root){const events:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await new FileCreationJournalStore(root).visit(`task_session_${"x".repeat(26)}`,event=>events.push(event));console.info("media-retained-original-journal",JSON.stringify(events.map(event=>({event_id:event.event_id,sequence:event.sequence,payload:event.payload}))));}
  if(deadlineFired)throw Error("Bounded media phase expired; original promises settled and evidence retained");
 },20000);
 afterAll(async()=>{while(pending.size)await Promise.allSettled([...pending]);await closeStyle?.();if(root&&!failed)await rm(root,{recursive:true,force:true});});
 it("publishes the real producer and recovers original evidence",async()=>{
 const fixtureRoot=await realpath(await mkdtemp(join(tmpdir(), "onepix-live-stage-")));root=fixtureRoot;
 { const root=fixtureRoot;
  const tasksRoot = join(root,"tasks"), metadata = new FileTaskSessionStore(root), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot,clock), events = new FsEventStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot);
  const id = `task_session_${"x".repeat(26)}`; let ownerTask = "";
  const globalRoot=join(root,"global"),leaseRoot=join(root,"leases"),projects=new FsProjectRepository(join(root,"projects"));
  await mkdir(globalRoot);await mkdir(leaseRoot);
  const files=new ProjectFileService({globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const mainAuthority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const target=nativeFsGuardTarget(process.platform,process.arch);
  const publication=new ProjectOutputPublisher({globalWorkspaceRoot:globalRoot,outputOwner:new WorkspacePublicationOwnerResolver({root,tasksRoot}),artifacts,intents:new FsProjectOutputIntentStore(tasksRoot,clock),nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",target),target}),projects,workspaces});
  const template = templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)});
  const input = createStandardInput({schema_version:2,mode:"fixed",text:"光影之间，看见故事。",title:"山河 · 一素",split_mode:"line",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}}, {defaultTemplate:template});
  const command = parseCreationDecision({schema_version:1 as const,type:"command" as const,tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input},assistant_message:"Generate this stage"});
  if(command.type!=="command")throw Error("Command fixture required");
  let decisions: CreationDecisionV1[] = [command],trialId="",validateAfterCompose=false,claimFirstCompose=false;
  let preparedCase:{example_id:string;check_id:string;input_digest:string}|undefined;
  let providerCalls = 0, starts = 0, decisionCalls=0; let kernelError: unknown, compositionError: unknown;const resourceFailures:string[]=[];
  const model = creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{decisionCalls++;for(const item of turn.observations){const output=item.output;if(typeof output==="object"&&output!==null&&"trial_id" in output&&typeof output.trial_id==="string"){trialId=output.trial_id;if("cases" in output&&Array.isArray(output.cases)){const exact=output.cases.find((value:unknown)=>typeof value==="object"&&value!==null&&"example_id" in value&&value.example_id==="selected-preview"&&"check_id" in value&&value.check_id==="video");if(typeof exact==="object"&&exact!==null&&"input_digest" in exact&&typeof exact.input_digest==="string")preparedCase={example_id:"selected-preview",check_id:"video",input_digest:exact.input_digest};}}}const next=decisions.shift();if(next){if(claimFirstCompose&&next.type==="command"&&next.tool.id==="creation.compose"){expect(preparedCase).toBeDefined();claimFirstCompose=false;return parseCreationDecision({...next,skill_trial:{schema_version:1,trial_id:trialId,example_id:preparedCase!.example_id,check_id:preparedCase!.check_id,input_digest:preparedCase!.input_digest}});}return next;}if(validateAfterCompose&&trialId){validateAfterCompose=false;return parseCreationDecision({schema_version:1,type:"command",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{schema_version:1,action:"validate",identity:{kind:"skill",id:"media.compose.trial",scope:{kind:"global"}},expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Validate original composed preview"},assistant_message:"Validate retained composition"});}return {schema_version:1,type:"reply",assistant_message:"Stage ready",rolling_summary:"Stage ready"};}});
  const runtime = await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:new URL("../../../..",import.meta.url).pathname});
  const manifest = new StandardArtifactManifestRegistry(), media = new StandardMediaService({artifactManifest:manifest,artifactStore:artifacts,utilityRoot:root,runtimeResolver:async()=>runtime});
  const publish = async(task_id:string,bytes:Uint8Array,kind:"image"|"audio",path:string)=>{
   const record = await artifacts.put({task_id,bytes,kind,path});
   const artifact = artifactRefSchema.parse({schema_version:1,task_id,id:`art_${compositionDigest(path).slice(0,26)}`,kind,digest:record.sha256}); manifest.bind(artifact,record);
   return {artifact,path:record.path,size:record.size};
  };
  const wave = Buffer.alloc(44+48000*2);wave.write("RIFF",0);wave.writeUInt32LE(wave.length-8,4);wave.write("WAVEfmt ",8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write("data",36);wave.writeUInt32LE(96000,40);
  const services: StandardServices = { clock,media,get composition(){return {prepare:host.fullPipeline.prepare.bind(host.fullPipeline),compose:async(request:Parameters<typeof host.fullPipeline.compose>[0],active:AbortSignal)=>{try{return await host.fullPipeline.compose(request,active);}catch(error){compositionError=error instanceof Error?error.stack:error;throw error;}},verifyPublication:host.fullPipeline.verifyPublication.bind(host.fullPipeline)};},
   workspace:{prepare:async()=>{}},persistence:{saveMetadata:(taskId,value)=>tasks.saveMetadata(taskId,value),saveStoryboard:(taskId,value)=>tasks.saveStoryboard(taskId,value)},
   templates:{describe:async()=>({bundle:template,canvas:{width:1080,height:1920},category:"static",compatible_resource_fields:[],default_parameters:{},frame_template:"fixture.frame",media_workflow:null,visual_prompt_prefix:""})},
   capabilities:{resolve:async()=>({adapter:{id:"fixture",version:"1.0.0"},execution:"direct",media_kind:"audio",registry_identity:null,runninghub_eligible:false,selection,supports_cancel:false})},
   content:{narrations:forbidden,title:forbidden,visualPrompts:forbidden},
   assets:{generateImage:forbidden,generateVideo:forbidden,render:forbidden,submitWorkflow:forbidden,collectWorkflow:forbidden,cancelWorkflow:forbidden,
    synthesizeSpeech:async request=>{providerCalls++;const output=await publish(request.task_id,wave,"audio","frames/0/speech.wav");return {...output,probe:await media.probe(output.artifact,signal())};},
    publishGraphic:async request=>publish(request.task_id,imageBytes([40,90,130],request.width,request.height),"image","frames/0/composed.png"),
    publishStatic:async request=>{const output=await publish(request.task_id,imageBytes([40,90,130],1080,1920),"image","frames/0/composed.png");return {...output,image_summary:{has_alpha:false,width:1080,height:1920,sha256:output.artifact.digest}};},
   }
  };
  let entry!: DesktopCreationEntry;
  let host!: ReturnType<typeof createDesktopCompositionHost>;
  const authority = ()=>new DesktopCreationCompositionAuthority({admissions:entry.admissions,sessions:entry.sessions.store,tasks,workspaces,artifacts,checkpoints,producerCheckpoints:new FileProducerCheckpointStore(root),journal:entry.journal});
  const wrapper = ()=>new DesktopProducerCheckpointStore({checkpoints,captures:new FileProducerCheckpointStore(root),authority:authority()});
  const completions:Promise<void>[]=[];
  const kernel = new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,completion:publication,initialization:new DesktopCreationTaskInitializer({root,tasksRoot}),publisher:{publish:async()=>{}},execution:{cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},resume:forbidden,start:async(taskId,request,_scope,observer)=>{
   starts++;const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root,tasksRoot,tasks,workspaces,checkpoints,artifacts,creationAuthority:authority()}),checkpointStore:wrapper(),clock,requestHasher:{hash:async value=>compositionDigest(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:forbidden}});
   try { const snapshot=retainedSnapshots.get(taskId);const result=request.pipeline_id==="creation.compose"?await runner.run({taskId,definition:createCreationCompositionDefinition(),input:request.input,services:{composition:host.pipeline},signal:signal()}):await runner.run({taskId,definition:createStandardDefinition({provider_snapshot:standardProviderSnapshotTraceSchema.parse({provider_snapshot_id:snapshot?.snapshot_id,provider_snapshot_sha256:snapshot?.snapshot_id.slice("provider_snapshot_".length)})}),input:request.input,services,signal:signal()});return result.status === "awaiting_review" ? {status:result.status,review:result.review} : {status:"completed",output:result.output}; } catch(error) {kernelError=error instanceof Error?error.stack:error;throw error;}
  }}});
  const retainedSnapshots=new Map<string,ProviderConfigSnapshot>();
  const deps={root,clock,metadata,workspaces,tasks,artifacts,events,kernel:{cancel:kernel.cancel.bind(kernel),startWithAcceptance:(...args:Parameters<typeof kernel.startWithAcceptance>)=>{const operation=kernel.startWithAcceptance(...args);completions.push(watch(operation.completion));return operation;}},savedSnapshots:{loadForTask:async(task:string)=>retainedSnapshots.get(task)},snapshots:{retainForTasks:async(ids:string[],_scope:unknown,options?:{recoverySnapshot:ProviderConfigSnapshot})=>{const snapshot=structuredClone(options?.recoverySnapshot??model.state.current);for(const task of ids){const old=retainedSnapshots.get(task);if(old&&compositionDigest(old)!==compositionDigest(snapshot))throw Error("Original provider fixture snapshot differs");retainedSnapshots.set(task,snapshot);}return{snapshot,activate:async()=>{},release:async()=>{}};}}};
  await mkdir(join(root,"managed"));const managedPlaneRoot=await realpath(join(root,"managed"));
  const resourcesRoot=resolve("resources"),sourceOwners=await createDesktopCreationResourceSources({root,resourcesRoot,policyKeys:desktopCreationResourcePolicyKeys});
  let styleIds=0;
  const bridge={render:async(payload:Parameters<import("../../src/utility/media/template-render-service.js").TemplateRenderServiceDependencies["bridge"]["render"]>[0])=>{
   const fixtureRoot=resolve("packages/media/test/fixtures/composition-style");
   const captures=JSON.parse(await readFile(join(fixtureRoot,"representative-captures.json"),"utf8")) as {captures:{file:string;original_capture:{text_measurements:unknown[];host:{png_sha256:string}}}[]};
   const capture=captures.captures.find(item=>item.file===`representative-${payload.request.measure_text?.[0]}.png`);
   if(!capture)throw Error("Missing original Electron style capture");
   const png=new Uint8Array(await readFile(join(fixtureRoot,capture.file)));
   return {schema_version:1 as const,task_id:payload.request.task_id,correlation_id:payload.request.correlation_id,width:1080,height:1920,has_alpha:true,png:png.buffer,png_sha256:capture.original_capture.host.png_sha256,text_measurements:renderTextMeasurementsSchema.parse(capture.original_capture.text_measurements),diagnostics:[],render_duration_ms:30};
  }};
  const stylePrep=new DesktopSystemStylePreparation({root,tasksRoot,sources:sourceOwners,tasks,workspaces,checkpoints,resourcesRoot,managedPlaneRoot,artifacts,resources:new TaskResourceStore(tasksRoot),projects,clock,runtime,utilityRoot:root,bridge,
   ids:{nextTaskId:()=>`task_${String(++styleIds).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++styleIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++styleIds).padStart(26,"0")}`},creationAuthority:{resolveProducerOwner:(operation,active)=>authority().resolveProducerOwner(operation,active)}});
  closeStyle=()=>stylePrep.close();
  let creatorSourceEnabled=false,creatorIds=0;
  const open=()=>{
   entry=new DesktopCreationEntry(deps);
   const originalContinue=entry.controller.continue.bind(entry.controller);
   entry.controller.continue=request=>timed("original-controller.continue",()=>originalContinue({...request,signal:AbortSignal.any([request.signal,signal()])}));
   host=createDesktopCompositionHost({root,tasksRoot,utilityRoot:root,tasks,workspaces,checkpoints,admissions:entry.admissions,sessions:entry.sessions.store,artifacts,resources:new TaskResourceStore(tasksRoot),runtime,runtimeResolver:async()=>runtime,styles:sourceOwners.repositories.style,catalog:sourceOwners.catalog,files:sourceOwners.files,packagedResourcesRoot:resourcesRoot,managedPlaneRoot,bridge,ids:{nextRenderRequestId:()=>`render_${String(++styleIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++styleIds).padStart(26,"0")}`},stylePreparation:stylePrep,clock});
   entry.dependencies.composition=host.completed; entry.dependencies.compositionPreparation=host.preparation;
   if(creatorSourceEnabled)entry.dependencies.resources={resolve:(taskSession,boundary)=>loadCreationResources({taskSession,...boundary,sources:async()=>sourceOwners,metadata})};
   entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},commands:async(_state,binding)=>[
    ...(creatorSourceEnabled?await createCreatorResourceCommands({binding,sources:sourceOwners,entry,agentRuntime:model.runtime,root,tasksRoot,resourcesRoot,managedPlaneRoot,utilityRoot:root,runtime,clock,artifacts,resources:new TaskResourceStore(tasksRoot),projects,publicationSignal:signal(),ids:{nextTaskId:()=>`task_${String(++creatorIds).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++creatorIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++creatorIds).padStart(26,"0")}`},bridge}):[]),
    createPipelineCommandDefinition({start:forbidden}),createCreationComposeCommand()].map(def=>({...def,execute:async(input,context)=>{try{return await def.execute(input,context);}catch(error){resourceFailures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}})),catalogChanges:async(scope,after)=>unwrapResource(await sourceOwners.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async(_id,ref)=>{expect(await entry.verifyOriginalFinalArtifact(ref)).toBe(true);return ref;}});
   return entry;
  };
  const skill=skillManifestSchema.parse(JSON.parse(await readFile("resources/skills/script-to-video.v1.json","utf8")));
  open();
  let serviceOwner:CreationTaskSessionService|undefined;
  const service=()=>{if(serviceOwner?.dependencies.entry!==entry)serviceOwner=new CreationTaskSessionService({entry,clock,metadata,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:forbidden,approve:forbidden,cancel:forbidden,get:forbidden,reject:forbidden}});return serviceOwner;};
  await service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"Stage",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard","creation.compose"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
  const owner=await mainAuthority.describe(id);
  ownerTask=owner.task_id;
  expect((await new FileWorkspaceOwnerStore(root).get(id))!.writable_prefixes).toEqual([]);
  const before=await entry.sessions.get(id);
  await service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"s".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Create this stage"});
  expect(starts, JSON.stringify((await entry.journal.page(id,{limit:100})).items)).toBe(1);
  await Promise.all(completions);
  const dispatched=(await entry.sessions.get(id))!.operations[0]!;
  expect(dispatched.id).not.toMatch(/^(direct|plan)_/u);
  const admission=await entry.admissions.get(dispatched.id);
  expect(admission?.source.kind).toBe("stage");
  if(admission?.source.kind!=="stage")throw Error("Stage required");
  expect(admission.source.authorization).toMatchObject({kind:"initialization"});
  const producerRun=(await tasks.loadRun(admission.task_id))!;
  const compositionIdentity=pipelineRunCompositionIdentitySchema.parse({task_id:producerRun.task_id,created_at:producerRun.created_at,pipeline_id:producerRun.pipeline_id,pipeline_version:producerRun.pipeline_version,provider_invocation_scope:producerRun.provider_invocation_scope,origin:producerRun.origin});
  const compositionOwner=await new FilePipelineRunCompositionStore(root).get(`pipeline_${compositionDigest(compositionIdentity)}`);
  expect(compositionOwner?.snapshots.creation).toEqual({operation_id:admission.operation_id,task_session_id:id,admission_digest:compositionDigest(admission),identity_digest:admission.identity_digest,input_digest:admission.input_digest,source_kind:"stage"});
  expect(JSON.stringify(compositionOwner)).not.toContain("authorization");
  expect(dispatched.input_digest).toBe(compositionDigest(admission!.request));
  expect(dispatched.input_digest).not.toBe(compositionDigest(command.input));
  expect((await tasks.loadRun(admission!.task_id))?.origin).toEqual({kind:"creation",operation_id:dispatched.id,task_session_id:id});
  expect(admission?.workspace_output_owner?.task_id).toBe(ownerTask);
  model.changeModel();
  expect(model.state.current.snapshot_id).not.toBe(admission!.provider_snapshot!.id);
  expect(retainedSnapshots.get(admission!.task_id)!.snapshot_id).toBe(admission!.provider_snapshot!.id);
  expect(()=>canonicalJson({authorization:"Bearer secret"})).toThrow("Secret-bearing");
  open();
  await entry.lookup(admission!);
  const changed=structuredClone(admission!);if(changed.source.kind!=="stage")throw Error("Stage required");changed.source.model_digest="f".repeat(64);changed.identity_digest=compositionDigest(creationAdmissionIdentity(changed));
  await expect(entry.lookup(changed)).rejects.toThrow("creation_original_operation_mismatch");
  await Promise.all([service().observeRunOutcome(admission!.task_id,"completed"),service().observeRunOutcome(admission!.task_id,"completed")]);
  expect(decisionCalls).toBe(2);
  const recovered=(await entry.sessions.get(id))!.operations.find(op=>op.id===dispatched.id)!;
  const cursor=(await entry.journal.readHead(id))!.continuation!;
  expect(cursor.status).not.toBe("active");
  expect(admission!.source.kind).toBe("stage");
  if(admission!.source.kind!=="stage")throw Error("Stage origin required");
  expect(cursor.continuation_id).toBe(admission!.source.continuation_id);
  const originalEvents=(await entry.journal.page(id,{limit:100})).items;
  expect(originalEvents.some(event=>event.payload.type==="action.observation"&&event.payload.operation_id===dispatched.id&&event.payload.status==="succeeded"),JSON.stringify({kernelError,compositionError,recovered,dispatched})).toBe(true);
  expect(originalEvents.some(event=>event.payload.type==="assistant.response"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.text==="Stage ready")).toBe(true);
  expect(recovered.status,JSON.stringify({kernelError,run:await tasks.loadRun(admission!.task_id),operation:dispatched,recovered})).toBe("succeeded");
  expect((await entry.sessions.get(id))!.session.execution_policy).toEqual(before!.session.execution_policy);
  expect(starts).toBe(1);expect(providerCalls).toBe(1);
  if(recovered.outcome?.status!=="succeeded")throw Error("Missing original completed outcome");
  const finalRef=recovered.outcome.artifacts[0]!;
  const capture=await new FileProducerCheckpointStore(root).getFinal(admission!.task_id);
  expect(capture?.producer.operation_id).toBe(dispatched.id);
  expect(await checkpoints.load(admission!.task_id)).toBeUndefined();
  const outputOwner=await new WorkspacePublicationOwnerResolver({root,tasksRoot}).resolve(admission!.task_id);
  expect(outputOwner.output_owner_task_id).toBe(ownerTask);
  const finalRecord=(await artifacts.list(admission!.task_id)).find(record=>record.sha256===finalRef.digest)!;
  expect(await readFile(join(globalRoot,"onepix-output",ownerTask,"media",admission!.task_id,finalRecord.path))).toEqual(Buffer.from((await artifacts.get(admission!.task_id,finalRecord.path))!));
  const skillIdentity={kind:"skill" as const,id:"media.compose.trial",scope:{kind:"global" as const}};
  const candidateBody={schema_version:1 as const,manifest:{schema_version:2 as const,id:skillIdentity.id,version:"1.0.0",description:"Compose an already selected current-work image",capabilities:["text"],dependencies:{commands:[{id:"creation.compose",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,media:{commands:[{id:"creation.compose",version:"1.0.0"}]}},execution:{worker_role:"editor",max_turns:8,max_retries:0,completion_artifact_kinds:["video"]}},markdown:"---\nname: media.compose.trial\ndescription: Compose an already selected current-work image\n---\nUse creation.compose to produce a preview from the selected work.",files:[],resource_dependencies:[],examples:[{id:"selected-preview",input:"Compose the selected current-work source",execution:{kind:"effect" as const,schema_version:1 as const,checks:[{id:"video",kind:"media" as const,command:"creation.compose" as const,artifact_kind:"video" as const,controlled_input:{schema_version:1 as const,literals:{purpose:"preview"},references:[]}}]},criteria:[{id:"video",instruction:"The original composition has a verified final video receipt.",assessment:"deterministic" as const}]}]};
  const seed=new SkillResourceOwner({...sourceOwners.ownerDependencies.skill,files:sourceOwners.files,bytesDigest:sourceOwners.bytesDigest,runtime:{snapshot:async()=>{throw Error("Seed must not validate or grant media");}}});
  const created=unwrapResource(await seed.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_seed_media_effect",timestamp:clock.now().toISOString()},{schema_version:1,action:"create",identity:skillIdentity,fields:{name:"Media compose trial",summary:"Selected current-work composition",applicability:{stages:[],tags:[],languages:[],condition:""}},body:candidateBody,reason:"Save candidate for exact original trial"}));
  const candidateRef=created.receipt.resource_ref!;
  expect(unwrapResource(await seed.readCandidateSource({actor:"agent",task_scope:{kind:"global"},allow_global:true},candidateRef))?.bundle.manifest.id).toBe(skillIdentity.id);
  creatorSourceEnabled=true;open();
  composePhase=async()=>{
  const work=(await entry.sessions.get(id))!.document;
  const source=work.artifacts.find(item=>typeof item.content!=="string"&&item.content.kind==="image");
  expect(source).toBeDefined();
  const authored=imagePlan([imageBytes([40,90,130],160,90)]).document;
  authored.id=work.id;authored.revision=work.revision+1;authored.brief.title="";authored.resource_bindings=[];
  authored.artifacts=[...work.artifacts,{...source!,id:authored.artifacts[0]!.id}];
  decisions=[{schema_version:1,type:"revise_document",document:creationDocumentSchema.parse(authored),assistant_message:"Adopt the verified frame"},{schema_version:1,type:"command",tool:{id:"resources.skill.trial",version:"1.0.0"},input:{schema_version:1,ref:candidateRef},assistant_message:"Trial this exact composition method"},{schema_version:1,type:"command",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},assistant_message:"Compose the selected work"}];
  validateAfterCompose=true;claimFirstCompose=true;
  await timed("compose.send",async()=>service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"q".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Use the generated image in a silent one-second preview"},signal()));
  await Promise.all(completions);
  expect(starts,JSON.stringify({resourceFailures,events:(await entry.journal.page(id,{limit:100})).items.map(item=>item.payload.type)})).toBe(2);
  const composeOperation=(await entry.sessions.get(id))!.operations.find(op=>op.capability==="creation.compose")!;
  expect(composeOperation).toBeDefined();
  const compositionAdmission=await entry.admissions.get(composeOperation.id);
  expect(compositionAdmission!.document.timeline.clips,JSON.stringify((await entry.journal.page(id,{limit:100})).items)).toHaveLength(1);
  expect((await new WorkspacePublicationOwnerResolver({root,tasksRoot}).resolve(compositionAdmission!.task_id)).output_owner_task_id).toBe(ownerTask);
  expect(composeOperation.status).toBe("running");
  };
  observeComposePhase=async()=>{
  const composeOperation=(await entry.sessions.get(id))!.operations.find(op=>op.capability==="creation.compose")!;
  const compositionAdmission=await entry.admissions.get(composeOperation.id);
  open();
  await timed("compose.observe-original-result",()=>service().observeRunOutcome(compositionAdmission!.task_id,"completed"));
  const completed=(await entry.sessions.get(id))!.operations.find(op=>op.id===composeOperation.id)!;
  expect(completed.status,JSON.stringify({kernelError,events:await events.read(compositionAdmission!.task_id)})).toBe("succeeded");
  if(completed.outcome?.status!=="succeeded")throw Error("Missing verified composition");
  expect(await entry.verifyOriginalFinalArtifact(completed.outcome.artifacts[0]!)).toBe(true);
  const validated=unwrapResource(await sourceOwners.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},skillIdentity));
  expect(validated?.state.status.validation,JSON.stringify((await entry.journal.page(id,{limit:100})).items.map(item=>item.payload))).toMatchObject({state:"passed"});
  expect(trialId).toMatch(/^trial_[a-f0-9]{32}$/u);
  };
  cancelPhase=async()=>{
  decisions=[{schema_version:1,type:"command",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},assistant_message:"Compose once more before cancellation"}];
  await timed("cancel-preview.send",async()=>service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"v".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Check a second preview"},signal()));
  await Promise.all(completions);
  const cancelledOperation=(await entry.sessions.get(id))!.operations.filter(op=>op.capability==="creation.compose").at(-1)!;
  const cancelledAdmission=await entry.admissions.get(cancelledOperation.id);
  expect(cancelledOperation.status).toBe("running");
  await entry.controller.recordIntent({task_session_id:id,operation_id:`cancel_${compositionDigest(cancelledAdmission!.task_id).slice(0,40)}`,text:"The user cancelled future progression."});
  expect((await entry.sessions.get(id))!.operations.find(op=>op.id===cancelledOperation.id)!.status).toBe("running");
  await expect(new WorkspacePublicationOwnerResolver({root,tasksRoot}).resolve(cancelledAdmission!.task_id)).rejects.toThrow("workspace_publication_cancelled");
  open();
  const callsBeforeCancelledCompletion=decisionCalls;
  await timed("cancel-preview.observe-original-result",()=>service().observeRunOutcome(cancelledAdmission!.task_id,"completed"));
  expect(decisionCalls).toBe(callsBeforeCancelledCompletion);
  const cancelledCompletion=(await entry.sessions.get(id))!.operations.find(op=>op.id===cancelledOperation.id)!;
  expect(cancelledCompletion.status).toBe("succeeded");
  expect(providerCalls).toBe(1);expect(starts).toBe(3);
  expect(await entry.verifyOriginalFinalArtifact(finalRef)).toBe(true);
  await entry.cancel(admission!.task_id);
  expect(await entry.verifyOriginalFinalArtifact(finalRef)).toBe(true);
  await expect(authority().resolveProducerOwner(dispatched.id,signal())).rejects.toThrow();
  };
 }
 },180000);
 it("composes adopted producer artifacts and verifies native published receipts",async()=>{
  if(!composePhase)throw Error("Original producer phase must succeed before composition");
  await composePhase();
  const events=(await new FileCreationJournalStore(root!).page(`task_session_${"x".repeat(26)}`,{limit:100})).items;
  expect(events.some(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="resources.skill.trial")).toBe(true);
 },120000);
 it("observes original composition and validates its exact candidate",async()=>{
  if(!observeComposePhase)throw Error("Original composition admission must succeed before observation");
  await observeComposePhase();
 },120000);
 it("retains original media evidence and prevents future progression after cancellation",async()=>{
  if(!cancelPhase)throw Error("Original composition phase must succeed before cancellation");
  await cancelPhase();
 },120000);
});
