import { requireVideoCreationDocument } from "@onepix/domain";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {speechConfigurationSchema,speechSynthesisResultSchema} from "@onepix/model-ports";
import {creationStateSchema,canonicalCreationValue} from "@onepix/application";
import {readSealedProductionPlan} from "../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import { vi } from "vitest";
import { createCreationArtifactVerifier } from "../../src/utility/task-session/creation-artifact-verifier.js";
import { DesktopPipelineRunCompositionPort } from "../../src/utility/composition/full-pipeline-port.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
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
import { adoptCompletedVideo, adoptCompletedMedia, completedCreationVideo, completedCreationArtifacts } from "../../src/utility/task-session/creation-output.js";
import { createCreationComposeCommand } from "../../src/utility/task-session/creation-live-stage.js";
import { createCreationCompositionDefinition } from "@onepix/pipelines/creation-composition";
import { DesktopCreationTaskInitializer } from "../../src/utility/task-session/creation-task-initializer.js";
import { WorkspacePublicationOwnerResolver } from "../../src/utility/task-session/workspace-publication-owner.js";
import { creationAdmissionIdentity, parseCreationDecision, type CreationDecisionV2 } from "@onepix/agent-contracts";
import { mkdtemp, rm, readFile, mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, describe, afterAll, beforeEach, afterEach } from "vitest";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { createPipelineCommandDefinition } from "@onepix/agent-execution";
import { createStandardInput, DefaultTaskCoordinator, pipelineRunCompositionIdentitySchema, unwrapResource, productionPhaseResultSchema, productionPhasePolicySchema, productionPhaseTargets, productionPhaseTargetSealSchema, type PipelineExecutionObserver, type PipelineExecutionOutcome } from "@onepix/application";
import { FsProjectRepository, FsProjectOutputIntentStore, TaskResourceStore, FsArtifactStore, FsCheckpointStore, FsEventStore, FsTaskStore, FsTaskWorkspaceStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FileProducerCheckpointStore, FileCreationJournalStore, FilePipelineRunCompositionStore } from "@onepix/persistence";
import { PipelineRunner, createStandardDefinition, standardProviderSnapshotTraceSchema, type StandardServices } from "@onepix/pipelines";

import { SkillResourceOwner } from "@onepix/library-management";
import { videoCreationDocumentSchema, artifactRefSchema, templateBundleRefSchema, type PipelineRequestV1 } from "@onepix/domain";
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
  if(failed&&root){const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await new FileCreationJournalStore(root).visit(`task_session_${"x".repeat(26)}`,event=>events.push(event));console.info("media-retained-original-journal",JSON.stringify(events.map(event=>({event_id:event.event_id,sequence:event.sequence,payload:event.payload}))));}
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
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const mainAuthority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const target=nativeFsGuardTarget(process.platform,process.arch);
  const publication=new ProjectOutputPublisher({globalRootIdentity:async()=>(await productEntryNativeFixture(globalRoot)).globalRootIdentity,globalWorkspaceRoot:globalRoot,outputOwner:new WorkspacePublicationOwnerResolver({root,tasksRoot}),artifacts,intents:new FsProjectOutputIntentStore(tasksRoot,clock),nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",target),target}),projects,workspaces});
  const template = templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)});
  const input = createStandardInput({schema_version:2,mode:"fixed",text:"光影之间，看见故事。",title:"山河 · 一素",split_mode:"line",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}}, {defaultTemplate:template});
  const command = parseCreationDecision({schema_version:2 as const,type:"command" as const,tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input},assistant_message:"Generate this stage"});
  if(command.type!=="command")throw Error("Command fixture required");
  let decisions: CreationDecisionV2[] = [command],trialId="",validateAfterCompose=false,claimFirstCompose=false;
  let preparedCase:{example_id:string;check_id:string;input_digest:string}|undefined;
  let providerCalls = 0, starts = 0, resumes = 0, decisionCalls=0; let kernelError: unknown, compositionError: unknown;const resourceFailures:string[]=[];
  const model = creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{decisionCalls++;for(const item of turn.observations){const output=item.output;if(typeof output==="object"&&output!==null&&"trial_id" in output&&typeof output.trial_id==="string"){trialId=output.trial_id;if("cases" in output&&Array.isArray(output.cases)){const exact=output.cases.find((value:unknown)=>typeof value==="object"&&value!==null&&"example_id" in value&&value.example_id==="selected-preview"&&"check_id" in value&&value.check_id==="video");if(typeof exact==="object"&&exact!==null&&"input_digest" in exact&&typeof exact.input_digest==="string")preparedCase={example_id:"selected-preview",check_id:"video",input_digest:exact.input_digest};}}}const next=decisions.shift();if(next){if(claimFirstCompose&&next.type==="command"&&next.tool.id==="creation.compose"){expect(preparedCase).toBeDefined();claimFirstCompose=false;return parseCreationDecision({...next,skill_trial:{schema_version:1,trial_id:trialId,example_id:preparedCase!.example_id,check_id:preparedCase!.check_id,input_digest:preparedCase!.input_digest}});}return next;}if(validateAfterCompose&&trialId){validateAfterCompose=false;return parseCreationDecision({schema_version:2,type:"command",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{schema_version:1,action:"validate",identity:{kind:"skill",id:"media.compose.trial",scope:{kind:"global"}},expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Validate original composed preview"},assistant_message:"Validate retained composition"});}return {schema_version:2,type:"reply",assistant_message:"Stage ready",rolling_summary:"Stage ready"};}});
  model.configureSpeech();
  const runtime = await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:new URL("../../../..",import.meta.url).pathname});
  const manifest = new StandardArtifactManifestRegistry(), media = new StandardMediaService({artifactManifest:manifest,artifactStore:artifacts,utilityRoot:root,runtimeResolver:async()=>runtime});
  const publish = async(task_id:string,bytes:Uint8Array,kind:"image"|"audio",path:string)=>{
   const record = await artifacts.put({task_id,bytes,kind,path});
   const artifact = artifactRefSchema.parse({schema_version:1,task_id,id:`art_${compositionDigest(path).slice(0,26)}`,kind,digest:record.sha256}); manifest.bind(artifact,record);
   return {artifact,path:record.path,size:record.size};
  };
  const wave = Buffer.alloc(44+48000*2);wave.write("RIFF",0);wave.writeUInt32LE(wave.length-8,4);wave.write("WAVEfmt ",8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write("data",36);wave.writeUInt32LE(96000,40);
  const services: StandardServices = { clock,media,get productionPhase(){return host.productionPhase;},get composition(){return {prepare:host.fullPipeline.prepare.bind(host.fullPipeline),compose:async(request:Parameters<typeof host.fullPipeline.compose>[0],active:AbortSignal)=>{try{return await host.fullPipeline.compose(request,active);}catch(error){compositionError=error instanceof Error?error.stack:error;throw error;}},verifyPublication:async(...args:Parameters<typeof host.fullPipeline.verifyPublication>)=>{try{return await host.fullPipeline.verifyPublication(...args);}catch(error){compositionError=error instanceof Error?error.stack:error;throw error;}}};},
   workspace:{prepare:async()=>{}},persistence:{saveMetadata:(taskId,value)=>tasks.saveMetadata(taskId,value),saveStoryboard:(taskId,value)=>tasks.saveStoryboard(taskId,value)},
   templates:{describe:async()=>({bundle:template,canvas:{width:1080,height:1920},category:"static",compatible_resource_fields:[],default_parameters:{},frame_template:"fixture.frame",media_workflow:null,visual_prompt_prefix:""})},
   capabilities:{resolve:async()=>({adapter:{id:"fixture",version:"1.0.0"},execution:"direct",media_kind:"audio",registry_identity:null,runninghub_eligible:false,selection,supports_cancel:false})},
   content:{narrations:forbidden,title:forbidden,visualPrompts:forbidden},
   assets:{generateImage:forbidden,generateVideo:forbidden,render:forbidden,submitWorkflow:forbidden,collectWorkflow:forbidden,cancelWorkflow:forbidden,
    synthesizeSpeech:async request=>{
     const state=await entry.sessions.get(id),parent=await entry.originalAdmission(request.task_id),phase=state?.production_phase;
     if(!state||!parent||!phase?.production)throw Error("Speech requires the sealed original production plan");
     expect(phase.production.document).toStrictEqual(state.document);
     expect(phase.production.work).toStrictEqual({id:state.document.id,revision:state.document.revision,digest:compositionDigest(state.document)});
     expect(state.session.confirmations.some(confirmation=>confirmation.id===phase.review.id&&confirmation.stage==="rough_cut"&&confirmation.document_revision===state.document.revision)).toBe(true);
     await host.phaseFeedback.verifyProduction(parent,state,"live",signal());
     providerCalls++;const output=await publish(request.task_id,wave,"audio","frames/0/speech.wav");return {...output,probe:await media.probe(output.artifact,signal())};},
    publishGraphic:async request=>publish(request.task_id,imageBytes([40,90,130],request.width,request.height),"image","frames/0/composed.png"),
    publishStatic:async request=>{const output=await publish(request.task_id,imageBytes([40,90,130],1080,1920),"image","frames/0/composed.png");return {...output,image_summary:{has_alpha:false,width:1080,height:1920,sha256:output.artifact.digest}};},
   }
  };
  let entry!: DesktopCreationEntry;
  let host!: ReturnType<typeof createDesktopCompositionHost>;
  const authority = ()=>new DesktopCreationCompositionAuthority({admissions:entry.admissions,sessions:entry.sessions.store,tasks,workspaces,artifacts,checkpoints,producerCheckpoints:new FileProducerCheckpointStore(root),journal:entry.journal});
  const wrapper = ()=>new DesktopProducerCheckpointStore({checkpoints,captures:new FileProducerCheckpointStore(root),authority:authority()});
  const completions:Promise<void>[]=[];
  // Both execution entries use the same real runner/terminal/checkpoint/observer owners.
  const executeOriginal=async(mode:"start"|"resume",taskId:string,request:PipelineRequestV1,observer:PipelineExecutionObserver):Promise<PipelineExecutionOutcome>=>{
   const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root,tasksRoot,tasks,workspaces,checkpoints,artifacts,creationAuthority:authority()}),checkpointStore:wrapper(),clock,requestHasher:{hash:async value=>compositionDigest(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:forbidden}});
   try {
    if(request.pipeline_id==="creation.compose"){
     if(mode!=="start")throw Error("Unexpected composition resume");
     const result=await runner.run({taskId,definition:createCreationCompositionDefinition(),input:request.input,services:{composition:host.pipeline},signal:signal()});
     return result.status==="awaiting_review"?{status:result.status,review:result.review}:{status:"completed",output:result.output};
    }
    if(request.pipeline_id!=="standard")throw Error("Unexpected original pipeline");
    const snapshot=retainedSnapshots.get(taskId);
    if(!snapshot)throw Error("Missing retained original provider snapshot");
    const options={taskId,definition:createStandardDefinition({provider_snapshot:standardProviderSnapshotTraceSchema.parse({provider_snapshot_id:snapshot.snapshot_id,provider_snapshot_sha256:snapshot.snapshot_id.slice("provider_snapshot_".length)})}),input:request.input,services,signal:signal()};
    const result=mode==="resume"?await runner.resume(options):await runner.run(options);
    return result.status==="awaiting_review"?{status:result.status,review:result.review}:{status:"completed",output:result.output};
   }catch(error){kernelError=error instanceof Error?error.stack:error;throw error;}
  };
  const kernel = new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,completion:publication,initialization:new DesktopCreationTaskInitializer({root,tasksRoot}),publisher:{publish:async()=>{}},execution:{cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},
   start:async(taskId,request,_scope,observer)=>{starts++;return executeOriginal("start",taskId,request,observer);},
   resume:async(taskId,observer,originalRequest)=>{
    const checkpoint=await checkpoints.load(taskId),run=await tasks.loadRun(taskId);
    if(!originalRequest||!checkpoint?.original_request||run?.pipeline_id!=="standard"||originalRequest.pipeline_id!==run.pipeline_id||checkpoint.task_id!==taskId||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||compositionDigest(originalRequest)!==checkpoint.request_sha256||canonicalJson(originalRequest)!==canonicalJson(checkpoint.original_request))throw Error("Resume requires the exact original Standard request/checkpoint");
    resumes++;return executeOriginal("resume",taskId,originalRequest,observer);
   }
  }});
  const retainedSnapshots=new Map<string,ProviderConfigSnapshot>();
  const deps={root,clock,metadata,workspaces,tasks,artifacts,events,kernel:{cancel:kernel.cancel.bind(kernel),resume:(...args:Parameters<typeof kernel.resume>)=>{const completion=watch(kernel.resume(...args));completions.push(completion);return completion;},startWithAcceptance:(...args:Parameters<typeof kernel.startWithAcceptance>)=>{const operation=kernel.startWithAcceptance(...args);completions.push(watch(operation.completion));return operation;}},savedSnapshots:{loadForTask:async(task:string)=>retainedSnapshots.get(task)},snapshots:{retainForTasks:async(ids:string[],_scope:unknown,options?:{recoverySnapshot:ProviderConfigSnapshot})=>{const snapshot=structuredClone(options?.recoverySnapshot??model.state.current);for(const task of ids){const old=retainedSnapshots.get(task);if(old&&compositionDigest(old)!==compositionDigest(snapshot))throw Error("Original provider fixture snapshot differs");retainedSnapshots.set(task,snapshot);}return{snapshot,activate:async()=>{},release:async()=>{}};}}};
  await mkdir(join(root,"managed"));const managedPlaneRoot=await realpath(join(root,"managed"));
  const resourcesRoot=resolve("resources"),sourceOwners=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot,policyKeys:desktopCreationResourcePolicyKeys});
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
   entry.dependencies.productionPhase={verifyVoice:(admission,state,input,active)=>host.phaseFeedback.verifyVoice(admission,state,input,active),verify:(admission,state,mode,active)=>host.phaseFeedback.verifyProduction(admission,state,mode,active)};
   entry.dependencies.phaseResume=(session,state,active)=>host.phaseFeedback.verifyResume(session,state,active);
   entry.dependencies.phasePreview=(session,revision,artifact,active)=>host.phaseFeedback.verifyPreview(session,revision,artifact,active);
   entry.dependencies.completedWork=(taskId,active)=>host.fullPipeline.readCompletedWork(taskId,active);
   if(creatorSourceEnabled)entry.dependencies.resources={resolve:(taskSession,boundary)=>loadCreationResources({taskSession,...boundary,sources:async()=>sourceOwners,metadata})};
   entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,phaseFeedback:host.phaseFeedback,skills:{resolve:()=>skill},commands:async(_state,binding)=>[
    ...(creatorSourceEnabled?await createCreatorResourceCommands({binding,sources:sourceOwners,entry,agentRuntime:model.runtime,root,tasksRoot,resourcesRoot,managedPlaneRoot,utilityRoot:root,runtime,clock,artifacts,resources:new TaskResourceStore(tasksRoot),projects,publicationSignal:signal(),ids:{nextTaskId:()=>`task_${String(++creatorIds).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++creatorIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++creatorIds).padStart(26,"0")}`},bridge}):[]),
    createPipelineCommandDefinition({start:forbidden}),createCreationComposeCommand()].map(def=>({...def,execute:async(input,context)=>{try{return await def.execute(input,context);}catch(error){resourceFailures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}})),catalogChanges:async(scope,after)=>unwrapResource(await sourceOwners.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:createCreationArtifactVerifier({entry,workspaces,artifacts,manifest,workspace:async()=>undefined,research:async()=>undefined,retainedStoryboard:(sessionId,ref,active)=>watch(host.fullPipeline.verifyRetainedStoryboardArtifact(sessionId,ref,AbortSignal.any([active,signal()])))})});
   return entry;
  };
  const skill=await loadCurrentScriptToVideoSkill();
  open();
  let serviceOwner:CreationTaskSessionService|undefined;
  const service=()=>{if(serviceOwner?.dependencies.entry!==entry)serviceOwner=new CreationTaskSessionService({entry,clock,metadata,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:forbidden,approve:forbidden,cancel:forbidden,get:forbidden,reject:forbidden}});return serviceOwner;};
  // This owner/media-proof chain continues through revision, Skill trial and composition; total-call limits are covered independently.
  await service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"Stage",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard","creation.compose"],budget:{max_calls:null,cost_policy:{kind:"unknown_allowed"}}}});
  const owner=await mainAuthority.describe(id);
  ownerTask=owner.task_id;
  expect((await new FileWorkspaceOwnerStore(root).get(id))!.writable_prefixes).toEqual([]);
  const before=await entry.sessions.get(id);
  await service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"s".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Create this stage"});
  expect(starts, JSON.stringify((await entry.journal.page(id,{limit:100})).items)).toBe(1);
  await timed("initial-producer-review",()=>Promise.all(completions));
  expect(kernelError,"Original kernel must reach review before owner assertions").toBeUndefined();
  expect(compositionError,"Original storyboard composition must succeed").toBeUndefined();
  const dispatched=(await entry.sessions.get(id))!.operations[0]!;
  expect(dispatched.id).not.toMatch(/^(direct|plan)_/u);
  const admission=await entry.admissions.get(dispatched.id);
  expect(admission?.source.kind).toBe("stage");
  if(admission?.source.kind!=="stage")throw Error("Stage required");
  const originalStageSource=admission.source;
  expect(admission.source.authorization).toMatchObject({kind:"initialization"});
  const producerRun=(await tasks.loadRun(admission.task_id))!;
  const compositionIdentity=pipelineRunCompositionIdentitySchema.parse({task_id:producerRun.task_id,created_at:producerRun.created_at,pipeline_id:producerRun.pipeline_id,pipeline_version:producerRun.pipeline_version,provider_invocation_scope:producerRun.provider_invocation_scope,origin:producerRun.origin});
  const baseOwnerId=`pipeline_${compositionDigest(compositionIdentity)}`,owners=new FilePipelineRunCompositionStore(root);
  const reviewed=(await entry.sessions.get(id))!,phase=reviewed.production_phase;
  if(!phase?.checkpoint)throw Error("Missing authenticated current phase checkpoint");
  expect(producerRun.status).toBe("awaiting_review");
  expect(reviewed.session.current_stage).toBe("rough_cut");expect(reviewed.session.phase).toBe("awaiting_review");
  expect(reviewed.session.pending_review).toStrictEqual(phase.review);
  expect(reviewed.session.execution_policy).toStrictEqual(before!.session.execution_policy);
  expect(phase.proof.pipeline_operation_id).toBe(dispatched.id);expect(phase.proof.task_id).toBe(admission.task_id);
  expect(phase.proof.request_digest).toBe(admission.input_digest);
  expect(phase.proof.original_document_revision).toBe(admission.document.revision);
  expect(reviewed.document.id).toBe(admission.document.id);
  expect(phase.proof.prepared_document_revision).toBe(reviewed.document.revision);
  expect(phase.proof.prepared_document_digest).toBe(compositionDigest(reviewed.document));
  expect(phase.checkpoint.completed_stage).toBe("prepare_production");expect(phase.checkpoint.next_stage).toBe("produce_assets");
  expect(phase.checkpoint.original_request).toStrictEqual(admission.request);
  expect(phase.checkpoint.request_sha256).toBe(admission.input_digest);
  expect(phase.proof.checkpoint_digest).toBe(compositionDigest(phase.checkpoint));
  expect(await checkpoints.load(admission.task_id)).toStrictEqual(phase.checkpoint);
  expect(starts).toBe(1);expect(resumes).toBe(0);expect(providerCalls).toBe(0);expect(decisionCalls).toBe(1);
  expect(await owners.get(baseOwnerId)).toBeUndefined();expect(await new FileProducerCheckpointStore(root).getFinal(admission.task_id)).toBeUndefined();
  const storyboardOwner=await owners.get(`${baseOwnerId}_storyboard`);
  if(!storyboardOwner)throw Error("Missing actual storyboard owner");
  expect(storyboardOwner.phase).toMatchObject({kind:"storyboard",phase_id:phase.proof.phase_id});
  expect(storyboardOwner.id).toBe(phase.proof.owner_id);expect(compositionDigest(storyboardOwner)).toBe(phase.proof.owner_digest);
  expect(storyboardOwner.run).toStrictEqual(compositionIdentity);expect(storyboardOwner.request).toStrictEqual(admission.request);
  expect(storyboardOwner.request_digest).toBe(admission.input_digest);
  expect(storyboardOwner.checkpoint_digest).toBe(compositionDigest(storyboardOwner.checkpoint));
  expect(storyboardOwner.document).toStrictEqual(reviewed.document);expect(storyboardOwner.document_digest).toBe(phase.proof.prepared_document_digest);
  const originalParent={operation_id:admission.operation_id,task_session_id:id,admission_digest:compositionDigest(admission),identity_digest:admission.identity_digest,input_digest:admission.input_digest,source_kind:"stage"};
  expect(storyboardOwner.snapshots.creation).toStrictEqual(originalParent);
  const originalProviderSnapshot=retainedSnapshots.get(admission.task_id);
  if(!originalProviderSnapshot)throw Error("Missing retained original provider snapshot");
  expect(admission.provider_snapshot).toStrictEqual({id:originalProviderSnapshot.snapshot_id,digest:compositionDigest(originalProviderSnapshot)});
  expect(storyboardOwner.snapshots.provider).toStrictEqual({id:originalProviderSnapshot.snapshot_id,digest:originalProviderSnapshot.snapshot_id.slice("provider_snapshot_".length)});
  expect(storyboardOwner.snapshots.resources).toStrictEqual(reviewed.document.resource_bindings.map(binding=>binding.ref));
  const preparation=productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation);
  if(preparation.status!=="ready")throw Error("Original configured style must publish a ready proxy");
  expect(preparation.phase_id).toBe(phase.proof.phase_id);expect(preparation.owner_id).toBe(storyboardOwner.id);
  expect(preparation.request_digest).toBe(admission.input_digest);expect(preparation.draft).toStrictEqual(reviewed.document);
  const phaseResources=new TaskResourceStore(tasksRoot);
  const draftResource=await timed("original-draft-resource",()=>phaseResources.resolve(preparation.draft_ref,signal()));
  expect(JSON.parse(Buffer.from(draftResource.bytes).toString("utf8"))).toStrictEqual(reviewed.document);
  const policy=productionPhasePolicySchema.parse(storyboardOwner.request.input.production_phase);
  const targetSeal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:admission.input_digest,policy_digest:compositionDigest(policy),draft_digest:storyboardOwner.document_digest,targets:productionPhaseTargets(requireVideoCreationDocument(reviewed.document))});
  const assessmentResource=await timed("original-assessment-resource",()=>phaseResources.resolve(preparation.assessment_ref,signal()));
  expect(JSON.parse(Buffer.from(assessmentResource.bytes).toString("utf8"))).toStrictEqual({schema_version:1,kind:"production-phase-assessment",phase_id:phase.proof.phase_id,owner_id:storyboardOwner.id,owner_digest:compositionDigest(storyboardOwner),target_seal:targetSeal,work:{id:reviewed.document.id,revision:reviewed.document.revision,digest:compositionDigest(reviewed.document)},assessment:{kind:"local-authored-storyboard",script:"exact-canonical-text",vision:"not-covered",transcription:"not-covered",provider_analysis:policy.assessment.mode==="local"?"not-authorized":"pending-original-allowance"},missing_audio:"Narration has not been synthesized"});
  const storyboardPublication=await timed("original-storyboard-publication",()=>host.fullPipeline.readStoryboardPublication(storyboardOwner.id,signal()));
  expect(storyboardPublication.artifact).toStrictEqual(preparation.proxy);expect(storyboardPublication.receipt_ref).toStrictEqual(preparation.receipt_ref);
  expect(phase.preview).toStrictEqual(preparation.proxy);
  expect(await timed("original-phase-preview",()=>host.phaseFeedback.verifyPreview(id,reviewed.document.revision,preparation.proxy,signal()))).toBe(true);
  const reviewView=await timed("current-review-view",()=>service().get({schema_version:1,task_session_id:id},signal()));
  expect(reviewView.creation_document).toStrictEqual(reviewed.document);
  expect(reviewView.creation?.phase_preview).toStrictEqual({phase_id:phase.proof.phase_id,document_revision:reviewed.document.revision,preview:preparation.proxy});
  const reviewCursor=(await entry.journal.readHead(id))!.continuation!;
  expect(reviewCursor.active_action?.operation_id).toBe(dispatched.id);
  if(admission.source.kind!=="stage")throw Error("Original stage action required");
  expect(reviewCursor.continuation_id).toBe(admission.source.continuation_id);
  expect(reviewCursor.active_action?.event_id).toBe(admission.source.action_event_id);
  expect(reviewCursor.active_decision?.event_id).toBe(admission.source.decision_event_id);
  // Explicit public confirmation of this exact rough-cut work authorizes same-run resume.
  await timed("confirm-original-rough-cut",()=>service().creationConfirmReview({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"r".repeat(26)}`,expected_revision:reviewed.revision,document_revision:reviewed.document.revision,review_id:phase.review.id,stage:"rough_cut"},signal()));
  await timed("resumed-original-producer",()=>Promise.all(completions));
  expect(kernelError,JSON.stringify({message:"Original resumed producer must complete",compositionError})).toBeUndefined();expect(compositionError).toBeUndefined();
  expect(starts).toBe(1);expect(resumes).toBe(1);expect(providerCalls).toBe(1);expect(decisionCalls).toBe(1);
  expect((await tasks.loadRun(admission.task_id))?.status).toBe("completed");
  expect(await entry.admissions.get(dispatched.id)).toStrictEqual(admission);
  const producedState=(await entry.sessions.get(id))!;
  expect(producedState.session.confirmations.find(confirmation=>confirmation.id===phase.review.id)).toStrictEqual({...phase.review,confirmed_at:clock.now().toISOString()});
  expect(producedState.production_phase?.production?.document).toStrictEqual(reviewed.document);
  expect(producedState.production_phase?.production?.work).toStrictEqual({id:reviewed.document.id,revision:reviewed.document.revision,digest:compositionDigest(reviewed.document)});
  expect(producedState.production_phase?.production?.request_digest).toBe(admission.input_digest);
  expect(producedState.production_phase?.production?.checkpoint_digest).toBe(phase.proof.checkpoint_digest);
  expect(producedState.production_phase?.production?.target_seal_digest).toBe(compositionDigest(targetSeal));
  const compositionOwner=await owners.get(baseOwnerId);
  expect(compositionOwner?.snapshots.creation).toStrictEqual(storyboardOwner.snapshots.creation);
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
  const finalReviewState=(await entry.sessions.get(id))!;
  expect(finalReviewState.session.current_stage).toBe("final");expect(finalReviewState.session.phase).toBe("awaiting_review");
  expect(finalReviewState.session.pending_review?.stage).toBe("final");expect(finalReviewState.session.pending_review?.document_revision).toBe(finalReviewState.document.revision);
  expect(finalReviewState.session.execution_policy).toStrictEqual(before!.session.execution_policy);
  expect(finalReviewState.session.confirmations.some(confirmation=>confirmation.stage==="final")).toBe(false);
  const completedWork=await timed("original-completed-work",()=>host.fullPipeline.readCompletedWork(admission.task_id,signal()));
  expect(completedWork).toStrictEqual(compositionOwner!.document);
  const terminalEvent=(await events.read(admission.task_id)).findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");
  if(terminalEvent?.kind!=="pipeline"||terminalEvent.event.type!=="pipeline.completed")throw Error("Missing actual original completed output");
  const completedVideo=completedCreationVideo(producerRun.pipeline_id,terminalEvent.event.output),completedMedia=completedCreationArtifacts(producerRun.pipeline_id,terminalEvent.event.output);
  if(!completedVideo||!completedMedia||!producedState.production_phase?.production)throw Error("Missing actual final video/inventory/plan");
  expect(completedVideo.ref.task_id).toBe(admission.task_id);
  expect(finalReviewState.document).toStrictEqual(adoptCompletedMedia(adoptCompletedVideo({...completedWork,revision:producedState.production_phase.production.work.revision},completedVideo.ref,completedVideo.probe),completedMedia));
  expect(requireVideoCreationDocument(finalReviewState.document).shots).toStrictEqual(completedWork.shots);
  expect(requireVideoCreationDocument(finalReviewState.document).timeline).toStrictEqual(completedWork.timeline);
  expect(requireVideoCreationDocument(finalReviewState.document).audio_tracks).toStrictEqual(completedWork.audio_tracks);
  expect(decisionCalls).toBe(1);expect(starts).toBe(1);expect(resumes).toBe(1);expect(providerCalls).toBe(1);
  // Reconcile the submitted original action and ACK; retain final review unconfirmed.
  await timed("reconcile-original-action",()=>service().creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"u".repeat(26)}`,expected_revision:finalReviewState.revision,document_revision:finalReviewState.document.revision},signal()));
  const reconciledState=(await entry.sessions.get(id))!;
  expect(reconciledState.document).toStrictEqual(finalReviewState.document);
  expect(reconciledState.session.pending_review).toStrictEqual(finalReviewState.session.pending_review);
  expect(reconciledState.session.execution_policy).toStrictEqual(before!.session.execution_policy);
  expect(reconciledState.session.phase).toBe("awaiting_review");expect(decisionCalls).toBe(1);
  const recovered=(await entry.sessions.get(id))!.operations.find(op=>op.id===dispatched.id)!;
  const cursor=(await entry.journal.readHead(id))!.continuation!;
  expect(cursor.status).toBe("yielded");expect(cursor.active_action).toBeUndefined();expect(cursor.active_request).toBeUndefined();expect(cursor.active_decision).toBeUndefined();
  expect(admission!.source.kind).toBe("stage");
  if(admission!.source.kind!=="stage")throw Error("Stage origin required");
  expect(cursor.continuation_id).toBe(admission!.source.continuation_id);
  const originalEvents=(await entry.journal.page(id,{limit:100})).items;
  expect(originalEvents.some(event=>event.payload.type==="action.observation"&&event.payload.operation_id===dispatched.id&&event.payload.status==="succeeded"),JSON.stringify({kernelError,compositionError,recovered,dispatched})).toBe(true);
  expect(originalEvents.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
  expect(originalEvents.filter(event=>event.payload.type==="model.decision")).toHaveLength(1);
  const originalAction=originalEvents.find(event=>event.event_id===originalStageSource.action_event_id);
  if(originalAction?.payload.type!=="action.intent")throw Error("Missing original action intent");
  expect(originalAction.payload.operation_id).toBe(dispatched.id);expect(originalAction.payload.decision_event_id).toBe(originalStageSource.decision_event_id);
  expect(originalAction.payload.continuation_id).toBe(cursor.continuation_id);expect(compositionDigest(originalAction)).toBe(originalStageSource.action_digest);
  const originalDecision=originalEvents.find(event=>event.event_id===originalStageSource.decision_event_id);
  if(originalDecision?.payload.type!=="model.decision")throw Error("Missing original model decision");
  expect(compositionDigest(originalDecision)).toBe(originalStageSource.decision_digest);
  expect(originalDecision.payload.decision).toStrictEqual(command);expect(originalDecision.payload.continuation_id).toBe(cursor.continuation_id);
  expect(originalStageSource.command_input_digest).toBe(compositionDigest(command.input));
  const requestEventId=originalDecision.payload.request_event_id;
  const originalRequest=originalEvents.find(event=>event.event_id===requestEventId);
  if(originalRequest?.payload.type!=="model.request")throw Error("Missing original model request");
  expect(originalRequest.payload.continuation_id).toBe(cursor.continuation_id);
  const observations=originalEvents.filter(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===originalAction.event_id);
  expect(observations.some(event=>event.payload.type==="action.observation"&&event.payload.operation_id===dispatched.id&&event.payload.status==="succeeded")).toBe(true);
  const acknowledgments=originalEvents.filter(event=>event.payload.type==="assistant.response"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.decision_event_id===originalStageSource.decision_event_id);
  expect(acknowledgments).toHaveLength(1);
  if(acknowledgments[0]?.payload.type!=="assistant.response")throw Error("Missing original command acknowledgment");
  expect(acknowledgments[0].payload.text).toBe(command.assistant_message);
  expect(acknowledgments[0].payload.verified_previews).toStrictEqual(completedMedia.slice(0,32));
  expect(originalEvents.some(event=>event.payload.type==="continuation.yield"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.reason==="awaiting_review")).toBe(true);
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
  // A real USER edit owns unlocking; the Agent cannot discard protected narration.
  const lockedState=(await entry.sessions.get(id))!,lockedWork=lockedState.document;
  const narrationTrack=requireVideoCreationDocument(lockedWork).audio_tracks.find(track=>track.role==="narration");
  if(!narrationTrack||!narrationTrack.locked)throw Error("Original locked narration required");
  const unlockId=`task_session_operation_${"l".repeat(26)}`;
  await timed("user-unlock-original-narration",()=>service().creationEdit({schema_version:1,task_session_id:id,operation_id:unlockId,
   expected_revision:lockedState.revision,document_revision:lockedWork.revision,
   edit:{type:"set_audio_lock",expected_revision:lockedWork.revision,track_id:narrationTrack.id,locked:false}},signal()));
  const unlocked=(await entry.sessions.get(id))!,work=unlocked.document;
  expect(unlocked.revision).toBe(lockedState.revision+1);expect(work.revision).toBe(lockedWork.revision+1);
  expect(work).toStrictEqual({...lockedWork,revision:lockedWork.revision+1,audio_tracks:requireVideoCreationDocument(lockedWork).audio_tracks.map(track=>track.id===narrationTrack.id?{...track,locked:false}:track)});
  expect(unlocked.receipts.slice(0,lockedState.receipts.length)).toStrictEqual(lockedState.receipts);
  expect(unlocked.receipts).toHaveLength(lockedState.receipts.length+1);
  expect(unlocked.receipts.at(-1)).toMatchObject({schema_version:2,operation_id:unlockId,revision:unlocked.revision,document_revision:work.revision,phase:"working"});
  expect(unlocked.session.execution_policy).toStrictEqual(lockedState.session.execution_policy);
  expect(unlocked.operations).toStrictEqual(lockedState.operations);expect(unlocked.session.pending_review).toBeUndefined();
  expect(starts).toBe(1);expect(resumes).toBe(1);expect(providerCalls).toBe(1);
  const selected=requireVideoCreationDocument(work).shots[0]?.selected_visual;
  if(!selected)throw Error("Original selected final visual required");
  const selectedSources=work.artifacts.filter(item=>item.id===selected.id&&item.revision===selected.revision);
  const [source]=selectedSources;
  expect(source).toBeDefined();
  if(selectedSources.length!==1||!source||source.kind!=="image"||source.placeholder)throw Error("Exact completed selected visual required");
  expect(await entry.verifyOriginalFinalArtifact(source.content)).toBe(true);
  expect(completedMedia.some(item=>canonicalJson(item)===canonicalJson(source.content))).toBe(true);
  // Genuine reopen: current and historical documents come from persisted owners, not production_phase or a registry seed.
  open();
  const historical=work.artifacts.find(item=>item.kind==="image"&&item.placeholder);
  if(!historical||historical.kind!=="image"||!historical.placeholder)throw Error("Original retained storyboard placeholder required");
  expect(manifest.resolve(historical.content)).toBeUndefined();
  expect(await entry.verifyOriginalFinalArtifact(historical.content)).toBe(false);
  const artifactVerifier=createCreationArtifactVerifier({entry,workspaces,artifacts,manifest,
   workspace:async()=>undefined,research:async()=>undefined,
   retainedStoryboard:(sessionId,ref,active)=>watch(host.fullPipeline.verifyRetainedStoryboardArtifact(sessionId,ref,AbortSignal.any([active,signal()])))});
  expect(await timed("retained-storyboard-verification-after-reopen",()=>artifactVerifier(id,historical.content))).toStrictEqual(historical.content);
  expect(manifest.resolve(historical.content)).toBeUndefined();
  const originalOptions=host.fullPipeline.options;
  const readonlyState=(change:(state:NonNullable<Awaited<ReturnType<typeof entry.sessions.get>>>)=>NonNullable<Awaited<ReturnType<typeof entry.sessions.get>>>)=>({
   get:async(sessionId:Parameters<typeof entry.sessions.get>[0])=>{const state=await entry.sessions.get(sessionId);return state?change(structuredClone(state)):undefined;},
   getDocument:entry.sessions.store.getDocument.bind(entry.sessions.store),save:async()=>{throw Error("Readonly negative control cannot save");},
  });
  const verifierWith=(overrides:Partial<typeof originalOptions>)=>new DesktopPipelineRunCompositionPort({...originalOptions,...overrides});
  await expect(watch(host.fullPipeline.verifyRetainedStoryboardArtifact(`task_session_${"z".repeat(26)}`,historical.content,signal()))).rejects.toThrow("session_missing");
  await expect(watch(verifierWith({sessions:readonlyState(state=>{state.session.scope="project";state.session.project_id=`project_${"z".repeat(26)}`;return state;})}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("owner_mismatch");
  await expect(watch(verifierWith({sessions:readonlyState(state=>{const item=state.document.artifacts.find(item=>item.id===historical.id)!;item.id="wrong_logical_source";return state;})}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("document_mismatch");
  await expect(watch(verifierWith({tasks:{loadRun:async taskId=>{const run=await tasks.loadRun(taskId);return run?{...run,created_at:"2026-09-13T00:00:00.000Z"}:undefined;}}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("owner_mismatch");
  for(const status of ["unknown","cancelled"] as const){
   await expect(watch(verifierWith({sessions:readonlyState(state=>{state.operations.find(operation=>operation.id===admission.operation_id)!.status=status;return state;})}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("operation_mismatch");
  }
  await expect(watch(verifierWith({sessions:{...readonlyState(state=>state),getDocument:async(sessionId,revision)=>revision===storyboardOwner.document.revision?undefined:entry.sessions.store.getDocument(sessionId,revision)}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("document_mismatch");
  const originalSource=storyboardOwner.sources.find(row=>canonicalJson(row.artifact)===canonicalJson(historical.content));
  if(!originalSource)throw Error("Original storyboard source record required");
  await expect(watch(verifierWith({artifacts:{put:artifacts.put.bind(artifacts),get:artifacts.get.bind(artifacts),list:async taskId=>(await artifacts.list(taskId)).map(row=>row.path===originalSource.record.path?{...row,size:row.size+1}:row)}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("record_mismatch");
  await expect(watch(verifierWith({artifacts:{put:artifacts.put.bind(artifacts),list:artifacts.list.bind(artifacts),get:async(taskId,path)=>{const bytes=await artifacts.get(taskId,path);if(!bytes||path!==originalSource.record.path)return bytes;const changed=new Uint8Array(bytes);changed[0]=changed[0]!^1;return changed;}}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("source_bytes_mismatch");
  await expect(watch(verifierWith({resources:{putJson:originalOptions.resources.putJson.bind(originalOptions.resources),resolve:async(ref,active)=>{const value=await originalOptions.resources.resolve(ref,active);if(canonicalJson(ref)!==canonicalJson(storyboardPublication.receipt_ref))return value;const bytes=new Uint8Array(value.bytes);bytes[0]=bytes[0]!^1;return {...value,bytes};}}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("Execution JSON byte identity differs");
  let currentReads=0;
  await expect(watch(verifierWith({sessions:readonlyState(state=>{if(++currentReads>1)state.revision++;return state;})}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("changed_during_verification");
  let workspaceReads=0;
  await expect(watch(verifierWith({workspaces:{load:async taskId=>{const workspace=await workspaces.load(taskId);return workspace&&++workspaceReads>1?{...workspace,project_id:`project_${"z".repeat(26)}`}:workspace;}}}).verifyRetainedStoryboardArtifact(id,historical.content,signal()))).rejects.toThrow("original_binding_conflict");
  const aborted=new AbortController();aborted.abort(Error("retained read cancelled"));
  await expect(watch(host.fullPipeline.verifyRetainedStoryboardArtifact(id,historical.content,aborted.signal))).rejects.toThrow("retained read cancelled");
  expect((await entry.sessions.get(id))!.document).toStrictEqual(work);
  expect(await owners.get(storyboardOwner.id)).toStrictEqual(storyboardOwner);
  const authored=imagePlan([imageBytes([40,90,130],160,90)]).document;
  authored.id=work.id;authored.revision=work.revision+1;authored.brief.title="";authored.resource_bindings=[];
  authored.artifacts=[...work.artifacts,{...source!,id:authored.artifacts[0]!.id}];
  decisions=[{schema_version:2,type:"revise_document",document:videoCreationDocumentSchema.parse(authored),assistant_message:"Adopt the verified frame"},{schema_version:2,type:"command",tool:{id:"resources.skill.trial",version:"1.0.0"},input:{schema_version:1,ref:candidateRef},assistant_message:"Trial this exact composition method"},{schema_version:2,type:"command",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},assistant_message:"Compose the selected work"}];
  validateAfterCompose=true;claimFirstCompose=true;
  await timed("compose.send",async()=>service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"q".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Use the generated image in a silent one-second preview; validate global skill id media.compose.trial against that original preview"},signal()));
  await Promise.all(completions);
  const revised=(await entry.sessions.get(id))!;
  const revisionReceipt=revised.receipts.find(receipt=>receipt.document_revision===authored.revision&&receipt.operation_id!==unlockId);
  expect(revisionReceipt).toBeDefined();
  if(!revisionReceipt)throw Error("Actual Agent document revision receipt required");
  expect(await entry.sessions.store.getDocument(id,authored.revision)).toStrictEqual(videoCreationDocumentSchema.parse(authored));
  expect((await entry.journal.page(id,{limit:100})).items.some(event=>event.payload.type==="application.receipt"&&event.payload.operation_id===revisionReceipt?.operation_id&&event.payload.receipt_revision===revisionReceipt.revision)).toBe(true);
  expect(revised.session.execution_policy).toStrictEqual(lockedState.session.execution_policy);
  expect(starts,JSON.stringify({resourceFailures,events:(await entry.journal.page(id,{limit:100})).items.map(item=>item.payload.type)})).toBe(2);
  const composeOperation=(await entry.sessions.get(id))!.operations.find(op=>op.capability==="creation.compose")!;
  expect(composeOperation).toBeDefined();
  const compositionAdmission=await entry.admissions.get(composeOperation.id);
  expect(requireVideoCreationDocument(compositionAdmission!.document).timeline.clips,JSON.stringify((await entry.journal.page(id,{limit:100})).items)).toHaveLength(1);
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
  decisions=[{schema_version:2,type:"command",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},assistant_message:"Compose once more before cancellation"}];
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
 // Separate real original-pin owner; the preceding four callbacks remain byte-for-byte intact.
 it("publishes the separately authored original voice and rejects real seal/state changes",async()=>{
 const fixtureRoot=await realpath(await mkdtemp(join(tmpdir(),"onepix-live-stage-pin-seal-")));
 let closePinnedStyle:(()=>Promise<void>)|undefined;
 try{const root=fixtureRoot;
  const tasksRoot = join(root,"tasks"), metadata = new FileTaskSessionStore(root), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot,clock), events = new FsEventStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot);
  const id = `task_session_${"y".repeat(26)}`; let ownerTask = "",voiceChecks=0;
  const globalRoot=join(root,"global"),leaseRoot=join(root,"leases"),projects=new FsProjectRepository(join(root,"projects"));
  await mkdir(globalRoot);await mkdir(leaseRoot);
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const mainAuthority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const target=nativeFsGuardTarget(process.platform,process.arch);
  const publication=new ProjectOutputPublisher({globalRootIdentity:async()=>(await productEntryNativeFixture(globalRoot)).globalRootIdentity,globalWorkspaceRoot:globalRoot,outputOwner:new WorkspacePublicationOwnerResolver({root,tasksRoot}),artifacts,intents:new FsProjectOutputIntentStore(tasksRoot,clock),nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",target),target}),projects,workspaces});
  const template = templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)});
  const input = createStandardInput({schema_version:2,mode:"fixed",text:"光影之间，看见故事。",title:"山河 · 一素",split_mode:"line",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"},authoring:{schema_version:1,narration:true,visual_kind:"graphic",shots:[{id:"shot_0",visual_kind:"graphic"}]}}, {defaultTemplate:template});
  if(!input.speech)throw Error("Original Standard speech required");
  const voiceConfiguration=speechConfigurationSchema.parse({voice_ids:[input.speech.voice_id],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false});
  const command = parseCreationDecision({schema_version:2 as const,type:"command" as const,tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input},assistant_message:"Generate this stage"});
  if(command.type!=="command")throw Error("Command fixture required");
  let decisions:CreationDecisionV2[]=[command];
  let providerCalls = 0, starts = 0, resumes = 0, decisionCalls=0; let kernelError: unknown, compositionError: unknown;const resourceFailures:string[]=[];
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{decisionCalls++;const next=decisions.shift();if(!next)throw Error("No additional model call authorized for pinned original production");return next;}});
  const {snapshot_id:_snapshot,...snapshotBody}=model.state.current;
  model.state.current=createProviderConfigSnapshot({...snapshotBody,revision:snapshotBody.revision+1,profiles:snapshotBody.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:model.model_id===selection.model_id?[...model.capabilities,"speech" as const]:model.capabilities}))}))});
  const runtime = await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:new URL("../../../..",import.meta.url).pathname});
  const manifest = new StandardArtifactManifestRegistry(), media = new StandardMediaService({artifactManifest:manifest,artifactStore:artifacts,utilityRoot:root,runtimeResolver:async()=>runtime});
  const publish = async(task_id:string,bytes:Uint8Array,kind:"image"|"audio",path:string)=>{
   const record = await artifacts.put({task_id,bytes,kind,path});
   const artifact = artifactRefSchema.parse({schema_version:1,task_id,id:`art_${compositionDigest(path).slice(0,26)}`,kind,digest:record.sha256}); manifest.bind(artifact,record);
   return {artifact,path:record.path,size:record.size};
  };
  const wave = Buffer.alloc(44+48000*2);wave.write("RIFF",0);wave.writeUInt32LE(wave.length-8,4);wave.write("WAVEfmt ",8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write("data",36);wave.writeUInt32LE(96000,40);
  const services: StandardServices = { clock,media,get productionPhase(){return host.productionPhase;},get composition(){return {prepare:host.fullPipeline.prepare.bind(host.fullPipeline),compose:async(request:Parameters<typeof host.fullPipeline.compose>[0],active:AbortSignal)=>{try{return await host.fullPipeline.compose(request,active);}catch(error){compositionError=error instanceof Error?error.stack:error;throw error;}},verifyPublication:async(...args:Parameters<typeof host.fullPipeline.verifyPublication>)=>{try{return await host.fullPipeline.verifyPublication(...args);}catch(error){compositionError=error instanceof Error?error.stack:error;throw error;}}};},
   workspace:{prepare:async()=>{}},persistence:{saveMetadata:(taskId,value)=>tasks.saveMetadata(taskId,value),saveStoryboard:(taskId,value)=>tasks.saveStoryboard(taskId,value)},
   templates:{describe:async()=>({bundle:template,canvas:{width:1080,height:1920},category:"static",compatible_resource_fields:[],default_parameters:{},frame_template:"fixture.frame",media_workflow:null,visual_prompt_prefix:""})},
   capabilities:{resolve:async()=>({adapter:{id:"fixture",version:"1.0.0"},execution:"direct",media_kind:"audio",registry_identity:null,runninghub_eligible:false,selection,supports_cancel:false,speech_configuration:voiceConfiguration})},
   content:{narrations:forbidden,title:forbidden,visualPrompts:forbidden},
   assets:{generateImage:forbidden,generateVideo:forbidden,render:forbidden,submitWorkflow:forbidden,collectWorkflow:forbidden,cancelWorkflow:forbidden,
    synthesizeSpeech:async request=>{
     const parent=await entry.originalAdmission(request.task_id);
     if(!parent)throw Error("Speech requires the original admission");
     const state=await entry.sessions.get(parent.task_session_id),phase=state?.production_phase;
     if(!state||!phase?.production)throw Error("Speech requires the sealed original production plan");
     expect(phase.production.document).toStrictEqual(state.document);
     expect(phase.production.work).toStrictEqual({id:state.document.id,revision:state.document.revision,digest:compositionDigest(state.document)});
     expect(state.session.confirmations.some(confirmation=>confirmation.id===phase.review.id&&confirmation.stage==="rough_cut"&&confirmation.document_revision===state.document.revision)).toBe(true);
     await host.phaseFeedback.verifyProduction(parent,state,"live",signal());
     const snapshot=retainedSnapshots.get(parent.task_id);
     if(!snapshot||!parent.provider_snapshot||snapshot.snapshot_id!==parent.provider_snapshot.id||compositionDigest(snapshot)!==parent.provider_snapshot.digest)throw Error("Pinned speech requires the actual original full snapshot");
     const originalShot=requireVideoCreationDocument(parent.document).shots.find(shot=>shot.id==="shot_0"),pin=requireVideoCreationDocument(parent.document).continuity?.voice_pins.find(pin=>pin.id===originalShot?.continuity?.voice_pin_id);
     if(!pin?.locked)throw Error("This separate original owner must explicitly authorize its locked voice");
     expect(request.selection).toStrictEqual(pin.selection);expect(request.voice).toBe(pin.voice_id);expect(request.speed).toBe(pin.speed);
     const voiceInput:Parameters<import("../../src/utility/task-resource-usage.js").TaskProviderAccounting["run"]>[0]={capability:"speech",request,snapshot,speech_configuration:voiceConfiguration};
     const sealed=await readSealedProductionPlan(host.phaseFeedback.options.phase,parent.task_id,signal());
     expect(sealed.plan).toStrictEqual(phase.production);expect(sealed.plan.document).toStrictEqual(state.document);
     expect(sealed.owner.snapshots.creation?.admission_digest).toBe(compositionDigest(parent));
     expect(sealed.checkpoint).toStrictEqual(phase.checkpoint);expect(sealed.owner.document_digest).toBe(phase.proof.prepared_document_digest);
     await host.phaseFeedback.verifyVoice(parent,state,voiceInput,signal());
     await expect(host.phaseFeedback.verifyVoice(parent,state,{...voiceInput,request:{...request,selection:{...request.selection,model_id:"other"}}},signal())).rejects.toThrow("pipeline_speech_retained_configuration_mismatch");
     // Real aggregate CAS faults in this new fixture owner; no successful authority reader is mocked.
     const save=async(next:import("@onepix/application").CreationStateV2,previous:number)=>{
      expect(await entry.sessions.store.save(creationStateSchema.parse(next),previous)).toBe(true);
     };
     let current=(await entry.sessions.get(parent.task_session_id))!;
     const unsealed=structuredClone(current);if(!unsealed.production_phase)throw Error("Current phase required");
     delete unsealed.production_phase.production;unsealed.revision=current.revision+1;
     await save(unsealed,current.revision);
     await expect(host.phaseFeedback.verifyVoice(parent,unsealed,voiceInput,signal())).rejects.toThrow("production_phase_current_state_missing");
     await save({...current,revision:unsealed.revision+1},unsealed.revision);
     current=(await entry.sessions.get(parent.task_session_id))!;
     const beforeInterleaving=structuredClone(current),realVerify=host.phaseFeedback.verifyProduction.bind(host.phaseFeedback);
     let completedFirstFence=false,secondFenceSawSavedRevision=false;
     const observation=vi.spyOn(host.phaseFeedback,"verifyProduction").mockImplementation(async(...args)=>{
      if(completedFirstFence){const observed=await entry.sessions.get(parent.task_session_id);secondFenceSawSavedRevision=observed?.revision===current.revision+1&&canonicalCreationValue(args[1])===canonicalCreationValue(current);}
      const actual=await realVerify(...args);
      if(!completedFirstFence){completedFirstFence=true;const saved=(await entry.sessions.get(parent.task_session_id))!;await save({...saved,revision:saved.revision+1},saved.revision);}
      return actual;
     });
     try{
      await expect(host.phaseFeedback.verifyVoice(parent,current,voiceInput,signal())).rejects.toThrow("production_phase_current_state_missing");
      expect(completedFirstFence).toBe(true);expect(secondFenceSawSavedRevision).toBe(true); // Actual persisted CAS is seen by the second REAL fence.
     }finally{
      observation.mockRestore();const saved=(await entry.sessions.get(parent.task_session_id))!;
      await save({...beforeInterleaving,revision:saved.revision+1},saved.revision);
     }
     const restored=(await entry.sessions.get(parent.task_session_id))!;
     expect(restored.document).toStrictEqual(state.document);expect(restored.production_phase?.production).toStrictEqual(sealed.plan);
     expect((await readSealedProductionPlan(host.phaseFeedback.options.phase,parent.task_id,signal())).owner).toStrictEqual(sealed.owner);
     await host.phaseFeedback.verifyVoice(parent,restored,voiceInput,signal());voiceChecks++;
     expect(providerCalls).toBe(0);expect((await entry.sessions.get(id))!.operations.find(operation=>operation.id===parent.operation_id)?.provider_calls??[]).toStrictEqual([]);
     // Actual accounting invokes the original-pin exception again, reserves/settles its real ledger
     // and retains the controlled transport result. Only this one admitted request dispatches bytes.
     const accounting=createCreationProviderAccounting({entry:()=>entry,resources:new TaskResourceStore(tasksRoot)});
     const result=await accounting.run(voiceInput,signal(),async()=>{
      providerCalls++;const published=await publish(request.task_id,wave,"audio","frames/0/speech.wav");
      return speechSynthesisResultSchema.parse({adapter:{id:"fixture",version:"1.0.0"},artifact:published.artifact,channels:1,diagnostics:[],duration_seconds:1,format:"wav",sample_rate:48000});
     });
     const artifact=artifactRefSchema.parse(result.artifact),record=manifest.resolve(artifact);if(!record)throw Error("Actual pinned speech record missing");
     return {artifact,path:record.path,size:record.size,probe:await media.probe(artifact,signal())};},
    publishGraphic:async request=>publish(request.task_id,imageBytes([40,90,130],request.width,request.height),"image","frames/0/composed.png"),
    publishStatic:async request=>{const output=await publish(request.task_id,imageBytes([40,90,130],1080,1920),"image","frames/0/composed.png");return {...output,image_summary:{has_alpha:false,width:1080,height:1920,sha256:output.artifact.digest}};},
   }
  };
  let entry!: DesktopCreationEntry;
  let host!: ReturnType<typeof createDesktopCompositionHost>;
  const authority = ()=>new DesktopCreationCompositionAuthority({admissions:entry.admissions,sessions:entry.sessions.store,tasks,workspaces,artifacts,checkpoints,producerCheckpoints:new FileProducerCheckpointStore(root),journal:entry.journal});
  const wrapper = ()=>new DesktopProducerCheckpointStore({checkpoints,captures:new FileProducerCheckpointStore(root),authority:authority()});
  const completions:Promise<void>[]=[];
  // Both execution entries use the same real runner/terminal/checkpoint/observer owners.
  const executeOriginal=async(mode:"start"|"resume",taskId:string,request:PipelineRequestV1,observer:PipelineExecutionObserver):Promise<PipelineExecutionOutcome>=>{
   const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root,tasksRoot,tasks,workspaces,checkpoints,artifacts,creationAuthority:authority()}),checkpointStore:wrapper(),clock,requestHasher:{hash:async value=>compositionDigest(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:forbidden}});
   try {
    if(request.pipeline_id==="creation.compose"){
     if(mode!=="start")throw Error("Unexpected composition resume");
     const result=await runner.run({taskId,definition:createCreationCompositionDefinition(),input:request.input,services:{composition:host.pipeline},signal:signal()});
     return result.status==="awaiting_review"?{status:result.status,review:result.review}:{status:"completed",output:result.output};
    }
    if(request.pipeline_id!=="standard")throw Error("Unexpected original pipeline");
    const snapshot=retainedSnapshots.get(taskId);
    if(!snapshot)throw Error("Missing retained original provider snapshot");
    const options={taskId,definition:createStandardDefinition({provider_snapshot:standardProviderSnapshotTraceSchema.parse({provider_snapshot_id:snapshot.snapshot_id,provider_snapshot_sha256:snapshot.snapshot_id.slice("provider_snapshot_".length)})}),input:request.input,services,signal:signal()};
    const result=mode==="resume"?await runner.resume(options):await runner.run(options);
    return result.status==="awaiting_review"?{status:result.status,review:result.review}:{status:"completed",output:result.output};
   }catch(error){kernelError=error instanceof Error?error.stack:error;throw error;}
  };
  const kernel = new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,completion:publication,initialization:new DesktopCreationTaskInitializer({root,tasksRoot}),publisher:{publish:async()=>{}},execution:{cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},
   start:async(taskId,request,_scope,observer)=>{starts++;return executeOriginal("start",taskId,request,observer);},
   resume:async(taskId,observer,originalRequest)=>{
    const checkpoint=await checkpoints.load(taskId),run=await tasks.loadRun(taskId);
    if(!originalRequest||!checkpoint?.original_request||run?.pipeline_id!=="standard"||originalRequest.pipeline_id!==run.pipeline_id||checkpoint.task_id!==taskId||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||compositionDigest(originalRequest)!==checkpoint.request_sha256||canonicalJson(originalRequest)!==canonicalJson(checkpoint.original_request))throw Error("Resume requires the exact original Standard request/checkpoint");
    resumes++;return executeOriginal("resume",taskId,originalRequest,observer);
   }
  }});
  const retainedSnapshots=new Map<string,ProviderConfigSnapshot>();
  const deps={root,clock,metadata,workspaces,tasks,artifacts,events,kernel:{cancel:kernel.cancel.bind(kernel),resume:(...args:Parameters<typeof kernel.resume>)=>{const completion=watch(kernel.resume(...args));completions.push(completion);return completion;},startWithAcceptance:(...args:Parameters<typeof kernel.startWithAcceptance>)=>{const operation=kernel.startWithAcceptance(...args);completions.push(watch(operation.completion));return operation;}},savedSnapshots:{loadForTask:async(task:string)=>retainedSnapshots.get(task)},snapshots:{retainForTasks:async(ids:string[],_scope:unknown,options?:{recoverySnapshot:ProviderConfigSnapshot})=>{const snapshot=structuredClone(options?.recoverySnapshot??model.state.current);for(const task of ids){const old=retainedSnapshots.get(task);if(old&&compositionDigest(old)!==compositionDigest(snapshot))throw Error("Original provider fixture snapshot differs");retainedSnapshots.set(task,snapshot);}return{snapshot,activate:async()=>{},release:async()=>{}};}}};
  await mkdir(join(root,"managed"));const managedPlaneRoot=await realpath(join(root,"managed"));
  const resourcesRoot=resolve("resources"),sourceOwners=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot,policyKeys:desktopCreationResourcePolicyKeys});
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
  closePinnedStyle=()=>stylePrep.close();
  let creatorSourceEnabled=false,creatorIds=0;
  const open=()=>{
   entry=new DesktopCreationEntry(deps);
   const originalContinue=entry.controller.continue.bind(entry.controller);
   entry.controller.continue=request=>timed("original-controller.continue",()=>originalContinue({...request,signal:AbortSignal.any([request.signal,signal()])}));
   host=createDesktopCompositionHost({root,tasksRoot,utilityRoot:root,tasks,workspaces,checkpoints,admissions:entry.admissions,sessions:entry.sessions.store,artifacts,resources:new TaskResourceStore(tasksRoot),runtime,runtimeResolver:async()=>runtime,styles:sourceOwners.repositories.style,catalog:sourceOwners.catalog,files:sourceOwners.files,packagedResourcesRoot:resourcesRoot,managedPlaneRoot,bridge,ids:{nextRenderRequestId:()=>`render_${String(++styleIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++styleIds).padStart(26,"0")}`},stylePreparation:stylePrep,clock});
   entry.dependencies.composition=host.completed; entry.dependencies.compositionPreparation=host.preparation;
   entry.dependencies.productionPhase={verifyVoice:(admission,state,input,active)=>host.phaseFeedback.verifyVoice(admission,state,input,active),verify:(admission,state,mode,active)=>host.phaseFeedback.verifyProduction(admission,state,mode,active)};
   entry.dependencies.phaseResume=(session,state,active)=>host.phaseFeedback.verifyResume(session,state,active);
   entry.dependencies.phasePreview=(session,revision,artifact,active)=>host.phaseFeedback.verifyPreview(session,revision,artifact,active);
   entry.dependencies.completedWork=(taskId,active)=>host.fullPipeline.readCompletedWork(taskId,active);
   if(creatorSourceEnabled)entry.dependencies.resources={resolve:(taskSession,boundary)=>loadCreationResources({taskSession,...boundary,sources:async()=>sourceOwners,metadata})};
   entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,phaseFeedback:host.phaseFeedback,skills:{resolve:()=>skill},commands:async(_state,binding)=>[
    ...(creatorSourceEnabled?await createCreatorResourceCommands({binding,sources:sourceOwners,entry,agentRuntime:model.runtime,root,tasksRoot,resourcesRoot,managedPlaneRoot,utilityRoot:root,runtime,clock,artifacts,resources:new TaskResourceStore(tasksRoot),projects,publicationSignal:signal(),ids:{nextTaskId:()=>`task_${String(++creatorIds).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++creatorIds).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++creatorIds).padStart(26,"0")}`},bridge}):[]),
    createPipelineCommandDefinition({start:forbidden}),createCreationComposeCommand()].map(def=>({...def,execute:async(input,context)=>{try{return await def.execute(input,context);}catch(error){resourceFailures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}})),catalogChanges:async(scope,after)=>unwrapResource(await sourceOwners.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:createCreationArtifactVerifier({entry,workspaces,artifacts,manifest,workspace:async()=>undefined,research:async()=>undefined,retainedStoryboard:(sessionId,ref,active)=>watch(host.fullPipeline.verifyRetainedStoryboardArtifact(sessionId,ref,AbortSignal.any([active,signal()])))})});
   return entry;
  };
  const skill=await loadCurrentScriptToVideoSkill();
  open();
  let serviceOwner:CreationTaskSessionService|undefined;
  const service=()=>{if(serviceOwner?.dependencies.entry!==entry)serviceOwner=new CreationTaskSessionService({entry,clock,metadata,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:forbidden,approve:forbidden,cancel:forbidden,get:forbidden,reject:forbidden}});return serviceOwner;};
   await service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Original pinned voice",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}},signal());
   const originalWorkspaceOwner=await mainAuthority.describe(id);ownerTask=originalWorkspaceOwner.task_id;
   expect((await new FileWorkspaceOwnerStore(root).get(id))!.writable_prefixes).toStrictEqual([]);
   const initial=(await entry.sessions.get(id))!;
   if(!input.speech)throw Error("Original speech input required");
   const document=videoCreationDocumentSchema.parse({...initial.document,revision:initial.document.revision+1,brief:{...initial.document.brief,title:input.title,objective:input.text,output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:150,duration_tolerance_frames:0}},continuity:{schema_version:1,visual_pins:[],voice_pins:[{id:"original_voice",selection,voice_id:input.speech.voice_id,speed:input.speech.speed,locked:true}]},shots:[{id:"shot_0",intent:input.text,duration_frames:150,narration:{schema_version:1,parts:[input.text]},continuity:{visuals:[],voice_pin_id:"original_voice"},candidates:[],locked:{visual:false,duration:false,caption:false}}]});
   await entry.sessions.reviseDocument({task_session_id:id,expected_revision:initial.revision,operation_id:"original_voice_work",document});
   const originalWork=(await entry.sessions.get(id))!;
   expect(originalWork.document).toStrictEqual(document);expect(originalWork.session.execution_policy).toStrictEqual(initial.session.execution_policy);
   decisions=[command];
   const sendRevision=(await metadata.get(id))!.revision;
   await timed("pinned-original.send",()=>service().send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"n".repeat(26)}`,expected_revision:sendRevision,message:"Produce the original authored shot with its locked voice"},signal()));
   await timed("pinned-original.review",()=>Promise.all(completions));
   const reviewed=(await entry.sessions.get(id))!,phase=reviewed.production_phase;
   if(!phase?.checkpoint)throw Error("Pinned original phase checkpoint missing");
   const parent=await entry.originalAdmission(phase.proof.task_id);
   if(!parent)throw Error("Pinned original admission missing");
   expect(kernelError,"Pinned original kernel reaches actual review").toBeUndefined();expect(compositionError).toBeUndefined();
   expect(parent.document).toStrictEqual(document);expect(await entry.sessions.store.getDocument(id,document.revision)).toStrictEqual(document);expect(requireVideoCreationDocument(reviewed.document).continuity).toStrictEqual(document.continuity);
   expect(phase.review.stage).toBe("rough_cut");expect(reviewed.session.pending_review).toStrictEqual(phase.review);
   expect(phase.proof.original_document_revision).toBe(document.revision);expect(phase.checkpoint.original_request).toStrictEqual(parent.request);
   const prepared=productionPhaseResultSchema.parse(phase.checkpoint.context.production_preparation);
   if(prepared.status!=="ready")throw Error("Pinned original requires real native ready storyboard publication");
   expect(await host.phaseFeedback.verifyPreview(id,reviewed.document.revision,prepared.proxy,signal())).toBe(true);
   const retainedDraft=await new TaskResourceStore(tasksRoot).resolve(prepared.draft_ref,signal());
   expect(JSON.parse(new TextDecoder().decode(retainedDraft.bytes))).toStrictEqual(reviewed.document);
   expect(await checkpoints.load(parent.task_id)).toStrictEqual(phase.checkpoint);
   expect(voiceChecks).toBe(0);expect(providerCalls).toBe(0);expect(starts).toBe(1);expect(resumes).toBe(0);expect(decisionCalls).toBe(1);
   expect((await tasks.loadRun(parent.task_id))?.status).toBe("awaiting_review");
   await timed("pinned-original.confirm",()=>service().creationConfirmReview({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"w".repeat(26)}`,expected_revision:reviewed.revision,document_revision:reviewed.document.revision,review_id:phase.review.id,stage:"rough_cut"},signal()));
   await timed("pinned-original.production",()=>Promise.all(completions));
   expect(kernelError,"Pinned original producer completes after public confirmation").toBeUndefined();expect(compositionError).toBeUndefined();
   expect((await tasks.loadRun(parent.task_id))?.status,JSON.stringify({kernelError,compositionError})).toBe("completed");
   expect(voiceChecks).toBe(1);expect(providerCalls).toBe(1);
   expect(starts).toBe(1);expect(resumes).toBe(1);expect(decisionCalls).toBe(1);
   const current=(await entry.sessions.get(id))!,calls=current.operations.find(operation=>operation.id===parent.operation_id)?.provider_calls;
   expect(calls).toHaveLength(1);expect(calls?.[0]?.status).toBe("succeeded");
   expect(calls?.[0]?.provider_snapshot_digest).toBe(parent.provider_snapshot?.digest);
   expect(calls?.[0]?.result_ref?.task_id).toBe(parent.task_id);
   expect(current.session.confirmations.some(confirmation=>confirmation.id===phase.review.id)).toBe(true);

   expect(current.session.execution_policy).toStrictEqual(initial.session.execution_policy);
   expect(calls?.[0]?.request_digest).toMatch(/^[a-f0-9]{64}$/u);
   const resultRef=calls?.[0]?.result_ref;if(!resultRef)throw Error("Actual pinned speech result resource required");
   const resultBytes=await new TaskResourceStore(tasksRoot).resolve(resultRef,signal());
   const resultProof=JSON.parse(new TextDecoder().decode(resultBytes.bytes)) as {kind:string;call_id:string;request_digest:string;provider_task_id:string;provider_snapshot_digest:string;output:unknown};
   expect(resultProof.kind).toBe("creation-provider-result");expect(resultProof.call_id).toBe(calls![0]!.id);
   expect(resultProof.request_digest).toBe(calls![0]!.request_digest);expect(resultProof.provider_task_id).toBe(parent.task_id);
   expect(resultProof.provider_snapshot_digest).toBe(parent.provider_snapshot!.digest);
   const speechResult=speechSynthesisResultSchema.parse(resultProof.output);
   expect(speechResult.duration_seconds).toBe(1);expect(speechResult.sample_rate).toBe(48000);expect(speechResult.channels).toBe(1);
   const speechArtifact=artifactRefSchema.parse(speechResult.artifact),speechRecord=manifest.resolve(speechArtifact);if(!speechRecord)throw Error("Pinned speech original WAV missing");
   const retainedWave=await artifacts.get(parent.task_id,speechRecord.path);if(!retainedWave)throw Error("Retained original WAV bytes required");
   expect(Buffer.from(retainedWave)).toStrictEqual(wave);
   expect((await media.probe(speechArtifact,signal())).streams.some(stream=>stream.codec_type==="audio")).toBe(true);
   await timed("pinned-original.observe-final",()=>service().observeRunOutcome(parent.task_id,"completed"));
   const finalState=(await entry.sessions.get(id))!;
   expect(finalState.session.current_stage).toBe("final");expect(finalState.session.phase).toBe("awaiting_review");
   expect(finalState.session.pending_review?.stage).toBe("final");expect(finalState.session.confirmations.some(value=>value.stage==="final")).toBe(false);
   expect(finalState.session.execution_policy).toStrictEqual(initial.session.execution_policy);
   expect(requireVideoCreationDocument(finalState.document).continuity?.voice_pins).toStrictEqual(document.continuity?.voice_pins);
   const completedOperation=finalState.operations.find(value=>value.id===parent.operation_id);
   expect(completedOperation?.status).toBe("succeeded");
   if(completedOperation?.outcome?.status!=="succeeded")throw Error("Pinned original final outcome required");
   const finalArtifact=completedOperation.outcome.artifacts[0]!;
   expect(await entry.verifyOriginalFinalArtifact(finalArtifact)).toBe(true);
   expect((await new WorkspacePublicationOwnerResolver({root,tasksRoot}).resolve(parent.task_id)).output_owner_task_id).toBe(ownerTask);
   const finalRecord=(await artifacts.list(parent.task_id)).find(record=>record.sha256===finalArtifact.digest);
   if(!finalRecord)throw Error("Actual pinned original final record required");
   const finalBytes=await artifacts.get(parent.task_id,finalRecord.path);if(!finalBytes)throw Error("Actual pinned original final bytes required");
   expect(await readFile(join(globalRoot,"onepix-output",ownerTask,"media",parent.task_id,finalRecord.path))).toStrictEqual(Buffer.from(finalBytes));
   expect(await new FileProducerCheckpointStore(root).getFinal(parent.task_id)).toBeDefined();
   expect(await checkpoints.load(parent.task_id)).toBeUndefined();
   expect(finalState.operations.find(value=>value.id===parent.operation_id)?.provider_calls).toStrictEqual(calls);
   await timed("pinned-original.reconcile",()=>service().creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"u".repeat(26)}`,expected_revision:finalState.revision,document_revision:finalState.document.revision},signal()));
   const reconciled=(await entry.sessions.get(id))!,cursor=(await entry.journal.readHead(id))!.continuation!;
   expect(reconciled.document).toStrictEqual(finalState.document);expect(reconciled.session.pending_review).toStrictEqual(finalState.session.pending_review);
   expect(cursor.active_action).toBeUndefined();expect(cursor.active_request).toBeUndefined();expect(cursor.active_decision).toBeUndefined();
   const originalEvents=(await entry.journal.page(id,{limit:100})).items;
   expect(originalEvents.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
   expect(originalEvents.filter(event=>event.payload.type==="model.decision")).toHaveLength(1);
   expect(originalEvents.some(event=>event.payload.type==="action.observation"&&event.payload.operation_id===parent.operation_id&&event.payload.status==="succeeded")).toBe(true);
   expect(starts).toBe(1);expect(resumes).toBe(1);expect(providerCalls).toBe(1);expect(decisionCalls).toBe(1);
 }catch(error){failed=true;phaseController.abort(Error("Pinned authority integration failed"));throw error;}
 finally{
  while(pending.size)await Promise.allSettled([...pending]);
  await closePinnedStyle?.();
  console.info("pinned-authority-settled",JSON.stringify({root:fixtureRoot,failed,timings}));
  if(!failed)await rm(fixtureRoot,{recursive:true,force:true});
 }
 },180000);
});
