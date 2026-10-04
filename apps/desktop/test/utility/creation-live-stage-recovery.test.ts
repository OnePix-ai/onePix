import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { creationDecisionSchema, creationAdmissionSchema, creationAdmissionIdentity, agentPlanBundleSchema, type CreationAdmissionV1 } from "@onepix/agent-contracts";
import { canonicalCreationValue, createStandardInput, unwrapResource } from "@onepix/application";
import { FileResourceCatalog, FileTaskSessionStore, FsTaskWorkspaceStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";
import { skillManifestSchema } from "@onepix/skills";
import { templateBundleRefSchema, type TaskRunV1 } from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import { verifyProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { createPipelineCommandDefinition } from "@onepix/agent-execution";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { creationModelFixture } from "./creation-model-fixture.js";
const fail=():never=>{throw Error("Unexpected boundary");};
const clock={now:()=>new Date("2026-09-12T00:00:00Z")};
const id=`task_session_${"z".repeat(26)}`;
const stopped=()=>new Promise<never>(()=>{});

async function fixture(boundary:"admission"|"prepared"|"before_bind"|"dispatched") {
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-stage-crash-")));
 const tasksRoot=join(root,"tasks"),globalRoot=join(root,"global");await mkdir(globalRoot);
 const metadata=new FileTaskSessionStore(root),workspaces=new FsTaskWorkspaceStore(tasksRoot),projects=new FsProjectRepository(join(root,"projects"));
 const files=new ProjectFileService({globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:fail,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
 const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"model-b"};
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original crash-boundary request",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.160x90.fixture",version:"1.0.0",digest:"a".repeat(64)})});
 const decision=creationDecisionSchema.parse({schema_version:1,type:"command",assistant_message:"Original stage",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input}});
 let decisions=0;const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{decisions++;return decision;}});
 const snapshots=new Map<string,ProviderConfigSnapshot>(),runs=new Map<string,TaskRunV1>();
 const starts:{task_id:string;request:unknown;origin:unknown}[]=[];
 const deps={root,clock,metadata,workspaces,tasks:{loadRun:async(task:string)=>runs.get(task),loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},resources:{resolve:async()=>({pages:[],diagnostics:[]})},savedSnapshots:{loadForTask:async(task:string)=>snapshots.get(task)},snapshots:{retainForTasks:async(ids:readonly string[],_scope?:"direct"|"agent-interactive",options?:{recoverySnapshot?:unknown})=>{const snapshot=verifyProviderConfigSnapshot(options?.recoverySnapshot??model.state.current);for(const task of ids)snapshots.set(task,snapshot);return{snapshot,activate:async()=>{},release:async()=>{}};}},kernel:{cancel:async()=>{},startWithAcceptance:(task_id:string,request:Parameters<DesktopCreationEntry["start"]>[1],options?:{origin?:TaskRunV1["origin"]})=>{starts.push({task_id,request,origin:options?.origin});runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,origin:options?.origin,provider_invocation_scope:"agent-interactive",status:"running",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});return{accepted:Promise.resolve(),completion:Promise.resolve()};}}};
 const skill=skillManifestSchema.parse(JSON.parse(await readFile("resources/skills/script-to-video.v1.json","utf8")));
 function reopen(){const entry=new DesktopCreationEntry(deps);entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},commands:async()=>[createPipelineCommandDefinition({start:fail})],catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:fail}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:fail});return{entry,service:new CreationTaskSessionService({entry,metadata,clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:fail,approve:fail,cancel:fail,reject:fail,get:fail}})};}
 const first=reopen();await first.service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Crash recovery",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}});
 await new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()}).describe(id);
 let captured!:CreationAdmissionV1,arrived!:()=>void;const interrupted=new Promise<void>(resolve=>{arrived=resolve;});
 const save=first.entry.admissions.save.bind(first.entry.admissions);let armed=false;
 first.entry.admissions.save=async admission=>{const result=await save(admission);captured=result;if(boundary==="before_bind"){arrived();return stopped();}armed=true;return result;};
 if(boundary==="admission") {const head=first.entry.journal.readHead.bind(first.entry.journal);first.entry.journal.readHead=async task=>{if(armed){arrived();return stopped();}return head(task);};}
 if(boundary==="prepared"||boundary==="dispatched") {const store=first.entry.sessions.store,saveState=store.save.bind(store);store.save=async(...args)=>{const result=await saveState(...args);if(args[0].operations.some(op=>op.status===boundary)){arrived();return stopped();}return result;};}
 // The interrupted writer remains permanently stopped. It never resumes against
 // the reconstructed entry and holds no storage lease at either injected point.
 void first.service.send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Create the original stage"}).catch(fail);
 await interrupted;
 return{root,metadata,reopen,starts,runs,model,original:captured,decisions:()=>decisions,dispose:()=>rm(root,{recursive:true,force:true})};
}

it("locates the immutable pre-run stage beyond page one after its cursor is cancelled",async()=>{
 const f=await fixture("admission");try{
  const original=f.original,metadata=(await f.metadata.get(id))!;
  for(let n=0;n<101;n++)expect(await f.metadata.save({...metadata,task_session_id:`task_session_${String(n).padStart(26,"0")}`,revision:0,phase:"conversing",run_task_ids:[],updated_at:"2026-09-13T00:00:00Z"},null)).toBe(true);
  expect((await f.metadata.list({limit:100})).items.some(item=>item.task_session_id===id)).toBe(false);
  const reopened=f.reopen();expect(await reopened.entry.originalAdmission(original.task_id)).toEqual(original);
  await reopened.entry.cancel(original.task_id);
  expect((await reopened.entry.journal.readHead(id))?.continuation?.active_action).toBeUndefined();
  expect(await f.reopen().entry.originalAdmission(original.task_id)).toEqual(original);
  expect(await reopened.entry.lookup(original)).toEqual({status:"unknown",provider_receipt:original.task_id});
  await expect(reopened.entry.resume(original.task_id,id)).rejects.toThrow("admission_intent_changed");expect(f.starts).toHaveLength(0);
 }finally{await f.dispose();}
},30000);

it.each(["admission","prepared","before_bind"] as const)("resumes the original %s stage after reconstruction exactly once",async boundary=>{
 const f=await fixture(boundary);try{
  const original=f.original;expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);if(boundary==="before_bind")expect((await f.metadata.get(id))!.run_task_ids).not.toContain(original.task_id);f.model.changeModel();
  const reopened=f.reopen();await reopened.service.initialize();
  expect(f.starts).toEqual([{task_id:original.task_id,request:original.request,origin:{kind:"creation",operation_id:original.operation_id,task_session_id:id}}]);
  await f.reopen().entry.resume(original.task_id,id);
  expect(f.starts).toHaveLength(1);expect(f.decisions()).toBe(1);
  expect(await reopened.entry.admissions.get(original.operation_id)).toEqual(original);
  const operation=(await reopened.entry.sessions.get(id))!.operations.find(op=>op.id===original.operation_id)!;
  expect(operation.admission_digest).toBe(original.identity_digest);expect(operation.input_digest).toBe(original.input_digest);expect(operation.authorization.cost_policy).toEqual({kind:"unknown_allowed"});
  expect(canonicalCreationValue(f.runs.get(original.task_id)?.origin)).toBe(canonicalCreationValue(f.starts[0]!.origin));
 }finally{await f.dispose();}
},30000);

it.each((["admission","prepared"] as const).flatMap(boundary=>(["feedback","cancel"] as const).map(control=>({boundary,control}))))("does not submit stale $boundary work after independent $control",async({boundary,control})=>{
 const f=await fixture(boundary);try{
  const reopened=f.reopen();
  if(control==="feedback")await reopened.entry.controller.send({task_session_id:id,event_id:"later_feedback",text:"Change the original scope"});
  else await reopened.entry.cancel(f.original.task_id);
  await reopened.service.initialize();
  expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);
  expect(await reopened.entry.originalAdmission(f.original.task_id)).toEqual(f.original);
 }finally{await f.dispose();}
},30000);

// Controlled partial storage states, confined to this disposable test root.
it("repairs an interrupted admission index only from its exact durable action",async()=>{
 const f=await fixture("before_bind");try{
  await rm(join(f.root,"creation-task-admissions-v1"),{recursive:true,force:true});
  const reopened=f.reopen();expect(await reopened.entry.originalAdmission(f.original.task_id)).toBeUndefined();
  expect(await reopened.entry.admissions.get(f.original.operation_id)).toEqual(f.original);
  f.model.changeModel();await reopened.service.initialize();
  expect(f.starts).toHaveLength(1);expect(await reopened.entry.originalAdmission(f.original.task_id)).toEqual(f.original);
  await expect(reopened.entry.admissions.save({...f.original,operation_id:"replacement_operation"})).rejects.toThrow("admission_task_identity_conflict");
  expect(f.decisions()).toBe(1);
 }finally{await f.dispose();}
},30000);

it("fails closed when a task association has no immutable admission",async()=>{
 const f=await fixture("admission");try{
  await rm(join(f.root,"creation-admissions-v1"),{recursive:true,force:true});
  const reopened=f.reopen();await expect(reopened.entry.originalAdmission(f.original.task_id)).rejects.toThrow("admission_task_binding_incomplete");
  await reopened.service.initialize();expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);
 }finally{await f.dispose();}
},30000);

it("reconciles the original dispatched receipt without treating missing TaskRun as permission to resubmit",async()=>{
 const f=await fixture("dispatched");try{
  const reopened=f.reopen();await reopened.service.initialize();await reopened.entry.resume(f.original.task_id,id);
  expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);
  const op=(await reopened.entry.sessions.get(id))!.operations[0]!;
  expect(op.status).toBe("unknown");expect(op.outcome?.provider_receipt).toBe(f.original.task_id);
  expect(await reopened.entry.originalAdmission(f.original.task_id)).toEqual(f.original);
 }finally{await f.dispose();}
},30000);

it.each(["direct","approved_plan"] as const)("retains the %s entry exclusion for an active stage continuation",async kind=>{
 const f=await fixture("admission");try{
  const entry=f.reopen().entry,original=f.original;
  const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input:original.request.input},skill:{id:"script-to-video",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:2},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}});
  const admission=creationAdmissionSchema.parse({...original,task_id:`task_guard_${kind}`,operation_id:`guard_${kind}`,source:kind==="direct"?{kind}:{kind,plan_revision:1,bundle,approval_id:"approved_original",approved_at:clock.now().toISOString()}});
  admission.identity_digest=createHash("sha256").update(canonicalCreationValue(creationAdmissionIdentity(admission))).digest("hex");
  await entry.admissions.save(admission);
  await expect(entry.controller.recover(id,admission.operation_id)).rejects.toThrow("creation_continuation_active");
  expect(f.starts).toHaveLength(0);
 }finally{await f.dispose();}
},30000);
