import { createProviderConfigSnapshot, verifyProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { agentPlanBundleSchema, creationDecisionSchema, type CreationDecisionV1 } from "@onepix/agent-contracts";
import { canonicalCreationValue, createStandardInput, unwrapResource } from "@onepix/application";
import { FileResourceCatalog, FileTaskSessionStore, FsTaskWorkspaceStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";
import { skillManifestSchema } from "@onepix/skills";
import type { CreationTurnV1 } from "@onepix/agent-contracts";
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

// Exercises real create/approval/journal/stage authorization. The kernel transport
// only counts submissions; media execution/publishing is covered in the live chain.
it.each(["preserve","changed_request","wrong_restored_snapshot","feedback_before_request","feedback_after_request"] as const)("binds approved stage to original models and resources: %s",async scenario=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-stage-policy-")));
 try{
  const id=`task_session_${"p".repeat(26)}`,tasksRoot=join(root,"tasks"),globalRoot=join(root,"global");await mkdir(globalRoot);
  const workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),projects=new FsProjectRepository(join(root,"projects"));
  const files=new ProjectFileService({globalWorkspaceRoot:globalRoot,projects,resources:new TaskResourceStore(tasksRoot),previewProtocol:new ProjectPreviewProtocol({globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:fail,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
  let decisions:CreationDecisionV1[]=[];const turns:CreationTurnV1[]=[];let beforeDecision:(()=>Promise<void>)|undefined;
  const succeeds=["preserve","feedback_before_request","feedback_after_request"].includes(scenario);
  const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{turns.push(turn);await beforeDecision?.();return decisions.shift()??{schema_version:1,type:"reply",assistant_message:"Ready",rolling_summary:"Ready"};}});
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
  const service=new CreationTaskSessionService({entry,metadata,clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},plan:fail,approve:fail,cancel:fail,reject:fail,get:fail}});
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard","image-to-video"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
  await new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()}).describe(id);
  const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"model-b"};
  const input=createStandardInput({schema_version:2,mode:"fixed",text:"Approved script",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.160x90.fixture",version:"1.0.0",digest:"a".repeat(64)})});
  await workspaces.create({schema_version:1,task_id:"task_original_plan",display_title:"Original plan",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
  const approved=await entry.prepareApproved({task_id:"task_original_plan",task_session_id:id,operation_id:"approved_original",request:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input}),budget:{max_calls:2,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"}});
  const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input},skill:{id:"script-to-video",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:100,max_time_ms:1000,max_tool_calls:2},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}});
  entry.controller.dependencies.plans={resolve:async()=>({plan_revision:3,bundle,input:approved})};
  await entry.controller.approvePlan({task_session_id:id,operation_id:approved.operation_id,expected_revision:(await entry.sessions.get(id))!.revision,plan_revision:3,plan_id:bundle.plan_id,approval_id:"original_approval"});
  expect(starts).toBe(1);const readsAtApproval=resourceReads;
  const lease=(await model.runtime.beginCreation())!;try{expect((await new DesktopCreationLiveStage(entry,lease.identity).authorization((await entry.sessions.get(id))!)).grant.capabilities).toEqual(["standard"]);}finally{lease.release();}
  const original=(await entry.admissions.get(approved.operation_id))!;
  changed=true;model.changeModel();withDefault();
  decisions=[creationDecisionSchema.parse({schema_version:1,type:"command",assistant_message:"Execute approved stage",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:scenario==="changed_request"?{...input,text:"Unapproved replacement"}:input}})];
  const skill=skillManifestSchema.parse(JSON.parse(await readFile("resources/skills/script-to-video.v1.json","utf8")));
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
   }
  }else expect(state.operations).toHaveLength(1);
 }finally{await rm(root,{recursive:true,force:true});}
},30000);
