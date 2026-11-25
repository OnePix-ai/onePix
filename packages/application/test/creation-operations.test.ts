import { createHash } from "node:crypto";
import { mkdtemp, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { videoCreationDocumentSchema,resourceRefSchema } from "@onepix/domain";
import { CreationSessionService } from "../src/creation/session-service.js";
import { CreationOperationService, type CreationOperationAuthorization, type CreationOperationPort } from "../src/creation/operation-service.js";
import { canonicalCreationValue,type CreationStateV2,type CreationOperationV1,type CreationProviderCallV1 } from "../src/creation/contracts.js";
import { productionPlanSchema } from "../src/creation/production-plan.js";
import { FileCreationSessionStore } from "../../persistence/src/creation-session-store.js";
import { creationFixture } from "./creation-fixture.js";
const id = `task_session_${"a".repeat(26)}`;
const clock = {
  now: () => new Date("2026-09-07T00:00:00.000Z")
};
const roots: string[] = [];

async function failedLocalCall(){
 const f=await setup({submit:async()=>({status:"running",provider_receipt:"original",actual_cost_microunits:20})});
 f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0,cost_policy:{kind:"bounded",max_cost_microunits:0}});
 await f.operations.prepare(f.request);await f.operations.execute(await f.command());
 const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"original-local-call",provider_task_id:"task_original_provider",capability:"speech",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown" as const}},receipt=resourceRefSchema.parse({schema_version:1,task_id:call.provider_task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)});
 await f.operations.reserveProviderCall(call);await f.operations.settleProviderCall({task_session_id:id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:"failed",result_ref:receipt,actual_cost_microunits:0});
 return{...f,call,receipt};
}

it("retries only a host-proved local-unsent failure on its original call and debit",async()=>{
 const f=await failedLocalCall(),before=(await f.store.get(id))!,prior=before.operations[0]!.provider_calls![0]!,verify=vi.fn(async(state:CreationStateV2,operation:CreationOperationV1,call:CreationProviderCallV1)=>{expect(state.document).toEqual(before.document);expect(operation.id).toBe(f.call.operation_id);expect(call).toEqual(prior);});
 const result=await f.operations.reserveProviderCall(f.call,verify);
 expect(result).toEqual({dispatch:true,call:{...prior,status:"dispatched",updated_at:clock.now().toISOString()}});
 const after=(await f.store.get(id))!;expect(after.operations[0]!.provider_calls).toEqual([result.call]);expect(result.call.result_ref).toEqual(f.receipt);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.authorization).toEqual(before.operations[0]!.authorization);expect(after.operations[0]!.observed_cost_microunits).toBe(20);expect(verify).toHaveBeenCalledOnce();
 await expect(f.operations.reserveProviderCall(f.call,verify)).rejects.toThrow("creation_provider_outcome_unknown");
 await expect(f.operations.reserveProviderCall({...f.call,call_id:"new-debit"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 const output=resourceRefSchema.parse({...f.receipt,id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)});await f.operations.settleProviderCall({task_session_id:id,operation_id:f.call.operation_id,call_id:f.call.call_id,request_digest:f.call.request_digest,status:"succeeded",result_ref:output,actual_cost_microunits:5});
 expect((await f.store.get(id))!.operations[0]!.provider_calls).toHaveLength(1);expect(prior.result_ref).toEqual(f.receipt);expect(await f.operations.reserveProviderCall(f.call)).toMatchObject({dispatch:false,call:{result_ref:output}});
});

it.each(["unknown","dispatched","no-receipt","no-verifier","forged-proof"] as const)("does not retry a local failure with %s authority",async defect=>{
 const f=await failedLocalCall();
 if(defect==="unknown"||defect==="dispatched"||defect==="no-receipt"){const state=(await f.store.get(id))!,revision=state.revision,prior=state.operations[0]!.provider_calls![0]!;if(defect==="no-receipt")delete prior.result_ref;else prior.status=defect;state.revision++;await f.store.save(state,revision);}
 const before=(await f.store.get(id))!,verify=vi.fn(async()=>{throw Error("local_unsent_receipt_unverified");});
 await expect(f.operations.reserveProviderCall(f.call,defect==="no-verifier"?undefined:verify)).rejects.toThrow(defect==="forged-proof"?"local_unsent_receipt_unverified":"creation_provider_outcome_unknown");
 if(defect!=="forged-proof")expect(verify).not.toHaveBeenCalled();expect(await f.store.get(id)).toEqual(before);
});

it.each(["cancel","revoked","budget"] as const)("rechecks %s after trusted local-unsent verification",async defect=>{
 const f=await failedLocalCall(),before=(await f.store.get(id))!;
 await expect(f.operations.reserveProviderCall(f.call,async()=>{
  if(defect==="cancel")await f.operations.cancel(await f.command());
  if(defect==="revoked")f.setGrant(undefined);
  if(defect==="budget")f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:0,max_cost_microunits:100});
 })).rejects.toBeDefined();
 const after=(await f.store.get(id))!;expect(after.operations[0]!.provider_calls).toEqual(before.operations[0]!.provider_calls);if(defect==="cancel")expect(after.operations[0]!.status).toBe("cancelled");else expect(after).toEqual(before);
});

it("allows only one CAS winner to retry the same proved local-unsent reservation",async()=>{
 const f=await failedLocalCall(),ready=Promise.withResolvers<void>();let entered=0;
 const verify=async()=>{if(++entered===2)ready.resolve();await ready.promise;};
 const results=await Promise.allSettled([f.operations.reserveProviderCall(f.call,verify),f.operations.reserveProviderCall(f.call,verify)]);
 expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);expect(results.filter(result=>result.status==="rejected")).toHaveLength(1);expect((await f.store.get(id))!.operations[0]!.provider_calls).toHaveLength(1);
});

it("does not reuse an old unsent proof for a new failed outcome without a replacement receipt",async()=>{
 const f=await failedLocalCall(),verify=vi.fn(async()=>{});
 await f.operations.reserveProviderCall(f.call,verify);expect((await f.store.get(id))!.operations[0]!.provider_calls![0]!.result_ref).toEqual(f.receipt);
 await f.operations.settleProviderCall({task_session_id:id,operation_id:f.call.operation_id,call_id:f.call.call_id,request_digest:f.call.request_digest,status:"failed"});
 expect((await f.store.get(id))!.operations[0]!.provider_calls![0]!.result_ref).toBeUndefined();
 await expect(f.operations.reserveProviderCall(f.call,verify)).rejects.toThrow("creation_provider_outcome_unknown");expect(verify).toHaveBeenCalledOnce();
});
it("shares unique tool reservations across restarts without resetting or double charging",async()=>{
 const f=await setup({submit:async()=>({status:"unknown"})});
 const grant={scope:"global" as const,capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:null,max_tool_calls:2,max_cost_microunits:100};f.setGrant(grant);
 const input={task_session_id:id,call_id:"action_original",request_digest:"a".repeat(64)};
 await f.operations.reserveToolCall(input);await f.operations.reserveToolCall(input);
 const reopened=new CreationOperationService({store:f.store,clock,authorization:{resolve:async()=>grant},port:{id:"unused",supports_idempotency_lookup:true,submit:async()=>({status:"unknown"}),lookup:async()=>({status:"unknown"})}});
 await reopened.reserveToolCall({...input,call_id:"action_second"});
 await expect(reopened.reserveToolCall({...input,call_id:"action_third"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await f.store.get(id))!.tool_calls).toHaveLength(2);
 await expect(reopened.reserveToolCall({...input,request_digest:"b".repeat(64)})).rejects.toMatchObject({code:"OPERATION_ID_REUSED"});
});
it("atomically admits only the remaining task tool slot",async()=>{
 const f=await setup({submit:async()=>({status:"unknown"})});f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:null,max_tool_calls:1,max_cost_microunits:100});
 const results=await Promise.allSettled(["first","second"].map(call_id=>f.operations.reserveToolCall({task_session_id:id,call_id,request_digest:"a".repeat(64)})));
 expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);expect((await f.store.get(id))!.tool_calls).toHaveLength(1);
});
it("expands the task tool ceiling explicitly while preserving prior tool usage",async()=>{
 const f=await setup({submit:async()=>({status:"unknown"})});f.setGrant({scope:"global",capabilities:[],input_revision:0,approved_plan_revision:null,max_calls:null,max_tool_calls:1,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 await f.operations.reserveToolCall({task_session_id:id,call_id:"first",request_digest:"a".repeat(64)});
 const before=(await f.store.get(id))!;
 const expanded=await f.sessions.expandAllowance({task_session_id:id,operation_id:"expand_tools",expected_revision:before.revision,expected_allowance_version:0,max_calls:null,max_tool_calls:2,cost_policy:{kind:"unknown_allowed"}});
 expect(expanded.parent_allowance?.max_tool_calls).toBe(2);expect(expanded.tool_calls).toEqual(before.tool_calls);
 await f.operations.reserveToolCall({task_session_id:id,call_id:"second",request_digest:"a".repeat(64)});
 await expect(f.operations.reserveToolCall({task_session_id:id,call_id:"third",request_digest:"a".repeat(64)})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
});
afterEach(async () => {
  for(const root of roots.splice(0)) {
    if(process.env.ONEPIX_ASSET_EVIDENCE_ROOT)await cp(root,resolve(process.env.ONEPIX_ASSET_EVIDENCE_ROOT,root.split("/").pop()!),{recursive:true});
    await rm(root,{recursive:true,force:true});
  }
});

it("authorizes observation of the exact unknown video reservation without consuming another call", async () => {
  const f = await setup({ submit: async () => ({ status: "running", provider_receipt: "original" }) });
  f.setGrant({ scope: "global", capabilities: ["image.generate"], input_revision: 0, approved_plan_revision: null,
    max_calls: 1, max_cost_microunits: 100 });
  await f.operations.prepare(f.request); await f.operations.execute(await f.command());
  const call = { task_session_id: id, operation_id: f.request.operation_id, call_id: "original-video", provider_task_id: "task_original_video",
    capability: "video", request_digest: "c".repeat(64), provider_snapshot_digest: "d".repeat(64), estimated_cost: { kind: "known" as const, microunits: 0 } };
  await f.operations.reserveProviderCall(call);
  await f.operations.settleProviderCall({ task_session_id: id, operation_id: call.operation_id, call_id: call.call_id, request_digest: call.request_digest, status: "unknown" });
  const before = (await f.store.get(id))!;
  const observed = await f.operations.authorizeProviderCallRecovery(call, async () => {});
  expect(observed.id).toBe("original-video");
  expect(await f.store.get(id)).toEqual(before);
  await expect(f.operations.reserveProviderCall(call)).rejects.toThrow("creation_provider_outcome_unknown");
  await expect(f.operations.authorizeProviderCallRecovery({ ...call, request_digest: "e".repeat(64) }, async () => {})).rejects.toThrow();
});

it("reopens only the authenticated original stopped provider owner while preserving its receipt and costs", async () => {
  const f = await setup({ submit: async () => ({ status: "running", provider_receipt: "original", actual_cost_microunits: 20 }) });
  await f.operations.prepare(f.request); await f.operations.execute(await f.command());
  const call = { task_session_id: id, operation_id: f.request.operation_id, call_id: "original-video", provider_task_id: "task_original_video",
    capability: "video", request_digest: "c".repeat(64), provider_snapshot_digest: "d".repeat(64), estimated_cost: { kind: "known" as const, microunits: 0 } };
  await f.operations.reserveProviderCall(call); await f.operations.settleProviderCall({ task_session_id: id, operation_id: call.operation_id, call_id: call.call_id, request_digest: call.request_digest, status: "unknown" });
  await f.operations.recordOutcome({ ...await f.command(), outcome: { status: "failed", provider_receipt: "original", actual_cost_microunits: 20 } });
  const previous = (await f.store.get(id))!.operations[0]!;
  const result = await f.operations.beginAcceptedProviderRecovery(call, async () => {});
  expect(result).toMatchObject({ status: "running", provider_receipt: "original", observed_cost_microunits: 20,
    outcome: { status: "running", provider_receipt: "original", actual_cost_microunits: 20 } });
  expect(result.provider_calls).toEqual(previous.provider_calls);
});

it.each(["text", "cancelled", "succeeded", "revoked", "over-budget", "proof-denied"] as const)("does not authorize accepted-job recovery for %s evidence", async mode => {
  const f=await setup({submit:async()=>({status:"running",provider_receipt:"original"})});
  await f.operations.prepare(f.request);await f.operations.execute(await f.command());
  const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"original-video",provider_task_id:"task_original_video",capability:mode==="text"?"text":"video",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known" as const,microunits:0}};
  await f.operations.reserveProviderCall(call);await f.operations.settleProviderCall({task_session_id:id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:"unknown"});
  if(mode==="cancelled")await f.operations.cancel(await f.command());
  if(mode==="succeeded")await f.operations.recordOutcome({...await f.command(),outcome:{status:"succeeded",provider_receipt:"original"}});
  if(mode==="revoked")f.setGrant(undefined);
  if(mode==="over-budget")f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:0,max_cost_microunits:100});
  const before=await f.store.get(id),verify=vi.fn(async()=>{if(mode==="proof-denied")throw Error("original_binding_unavailable");});
  await expect(f.operations.authorizeProviderCallRecovery(call,verify)).rejects.toBeDefined();
  expect(await f.store.get(id)).toEqual(before);
  if(mode!=="proof-denied")expect(verify).not.toHaveBeenCalled();
});

it.each(["cancel", "terminal"] as const)("does not overwrite a concurrent %s while reopening an accepted owner",async mode=>{
  const f=await setup({submit:async()=>({status:"running",provider_receipt:"original"})});
  await f.operations.prepare(f.request);await f.operations.execute(await f.command());
  const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"original-video",provider_task_id:"task_original_video",capability:"video",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known" as const,microunits:0}};
  await f.operations.reserveProviderCall(call);await f.operations.settleProviderCall({task_session_id:id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:"unknown"});
  await f.operations.recordOutcome({...await f.command(),outcome:{status:"unknown",provider_receipt:"original"}});
  await expect(f.operations.beginAcceptedProviderRecovery(call,async()=>{
    if(mode==="cancel")await f.operations.cancel(await f.command());
    else await f.operations.recordOutcome({...await f.command(),outcome:{status:"succeeded",provider_receipt:"original",artifacts:[creationFixture().artifacts[0]!.content]}});
  })).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  expect((await f.store.get(id))!.operations[0]).toMatchObject(mode==="cancel"?{status:"cancelled"}:{status:"succeeded"});
});

it("reopens only the completed-provider original owner for local post-production without changing its ledger or charge",async()=>{
 const f=await setup({submit:async()=>({status:"running",provider_receipt:"task_original_video",actual_cost_microunits:20})});
 await f.operations.prepare(f.request);await f.operations.execute(await f.command());
 const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"original-video",provider_task_id:"task_original_video",capability:"video",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known" as const,microunits:0}};
 await f.operations.reserveProviderCall(call);await f.operations.settleProviderCall({task_session_id:id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:"succeeded",result_ref:resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:call.provider_task_id,digest:"e".repeat(64)})});
 await f.operations.recordOutcome({...await f.command(),outcome:{status:"failed",provider_receipt:call.provider_task_id,actual_cost_microunits:20}});
 const before=(await f.store.get(id))!,verify=vi.fn(async()=>{}),command={task_session_id:id,operation_id:call.operation_id,provider_task_id:call.provider_task_id};
 const operation=await f.operations.beginCompletedProviderRecovery(command,verify);
 expect(operation).toMatchObject({status:"running",outcome:{status:"running",provider_receipt:call.provider_task_id,actual_cost_microunits:20},observed_cost_microunits:20});expect(operation.provider_calls).toEqual(before.operations[0]!.provider_calls);
 expect((await f.store.get(id))!.parent_allowance).toEqual(before.parent_allowance);expect(verify).toHaveBeenCalledTimes(1);
 const reopened=await f.store.get(id);await f.operations.beginCompletedProviderRecovery(command,verify);expect(await f.store.get(id)).toEqual(reopened);
});

it.each(["unknown-call","foreign-task","cancelled","proof-denied"] as const)("refuses local completed-provider recovery for %s",async mode=>{
 const f=await setup({submit:async()=>({status:"running",provider_receipt:"task_original_video"})});await f.operations.prepare(f.request);await f.operations.execute(await f.command());
 const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"original-video",provider_task_id:"task_original_video",capability:"video",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known" as const,microunits:0}};
 await f.operations.reserveProviderCall(call);await f.operations.settleProviderCall({task_session_id:id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:mode==="unknown-call"?"unknown":"succeeded",...(mode==="unknown-call"?{}:{result_ref:resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:call.provider_task_id,digest:"e".repeat(64)})})});
 if(mode==="cancelled")await f.operations.cancel(await f.command());else await f.operations.recordOutcome({...await f.command(),outcome:{status:"failed",provider_receipt:call.provider_task_id}});
 const before=await f.store.get(id);await expect(f.operations.beginCompletedProviderRecovery({task_session_id:id,operation_id:call.operation_id,provider_task_id:mode==="foreign-task"?"task_foreign":call.provider_task_id},async()=>{if(mode==="proof-denied")throw Error("local_checkpoint_unavailable");})).rejects.toBeDefined();expect(await f.store.get(id)).toEqual(before);
});

it("reconciles only a host-proved stopped native pipeline without changing its original call ledger",async()=>{
 const f=await setup({id:"desktop_pipeline",submit:async()=>({status:"running",provider_receipt:"task_original_video",actual_cost_microunits:20})});f.request.capability="short-drama";f.setGrant({scope:"global",capabilities:["short-drama"],input_revision:0,approved_plan_revision:null,max_calls:5,max_cost_microunits:100});await f.operations.prepare(f.request);await f.operations.execute(await f.command());await f.operations.recordOutcome({...await f.command(),outcome:{status:"unknown",provider_receipt:"task_original_video",actual_cost_microunits:20}});
 const before=(await f.store.get(id))!,input={task_session_id:id,operation_id:f.request.operation_id,provider_task_id:"task_original_video"};await expect(f.operations.beginNativePipelineRecovery(input,async()=>{throw Error("original_native_run_not_stopped");})).rejects.toThrow("original_native_run_not_stopped");expect(await f.store.get(id)).toEqual(before);const resumed=await f.operations.beginNativePipelineRecovery(input,async()=>{});expect(resumed).toMatchObject({status:"running",observed_cost_microunits:20,provider_receipt:"task_original_video"});expect(resumed.provider_calls).toEqual(before.operations[0]!.provider_calls);expect((await f.store.get(id))!.parent_allowance).toEqual(before.parent_allowance);
});

async function failedStandardProduction(hasCompletedOutput=true) {
  const task = "task_standard_production";
  const f = await setup({id:"desktop_pipeline",submit:async()=>({status:"running",provider_receipt:task})});
  f.request.capability="standard";
  f.setGrant({scope:"global",capabilities:["standard"],input_revision:0,approved_plan_revision:null,max_calls:10,max_cost_microunits:100});
  await f.operations.prepare(f.request);
  await f.operations.execute(await f.command());
  const command={task_session_id:id,operation_id:f.request.operation_id,provider_task_id:task};
  for (const [status,token] of [["succeeded","a"],["failed","b"]] as const) {
    if(status==="succeeded" && !hasCompletedOutput)continue;
    const call = {...command,call_id:`video_${token}`,capability:"video",provider_snapshot_digest:"e".repeat(64),
      request_digest:token.repeat(64),estimated_cost:{kind:"known" as const,microunits:5}};
    await f.operations.reserveProviderCall(call);
    await f.operations.settleProviderCall({task_session_id:id,operation_id:command.operation_id,call_id:call.call_id,request_digest:call.request_digest,status,
      result_ref:resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${token.repeat(26)}`,digest:token.repeat(64)})});
  }
  await f.operations.recordOutcome({...await f.command(),outcome:{status:"failed",provider_receipt:task,actual_cost_microunits:20}});
  const state=(await f.store.get(id))!,original=videoCreationDocumentSchema.parse(state.document),document={...original,revision:original.revision+1};
  const digest=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),proofDigest="d".repeat(64);
  const plan=productionPlanSchema.parse({schema_version:1,phase_id:"phase_test",request_digest:f.request.input_digest,checkpoint_digest:proofDigest,policy_digest:proofDigest,
    target_seal_digest:proofDigest,parent_allowance_digest:proofDigest,prepared_document_digest:digest(document),work:{id:document.id,revision:document.revision,digest:digest(document)},
    feedback_event_ids:[],source_overrides:[],document,effective:{schema_version:1,task_id:task,pipeline_id:"standard",context:{},title:document.brief.title,objective:document.brief.objective,
      output:document.brief.output,narration_requested:false,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))}});
  await f.sessions.reviseDocument({task_session_id:id,expected_revision:state.revision,operation_id:"prepared_storyboard",document});
  const prepared=(await f.store.get(id))!,revision=prepared.revision;
  prepared.production_phase={proof:{schema_version:1,pipeline_operation_id:command.operation_id,task_id:task,phase_id:plan.phase_id,request_digest:plan.request_digest,
    checkpoint_digest:plan.checkpoint_digest,original_document_revision:original.revision,prepared_document_revision:document.revision,prepared_document_digest:digest(document),
    owner_id:"storyboard",owner_digest:proofDigest},publication_digest:proofDigest,review:{id:"review_original",stage:"storyboard",document_revision:document.revision,artifacts:[],summary:"Original storyboard"},production:plan};
  prepared.revision++;await f.store.save(prepared,revision);
  const verifyProviderPhase=vi.fn(async()=>plan);
  const service=new CreationOperationService({store:f.store,clock,port:f.port,authorization:f.authorization,verifyProviderPhase});
  return {...f,service,verifyProviderPhase,recovery:command};
}

it.each([true,false])("reopens sealed Standard production after native verification with prior completed output %s",async hasCompletedOutput=>{
  const f=await failedStandardProduction(hasCompletedOutput);
  if(!hasCompletedOutput){
    const state=(await f.store.get(id))!,revision=state.revision;
    delete state.operations[0]!.outcome!.provider_receipt;
    state.revision++;await f.store.save(state,revision);
  }
  const before=(await f.store.get(id))!;
  const verify=vi.fn(async(state:CreationStateV2,op:CreationOperationV1)=>{expect(state.production_phase?.proof.task_id).toBe(f.recovery.provider_task_id);expect(op.provider_calls).toEqual(before.operations[0]!.provider_calls);});
  await expect(f.service.beginNativePipelineRecovery(f.recovery,async()=>{throw Error("unproved_submit_refusal");})).rejects.toThrow("unproved_submit_refusal");
  expect(await f.store.get(id)).toEqual(before);
  const result=await f.service.beginNativePipelineRecovery(f.recovery,verify);
  expect(result).toMatchObject({status:"running",outcome:{provider_receipt:f.recovery.provider_task_id,actual_cost_microunits:20}});
  expect(result.provider_calls).toEqual(before.operations[0]!.provider_calls);
  expect((await f.store.get(id))!.parent_allowance).toEqual(before.parent_allowance);
  expect(f.verifyProviderPhase).toHaveBeenCalled();expect(verify).toHaveBeenCalledOnce();
});

it.each(["unsettled","dispatched","missing-refusal","no-failure","foreign-task","other-owner","conflicting-receipt","cancel","unsealed","drifted-seal","revoked"] as const)("denies sealed Standard production recovery with %s",async defect=>{
  const f=await failedStandardProduction(),state=(await f.store.get(id))!,revision=state.revision,op=state.operations[0]!,calls=op.provider_calls!,prior=calls[1]!;
  if(defect==="unsettled")prior.status="unknown";
  if(defect==="dispatched")prior.status="dispatched";
  if(defect==="missing-refusal")delete prior.result_ref;
  if(defect==="no-failure")prior.status="succeeded";
  if(defect==="foreign-task"){prior.provider_task_id="task_other_production";prior.result_ref={...prior.result_ref!,task_id:prior.provider_task_id};}
  if(defect==="other-owner")state.operations.unshift({...structuredClone(op),id:"other_operation"});
  if(defect==="conflicting-receipt")op.outcome!.provider_receipt="task_other_production";
  if(defect==="cancel")op.cancel_requested_at=clock.now().toISOString();
  if(defect==="unsealed")delete state.production_phase;
  if(defect==="drifted-seal")f.verifyProviderPhase.mockResolvedValue({...state.production_phase!.production!,request_digest:"f".repeat(64)});
  if(defect==="revoked")f.setGrant(undefined);
  state.revision++;await f.store.save(state,revision);
  const verify=vi.fn(async()=>{}),before=await f.store.get(id);
  await expect(f.service.beginNativePipelineRecovery(f.recovery,verify)).rejects.toBeDefined();
  expect(verify).not.toHaveBeenCalled();expect(await f.store.get(id)).toEqual(before);
});

async function setup(options: Partial<CreationOperationPort> = {}) {
  const root = await mkdtemp(join(tmpdir(), "creation-operations-"));
  roots.push(root);
  const store = new FileCreationSessionStore(root);
  const sessions = new CreationSessionService({
    store,
    clock
  });
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document: videoCreationDocumentSchema.parse(creationFixture()),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0
  });
  let submissions = 0;
  const port: CreationOperationPort = {
    id: "provider",
    supports_idempotency_lookup: true,
    submit: async () => {
      submissions++;
      return {
        status: "succeeded",
        provider_receipt: "receipt-original",
        artifacts: [creationFixture().artifacts[0]!.content],
        actual_cost_microunits: 20
      };
    },
    lookup: async () => undefined,
    ...options
  };
  let grant: CreationOperationAuthorization | undefined = {
    scope: "global",
    capabilities: ["image.generate"],
    input_revision: 0,
    approved_plan_revision: null,
    max_calls: 2,
    max_cost_microunits: 100
  };
  const authorization = {
    resolve: async () => grant
  };
  const operations = new CreationOperationService({
    store,
    clock,
    port,
    authorization
  });
  const request = {
    task_session_id: id,
    operation_id: "generation-1",
    expected_revision: 0,
    stage: "brief" as const,
    document_revision: 0,
    input_revision: 0,
    input_digest: "b".repeat(64),
    capability: "image.generate",
    resource_versions: creationFixture().resource_bindings,
    estimated_cost: {
      kind: "known" as const,
      microunits: 30
    }
  };
  const command = async (operation_id = request.operation_id) => ({
    task_session_id: id,
    operation_id,
    expected_revision: (await store.get(id))!.revision
  });
  return {
    root,
    store,
    sessions,
    operations,
    request,
    command,
    port,
    authorization,
    submissions: () => submissions,
    setGrant: (value: typeof grant) => {
      grant = value;
    }
  };
}
it.each(["pristine","changed-proof","provider-call","known-cost","later-revision","foreign-receipt"] as const)("reclaims only an unstarted approved Standard dispatch: %s",async defect=>{
 const task_id="task_pristine",x=await setup({id:"desktop_pipeline",submit:async()=>({status:"unknown"})});
 await x.sessions.setPolicy({task_session_id:id,operation_id:"approval",expected_revision:0,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:2}});
 x.setGrant({scope:"global",capabilities:["standard"],input_revision:0,approved_plan_revision:2,max_calls:5,max_cost_microunits:100});
 await x.operations.prepare({...x.request,capability:"standard",expected_revision:(await x.command()).expected_revision});
 await x.operations.execute(await x.command());
 if(defect==="known-cost"||defect==="foreign-receipt")await x.operations.recordOutcome({...await x.command(),outcome:{status:"unknown",...(defect==="known-cost"?{actual_cost_microunits:3}:{provider_receipt:"foreign"})}});
 if(defect==="provider-call"){
  const state=(await x.store.get(id))!,revision=state.revision;
  state.operations[0]!.provider_calls=[{id:"paid",capability:"video",provider_task_id:task_id,request_digest:"a".repeat(64),provider_snapshot_digest:"b".repeat(64),status:"dispatched",estimated_cost:{kind:"known",microunits:0},created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()}];
  state.revision++;await x.store.save(state,revision);
 }
 const before=(await x.store.get(id))!,verify=vi.fn(async()=>{if(defect==="changed-proof")throw Error("workspace_changed");});
 const reclaim=()=>x.operations.reclaimUnstartedApprovedStandard({task_session_id:id,operation_id:x.request.operation_id,expected_revision:before.revision-(defect==="later-revision"?1:0),provider_task_id:task_id},verify);
 if(defect!=="pristine"){await expect(reclaim()).rejects.toThrow();expect(await x.store.get(id)).toEqual(before);return;}
 const op=await reclaim();
 expect(op.status).toBe("dispatched");expect(op.dispatched_at).toBe(before.operations[0]!.dispatched_at);expect(op.outcome).toBeUndefined();expect(op.provider_receipt).toBeUndefined();
 expect((await x.store.get(id))!.parent_allowance).toEqual(before.parent_allowance);expect(verify).toHaveBeenCalledOnce();expect(x.submissions()).toBe(0);
});
it("durably prepares, dispatches once and preserves the first terminal artifacts and charge", async () => {
  const x = await setup();
  const prepared = await x.operations.prepare(x.request);
  expect(await x.operations.prepare(x.request)).toEqual(prepared);
  await expect(x.operations.prepare({
    ...x.request,
    input_digest: "c".repeat(64)
  })).rejects.toMatchObject({
    code: "OPERATION_ID_REUSED"
  });
  const result = await x.operations.execute(await x.command());
  expect(result.status).toBe("succeeded");
  expect(x.submissions()).toBe(1);
  expect(await x.operations.execute(await x.command())).toEqual(result);
  expect(await x.operations.recordOutcome({
    ...(await x.command()),
    outcome: {
      status: "succeeded",
      artifacts: [],
      actual_cost_microunits: 90
    }
  })).toEqual(result);
  expect((await new FileCreationSessionStore(x.root).get(id))!.operations[0]).toEqual(result);
});
it("recovers persisted dispatch intent without ever submitting, even across restart", async () => {
  const x = await setup({
    supports_idempotency_lookup: false
  });
  await x.operations.prepare(x.request);
  await x.operations.markDispatched(await x.command());
  await x.operations.markDispatched(await x.command());
  const restarted = new CreationOperationService({
    store: new FileCreationSessionStore(x.root),
    clock,
    port: x.port,
    authorization: x.authorization
  });
  expect((await restarted.recover(await x.command())).status).toBe("unknown");
  expect((await restarted.execute(await x.command())).status).toBe("unknown");
  expect(x.submissions()).toBe(0);
});
it("retains original receipt on lookup failure and never blindly resubmits", async () => {
  const keys: unknown[] = [];
  const x = await setup({
    submit: async () => ({
      status: "running",
      provider_receipt: "original"
    }),
    lookup: async key => {
      keys.push(key);
      throw new Error("lost");
    }
  });
  await x.operations.prepare(x.request);
  await x.operations.execute(await x.command());
  expect(await x.operations.reconcile(await x.command())).toMatchObject({
    status: "unknown",
    provider_receipt: "original"
  });
  await x.operations.execute(await x.command());
  expect(keys).toEqual([{
    provider_receipt: "original"
  }, {
    provider_receipt: "original"
  }]);
});
it("lost submit reply reconciles through the same idempotency key", async () => {
  let calls = 0;
  const keys: unknown[] = [];
  const x = await setup({
    submit: async () => {
      calls++;
      throw new Error("lost after payment");
    },
    lookup: async key => {
      keys.push(key);
      return undefined;
    }
  });
  await x.operations.prepare(x.request);
  expect((await x.operations.execute(await x.command())).status).toBe("unknown");
  await x.operations.execute(await x.command());
  expect(calls).toBe(1);
  expect(keys).toEqual([{
    task_session_id: id,
    operation_id: "generation-1"
  }]);
});
it("checks stage, document, resources, scope, capability and live authorization", async () => {
  const x = await setup();
  for (const change of [{
    stage: "script" as const
  }, {
    document_revision: 1
  }, {
    resource_versions: []
  }, {
    capability: "other"
  }, {
    input_revision: 1
  }]) {
    await expect(x.operations.prepare({
      ...x.request,
      ...change
    })).rejects.toBeDefined();
  }
  x.setGrant({
    scope: "project",
    project_id: `project_${"a".repeat(26)}`,
    capabilities: ["image.generate"],
    input_revision: 0,
    approved_plan_revision: null,
    max_calls: 2,
    max_cost_microunits: 100
  });
  await expect(x.operations.prepare(x.request)).rejects.toMatchObject({
    code: "AUTHORIZATION_DENIED"
  });
  x.setGrant(undefined);
  await expect(x.operations.prepare(x.request)).rejects.toMatchObject({
    code: "AUTHORIZATION_DENIED"
  });
  expect(x.submissions()).toBe(0);
});
it("revocation between preparation and execution prevents dispatch", async () => {
  const x = await setup();
  await x.operations.prepare(x.request);
  x.setGrant(undefined);
  await expect(x.operations.execute(await x.command())).rejects.toMatchObject({
    code: "AUTHORIZATION_DENIED"
  });
  expect((await x.store.get(id))!.operations[0]!.status).toBe("prepared");
  expect(x.submissions()).toBe(0);
});
it("reserves concurrent call slots atomically and releases undispatched cancellation", async () => {
  const x = await setup();
  x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:100});
  const results = await Promise.allSettled([x.operations.prepare(x.request), x.operations.prepare({
    ...x.request,
    operation_id: "parallel"
  })]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const operation = (await x.store.get(id))!.operations[0]!;
  await x.operations.cancel(await x.command(operation.id));
  await x.operations.prepare({...x.request,...await x.command("second")});
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command("third"))
  })).rejects.toMatchObject({
    code: "BUDGET_EXCEEDED"
  });
});
it("allows only finite typed error fields on confirmed failed creation outcomes",async()=>{
 const {creationOperationOutcomeSchema}=await import("../src/creation/contracts.js");
 const error={code:"CONFIG_MISSING",retryable:false};
 expect(creationOperationOutcomeSchema.safeParse({status:"failed",error}).success).toBe(true);
 for(const status of ["running","unknown","cancelled","succeeded"]){expect(creationOperationOutcomeSchema.safeParse({status,error,...(status==="succeeded"?{artifacts:[]}:{})}).success).toBe(false);}
 for(const extra of [{message:"upstream secret"},{stack:"private stack"},{path:"/private/response.json"},{capability:"speech"}])expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{...error,...extra}}).success).toBe(false);
 expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{code:"PROVIDER_BODY_TEXT",retryable:false}}).success).toBe(false);
});
it("accepts only finite vendor-neutral provider refusal metadata on failed provider outcomes",async()=>{
 const {creationOperationOutcomeSchema}=await import("../src/creation/contracts.js"),error={code:"PROVIDER_REJECTED",retryable:false};
 for(const category of ["invalid_request","permission","quota","content_policy","upstream","unknown"]){
  expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{...error,provider_rejection:{category,http_status:403}}}).success).toBe(true);
  expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{...error,provider_rejection:{category}}}).success).toBe(true);
 }
 for(const provider_rejection of [{category:"raw-provider-code"},{category:"permission",message:"secret"},{category:"permission",http_status:99},{category:"permission",http_status:600},{category:"permission",http_status:400.5},{category:"permission",http_status:"403"}])expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{...error,provider_rejection}}).success).toBe(false);
 for(const status of ["unknown","running","cancelled"])expect(creationOperationOutcomeSchema.safeParse({status,error:{...error,provider_rejection:{category:"permission"}}}).success).toBe(false);
 expect(creationOperationOutcomeSchema.safeParse({status:"failed",error:{code:"WORKFLOW_FAILED",retryable:false,provider_rejection:{category:"permission"}}}).success).toBe(false);
});
it("records actual cost above the old cap and counts failed calls", async () => {
  const x = await setup({
    submit: async () => ({
      status: "failed",
      actual_cost_microunits: 120
    })
  });
  await x.operations.prepare(x.request);
  const result = await x.operations.execute(await x.command());
  expect(result.outcome).toMatchObject({
    actual_cost_microunits: 120
  });
  await expect(x.operations.prepare({...x.request,...await x.command("second")})).resolves.toMatchObject({status:"prepared"});
  await expect(x.operations.prepare({...x.request,...await x.command("third")})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
});
it("unknown estimates remain explicit and consume the finite call limit", async () => {
  const x = await setup({
    submit: async () => ({
      status: "failed"
    })
  });
  for (const operation_id of ["first", "second"]) {
    await x.operations.prepare({
      ...x.request,
      ...(await x.command(operation_id)),
      estimated_cost: {
        kind: "unknown"
      }
    });
    expect((await x.operations.execute(await x.command(operation_id))).estimated_cost).toEqual({
      kind: "unknown"
    });
  }
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command("third")),
    estimated_cost: {
      kind: "unknown"
    }
  })).rejects.toMatchObject({
    code: "BUDGET_EXCEEDED"
  });
});
it("late cancelled success is retained as a candidate on the original pinned document", async () => {
  const x = await setup({
    submit: async () => ({
      status: "running",
      provider_receipt: "original"
    }),
    cancel: async () => ({
      status: "cancelled",
      provider_receipt: "original"
    }),
    lookup: async () => ({
      status: "succeeded",
      provider_receipt: "original",
      artifacts: [creationFixture().artifacts[0]!.content],
      actual_cost_microunits: 40
    })
  });
  await x.operations.prepare(x.request);
  await x.operations.execute(await x.command());
  await x.operations.cancel(await x.command());
  const result = await x.operations.reconcile(await x.command());
  expect(result).toMatchObject({
    status: "cancelled",
    document_revision: 0,
    late_outcome: {
      status: "succeeded",
      actual_cost_microunits: 40
    }
  });
  expect((await x.store.get(id))!.document.revision).toBe(0);
});
it("blocks pending review and completed work and checks real input/plan approvals", async () => {
  const x = await setup();
  const set = async (change: (state: NonNullable<Awaited<ReturnType<typeof x.store.get>>>) => void) => {
    const state = (await x.store.get(id))!;
    const revision = state.revision;
    change(state);
    state.revision++;
    await x.store.save(state, revision);
  };
  await x.sessions.submitReview({
    ...(await x.command("review")),
    stage: "brief",
    document_revision: 0,
    artifacts: [],
    summary: "Review"
  });
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command())
  })).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  await set(state => {
    delete state.session.pending_review;
    state.session.phase = "completed";
    state.session.current_stage = "final";
  });
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command()),
    stage: "final"
  })).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  await set(state => {
    state.session.phase = "working";
    state.session.current_stage = "brief";
    state.session.execution_policy = {
      schema_version: 1,
      mode: "direct",
      submitted_input_revision: 1
    };
  });
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command())
  })).rejects.toMatchObject({
    code: "AUTHORIZATION_DENIED"
  });
  for (const approved_plan_revision of [null, 1]) {
    await set(state => {
      state.session.execution_policy = {
        schema_version: 1,
        mode: "plan_review",
        approved_plan_revision
      };
    });
    await expect(x.operations.prepare({
      ...x.request,
      ...(await x.command())
    })).rejects.toMatchObject({
      code: "AUTHORIZATION_DENIED"
    });
  }
  x.setGrant({
    scope: "global",
    capabilities: ["image.generate"],
    input_revision: 0,
    approved_plan_revision: 1,
    max_calls: 2,
    max_cost_microunits: 100
  });
  await x.operations.prepare({
    ...x.request,
    ...(await x.command())
  });
  expect((await x.operations.execute(await x.command())).status).toBe("succeeded");
});
it("malformed paid replies remain unknown with their validated receipt", async () => {
  const x = await setup({
    submit: async () => ({
      status: "succeeded",
      provider_receipt: "original",
      artifacts: "bad",
      actual_cost_microunits: -1
    })
  });
  await x.operations.prepare(x.request);
  expect(await x.operations.execute(await x.command())).toMatchObject({
    status: "unknown",
    provider_receipt: "original"
  });
  expect((await x.store.get(id))!.operations[0]!.outcome).toEqual({
    status: "unknown",
    provider_receipt: "original"
  });
});
it("concurrent executors produce exactly one external submission", async () => {
  let submissions = 0;
  const x = await setup({
    submit: async () => {
      submissions++;
      return {
        status: "running"
      };
    }
  });
  await x.operations.prepare(x.request);
  const input = await x.command();
  await Promise.allSettled([x.operations.execute(input), x.operations.execute(input)]);
  expect(submissions).toBe(1);
  expect((await x.store.get(id))!.operations[0]!.dispatched_at).toBeDefined();
});
it("an in-flight submission cancelled locally retains its late returned receipt and artifacts", async () => {
  let finish!: (result: unknown) => void;
  let submitted!: () => void;
  const started = new Promise<void>(resolve => {
    submitted = resolve;
  });
  const x = await setup({
    supports_idempotency_lookup: false,
    submit: () => {
      submitted();
      return new Promise(resolve => {
        finish = resolve;
      });
    }
  });
  await x.operations.prepare(x.request);
  const pending = x.operations.execute(await x.command());
  await started;
  await x.operations.cancel(await x.command());
  finish({
    status: "succeeded",
    provider_receipt: "late-receipt",
    artifacts: [creationFixture().artifacts[0]!.content]
  });
  const result = await pending;
  expect(result).toMatchObject({
    status: "cancelled",
    provider_receipt: "late-receipt",
    late_outcome: {
      status: "succeeded"
    }
  });
});
it("an unknown operation still occupies its call slot after a zero cost observation", async () => {
  const x = await setup({
    submit: async () => ({
      status: "unknown",
      actual_cost_microunits: 0
    })
  });
  x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:100});
  await x.operations.prepare(x.request);
  await x.operations.execute(await x.command());
  await expect(x.operations.prepare({
    ...x.request,
    ...(await x.command("second"))
  })).rejects.toMatchObject({
    code: "BUDGET_EXCEEDED"
  });
});
it("a cancellation lookup acknowledgement does not discard a later successful candidate", async () => {
  let lookups = 0;
  const x = await setup({
    submit: async () => ({
      status: "running"
    }),
    lookup: async () => ++lookups === 1 ? {
      status: "cancelled"
    } : {
      status: "succeeded",
      artifacts: []
    }
  });
  await x.operations.prepare(x.request);
  await x.operations.execute(await x.command());
  await x.operations.cancel(await x.command());
  await x.operations.reconcile(await x.command());
  expect((await x.operations.reconcile(await x.command())).late_outcome?.status).toBe("succeeded");
});
it("rejects unsafe or unbounded budgets and preparation costs", async () => {
  const x = await setup();
  for (const microunits of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, Infinity]) await expect(x.operations.prepare({
    ...x.request,
    estimated_cost: {
      kind: "known",
      microunits
    }
  })).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  x.setGrant({
    scope: "global",
    capabilities: ["image.generate"],
    input_revision: 0,
    approved_plan_revision: null,
    max_calls: Infinity,
    max_cost_microunits: 100
  });
  await expect(x.operations.prepare(x.request)).rejects.toMatchObject({
    code: "AUTHORIZATION_DENIED"
  });
});
it("concurrent identical preparation returns the same durable operation to both callers", async () => {
  const x = await setup();
  const [first, second] = await Promise.all([x.operations.prepare(x.request), x.operations.prepare(x.request)]);
  expect(first).toEqual(second);
  expect((await x.store.get(id))!.operations).toHaveLength(1);
});
it("commits dispatch and reservation before the external port observes the request", async () => {
  const x = await setup();
  x.port.submit = async ({
    operation,
    task_session_id
  }) => {
    const persisted = (await new FileCreationSessionStore(x.root).get(task_session_id))!;
    expect(persisted.operations[0]).toEqual(operation);
    expect(operation).toMatchObject({
      status: "dispatched",
      estimated_cost: {
        kind: "known",
        microunits: 30
      }
    });
    expect(operation.dispatched_at).toBeDefined();
    return {
      status: "succeeded",
      artifacts: []
    };
  };
  await x.operations.prepare(x.request);
  expect((await x.operations.execute(await x.command())).status).toBe("succeeded");
});
it("external lifecycle identity is separate from session mutation receipt identity", async () => {
  const x = await setup();
  await x.sessions.edit({
    ...(await x.command()),
    edit: {
      type: "set_caption",
      expected_revision: 0,
      shot_id: "shot_3",
      caption: "changed"
    }
  });
  await x.operations.prepare({
    ...x.request,
    ...(await x.command()),
    document_revision: 1
  });
  expect((await x.operations.execute(await x.command())).status).toBe("succeeded");
  expect((await x.store.get(id))!.receipts).toHaveLength(1);
});
it("the authoritative store rejects impossible ledger state and terminal artifacts without dispatch", async () => {
  const x = await setup(); await x.operations.prepare(x.request);
  const state = (await x.store.get(id))!; state.revision++;
  state.operations[0]!.status = "succeeded";
  await expect(x.store.save(state, state.revision - 1)).rejects.toBeDefined();
  expect((await x.store.get(id))!.operations[0]!.status).toBe("prepared");
});
it("concurrent unresolved lookup cannot drop a cancellation reply receipt or its cost", async () => {
  let finish!: (value: unknown) => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const x = await setup({ submit: async () => ({ status: "running" }), cancel: () => { started(); return new Promise(resolve => { finish = resolve; }); } });
  await x.operations.prepare(x.request); await x.operations.execute(await x.command());
  const cancelling = x.operations.cancel(await x.command()); await waiting;
  await x.operations.reconcile(await x.command());
  finish({ status: "cancelled", provider_receipt: "cancel-receipt", actual_cost_microunits: 120 });
  expect(await cancelling).toMatchObject({ status: "cancelled", provider_receipt: "cancel-receipt", observed_cost_microunits: 120 });
  await expect(x.operations.prepare({ ...x.request, ...await x.command("second") })).resolves.toMatchObject({status:"prepared"});
});
it.each([
  { status: "succeeded", artifacts: "malformed", provider_receipt: "paid" },
  { status: "malformed", provider_receipt: "paid" },
  { status: "malformed", provider_receipt: 42 }
])("retains valid actual cost independently of malformed outcome fields: %j", async malformed => {
  const x = await setup({ submit: async () => ({ ...malformed, actual_cost_microunits: 120 }) });
  await x.operations.prepare(x.request);
  const result = await x.operations.execute(await x.command());
  expect(result).toMatchObject({
    status: "unknown",
    observed_cost_microunits: 120,
    outcome: { status: "unknown", actual_cost_microunits: 120 }
  });
  if (typeof malformed.provider_receipt === "string") expect(result.provider_receipt).toBe("paid");
  else expect(result.provider_receipt).toBeUndefined();
  expect((await new FileCreationSessionStore(x.root).get(id))!.operations[0]).toEqual(result);
  await expect(x.operations.prepare({ ...x.request, ...await x.command("second") })).resolves.toMatchObject({status:"prepared"});
});
it.each([-1, 0.1, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, "120"])("discards invalid malformed-reply cost %j without losing the receipt", async actual_cost_microunits => {
  const x = await setup({ submit: async () => ({ status: "malformed", provider_receipt: "paid", actual_cost_microunits }) });
  await x.operations.prepare(x.request);
  const result = await x.operations.execute(await x.command());
  expect(result.outcome).toEqual({ status: "unknown", provider_receipt: "paid" });
  expect(result.observed_cost_microunits).toBeUndefined();
  expect(result.estimated_cost).toEqual({ kind: "known", microunits: 30 });
});
it.each(["submit-exception", "lookup-exception", "cancel-reply", "cancel-exception"] as const)("retains valid cost and original receipt through %s normalization", async route => {
  const malformed = { status: "malformed", provider_receipt: "replacement", actual_cost_microunits: 120 };
  const exception = Object.assign(new Error("provider failure"), malformed);
  const x = await setup({
    submit: async () => {
      if (route === "submit-exception") throw exception;
      return { status: "running", provider_receipt: "original" };
    },
    lookup: async () => { throw exception; },
    cancel: async () => {
      if (route === "cancel-exception") throw exception;
      return malformed;
    }
  });
  await x.operations.prepare(x.request);
  let result = await x.operations.execute(await x.command());
  if (route === "lookup-exception") result = await x.operations.reconcile(await x.command());
  if (route === "cancel-reply" || route === "cancel-exception") result = await x.operations.cancel(await x.command());
  expect(result.provider_receipt).toBe(route === "submit-exception" ? "replacement" : "original");
  expect(result.observed_cost_microunits).toBe(120);
  expect(result.late_outcome ?? result.outcome).toMatchObject({ status: "unknown", actual_cost_microunits: 120 });
  expect(result.status).toBe(route.startsWith("cancel") ? "cancelled" : "unknown");
  await expect(x.operations.prepare({ ...x.request, ...await x.command("second") })).resolves.toMatchObject({status:"prepared"});
});
it("rejects owner admission before reserving new generation", async () => {
  const s = await setup();
  await expect(s.operations.prepare(s.request, async () => { throw Error("intent_superseded"); })).rejects.toThrow("intent_superseded");
  expect((await s.store.get(id))!.operations).toEqual([]); expect(s.submissions()).toBe(0);
});
it("checks owner dispatch admission after awaited authorization and releases an unsubmitted reservation", async () => {
  const s = await setup(); await s.operations.prepare(s.request);
  let entered!: () => void; let release!: () => void; let current = true;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const ready = new Promise<void>(resolve => { release = resolve; });
  const original = s.authorization.resolve;
  s.authorization.resolve = async () => { entered(); await ready; return original(); };
  const execution = s.operations.execute(await s.command(), async () => { if (!current) throw Error("intent_superseded"); });
  const result = execution.catch(error => error);
  await reached; current = false; release();
  expect(await result).toMatchObject({ message: "intent_superseded" });
  const operation = (await s.store.get(id))!.operations[0]!;
  expect(operation.status).toBe("cancelled"); expect(operation.dispatched_at).toBeUndefined(); expect(s.submissions()).toBe(0);
});
it("reconciles already dispatched work without treating owner admission as a new submission", async () => {
  const s = await setup(); await s.operations.prepare(s.request); await s.operations.markDispatched(await s.command());
  const result = await s.operations.execute(await s.command(), async () => { throw Error("no new admission"); });
  expect(result.status).toBe("unknown"); expect(s.submissions()).toBe(0);
});

it("keeps unknown costs under explicit operation count authorization and records later actual cost", async () => {
  const x = await setup();
  x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
  const prepared=await x.operations.prepare({...x.request,estimated_cost:{kind:"unknown"}});
  expect(prepared.estimated_cost).toEqual({kind:"unknown"});
  expect(prepared.observed_cost_microunits).toBeUndefined();
  const result=await x.operations.execute(await x.command());
  expect(result.outcome?.actual_cost_microunits).toBe(20);
  expect(result.estimated_cost).toEqual({kind:"unknown"});
  await expect(x.operations.prepare({...x.request,operation_id:"second",expected_revision:(await x.store.get(id))!.revision,estimated_cost:{kind:"unknown"}})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
  expect(x.submissions()).toBe(1);
});
it.each([{kind:"known",microunits:30},{kind:"unknown"}] as const)("legacy monetary caps never block %j production while its call count remains finite",async estimated_cost=>{
  const x=await setup();
  const cost_policy={kind:"bounded" as const,max_cost_microunits:0};
  x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0,cost_policy});
  const prepared=await x.operations.prepare({...x.request,estimated_cost});
  expect(prepared).toMatchObject({estimated_cost,authorization:{cost_policy}});
  expect(await x.operations.execute(await x.command())).toMatchObject({status:"succeeded",outcome:{actual_cost_microunits:20}});
  await expect(x.operations.prepare({...x.request,...await x.command("legacy_over_count"),estimated_cost})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
  expect(x.submissions()).toBe(1);
});

it.each([{kind:"known",microunits:10},{kind:"unknown"}] as const)("legacy monetary caps admit %j model estimates while sharing the actual call count with provider reservations",async estimated_cost=>{
 const f=await setup({submit:async()=>({status:"running",provider_receipt:"original"})});
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:0,max_calls:3,max_cost_microunits:0,cost_policy:{kind:"bounded" as const,max_cost_microunits:0}};
 f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:3,max_cost_microunits:0,cost_policy:parent.cost_policy,parent_allowance:parent,allowance_owner_digest:parent.owner_id});
 const model={task_session_id:id,call_id:"legacy_model",kind:"main" as const,request_digest:"b".repeat(64),model_digest:"c".repeat(64),estimated_cost};
 await f.operations.reserveModelCall(model);
 await f.operations.prepare({...f.request,...await f.command()});
 await f.operations.execute(await f.command());
 const call={task_session_id:id,operation_id:f.request.operation_id,call_id:"legacy_provider_unknown",provider_task_id:"task_provider",capability:"vision",request_digest:"d".repeat(64),provider_snapshot_digest:"e".repeat(64),estimated_cost:{kind:"unknown" as const}};
 expect(await f.operations.reserveProviderCall(call)).toMatchObject({dispatch:true});
 expect(await f.operations.reserveProviderCall({...call,call_id:"legacy_provider_known",estimated_cost:{kind:"known",microunits:50}})).toMatchObject({dispatch:true});
 await expect(f.operations.reserveModelCall({...model,call_id:"legacy_over_count"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await f.store.get(id))!.parent_allowance).toEqual(parent);
});

it("count-only allowance expansion retains legacy monetary fields and original receipts",async()=>{
  const f=await setup();
  f.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0,cost_policy:{kind:"bounded",max_cost_microunits:0}});
  await f.operations.prepare({...f.request,estimated_cost:{kind:"known",microunits:0}});
  const before=(await f.store.get(id))!;
  const request={task_session_id:id,operation_id:"increase_count_only",expected_revision:before.revision,expected_allowance_version:before.parent_allowance!.version,max_calls:2};
  await expect(f.sessions.expandAllowance({...request,operation_id:"change_legacy_amount_only",max_calls:1,cost_policy:{kind:"bounded",max_cost_microunits:500}})).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
  const expanded=await f.sessions.expandAllowance(request);
  expect(expanded.parent_allowance).toEqual({...before.parent_allowance,version:1,max_calls:2});
  expect(expanded.allowance_changes?.[0]?.request).toEqual(request);
  expect(expanded.operations).toEqual(before.operations);
  expect(await f.sessions.expandAllowance(request)).toEqual(expanded);
});

it("replays a persisted historical amount-only change while expanding counts with a legacy wire request",async()=>{
 const f=await setup();await f.operations.prepare(f.request);
 const before=(await f.store.get(id))!,legacy=before.parent_allowance!;
 const historic={task_session_id:id,operation_id:"old_amount_only",expected_revision:before.revision,expected_allowance_version:legacy.version,max_calls:legacy.max_calls,cost_policy:{kind:"bounded" as const,max_cost_microunits:300}};
 const after={...legacy,version:legacy.version+1,max_cost_microunits:300,cost_policy:historic.cost_policy};
 const stored={...before,revision:before.revision+1,parent_allowance:after,allowance_changes:[{schema_version:1 as const,operation_id:historic.operation_id,request:historic,request_digest:createHash("sha256").update(canonicalCreationValue(historic)).digest("hex"),at:clock.now().toISOString(),before:legacy,after}]};
 await f.store.save(stored,before.revision);
 expect(await f.sessions.expandAllowance(historic)).toEqual(stored);
 await expect(f.sessions.expandAllowance({...historic,cost_policy:{kind:"bounded",max_cost_microunits:0}})).rejects.toMatchObject({code:"OPERATION_ID_REUSED"});
 const expanded=await f.sessions.expandAllowance({...historic,operation_id:"legacy_wire_expansion",expected_revision:stored.revision,expected_allowance_version:after.version,max_calls:3,cost_policy:{kind:"bounded",max_cost_microunits:0}});
 expect(expanded.parent_allowance?.max_calls).toBe(3);
 expect(expanded.allowance_changes?.[0]).toEqual(stored.allowance_changes[0]);
});

it.each(["succeeded","unknown"] as const)("retains cumulative %s spend under a new intent grant without resetting the original ceiling", async status => {
 const f=await setup({submit:async()=>status==="succeeded"?{status,artifacts:[],actual_cost_microunits:80}:{status,provider_receipt:"original-unknown"}});
 const grant={scope:"global" as const,capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:100,grant_digest:"a".repeat(64)};
 f.setGrant(grant);await f.operations.prepare(f.request);await f.operations.execute(await f.command());
 f.setGrant({...grant,grant_digest:"b".repeat(64),max_calls:100,max_cost_microunits:10000});
 const next={...f.request,operation_id:"generation-new",expected_revision:(await f.store.get(id))!.revision};
 await expect(f.operations.prepare(next)).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await f.store.get(id))!.operations).toHaveLength(1);
});
it("a new grant cannot dispatch an old reserved action",async()=>{
 const f=await setup();const grant={scope:"global" as const,capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:2,max_cost_microunits:100,grant_digest:"a".repeat(64)};
 f.setGrant(grant);await f.operations.prepare(f.request);f.setGrant({...grant,grant_digest:"b".repeat(64)});
 await expect(f.operations.execute(await f.command())).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
});



it.each(["unknown", "running", "cancelled"] as const)("does not persist an equivalent normalized %s observation again", async status => {
  const outcome = { status: status === "running" ? "running" as const : "unknown" as const,
    provider_receipt: "original-receipt", actual_cost_microunits: 20 };
  const x = await setup({ lookup: async () => outcome });
  await x.operations.prepare(x.request);
  await x.operations.markDispatched(await x.command());
  if (status === "cancelled") await x.operations.cancel(await x.command());
  await x.operations.reconcile(await x.command());
  const before = (await x.store.get(id))!;
  const restarted = new CreationOperationService({ store: new FileCreationSessionStore(x.root), clock, port: x.port, authorization: x.authorization });
  const result = await restarted.reconcile(await x.command());
  expect(await x.store.get(id)).toEqual(before);
  expect(result).toEqual(before.operations[0]);
  // A replacement receipt normalizes to the original pinned receipt, not a new write.
  await restarted.recordOutcome({ ...await x.command(), outcome: { ...outcome, provider_receipt: "replacement" } });
  expect(await x.store.get(id)).toEqual(before);
  await expect(restarted.recordOutcome({ ...await x.command(), expected_revision: before.revision - 1, outcome })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  expect(x.submissions()).toBe(0);
});

it.each([false, true])("persists changed normalized evidence and final artifacts while preserving cancelled=%s authority", async cancelled => {
  const x = await setup();
  const prepared = await x.operations.prepare(x.request);
  await x.operations.markDispatched(await x.command());
  if (cancelled) await x.operations.cancel(await x.command());
  const cancelledAt = (await x.store.get(id))!.operations[0]!.cancel_requested_at;
  const outcomes = [
    { status: "unknown" },
    { status: "unknown", provider_receipt: "original" },
    { status: "unknown", actual_cost_microunits: 120 },
    { status: "running", provider_receipt: "replacement", actual_cost_microunits: 30 },
    { status: "succeeded", artifacts: [creationFixture().artifacts[0]!.content], actual_cost_microunits: 20 },
  ];
  for (const [index, outcome] of outcomes.entries()) {
    const before = (await x.store.get(id))!;
    const result = await x.operations.recordOutcome({ ...await x.command(), outcome });
    expect((await x.store.get(id))!.revision).toBe(before.revision + 1);
    expect(result.authorization).toEqual(prepared.authorization);
    expect(result.estimated_cost).toEqual(prepared.estimated_cost);
    expect(result.cancel_requested_at).toBe(cancelledAt);
    expect(cancelled ? result.late_outcome?.status : result.status).toBe(outcome.status);
    if (index > 0) expect(result.provider_receipt).toBe("original");
    if (index >= 2) expect(result.observed_cost_microunits).toBe(120);
  }
  const final = (await x.store.get(id))!;
  expect(final.operations[0]!.late_outcome ?? final.operations[0]!.outcome).toMatchObject({ status: "succeeded", artifacts: [creationFixture().artifacts[0]!.content], actual_cost_microunits: 20 });
  await x.operations.reconcile(await x.command());
  expect(await x.store.get(id)).toEqual(final);
  expect(x.submissions()).toBe(0);
});

it.each(["accounting", "terminal"] as const)("reconciles a concurrent %s winner without losing evidence or redispatching", async winner => {
  let finish!: (value: unknown) => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const x = await setup({ lookup: () => { started(); return new Promise(resolve => { finish = resolve; }); } });
  const prepared = await x.operations.prepare(x.request);
  await x.operations.markDispatched(await x.command());
  await x.operations.recordOutcome({ ...await x.command(), outcome: { status: "unknown" } });
  const pending = x.operations.reconcile(await x.command());
  await waiting;
  await x.operations.cancel(await x.command());
  await x.operations.recordOutcome({ ...await x.command(), outcome: winner === "terminal"
    ? { status: "succeeded", provider_receipt: "concurrent-receipt", actual_cost_microunits: 120, artifacts: [creationFixture().artifacts[0]!.content] }
    : { status: "unknown", provider_receipt: "concurrent-receipt", actual_cost_microunits: 120 } });
  const current = (await x.store.get(id))!;
  finish({ status: "unknown", actual_cost_microunits: 20 });
  const result = await pending;
  expect(result).toMatchObject({ status: "cancelled", provider_receipt: "concurrent-receipt", observed_cost_microunits: 120, cancel_requested_at: current.operations[0]!.cancel_requested_at });
  expect(result.authorization).toEqual(prepared.authorization);
  expect(result.estimated_cost).toEqual(prepared.estimated_cost);
  if (winner === "terminal") expect(await x.store.get(id)).toEqual(current);
  else {
    expect((await x.store.get(id))!.revision).toBe(current.revision + 1);
    expect(result.late_outcome).toEqual({ status: "unknown", provider_receipt: "concurrent-receipt", actual_cost_microunits: 20 });
    expect((await x.store.get(id))!.operations[0]!.observed_cost_microunits).toBe(120);
  }
  expect(x.submissions()).toBe(0);
});

it("counts actual nested provider calls once and refuses a third before dispatch",async()=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:2,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const input={task_session_id:id,operation_id:x.request.operation_id,call_id:"provider_1",provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown" as const}};
 expect(await x.operations.reserveProviderCall(input)).toMatchObject({dispatch:true,call:{id:"provider_1",status:"dispatched"}});
 await expect(x.operations.reserveProviderCall(input)).rejects.toThrow("creation_provider_outcome_unknown");
 expect(await x.operations.reserveProviderCall({...input,call_id:"provider_2"})).toMatchObject({dispatch:true});
 await expect(x.operations.reserveProviderCall({...input,call_id:"provider_3"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 const state=(await x.store.get(id))!;expect(state.operations).toHaveLength(1);expect(state.operations[0]!.provider_calls).toHaveLength(2);
});
it("serializes concurrent nested reservations without duplicate dispatch",async()=>{
 const x=await setup();await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const input={task_session_id:id,operation_id:x.request.operation_id,call_id:"provider_1",provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known" as const,microunits:30}};
 const results=await Promise.allSettled([x.operations.reserveProviderCall(input),x.operations.reserveProviderCall(input)]);
 expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);expect((await x.store.get(id))!.operations[0]!.provider_calls).toHaveLength(1);
});
it("expands only the explicit host parent ceiling with CAS and retains unknown reservations",async()=>{
 const x=await setup({submit:async()=>({status:"unknown"})});await x.operations.prepare(x.request);await x.operations.execute(await x.command());
 const before=(await x.store.get(id))!;
 const request={task_session_id:id,operation_id:"human_budget_expansion",expected_revision:before.revision,expected_allowance_version:0,max_calls:4,cost_policy:{kind:"bounded" as const,max_cost_microunits:200}};
 const result=await x.sessions.expandAllowance(request);
 expect(result.parent_allowance).toMatchObject({owner_id:before.parent_allowance!.owner_id,version:1,max_calls:4,max_cost_microunits:200});
 expect(result.operations).toEqual(before.operations);expect(result.allowance_changes).toEqual([{schema_version:1,operation_id:request.operation_id,request,request_digest:expect.stringMatching(/^[a-f0-9]{64}$/),at:clock.now().toISOString(),before:before.parent_allowance,after:result.parent_allowance}]);
 expect((await x.sessions.expandAllowance(request)).parent_allowance).toEqual(result.parent_allowance);
 await expect(x.sessions.expandAllowance({...request,operation_id:"stale_expansion",max_calls:5})).rejects.toMatchObject({code:"REVISION_CONFLICT"});
 await expect(x.sessions.expandAllowance({...request,operation_id:"decrease",expected_revision:result.revision,expected_allowance_version:1,max_calls:2})).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
 expect(x.submissions()).toBe(0);
});

it("retains original narrower running authority after an audited parent expansion",async()=>{
 const x=await setup();
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:0,max_calls:2,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:parent.max_calls,max_cost_microunits:0,cost_policy:parent.cost_policy,parent_allowance:parent,allowance_owner_digest:parent.owner_id});
 await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const before=(await x.store.get(id))!;
 await x.sessions.expandAllowance({task_session_id:id,operation_id:"human_expand_running",expected_revision:before.revision,expected_allowance_version:0,max_calls:4,cost_policy:parent.cost_policy});
 const input={task_session_id:id,operation_id:x.request.operation_id,call_id:"provider_original_1",provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown" as const}};
 expect(await x.operations.reserveProviderCall(input)).toMatchObject({dispatch:true});
 expect(await x.operations.reserveProviderCall({...input,call_id:"provider_original_2"})).toMatchObject({dispatch:true});
 await expect(x.operations.reserveProviderCall({...input,call_id:"provider_original_3"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await x.store.get(id))!.operations[0]!.provider_calls).toHaveLength(2);
});

it("allows only host-authorized analysis before plan approval",async()=>{
 const x=await setup(),state=(await x.store.get(id))!;
 state.session.execution_policy={schema_version:1,mode:"plan_review",approved_plan_revision:null};const revision=state.revision++;expect(await x.store.save(state,revision)).toBe(true);
 const grant={scope:"global" as const,capabilities:["asset.analysis","image.generate"],input_revision:0,approved_plan_revision:null,max_calls:2,max_cost_microunits:100};
 x.setGrant(grant);
 await expect(x.operations.prepare({...x.request,...await x.command(),capability:"asset.analysis"})).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
 x.setGrant({...grant,preplan_analysis:true} as typeof grant);
 await expect(x.operations.prepare({...x.request,...await x.command(),capability:"image.generate"})).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
 await expect(x.operations.prepare({...x.request,...await x.command(),capability:"asset.analysis"})).resolves.toMatchObject({authorization:{preplan_analysis:true}});
});


it("refuses a resource binding change without sealed phase authority even when the document revision is unchanged",async()=>{
 const x=await setup();await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const state=(await x.store.get(id))!;
 state.document.resource_bindings=[...state.document.resource_bindings,{ref:{kind:"style",id:"unadmitted_style",scope:{kind:"global"},revision:1,digest:"f".repeat(64)}}];vi.spyOn(x.store,"get").mockResolvedValueOnce(state);
 await expect(x.operations.reserveProviderCall({task_session_id:id,operation_id:x.request.operation_id,call_id:"unadmitted_resource_call",provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"known",microunits:1}})).rejects.toMatchObject({code:"INVALID_STATE"});
 expect((await x.store.get(id))!.operations[0]!.provider_calls??[]).toEqual([]);
});

it.each([3,8])("preserves the original %i-call plan cap for the fourth actual provider reservation",async cap=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:cap,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const input={task_session_id:id,operation_id:x.request.operation_id,provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown" as const}};
 for(let i=1;i<=3;i++)expect(await x.operations.reserveProviderCall({...input,call_id:`provider_${i}`})).toMatchObject({dispatch:true});
 if(cap===3)await expect(x.operations.reserveProviderCall({...input,call_id:"provider_4"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});else expect(await x.operations.reserveProviderCall({...input,call_id:"provider_4"})).toMatchObject({dispatch:true});
 expect((await x.store.get(id))!.operations[0]!.provider_calls).toHaveLength(cap===3?3:4);
 await expect(x.operations.reserveProviderCall({...input,call_id:"provider_1"})).rejects.toThrow("creation_provider_outcome_unknown");
});

it("reserves actual provider call 1001 with unrestricted calls while retaining its cumulative accounting",async()=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 await x.operations.prepare(x.request);await x.operations.markDispatched(await x.command());
 const input={task_session_id:id,operation_id:x.request.operation_id,provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown" as const}};
 await x.operations.reserveProviderCall({...input,call_id:"provider_0"});
 const state=(await x.store.get(id))!,first=state.operations[0]!.provider_calls![0]!;
 state.operations[0]!.provider_calls=Array.from({length:1000},(_,i)=>({...first,id:`provider_${i}`}));
 state.revision++;expect(await x.store.save(state,state.revision-1)).toBe(true);
 expect(await x.operations.reserveProviderCall({...input,call_id:"provider_1000"})).toMatchObject({dispatch:true});
 expect((await x.store.get(id))!.operations[0]!.provider_calls).toHaveLength(1001);
});
it("shares one cumulative call ceiling across main, auxiliary and actual media reservations",async()=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:3,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 const call={task_session_id:id,call_id:"main_request",kind:"main" as const,request_digest:"a".repeat(64),model_digest:"b".repeat(64),estimated_cost:{kind:"unknown" as const}};
 await x.operations.reserveModelCall(call);await x.operations.reserveModelCall(call);
 await x.operations.reserveModelCall({...call,call_id:"aux_request",kind:"auxiliary"});
 const state=(await x.store.get(id))!;await x.operations.prepare({...x.request,expected_revision:state.revision});await x.operations.markDispatched(await x.command());
 await x.operations.reserveProviderCall({task_session_id:id,operation_id:x.request.operation_id,call_id:"media_request",provider_task_id:"task_provider",capability:"vision",request_digest:"c".repeat(64),provider_snapshot_digest:"d".repeat(64),estimated_cost:{kind:"unknown"}});
 await expect(x.operations.reserveModelCall({...call,call_id:"fourth_request"})).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await x.store.get(id))!.model_calls).toHaveLength(2);
});
it("atomically admits at most one concurrent model reservation at the shared call ceiling",async()=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:[],input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 const call={task_session_id:id,call_id:"model_a",kind:"main" as const,request_digest:"a".repeat(64),model_digest:"b".repeat(64),estimated_cost:{kind:"unknown" as const}};
 const results=await Promise.allSettled([x.operations.reserveModelCall(call),x.operations.reserveModelCall({...call,call_id:"model_b"})]);
 expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);
 expect((await x.store.get(id))!.model_calls).toHaveLength(1);
});

it("expands a finite call count to unrestricted and keeps old monetary metadata observational",async()=>{
 const x=await setup();x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:2,max_cost_microunits:30,cost_policy:{kind:"bounded",max_cost_microunits:30}});
 await x.operations.prepare(x.request);const before=(await x.store.get(id))!;
 const expanded=await x.sessions.expandAllowance({task_session_id:id,operation_id:"unlimit_calls",expected_revision:before.revision,expected_allowance_version:0,max_calls:null,cost_policy:{kind:"bounded",max_cost_microunits:30}});
 expect(expanded.parent_allowance?.max_calls).toBeNull();
 await expect(x.sessions.expandAllowance({task_session_id:id,operation_id:"restrict_again",expected_revision:expanded.revision,expected_allowance_version:1,max_calls:3,cost_policy:{kind:"bounded",max_cost_microunits:30}})).rejects.toMatchObject({code:"AUTHORIZATION_DENIED"});
 x.setGrant({scope:"global",capabilities:["image.generate"],input_revision:0,approved_plan_revision:null,max_calls:null,max_cost_microunits:30,cost_policy:{kind:"bounded",max_cost_microunits:30}});
 await expect(x.operations.prepare({...x.request,operation_id:"beyond_legacy_amount",expected_revision:expanded.revision,estimated_cost:{kind:"known",microunits:1}})).resolves.toMatchObject({status:"prepared"});
});
