import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {agentSessionSchema,agentPlanBundleSchema,agentApprovalDecisionV1Schema,creationAdmissionAuthorization,creationAdmissionIdentity,creationAdmissionSchema,creationIntentGrantSchema} from "@onepix/agent-contracts";
import {createStandardInput,creationStateSchema} from "@onepix/application";
import {artifactRefSchema,artifactRecordSchema,pipelineRequestSchema,taskEventRecordSchema,taskRunSchema,taskSessionSchema,templateBundleRefSchema,type TaskRunV1} from "@onepix/domain";
import {standardOutputSchema} from "@onepix/pipelines/composition-sources";
import {FileAgentSessionStore,FileCreationIntentStore,FileTaskSessionStore,FileWorkspaceOwnerStore,type ProjectOutputIntentRecordV1} from "@onepix/persistence";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {deleteAgentRecord,recordFileName} from "../../../../packages/persistence/src/agent-record-file.js";
import {DesktopCreationEntry,type DesktopCreationEntryDependencies} from "../../src/utility/task-session/creation-entry.js";
import {DesktopCreationPlanEntry,approvedTaskId} from "../../src/utility/task-session/creation-plan-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {completedStandaloneApprovalProof,canRetireStandaloneApproval} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-standalone-approval.js";
import {intentDigest} from "../../src/utility/task-session/creation-intent.js";

const now="2026-11-03T00:00:00Z",clock={now:()=>new Date(now)},fail=async():Promise<never>=>{throw Error("Unexpected external effect");};
async function fixture(options:{legacy?:boolean;taskBound?:boolean;project?:boolean}={}){
 const project_id=`project_${"p".repeat(26)}`,binding=options.project?{project_id}:{};
 const root=await mkdtemp(join(tmpdir(),"onepix-standalone-intent-")),metadata=new FileTaskSessionStore(root),agents=new FileAgentSessionStore(root),runs=new Map<string,TaskRunV1>();
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}});
 const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"fixture"};
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original approved source",text_selection:selection,speech:{mode:"direct",selection},visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.agent",version:"1.0.0",digest:"a".repeat(64)})});
 const budget={max_approval_points:1,max_cost_microunits:0,max_time_ms:300000,max_tool_calls:8};
 const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"b".repeat(64),context_digest:"c".repeat(64),model_digest:"d".repeat(64),prompt_digest:"e".repeat(64),registry_digest:"f".repeat(64),skill_set_digest:"a".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input},skill:{id:"script-to-video",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget,capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{id:"prepare",description:"Prepare original work",stage:"generate_content",version:"1.0.0",tools:[{id:"content.generate",version:"1.0.0"}]}],target_artifacts:[{kind:"video",path:"media/final.mp4"}]}});
 const session=agentSessionSchema.parse({schema_version:1,agent_session_id:bundle.agent_session_id,bundle,revision:0,status:"awaiting_approval",created_at:now,updated_at:now,goal_request:{schema_version:1,budget,capability_requirements:[],constraints:{},context_scopes:[],desired_artifact_kinds:["video"],goal:"Original approved work",preferred_pipeline:{id:"standard",version:"1.0.0"},prompt_version:"1.0.0",skill_set_version:"1.0.0"}});
 await agents.save(session,null);
 const taskId=approvedTaskId(bundle.bundle_digest),bytes=Buffer.from("Original controlled kernel output"),ref=artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"a".repeat(26)}`,kind:"video",digest:createHash("sha256").update(bytes).digest("hex")});
 const output=standardOutputSchema.parse({schema_version:1,task_id:taskId,pipeline:{id:"standard",version:"1.0.0"},duration_seconds:1,size_bytes:bytes.length,frame_count:0,inventory:[],warnings:[],final_video:ref,media_summary:{format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:160,height:90,r_frame_rate:"30/1"}]},storyboard:{title:"Original source",config:{media_width:160,media_height:90},frames:[]}});
 const starts=vi.fn();
 const dependencies:DesktopCreationEntryDependencies={root,metadata,clock,workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Original approved work",output_policy:"global",...binding,created_at:now,updated_at:now})},tasks:{loadRun:async id=>runs.get(id),loadMetadata:async()=>undefined},
  artifacts:{list:async()=>[artifactRecordSchema.parse({schema_version:1,task_id:taskId,path:"media/final.mp4",kind:"video",sha256:ref.digest,size:bytes.length,created_at:now})],get:async()=>bytes},
  events:{read:async()=>[taskEventRecordSchema.parse({schema_version:1,journal_sequence:0,task_id:taskId,kind:"pipeline",event:{schema_version:1,sequence:0,timestamp:now,type:"pipeline.completed",output}})]},
  savedSnapshots:{loadForTask:async()=>snapshot},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},
  kernel:{cancel:fail,startWithAcceptance:(task_id,request,options)=>{starts();runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",origin:options!.origin!,provider_invocation_scope:"agent-interactive",created_at:now,updated_at:now});return{accepted:Promise.resolve(),completion:Promise.resolve()};}}};
 const entry=new DesktopCreationEntry(dependencies);
 const planner={recoverGenerate:fail,approve:fail,cancel:fail,reject:fail,get:async()=>({agent_session_id:session.agent_session_id,status:"started",pipeline_task_id:taskId}),plan:fail};
 const service=new CreationTaskSessionService({entry,metadata,clock,planner});
 if(options.taskBound){
  const id=`task_session_${"x".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"i".repeat(26)}`,display_title:"Task-bound original",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
  const state=(await entry.sessions.get(id))!,task=(await metadata.get(id))!;
  const attempt=await entry.planning.saveAttempt({schema_version:2,operation_id:"original_planning",task_session_id:id,scope:"global",document:state.document,input_revision:state.document.revision,aggregate_revision:state.revision,metadata_revision:task.revision,resource_catalog_revision:state.session.resource_catalog_revision,journal_revision:(await entry.journal.readHead(id))?.revision??null,request_digest:"d".repeat(64),created_at:now});
  await entry.planning.saveBinding({schema_version:2,attempt,agent_session_id:session.agent_session_id,plan_id:bundle.plan_id,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,created_at:now});
 }
 const plan=new DesktopCreationPlanEntry({entry,sessions:agents,revalidate:async current=>current.bundle!,workspace:{bindBeforeStart:async()=>{}},delegate:{start:async(request,options)=>{if(request.kind!=="standard")throw Error("Expected original standard request");await entry.startApprovedKernel(approvedTaskId(options.idempotency_key),pipelineRequestSchema.parse({schema_version:1,pipeline_id:request.kind,pipeline_version:"1.0.0",input:request.input}),{provider_invocation_scope:"agent-interactive"}).accepted;return{pipeline_task_id:taskId};}},batch:{lookup:fail,cancel:fail}});
 if(options.legacy){const resolve=entry.controller.dependencies.plans!.resolve;entry.controller.dependencies.plans!.resolve=async intent=>{const {planning_origin:_origin,...original}=await resolve(intent);return original;};}
 const decision={schema_version:1 as const,decision:"approved" as const,agent_session_id:session.agent_session_id,approval_id:"approval_original",budget,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,plan_id:bundle.plan_id};
 await plan.approve(decision);
 const admission=(await entry.originalAdmission(taskId))!,id=admission.task_session_id;
 runs.set(taskId,{...runs.get(taskId)!,status:"completed"});
 await entry.controller.recover(id,admission.operation_id);
 const completed=(await entry.sessions.get(id))!;expect(completed.operations[0]?.status).toBe("succeeded");expect(completed.session.phase).toBe("completed");
 const continuation=vi.spyOn(entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 const request=async()=>{const state=(await entry.sessions.get(id))!,task=(await metadata.get(id))!;return{schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"n".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:task.revision,message:"保留原素材和音轨，修改字幕与镜头顺序",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["standard" as const,"creation.compose" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};};
 return{root,entry,metadata,agents,service,plan,decision,admission,id,runs,taskId,starts,continuation,request,close:()=>rm(root,{recursive:true,force:true})};
}

it.each([false,true])("renews a completed standalone approval independently of output destination (project=%s)",async project=>{
 const f=await fixture({project});try{
  const admissionPath=join(f.root,"creation-admissions-v2",recordFileName(f.admission.operation_id)),original=await readFile(admissionPath);
  const receipts=(await f.entry.sessions.get(f.id))!.receipts;
  expect(await f.entry.planning.getBinding(f.decision.agent_session_id)).toBeUndefined();
  const result=await f.service.creationNewIntent(await f.request());
  expect(result.creation?.current_mode).toBe("interactive");expect(f.continuation).toHaveBeenCalledOnce();expect(f.starts).toHaveBeenCalledOnce();
  const metadata=(await f.metadata.get(f.id))!;expect(metadata.current_agent_session_id).toBeUndefined();expect(metadata.agent_session_ids).toEqual([f.decision.agent_session_id]);
  expect(await readFile(admissionPath)).toEqual(original);expect((await f.entry.sessions.get(f.id))!.receipts).toEqual(expect.arrayContaining(receipts));
  expect(await f.entry.planning.getBinding(f.decision.agent_session_id)).toBeUndefined();
 }finally{await f.close();}
});

function committedOutputReceipt(taskId: string): ProjectOutputIntentRecordV1 {
  return {
    schema_version: 1, state: "committed", protocol_version: "2.0", task_id: taskId,
    output_owner_task_id: "task_published_owner", project_id: "project_00000000000000000000000000",
    expected_project_revision: 0, expected_root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002",
    manifest_sha256: "a".repeat(64), slot: 0, attempt_id: "original", artifact_count: 1, total_bytes: 10,
    prepared_at: now, updated_at: now,
  };
}

it("returns a committed output folder for the linked run in the task's file scope", async () => {
  const f = await fixture();
  try {
    let receipt = committedOutputReceipt(f.taskId);
    const service = new CreationTaskSessionService({ ...f.service.dependencies,
      outputIntents: { load: async taskId => taskId === f.taskId ? receipt : undefined },
    });
    const request = { schema_version: 1 as const, task_session_id: f.id };
    expect((await service.get(request)).output_owner_task_id).toBe("task_published_owner");

    receipt = { ...receipt, state: "prepared" };
    expect((await service.get(request)).output_owner_task_id).toBeUndefined();
    receipt = { ...receipt, state: "committed", project_id: `project_${"p".repeat(26)}` };
    expect((await service.get(request)).output_owner_task_id).toBeUndefined();
    receipt = { ...receipt, project_id: "project_00000000000000000000000000", task_id: "task_other_run" };
    expect((await service.get(request)).output_owner_task_id).toBeUndefined();
  } finally { await f.close(); }
});

it("finds the committed global output of an older project task without a project workspace owner", async () => {
  const f = await fixture({ project: true });
  try {
    const receipt = committedOutputReceipt(f.taskId);
    const service = new CreationTaskSessionService({ ...f.service.dependencies,
      outputIntents: { load: async taskId => taskId === f.taskId ? receipt : undefined },
    });
    const request = { schema_version: 1 as const, task_session_id: f.id };
    expect(await service.get(request)).toMatchObject({
      project_id: `project_${"p".repeat(26)}`, output_policy: "global",
      output_owner_task_id: "task_published_owner", output_owner_scope: "global",
    });

    const store = new FileWorkspaceOwnerStore(f.root);
    await store.create({
      schema_version: 2, session_id: f.id, original_sha256: f.admission.identity_digest, source: "admission",
      source_operation_id: f.admission.operation_id, task_id: f.taskId,
      root_id: `root_${f.admission.project_id}`, root_identity: receipt.expected_root_identity, root_revision: 0,
      scope: { kind: "project", project_id: f.admission.project_id }, created_at: now,
      writable_prefixes: [], revision: 0, revoked: false,
    });
    expect(await service.get(request)).toMatchObject({ output_owner_task_id: f.taskId, output_owner_scope: "project" });
  } finally { await f.close(); }
});

it("reads an existing task workspace folder without creating a workspace owner", async () => {
  const f = await fixture();
  try {
    const id = `task_session_${"w".repeat(26)}`;
    const request = { schema_version: 1 as const, task_session_id: id };
    await f.service.createAgent({ ...request, idempotency_key: `task_session_operation_${"w".repeat(26)}`,
      display_title: "Task workspace folder", output_policy: "global",
    });
    const store = new FileWorkspaceOwnerStore(f.root);
    expect((await f.service.get(request)).output_owner_task_id).toBeUndefined();
    expect(await store.get(id)).toBeUndefined();

    const original = (await f.entry.initializations.get(id))!;
    await store.create({
      schema_version: 2, session_id: id, original_sha256: original.identity_digest, source: "initialization",
      source_operation_id: original.operation_id, task_id: "task_existing_workspace", root_id: "root_global",
      root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0,
      scope: { kind: "global" }, created_at: now, writable_prefixes: [], revision: 0, revoked: false,
    });
    expect((await f.service.get(request)).output_owner_task_id).toBe("task_existing_workspace");
  } finally { await f.close(); }
});

it.each([false,true])("records the trusted %s task-bound origin in the immutable approval",async taskBound=>{
 const f=await fixture({taskBound});try{
  expect(f.admission.source).toMatchObject({kind:"approved_plan",planning_origin:taskBound?"task_bound":"standalone"});
  await f.plan.approve(f.decision);expect(await f.entry.admissions.get(f.admission.operation_id)).toEqual(f.admission);expect(f.starts).toHaveBeenCalledOnce();
 }finally{await f.close();}
});

it("does not retag an old approval on retry or infer standalone authority from absent records",async()=>{
 const f=await fixture({legacy:true});try{
  expect(f.admission.source).not.toHaveProperty("planning_origin");
  await f.plan.approve(f.decision);expect(await f.entry.admissions.get(f.admission.operation_id)).toEqual(f.admission);
  await expect(f.service.creationNewIntent(await f.request())).rejects.toThrow("creation_plan_result_unknown");
  expect(f.continuation).not.toHaveBeenCalled();expect(f.starts).toHaveBeenCalledOnce();
  expect((await f.metadata.get(f.id))!.current_agent_session_id).toBe(f.decision.agent_session_id);
 }finally{await f.close();}
});
it.each([false,true])("keeps a lost task-bound result unknown even when initialization is missing: %s",async deleteInitialization=>{
 const f=await fixture({taskBound:true});try{
  for(const [kind,id] of [["agent",f.decision.agent_session_id],["result","original_planning"]])await deleteAgentRecord(f.root,"creation-planning-v2",`${kind}_${createHash("sha256").update(id!).digest("hex")}`);
  if(deleteInitialization)await deleteAgentRecord(f.root,"creation-initializations-v2",f.id);
  expect(await f.entry.planning.getBinding(f.decision.agent_session_id)).toBeUndefined();
  await expect(f.service.creationNewIntent(await f.request())).rejects.toThrow("creation_plan_result_unknown");
  expect(f.continuation).not.toHaveBeenCalled();expect(f.starts).toHaveBeenCalledOnce();
  expect((await f.metadata.get(f.id))!.current_agent_session_id).toBe(f.decision.agent_session_id);
 }finally{await f.close();}
});

describe("exact completed standalone approval proof",()=>{
 let f:Awaited<ReturnType<typeof fixture>>,original:{current:Awaited<ReturnType<FileTaskSessionStore["get"]>> & {};grant:NonNullable<Awaited<ReturnType<FileCreationIntentStore["get"]>>>;admission:typeof f.admission;state:NonNullable<Awaited<ReturnType<typeof f.entry.sessions.get>>>;run:TaskRunV1;agent:NonNullable<Awaited<ReturnType<FileAgentSessionStore["get"]>>>};
 beforeAll(async()=>{
  f=await fixture();const current=(await f.metadata.get(f.id))!;
  expect(await canRetireStandaloneApproval(f.entry,current)).toBe(false);
  const request=await f.request();await f.service.creationNewIntent(request);
  original={current,grant:(await new FileCreationIntentStore(f.root).get(request.operation_id))!,admission:f.admission,state:(await f.entry.sessions.get(f.id))!,run:f.runs.get(f.taskId)!,agent:(await f.agents.get(f.decision.agent_session_id))!};
 },30_000);
 afterAll(async()=>{await f?.close();});
 it.each(["foreign_agent_bundle","foreign_agent_plan","agent_not_started","foreign_agent_approval","foreign_work","foreign_scope","foreign_root","foreign_request","forged_tag","lost_task_bound","parent_lineage","workspace_lineage","journal_lineage","pending_planning","newer_planning","newer_approval","wrong_original_policy","wrong_fresh_policy","unknown_operation","cancelled_operation","provider_unknown","foreign_run","running_run"] as const)("refuses %s while the other original proofs remain present",change=>{
  const p=structuredClone(original),operation=p.state.operations[0]!;
  switch(change){
   case"foreign_agent_bundle":p.agent.bundle!.context_digest="e".repeat(64);break;
   case"foreign_agent_plan":p.agent.bundle!.plan_id=`pln_${"b".repeat(32)}`;break;
   case"agent_not_started":p.agent.status="cancelled";delete p.agent.pipeline_task_id;break;
   case"foreign_agent_approval":p.agent.approval_id="foreign_approval";break;
   case"foreign_work":p.grant.document.id="work_foreign";break;
   case"foreign_scope":p.current.output_policy="project";p.current.project_id=`project_${"b".repeat(26)}`;break;
   case"foreign_root":p.grant.original_owner.operation_id="foreign_admission";break;
   case"foreign_request":if(p.admission.source.kind==="approved_plan")p.admission.source.bundle.execution_request.input={};break;
   case"forged_tag":if(p.admission.source.kind==="approved_plan"){
    delete p.admission.source.planning_origin;
    p.admission.identity_digest=intentDigest(creationAdmissionIdentity(p.admission));p.grant.original_owner.identity_digest=p.admission.identity_digest;operation.authorization=creationAdmissionAuthorization(p.admission);
    p.admission.source.planning_origin="standalone";
   }break;
   case"lost_task_bound":if(p.admission.source.kind==="approved_plan")p.admission.source.planning_origin="task_bound";break;
   case"parent_lineage":p.admission.parent_allowance={schema_version:1,owner_id:"e".repeat(64),version:0,...p.admission.budget};break;
   case"workspace_lineage":p.admission.workspace_output_owner={schema_version:1,task_session_id:p.current.task_session_id,task_id:p.admission.task_id,original_sha256:"e".repeat(64)};break;
   case"journal_lineage":p.admission.intent_journal_revision=1;break;
   case"pending_planning":p.current.current_planning_operation_id=`task_session_operation_${"p".repeat(26)}`;break;
   case"newer_planning":p.current.agent_session_ids.push(`agt_${"b".repeat(32)}`);break;
   case"newer_approval":p.state.receipts.push({...p.state.receipts[0]!,operation_id:"approve_newer",revision:p.state.revision});break;
   case"wrong_original_policy":p.state.receipts.find(row=>row.operation_id.startsWith("approve_"))!.command_identity=intentDigest({mode:"interactive"});break;
   case"wrong_fresh_policy":p.state.session.execution_policy={schema_version:1,mode:"direct",submitted_input_revision:p.state.document.revision};break;
   case"unknown_operation":operation.status="unknown";operation.outcome={status:"unknown",provider_receipt:p.admission.task_id};break;
   case"cancelled_operation":operation.status="cancelled";operation.cancel_requested_at=now;break;
   case"provider_unknown":operation.provider_calls=[{id:"original_provider_call",capability:"video",provider_task_id:"task_provider_original",request_digest:"a".repeat(64),provider_snapshot_digest:"b".repeat(64),estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];break;
   case"foreign_run":p.run.origin={kind:"creation",task_session_id:`task_session_${"b".repeat(26)}`,operation_id:p.admission.operation_id};break;
   case"running_run":p.run.status="running";break;
  }
  if(change.endsWith("_lineage")){
   p.admission.identity_digest=intentDigest(creationAdmissionIdentity(p.admission));p.grant.original_owner.identity_digest=p.admission.identity_digest;operation.authorization=creationAdmissionAuthorization(p.admission);
  }
  // Each negative remains a legal contract value; rejection must come from its exact binding.
  taskSessionSchema.parse(p.current);taskRunSchema.parse(p.run);creationStateSchema.parse(p.state);creationAdmissionSchema.parse(p.admission);creationIntentGrantSchema.parse(p.grant);agentSessionSchema.parse(p.agent);
  expect(completedStandaloneApprovalProof(p.current,p.grant,p.admission,p.state,p.run,p.agent)).toBe(false);
 });
 it("never admits caller-supplied origin tags through the public approval decision",()=>{
  expect(()=>agentApprovalDecisionV1Schema.parse({...f.decision,planning_origin:"standalone"})).toThrow();
 });
 it.each(["agent","run"] as const)("keeps a missing %s on the final terminal re-read unknown",async missing=>{
  const load=f.entry.dependencies.tasks.loadRun,get=FileAgentSessionStore.prototype.get;let reads=0;
  const spy=missing==="run"
   ?vi.spyOn(f.entry.dependencies.tasks,"loadRun").mockImplementation(async id=>++reads===2?undefined:load(id))
   :vi.spyOn(FileAgentSessionStore.prototype,"get").mockImplementation(async function(this:FileAgentSessionStore,id:string){return ++reads===2?undefined:get.call(this,id);});
  try{await expect(canRetireStandaloneApproval(f.entry,original.current)).resolves.toBe(false);}finally{spy.mockRestore();}
 });
 it("detects cancellation arriving during the final terminal control re-read",async()=>{
  const load=f.entry.dependencies.tasks.loadRun;let reads=0;
  const spy=vi.spyOn(f.entry.dependencies.tasks,"loadRun").mockImplementation(async id=>{
   const run=await load(id);if(++reads===2)await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"cancel_during_proof",text:"The user cancelled future progression."});return run;
  });
  try{expect(await canRetireStandaloneApproval(f.entry,original.current)).toBe(false);}finally{spy.mockRestore();}
 });
 it("requires a successful current proof and rejects a subsequent user cancellation",async()=>{
  expect(completedStandaloneApprovalProof(original.current,original.grant,original.admission,original.state,original.run,original.agent)).toBe(true);
  await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"cancel_fresh_intent",text:"The user cancelled future progression."});
  expect(await canRetireStandaloneApproval(f.entry,original.current)).toBe(false);
 });
});
