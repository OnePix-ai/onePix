import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {expect,it} from "vitest";
import {join,resolve} from "node:path";
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore} from "@onepix/persistence";
import {creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {CreationOperationService,CreationProductionPhaseReviewService,canonicalCreationValue,buildProductionPlan,defaultProductionPhasePolicy,productionPhaseTargets} from "@onepix/application";
import {createHash} from "node:crypto";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {createCreationProviderAccounting} from "../../src/utility/task-session/creation-provider-accounting.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),clock={now:()=>new Date("2026-10-02T00:00:00Z")};
it.each(["initial","verified retry"] as const)("uses the exact persisted production phase when authorizing a provider %s",async mode=>{
 const evidence=await installCleanupNativeEvidence("quality-phase-provider",{evidence_root:resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/creation-quality/provider-fixtures")});
 await runCleanupOwnerOperation(evidence,async signal=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
  const model=creationModelFixture({decide:async()=>{throw Error("unused");},capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true}),{snapshot_id:_id,...body}=model.state.current,selection=body.agent_defaults.planning!,snapshot=createProviderConfigSnapshot({...body,defaults:{text:selection}}),taskId="task_phase_provider",at=clock.now().toISOString();
  await workspaces.create({schema_version:1,task_id:taskId,display_title:"Phase provider authority",output_policy:"global",created_at:at,updated_at:at});
  const entry=new DesktopCreationEntry({root,clock,metadata,tasks,workspaces,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};}}});
  await entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original work"}});
  const parent=(await entry.originalAdmission(taskId))!,before=(await entry.sessions.get(parent.task_session_id))!,draft={...creationFixture(),id:before.document.id,revision:before.document.revision+1,resource_bindings:[...before.document.resource_bindings,{ref:{kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"e".repeat(64)}}]};
  const phase={schema_version:1 as const,pipeline_operation_id:parent.operation_id,task_id:taskId,phase_id:"phase_original",request_digest:parent.input_digest,checkpoint_digest:hash("checkpoint"),original_document_revision:before.document.revision,prepared_document_revision:draft.revision,prepared_document_digest:hash(draft),owner_id:"owner_original",owner_digest:hash("owner")};
  const phaseService=new CreationProductionPhaseReviewService({sessions:entry.sessions.store,clock,digest:hash,authority:{verify:async()=>{},verifyPlan:async()=>{}}});await phaseService.publish({task_session_id:parent.task_session_id,expected_revision:before.revision,phase,document:draft,summary:"Unit phase publication",artifacts:[]},signal);
  const policy=defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:draft.brief.title,objective:draft.brief.objective,output:draft.brief.output,narration_requested:false,shots:draft.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
  const plan=buildProductionPlan({phase_id:phase.phase_id,request_digest:parent.input_digest,checkpoint_digest:phase.checkpoint_digest,canonical,prepared:draft,current:draft,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:parent.input_digest,policy_digest:hash(policy),draft_digest:hash(draft),targets:productionPhaseTargets(draft)},parent_allowance_digest:hash(before.parent_allowance??before.operations[0]!.authorization),feedback_event_ids:[]},hash);
  await phaseService.sealProduction({task_session_id:parent.task_session_id,expected_revision:(await entry.sessions.get(parent.task_session_id))!.revision,plan},signal);
  let dispatched=0,verified=0,denied=false;entry.dependencies.productionPhase={verify:async(admission,current,mode)=>{verified++;expect(admission).toEqual(parent);expect(current.document).toEqual(draft);expect(mode).toBe("live");if(denied)throw Error("sealed_projection_changed");return plan;}};
  if(mode==="verified retry"){
   const operations=new CreationOperationService({
    store:entry.sessions.store,clock,
    port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("unexpected submit");},lookup:async()=>({status:"unknown"})},
    authorization:{resolve:async()=>({scope:parent.scope,capabilities:["standard"],...creationAdmissionAuthorization(parent)})},
    verifyProviderPhase:async expected=>{
     if(canonicalCreationValue(await entry.sessions.store.get(parent.task_session_id))!==canonicalCreationValue(expected))throw Error("production_phase_current_state_missing");
     return plan;
    },
   });
   const call={task_session_id:parent.task_session_id,operation_id:parent.operation_id,call_id:"replayable-video-call",provider_task_id:taskId,capability:"video" as const,request_digest:hash("original request"),provider_snapshot_digest:hash(snapshot),estimated_cost:{kind:"unknown" as const}};
   const refusal=await resources.putJson(taskId,{refusal:"before job acceptance"},signal);
   await operations.reserveProviderCall(call);
   await operations.settleProviderCall({task_session_id:call.task_session_id,operation_id:call.operation_id,call_id:call.call_id,request_digest:call.request_digest,status:"failed",result_ref:refusal});
   const retried=await operations.reserveProviderCall(call,async (_state,_operation,prior)=>{expect(prior.result_ref).toEqual(refusal);});
   expect(retried.dispatch).toBe(true);
   expect((await entry.sessions.store.get(parent.task_session_id))!.operations[0]!.provider_calls).toEqual([retried.call]);
   return;
  }
  const accounting=createCreationProviderAccounting({entry:()=>entry,resources}),request={task_id:taskId,correlation_id:"original_call",selection,prompt:"Original work"};
  expect(await accounting.run({capability:"text",request,snapshot},signal,async()=>{dispatched++;return {value:"observed"};})).toEqual({value:"observed"});expect(verified).toBeGreaterThan(0);expect(dispatched).toBe(1);
  denied=true;await expect(accounting.run({capability:"text",request:{...request,correlation_id:"changed_call"},snapshot},signal,async()=>{dispatched++;return {};})).rejects.toThrow("sealed_projection_changed");expect(dispatched).toBe(1);
  const state=(await entry.sessions.get(parent.task_session_id))!;expect(state.operations[0]!.document_revision).toBe(parent.document.revision);expect(state.operations[0]!.resource_versions).toEqual(parent.document.resource_bindings);expect(state.operations[0]!.provider_calls).toHaveLength(1);
 },{deadline_ms:90000});
},110000);
