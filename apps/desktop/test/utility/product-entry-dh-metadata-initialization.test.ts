import {createHash, randomUUID} from "node:crypto";
import {mkdir, open, readFile, readdir, stat, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {PNG} from "pngjs";
import {expect, it} from "vitest";
import {canonicalCreationValue, DefaultTaskCoordinator, digitalHumanInputSchema, type CapabilitySelection, type PipelineExecutionObserver} from "@onepix/application";
import {providerConfigSnapshotSchema, type ProviderRegistryLease} from "@onepix/model-ports";
import {pipelineCheckpointSchema, pipelineRequestSchema, taskRunSchema} from "@onepix/domain";
import {FileTaskSessionStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsEventStore, FsProviderSnapshotStore, TaskResourceStore} from "@onepix/persistence";
import {PipelineRunner} from "../../../../packages/pipelines/src/runner.js";
import {parseDigitalHumanSetupContext} from "../../../../packages/pipelines/src/digital-human/steps/state.js";
import {digitalHumanProductScriptPrompt} from "../../../../packages/pipelines/src/digital-human/prompts.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {DesktopCreationTaskInitializer} from "../../src/utility/task-session/creation-task-initializer.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {createUtilityDigitalHumanTaskServiceFactory} from "../../src/utility/digital-human/services.js";
import {UtilityPipelineExecutionAdapter} from "../../src/utility/runtime.js";
import {StandardArtifactManifestRegistry} from "../../src/utility/standard/media-service.js";
import {createDashScopeBindings} from "@onepix/provider-adapters";

const fixture=JSON.parse(await readFile(resolve("tests/fixtures/product-entry/dh-script02-metadata-input.json"),"utf8")) as {original_root:string;original_home:string;request:{request:{task_id:string;task_session_id:string;input:unknown}};sources:{path:string;mode:number;bytes:number;sha256:string;text:string}[]};
const sha=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
const hash=(value:unknown)=>sha(canonicalCreationValue(value));
const saved=(suffix:string)=>JSON.parse(fixture.sources.find(row=>row.path.endsWith(suffix))!.text);
const snapshot=providerConfigSnapshotSchema.parse(saved("provider-snapshot.json"));
const clock={now:()=>new Date("2026-10-07T09:10:00Z")};
const counters=()=>({providerBoundary:0,http:0,generation:0,materialization:0,render:0});
type Counts=ReturnType<typeof counters>;
const denied=():never=>{throw Error("forbidden_downstream_effect");};
async function inventory(root:string):Promise<unknown[]>{const rows:unknown[]=[];for(const item of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const path=join(root,item.name);if(item.isDirectory())rows.push([item.name,await inventory(path)]);else if(item.isFile()){const bytes=await readFile(path);rows.push([item.name,bytes.length,(await stat(path)).mode&511,sha(bytes)]);}}return rows;}
async function scratch(copy=false){const root=resolve("test-results/native-evidence",`dh-metadata-boundary-${randomUUID()}`);await mkdir(root,{recursive:true});if(copy)for(const row of fixture.sources){expect(sha(row.text)).toBe(row.sha256);expect(Buffer.byteLength(row.text)).toBe(row.bytes);const path=join(root,row.path);await mkdir(dirname(path),{recursive:true});await writeFile(path,row.text,{mode:row.mode});}return{root,agentRoot:join(root,"data/agent"),tasksRoot:join(root,"data/tasks")};}
function factory(entry:()=>DesktopCreationEntry,resources:TaskResourceStore,counts:Counts,errors:string[]){
 const accounting=createCreationProviderAccounting({entry,resources});
 const calls:string[]=[],requests:unknown[]=[],profile=snapshot.profiles.find(value=>value.provider_id==="dashscope");if(!profile)throw Error("Missing exact snapshot video profile");
 const bindings=createDashScopeBindings(profile);
 const lease={snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:[],workflow_catalog:[],retain(){return this;},release(){},videoInputRoles(selection:CapabilitySelection){
  calls.push("video.roles");const binding=bindings.find(value=>value.profile_id===selection.profile_id&&value.protocol.model_id===selection.model_id&&value.protocol.capability==="video");
  if(selection.provider_id!==profile.provider_id||selection.workflow_id!==undefined||!binding)throw Error("Video selection differs from the exact snapshot catalog");
  return binding.protocol.input_roles;
 },resolveText:()=>{calls.push("text.resolve");return{generate:async(request:unknown,signal:AbortSignal)=>{
  requests.push(structuredClone(request));calls.push("provider.accounting");
  try{return await accounting.run({capability:"text",request,snapshot},signal,async()=>{calls.push("provider.dispatch");counts.providerBoundary++;throw Error("controlled_provider_boundary");});}catch(error){errors.push(error instanceof Error?error.message:String(error));throw error;}
 }}}} as unknown as ProviderRegistryLease;
 const standardTaskServices={create:(current:ProviderRegistryLease)=>({lease:current,snapshot:current.snapshot,definition:{},services:{clock,workspace:{prepare:async(taskId:string)=>{calls.push("workspace.prepare");expect(await entry().dependencies.tasks.loadMetadata(taskId)).toMatchObject({task_id:taskId,created_at:clock.now().toISOString()});return `workspaces/${taskId}`;}},persistence:{saveMetadata:denied},assets:{},media:{probe:denied}}} as never)};
 const digitalHuman=createUtilityDigitalHumanTaskServiceFactory({artifactManifest:new StandardArtifactManifestRegistry(),artifactStore:{get:denied,list:denied,put:denied},generationMedia:{resolve:denied},ids:{nextCorrelationId:()=>`correlation_${"a".repeat(26)}`},imageNormalizer:{normalize:denied},media:{probe:denied},standardTaskServices});
 return{lease,standardTaskServices,digitalHuman,calls,requests};
}
function actualEntry(root:Awaited<ReturnType<typeof scratch>>,kernel:ConstructorParameters<typeof DesktopCreationEntry>[0]["kernel"],snapshots:ConstructorParameters<typeof DesktopCreationEntry>[0]["snapshots"]){return new DesktopCreationEntry({root:root.agentRoot,clock,metadata:new FileTaskSessionStore(root.agentRoot),tasks:new FsTaskStore(root.tasksRoot),workspaces:new FsTaskWorkspaceStore(root.tasksRoot),artifacts:{list:async()=>[],get:async()=>undefined},kernel,snapshots});}
async function record(root:string,counts:Counts,errors:string[],extra:unknown){await writeFile(join(root,"boundary-result.json"),JSON.stringify({scope:"Independent diagnostic/control only; no original recovery, provider success or video completion claim",counts,first_errors:errors,extra},null,2)+"\n");expect([counts.http,counts.generation,counts.materialization,counts.render]).toEqual([0,0,0,0]);console.log(JSON.stringify({root,counts,first_errors:errors}));}
it("refuses the archival terminal owner before provider effects without creating metadata or recovering its old runtime",async()=>{
 let before:unknown;if(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC==="1"){before=await inventory(fixture.original_root);for(const row of fixture.sources){const path=join(fixture.original_home,row.path);expect(sha(await readFile(path))).toBe(row.sha256);expect((await stat(path)).mode&511).toBe(row.mode);}}
 const root=await scratch(true),tasks=new FsTaskStore(root.tasksRoot),run=taskRunSchema.parse(saved("run.json")),checkpoint=pipelineCheckpointSchema.parse(saved("checkpoint.json")),request=pipelineRequestSchema.parse(fixture.request.request.input),counts=counters(),errors:string[]=[];
 expect(run.status).toBe("failed");const context=parseDigitalHumanSetupContext(checkpoint.context,{taskId:run.task_id});expect(context.input.mode).toBe("product");
 const initializer=new DesktopCreationTaskInitializer({root:root.agentRoot,tasksRoot:root.tasksRoot});
 let initializationError:unknown;try{await initializer.prepare({run,request});}catch(error){initializationError=error;}expect(await tasks.loadMetadata(run.task_id)).toBeUndefined();
 const entry=actualEntry(root,{cancel:denied,startWithAcceptance:denied},{retainForTasks:denied}),services=factory(()=>entry,new TaskResourceStore(root.tasksRoot),counts,errors);
 let publicError:unknown;try{await services.digitalHuman.create(services.lease).services.content.productScript({task_id:run.task_id,max_output_tokens:8192,prompt:digitalHumanProductScriptPrompt({product_name:context.input.mode==="product"?context.input.product_name:"",user_direction:context.input.user_direction}),response_format:"text",selection:context.input.text_selection,temperature:0},new AbortController().signal);}catch(error){publicError=error;}
 await record(root.root,counts,errors,{terminal_run_unchanged:run,checkpoint,public_error:publicError instanceof Error?publicError.message:String(publicError),initializer_error:initializationError instanceof Error?initializationError.message:null});
 if(before)expect(await inventory(fixture.original_root)).toEqual(before);
 expect(errors).toEqual(["creation_original_origin_mismatch"]);expect(counts.providerBoundary).toBe(0);expect(services.calls).toEqual(["text.resolve","provider.accounting"]);
 // A supported family must validate the terminal owner instead of silently bypassing it.
 expect(initializationError instanceof Error?initializationError.message:null).toBe("Original local composition run is unavailable");
},30000);
it("runs fresh owned Product startup to a denied text dispatch through the actual shared pipeline and accounting",async()=>{
 const root=await scratch(),taskId=`task_${randomUUID().replaceAll("-","").slice(0,26)}`,tasks=new FsTaskStore(root.tasksRoot),workspaces=new FsTaskWorkspaceStore(root.tasksRoot),resources=new TaskResourceStore(root.tasksRoot),events=new FsEventStore(root.tasksRoot),checkpoints=new FsCheckpointStore(root.tasksRoot),counts=counters(),errors:string[]=[];
 await workspaces.create({schema_version:1,task_id:taskId,display_title:"Fresh Product control",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
 const refs=[];for(const color of [30,170]){const png=new PNG({width:1,height:1});png.data.set([color,80,20,255]);const bytes=PNG.sync.write(png),source=join(root.root,`input-${color}.png`);await writeFile(source,bytes);const handle=await open(source,"r"),identity=await handle.stat();try{refs.push(await resources.import(taskId,{expectedDigest:sha(bytes),assertIdentity:async()=>{const current=await handle.stat();expect([current.dev,current.ino,current.size]).toEqual([identity.dev,identity.ino,identity.size]);},displayName:`input-${color}.png`,handle,mediaType:"image/png"}));}finally{await handle.close();}}
 const originalRequest=pipelineRequestSchema.parse(fixture.request.request.input),originalInput=digitalHumanInputSchema.parse(originalRequest.input);if(originalInput.mode!=="product")throw Error("Expected the Product input fixture");
 const request=pipelineRequestSchema.parse({...originalRequest,input:{...originalInput,character:refs[0],product:refs[1],video:{...originalInput.video,selection:{...originalInput.video.selection,model_id:"wan2.7-i2v-2026-04-25"}}}});
 let entry!:DesktopCreationEntry;const services=factory(()=>entry,resources,counts,errors),snapshots=new FsProviderSnapshotStore(root.tasksRoot,{verify:value=>providerConfigSnapshotSchema.parse(value)});
 const createRunner=(observer:PipelineExecutionObserver)=>new PipelineRunner({checkpointStore:checkpoints,clock,requestHasher:{hash:async value=>hash(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:denied}});
 const execution=new UtilityPipelineExecutionAdapter({clock,taskRuns:tasks,registry:{get:()=>undefined},services:{},createRunner:createRunner as never,providerTasks:{providers:{retainCurrent:()=>services.lease,restore:async()=>services.lease},snapshots,bindings:{completeTask:async()=>{}},standardTaskServices:services.standardTaskServices,digitalHumanTaskServices:services.digitalHuman}});
 const initializer=new DesktopCreationTaskInitializer({root:root.agentRoot,tasksRoot:root.tasksRoot}),kernel=new DefaultTaskCoordinator({clock,taskStore:tasks,eventJournal:events,publisher:{publish:async()=>{}},execution,initialization:{prepare:async input=>{const prepared=await initializer.prepare(input);services.calls.push("metadata.initialized");return prepared;}}});
 entry=actualEntry(root,kernel,execution);await entry.start(taskId,request);
 const metadata=await tasks.loadMetadata(taskId),run=await tasks.loadRun(taskId),checkpoint=await checkpoints.load(taskId),admission=(await entry.originalAdmission(taskId))!,state=(await entry.sessions.get(admission.task_session_id))!;
 await record(root.root,counts,errors,{run,checkpoint,metadata,admission,state});
 expect(errors).toEqual(["controlled_provider_boundary"]);expect(counts.providerBoundary).toBe(1);
 expect(services.calls).toEqual(["metadata.initialized","video.roles","workspace.prepare","video.roles","text.resolve","provider.accounting","provider.dispatch"]);
 expect(services.requests).toEqual([{correlation_id:`correlation_${"a".repeat(26)}`,task_id:taskId,max_output_tokens:8192,prompt:digitalHumanProductScriptPrompt({product_name:String(request.input.product_name),user_direction:String(request.input.user_direction)}),response_format:"text",selection:request.input.text_selection,temperature:0}]);
 expect(metadata).toMatchObject({task_id:taskId,created_at:run!.created_at,input:request.input});expect(run?.status).toBe("failed");expect(checkpoint).toMatchObject({completed_stage:"setup_environment",next_stage:"resolve_script"});
 expect(state.operations[0]?.provider_calls).toHaveLength(1);expect(state.operations[0]?.provider_calls?.[0]).toMatchObject({status:"unknown",provider_task_id:taskId});
},90000);
it("rejects the archival R2V selection's missing driving-audio role before workspace or provider dispatch",async()=>{
 const root=await scratch(),counts=counters(),errors:string[]=[],services=factory(denied,new TaskResourceStore(root.tasksRoot),counts,errors);
 const input=parseDigitalHumanSetupContext(saved("checkpoint.json").context,{taskId:fixture.request.request.task_id}).input;
 await expect(services.digitalHuman.create(services.lease).services.capabilities.validateVideo(input.video.selection,new AbortController().signal)).rejects.toMatchObject({code:"CONFIG_MISSING"});
 expect(services.calls).toEqual(["video.roles"]);expect(errors).toEqual([]);expect(counts).toEqual(counters());
});
