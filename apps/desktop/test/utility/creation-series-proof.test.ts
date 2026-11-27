import {expect,it} from "vitest";
import {creationAdmissionIdentity,creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {resourceRefSchema,seriesCreationDocumentSchema} from "@onepix/domain";
import {productionValueDigest,deriveSeriesChildRequest} from "@onepix/application";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {seriesChildFixture} from "../../../../packages/application/test/series-child-fixture.js";
import {NativeSeriesChildAuthority} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-series-proof.js";
it("reads the original parent and retained preparation before accepting a series child",async()=>{
 const seed=await assetHostFixture(),project_id=`project_${"p".repeat(26)}`,root=structuredClone(seed.f.admission);root.scope="project";root.project_id=project_id;root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_root_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},artifacts:[],resource_bindings:[],series:{}});root.request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:{schema_version:1,series_id:"series_A",requested_episode_ids:["E1","E2","E3"],max_input_bytes:32768,repair_limits:{local:2,paid_rounds:0,media_nodes:3}}};root.input_digest=await productionValueDigest(root.request);root.identity_digest=await productionValueDigest(creationAdmissionIdentity(root));
 const f=await seriesChildFixture({task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,admission_digest:await productionValueDigest(root),provider_snapshot_digest:root.provider_snapshot!.digest,allowance_owner_id:creationAdmissionAuthorization(root).parent_allowance.owner_id}),derived=await deriveSeriesChildRequest({plan:f.execution,node_id:"shared_assets",request:f.request,document:f.document}),planReference=await f.reference(f.execution),child={...structuredClone(root),...{task_id:derived.task_id,task_session_id:derived.task_session_id,operation_id:derived.operation_id,document:derived.document,request:derived.request,parent_allowance:creationAdmissionAuthorization(root).parent_allowance,series_parent:{task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,plan:planReference,node_id:derived.node_id}},input_digest:await productionValueDigest(derived.request)} as CreationAdmissionV2;child.source={kind:"series_child",execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:child.document.revision}};child.identity_digest=await productionValueDigest(creationAdmissionIdentity(child));const retained=new Map<string,unknown>([[f.execution.nodes[0]!.request.id,f.request],[f.execution.nodes[0]!.document.id,f.document]]),originals=new Map([[root.task_id,structuredClone(root)],[child.task_id,structuredClone(child)]]),authority=new NativeSeriesChildAuthority({originalAdmission:async task=>originals.get(task),readPlan:async()=>({reference:planReference,value:f.execution}),readJson:async reference=>retained.get(reference.id)});
 expect((await authority.resolve(child,new AbortController().signal)).identity_digest).toBe(root.identity_digest);
 for(const changed of [
  {...child,input_revision:child.input_revision+1},
  {...child,resource_catalog_revision:child.resource_catalog_revision+1},
  {...child,estimated_cost:{kind:"known" as const,microunits:42}},
 ]){
  changed.identity_digest=await productionValueDigest(creationAdmissionIdentity(changed));
  originals.set(child.task_id,changed);
  await expect(authority.resolve(changed,new AbortController().signal)).rejects.toThrow("series_child_derived_admission");
 }
 originals.set(child.task_id,child);
 await expect(authority.resolve({...child,request:{...child.request,pipeline_id:"standard"}} as never,new AbortController().signal)).rejects.toThrow();
 retained.set(f.execution.nodes[0]!.request.id,{...f.request,input:{...f.request.input,width:2048}});await expect(authority.resolve(child,new AbortController().signal)).rejects.toThrow("series_child_original_bytes");retained.set(f.execution.nodes[0]!.request.id,f.request);
 originals.set(root.task_id,{...root,identity_digest:"f".repeat(64)});await expect(authority.resolve(child,new AbortController().signal)).rejects.toThrow();
});
it("rejects an unverified series parent before reserving or dispatching a provider call",async()=>{
 const {fixture}=await import("./creation-provider-recovery-fixture.js"),{createCreationProviderAccounting}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.js"),f=fixture(),reference={schema_version:1 as const,task_id:`task_${"p".repeat(26)}`,id:`res_${"p".repeat(26)}`,digest:"a".repeat(64)};f.admission.series_parent={task_id:reference.task_id,operation_id:"root",identity_digest:"a".repeat(64),plan:reference as never,node_id:"E1"};f.admission.identity_digest=await productionValueDigest(creationAdmissionIdentity(f.admission));let dispatched=false;
 await expect(createCreationProviderAccounting({entry:()=>f.entry,resources:{} as never}).run({capability:"video",snapshot:f.snapshot,request:f.request},new AbortController().signal,async()=>{dispatched=true;return{};})).rejects.toThrow("creation_provider_series_parent_authority_missing");expect(dispatched).toBe(false);
});
it.each(["cancelled","failed"])("stops a series child when the independent root run is %s even if its operation projection is still running",async status=>{
 const {fixture}=await import("./creation-provider-recovery-fixture.js"),{createCreationProviderAccounting}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.js"),f=fixture(),child=f.admission,root=structuredClone(child);root.task_id=`task_${"z".repeat(26)}`;root.task_session_id=`task_session_${"z".repeat(26)}`;root.operation_id="series_root";root.input_revision=0;root.scope="project";root.project_id=`project_${"p".repeat(26)}`;root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},resource_bindings:[],artifacts:[],series:{}});root.request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:{series_id:"series_A"}};root.input_digest=await productionValueDigest(root.request);root.identity_digest=await productionValueDigest(creationAdmissionIdentity(root));
 child.scope=root.scope;child.project_id=root.project_id;child.series_parent={task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,plan:{schema_version:1,task_id:root.task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)} as never,node_id:"episode_E2"};child.parent_allowance=creationAdmissionAuthorization(root).parent_allowance;child.identity_digest=await productionValueDigest(creationAdmissionIdentity(child));f.state.session.scope=child.scope;f.state.session.project_id=child.project_id;f.state.operations[0]!.authorization=creationAdmissionAuthorization(child);
 const rootState=structuredClone(f.state);rootState.document=root.document;rootState.session.task_session_id=root.task_session_id;rootState.operations[0]={...rootState.operations[0]!,id:root.operation_id,capability:"series-production",document_revision:0,input_revision:0,input_digest:root.input_digest,authorization:creationAdmissionAuthorization(root),provider_calls:[]};rootState.parent_allowance=creationAdmissionAuthorization(root).parent_allowance;delete rootState.production_phase;
 f.entry.sessions.get=async id=>structuredClone(id===root.task_session_id?rootState:f.state);f.entry.sessions.store.get=async id=>structuredClone(id===root.task_session_id?rootState:f.state);f.entry.sessions.store.getDocument=async id=>id===root.task_session_id?root.document:child.document;f.entry.dependencies.tasks.loadRun=async task=>task===root.task_id?{...f.run,task_id:root.task_id,pipeline_id:"series-production",status,origin:{kind:"creation",operation_id:root.operation_id,task_session_id:root.task_session_id}} as never:f.run as never;f.entry.dependencies.tasks.loadMetadata=async task=>({created_at:f.run.created_at,input:task===root.task_id?root.request.input:child.request.input}) as never;f.entry.dependencies.workspaces.load=async()=>({output_policy:"project",project_id:root.project_id}) as never;
 f.entry.dependencies.metadata.get=async()=>({...f.metadata,output_policy:"project",project_id:root.project_id}) as never;
 let dispatched=false;await expect(createCreationProviderAccounting({entry:()=>f.entry,resources:{} as never,series:{resolve:async()=>root}}).run({capability:"video",snapshot:f.snapshot,request:f.request},new AbortController().signal,async()=>{dispatched=true;return{};})).rejects.toThrow("creation_provider_series_root_not_live");expect(dispatched).toBe(false);
});

it("uses the original episode repair allowance for a follow-up provider call", async () => {
  const {fixture} = await import("./creation-provider-recovery-fixture.js");
  const {createCreationProviderAccounting} = await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.js");
  const {seriesChildIdentity} = await import("@onepix/application");
  const f = fixture(false, true);
  const root: CreationAdmissionV2 = {
    ...f.admission, task_id: `task_${"p".repeat(26)}`, task_session_id: `task_session_${"p".repeat(26)}`, operation_id: "series_original_root",
    document: seriesCreationDocumentSchema.parse({schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
      brief: {title: "约定", objective: "分集", language: "zh"}, artifacts: [], resource_bindings: [], series: {}}),
    request: {schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0", input: {}},
  };
  root.input_digest = await productionValueDigest(root.request);
  root.identity_digest = await productionValueDigest(creationAdmissionIdentity(root));
  const proof = {
    task_id: root.task_id,
    operation_id: root.operation_id,
    identity_digest: root.identity_digest,
    plan: resourceRefSchema.parse({schema_version: 1, task_id: root.task_id, id: `res_${"p".repeat(26)}`, digest: "b".repeat(64)}),
    node_id: "episode_E2",
  };
  const originalIds = await seriesChildIdentity(proof.identity_digest, proof.node_id);
  const current = {...f.admission, task_session_id: originalIds.task_session_id};
  current.identity_digest = await productionValueDigest(creationAdmissionIdentity(current));
  const original = {
    ...current, task_id: originalIds.task_id, operation_id: originalIds.operation_id, series_parent: proof,
    source: {kind: "series_child" as const, execution_policy: {schema_version: 1 as const, mode: "direct" as const, submitted_input_revision: current.document.revision}},
    request: {schema_version: 1 as const, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: {}},
  };
  original.input_digest = await productionValueDigest(original.request);
  original.identity_digest = await productionValueDigest(creationAdmissionIdentity(original));
  f.entry.originalAdmission = async id => id === original.task_id ? original : current;
  f.entry.dependencies.tasks.loadRun = async () => ({...f.run, origin: {...f.run.origin, task_session_id: current.task_session_id}} as never);
  f.entry.dependencies.metadata.get = async () => ({...f.metadata, output_policy: "project", run_task_ids: [original.task_id, current.task_id]} as never);
  f.entry.dependencies.workspaces.load = async () => ({output_policy: "project", project_id: current.project_id}) as never;
  f.state.session.task_session_id = current.task_session_id;
  f.state.operations[0]!.authorization = creationAdmissionAuthorization(current);
  const signal = new AbortController().signal;
  const input = {capability: "video" as const, snapshot: f.snapshot, request: f.request};
  let dispatched = false;
  const dispatch = async () => {dispatched = true; return {};};
  await expect(createCreationProviderAccounting({entry: () => f.entry, resources: {} as never}).run(input, signal, dispatch))
    .rejects.toThrow("creation_provider_episode_revision_required");

  const rootState = structuredClone(f.state);
  rootState.document = root.document;
  rootState.session.task_session_id = root.task_session_id;
  rootState.parent_allowance = creationAdmissionAuthorization(root).parent_allowance;
  const binding = {attempt_id: "d".repeat(64), node_id: "video_S1"};
  const at = f.run.created_at;
  const saved = f.state.operations[0]!.provider_calls![0]!;
  rootState.operations[0] = {...rootState.operations[0]!, id: root.operation_id, input_digest: root.input_digest,
    capability: "series-production", status: "succeeded", outcome: {status: "succeeded", artifacts: []}, provider_receipt: root.task_id,
    authorization: creationAdmissionAuthorization(root), provider_calls: [{...saved, status: "succeeded", production_revision: binding,
      result_ref: resourceRefSchema.parse({...proof.plan, task_id: current.task_id})}]};
  rootState.production_revision_attempts = [{schema_version: 1, id: binding.attempt_id, status: "succeeded",
    request: {schema_version: 1, task_session_id: root.task_session_id, expected_revision: 0, operation_id: current.operation_id,
      action_id: current.operation_id, kind: "voice", change_digest: "c".repeat(64)}, request_digest: "f".repeat(64),
    scope: {root_task_id: root.task_id, work_id: root.document.id, parent_allowance_id: rootState.parent_allowance.owner_id,
      snapshot_digest: "b".repeat(64), paid_rounds_granted: 1, media_nodes: [binding.node_id],
      effect: {task_id: current.task_id, operation_id: current.operation_id, admission_digest: current.identity_digest}},
    created_at: at, updated_at: at}];
  rootState.production_repair_usage = {schema_version: 1, policy_digest: "a".repeat(64), paid_rounds_granted: 1,
    attempts: [{operation_id: current.operation_id, kind: "paid", input_digest: "f".repeat(64), media_nodes: [binding.node_id]}]};
  f.entry.sessions.get = async id => structuredClone(id === root.task_session_id ? rootState : f.state);
  f.entry.sessions.store.get = f.entry.sessions.get.bind(f.entry.sessions);
  f.entry.sessions.store.getDocument = async id => id === root.task_session_id ? root.document : current.document;
  const output = {retained: true};
  const resources = {resolve: async () => ({bytes: new TextEncoder().encode(JSON.stringify({schema_version: 1,
    kind: "creation-provider-result", call_id: saved.id, request_digest: saved.request_digest, provider_task_id: current.task_id,
    provider_snapshot_digest: saved.provider_snapshot_digest, output}))})};
  const accounting = createCreationProviderAccounting({entry: () => f.entry, resources: resources as never,
    revisions: {resolve: async () => ({owner: root, binding, verify: async () => {}})}});
  await expect(accounting.run(input, signal, dispatch)).resolves.toEqual(output);
  expect(dispatched).toBe(false);
  expect(f.save).not.toHaveBeenCalled();
});
