import {pipelineRequestSchema,type PipelineRequestV1,type CreationDocumentV2} from "@onepix/domain";
import {requireVideoCreationDocument} from "@onepix/domain";
import { creationCompositionOutputSchema } from "@onepix/pipelines/creation-composition";
import { createHash } from "node:crypto";
import { mkdtemp,rm,readFile,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach,expect,it } from "vitest";
import { canonicalCreationValue,CreationSessionService,CreationOperationService } from "@onepix/application";
import { creationAdmissionSchema, creationAdmissionIdentity, creationAdmissionAuthorization } from "@onepix/agent-contracts";
import { FileCreationAdmissionStore,FileCreationSessionStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore } from "@onepix/persistence";
import { DesktopCreationTaskInitializer } from "../../src/utility/task-session/creation-task-initializer.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
const roots:string[]=[],hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),clock={now:()=>new Date("2026-09-08T00:00:00.000Z")};
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(document:CreationDocumentV2=creationFixture(),dispatch=true,intentGrant=false,producer?:PipelineRequestV1){
 const root=await mkdtemp(join(tmpdir(),"onepix-original-initialization-"));roots.push(root);const tasksRoot=join(root,"tasks"),owners=join(root,"owners"),task_id=`task_${"a".repeat(26)}`,task_session_id=`task_session_${"s".repeat(26)}`,operation_id=`direct_${hash(task_id).slice(0,40)}`;
 const request=producer??{schema_version:1 as const,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,intent:{execution_id:"execution1",owner:{kind:"creation",admission_id:"composition1"}},expected_owner_digest:"a".repeat(64)}};
 const input={operation_id,task_id,task_session_id,scope:"project" as const,project_id:`project_${"p".repeat(26)}`,input_revision:document.revision,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known" as const,microunits:0}};
 const source=intentGrant?{kind:"stage" as const,continuation_id:"original_continuation",action_event_id:"original_action",action_digest:"a".repeat(64),decision_event_id:"original_decision",decision_digest:"b".repeat(64),command_input_digest:hash(request.input),model_digest:"c".repeat(64),execution_policy:{schema_version:1,mode:"interactive"},authorization:{kind:"intent",operation_id:"new_explicit_grant",identity_digest:"d".repeat(64),approved_plan_revision:null}}:{kind:"direct" as const};
 const admission=creationAdmissionSchema.parse({...input,schema_version:2,source,input_digest:hash(request),identity_digest:hash({kind:"direct",...input}),admitted_at:clock.now().toISOString(),intent_journal_revision:null});
 if(intentGrant)admission.identity_digest=hash(creationAdmissionIdentity(admission));
 await new FileCreationAdmissionStore(owners).save(admission);const sessions=new FileCreationSessionStore(owners);await new CreationSessionService({store:sessions,clock}).create({task_session_id,scope:"project",project_id:`project_${"p".repeat(26)}`,document,resource_catalog_revision:0,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:document.revision}});
 const operations=new CreationOperationService({store:sessions,clock,authorization:{resolve:async()=>({scope:"project",project_id:`project_${"p".repeat(26)}`,capabilities:[request.pipeline_id],...creationAdmissionAuthorization(admission)})},port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("no provider");},lookup:async()=>undefined}});
 await operations.prepare({task_session_id,expected_revision:0,operation_id,stage:"brief",document_revision:document.revision,input_revision:document.revision,input_digest:admission.input_digest,capability:request.pipeline_id,...(intentGrant?{admission_digest:admission.identity_digest}:{}),resource_versions:document.resource_bindings,estimated_cost:{kind:"known",microunits:0}});if(dispatch)await operations.markDispatched({task_session_id,operation_id,expected_revision:1});
 await new FsTaskWorkspaceStore(tasksRoot).create({schema_version:1,task_id,project_id:`project_${"p".repeat(26)}`,display_title:"Original project composition",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
 const run={schema_version:1 as const,origin:{kind:"creation" as const,operation_id,task_session_id},task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,provider_invocation_scope:"direct" as const,status:"running" as const,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()},tasks=new FsTaskStore(tasksRoot);await tasks.saveRun(run);
 return{root:owners,tasksRoot,tasks,run,request,admission,sessions,operations,create:()=>new DesktopCreationTaskInitializer({root:owners,tasksRoot})};
}
it("recovers original request after saveRun, initializes once and preserves finalized metadata bytes",async()=>{
 const f=await fixture(),resources=new TaskResourceStore(f.tasksRoot);await expect(resources.putJson(f.run.task_id,{hello:"world"})).rejects.toThrow();
 expect(await f.create().prepare({run:f.run})).toEqual(f.request);await resources.putJson(f.run.task_id,{hello:"world"});
 const original=await f.tasks.loadMetadata(f.run.task_id);expect(original).toMatchObject({created_at:f.run.created_at,input:f.request.input,status:"running"});
 await f.tasks.saveMetadata(f.run.task_id,{...original!,status:"completed",result:{original:"verified receipt"},config:{retained:true},completed_at:"2026-09-08T00:01:00Z"});
 const path=join(f.tasksRoot,f.run.task_id,"metadata.json"),before=await readFile(path);await f.create().prepare({run:f.run,request:f.request});expect(await readFile(path)).toEqual(before);
 await expect(f.create().prepare({run:f.run,request:{...f.request,input:{forged:true}}})).rejects.toThrow();
});
it("classifies absent checkpoint from original live owner and rejects corrupted checkpoint or cancelled operation",async()=>{
 const f=await fixture();await f.create().prepare({run:f.run});const signal=new AbortController().signal;
 expect(await f.create().recover(f.run,f.request,signal)).toEqual({mode:"run",input:f.request.input});
 await writeFile(join(f.tasksRoot,f.run.task_id,"checkpoint.json"),"{");await expect(f.create().recover(f.run,f.request,signal)).rejects.toThrow();
 await f.operations.cancel({task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id,expected_revision:2});await expect(f.create().prepare({run:f.run})).rejects.toThrow();
});

it("restricts a finalized replay to the verified checkpoint even if the checkpoint disappears", async () => {
  const f = await fixture(), signal = new AbortController().signal;
  const { FsCheckpointStore } = await import("@onepix/persistence");
  const { pipelineCheckpointSchema } = await import("@onepix/domain");
  const { createCreationCompositionLocalFactory } = await import("../../src/utility/composition/pipeline.js");
  const checkpoint = pipelineCheckpointSchema.parse({ schema_version: 1, completed_stage: "finalize", next_stage: null,
    task_id: f.run.task_id, pipeline_id: f.request.pipeline_id, pipeline_version: f.request.pipeline_version,
    request_sha256: f.admission.input_digest, original_request: f.request, context: { output: { original: "verified" } }, external_task_refs: {}, updated_at: clock.now().toISOString() });
  const store = new FsCheckpointStore(f.tasksRoot);
  await f.create().prepare({ run: f.run });
  const metadata = (await f.tasks.loadMetadata(f.run.task_id))!;
  await f.tasks.saveMetadata(f.run.task_id, { ...metadata, status: "completed", completed_at: clock.now().toISOString(), result: checkpoint.context.output! });
  await store.save(checkpoint);
  const factory = createCreationCompositionLocalFactory({ initializer: f.create(), port: () => { throw Error("Accessed original production port"); } });
  const local = factory.create("creation.compose", "1.0.0")!;
  const { composition } = local.services as import("@onepix/pipelines/creation-composition").CreationCompositionPipelineServices;
  const request = { task_id: f.run.task_id, input: (await import("@onepix/pipelines/creation-composition")).creationCompositionInputSchema.parse(f.request.input) };
  await factory.replayFinalized(checkpoint, async () => {
    expect(await local.recover!(f.run, f.request, signal)).toEqual({ mode: "resume", input: f.request.input });
    for (const run of [() => composition.admit(request, signal), () => composition.reconcile(request, signal)]) {
      expect(run).toThrow("Finalized composition cannot restart production");
    }
    await store.remove(f.run.task_id);
    await expect(local.recover!(f.run, f.request, signal)).rejects.toThrow("Original finalized checkpoint changed");
  });
});

it.each(["saved-run","initialized-metadata","video-acknowledgement","finalized-metadata"] as const)("recovers %s with original owner/files/common captures through the one production local factory",async window=>{
 const {harness,imagePlan,imageBytes,digest}=await import("../../../../packages/media/test/composition-fixture.js");
 const {artifactRefSchema}=await import("@onepix/domain");
 const {FsArtifactStore,FsEventStore,FsCheckpointStore,FileCompositionExecutionStore}=await import("@onepix/persistence");
 const {DefaultTaskCoordinator}=await import("@onepix/application");
 const {PipelineRunner}=await import("../../../../packages/pipelines/src/runner.js");
 const {UtilityPipelineExecutionAdapter}=await import("../../src/utility/runtime.js");
 const {createCreationCompositionLocalFactory}=await import("../../src/utility/composition/pipeline.js");
 const {CompositionExecutionService}=await import("../../src/utility/media/composition-execution-service.js");
 const h=await harness();roots.push(h.root);const png=imageBytes([15,70,200]),plan=imagePlan([png]),task_id=`task_${"a".repeat(26)}`;
 const selected=artifactRefSchema.parse({...plan.sources[0]!.artifact,task_id});plan.sources[0]!.artifact=selected;plan.document.artifacts[0]!.content=selected;
 const f=await fixture(plan.document),resources=new TaskResourceStore(f.tasksRoot),artifacts=new FsArtifactStore(f.tasksRoot,clock),checkpoints=new FsCheckpointStore(f.tasksRoot),events=new FsEventStore(f.tasksRoot);
 const record=await artifacts.put({bytes:png,kind:"image",path:"original/selected.png",task_id});let videoWrites=0,thumbnailWrites=0,interruptVideo=window==="video-acknowledgement",interruptFinal=window==="finalized-metadata",runnerCount=0;
 const common=new CompositionExecutionService({store:new FileCompositionExecutionStore(f.root),resources,artifacts:{get:artifacts.get.bind(artifacts),list:artifacts.list.bind(artifacts),put:async input=>{const result=await artifacts.put(input);if(input.kind==="video"){videoWrites++;if(interruptVideo){interruptVideo=false;throw Error("actual committed video acknowledgement interrupted");}}else thumbnailWrites++;return result;}},runtime:h.runtime,utilityRoot:h.root,authority:{resolve:async(intent,signal)=>{
  const run=await f.tasks.loadRun(task_id);if(!run)throw Error("original run missing");const original=await f.create().original(run);
  if(intent.execution_id!=="execution1"||intent.owner.admission_id!=="composition1")throw Error("original intent mismatch");
  return{owner:{kind:"creation",id:"composition1",digest:hash(original.admission)},task_id,scope:original.scope,document:requireVideoCreationDocument(original.admission.document),document_digest:hash(original.admission.document),work_ref:await resources.putJson(task_id,original.admission.document,signal),variant:{id:"authored",revision:0,purpose:"export",policy_version:"fixture-v1"},sources:plan.sources,source_receipts:[await resources.putJson(task_id,{schema_version:1,record,expectation:plan.sources[0]!.evidence},signal)],scenes:plan.job.scenes,scene_receipts:[],styles:[],output:{...plan.output,task_id},thumbnail:{output:{...plan.output,task_id,id:`art_${"t".repeat(26)}`,kind:"image"},frame:15,width:90,height:160,fit:"contain"},budget:{schema_version:1,id:"original-child1",parent:{id:original.admission.operation_id,digest:hash(original.admission)},policy_version:"fixture-v1",composition:{max_attempts:1,max_input_bytes:256*1024*1024,max_output_bytes:512*1024*1024,max_duration_ms:120000},thumbnail:{max_attempts:1,max_input_bytes:512*1024*1024,max_output_bytes:24*1024*1024,max_duration_ms:30000}},resolveBytes:async(ref,active)=>{active.throwIfAborted();if(ref.id!==selected.id||ref.digest!==digest(png))throw Error("ungranted fixture bytes");return artifacts.get(task_id,record.path);}};
 }}});
 const port:import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort={
  admit:async(request,signal)=>{signal.throwIfAborted();const run=await f.tasks.loadRun(task_id);if(!run)throw Error("run");const original=await f.create().original(run);expect(request.input).toEqual(original.request.input);},
  reconcile:async(request,signal)=>{const result=await common.reconcile(request.input.intent,signal);return result.status==="pending"?{status:"pending",stage:result.stage,reason:result.reason}:{status:"ready",receipt_ref:result.receipt_ref};},
  finalize:async(request,signal)=>{const result=await common.verify(request.input.intent,request.receipt_ref,signal),run=await f.tasks.loadRun(task_id);if(!run)throw Error("run");const original=await f.create().original(run),output=creationCompositionOutputSchema.parse({schema_version:1 as const,task_id,pipeline:{id:"creation.compose" as const,version:"1.0.0" as const},final_video:result.video.artifact,thumbnail:result.thumbnail.artifact,receipt_ref:result.receipt_ref,work:{id:result.binding.document.id,revision:result.binding.document.revision,digest:result.binding.document_digest},variant:result.binding.variant,probe:result.video.probe,evidence:result.video.evidence});await f.create().metadata.finalize({...original,result:output,completed_at:clock.now().toISOString()});return output;}
 };
 const create=()=>{
  const initializer=f.create(),localTasks=createCreationCompositionLocalFactory({initializer,port:()=>port});
  const execution=new UtilityPipelineExecutionAdapter({clock,taskRuns:f.tasks,registry:{get:()=>undefined},services:{},localTasks,providerTasks:new Proxy({} as NonNullable<ConstructorParameters<typeof UtilityPipelineExecutionAdapter>[0]["providerTasks"]>,{get(){throw Error("local touched provider lease/snapshot/binding");}}),createRunner:observer=>{runnerCount++;const runner=new PipelineRunner({checkpointStore:checkpoints,clock,requestHasher:{hash:async request=>hash(request)},pipelineEventSink:{emit:async event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:async event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:async()=>{throw Error("no retry");}}});return{run:async request=>runner.run(request as Parameters<InstanceType<typeof PipelineRunner>["run"]>[0]),resume:async request=>runner.resume(request as Parameters<InstanceType<typeof PipelineRunner>["resume"]>[0])};}});
  return new DefaultTaskCoordinator({clock,taskStore:f.tasks,initialization:initializer,eventJournal:events,publisher:{publish:async()=>{}},execution,completion:{complete:async()=>{if(interruptFinal){interruptFinal=false;throw Error("after actual finalize before coordinator terminal");}}}});
 };
 if(window==="initialized-metadata")await f.create().prepare({run:f.run});
 await f.tasks.markUnfinishedInterrupted(clock.now().toISOString());await create().resume(task_id);
 let finalizedBytes:Buffer|undefined;
 if(window==="video-acknowledgement"||window==="finalized-metadata"){
  expect((await f.tasks.loadRun(task_id))?.status).toBe("failed");
  if(window==="finalized-metadata"){expect(await checkpoints.load(task_id)).toBeUndefined();finalizedBytes=await readFile(join(f.tasksRoot,task_id,"metadata.json"));}
  await create().resume(task_id);
 }
 expect((await f.tasks.loadRun(task_id))?.status).toBe("completed");expect((await f.tasks.loadRun(task_id))?.created_at).toBe(f.run.created_at);expect(videoWrites).toBe(1);expect(thumbnailWrites).toBe(1);expect(runnerCount).toBe(window==="saved-run"||window==="initialized-metadata"?1:2);
 if(finalizedBytes)expect(await readFile(join(f.tasksRoot,task_id,"metadata.json"))).toEqual(finalizedBytes);
 await expect(create().resume(task_id)).rejects.toMatchObject({code:"INPUT_INVALID"});
},45000);
it("explicit local entry resume reaches the original coordinator while failed TaskRun stays visible until recovery",async()=>{
 const f=await fixture();const {DesktopCreationEntry}=await import("../../src/utility/task-session/creation-entry.js"),{FileTaskSessionStore}=await import("@onepix/persistence");
 const failed={...f.run,status:"failed" as const,error:{code:"WORKFLOW_FAILED" as const,message:"Original captured publication interrupted",retryable:false}};await f.tasks.saveRun(failed);let resumes=0;
 const entry=new DesktopCreationEntry({root:f.root,clock,metadata:new FileTaskSessionStore(f.root),workspaces:new FsTaskWorkspaceStore(f.tasksRoot),tasks:f.tasks,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>{throw Error("local provider pin");}},savedSnapshots:{loadForTask:async()=>{throw Error("local provider snapshot");}},kernel:{startWithAcceptance:()=>{throw Error("resume must not start a new TaskRun");},resume:async task=>{expect(task).toBe(f.run.task_id);resumes++;},cancel:async()=>{}}});
 expect(await entry.lookup(f.admission)).toMatchObject({status:"unknown"});expect(await f.tasks.loadRun(f.run.task_id)).toEqual(failed);
 await entry.resume(f.run.task_id,f.admission.task_session_id);expect(resumes).toBe(1);expect((await f.sessions.get(f.admission.task_session_id))?.operations[0]?.status).toBe("unknown");
 await f.tasks.saveRun({...f.run,status:"completed"});await expect(entry.resume(f.run.task_id)).rejects.toThrow(/not_resumable/);expect(resumes).toBe(1);
 await f.tasks.saveRun(failed);const state=await f.sessions.get(f.admission.task_session_id);await f.operations.cancel({task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id,expected_revision:state!.revision});await expect(entry.resume(f.run.task_id)).rejects.toThrow(/not_resumable/);expect(resumes).toBe(1);
});

it("reads only completed original owners without weakening active initialization",async()=>{
 const f=await fixture(),done={...f.run,status:"completed" as const};await f.tasks.saveRun(done);
 await expect(f.create().original(done)).rejects.toThrow();
 expect((await f.create().completedOriginal(done)).admission).toEqual(f.admission);
 await expect(f.create().completedOriginal(f.run)).rejects.toThrow();
 await f.operations.cancel({task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id,expected_revision:2});
 await expect(f.create().completedOriginal(done)).rejects.toThrow();
});

it.each(["prepared","failed"] as const)("completed owner rejects %s operations despite a completed run",async status=>{
 const f=await fixture(undefined,status!=="prepared"),done={...f.run,status:"completed" as const};await f.tasks.saveRun(done);
 if(status==="failed")await f.operations.recordOutcome({task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id,expected_revision:2,outcome:{status:"failed"}});
 await expect(f.create().completedOriginal(done)).rejects.toThrow();
});

it.each(["standard", "asset-based", "image-to-video", "action-transfer"] as const)("initializes %s from the actual standalone request and rejects unknown recovery or mismatched metadata", async pipeline => {
 const {createStandardInput,createAssetBasedInput,createImageToVideoInput,createActionTransferInput}=await import("@onepix/application");
 const {templateBundleRefSchema,pipelineRequestSchema,pipelineCheckpointSchema}=await import("@onepix/domain");
 const {FsCheckpointStore}=await import("@onepix/persistence");
 const root=await mkdtemp(join(tmpdir(),"full-pipeline-initialize-"));roots.push(root);const tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),task_id=`task_${"n".repeat(26)}`;
 const selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"fixture"},bundle=templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)});
 const image={schema_version:1 as const,task_id,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)};
 const input=pipeline==="image-to-video"?createImageToVideoInput({schema_version:2,images:[image],prompt:"Original motion",selection}):pipeline==="action-transfer"?createActionTransferInput({schema_version:2,character_image:image,reference_video:{...image,id:`res_${"b".repeat(26)}`,digest:"c".repeat(64)},prompt:"Original motion",selection}):pipeline==="standard"?createStandardInput({schema_version:2,mode:"fixed",text:"Original",text_selection:selection,visual:{mode:"none"},authoring:{schema_version:1,narration:false,visual_kind:"graphic"}},{defaultTemplate:bundle}):createAssetBasedInput({schema_version:2,intent:"Original",assets:[{kind:"image",display_name:"source.png",resource:{schema_version:1,task_id,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)}}],analysis_selection:selection,text_selection:selection,authoring:{schema_version:1,narration:false,visual_kind:"image"}},{defaultTemplate:bundle});
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:pipeline,pipeline_version:"1.0.0",input}),run={schema_version:1 as const,task_id,pipeline_id:pipeline,pipeline_version:"1.0.0",origin:{kind:"standalone" as const},provider_invocation_scope:"direct" as const,status:"running" as const,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};
 await workspaces.create({schema_version:1,task_id,display_title:"Original",output_policy:"global",created_at:run.created_at,updated_at:run.created_at});await tasks.saveRun(run);
 const owner=new DesktopCreationTaskInitializer({root,tasksRoot}),resources=new TaskResourceStore(tasksRoot);
 await expect(resources.putJson(task_id,{before:true})).rejects.toThrow();
 expect(await owner.prepare({run,request})).toEqual(request);
 expect(await tasks.loadMetadata(task_id)).toMatchObject({input:request.input,created_at:run.created_at});
 await resources.putJson(task_id,{after:true});
 const path=join(tasksRoot,task_id,"metadata.json"),bytes=await readFile(path);await owner.prepare({run,request});expect(await readFile(path)).toEqual(bytes);
 await expect(owner.prepare({run})).rejects.toThrow("Original full-pipeline request is unavailable");
 await checkpoints.save(pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:pipeline,pipeline_version:"1.0.0",original_request:request,request_sha256:hash(request),completed_stage:null,next_stage:"setup_environment",context:{input},external_task_refs:{},updated_at:run.created_at}));
 expect(await owner.prepare({run})).toEqual(request);
 await tasks.saveMetadata(task_id,{task_id,created_at:run.created_at,status:"running",input:{changed:true}});
 await expect(owner.prepare({run,request})).rejects.toThrow();expect((await tasks.loadMetadata(task_id))?.input).toEqual({changed:true});
});

it("initializes only the new explicit grant after an older cancellation, without clearing that cancellation",async()=>{
 const {FileCreationJournalStore}=await import("@onepix/persistence");
 const f=await fixture(undefined,true,true),journal=new FileCreationJournalStore(f.root);
 const append=async(text:string)=>{const head=await journal.readHead(f.admission.task_session_id);await journal.append({schema_version:2,task_session_id:f.admission.task_session_id,event_id:`control_${head?.event_count??0}`,sequence:head?.event_count??0,timestamp:clock.now().toISOString(),stage:"brief",document_revision:f.admission.document.revision,payload:{type:"control.notice",text}},head?.revision??null);};
 await append("The user cancelled future progression.");
 await expect(f.create().original(f.run)).rejects.toThrow();
 await append(`Creation intent grant: new_explicit_grant ${"d".repeat(64)}`);
 expect((await f.create().original(f.run)).admission).toEqual(f.admission);
 expect((await journal.readHead(f.admission.task_session_id))?.event_count).toBe(2);
 await append("The user cancelled future progression.");
 await expect(f.create().original(f.run)).rejects.toThrow();
});
it.each(["asset-preparation","short-drama"] as const)("initializes the exact original %s owner before task resource writes and rejects cancelled reentry",async pipeline=>{
 const {assetHostFixture}=await import("./asset-preparation-host-fixture.js"),{productionAuthoringFixture}=await import("../../../../packages/application/test/production-authoring-fixture.js"),asset=await assetHostFixture(),document=pipeline==="asset-preparation"?asset.f.admission.document:creationFixture(),input=pipeline==="asset-preparation"?asset.input:productionAuthoringFixture();input.work={id:document.id,revision:document.revision,digest:hash(document)};
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:pipeline,pipeline_version:"1.0.0",input}),f=await fixture(document,true,false,request),resources=new TaskResourceStore(f.tasksRoot);
 await expect(resources.putJson(f.run.task_id,{original:true})).rejects.toThrow();expect(await f.create().prepare({run:f.run,request})).toEqual(request);expect(await f.tasks.loadMetadata(f.run.task_id)).toMatchObject({input:request.input,created_at:f.run.created_at});await expect(resources.putJson(f.run.task_id,{original:true})).resolves.toBeDefined();await f.operations.cancel({task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id,expected_revision:2});await expect(f.create().prepare({run:f.run,request})).rejects.toThrow();
});

it.each(["image-to-video", "action-transfer"] as const)("initializes the exact admitted %s input and rejects cancelled reentry", async pipeline => {
  const { createImageToVideoInput, createActionTransferInput } = await import("@onepix/application");
  const task_id = `task_${"a".repeat(26)}`;
  const image = { schema_version: 1 as const, task_id, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) };
  const selection = { provider_id: "fixture", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "fixture" };
  const input = pipeline === "image-to-video"
    ? createImageToVideoInput({ schema_version: 2, images: [image], prompt: "Original motion", selection })
    : createActionTransferInput({ schema_version: 2, character_image: image,
      reference_video: { ...image, id: `res_${"b".repeat(26)}`, digest: "c".repeat(64) }, prompt: "Original motion", selection });
  const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: pipeline, pipeline_version: "1.0.0", input });
  const f = await fixture(creationFixture(), true, false, request);
  expect(await f.create().prepare({ run: f.run, request })).toEqual(request);
  expect(await f.tasks.loadMetadata(task_id)).toMatchObject({ input: request.input, created_at: f.run.created_at });
  const state = (await f.sessions.get(f.admission.task_session_id))!;
  await f.operations.cancel({ task_session_id: f.admission.task_session_id, operation_id: f.admission.operation_id, expected_revision: state.revision });
  await expect(f.create().prepare({ run: f.run, request })).rejects.toThrow();
});

it("initializes the admitted audio transcription task before provider accounting", async () => {
  const { audioTranscriptionInputSchema } = await import("@onepix/application");
  const taskId = `task_${"a".repeat(26)}`;
  const input = audioTranscriptionInputSchema.parse({
    schema_version: 1,
    audio: { schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) },
    language_hints: ["zh"],
    selection: { provider_id: "aliyun-token-plan", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "qwen-audio-3.0-asr-flash" },
  });
  const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "audio-transcription", pipeline_version: "1.0.0", input });
  const f = await fixture(creationFixture(), true, false, request);
  expect(await f.tasks.loadMetadata(taskId)).toBeUndefined();
  expect(await f.create().prepare({ run: f.run, request })).toEqual(request);
  expect(await f.tasks.loadMetadata(taskId)).toMatchObject({ task_id: taskId, status: "running", input, created_at: f.run.created_at });
  const changedRequest = pipelineRequestSchema.parse({ ...request, input: { ...input, language_hints: ["en"] } });
  await expect(f.create().prepare({ run: f.run, request: changedRequest })).rejects.toThrow("request differs");
});

it("preserves the admitted run clock when retrying after audio transcription finalization", async () => {
  const { audioTranscriptionInputSchema } = await import("@onepix/application");
  const { createProviderConfigSnapshot } = await import("@onepix/provider-adapters");
  const { FsCheckpointStore } = await import("@onepix/persistence");
  const { createUtilityAudioTranscriptionTaskServiceFactory } = await import("../../src/utility/transcription/services.js");
  const taskId = `task_${"a".repeat(26)}`;
  const input = audioTranscriptionInputSchema.parse({
    schema_version: 1,
    audio: { schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) },
    language_hints: ["zh"],
    selection: { provider_id: "aliyun-token-plan", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "qwen-audio-3.0-asr-flash" },
  });
  const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "audio-transcription", pipeline_version: "1.0.0", input });
  const f = await fixture(creationFixture(), true, false, request);
  await f.create().prepare({ run: f.run, request });

  const snapshot = createProviderConfigSnapshot({ agent_defaults: {}, defaults: {}, profiles: [], revision: 1, schema_version: 6 });
  const lease = { snapshot, snapshot_id: snapshot.snapshot_id } as import("@onepix/model-ports").ProviderRegistryLease;
  const completedAt = "2026-09-08T00:01:00.000Z";
  const dependencies = {
    taskRuns: f.tasks,
    standardTaskServices: {
      create: () => ({
        lease, snapshot,
        services: {
          clock: { now: () => new Date(completedAt) },
          persistence: { saveMetadata: f.tasks.saveMetadata.bind(f.tasks) },
        },
      }) as never,
    },
  };
  const task = createUtilityAudioTranscriptionTaskServiceFactory(dependencies).create(lease);
  const runtime = {
    taskId, emitProgress: async () => {}, externalTaskRef: () => undefined,
    registerExternalTaskRef: async () => {},
  };
  const initial = await task.definition.createContext(input, runtime);
  const beforeFinalize = task.definition.contextSchema.parse({
    ...initial,
    progress: { completed_work: 90, total_work: 100 },
    resolved_capability: { selection: input.selection },
    result: { transcript: "转写结果。" },
  });
  const final = await task.definition.steps.find(step => step.id === "finalize")!.execute(
    beforeFinalize, task.services, new AbortController().signal, runtime,
  );

  await new FsCheckpointStore(f.tasksRoot).save({
    schema_version: 1, task_id: taskId, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version,
    completed_stage: "finalize", next_stage: null, request_sha256: f.admission.input_digest, original_request: request,
    context: final, external_task_refs: {}, updated_at: completedAt,
  });
  const resumedRun = { ...f.run, updated_at: completedAt };
  await f.tasks.saveRun(resumedRun);
  await expect(f.create().prepare({ run: resumedRun })).resolves.toEqual(request);
  expect(await f.tasks.loadMetadata(taskId)).toMatchObject({
    created_at: f.run.created_at, completed_at: completedAt,
    status: "completed", result: { transcript: "转写结果。" },
  });
});
