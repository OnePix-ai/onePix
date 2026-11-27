import { requireVideoCreationDocument } from "@onepix/domain";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import {taskSessionCreationBudgetExpandRequestSchema} from "@onepix/contracts";
import {artifactRefSchema,videoCreationDocumentSchema} from "@onepix/domain";
import {harness,imageBytes} from "../../../../packages/media/test/composition-fixture.js";
import {MediaProcessSupervisor} from "../../../../packages/media/src/node/process-supervisor.js";
import {StandardMediaService,StandardArtifactManifestRegistry} from "../../src/utility/standard/media-service.js";
import {createDesktopCompositionHost,type DesktopCompositionHost} from "../../src/utility/composition/host.js";
import {createCreationCompositionDefinition,creationCompositionOutputSchema} from "@onepix/pipelines/creation-composition";
import {materializeCreationPreview} from "../../src/utility/task-session/creation-preview.js";
import {resolveCreationWorkspaceArtifact} from "../../src/utility/task-session/creation-source-adoption.js";
import {textPdf,docx} from "./document-fixtures.js";
import {buildDocumentRuntime} from "../../src/build/document-runtime.js";
import {UtilityDocumentExtraction} from "../../src/utility/document-runtime.js";
import {mkdtemp,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import {PNG} from "pngjs";
import type {ArtifactRef,VideoCreationDocumentV2} from "@onepix/domain";
import type {CreationTurnV2} from "@onepix/agent-contracts";


import {resourceRefSchema} from "@onepix/domain";
import {parseCreationDecision} from "@onepix/agent-contracts";
import {PipelineRunner} from "@onepix/pipelines";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import type {ProviderRegistryLease,VisionAnalysisRequest,VisionAnalysisResult} from "@onepix/model-ports";
import {FsEventStore,FsCheckpointStore,FsTaskResourceUsageStore} from "@onepix/persistence";
import {DesktopCreationTaskInitializer} from "../../src/utility/task-session/creation-task-initializer.js";
import {createCreationAnalysisCommand,createCreationComposeCommand} from "../../src/utility/task-session/creation-live-stage.js";
import {createUtilityAssetAnalysisTaskServiceFactory,verifyCreationAnalysis} from "../../src/utility/task-session/creation-asset-analysis.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {createTaskResourceUsageProviderHost,TaskResourceUsageRecorder} from "../../src/utility/task-resource-usage.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";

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
// This controlled flow makes 25 command decisions, 2 document revisions and 13
// phase-completion replies. Keep its original 20 -> 22 -> stale 24 provider
// allowance headroom while reserving all 40 now-accounted model service calls.
const mixedSourceModelCallAllowance = 25 + 2 + 13;
const mixedSourceInitialCallLimit = 20 + mixedSourceModelCallAllowance;
const mixedSourceExpandedCallLimit = mixedSourceInitialCallLimit + 2;

async function observeMixedSourceImages(request:Pick<VisionAnalysisRequest,"task_id"|"inputs"|"response_format"|"prompt">,resolveInput:(reference:import("@onepix/domain").ResourceRef)=>Promise<Uint8Array>,textImage:Uint8Array):Promise<VisionAnalysisResult>{
 if(request.prompt.startsWith("Review these actual video samples together.")){
  expect(request.response_format).toBe("json");
  expect(request.prompt).toContain("Host-declared continuity requirements: []");
  const frames=[];
  for(const [sample_index,input] of request.inputs.entries()){
   expect(input.resource.task_id).toBe(request.task_id);
   const image=PNG.sync.read(Buffer.from(await resolveInput(resourceRefSchema.parse(input.resource))));
   const color=image.data[1]!>image.data[0]!&&image.data[1]!>image.data[2]! ? "Green" : image.data[2]!>image.data[0]!&&image.data[2]!>image.data[1]! ? "Blue" : "Red";
   frames.push({sample_index,description:`${color} sampled footage`});
  }
  return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:{frames,continuity:[]}};
 }
 expect(request.inputs[0]?.resource.task_id).toBe(request.task_id);
 const data=Buffer.from(await resolveInput(resourceRefSchema.parse(request.inputs[0]!.resource))),image=PNG.sync.read(data);
 if(request.response_format==="json"){
  if(!data.equals(textImage)){
   const color=image.data[1]!>image.data[0]!&&image.data[1]!>image.data[2]! ? "green" : image.data[2]!>image.data[0]!&&image.data[2]!>image.data[1]! ? "blue" : "red";
   return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:{description:`Solid ${color} image`,text:"",regions:[]}};
  }
  expect(data).toEqual(textImage);
  return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:{description:"ONEPIX text on black",text:"ONEPIX",regions:[{text:"ONEPIX",bounds:{x:0,y:0,width:1,height:1}}]}};
 }
 return {adapter:{id:"controlled-vision",version:"1.0.0"},diagnostics:[],response_format:"text",response:image.data[0]!>image.data[2]! ? "Red sampled footage" : "Blue sampled footage"};
}

it("preflights joint video observations from every requested sample, including a single sample",async()=>{
 const task_id="task_mixed_video",colors=[[180,0,0],[0,0,180],[0,180,0]] as const;
 const samples=colors.map((color,index)=>{
  const bytes=imageBytes([...color]);
  return {bytes,reference:resourceRefSchema.parse({schema_version:1,id:`res_${String(index).repeat(26)}`,task_id,digest:createHash("sha256").update(bytes).digest("hex")})};
 });
 for(const count of [1,3]){
  const supplied=samples.slice(0,count),request={task_id,response_format:"json" as const,inputs:supplied.map(row=>({kind:"image" as const,resource:row.reference})),prompt:"Review these actual video samples together. Host-declared continuity requirements: []. Return JSON only: {\"frames\":[],\"continuity\":[]}."};
  const result=await observeMixedSourceImages(request,async reference=>samples.find(row=>row.reference.id===reference.id)!.bytes,Buffer.alloc(0));
  expect(result).toMatchObject({response_format:"json",response:{frames:[{sample_index:0,description:"Red sampled footage"},...(count===3?[{sample_index:1,description:"Blue sampled footage"},{sample_index:2,description:"Green sampled footage"}]:[])],continuity:[]}});
 }
});

type CandidateObservation={mode:string;basis:string;confidence:string;description:string;task_id:string;result_ref:import("@onepix/domain").ResourceRef;source:{source:{kind:string;artifact:ArtifactRef};target:import("@onepix/domain").ResourceRef}};
function observedCandidate(ref:ArtifactRef,observations:Map<string,CandidateObservation>|undefined,wanted:"blue"|"green"){
 const value=observations?.get(ref.digest);
 if(!value||value.mode!=="vision"||value.basis!=="model-derived"||value.confidence!=="unknown"||value.source.source.kind!=="workspace-adoption"||canonicalCreationValue(value.source.source.artifact)!==canonicalCreationValue(ref)||value.source.target.digest!==ref.digest||value.source.target.task_id!==value.task_id||value.result_ref.task_id!==value.task_id)throw Error("candidate_content_unobserved");
 if(value.description!==`Solid ${wanted} image`)throw Error("candidate_content_not_requested");
 return value;
}
function replaceObservedCandidate(current:VideoCreationDocumentV2,ref:ArtifactRef,observations:Map<string,CandidateObservation>){
 const observation=observedCandidate(ref,observations,"green"),document=structuredClone(current);document.revision++;
 document.artifacts.push({id:"source_2",revision:1,kind:"image",digest:ref.digest,dependencies:[],content:ref});
 document.shots[2]!.candidates.push({id:"source_2",revision:1});document.shots[2]!.selected_visual={id:"source_2",revision:1};document.timeline.clips[2]!.artifact={id:"source_2",revision:1};
 return {schema_version:2,type:"revise_document",assistant_message:`Select the newly observed candidate: ${observation.description}`,document};
}
function authoredDecision(current:VideoCreationDocumentV2,adopted:Map<string,ArtifactRef>,observations?:Map<string,CandidateObservation>){observedCandidate(adopted.get("blue.png")!,observations,"blue");const document=structuredClone(current);document.revision++;document.brief={title:"",objective:"Source-grounded three shots",language:"en",output:{schema_version:1,width:160,height:90,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}};document.resource_bindings=[];
   document.artifacts=["text.png","motion.mp4","blue.png","speech.wav","music.wav"].map((name,index)=>({id:`source_${index}`,revision:0,kind:adopted.get(name)!.kind,digest:adopted.get(name)!.digest,dependencies:[],content:adopted.get(name)!}));
   document.shots=[0,1,2].map(index=>({id:`shot_${index+1}`,intent:index===1?"Actual red-to-blue movement":"Observed local visual",duration_frames:60,candidates:[{id:`source_${index}`,revision:0}],selected_visual:{id:`source_${index}`,revision:0},locked:{visual:false,duration:false,caption:false},visual_motion:index===1?{kind:"native_video"}:{kind:"still"}}));
   document.timeline={clips:[0,1,2].map(index=>({id:`clip_${index+1}`,shot_id:`shot_${index+1}`,artifact:{id:`source_${index}`,revision:0},start_frame:index*60,duration_frames:60,source_in_frame:0}))};
   document.audio_tracks=[{id:"voice",role:"narration",locked:true,clips:[{id:"voice_clip",artifact:{id:"source_3",revision:0},start_frame:0,duration_frames:150,source_in_frame:0,gain:1,fade_in_frames:0,fade_out_frames:0}]},{id:"music",role:"music",locked:true,clips:[{id:"music_clip",artifact:{id:"source_4",revision:0},start_frame:0,duration_frames:180,source_in_frame:0,gain:0.25,fade_in_frames:0,fade_out_frames:0}]}];
   return {schema_version:2,type:"revise_document",assistant_message:"Use the understood local sources in three shots and lock both audio tracks",document};}

it("authors mixed local sources through the actual creator and preserves untimed speech proof", async()=>{
 const mode="direct";
 const evidence = await installCleanupNativeEvidence("mixed-source-flow", { evidence_root: packet });
 await runCleanupOwnerOperation(evidence, async signal => {
  const root=evidence.path, tasksRoot=join(root,"tasks"), globalRoot=join(root,"global");await mkdir(globalRoot);
  const sentence="onePix keeps the first two shots. Replace only shot three.";
  // Original installed producer139 bytes; provenance and hash are stored beside the fixture.
  const bytes=await readFile(resolve("tests/fixtures/media/spoken-input-139.wav"));expect(bytes.byteLength).toBeGreaterThan(200000);expect(bytes.subarray(0,4).toString()).toBe("RIFF");await writeFile(join(globalRoot,"speech.wav"),bytes);
  const nativePending:Promise<unknown>[]=[],workerRecords:Promise<void>[]=[];let nativeIndex=0;
  const originalRun=MediaProcessSupervisor.prototype.run;
  const observed=vi.spyOn(MediaProcessSupervisor.prototype,"run").mockImplementation(function(this:MediaProcessSupervisor,request){
   const index=nativeIndex++,started_at=new Date().toISOString();const identity={index,executable:request.executable,argv:request.argv,cwd:request.cwd,correlation_id:request.correlationId,started_at};
   const result=(async()=>{await evidence.record({event:"media_process",phase:"launch",...identity});try{const outcome=await originalRun.call(this,request);await evidence.record({event:"media_process",phase:"terminal",...identity,terminal_at:new Date().toISOString(),outcome});return outcome;}catch(error){await evidence.record({event:"media_process",phase:"rejected",...identity,error:String(error)});throw error;}})();nativePending.push(result);return result;
  });
  const h=await harness();await evidence.record({event:"media_fixture",root:h.root});
  const video=await h.run(["-f","lavfi","-i","color=c=red:s=64x48:r=4:d=1","-f","lavfi","-i","color=c=blue:s=64x48:r=4:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0[v]","-map","[v]","-c:v","libx264"],"mp4");
  const music=await h.run(["-f","lavfi","-i","sine=frequency=220:duration=6:sample_rate=22050","-c:a","pcm_s16le"],"wav");
  const png=new PNG({width:74,height:18});for(let i=0;i<png.data.length;i+=4)png.data.set([0,0,0,255],i);const glyphs=["01110100011000110001100011000101110","10001110011010110011100011000110001","11111100001000011110100001000011111","11110100011000111110100001000010000","11111001000010000100001000010011111","10001100010101000100010101000110001"];for(const [letter,glyph] of glyphs.entries())for(let y=0;y<7;y++)for(let x=0;x<5;x++)if(glyph[y*5+x]==="1")for(let a=0;a<2;a++)for(let b=0;b<2;b++)png.data.set([255,255,255,255],((y*2+2+b)*74+letter*12+x*2+2+a)*4);const textImage=PNG.sync.write(png);
  const note=Buffer.from("onePix source brief: image for shot 1; red-to-blue moving footage for shot 2; blue card for shot 3. Keep speech and music locked.");
  const inputs:Record<string,Uint8Array>={"speech.wav":bytes,"brief.txt":note,"source.pdf":textPdf(),"source.docx":await docx(),"text.png":textImage,"motion.mp4":video.bytes,"blue.png":imageBytes([0,0,180]),"music.wav":music.bytes};
  for(const [name,bytes] of Object.entries(inputs))await writeFile(join(globalRoot,name),bytes);
  const runtime=await realpath(await mkdtemp(join(tmpdir(),"onepix-document-mixed-")));await buildDocumentRuntime(runtime);await evidence.record({event:"document_runtime_fixture",runtime});const documents=new UtilityDocumentExtraction(runtime,event=>{workerRecords.push(evidence.record({event:"document_worker",worker:event}));});
  const metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
  const host=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(root),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>clock.now().getTime(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden} as never});
  const initial=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const {snapshot_id:_snapshot,...body}=initial,selection=initial.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:[...model.capabilities,"transcription","vision"]}))})),defaults:{transcription:selection,vision:selection}});
  const events=new FsEventStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),retained=new Map<string,typeof snapshot>();
  let entry!:DesktopCreationEntry;let visionCalls=0;let imageCalls=0;let composition!:DesktopCompositionHost;
  const lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:[],workflow_catalog:[],release(){},resolveVision:()=>({analyze:async(request:VisionAnalysisRequest)=>{imageCalls++;return observeMixedSourceImages(request,async reference=>(await resources.resolve(reference,signal)).bytes,textImage);}}),resolveTranscription:()=>({transcribe:async(request:import("@onepix/model-ports").AudioTranscriptionRequest)=>{visionCalls++;expect(request.audio.task_id).toBe(request.task_id);expect(Buffer.from((await resources.resolve(resourceRefSchema.parse(request.audio),signal)).bytes)).toEqual(bytes);return {adapter:{id:"controlled-transcription",version:"1.0.0"},diagnostics:[],transcript:sentence};}})} as unknown as ProviderRegistryLease;
  const wrapped=createTaskResourceUsageProviderHost({accounting:createCreationProviderAccounting({entry:()=>entry,resources}),recorder:new TaskResourceUsageRecorder({clock:{now:()=>1},epoch_id:`task_usage_epoch_${"a".repeat(26)}`,store:new FsTaskResourceUsageStore(tasksRoot)}),host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease}});
  const media=new StandardMediaService({artifactManifest:new StandardArtifactManifestRegistry(),artifactStore:artifacts,runtimeResolver:async()=>h.runtime,utilityRoot:h.root,resourceBytes:{resolve:async(reference,signal)=>({reference,bytes:(await resources.resolve(reference,signal)).bytes})}});
  const analysisFactory=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>entry,resources,documents,media});
  const completions:Promise<void>[]=[];
  const kernel=new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,initialization:new DesktopCreationTaskInitializer({root,tasksRoot}),publisher:{publish:async()=>{}},execution:{cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},resume:forbidden,start:async(taskId,request,_scope,observer)=>{
   const runner=new PipelineRunner({checkpointStore:checkpoints,clock,requestHasher:{hash:async value=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:forbidden}});
   const context=analysisFactory.create(wrapped.retainCurrent());
   try{const result=request.pipeline_id==="creation.compose"?await runner.run({taskId,input:request.input,definition:createCreationCompositionDefinition(),services:{composition:composition.pipeline},signal}):await runner.run({taskId,input:request.input,definition:context.definition,services:context.services,signal});return result.status === "awaiting_review" ? {status:result.status,review:result.review} : {status:"completed",output:result.output};}catch(error){await evidence.record({event:"analysis_kernel_error",error:String(error),stack:error instanceof Error?error.stack:undefined,cause:error instanceof Error?error.cause:undefined});throw error;}
  }}});
  entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,events,kernel:{cancel:kernel.cancel.bind(kernel),startWithAcceptance:(...args:Parameters<typeof kernel.startWithAcceptance>)=>{const operation=kernel.startWithAcceptance(...args);completions.push(operation.completion);return operation;}},analysisSnapshot:async()=>({snapshot}),analysis:{verify:(admission,output)=>verifyCreationAnalysis({entry:()=>entry,resources},admission,output)},savedSnapshots:{loadForTask:async id=>retained.get(id)},snapshots:{retainForTasks:async(ids,_scope,options)=>{const original=options?.recoverySnapshot as typeof snapshot|undefined;if(!original||original.snapshot_id!==snapshot.snapshot_id)throw Error("Analysis must restore original snapshot");for(const id of ids)retained.set(id,original);return {snapshot:original,activate:async()=>{},release:async()=>{}};}}});
  await mkdir(join(root,"planes"),{mode:0o700});
  composition=createDesktopCompositionHost({root,tasksRoot,utilityRoot:h.root,tasks,workspaces,checkpoints,admissions:entry.admissions,sessions:entry.sessions.store,artifacts,resources,runtime:h.runtime,runtimeResolver:async()=>h.runtime,styles:{get:forbidden,readRevision:forbidden},catalog:{getDefault:forbidden},files:{readRange:forbidden} as never,packagedResourcesRoot:resolve("resources"),managedPlaneRoot:join(root,"planes"),bridge:{render:forbidden},ids:{nextRenderRequestId:forbidden,nextCorrelationId:forbidden},clock});
  entry.dependencies.composition=composition.completed;entry.dependencies.compositionPreparation=composition.preparation;
  const verifyArtifact=async(id:string,ref:ArtifactRef)=>{if(await resolveCreationWorkspaceArtifact({root,tasksRoot,sessions:entry.sessions.store,artifacts},id,ref))return ref;if(await entry.verifyOriginalFinalArtifact(ref))return ref;throw Error("mixed_artifact_unowned");};
  try{
  const service=new CreationTaskSessionService({entry,clock,metadata,preview:(id,ref)=>materializeCreationPreview({artifacts,clock,verifyOwner:async ref=>{await verifyArtifact(id,ref);}},ref),planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Local source work",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode},capabilities:["creation.compose","asset.analysis"],analysis:{schema_version:1,modes:["transcription","vision","video","document"],limits:{max_source_bytes:20971520,max_frames:3,max_pages:12,max_text_bytes:262144,max_duration_ms:120000,max_provider_calls:12,max_output_tokens:8192}},budget:{max_calls:mixedSourceInitialCallLimit,cost_policy:{kind:"unknown_allowed"}}}});
  const contentObservations=new Map<string,CandidateObservation>();
  const adopted=new Map<string,ArtifactRef>(),imports=new Map<string,{operation_id:string;resource:unknown}>();const seen=new Set<string>();
  let active="speech.wav",queue:((turn:CreationTurnV2)=>unknown)[]=[];let lastDocument:VideoCreationDocumentV2|undefined;
  const command=(id:string,input:unknown)=>({schema_version:2,type:"command",tool:{id,version:"1.0.0"},input,assistant_message:"Use actual observed local source evidence"});
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){
   for(const observation of turn.observations){if(seen.has(observation.operation_id))continue;seen.add(observation.operation_id);await evidence.record({event:"creator_observation",source:active,observation});expect(observation.tool.id==="creation.compose"?["succeeded","running"].includes(observation.status):observation.status==="succeeded").toBe(true);const value=observation.output as Record<string,unknown>;if(value?.status==="committed"&&typeof value.operation_id==="string")imports.set(active,{operation_id:value.operation_id,resource:value.resource});if(value?.artifact)adopted.set(active,value.artifact as ArtifactRef);if(active==="brief.txt")expect(value).toMatchObject({offset:0,byte_length:note.length,total_bytes:note.length,text:note.toString(),sha256:createHash("sha256").update(note).digest("hex")});if(value?.mode==="transcription")expect(value).toMatchObject({text:sentence,coverage:{kind:"untimed-audio",complete:true}});if(value?.mode==="document")expect(value).toMatchObject({text:expect.stringContaining("onePix"),document:{source_digest:createHash("sha256").update(inputs[active]!).digest("hex")}});if(value?.mode==="vision"){
     const ref=adopted.get(active)!;expect(value).toMatchObject({source:{source:{artifact:ref},target:{digest:ref.digest}}});
     const admission=await entry.admissions.get(observation.operation_id);expect(admission).toBeDefined();const saved=await entry.completedAnalysis(admission!);expect(saved).toBeDefined();
     const resultRef=resourceRefSchema.parse(value.result_ref);expect(resultRef.task_id).toBe(admission!.task_id);
     expect(JSON.parse(new TextDecoder().decode((await resources.resolve(resultRef,signal)).bytes))).toEqual(saved);
     expect(saved!.source.source).toMatchObject({kind:"workspace-adoption",artifact:ref});expect(saved!.source.target.task_id).toBe(admission!.task_id);
     const imported=resourceRefSchema.parse(imports.get(active)!.resource),originalBytes=Buffer.from((await resources.resolve(imported,signal)).bytes),targetBytes=Buffer.from((await resources.resolve(saved!.source.target,signal)).bytes);
     expect(originalBytes).toEqual(Buffer.from(inputs[active]!));expect(targetBytes).toEqual(originalBytes);
     const record=(await artifacts.list(ref.task_id)).find(item=>item.sha256===ref.digest)!;expect(Buffer.from((await artifacts.get(ref.task_id,record.path))!)).toEqual(originalBytes);
     expect(value.description).toBe(saved!.description);expect(value.provider_result_refs).toEqual(saved!.provider_result_refs);
     contentObservations.set(ref.digest,value as unknown as CandidateObservation);
     await evidence.record({event:"candidate_content_verified",creator_operation_id:observation.operation_id,admission_task_id:admission!.task_id,artifact:ref,imported,result_ref:resultRef,materialization:saved!.source,description:saved!.description});
     if(active==="text.png")expect(value).toMatchObject({text:"ONEPIX"});
    }if(value?.mode==="video")expect(value).toMatchObject({coverage:{kind:"sampled-video",sample_count:3,complete:false},text:expect.stringMatching(/^\[Sample 1; native PTS \d+\] Red sampled footage\n\[Sample 2; native PTS \d+\] Red sampled footage\n\[Sample 3; native PTS \d+\] Blue sampled footage$/u),video:{frames:[{frame_index:0},{frame_index:2},{frame_index:5}]}});}
   lastDocument=requireVideoCreationDocument(turn.document);
   const next=queue.shift();if(next)return parseCreationDecision(next(turn));
   return {schema_version:2,type:"reply",assistant_message:"Continue within this work's authorized scope",rolling_summary:"Retain exact source observations"};
  }});
  const skill=await loadCurrentScriptToVideoSkill();
  const runner=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>({schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]}),skills:{resolve:()=>skill},verifyArtifact,commands:async(_state,binding)=>{
   await authority.describe(id);
   return [createCreationAnalysisCommand(),createCreationComposeCommand(),...createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:id,action_id:owned.action.event_id,command:input},signal);},lookup:async(input,context)=>{const owned=await binding.resolve(context,"lookup");return host.lookup({session_id:id,action_id:owned.action.event_id,command:input},signal);}}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)}).map(command=>({...command,execute:async(input:unknown,context:import("@onepix/agent-execution").AgentCommandExecutionContext)=>{try{return await command.execute(input,context);}catch(error){await evidence.record({event:"adoption_error",error:String(error),stack:error instanceof Error?error.stack:undefined});throw error;}}}))];
  }});
  entry.controller.dependencies.runners=runner;
  await entry.controller.send({task_session_id:id,event_id:"mixed_initial",text:"Create three shots from brief.txt, source.pdf, source.docx, text.png, motion.mp4 and blue.png. Use speech.wav and music.wav as locked tracks. No review is required."});
  let phase=0;
  const run=async(name:string,steps:typeof queue)=>{active=name;queue=steps;const result=await entry.controller.continue({task_session_id:id,continuation_id:`mixed_${phase++}`,model_call_limit:6,tool_call_limit:6,signal});await Promise.allSettled(completions);for(const op of (await entry.sessions.get(id))!.operations.filter(op=>["creation.compose","asset.analysis"].includes(op.capability)&&["running","dispatched"].includes(op.status))){const admission=(await entry.admissions.get(op.id))!,originalRun=await tasks.loadRun(admission.task_id);if(originalRun?.status==="completed")await service.observeRunOutcome(admission.task_id,"completed");}await evidence.record({event:"creator_phase",name,result});expect(queue).toHaveLength(0);expect(result.status).not.toBe("unknown");};
  await run("brief.txt",[()=>command("workspace.read",{schema_version:1,root_id:"root_global",operation:"read",path:"brief.txt",offset:0,length:262144})]);
  for(const name of ["speech.wav","source.pdf","source.docx","text.png","motion.mp4","blue.png","music.wav"]){
   const mode=name.endsWith("pdf")||name.endsWith("docx")?"document":name==="speech.wav"?"transcription":(name==="text.png"||name==="blue.png")?"vision":name==="motion.mp4"?"video":undefined;
   const steps:typeof queue=[()=>command("workspace.import",{schema_version:1,root_id:"root_global",operation:"import",path:name,expected_sha256:createHash("sha256").update(inputs[name]!).digest("hex")})];
   if(mode!=="document")steps.push(()=>command("creation.source.adopt",{schema_version:1,import_operation_id:imports.get(name)!.operation_id}));
   if(mode)steps.push(()=>command("creation.asset.analyze",{schema_version:2,mode,question:"Read this exact source and report content without invented timing.",...(mode==="document"?{document:imports.get(name)!.resource,import_operation_id:imports.get(name)!.operation_id}:{artifact:adopted.get(name)!})}));
   await run(name,steps);
  }
  expect(visionCalls).toBe(1);expect(imageCalls).toBe(3);
  const allowanceBefore=(await entry.sessions.get(id))!;
  const expansion={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"e".repeat(26)}`,expected_revision:allowanceBefore.revision,expected_allowance_version:allowanceBefore.parent_allowance!.version,max_calls:mixedSourceExpandedCallLimit,cost_policy:{kind:"unknown_allowed" as const}};
  await service.creationBudgetExpand(expansion,signal);const expanded=(await entry.sessions.get(id))!;expect(expanded.operations).toEqual(allowanceBefore.operations);expect(expanded.parent_allowance).toMatchObject({owner_id:allowanceBefore.parent_allowance!.owner_id,max_calls:mixedSourceExpandedCallLimit,version:allowanceBefore.parent_allowance!.version+1});await expect(service.creationBudgetExpand({...expansion,operation_id:`task_session_operation_${"f".repeat(26)}`,max_calls:mixedSourceExpandedCallLimit+2},signal)).rejects.toThrow();
  await run("author",[turn=>authoredDecision(requireVideoCreationDocument(turn.document),adopted,contentObservations)]);
  const first=structuredClone(lastDocument!);expect(first.shots).toHaveLength(3);
  await run("preview",[()=>command("creation.compose",{purpose:"preview"})]);
  const rendered=async()=>{const state=(await entry.sessions.get(id))!,op=state.operations.findLast(op=>op.capability==="creation.compose")!,admission=(await entry.admissions.get(op.id))!;expect(await entry.lookup(admission)).toMatchObject({status:"succeeded"});const output=creationCompositionOutputSchema.parse((await tasks.loadMetadata(admission.task_id))?.result);expect(await composition.completed.verify(admission,output,signal)).toEqual(output);const record=(await artifacts.list(admission.task_id)).find(record=>record.sha256===output.final_video.digest)!;const bytes=await artifacts.get(admission.task_id,record.path);expect(createHash("sha256").update(bytes!).digest("hex")).toBe(output.final_video.digest);const preview=await materializeCreationPreview({artifacts,clock,verifyOwner:async ref=>{await verifyArtifact(id,ref);}},output.final_video);expect(preview.digest).toBe(output.final_video.digest);return {output,path:join(tasksRoot,admission.task_id,record.path)};};
  const preview=await rendered();
  const moving=await h.run(["-i",preview.path,"-vf","select=eq(n\\,65)+eq(n\\,105),scale=1:1","-fps_mode","passthrough","-pix_fmt","rgb24","-f","rawvideo"],"rgb");expect(moving.bytes).toHaveLength(6);expect(moving.bytes[0]).toBeGreaterThan(moving.bytes[2]!);expect(moving.bytes[5]).toBeGreaterThan(moving.bytes[3]!);
  const beforeChange=(await entry.sessions.get(id))!.document;expect(requireVideoCreationDocument(beforeChange).shots).toEqual(first.shots);expect(requireVideoCreationDocument(beforeChange).audio_tracks).toEqual(first.audio_tracks);
  const selectedBefore=adopted.get("blue.png")!,replacement=imageBytes([0,180,0]);await writeFile(join(globalRoot,"blue.png"),replacement);inputs["blue.png"]=replacement;
  await run("refresh_blue",[turn=>{const link=turn.source_links!.items.find(value=>value.artifact?.id===selectedBefore.id)!;expect(link.affected_shots).toEqual(["shot_3"]);return command("creation.source.refresh",{schema_version:1,adoption_id:link.adoption_id,expected_revision:link.refresh_revision});}]);
  const changed=await service.get({schema_version:1,task_session_id:id});expect(changed.creation_source_links!.find(link=>link.artifact?.id===selectedBefore.id)).toMatchObject({status:"changed",affected_shots:["shot_3"],snapshot_status:"retained"});expect((await entry.sessions.get(id))!.document).toEqual(beforeChange);
  await entry.controller.send({task_session_id:id,event_id:"replace_only_shot3",text:"Inspect the changed blue.png candidate and replace only shot3 if its observed content is a solid green image. Keep shot1, shot2, voice and music exactly unchanged."});
  await run("blue.png",[()=>command("workspace.import",{schema_version:1,root_id:"root_global",operation:"import",path:"blue.png",expected_sha256:createHash("sha256").update(replacement).digest("hex")}),()=>command("creation.source.adopt",{schema_version:1,import_operation_id:imports.get("blue.png")!.operation_id}),()=>command("creation.asset.analyze",{schema_version:2,mode:"vision",question:"Describe the actual visible content and any text in this candidate.",artifact:adopted.get("blue.png")!}),turn=>{const ref=adopted.get("blue.png")!;expect(ref.id).not.toBe(selectedBefore.id);return replaceObservedCandidate(requireVideoCreationDocument(turn.document),ref,contentObservations);}]);
  const replaced=(await entry.sessions.get(id))!.document;expect(replaced.id).toBe(first.id);expect(requireVideoCreationDocument(replaced).shots.slice(0,2)).toEqual(first.shots.slice(0,2));expect(requireVideoCreationDocument(replaced).audio_tracks).toEqual(first.audio_tracks);for(const index of [0,1,3,4])expect(replaced.artifacts.find(a=>a.id===`source_${index}`&&a.revision===0)).toEqual(first.artifacts.find(a=>a.id===`source_${index}`&&a.revision===0));expect(visionCalls).toBe(1);expect(imageCalls).toBe(4);
  await run("export",[()=>command("creation.compose",{purpose:"export"})]);const exported=await rendered();expect(exported.output.work.revision).toBe(replaced.revision);
  const pcm=async(path:string)=>h.run(["-i",path,"-map","0:a:0","-c:a","pcm_f32le","-f","f32le"],"f32");const firstAudio=await pcm(preview.path),lastAudio=await pcm(exported.path);expect(firstAudio.bytes.byteLength).toBeGreaterThan(100000);expect(lastAudio.bytes).toEqual(firstAudio.bytes);
  const finalVisual=await h.run(["-i",exported.path,"-vf","select=eq(n\\,150),scale=1:1","-frames:v","1","-pix_fmt","rgb24","-f","rawvideo"],"rgb");expect(finalVisual.bytes).toHaveLength(3);expect(finalVisual.bytes[1]).toBeGreaterThan(finalVisual.bytes[0]!);expect(finalVisual.bytes[1]).toBeGreaterThan(finalVisual.bytes[2]!);
  const state=(await entry.sessions.get(id))!;await evidence.record({event:"mixed_current_work",document:state.document,preview,exported,audio_pcm_digest:createHash("sha256").update(firstAudio.bytes).digest("hex"),provider_calls:{transcription:visionCalls,vision:imageCalls,generation:0}});
  const operation=state.operations.find(op=>op.capability==="asset.analysis")!,admission=(await entry.admissions.get(operation.id))!,saved=await entry.completedAnalysis(admission);
  expect(saved?.text).toBe(sentence);expect(visionCalls).toBe(1);
  if(!saved)throw Error("Missing original speech proof");const forgedRef=await resources.putJson(admission.task_id,{...saved,coverage:{kind:"untimed-audio",complete:false}},signal);await expect(verifyCreationAnalysis({entry:()=>entry,resources},admission,{schema_version:2,task_id:admission.task_id,input_digest:saved.input_digest,result_ref:forgedRef},signal)).rejects.toThrow("analysis_observation_changed");
  }finally{await Promise.allSettled(completions);await Promise.allSettled(nativePending);await Promise.all(workerRecords);observed.mockRestore();}
 },{deadline_ms:2700000});
},2760000);

it("preflights exact mixed authoring and human-control request shapes",()=>{
 const id=`task_session_${"a".repeat(26)}`;
 taskSessionCreationBudgetExpandRequestSchema.parse({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"e".repeat(26)}`,expected_revision:0,expected_allowance_version:0,max_calls:mixedSourceExpandedCallLimit,cost_policy:{kind:"unknown_allowed"}});
 const current=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"work",revision:0,brief:{title:"",objective:"",language:"en",output:{schema_version:1,width:160,height:90,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}},resource_bindings:[],artifacts:[],shots:[],timeline:{clips:[]},audio_tracks:[]});
 const refs=new Map<string,ArtifactRef>(["text.png","motion.mp4","blue.png","speech.wav","music.wav"].map((name,i)=>[name,artifactRefSchema.parse({schema_version:1,id:`art_${String(i).repeat(26)}`,task_id:"task_mixed",kind:i===1?"video":i>2?"audio":"image",digest:"a".repeat(64)})]));
 const decision=parseCreationDecision(authoredDecision(current,refs,controlledObservation(refs.get("blue.png")!,"blue")));expect(decision.type).toBe("revise_document");
 createCreationComposeCommand().inputSchema.parse({purpose:"preview"});createCreationComposeCommand().inputSchema.parse({purpose:"export"});
});

it("requires content observation before the controlled creator selects an initial local candidate",()=>{
 const current=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"work",revision:0,brief:{title:"",objective:"",language:"en",output:{schema_version:1,width:160,height:90,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}},resource_bindings:[],artifacts:[],shots:[],timeline:{clips:[]},audio_tracks:[]});
 const refs=new Map<string,ArtifactRef>(["text.png","motion.mp4","blue.png","speech.wav","music.wav"].map((name,i)=>[name,artifactRefSchema.parse({schema_version:1,id:`art_${String(i).repeat(26)}`,task_id:"task_mixed",kind:i===1?"video":i>2?"audio":"image",digest:"a".repeat(64)})]));
 expect(()=>authoredDecision(current,refs)).toThrow("candidate_content_unobserved");
});

function controlledObservation(ref:ArtifactRef,color:string):Map<string,CandidateObservation>{const target=resourceRefSchema.parse({schema_version:1,id:`res_${"b".repeat(26)}`,task_id:"task_analysis",digest:ref.digest});return new Map([[ref.digest,{mode:"vision",basis:"model-derived",confidence:"unknown",description:`Solid ${color} image`,task_id:"task_analysis",result_ref:target,source:{source:{kind:"workspace-adoption",artifact:ref},target}}]]);}
it("gates replacement on matching observed content and exact artifact identity",()=>{
 const ref=artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_mixed",kind:"image",digest:"a".repeat(64)});
 expect(()=>observedCandidate(ref,new Map(),"green")).toThrow("unobserved");
 expect(()=>observedCandidate(ref,controlledObservation(ref,"blue"),"green")).toThrow("not_requested");
 expect(()=>observedCandidate({...ref,id:`art_${"b".repeat(26)}`} as ArtifactRef,controlledObservation(ref,"green"),"green")).toThrow("unobserved");
 expect(observedCandidate(ref,controlledObservation(ref,"green"),"green").description).toBe("Solid green image");
});
