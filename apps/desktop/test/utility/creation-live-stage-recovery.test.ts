import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir,  realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { withAgentRecordLease } from "../../../../packages/persistence/src/agent-record-file.js";
import { testRecordLeasePort } from "../../../../tests/support/configure-record-lease.js";
import { creationDecisionSchema, creationAdmissionSchema, creationAdmissionIdentity, agentPlanBundleSchema, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { canonicalCreationValue, createStandardInput, unwrapResource } from "@onepix/application";
import { FileResourceCatalog, FileTaskSessionStore, FsTaskWorkspaceStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";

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
 const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:fail,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
 const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"model-b"};
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original crash-boundary request",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.160x90.fixture",version:"1.0.0",digest:"a".repeat(64)})});
 const decision=creationDecisionSchema.parse({schema_version:2,type:"command",assistant_message:"Original stage",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input}});
 let decisions=0;const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{decisions++;return decision;}});
 model.configureSpeech();
 const snapshots=new Map<string,ProviderConfigSnapshot>(),runs=new Map<string,TaskRunV1>();
 const starts:{task_id:string;request:unknown;origin:unknown}[]=[],resumes:string[]=[],executionOrder:string[]=[];
 const deps={root,clock,metadata,workspaces,tasks:{loadRun:async(task:string)=>runs.get(task),loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},resources:{resolve:async()=>({pages:[],diagnostics:[]})},savedSnapshots:{loadForTask:async(task:string)=>snapshots.get(task)},snapshots:{retainForTasks:async(ids:readonly string[],_scope?:"direct"|"agent-interactive",options?:{recoverySnapshot?:unknown})=>{const snapshot=verifyProviderConfigSnapshot(options?.recoverySnapshot??model.state.current);for(const task of ids)snapshots.set(task,snapshot);return{snapshot,activate:async()=>{},release:async()=>{}};}},kernel:{cancel:async()=>{},resume:async(task_id:string)=>{if(!runs.has(task_id))throw Error("Original fixture run unavailable");resumes.push(task_id);executionOrder.push(`resume:${task_id}`);},startWithAcceptance:(task_id:string,request:Parameters<DesktopCreationEntry["start"]>[1],options?:{origin?:TaskRunV1["origin"]})=>{starts.push({task_id,request,origin:options?.origin});executionOrder.push(`start:${task_id}`);runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,origin:options?.origin,provider_invocation_scope:"agent-interactive",status:"running",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});return{accepted:Promise.resolve(),completion:Promise.resolve()};}}};
 const skill=await loadCurrentScriptToVideoSkill();
 function reopen(){const entry=new DesktopCreationEntry(deps);entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},commands:async()=>[createPipelineCommandDefinition({start:fail})],catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:fail}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:fail});return{entry,service:new CreationTaskSessionService({entry,metadata,clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:fail,approve:fail,cancel:fail,reject:fail,get:fail}})};}
 const first=reopen();await first.service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Crash recovery",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}});
 await new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()}).describe(id);
 let captured!:CreationAdmissionV2,arrived!:()=>void;const interrupted=new Promise<void>(resolve=>{arrived=resolve;});
 const save=first.entry.admissions.save.bind(first.entry.admissions);let armed=false;
 first.entry.admissions.save=async admission=>{const result=await save(admission);captured=result;if(boundary==="before_bind"){arrived();return stopped();}armed=true;return result;};
 if(boundary==="admission") {const head=first.entry.journal.readHead.bind(first.entry.journal);first.entry.journal.readHead=async task=>{if(armed){arrived();return stopped();}return head(task);};}
 if(boundary==="prepared"||boundary==="dispatched") {const store=first.entry.sessions.store,saveState=store.save.bind(store);store.save=async(...args)=>{const result=await saveState(...args);if(args[0].operations.some(op=>op.status===boundary)){arrived();return stopped();}return result;};}
 // The interrupted writer remains permanently stopped. It never resumes against
 // the reconstructed entry and holds no storage lease at either injected point.
 const sending=first.service.send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:(await metadata.get(id))!.revision,message:"Create the original stage"});
 // Observe actual send settlement as well as arrival. A rejection keeps its original
 // error; an early successful/blocked result is not an interrupted-boundary arrival.
 try{await Promise.race([interrupted,sending.then(result=>{throw Error(`Creation send settled before ${boundary} boundary: ${JSON.stringify(result)}`);})]);}
 catch(error){await rm(root,{recursive:true,force:true});throw error;}
 return{root,metadata,reopen,starts,resumes,executionOrder,runs,snapshots,model,original:captured,decisions:()=>decisions,dispose:()=>rm(root,{recursive:true,force:true})};
}

// Include the 101 durable session/search saves and native lease cleanup in this
// case's budget without reducing its beyond-page-one recovery coverage.
it("locates the immutable pre-run stage beyond page one after its cursor is cancelled",async()=>{
 const f=await fixture("admission");try{
  const original=f.original,metadata=(await f.metadata.get(id))!;
  const acquired: string[] = [], closed: string[] = [], writes: string[] = [];
  const acquire = testRecordLeasePort.acquire.bind(testRecordLeasePort);
  const spy = vi.spyOn(testRecordLeasePort, "acquire").mockImplementation(async request => {
    acquired.push(request.namespace);
    const guard = await acquire(request);
    return { ...(guard.read ? { read: guard.read.bind(guard) } : {}),
      write: async (...args) => { const result = await guard.write(...args); writes.push(request.namespace); return result; },
      delete: guard.delete.bind(guard), quarantine: guard.quarantine.bind(guard),
      close: async () => { await guard.close(); closed.push(request.namespace); } };
  });
  try {
    // Preparation alone holds the two real namespace leases. Each original save
    // still validates and writes its session and search projection independently.
    await withAgentRecordLease(f.root, "task-sessions", "fixture", () => withAgentRecordLease(f.root, "task-session-search", "fixture", async () => {
      for(let n=0;n<101;n++)expect(await f.metadata.save({...metadata,task_session_id:`task_session_${String(n).padStart(26,"0")}`,revision:0,phase:"conversing",run_task_ids:[],updated_at:"2026-09-13T00:00:00Z"},null)).toBe(true);
    }));
    expect(acquired).toEqual(["task-sessions", "task-session-search"]);
    expect(closed).toEqual(["task-session-search", "task-sessions"]);
    expect(writes.filter(namespace => namespace === "task-sessions")).toHaveLength(101);
    expect(writes.filter(namespace => namespace === "task-session-search")).toHaveLength(101);
  } finally { spy.mockRestore(); }
  expect((await f.metadata.list({limit:100})).items.some(item=>item.task_session_id===id)).toBe(false);
  const reopened=f.reopen();expect(await reopened.entry.originalAdmission(original.task_id)).toEqual(original);
  await reopened.entry.cancel(original.task_id);
  expect((await reopened.entry.journal.readHead(id))?.continuation?.active_action).toBeUndefined();
  expect(await f.reopen().entry.originalAdmission(original.task_id)).toEqual(original);
  expect(await reopened.entry.lookup(original)).toEqual({status:"unknown",provider_receipt:original.task_id});
  await expect(reopened.entry.resume(original.task_id,id)).rejects.toThrow("admission_intent_changed");expect(f.starts).toHaveLength(0);
 }finally{await f.dispose();}
},60000);

it.each(["admission","prepared","before_bind"] as const)("resumes the original %s stage after reconstruction exactly once",async boundary=>{
 const f=await fixture(boundary);try{
  const original=f.original;expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);if(boundary==="before_bind")expect((await f.metadata.get(id))!.run_task_ids).not.toContain(original.task_id);f.model.changeModel();
  const reopened=f.reopen();await reopened.service.initialize();expect(f.starts).toHaveLength(0);expect(f.resumes).toEqual([]);
  await reopened.entry.resume(original.task_id,id);
  expect(f.resumes).toEqual([]);
  expect(f.starts).toEqual([{task_id:original.task_id,request:original.request,origin:{kind:"creation",operation_id:original.operation_id,task_session_id:id}}]);
  await f.reopen().entry.resume(original.task_id,id);
  expect(f.starts).toHaveLength(1);expect(f.resumes).toEqual([original.task_id]);expect(f.executionOrder).toEqual([`start:${original.task_id}`,`resume:${original.task_id}`]);expect(f.decisions()).toBe(1);
  expect(await reopened.entry.admissions.get(original.operation_id)).toEqual(original);
  expect(f.snapshots.get(original.task_id)?.snapshot_id).toBe(original.provider_snapshot?.id);
  expect(createHash("sha256").update(canonicalCreationValue(f.snapshots.get(original.task_id))).digest("hex")).toBe(original.provider_snapshot?.digest);
  await expect(f.reopen().entry.resume(original.task_id,`task_session_${"x".repeat(26)}`)).rejects.toThrow("admission_owner_mismatch");
  expect(f.starts).toHaveLength(1);expect(f.resumes).toEqual([original.task_id]);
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
  await reopened.service.initialize();expect(f.starts).toHaveLength(0);
  if(boundary==="prepared"&&control==="cancel"){
   // Existing cancelled predispatch work reconciles its retained operation; it
   // denies submission without requiring a new exception or another allowance.
   const cancelledBefore=(await reopened.entry.sessions.get(id))!.operations.find(operation=>operation.id===f.original.operation_id)!;
   expect(cancelledBefore.status).toBe("cancelled");expect(cancelledBefore.cancel_requested_at).toBe(clock.now().toISOString());expect(cancelledBefore.dispatched_at).toBeUndefined();
   await expect(reopened.entry.resume(f.original.task_id,id)).resolves.toBeUndefined();
   expect((await reopened.entry.sessions.get(id))!.operations.find(operation=>operation.id===f.original.operation_id)).toEqual(cancelledBefore);
  }else await expect(reopened.entry.resume(f.original.task_id,id)).rejects.toThrow("admission_intent_changed");
  expect(f.starts).toHaveLength(0);expect(f.resumes).toEqual([]);expect(f.decisions()).toBe(1);
  expect(await reopened.entry.originalAdmission(f.original.task_id)).toEqual(f.original);
 }finally{await f.dispose();}
},30000);

// Controlled partial storage states, confined to this disposable test root.
it("repairs an interrupted admission index only from its exact durable action",async()=>{
 const f=await fixture("before_bind");try{
  await rm(join(f.root,"creation-task-admissions-v2"),{recursive:true,force:true});
  const reopened=f.reopen();expect(await reopened.entry.originalAdmission(f.original.task_id)).toBeUndefined();
  expect(await reopened.entry.admissions.get(f.original.operation_id)).toEqual(f.original);
  const action=(await reopened.entry.journal.readHead(id))?.continuation?.active_action;
  expect(f.original.source.kind).toBe("stage");expect(action?.operation_id).toBe(f.original.operation_id);
  if(f.original.source.kind!=="stage")throw Error("Original durable stage required");
  expect(action?.event_id).toBe(f.original.source.action_event_id);
  f.model.changeModel();await reopened.service.initialize();expect(f.starts).toHaveLength(0);expect(f.resumes).toEqual([]);
  await expect(reopened.entry.resume(f.original.task_id,id)).rejects.toThrow("creation_original_operation_unavailable");
  await reopened.entry.controller.recover(id,action!.operation_id);
  expect(f.starts).toEqual([{task_id:f.original.task_id,request:f.original.request,origin:{kind:"creation",operation_id:f.original.operation_id,task_session_id:id}}]);
  expect(await reopened.entry.originalAdmission(f.original.task_id)).toEqual(f.original);
  expect(await reopened.entry.admissions.get(f.original.operation_id)).toEqual(f.original);
  expect((await reopened.entry.sessions.get(id))!.operations.map(operation=>operation.id)).toEqual([f.original.operation_id]);
  await f.reopen().entry.resume(f.original.task_id,id);
  expect(f.starts).toHaveLength(1);expect(f.resumes).toEqual([f.original.task_id]);expect(f.executionOrder).toEqual([`start:${f.original.task_id}`,`resume:${f.original.task_id}`]);
  await expect(reopened.entry.admissions.save({...f.original,operation_id:"replacement_operation"})).rejects.toThrow("admission_task_identity_conflict");
  expect(f.decisions()).toBe(1);
 }finally{await f.dispose();}
},30000);

it("fails closed when a task association has no immutable admission",async()=>{
 const f=await fixture("admission");try{
  await rm(join(f.root,"creation-admissions-v2"),{recursive:true,force:true});
  const reopened=f.reopen();await expect(reopened.entry.originalAdmission(f.original.task_id)).rejects.toThrow("admission_task_binding_incomplete");
  await reopened.service.initialize();expect(f.starts).toHaveLength(0);
  await expect(reopened.entry.resume(f.original.task_id,id)).rejects.toThrow("admission_task_binding_incomplete");
  expect(f.starts).toHaveLength(0);expect(f.resumes).toEqual([]);expect(f.decisions()).toBe(1);
 }finally{await f.dispose();}
},30000);

it("reconciles the original dispatched receipt without treating missing TaskRun as permission to resubmit",async()=>{
 const f=await fixture("dispatched");try{
  const reopened=f.reopen();await reopened.service.initialize();expect(f.starts).toHaveLength(0);expect(f.resumes).toEqual([]);await reopened.entry.resume(f.original.task_id,id);
  expect(f.starts).toHaveLength(0);expect(f.decisions()).toBe(1);
  const op=(await reopened.entry.sessions.get(id))!.operations[0]!;
  expect(op.status).toBe("unknown");expect(op.outcome?.provider_receipt).toBe(f.original.task_id);expect(f.resumes).toEqual([]);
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
