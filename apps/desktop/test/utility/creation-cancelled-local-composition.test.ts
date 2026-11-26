import { afterEach, expect, it, vi } from "vitest";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationAdmissionSchema, creationJournalEventSchema } from "@onepix/agent-contracts";
import { pipelineCheckpointSchema, pipelineRequestSchema, taskEventRecordSchema, taskRunSchema } from "@onepix/domain";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import * as recovery from "../../../../packages/node-engine/src/internal/utility/task-session/cancelled-pipeline-recovery.js";
import { intentDigest } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-intent.js";

const id=`task_session_${"a".repeat(26)}`;
const operation_id="original_composition",continuation_id="original_turn",task_id=recovery.creationStageTaskId(id,operation_id);
const before="2026-11-26T01:50:51.911Z",cancelled="2026-11-26T14:30:12.653Z";
const error={code:"WORKFLOW_FAILED" as const,message:"Pipeline execution failed",retryable:false};
const reason="creation_local_composition_cancelled_after_failure";
const variants=["legacy","settled ledger","settled journal","other unknown","foreign snapshot","foreign pipeline","missing terminal","later failure","published output","foreign cancellation","prior completion","foreign reconciliation"] as const;
afterEach(()=>vi.restoreAllMocks());

function fixture(variant: typeof variants[number]){
  const document={...creationFixture(),revision:9};
  const execution_policy={schema_version:1 as const,mode:"plan_review" as const,approved_plan_revision:null};
  const initialBody={operation_id:"initialize",task_session_id:id,scope:"global" as const,document:{...document,revision:0}};
  const initial={...initialBody,schema_version:2,identity_digest:intentDigest(initialBody),created_at:before};
  const permanentTask="task_workspace_owner";
  vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue({session_id:id,task_id:permanentTask,scope:{kind:"global"},
    source:"initialization",source_operation_id:initial.operation_id,original_sha256:initial.identity_digest,revoked:false} as never);
  const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,
    intent:{execution_id:"composition_execution",owner:{kind:"creation",admission_id:"composition_owner"}},expected_owner_digest:"a".repeat(64)}});
  const command={purpose:"export"};
  const events=[
    {type:"continuation.start",continuation_id,model_call_limit:2,tool_call_limit:1},
    {type:"model.request",continuation_id,resource_catalog:catalogFixture(),applied_resources:[],resource_context_issues:[]},
    {type:"model.decision",continuation_id,request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Compose",tool:{id:"creation.compose",version:"1.0.0"},input:command}},
    {type:"action.intent",continuation_id,decision_event_id:"event:2",operation_id},
    {type:"action.observation",continuation_id,action_event_id:"event:3",operation_id,status:"running",output:{provider_receipt:task_id}},
    {type:"control.notice",text:"The user cancelled future progression."},
    {type:"continuation.cancel",continuation_id:variant==="foreign cancellation"?"different_turn":continuation_id,reason:"user_cancelled"},
    ...(variant==="settled journal"||variant==="foreign reconciliation"?[{type:"action.reconciliation",continuation_id,action_event_id:"event:3",decision_event_id:"event:2",operation_id,status:"failed",output:{reason}}]:[]),
  ].map((payload,sequence)=>creationJournalEventSchema.parse({schema_version:2,task_session_id:id,
    event_id:payload.type==="action.reconciliation"&&variant!=="foreign reconciliation"?`reconcile_${intentDigest("event:3").slice(0,40)}`:`event:${sequence}`,sequence,
    stage:"final",document_revision:9,timestamp:sequence<5?before:cancelled,payload}));
  const base=creationAdmissionSchema.parse({schema_version:2,scope:"global",task_id,task_session_id:id,operation_id,document,input_revision:9,
    workspace_output_owner:{schema_version:1,task_session_id:id,task_id:permanentTask,original_sha256:initial.identity_digest},
    resource_catalog_revision:0,resources:[],models:[],request,budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},
    intent_journal_revision:4,input_digest:intentDigest(request),identity_digest:"b".repeat(64),admitted_at:before,
    source:{kind:"stage",continuation_id,action_event_id:"event:3",action_digest:intentDigest(events[3]),decision_event_id:"event:2",decision_digest:intentDigest(events[2]),
      command_input_digest:intentDigest(command),model_digest:"c".repeat(64),execution_policy,
      authorization:{kind:"initialization",approved_plan_revision:null,operation_id:initial.operation_id,identity_digest:initial.identity_digest}}});
  const admission=creationAdmissionSchema.parse({...base,identity_digest:intentDigest(creationAdmissionIdentity(base))});
  const operation={id:operation_id,stage:"final",status:"cancelled",cancel_requested_at:cancelled,dispatched_at:before,provider_id:"desktop_pipeline",provider_receipt:task_id,
    capability:"creation.compose",document_revision:9,input_revision:9,input_digest:admission.input_digest,admission_digest:admission.identity_digest,
    command_input_digest:admission.source.kind==="stage"?admission.source.command_input_digest:null,resource_versions:document.resource_bindings,
    authorization:creationAdmissionAuthorization(admission),outcome:{status:"unknown",provider_receipt:task_id},
    late_outcome:["settled ledger","settled journal","foreign reconciliation"].includes(variant)?{status:"failed",provider_receipt:task_id,error:{code:error.code,retryable:false}}:{status:"unknown",provider_receipt:task_id}};
  const state={revision:107,document:{...document,revision:11},session:{task_session_id:id,scope:"global",phase:"working",current_stage:"final",execution_policy},
    operations:[...(variant==="other unknown"?[{id:"unrelated",status:"unknown",provider_receipt:"task_unrelated"}]:[]),operation]};
  const run=taskRunSchema.parse({schema_version:1,task_id,pipeline_id:variant==="foreign pipeline"?"short-drama":"creation.compose",pipeline_version:"1.0.0",
    provider_invocation_scope:"agent-interactive",status:"failed",error,origin:{kind:"creation",operation_id,task_session_id:id},created_at:before,
    updated_at:variant==="later failure"?"2026-11-26T14:31:00.000Z":before});
  const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:"creation.compose",pipeline_version:"1.0.0",completed_stage:"setup_environment",next_stage:"post_production",
    context:{schema_version:1,task_id,input:request.input,admitted:true,receipt_ref:null,output:null},external_task_refs:{},original_request:request,request_sha256:admission.input_digest,updated_at:before});
  const native=[{type:"pipeline.started",pipeline_id:"creation.compose",pipeline_version:"1.0.0"},{type:"stage.started",stage:"setup_environment"},
    {type:"stage.completed",stage:"setup_environment"},...(variant==="prior completion"?[{type:"pipeline.completed",output:{}}]:[]),{type:"stage.started",stage:"post_production"},
    ...(variant==="missing terminal"?[]:[{type:"pipeline.failed",error}])].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,task_id,kind:"pipeline",
      journal_sequence:sequence,event:{...event,schema_version:1,sequence,timestamp:before}}));
  const head={event_count:events.length,revision:events.length,continuation:{status:"cancelled",continuation_id}};
  const getDocument=vi.fn(async()=>variant==="foreign snapshot"?{...document,id:"another_work"}:document);
  const lookup=vi.fn(()=>{throw Error("Recovery proof cannot look up or mutate operation");});
  const entry={journal:{readHead:async()=>head,visit:async(_id:string,consume:(event:typeof events[number])=>void)=>events.forEach(consume)},
    sessions:{get:async()=>state,store:{getDocument}},admissions:{get:async()=>admission,getForTask:async()=>admission},initializations:{get:async()=>initial},lookup,
    dependencies:{root:"/private/tmp",metadata:{get:async()=>({task_session_id:id,kind:"agent",output_policy:"global",run_task_ids:[task_id]})},
      workspaces:{load:async()=>({task_id,output_policy:"global"})},events:{read:async()=>native},checkpoints:{load:async()=>checkpoint},
      tasks:{loadRun:async()=>run,loadMetadata:async()=>({status:variant==="published output"?"completed":"running"})},
      artifacts:{list:async()=>variant==="published output"?[{kind:"video",path:"media/final.mp4"}]:[{kind:"video",path:"composition/input.mp4"}]}}};
  return {entry,state,run,admission,getDocument,lookup};
}

it.each(variants)(
  "proves only the original cancelled local composition at historical revision 9 (%s)",async variant=>{
    const f=fixture(variant);
    const result=await recovery.cancelledLocalComposition(f.entry as never,id);
    if(["legacy","settled ledger","settled journal","other unknown"].includes(variant)){
      expect(result).toMatchObject({task_id,admission:f.admission,run:f.run,reason,reconciled:variant==="settled journal",
        action:{event_id:"event:3",document_revision:9},decision:{event_id:"event:2"},state:{document:{revision:11}}});
      expect(f.getDocument).toHaveBeenCalledWith(id,9);
    }else expect(result).toBeUndefined();
    expect(f.lookup).not.toHaveBeenCalled();
  });
