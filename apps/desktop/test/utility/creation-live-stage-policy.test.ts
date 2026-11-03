import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { createHash } from "node:crypto";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import { createProviderConfigSnapshot, verifyProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { mkdtemp, mkdir,  realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { agentPlanBundleSchema, creationDecisionSchema, type AgentPlanBundleV1, type CreationDecisionV2, type CreationPlanInput } from "@onepix/agent-contracts";
import { canonicalCreationValue, createStandardInput, unwrapResource } from "@onepix/application";
import { FileResourceCatalog, FileTaskSessionStore, FsTaskWorkspaceStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";

import type { CreationTurnV2 } from "@onepix/agent-contracts";
import { pipelineRequestSchema, templateBundleRefSchema, type TaskRunV1 } from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import { createPipelineCommandDefinition } from "@onepix/agent-execution";
import { ProjectFileService } from "../../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { DesktopCreationLiveStage } from "../../src/utility/task-session/creation-live-stage.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
const fail=():never=>{throw Error("Unexpected boundary");};
const clock={now:()=>new Date("2026-09-12T00:00:00Z")};
const signal=()=>new AbortController().signal;

// Three main decisions cover the original stage and the stale/fresh feedback pair.
// Keep the approved two-operation ceiling, including its intentional third-operation
// rejection; the parent also permits the reply after that rejected command.
// The hand-built plan proof must authorize the same total service-call ceiling as
// its frozen original grant; its single step and estimated tool count stay fixed.
const approvedPolicyCallLimit=2+3;
const parentPolicyCallLimit=3+3+1;
// Durable feedback chains launch hundreds of verified native record children.
// Bound each case while allowing their original waits to finish under full load.
const policyTestTimeoutMs=90_000;

async function bindOriginalPlanning(entry:DesktopCreationEntry,metadata:FileTaskSessionStore,approved:CreationPlanInput,bundle:AgentPlanBundleV1){
 const state=(await entry.sessions.get(approved.task_session_id))!,current=(await metadata.get(approved.task_session_id))!;
 const attempt=await entry.planning.saveAttempt({
  schema_version:2,operation_id:"planning_original",task_session_id:approved.task_session_id,scope:approved.scope,...(approved.project_id?{project_id:approved.project_id}:{}),
  document:approved.document,input_revision:approved.input_revision,aggregate_revision:state.revision,model_call_count:state.model_calls?.length??0,metadata_revision:current.revision,
  resource_catalog_revision:approved.resource_catalog_revision,journal_revision:(await entry.journal.readHead(approved.task_session_id))?.revision??null,
  request_digest:createHash("sha256").update(canonicalCreationValue(bundle.execution_request)).digest("hex"),created_at:clock.now().toISOString()
 });
 await entry.planning.saveBinding({schema_version:2,attempt,agent_session_id:bundle.agent_session_id,plan_id:bundle.plan_id,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,created_at:clock.now().toISOString()});
 expect(await metadata.save({...current,revision:current.revision+1,phase:"awaiting_approval",agent_session_ids:[...current.agent_session_ids,bundle.agent_session_id],current_agent_session_id:bundle.agent_session_id,updated_at:clock.now().toISOString()},current.revision)).toBe(true);
}

// Exercises real create/approval/journal/stage authorization. The kernel transport
// only counts submissions; media execution/publishing is covered in the live chain.
it.each(["preserve","changed_request","wrong_restored_snapshot","feedback_before_request","feedback_after_request"] as const)("binds approved stage to original models and resources: %s",async scenario=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-stage-policy-")));
 try{
  const id=`task_session_${"p".repeat(26)}`,tasksRoot=join(root,"tasks"),globalRoot=join(root,"global");await mkdir(globalRoot);
  const workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:fail,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  let decisions:CreationDecisionV2[]=[];const turns:CreationTurnV2[]=[];let beforeDecision:(()=>Promise<void>)|undefined;
  const succeeds=["preserve","feedback_before_request","feedback_after_request"].includes(scenario);
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{turns.push(turn);await beforeDecision?.();return decisions.shift()??{schema_version:2,type:"reply",assistant_message:"Ready",rolling_summary:"Ready"};}});
  const select=(model_id:string)=>({profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id});
  const withDefault=()=>{const {snapshot_id:_id,...body}=model.state.current;model.state.current=createProviderConfigSnapshot({...body,defaults:{text:select(body.revision===1?"model-b":"model-a")}});};withDefault();
  const snapshots=new Map<string,ProviderConfigSnapshot>();let starts=0,resourceReads=0,changed=false;const recoverySnapshots:ProviderConfigSnapshot[]=[];
  const runs=new Map<string,TaskRunV1>();
  const entry=new DesktopCreationEntry({root,clock,metadata,workspaces,tasks:{loadRun:async task=>runs.get(task),loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},
   resources:{resolve:async()=>{resourceReads++;return{pages:[sourcePage(changed?"Changed catalog guidance":"Original approved guidance")],diagnostics:[]};}},
   savedSnapshots:{loadForTask:async task=>snapshots.get(task)},
   snapshots:{retainForTasks:async(ids,_scope,options)=>{const restored=options?.recoverySnapshot?verifyProviderConfigSnapshot(options.recoverySnapshot):undefined;if(restored)recoverySnapshots.push(restored);const snapshot=structuredClone(scenario==="wrong_restored_snapshot"&&changed?model.state.current:restored??model.state.current);for(const task of ids)snapshots.set(task,snapshot);return{snapshot,activate:async()=>{},release:async()=>{}};}},
   approved:{submit:async admission=>{starts++;return{status:"running",provider_receipt:admission.task_id};},lookup:async()=>({status:"running"}),cancel:async()=>({status:"cancelled"})},
   kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{starts++;runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,origin:options!.origin,provider_invocation_scope:"agent-interactive",status:"running",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});return{accepted:Promise.resolve(),completion:Promise.resolve()};}}
  });
  const service=new CreationTaskSessionService({entry,metadata,clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:fail,approve:fail,cancel:fail,reject:fail,get:async agent_session_id=>await entry.planning.getBinding(agent_session_id)?{agent_session_id,status:"started"}:undefined}});
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard","image-to-video"],budget:{max_calls:parentPolicyCallLimit,cost_policy:{kind:"unknown_allowed"}}}});
  await new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()}).describe(id);
  const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"model-b"};
  const input=createStandardInput({schema_version:2,mode:"fixed",text:"Approved script",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.160x90.fixture",version:"1.0.0",digest:"a".repeat(64)})});
  await workspaces.create({schema_version:1,task_id:"task_original_plan",display_title:"Original plan",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
  const approved=await entry.prepareApproved({task_id:"task_original_plan",task_session_id:id,operation_id:"approved_original",request:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input}),budget:{max_calls:approvedPolicyCallLimit,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"}});
  const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input},skill:{id:"script-to-video",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:100,max_time_ms:1000,max_tool_calls:approvedPolicyCallLimit},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}});
  await bindOriginalPlanning(entry,metadata,approved,bundle);
  entry.controller.dependencies.plans={resolve:async()=>({plan_revision:3,bundle,input:approved})};
  await entry.controller.approvePlan({task_session_id:id,operation_id:approved.operation_id,expected_revision:(await entry.sessions.get(id))!.revision,plan_revision:3,plan_id:bundle.plan_id,approval_id:"original_approval"});
  expect(starts).toBe(1);const readsAtApproval=resourceReads;
  const lease=(await model.runtime.beginCreation())!;try{expect((await new DesktopCreationLiveStage(entry,lease.identity).authorization((await entry.sessions.get(id))!)).grant.capabilities).toEqual(["standard"]);}finally{lease.release();}
  const original=(await entry.admissions.get(approved.operation_id))!;
  changed=true;model.changeModel();withDefault();
  decisions=[creationDecisionSchema.parse({schema_version:2,type:"command",assistant_message:"Execute approved stage",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:scenario==="changed_request"?{...input,text:"Unapproved replacement"}:input}})];
  const skill=await loadCurrentScriptToVideoSkill();
  entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},commands:async()=>[createPipelineCommandDefinition({start:fail})],catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:fail}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:fail});
  await entry.controller.send({task_session_id:id,event_id:"follow_approved",text:"Continue the approved scope"});
  await entry.controller.continue({task_session_id:id,continuation_id:"approved_stage",model_call_limit:2,tool_call_limit:2,signal:signal()});
  const state=(await entry.sessions.get(id))!;
  const detail=canonicalCreationValue((await entry.journal.page(id,{limit:100})).items);
  expect(starts,detail).toBe(succeeds?2:1);
  expect(resourceReads).toBeGreaterThan(readsAtApproval);
  if(succeeds){
   const stage=(await entry.admissions.get(state.operations[1]!.id))!;
   expect(stage.provider_snapshot).toEqual(original.provider_snapshot);expect(stage.models).toHaveLength(1);expect(stage.models).toEqual(original.models);expect(stage.resources).toEqual(original.resources);expect(stage.request).toEqual(original.request);expect(stage.budget).toEqual(original.budget);
   expect(recoverySnapshots[0]!.snapshot_id).toBe(original.provider_snapshot!.id);
   if(scenario.startsWith("feedback_")){
    const defer=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};};
    const entered=defer(),release=defer(),written=defer();
    const run=runs.get(stage.task_id)!;runs.set(stage.task_id,{...run,status:"failed"});
    const originalContinue=entry.controller.continue.bind(entry.controller);
    if(scenario==="feedback_before_request"){
     let first=true;entry.controller.continue=async input=>{if(first){first=false;entered.resolve();await release.promise;}return originalContinue(input);};
    }else beforeDecision=async()=>{beforeDecision=undefined;entered.resolve();await release.promise;};
    const update=metadata.updateLatestUserMessage.bind(metadata);
    metadata.updateLatestUserMessage=async(...args)=>{await update(...args);written.resolve();};
    const completed=service.observeRunOutcome(stage.task_id,"failed");await entered.promise;
    const feedbackId=`task_session_operation_${"f".repeat(26)}`,feedbackText="Use the new feedback after the original result";
    const feedback=service.send({schema_version:1,task_session_id:id,idempotency_key:feedbackId,expected_revision:(await metadata.get(id))!.revision,message:feedbackText});
    await written.promise;release.resolve();await Promise.all([completed,feedback]);
    expect(starts).toBe(2);
    expect(turns).toHaveLength(scenario==="feedback_before_request"?2:3);
    expect(turns.at(-1)!.messages.some(message=>message.text===feedbackText)).toBe(true);
    if(scenario==="feedback_after_request")expect(turns[1]!.messages.some(message=>message.text===feedbackText)).toBe(false);
    const events=(await entry.journal.page(id,{limit:100})).items,user=events.find(event=>event.event_id===feedbackId)!;
    const responses=events.filter(event=>event.payload.type==="assistant.response");
    expect(responses.some(response=>{if(response.payload.type!=="assistant.response")return false;const decisionId=response.payload.decision_event_id;const decision=events.find(event=>event.event_id===decisionId);if(decision?.payload.type!=="model.decision")return false;const requestId=decision.payload.request_event_id;return events.some(request=>request.event_id===requestId&&request.sequence>user.sequence);})).toBe(true);
    const cursor=(await entry.journal.readHead(id))!.continuation!;
    if(scenario==="feedback_before_request"){expect(cursor.continuation_id).toBe("approved_stage");expect(cursor.model_call_limit).toBe(2);}
    else expect(cursor.continuation_id).not.toBe("approved_stage");
    if(scenario==="feedback_after_request"){
     const requests=events.filter(event=>event.payload.type==="model.request");
     const oldRequest=requests[1]!,newRequest=requests[2]!;
     const oldDecision=events.find(event=>event.payload.type==="model.decision"&&event.payload.request_event_id===oldRequest.event_id)!;
     const oldYield=events.find(event=>event.payload.type==="continuation.yield"&&event.payload.continuation_id==="approved_stage"&&event.sequence>oldDecision.sequence)!;
     expect(oldRequest.sequence).toBeLessThan(user.sequence);expect(user.sequence).toBeLessThan(oldDecision.sequence);
     expect(oldDecision.sequence).toBeLessThan(oldYield.sequence);expect(oldYield.sequence).toBeLessThan(newRequest.sequence);
     expect(cursor.continuation_id).toBe(`continue_${createHash("sha256").update(JSON.stringify(feedbackId)).digest("hex").slice(0,40)}`);
     const oldStart=events.find(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id==="approved_stage")!;
     expect(oldStart.payload).toMatchObject({model_call_limit:2,tool_call_limit:2});
    }
   }
  }else expect(state.operations).toHaveLength(1);
 }finally{await rm(root,{recursive:true,force:true});}
},policyTestTimeoutMs);


const successorFeedbackId=`task_session_operation_${"f".repeat(26)}`;
const successorFeedbackText="Use the BLUE OAK feedback after the original result";
const successorContinuation=`continue_${createHash("sha256").update(JSON.stringify(successorFeedbackId)).digest("hex").slice(0,40)}`;
const seesFeedback=(turn:CreationTurnV2)=>turn.messages.some(message=>message.role==="user"&&message.text===successorFeedbackText);
const feedbackReply=(turn:CreationTurnV2):CreationDecisionV2=>({schema_version:2,type:"reply",assistant_message:seesFeedback(turn)?"I will use BLUE OAK.":"Ready",rolling_summary:"Ready"});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};};

/** Actual owner setup, with only provider/kernel transport decisions controlled. */
async function createUncoveredFeedbackFixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-uncovered-feedback-")));
 try{
 const id=`task_session_${"p".repeat(26)}`,tasksRoot=join(root,"tasks"),globalRoot=join(root,"global");await mkdir(globalRoot);
  const workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:fail,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  let decisions:CreationDecisionV2[]=[];const turns:CreationTurnV2[]=[];let beforeDecision:(()=>Promise<void>)|undefined;
  let replyFrom:((turn:CreationTurnV2)=>Promise<CreationDecisionV2>|CreationDecisionV2)|undefined;
  let wrongSnapshot=false,approvedLookupStatus:"running"|"unknown"|"failed"="running";
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{turns.push(turn);await beforeDecision?.();return replyFrom?replyFrom(turn):decisions.shift()??feedbackReply(turn);}});
  const select=(model_id:string)=>({profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id});
  const withDefault=()=>{const {snapshot_id:_id,...body}=model.state.current;model.state.current=createProviderConfigSnapshot({...body,defaults:{text:select(body.revision===1?"model-b":"model-a")}});};withDefault();
  const snapshots=new Map<string,ProviderConfigSnapshot>();let starts=0,resourceReads=0,changed=false;const recoverySnapshots:ProviderConfigSnapshot[]=[];
  const runs=new Map<string,TaskRunV1>();
  const entry=new DesktopCreationEntry({root,clock,metadata,workspaces,tasks:{loadRun:async task=>runs.get(task),loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},
   resources:{resolve:async()=>{resourceReads++;return{pages:[sourcePage(changed?"Changed catalog guidance":"Original approved guidance")],diagnostics:[]};}},
   savedSnapshots:{loadForTask:async task=>snapshots.get(task)},
   snapshots:{retainForTasks:async(ids,_scope,options)=>{const restored=options?.recoverySnapshot?verifyProviderConfigSnapshot(options.recoverySnapshot):undefined;if(restored)recoverySnapshots.push(restored);const snapshot=structuredClone(wrongSnapshot&&changed?model.state.current:restored??model.state.current);for(const task of ids)snapshots.set(task,snapshot);return{snapshot,activate:async()=>{},release:async()=>{}};}},
   approved:{submit:async admission=>{starts++;return{status:"running",provider_receipt:admission.task_id};},lookup:async()=>({status:approvedLookupStatus}),cancel:async()=>({status:"cancelled"})},
   kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{starts++;runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,origin:options!.origin,provider_invocation_scope:"agent-interactive",status:"running",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});return{accepted:Promise.resolve(),completion:Promise.resolve()};}}
  });
  const service=new CreationTaskSessionService({entry,metadata,clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:fail,approve:fail,cancel:fail,reject:fail,get:async agent_session_id=>await entry.planning.getBinding(agent_session_id)?{agent_session_id,status:"started"}:undefined}});
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard","image-to-video"],budget:{max_calls:parentPolicyCallLimit,cost_policy:{kind:"unknown_allowed"}}}});
  await new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()}).describe(id);
  const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"model-b"};
  const input=createStandardInput({schema_version:2,mode:"fixed",text:"Approved script",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.160x90.fixture",version:"1.0.0",digest:"a".repeat(64)})});
  await workspaces.create({schema_version:1,task_id:"task_original_plan",display_title:"Original plan",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
  const approved=await entry.prepareApproved({task_id:"task_original_plan",task_session_id:id,operation_id:"approved_original",request:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input}),budget:{max_calls:approvedPolicyCallLimit,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"}});
  const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input},skill:{id:"script-to-video",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:100,max_time_ms:1000,max_tool_calls:approvedPolicyCallLimit},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}});
  await bindOriginalPlanning(entry,metadata,approved,bundle);
  entry.controller.dependencies.plans={resolve:async()=>({plan_revision:3,bundle,input:approved})};
  await entry.controller.approvePlan({task_session_id:id,operation_id:approved.operation_id,expected_revision:(await entry.sessions.get(id))!.revision,plan_revision:3,plan_id:bundle.plan_id,approval_id:"original_approval"});
  expect(starts).toBe(1);
  const lease=(await model.runtime.beginCreation())!;try{expect((await new DesktopCreationLiveStage(entry,lease.identity).authorization((await entry.sessions.get(id))!)).grant.capabilities).toEqual(["standard"]);}finally{lease.release();}
  const original=(await entry.admissions.get(approved.operation_id))!;
  changed=true;model.changeModel();withDefault();
  decisions=[creationDecisionSchema.parse({schema_version:2,type:"command",assistant_message:"Execute approved stage",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input}})];
  const skill=await loadCurrentScriptToVideoSkill();
  entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},commands:async()=>[createPipelineCommandDefinition({start:fail})],catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:fail}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:fail});
  await entry.controller.send({task_session_id:id,event_id:"follow_approved",text:"Continue the approved scope"});
  await entry.controller.continue({task_session_id:id,continuation_id:"approved_stage",model_call_limit:2,tool_call_limit:2,signal:signal()});

  const state=(await entry.sessions.get(id))!,stage=(await entry.admissions.get(state.operations[1]!.id))!;
  expect(starts).toBe(2);expect(stage.source.kind).toBe("stage");
  expect(runs.get(stage.task_id)?.origin).toEqual({kind:"creation",operation_id:stage.operation_id,task_session_id:id});
  expect((await metadata.get(id))!.run_task_ids).toContain(stage.task_id);
  const events=async()=>(await entry.journal.page(id,{limit:100})).items;
  const send=async(event_id=successorFeedbackId,text=successorFeedbackText)=>service.send({schema_version:1,task_session_id:id,idempotency_key:event_id,expected_revision:(await metadata.get(id))!.revision,message:text});
  const command=(text?:string):CreationDecisionV2=>creationDecisionSchema.parse({schema_version:2,type:"command",assistant_message:"Try the approved pipeline",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:text?{...input,text}:input}});
  return {root,id,entry,service,metadata,model,stage,original,turns,runs,events,send,command,
   starts:()=>starts,resourceReads:()=>resourceReads,recoverySnapshots,
   setReply:(reply:typeof replyFrom)=>{replyFrom=reply;},wrongSnapshot:()=>{wrongSnapshot=true;},
   unknownApproved:async()=>{approvedLookupStatus="unknown";await entry.controller.recover(id,original.operation_id,entry.recoveryAdmission());},
   // Unit-controlled approved transport observation; the real controller persists it.
   failApproved:async()=>{approvedLookupStatus="failed";return entry.controller.recover(id,original.operation_id,entry.recoveryAdmission());},
   async race(beforeRelease?:()=>Promise<void>){
    const entered=deferred(),release=deferred(),written=deferred();
    beforeDecision=async()=>{beforeDecision=undefined;entered.resolve();await release.promise;};
    const update=metadata.updateLatestUserMessage.bind(metadata);
    metadata.updateLatestUserMessage=async(...args)=>{await update(...args);written.resolve();};
    const run=runs.get(stage.task_id)!;runs.set(stage.task_id,{...run,status:"failed"});
    const completed=service.observeRunOutcome(stage.task_id,"failed");
    let feedback:ReturnType<typeof send>|undefined;
    try{
     await Promise.race([entered.promise,completed.then(()=>{throw Error("Outcome did not enter the decision barrier");})]);
     feedback=send();
     await Promise.race([written.promise,feedback.then(()=>{throw Error("Feedback completed before the barrier was released");})]);
     await beforeRelease?.();release.resolve();await Promise.all([completed,feedback]);
    }finally{
     release.resolve();metadata.updateLatestUserMessage=update;beforeDecision=undefined;
     await Promise.allSettled([completed,...(feedback?[feedback]:[])]);
    }
   },
   close:()=>rm(root,{recursive:true,force:true})
  };
 }catch(error){await rm(root,{recursive:true,force:true});throw error;}
}

it("retains the original approved planning link after execution and read-only feedback",async()=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  const originalMetadata=(await f.metadata.get(f.id))!;
  const run=f.runs.get(f.stage.task_id)!;f.runs.set(f.stage.task_id,{...run,status:"failed"});
  await f.service.observeRunOutcome(f.stage.task_id,"failed");
  await f.send();
  expect((await f.metadata.get(f.id))!.current_agent_session_id).toBe(originalMetadata.current_agent_session_id);
  expect(seesFeedback(f.turns.at(-1)!)).toBe(true);expect(f.starts()).toBe(2);
  expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);
  expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
 }finally{await f.close();}
},policyTestTimeoutMs);

it.each(["superseding_plan","cleared_approval"] as const)("does not retain historical approved authority after %s",async scenario=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  const current=(await f.metadata.get(f.id))!,state=(await f.entry.sessions.get(f.id))!;
  if(scenario==="superseding_plan"){
   const original=(await f.entry.planning.getBinding(current.current_agent_session_id!))!;
   const attempt=await f.entry.planning.saveAttempt({...original.attempt,operation_id:"planning_superseding",aggregate_revision:state.revision,metadata_revision:current.revision,journal_revision:(await f.entry.journal.readHead(f.id))!.revision,request_digest:"c".repeat(64)});
   const agent_session_id=`agt_${"b".repeat(32)}`;
   await f.entry.planning.saveBinding({...original,attempt,agent_session_id,plan_id:`pln_${"b".repeat(32)}`,bundle_digest:"c".repeat(64),context_digest:"d".repeat(64)});
   expect(await f.metadata.save({...current,revision:current.revision+1,current_agent_session_id:agent_session_id,agent_session_ids:[...current.agent_session_ids,agent_session_id]},current.revision)).toBe(true);
  }else{
   const run=f.runs.get(f.stage.task_id)!;f.runs.set(f.stage.task_id,{...run,status:"failed"});
   await f.entry.controller.recover(f.id,f.stage.operation_id,f.entry.recoveryAdmission());await f.failApproved();
   const settled=(await f.entry.sessions.get(f.id))!;
   await f.entry.sessions.setPolicy({task_session_id:f.id,operation_id:"clear_original_approval",expected_revision:settled.revision,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null}});
  }
  await f.send();
  expect((await f.metadata.get(f.id))!.current_agent_session_id).toBeUndefined();
  const lease=(await f.model.runtime.beginCreation())!;
  try{await expect(new DesktopCreationLiveStage(f.entry,lease.identity).authorization((await f.entry.sessions.get(f.id))!)).rejects.toThrow(/creation_stage_plan_/u);}finally{lease.release();}
  expect(f.starts()).toBe(2);expect((await f.entry.sessions.get(f.id))!.operations).toHaveLength(2);
  expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);
  expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
 }finally{await f.close();}
},policyTestTimeoutMs);

it("uncovered feedback successor: answers once and preserves the exact request chain",async()=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  const before=(await f.entry.sessions.get(f.id))!,allowance=canonicalCreationValue(before.parent_allowance??null);
  await f.race();
  expect(f.turns).toHaveLength(3);expect(seesFeedback(f.turns[1]!)).toBe(false);expect(seesFeedback(f.turns[2]!)).toBe(true);
  const events=await f.events(),user=events.find(event=>event.event_id===successorFeedbackId)!;
  const requests=events.filter(event=>event.payload.type==="model.request");expect(requests).toHaveLength(3);
  const oldDecision=events.find(event=>event.payload.type==="model.decision"&&event.payload.request_event_id===requests[1]!.event_id)!;
  const yielded=events.find(event=>event.payload.type==="continuation.yield"&&event.payload.continuation_id==="approved_stage"&&event.sequence>oldDecision.sequence)!;
  expect(requests[1]!.sequence).toBeLessThan(user.sequence);expect(user.sequence).toBeLessThan(oldDecision.sequence);
  expect(oldDecision.sequence).toBeLessThan(yielded.sequence);expect(yielded.sequence).toBeLessThan(requests[2]!.sequence);
  const freshDecision=events.find(event=>event.payload.type==="model.decision"&&event.payload.request_event_id===requests[2]!.event_id)!;
  expect(events.some(event=>event.payload.type==="assistant.response"&&event.payload.decision_event_id===freshDecision.event_id&&event.payload.text==="I will use BLUE OAK.")).toBe(true);
  expect((await f.entry.journal.readHead(f.id))!.continuation!.continuation_id).toBe(successorContinuation);
  expect(events.filter(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===successorContinuation)).toHaveLength(1);
  expect(f.starts()).toBe(2);expect(canonicalCreationValue((await f.entry.sessions.get(f.id))!.parent_allowance??null)).toBe(allowance);
  expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
  const answered=canonicalCreationValue(await f.entry.journal.readHead(f.id));
  await f.send();await f.send();
  expect(f.turns).toHaveLength(3);expect(f.starts()).toBe(2);expect(canonicalCreationValue(await f.entry.journal.readHead(f.id))).toBe(answered);
  await expect(f.send(successorFeedbackId,"A conflicting replacement")).rejects.toThrow("journal_id_conflict");
  expect(canonicalCreationValue(await f.entry.journal.readHead(f.id))).toBe(answered);
  await f.service.observeRunOutcome(f.stage.task_id,"failed");
  expect(f.turns).toHaveLength(3);expect(f.starts()).toBe(2);
 }finally{await f.close();}
},policyTestTimeoutMs);

it.each(["control","cancelled","unknown_model","unknown_receipt","pending_review"] as const)("uncovered feedback successor: retains %s ownership",async scenario=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  let reviewId:string|undefined,pendingBefore:Awaited<ReturnType<typeof f.entry.sessions.get>>;
  if(scenario==="unknown_model")f.setReply(()=>{throw Error("Controlled unknown reply");});
  await f.race(async()=>{
   if(scenario==="control")await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"feedback_control",text:"Host progression remains paused."});
   if(scenario==="cancelled")await f.entry.controller.cancel({task_session_id:f.id,operation_id:"feedback_cancel"});
   if(scenario==="unknown_receipt")await f.unknownApproved();
   if(scenario==="pending_review"){
    const running=(await f.entry.sessions.get(f.id))!;pendingBefore=running;
    const original=running.operations.find(operation=>operation.id===f.original.operation_id)!;
    expect(original.status).toBe("running");expect(original.outcome?.status).toBe("running");
    expect(original.provider_receipt).toBe(f.original.task_id);expect(original.dispatched_at).toBeDefined();
    expect(running.operations.find(operation=>operation.id===f.stage.operation_id)!.status).toBe("failed");
    const stateBefore=canonicalCreationValue(running),receiptsBefore=canonicalCreationValue(running.receipts);
    await expect(f.entry.controller.switchPolicy({task_session_id:f.id,operation_id:"feedback_interactive",expected_revision:running.revision,mode:"interactive"})).rejects.toMatchObject({code:"ACTIVE_OPERATION"});
    const denied=(await f.entry.sessions.get(f.id))!;
    expect(canonicalCreationValue(denied)).toBe(stateBefore);expect(canonicalCreationValue(denied.receipts)).toBe(receiptsBefore);
    expect(denied.receipts.some(receipt=>receipt.operation_id==="feedback_interactive")).toBe(false);
    const recovered=await f.failApproved(),settled=(await f.entry.sessions.get(f.id))!;
    expect(recovered.status).toBe("failed");expect(recovered.outcome).toEqual({status:"failed",provider_receipt:original.provider_receipt});
    expect(settled.operations.find(operation=>operation.id===f.original.operation_id)).toEqual(recovered);
    expect(settled.operations.filter(operation=>["prepared","dispatched","running","unknown"].includes(operation.status))).toEqual([]);
    expect(settled.receipts).toEqual(running.receipts);expect(settled.operations).toHaveLength(2);
    expect(canonicalCreationValue(settled.parent_allowance??null)).toBe(canonicalCreationValue(running.parent_allowance??null));
    expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
    expect(f.starts()).toBe(2);
    await f.entry.controller.switchPolicy({task_session_id:f.id,operation_id:"feedback_interactive",expected_revision:settled.revision,mode:"interactive"});
    const state=(await f.entry.sessions.get(f.id))!;reviewId="feedback_review";
    await f.entry.sessions.submitReview({task_session_id:f.id,operation_id:reviewId,expected_revision:state.revision,stage:state.session.current_stage,document_revision:state.document.revision,artifacts:[],summary:"Keep this review pending"});
    const pending=(await f.entry.sessions.get(f.id))!;
    expect(pending.session.phase).toBe("awaiting_review");expect(pending.session.pending_review?.id).toBe(reviewId);
   }
  });
  const events=await f.events(),cursor=(await f.entry.journal.readHead(f.id))!.continuation!,state=(await f.entry.sessions.get(f.id))!;
  expect(events.some(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===successorContinuation)).toBe(false);
  expect(cursor.continuation_id).toBe("approved_stage");expect(f.starts()).toBe(2);
  if(scenario==="unknown_model"){expect(f.turns).toHaveLength(2);expect(cursor.active_request?.status).toBe("unknown");}
  if(scenario==="unknown_receipt"){expect(f.turns).toHaveLength(2);expect(state.operations.find(operation=>operation.id===f.original.operation_id)!.status).toBe("unknown");}
  if(scenario==="control")expect(f.turns).toHaveLength(2);
  if(scenario==="cancelled")expect(cursor.status).toBe("cancelled");
  if(scenario==="pending_review"){
   expect(state.session.phase).toBe("awaiting_review");expect(state.session.pending_review?.id).toBe(reviewId);
   expect(f.turns).toHaveLength(2);expect(state.operations).toHaveLength(2);
   expect(state.operations.find(operation=>operation.id===f.original.operation_id)!.status).toBe("failed");
   expect(state.operations.filter(operation=>["prepared","dispatched","running","unknown"].includes(operation.status))).toEqual([]);
   expect(canonicalCreationValue(state.parent_allowance??null)).toBe(canonicalCreationValue(pendingBefore!.parent_allowance??null));
   // Terminal observation retains every dispatch, authorization, cost reservation and receipt pin.
   expect(state.operations.map(({status:_status,outcome:_outcome,updated_at:_updated,...reserved})=>reserved)).toEqual(pendingBefore!.operations.map(({status:_status,outcome:_outcome,updated_at:_updated,...reserved})=>reserved));
   expect(state.operations.filter(operation=>operation.dispatched_at!==undefined)).toHaveLength(2);
   expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
  }
 }finally{await f.close();}
},policyTestTimeoutMs);

it("uncovered feedback successor: preserves an unknown in-flight stage receipt",async()=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  const run=f.runs.get(f.stage.task_id)!;f.runs.set(f.stage.task_id,{...run,status:"interrupted"});
  await f.send();
  const cursor=(await f.entry.journal.readHead(f.id))!.continuation!,state=(await f.entry.sessions.get(f.id))!;
  expect(cursor.continuation_id).toBe("approved_stage");expect(cursor.active_action?.operation_id).toBe(f.stage.operation_id);
  expect(state.operations.find(operation=>operation.id===f.stage.operation_id)!.status).toBe("unknown");
  expect(f.turns).toHaveLength(1);expect(f.starts()).toBe(2);
  expect((await f.events()).some(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===successorContinuation)).toBe(false);
 }finally{await f.close();}
},policyTestTimeoutMs);

it.each(["changed_request","wrong_snapshot","exhausted_allowance"] as const)("uncovered feedback successor: denies %s without new provider work",async scenario=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  const before=(await f.entry.sessions.get(f.id))!,allowance=canonicalCreationValue(before.parent_allowance??null);
  let attempted=false;
  f.setReply(turn=>{
   if(seesFeedback(turn)&&!attempted){attempted=true;return f.command(scenario==="changed_request"?"Unapproved successor replacement":undefined);}
   return feedbackReply(turn);
  });
  await f.race(async()=>{if(scenario==="wrong_snapshot")f.wrongSnapshot();});
  expect(attempted).toBe(true);expect(seesFeedback(f.turns[2]!)).toBe(true);expect(f.starts()).toBe(2);
  const reason=scenario==="changed_request"?"creation_stage_approved_scope_mismatch":scenario==="wrong_snapshot"?"creation_stage_provider_snapshot_mismatch":"BUDGET_EXCEEDED";
  expect(canonicalCreationValue(await f.events())).toContain(reason);
  const after=(await f.entry.sessions.get(f.id))!;
  expect(after.operations).toHaveLength(2);expect(canonicalCreationValue(after.parent_allowance??null)).toBe(allowance);
  expect(await f.entry.admissions.get(f.original.operation_id)).toEqual(f.original);expect(await f.entry.admissions.get(f.stage.operation_id)).toEqual(f.stage);
  expect(f.stage.models).toEqual(f.original.models);expect(f.stage.resources).toEqual(f.original.resources);expect(f.stage.provider_snapshot).toEqual(f.original.provider_snapshot);expect(f.stage.budget).toEqual(f.original.budget);
 }finally{await f.close();}
},policyTestTimeoutMs);

it("uncovered feedback successor: rejects a stale effect before answering latest feedback",async()=>{
 const f=await createUncoveredFeedbackFixture();
 try{
  f.setReply(turn=>seesFeedback(turn)?feedbackReply(turn):f.command());
  await f.race();
  expect(f.turns).toHaveLength(3);expect(seesFeedback(f.turns[1]!)).toBe(false);expect(seesFeedback(f.turns[2]!)).toBe(true);
  expect(canonicalCreationValue(await f.events())).toContain("stale_candidate");
  expect(f.starts()).toBe(2);expect((await f.entry.sessions.get(f.id))!.operations).toHaveLength(2);
 }finally{await f.close();}
},policyTestTimeoutMs);
