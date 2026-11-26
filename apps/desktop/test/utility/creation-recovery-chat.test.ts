import {expect,it,vi} from "vitest";
import {creationJournalEventSchema,type CreationDecisionV2,type CreationTurnV2} from "@onepix/agent-contracts";
import {creationStateSchema} from "@onepix/application";
import {taskSessionSchema} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {createCreationRecoveryChat} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-recovery-chat.js";
import * as stoppedComposition from "../../../../packages/node-engine/src/internal/utility/task-session/cancelled-pipeline-recovery.js";

const id = `task_session_${"c".repeat(26)}`;
const now = "2026-11-26T00:00:00Z";

function fixture(response:CreationDecisionV2){
  const document = {...creationFixture(),revision:11};
  const state = creationStateSchema.parse({
    schema_version:2,revision:11,document,undo_stack:[],redo_stack:[],receipts:[],
    session:{task_session_id:id,scope:"global",phase:"awaiting_review",current_stage:"final",resource_catalog_revision:4,confirmations:[],
      pending_review:{id:"review_current",stage:"final",document_revision:11,artifacts:[],summary:"Original review"},
      execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null},created_at:now,updated_at:now},
    operations:[{id:"old_compose",capability:"creation.compose",document_revision:9,status:"cancelled",
      stage:"final",input_revision:9,input_digest:"a".repeat(64),resource_versions:[],estimated_cost:{kind:"unknown"},
      authorization:{input_revision:9,approved_plan_revision:null,max_calls:1,max_cost_microunits:0},provider_id:"desktop_pipeline",
      created_at:now,updated_at:now,dispatched_at:now,cancel_requested_at:now,provider_receipt:"task_old_compose",
      late_outcome:{status:"failed",error:{code:"WORKFLOW_FAILED",retryable:false}}}],
  });
  const metadata = taskSessionSchema.parse({schema_version:1,task_session_id:id,output_policy:"global",run_task_ids:[],agent_session_ids:[],
    display_title:"Saved film",kind:"agent",phase:"idle",revision:9,created_at:now,updated_at:now});
  const event = (sequence:number,payload:unknown)=>creationJournalEventSchema.parse({schema_version:2,task_session_id:id,
    event_id:`message_${sequence}`,sequence,timestamp:now,stage:"final",document_revision:11,payload});
  const events = [
    event(0,{type:"user.message",text:"Use the current footage."}),
    event(1,{type:"recovery.chat.message",text:"What failed?"}),
    event(2,{type:"recovery.chat.reply",message_event_id:"message_1",text:"The last export stopped."}),
    event(3,{type:"recovery.chat.message",text:"Can we keep the title?"}),
  ];
  const decide = vi.fn(async(_turn:CreationTurnV2)=>response);
  const release = vi.fn(), entry = {} as never;
  const beginCreation = vi.fn(async()=>({decisions:{capabilities:{vision:false},decide},release}) as never);
  const answer = createCreationRecoveryChat(entry,{beginCreation});
  return {answer,state,metadata,events,message:events.at(-1)!,decide,release,beginCreation};
}

it("grounds a safe fresh answer in current work, bounded history, and the historical operation status",async()=>{
  const f=fixture({type:"reply",schema_version:2,assistant_message:"The title remains in the saved artwork.",rolling_summary:"Title preserved"});
  const before=structuredClone(f.state);
  await expect(f.answer(f.state,f.metadata,f.events,f.message,new AbortController().signal)).resolves.toBe("The title remains in the saved artwork.");
  expect(f.decide).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    recovery_chat:true, current_user_request:{event_id:"message_3",sequence:3,text:"Can we keep the title?"},
    document:expect.objectContaining({revision:11}),tools:[],remaining_tool_calls:0,
    review_state:{pending_review:{id:"review_current",stage:"final",document_revision:11,artifacts:[]},confirmations:[]},
    messages:[
      {role:"user",text:"Use the current footage.",previews:[]},
      {role:"user",text:"What failed?",previews:[]},
      {role:"assistant",text:"The last export stopped.",previews:[]},
      {role:"user",text:"Can we keep the title?",previews:[]},
    ],
    observations:[expect.objectContaining({operation_id:"old_compose",status:"failed",
      output:{operation_status:"cancelled",document_revision:9,outcome_status:"failed",error:{code:"WORKFLOW_FAILED",retryable:false},has_unresolved_provider_call:false}})],
  }),expect.objectContaining({signal:expect.any(AbortSignal)}));
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(f.state).toEqual(before);
});

it("drops a stale work request before obtaining a model lease",async()=>{
  const f=fixture({type:"reply",schema_version:2,assistant_message:"Reply",rolling_summary:"Summary"});
  await expect(f.answer(f.state,f.metadata,f.events,{...f.message,document_revision:9},new AbortController().signal))
    .rejects.toThrow("creation_recovery_chat_owner_mismatch");
  expect(f.beginCreation).not.toHaveBeenCalled();
});

it("keeps a proved historical native failure distinct from the unconfirmed ledger",async()=>{
  const f=fixture({type:"reply",schema_version:2,assistant_message:"The old composition stopped.",rolling_summary:"Original failure"});
  f.state.operations[0]!.late_outcome={status:"unknown",provider_receipt:"task_old_compose"};
  const proof=vi.spyOn(stoppedComposition,"cancelledLocalComposition").mockResolvedValue({
    admission:{operation_id:"old_compose"},run:{error:{code:"WORKFLOW_FAILED",retryable:false}},
  } as never);
  try{
    await f.answer(f.state,f.metadata,f.events,f.message,new AbortController().signal);
    expect(f.decide.mock.calls[0]?.[0].observations[0]).toMatchObject({
      status:"failed",output:{operation_status:"cancelled",document_revision:9,outcome_status:"unknown",
        historical_native_failure:{code:"WORKFLOW_FAILED",retryable:false}},
    });
    expect(f.decide.mock.calls[0]?.[0].native_outcome).toBeUndefined();
    expect(f.state.operations[0]?.late_outcome?.status).toBe("unknown");
  }finally{proof.mockRestore();}
});
