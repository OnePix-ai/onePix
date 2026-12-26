import {expect,it,vi} from "vitest";
import {desktopAgentPlanningExecutionSchemas,validateDesktopAgentPlanningExecutionRequest} from "../../../../packages/node-engine/src/internal/utility/agent/planning-schemas.js";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {NativeSeriesChildEntry} from "../../../../packages/node-engine/src/internal/utility/series/child-entry.js";
it("registers the series schema on the actual desktop model planning path",async()=>{const f=await seriesProductionFixture();expect(desktopAgentPlanningExecutionSchemas).toHaveProperty("series-production");expect(validateDesktopAgentPlanningExecutionRequest("series-production" as never,f.input)).toBe(true);expect(NativeSeriesChildEntry).toBeTypeOf("function");});
it("accepts omitted host checkpoints in a planning draft and still rejects the draft for execution",async()=>{
 const {seriesProductionInputSchema}=await import("@onepix/application"),{input}=await seriesProductionFixture(["E1","E2"]),[first,second]=input.scripts;
 const {digest:_stateDigest,...state}=first!.context.input_state;
 const {input_state_digest:_firstOutlineDigest,...firstOutline}=first!.context.outline;
 const {input_state_digest:_secondOutlineDigest,...secondOutline}=second!.context.outline;
 const draft={...input,scripts:[{...first,context:{...first!.context,input_state:state,outline:firstOutline}},{...second,state_source:"predecessor",context:{...second!.context,input_state:undefined,outline:{...secondOutline,predecessor_episode_id:"E1"}}}]};
 expect(validateDesktopAgentPlanningExecutionRequest("series-production",draft)).toBe(true);
 expect(seriesProductionInputSchema.safeParse(draft).success).toBe(false);
});
import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FsArtifactStore,TaskResourceStore,FileTaskMetadataInitializer} from "@onepix/persistence";
import {DesktopCreationEntry} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-service.js";
import {NativeSeriesPlanStore} from "../../../../packages/node-engine/src/internal/utility/series/plan-store.js";
import {NativeSeriesChildAuthority} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-series-proof.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {seriesCreationDocumentSchema,pipelineRequestSchema,seriesRunNodeSchema,type TaskRunV1} from "@onepix/domain";
import {productionValueDigest,deriveSeriesChildRequest,seriesChildIdentity} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity,creationAdmissionSchema,creationIntentGrantSchema} from "@onepix/agent-contracts";
import {taskSessionPageViewSchema, taskSessionSummaryViewSchema} from "@onepix/contracts";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import {seriesChildFixture} from "../../../../packages/application/test/series-child-fixture.js";

it("reopens the original series checkpoint under the episode, child session, and task leases in that order",async()=>{
 const {input}=await seriesProductionFixture(["E1","E2"]);
 const parentId=`task_session_${"p".repeat(26)}`,childId=`task_session_${"c".repeat(26)}`,nodeId="episode_E1",taskId="task_episode_checkpoint";
 const original={task_id:"task_episode_parent",task_session_id:parentId,request:{pipeline_id:"series-production",input}} as unknown as import("@onepix/agent-contracts").CreationAdmissionV2;
 const reference={schema_version:1,task_id:original.task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)};
 const node=seriesRunNodeSchema.parse({id:nodeId,task_session_id:childId,task_id:taskId,pipeline_id:"short-drama",episode_id:"E1",
  operation_id:"recover_episode",work_id:"episode_work",plan:reference,request:reference,document:reference,input_snapshot:reference,
  status:"failed",cancel_requested:false,checkpoint_recovery:{checkpoint_digest:"b".repeat(64),failure_digest:"c".repeat(64)}});
 const trace:string[]=[];
 const host={
  dependencies:{
   withSeriesEpisodeIteration:async <T>(id:string,seriesId:string,episode:string,signal:AbortSignal,run:(active:AbortSignal)=>Promise<T>)=>{
    expect([id,seriesId,episode]).toEqual([parentId,input.series_id,nodeId]);trace.push("episode");return run(signal);
   },
   ownership:{
    withSession:async <T>(id:string,signal:AbortSignal,run:(active:AbortSignal)=>Promise<T>)=>{
     expect(id).toBe(childId);trace.push("session");return run(signal);
    },
    withTask:async <T>(id:string,signal:AbortSignal,run:(active:AbortSignal)=>Promise<T>)=>{
     expect(id).toBe(taskId);trace.push("task");return run(signal);
    },
   },
   tasks:{loadRun:async()=>({status:"failed"})},
  },
  startSeriesChild:async (_root:string,_plan:unknown,id:string,_signal:AbortSignal,checkpoint:boolean)=>{
   expect([id,checkpoint]).toEqual([nodeId,true]);trace.push("start");
  },
 };
 const children=new NativeSeriesChildEntry({
  entry:()=>host,
  checkpointRecovery:{
   canResumeCheckpoint:async()=>{trace.push("verify");return true;},
   reopenCheckpoint:async()=>{trace.push("reopen");},
  },
 } as unknown as ConstructorParameters<typeof NativeSeriesChildEntry>[0]);
 vi.spyOn(children,"lookup").mockResolvedValue({status:"running"});
 await expect(children.recover(original,node,{} as never,new AbortController().signal)).resolves.toEqual({status:"running"});
 expect(trace).toEqual(["episode","session","task","verify","reopen","start"]);
});

it("updates both views after accepting the current episode output and ignores historical acceptance replays",async()=>{
 const child=`task_session_${"c".repeat(26)}`,parent=`task_session_${"p".repeat(26)}`;
 const record=vi.fn().mockResolvedValueOnce({current:false}).mockResolvedValue({current:true});
 const acceptCurrentEpisode=vi.fn().mockResolvedValue(parent);
 const service=new CreationTaskSessionService({entry:{sessions:{get:async()=>({document:{work_kind:"video"}})},dependencies:{assessments:{record}}},seriesAdoption:{acceptCurrentEpisode}} as never);
 const publish=vi.spyOn(service as unknown as {publish(id:string):Promise<unknown>},"publish").mockResolvedValue(undefined);
 const request={schema_version:1 as const,task_session_id:child,operation_id:`task_session_operation_${"a".repeat(26)}`,
  expected_revision:1,document_revision:1,report_id:"episode_quality",subject_digest:"a".repeat(64),verdict:"pass" as const};
 await service.creationAssessment(request);
 expect(acceptCurrentEpisode).not.toHaveBeenCalled();
 expect(publish.mock.calls.map(([id])=>id)).toEqual([child]);
 publish.mockClear();
 await service.creationAssessment(request);
 expect(acceptCurrentEpisode).toHaveBeenCalledExactlyOnceWith(child,expect.any(AbortSignal));
 expect(publish.mock.calls.map(([id])=>id)).toEqual([parent,child]);
});

it("uses the actual Controller, pinned snapshot and immutable native child identity without resubmitting a running child",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-series-entry-"))),signal=new AbortController().signal;
 try{const seed=await assetHostFixture(),f=await seriesProductionFixture(),tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),clock={now:()=>new Date("2026-10-21T00:00:00Z")},artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),rootTask=`task_${"r".repeat(26)}`,snapshots=new Map([[rootTask,seed.f.snapshot]]);let starts=0,children:NativeSeriesChildEntry;
 const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts,series:{prepare:(...args)=>children.prepare(...args),verify:(...args)=>children.verify(...args)},savedSnapshots:{loadForTask:async id=>snapshots.get(id)},snapshots:{retainForTasks:async(ids,_scope,options)=>({snapshot:options?.recoverySnapshot as typeof seed.f.snapshot,activate:async()=>{for(const id of ids)snapshots.set(id,options!.recoverySnapshot as typeof seed.f.snapshot);},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{starts++;const accepted=(async()=>{const now=clock.now().toISOString(),run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options!.origin,provider_invocation_scope:"direct" as const,created_at:now,updated_at:now};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"project",project_id:f.input.manifest.project_id}});})();return{accepted,completion:accepted};}}});
 await workspaces.create({schema_version:1,task_id:rootTask,display_title:"约定",output_policy:"project",project_id:f.input.manifest.project_id,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});const rootSession=await entry.bind(rootTask,(await workspaces.load(rootTask))!),document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},artifacts:[],resource_bindings:[],series:{}});f.input.work={id:document.id,revision:0,digest:await productionValueDigest(document)};
 await entry.controller.startDirect({task_id:rootTask,task_session_id:rootSession,operation_id:"series_root",scope:"project",project_id:f.input.manifest.project_id,input_revision:0,document,resource_catalog_revision:0,resources:[],models:[],provider_snapshot:seed.f.admission.provider_snapshot,budget:{max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"},request:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:f.input})});
 const original=(await entry.originalAdmission(rootTask))!,fixture=await seriesChildFixture({task_id:rootTask,operation_id:original.operation_id,identity_digest:original.identity_digest,admission_digest:await productionValueDigest(original),provider_snapshot_digest:original.provider_snapshot!.digest,allowance_owner_id:creationAdmissionAuthorization(original).parent_allowance.owner_id}),stage=new NativeProductionStageStore({artifacts,admission:original,originalAdmission:id=>entry.originalAdmission(id)}),plans=new NativeSeriesPlanStore({task_id:rootTask,resources,stages:stage,authorize:async()=>{}});for(const [ref,value]of [[fixture.execution.nodes[0]!.request,fixture.request],[fixture.execution.nodes[0]!.document,fixture.document]] as const){const actual=await resources.putJson(rootTask,value,signal);Object.assign(ref,actual);}const {digest:_old,...body}=fixture.execution;const {sealSeriesExecutionPlan}=await import("@onepix/application"),plan=await plans.retain(await sealSeriesExecutionPlan(body),signal),authority=new NativeSeriesChildAuthority({originalAdmission:id=>entry.originalAdmission(id),readPlan:(_root,_id,active,reference)=>plans.readOriginal(reference!,active),readJson:(ref,active)=>plans.readJson(ref,active)});
 let active=true;children=new NativeSeriesChildEntry({entry:()=>entry,resources,plans:()=>plans,authority,authorizeRoot:async()=>{if(!active)throw Error("Original root stopped");}});const derived=await deriveSeriesChildRequest({plan:plan.value,node_id:"shared_assets",request:fixture.request,document:fixture.document}),node=seriesRunNodeSchema.parse({...plan.value.nodes[0]!,task_id:derived.task_id,task_session_id:derived.task_session_id,operation_id:derived.operation_id,work_id:derived.work_id,request:plan.value.nodes[0]!.request,document:plan.value.nodes[0]!.document,plan:plan.reference,status:"dispatched",cancel_requested:false});
 expect((await children.dispatch(original,node,derived,signal)).status).toBe("running");expect(starts).toBe(2);expect((await entry.originalAdmission(node.task_id))!.source.kind).toBe("series_child");expect((await entry.sessions.get(node.task_session_id))!.document.work_kind).toBe("asset_preparation");expect((await children.recover(original,node,derived,signal)).status).toBe("running");expect(starts).toBe(2);active=false;await expect(children.recover(original,node,derived,signal)).rejects.toThrow("Original root stopped");expect(starts).toBe(2);

 const child = (await entry.originalAdmission(node.task_id))!;
 const childState = (await entry.sessions.get(node.task_session_id))!;
 const childMetadataForIntent = (await metadata.get(node.task_session_id))!;
 expect(childState.parent_allowance?.owner_id).toBe(creationAdmissionAuthorization(original).allowance_owner_digest);
 expect(childState.parent_allowance?.owner_id).not.toBe(child.identity_digest);
 const composition = {schema_version:3 as const,source_selections:{knowledge:[],skills:[]}};
 const {max_cost_microunits:_cost,...authorizationBudget} = child.budget;
 const intentInput = {
  operation_id:"edit_series_child", user_event_id:"edit_series_child", request_digest:"a".repeat(64),
  original_owner:{source:"admission" as const, operation_id:child.operation_id, identity_digest:child.identity_digest},
  original_metadata:childMetadataForIntent, task_session_id:child.task_session_id, scope:child.scope, project_id:child.project_id,
  kind:"agent" as const, display_title:childMetadataForIntent.display_title, output_policy:childMetadataForIntent.output_policy,
  agent_composition:composition, initial_message:"Continue editing this child", document:childState.document,
  creation_authorization:{schema_version:1 as const, execution_policy:{mode:"plan_review" as const}, capabilities:["creation.compose"], budget:authorizationBudget},
  execution_policy:{schema_version:1 as const, mode:"plan_review" as const, approved_plan_revision:null},
  resource_catalog_revision:childState.session.resource_catalog_revision, resources:[], models:[], budget:child.budget,
 };
 const intent = creationIntentGrantSchema.parse({...intentInput, schema_version:2, created_at:clock.now().toISOString(), identity_digest:await productionValueDigest(intentInput)});
 const call = {task_session_id:child.task_session_id, call_id:"child_edit_model", request_digest:"b".repeat(64)};
 const modelCall = {...call, kind:"main" as const, model_digest:"c".repeat(64), estimated_cost:{kind:"unknown" as const}};
 const unrelated = {...intent, original_owner:{...intent.original_owner, identity_digest:original.identity_digest}};
 await expect(entry.reserveModelCall(modelCall,unrelated)).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
 await entry.reserveModelCall(modelCall,intent);
 await entry.reserveToolCall({...call, call_id:"child_edit_tool"},intent);
 const accounted = (await entry.sessions.get(child.task_session_id))!;
 expect(accounted.parent_allowance).toEqual(childState.parent_allowance);
 expect(accounted.model_calls).toMatchObject([{call_id:modelCall.call_id, request_digest:modelCall.request_digest, kind:"main"}]);
 expect(accounted.tool_calls).toMatchObject([{call_id:"child_edit_tool"}]);

 active=true;
 const childRun=(await tasks.loadRun(node.task_id))!;
 const error={code:"PROVIDER_REJECTED" as const,message:"Original provider rejected request",retryable:false};
 await tasks.saveRun({...childRun,status:"failed",error});
 await expect(children.lookup(original,node,derived,signal)).resolves.toEqual({status:"failed",reason:"PROVIDER_REJECTED"});
 const loadRun=tasks.loadRun.bind(tasks);
 tasks.loadRun=async id=>id===node.task_id?{...childRun,pipeline_id:"short-drama",status:"failed",error:{...error,retryable:true}}:loadRun(id);
 await expect(children.lookup(original,node,derived,signal)).rejects.toThrow("series_child_original_run");
 tasks.loadRun=loadRun;

 const unexpected = async () => { throw Error("Task list must not invoke planning"); };
 const service = new CreationTaskSessionService({
  entry, metadata, clock,
  planner: { approve: unexpected, cancel: unexpected, get: unexpected, plan: unexpected, recoverGenerate: unexpected, reject: unexpected },
 });
 const leaseTrace: string[] = [];
 const owner = {
  async withSession<T>(id: string, active: AbortSignal, operation: (signal: AbortSignal) => Promise<T>) {
   leaseTrace.push(id);
   return operation(active);
  },
 };
 const editing = new CreationTaskSessionService({...service.dependencies, ownership:owner as NonNullable<typeof service.dependencies.ownership>});
 const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
 const edit = vi.spyOn(editing as unknown as {creationEditOwned(request:{task_session_id:string}): Promise<unknown>}, "creationEditOwned").mockImplementation(async request=>{
  if (request.task_session_id === rootSession) {
   entered.resolve();
   await release.promise;
  }
 });
 try {
  const first = editing.creationEdit({task_session_id:rootSession} as Parameters<typeof editing.creationEdit>[0],signal);
  await entered.promise;
  await editing.creationEdit({task_session_id:node.task_session_id} as Parameters<typeof editing.creationEdit>[0],signal);
  expect(leaseTrace).toEqual([expect.any(String), rootSession, expect.any(String), node.task_session_id]);
  expect(leaseTrace[2]).not.toBe(leaseTrace[0]);
  release.resolve();
  await first;
  expect(leaseTrace[0]).not.toBe(rootSession);
  expect(edit).toHaveBeenCalledTimes(2);
 } finally { release.resolve(); edit.mockRestore(); }

 const parentState = (await entry.sessions.get(rootSession))!;
 let versionDigest = "a".repeat(64);
 entry.dependencies.seriesIterationBaselines = {read:async()=>[{
  episode_id:"E1",task_id:node.task_id,work:{id:node.work_id,revision:1,digest:versionDigest},
 } as never]};
 const planningAttempt = {schema_version:2 as const,operation_id:"planned_family_version",task_session_id:rootSession,scope:"project" as const,
  project_id:parentState.session.project_id,document:parentState.document,input_revision:parentState.document.revision,
  aggregate_revision:parentState.revision,metadata_revision:(await metadata.get(rootSession))!.revision,
  resource_catalog_revision:parentState.session.resource_catalog_revision,journal_revision:(await entry.journal.readHead(rootSession))?.revision??null,
  request_digest:"c".repeat(64),created_at:clock.now().toISOString(),series_iteration_digest:(await entry.readSeriesIteration(parentState))!.digest};
 try {
  await expect(entry.planningOriginCurrent(planningAttempt)).resolves.toBe(true);
  versionDigest = "b".repeat(64);
  await expect(entry.planningOriginCurrent(planningAttempt)).resolves.toBe(false);
 } finally { delete entry.dependencies.seriesIterationBaselines; }

 const listProject = () => service.list({ schema_version: 1, project_id: f.input.manifest.project_id });
 const nextRootRun = `task_${"n".repeat(26)}`;
 await entry.bind(nextRootRun, { ...(await workspaces.load(rootTask))!, task_id: nextRootRun }, rootSession);
 const rootMetadata = (await metadata.get(rootSession))!;
 const childMetadata = (await metadata.get(node.task_session_id))!;
 const unrelatedSession = `task_session_${"u".repeat(26)}`;
 expect(await metadata.save({ ...childMetadata, task_session_id: unrelatedSession, revision: 0, run_task_ids: [] }, null)).toBe(true);

 const { items } = await listProject();
 expect(items.find(item => item.task_session_id === rootSession)).toMatchObject({ latest_run: { task_id: nextRootRun } });
 expect(items.find(item => item.task_session_id === node.task_session_id)).toMatchObject({
  parent_task_session_id: rootSession, series_child: {kind:"shared-assets"},
 });
 expect(items.filter(item => item.parent_task_session_id !== undefined).map(item => item.task_session_id)).toEqual([node.task_session_id]);

 // Continuing a child in the editor changes the session kind and appends new runs.
 const nextChildRun = `task_${"m".repeat(26)}`;
 expect(await metadata.save({
  ...childMetadata, kind: "agent", phase: "conversing", revision: childMetadata.revision + 1,
  run_task_ids: [...childMetadata.run_task_ids, nextChildRun],
 }, childMetadata.revision)).toBe(true);
 const promoted = (await listProject()).items.find(item => item.task_session_id === node.task_session_id);
 expect(promoted).toMatchObject({ kind: "agent", latest_run: { task_id: nextChildRun }, parent_task_session_id: rootSession });

 expect(await metadata.remove(rootSession, rootMetadata.revision)).toBe(true);
 const orphan = (await listProject()).items.find(item => item.task_session_id === node.task_session_id);
 expect(orphan).toBeDefined();
 expect(orphan?.series_child).toEqual({kind: "shared-assets"});
 expect(orphan).not.toHaveProperty("parent_task_session_id");
 expect(starts).toBe(2);
 }finally{await rm(root,{recursive:true,force:true});}
},120000);

it("projects retained versions of just the same episode under the same series task", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-series-versions-")));
  try {
    const project_id = `project_${"p".repeat(26)}`;
    const parentSessionId = `task_session_${"r".repeat(26)}`;
    const otherParentSessionId = `task_session_${"o".repeat(26)}`;
    const at = "2026-10-21T00:00:00Z";
    const clock = {now: () => new Date(at)};
    const metadata = new FileTaskSessionStore(root);
    const runs = new Map<string, TaskRunV1>();
    const unexpected = async () => { throw Error("Display reads must not start work"); };
    const entry = new DesktopCreationEntry({
      root, clock, metadata,
      tasks: {loadRun: async id => runs.get(id), loadMetadata: async () => undefined},
      workspaces: {load: unexpected},
      artifacts: {list: unexpected, get: unexpected},
      snapshots: {retainForTasks: unexpected},
      kernel: {cancel: unexpected, startWithAcceptance: () => { throw Error("Unexpected dispatch"); }},
    });
    const record = {schema_version: 1 as const, kind: "manual" as const, phase: "idle" as const,
      revision: 0, display_title: "同名", output_policy: "project" as const, project_id,
      created_at: at, updated_at: at, agent_session_ids: []};
    const series = async (key: string, task_session_id: string, series_id: string) => {
      const task_id = `task_${key.repeat(26)}`;
      const operation_id = `series_${key}`;
      const document = seriesCreationDocumentSchema.parse({schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
        brief: {title: "约定", objective: "分集", language: "zh"}, artifacts: [], resource_bindings: [], series: {}});
      const request = pipelineRequestSchema.parse({schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
        input: {series_id, requested_episode_ids: ["E1", "E2"]}});
      const original = creationAdmissionSchema.parse({schema_version: 2, task_id, task_session_id, operation_id, scope: "project",
        project_id, document, input_revision: 0, resource_catalog_revision: 0, resources: [], models: [], request,
        source: {kind: "direct"}, budget: {max_calls: null, max_cost_microunits: 0}, estimated_cost: {kind: "unknown"},
        intent_journal_revision: null, admitted_at: at, input_digest: await productionValueDigest(request), identity_digest: "0".repeat(64)});
      const admitted = await entry.admissions.save({...original, identity_digest: await productionValueDigest(creationAdmissionIdentity(original))});
      runs.set(task_id, {schema_version: 1, task_id, pipeline_id: "series-production", pipeline_version: "1.0.0", status: "completed",
        origin: {kind: "creation", task_session_id, operation_id}, provider_invocation_scope: "direct", created_at: at, updated_at: at});
      return admitted;
    };
    const episode = async (parent: Awaited<ReturnType<typeof series>>, episodeId: string, display_title = record.display_title) => {
      const node_id = `episode_${(await productionValueDigest(episodeId)).slice(0,40)}`;
      const {work_id, ...identity} = await seriesChildIdentity(parent.identity_digest, node_id);
      const document = {...creationFixture(), id: work_id};
      const request = pipelineRequestSchema.parse({schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: {}});
      const original = creationAdmissionSchema.parse({ ...parent, ...identity, document, request,
        source: {kind: "series_child", execution_policy: {schema_version: 1, mode: "direct", submitted_input_revision: 0}},
        series_parent: {task_id: parent.task_id, operation_id: parent.operation_id, identity_digest: parent.identity_digest, node_id,
          plan: {schema_version: 1, task_id: parent.task_id, id: `res_${"p".repeat(26)}`, digest: "a".repeat(64)}},
        input_digest: await productionValueDigest(request), identity_digest: "0".repeat(64),
      });
      await entry.admissions.save({...original, identity_digest: await productionValueDigest(creationAdmissionIdentity(original))});
      expect(await metadata.save({...record, display_title, task_session_id: identity.task_session_id, run_task_ids: [identity.task_id]}, null)).toBe(true);
      runs.set(identity.task_id, {...runs.get(parent.task_id)!, task_id:identity.task_id, pipeline_id:"short-drama",
        origin:{kind:"creation", task_session_id:identity.task_session_id, operation_id:identity.operation_id}});
      return {...identity, node_id, work_id};
    };
    const firstRoot = await series("a", parentSessionId, "series_A");
    const secondRoot = await series("b", parentSessionId, "series_A");
    const otherSeries = await series("c", parentSessionId, "series_B");
    const otherParent = await series("d", otherParentSessionId, "series_A");
    expect(await metadata.save({...record, task_session_id: parentSessionId,
      run_task_ids: [firstRoot.task_id, secondRoot.task_id, otherSeries.task_id]}, null)).toBe(true);
    expect(await metadata.save({...record, task_session_id: otherParentSessionId, run_task_ids: [otherParent.task_id]}, null)).toBe(true);
    const first = await episode(firstRoot, "E1", "只匹配早期标题");
    const second = await episode(secondRoot, "E1", "最新分集标题");
    await episode(otherSeries, "E1");
    await episode(otherParent, "E1");
    await episode(secondRoot, "E2");
    const service = new CreationTaskSessionService({entry, metadata, clock,
      projectExists: async key => key === project_id,
      planner: {approve: unexpected, cancel: unexpected, get: unexpected, plan: unexpected, recoverGenerate: unexpected, reject: unexpected},
    });

    const {items} = taskSessionPageViewSchema.parse(await service.list({schema_version: 1, project_id}));
    expect(items.find(item => item.task_session_id === first.task_session_id)).toMatchObject({
      parent_task_session_id: parentSessionId,
      series_child: {kind: "episode", series_id: "series_A", node_id: first.node_id, parent_run_ordinal: 1},
      latest_episode: {task_session_id: second.task_session_id, display_title: "最新分集标题",
        series_child: {kind: "episode", parent_run_ordinal: 2}},
    });
    expect(items.find(item => item.task_session_id === second.task_session_id)).toMatchObject({
      series_child: {kind: "episode", series_id: "series_A", node_id: first.node_id, parent_run_ordinal: 2},
    });
    expect(items.find(item => item.task_session_id === second.task_session_id)).not.toHaveProperty("latest_episode");
    const oldest = items.find(item => item.task_session_id === first.task_session_id)!;
    expect(taskSessionSummaryViewSchema.safeParse({...oldest,
      latest_episode: {...oldest.latest_episode, parent_task_session_id: otherParentSessionId},
    }).success).toBe(false);
    const search = await service.list({schema_version: 1, project_id, search: "只匹配早期标题"});
    expect(search.items.map(item => [item.task_session_id, item.latest_episode?.task_session_id]))
      .toEqual([[first.task_session_id, second.task_session_id]]);
    const page = await service.list({schema_version: 1, project_id, page_size: 1});
    expect(page.next_cursor).toBe(page.items[0]!.task_session_id);
    const read = (task_session_id: string) => service.get({schema_version: 1, task_session_id});
    for (const current of [first, second]) {
      expect(await read(current.task_session_id)).toMatchObject({
        parent_task_session_id: parentSessionId,
        series_episode_versions: [{task_session_id: first.task_session_id}, {task_session_id: second.task_session_id}],
        runs: [{task_id: current.task_id, ordinal: 1, selected: true}],
      });
    }
    const parent = (await metadata.get(parentSessionId))!;
    const archive = {schema_version:1 as const, task_session_id:parentSessionId, archived:true,
      expected_revision:0, idempotency_key:`task_session_operation_${"a".repeat(26)}`};
    const finished = runs.get(first.task_id)!;
    runs.set(first.task_id, {...finished, status:"running"});
    await expect(service.update(archive)).rejects.toMatchObject({code:"EXECUTION_BUSY"});
    expect(await metadata.get(parentSessionId)).toEqual(parent);
    runs.set(first.task_id, finished);
    const { FileSeriesConversationQueue } = await import("@onepix/persistence");
    const input = {kind:"send" as const, request:{schema_version:1 as const, task_session_id:second.task_session_id,
      expected_revision:0, idempotency_key:`task_session_operation_${"z".repeat(26)}`, message:"Check this episode"}};
    const queue = new FileSeriesConversationQueue(root, () => input);
    const pending = await queue.put({schema_version:1, family_id:parentSessionId, operation_id:input.request.idempotency_key,
      created_at:at, work_id:second.work_id, request:input, status:"queued"});
    await expect(service.update(archive)).rejects.toMatchObject({code:"EXECUTION_BUSY"});
    expect(await queue.save(pending,{...pending, status:"cancelled"})).toBe(true);
    const shotRequest = {schema_version:1 as const,task_session_id:second.task_session_id,creation_shots:{project_id}};
    expect((await service.get(shotRequest)).creation_shots).toBeDefined();
    expect((await service.update(archive)).archived_at).toBeDefined();
    await expect(service.get(shotRequest)).rejects.toThrow();
    await expect(service.send(input.request)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
    expect((await service.list({schema_version:1, project_id, search:"只匹配早期标题"})).items).toEqual([]);
    expect((await service.list({schema_version:1, project_id, archived:true})).items.map(item => item.task_session_id)).toEqual([parentSessionId]);
    expect((await service.list({schema_version:1, project_id})).items).toHaveLength(2);
    expect((await service.update({...archive, archived:false, expected_revision:1,
      idempotency_key:`task_session_operation_${"b".repeat(26)}`})).archived_at).toBeUndefined();
    expect((await service.get(shotRequest)).creation_shots).toBeDefined();
    expect((await service.list({schema_version:1, project_id})).items).toHaveLength(items.length);
    expect(await metadata.remove(first.task_session_id, 0)).toBe(true);
    expect(await read(second.task_session_id)).toMatchObject({series_episode_versions: [{task_session_id: second.task_session_id}]});
    expect(await metadata.remove(parentSessionId, 2)).toBe(true);
    expect(await read(second.task_session_id)).toMatchObject({series_episode_versions: []});
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}, 120000);

it.each([
 {source:{kind:"direct"},expected:{mode:"direct",submitted_input_revision:2}},
 {source:{kind:"approved_plan"},expected:{mode:"direct",submitted_input_revision:2}},
 {source:{kind:"stage",execution_policy:{mode:"interactive"}},expected:{mode:"interactive",auto_advance_through:"script"}},
 {source:{kind:"stage",execution_policy:{mode:"interactive",auto_advance_through:"brief"}},expected:{mode:"interactive",auto_advance_through:"script"}},
 {source:{kind:"stage",execution_policy:{mode:"interactive",auto_advance_through:"rough_cut"}},expected:{mode:"interactive",auto_advance_through:"rough_cut"}}
])("inherits the original native child review policy $source.kind without adding direct/approved confirmations",async({source,expected})=>{const {nativeSeriesChildPolicy}=await import("../../../../packages/node-engine/src/internal/utility/series/child-entry.js");expect(nativeSeriesChildPolicy({source} as never,2)).toEqual({schema_version:1,...expected});});
