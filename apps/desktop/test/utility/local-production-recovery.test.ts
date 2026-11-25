import {expect,it,vi} from "vitest";
import {creationAdmissionIdentity,creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {CreationOperationService} from "@onepix/application";
import {FsArtifactStore} from "@onepix/persistence";
import {createLocalProductionRecovery,createLocalProductionFence} from "../../../../packages/node-engine/src/internal/utility/task-session/local-production-recovery.js";
import type {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {finalTimingFixture,digest} from "./final-production-timing-fixture.js";
async function fixture(project=false){
 const project_id=`project_${"p".repeat(26)}`,binding=project?{project_id}:{};
 const f=await finalTimingFixture();f.run.status="failed";const operation=f.state.operations[0]!;operation.status="failed";operation.outcome={status:"failed",provider_receipt:f.taskId};
 if(project){f.admission.scope="project";f.admission.project_id=project_id;f.state.session.scope="project";f.state.session.project_id=project_id;}
 const snapshot={snapshot_id:f.admission.provider_snapshot!.id};f.admission.provider_snapshot!.digest=digest(snapshot);f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));operation.authorization=creationAdmissionAuthorization(f.admission);operation.provider_calls!.forEach(call=>{call.provider_snapshot_digest=digest(snapshot);});
 const metadata={kind:"manual",output_policy:"global",...binding},head={revision:0},phase=vi.fn(async()=>f.state.production_phase!.production!);
 const entry={recoveryAdmission:()=>({signal:new AbortController().signal,verify:f.native}),originalAdmission:async()=>f.admission,sessions:{get:async()=>structuredClone(f.state),store:{}},journal:{readHead:async()=>head,visit:async()=>{}},dependencies:{tasks:{loadRun:async()=>f.run,loadMetadata:async()=>({created_at:f.run.created_at,input:f.admission.request.input})},metadata:{get:async()=>metadata},workspaces:{load:async()=>({output_policy:"global",...binding})},savedSnapshots:{loadForTask:async()=>snapshot},productionPhase:{verify:phase},clock:{now:()=>new Date()}}} as unknown as DesktopCreationEntry;
 const proof=vi.fn(async()=>({task_id:f.taskId,admission_digest:digest(f.admission),state_revision:f.state.revision,checkpoint_digest:digest(f.checkpoint),context_digest:digest(f.checkpoint.context),provider_calls_digest:digest(operation.provider_calls),work_digest:digest(f.state.document)})),fence=createLocalProductionFence();
 const service=vi.spyOn(CreationOperationService.prototype,"beginCompletedProviderRecovery").mockImplementation(async(_input,verify)=>{await verify(structuredClone(f.state),structuredClone(operation));if(operation.status==="failed"){f.state.revision++;operation.status="running";operation.outcome={status:"running",provider_receipt:f.taskId};}return structuredClone(operation);});
 const admit=vi.fn(async()=>{expect(()=>fence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");});
 const artifacts=new FsArtifactStore(f.options.tasksRoot,{now:()=>new Date("2026-10-19T00:00:00Z")});
 const recoveryOptions={entry:()=>entry,production:{verifyCompletedProduction:proof,admitLocalRepair:admit},artifacts};
 const recovery=createLocalProductionRecovery({...recoveryOptions,fence});
 return {...f,entry,operation,proof,fence,service,phase,recovery,recoveryOptions,artifacts,admit,finish:async()=>{service.mockRestore();await f.close();}};
}
it("reopens only the original complete local stage and fences every provider capability before worker resume",async()=>{const f=await fixture();try{const calls=structuredClone(f.operation.provider_calls);await f.recovery.resumeOwner(f.admission,new AbortController().signal);expect(f.operation.status).toBe("running");expect(f.operation.provider_calls).toEqual(calls);expect(f.service).toHaveBeenCalledOnce();expect(f.proof.mock.calls.length).toBeGreaterThanOrEqual(3);expect(()=>f.fence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");expect(()=>f.fence.assertProviderAllowed("task_other")).not.toThrow();}finally{await f.finish();}});
it("revalidates a stopped running owner after a crash without another state transition",async()=>{const f=await fixture();try{f.operation.status="running";f.operation.outcome={status:"running",provider_receipt:f.taskId};const revision=f.state.revision;await f.recovery.resumeOwner(f.admission,new AbortController().signal);expect(f.state.revision).toBe(revision);expect(()=>f.fence.assertProviderAllowed(f.taskId)).toThrow();}finally{await f.finish();}});
it.each(["unknown","cancelled","closed","intent","source"] as const)("rejects %s before reopening or installing a local-only grant",async defect=>{const f=await fixture();try{if(defect==="unknown")f.operation.provider_calls![0]!.status="unknown";if(defect==="cancelled")f.operation.cancel_requested_at=new Date().toISOString();if(defect==="closed")f.state.session.phase="completed";if(defect==="intent")f.phase.mockRejectedValue(Error("changed_intent"));if(defect==="source")f.proof.mockRejectedValue(Error("changed_source"));await expect(f.recovery.resumeOwner(f.admission,new AbortController().signal)).rejects.toBeDefined();expect(f.service).not.toHaveBeenCalled();expect(()=>f.fence.assertProviderAllowed(f.taskId)).not.toThrow();}finally{await f.finish();}});
it("refuses a post-CAS source change without granting local execution",async()=>{const f=await fixture();try{f.proof.mockImplementation(async()=>{if(f.operation.status==="running")throw Error("changed_after_cas");return {task_id:f.taskId,admission_digest:digest(f.admission),state_revision:f.state.revision,checkpoint_digest:digest(f.checkpoint),context_digest:digest(f.checkpoint.context),provider_calls_digest:digest(f.operation.provider_calls),work_digest:digest(f.state.document)};});await expect(f.recovery.resumeOwner(f.admission,new AbortController().signal)).rejects.toThrow("changed_after_cas");expect(()=>f.fence.assertProviderAllowed(f.taskId)).not.toThrow();}finally{await f.finish();}});

it("grants finite repair only after full post-CAS proof and activation of the provider fence",async()=>{const f=await fixture();try{await f.recovery.resumeOwner(f.admission,new AbortController().signal);expect(f.admit).toHaveBeenCalledExactlyOnceWith(f.taskId,expect.any(AbortSignal));expect(f.proof.mock.calls.length).toBeGreaterThanOrEqual(3);}finally{await f.finish();}});

it("resumes local production for a project task with global output",async()=>{const f=await fixture(true);try{await f.recovery.resumeOwner(f.admission,new AbortController().signal);expect(f.operation.status).toBe("running");expect(()=>f.fence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");}finally{await f.finish();}});

async function dramaFixture(source: "approved_plan" | "stage") {
 const f = await fixture();
 const { admission, state, operation } = f;
 const policy = source === "approved_plan"
  ? { schema_version: 1 as const, mode: "plan_review" as const, approved_plan_revision: 3 }
  : { schema_version: 1 as const, mode: "interactive" as const };
 admission.source = (source === "approved_plan" ? { kind: source, plan_revision: 3 } :
  { kind: source, execution_policy: policy, authorization: { kind: "initialization", approved_plan_revision: null } }) as CreationAdmissionV2["source"];
 if ("kind" in admission.request) throw Error("Expected native original");
 admission.request.pipeline_id = "short-drama";
 f.run.pipeline_id = "short-drama";
 state.session.execution_policy = policy;
 admission.input_digest = digest(admission.request);
 admission.identity_digest = digest(creationAdmissionIdentity(admission));
 operation.input_digest = admission.input_digest;
 operation.authorization = creationAdmissionAuthorization(admission);
 operation.capability = "short-drama";
 const call = operation.provider_calls!.find(row => row.capability === "video")!;
 const resolve = f.options.resources.resolve;
 const raw = JSON.parse(new TextDecoder().decode((await resolve(call.result_ref!, new AbortController().signal)).bytes));
 const result = { ...raw, provider_snapshot_digest: call.provider_snapshot_digest };
 call.result_ref = f.resource(result, "j");
 operation.provider_calls = [call];
 const verifyResume = vi.fn(async () => {});
 Object.assign(f.entry.dependencies, {
  metadata: { get: async () => ({ kind: "agent", output_policy: "global", run_task_ids: [f.taskId] }) },
  inputs: { resolve },
  approved: { verifyResume },
 });
 Object.assign(f.entry.sessions.store, { getDocument: async () => admission.document });
 return { ...f, call, result, verifyResume };
}

it.each(["approved_plan", "stage"] as const)("verifies the original %s short-drama media result before fencing its local tail", async source => {
 const f = await dramaFixture(source);
 try {
  await f.recovery.resumeOwner(f.admission, new AbortController().signal);
  expect(f.operation.status).toBe("running");
  expect(f.proof.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(f.verifyResume).toHaveBeenCalledTimes(source === "approved_plan" ? 3 : 0);
  expect(f.admit).not.toHaveBeenCalled();
  expect(() => f.fence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");
 } finally { await f.finish(); }
});

it.each(["completed", "foreign-scope", "foreign-snapshot", "changed-resource-digest", "unsettled-submit", "unterminated-collection"] as const)(
 "authenticates an original Workflow submission and terminal collection for local recovery (%s)", async disposition => {
  const f = await dramaFixture("approved_plan"), signal = new AbortController().signal;
  try {
   const call = { ...f.call, id: `provider_${"d".repeat(48)}`, capability: "workflow" as const, request_digest: "e".repeat(64) };
   const receipt = { ...f.result, call_id: call.id, request_digest: call.request_digest, output: {
    schema_version: 1, adapter: { id: "runninghub", version: "1.0.0" }, external_task_ref: "workflow_fixture_1", submitted_at: "2026-10-19T00:00:00Z",
   } };
   if (disposition === "foreign-scope") receipt.provider_task_id = `task_${"x".repeat(26)}`;
   if (disposition === "foreign-snapshot") receipt.provider_snapshot_digest = "f".repeat(64);
   if (disposition === "unsettled-submit") call.status = "unknown";
   if (disposition === "unterminated-collection") f.proof.mockRejectedValue(Error("workflow_terminal_missing"));
   call.result_ref = f.resource(receipt, "w");
   if (disposition === "changed-resource-digest") call.result_ref = { ...call.result_ref, digest: "f".repeat(64) };
   f.operation.provider_calls!.push(call);

   const pending = f.recovery.resumeOwner(f.admission, signal);
   if (disposition === "completed") {
    await expect(pending).resolves.toBeUndefined();
    expect(f.proof.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(f.service).toHaveBeenCalledOnce();
    expect(() => f.fence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");
   } else {
    await expect(pending).rejects.toThrow(disposition === "unterminated-collection" ? "workflow_terminal_missing" : "creation_local_production_recovery_denied");
    expect(f.service).not.toHaveBeenCalled();
    expect(() => f.fence.assertProviderAllowed(f.taskId)).not.toThrow();
   }
  } finally { await f.finish(); }
});

it("recovers the short-drama local-only delivery fence after restart without observing or replaying production",async()=>{
 const f=await dramaFixture("approved_plan"),signal=new AbortController().signal;
 try{
  await f.recovery.resumeOwner(f.admission,signal);
  expect((await f.artifacts.list(f.taskId)).map(row=>row.path)).toContain("production/stages/local-delivery-recovery.json");
  const freshFence=createLocalProductionFence(),fresh=createLocalProductionRecovery({...f.recoveryOptions,fence:freshFence});
  const proofCalls=f.proof.mock.calls.length;
  f.run.status="completed";
  expect(()=>freshFence.assertProviderAllowed(f.taskId)).not.toThrow();
  expect(await fresh.isLocalOnly(f.admission,signal)).toBe(true);
  expect(()=>freshFence.assertProviderAllowed(f.taskId)).toThrow("local_production_provider_forbidden");
  expect(()=>freshFence.assertProviderAllowed("task_other")).not.toThrow();
  expect(f.proof).toHaveBeenCalledTimes(proofCalls);
  expect(f.service).toHaveBeenCalledTimes(1);
 }finally{await f.finish();}
});

it.each(["foreign-snapshot", "wrong-request", "invalid-output", "changed-policy", "unknown-call"] as const)(
 "refuses short-drama local recovery with %s before reopening the ledger", async defect => {
 const f = await dramaFixture("approved_plan");
 try {
  if (defect === "foreign-snapshot") f.call.provider_snapshot_digest = "f".repeat(64);
  if (defect === "wrong-request") f.call.result_ref = f.resource({ ...f.result, request_digest: "e".repeat(64) }, "k");
  if (defect === "invalid-output") f.call.result_ref = f.resource({ ...f.result, output: {} }, "k");
  if (defect === "changed-policy") Object.assign(f.state.session.execution_policy, { approved_plan_revision: 4 });
  if (defect === "unknown-call") f.call.status = "unknown";
  await expect(f.recovery.resumeOwner(f.admission, new AbortController().signal)).rejects.toBeDefined();
  expect(f.service).not.toHaveBeenCalled();
  expect(f.proof).not.toHaveBeenCalled();
  expect(f.operation.status).toBe("failed");
  expect(() => f.fence.assertProviderAllowed(f.taskId)).not.toThrow();
 } finally { await f.finish(); }
});
