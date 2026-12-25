import {expect,it} from "vitest";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import { directVideoOutput } from "../src/internal/utility/task-session/direct-video-output.js";
import {creationCliProgress,creationCliStatus,directRecovery} from "../src/cli-status.js";
const emptyPlan=()=>({phase:"conversing",creation:{recoverable_status:{code:"awaiting_plan_approval"}}}) as TaskSessionDetailViewV1;
it("requires a real selected plan before asking for plan approval",()=>{
 expect(creationCliStatus(emptyPlan())).toBe("ready");
 expect(creationCliStatus({...emptyPlan(),phase:"awaiting_approval",plan:{plan_id:"selected"} as never})).toBe("awaiting_plan_approval");
});
it("reports the actual failed planning attempt and preserves unknown precedence",()=>{
 expect(creationCliStatus(emptyPlan(),{status:"failed"})).toBe("failed");
 expect(creationCliStatus({...emptyPlan(),creation:{recoverable_status:{code:"model_result_unknown"}} as never},{status:"failed"})).toBe("unknown");
});

it("reports a saved plan-ready handoff with the next command", () => {
  const request = { schema_version: 1 as const, task_session_id: `task_session_${"b".repeat(26)}`, expected_revision: 4, idempotency_key: `task_session_operation_${"c".repeat(26)}` };
  const detail = { ...emptyPlan(), task_session_id: request.task_session_id, revision: 4,
    creation_planning_ready: { reply_sequence: 12, user_event_id: "original-user-event", request } };
  expect(creationCliProgress(detail, creationCliStatus(detail))).toMatchObject({
    state: "ready", reason: "planning_ready", next_action: "generate",
  });
  expect(creationCliStatus({ ...detail, last_outcome: "failed" })).toBe("ready");
});

it("reports a verified stopped local composition as resumable, including the session revision for explicit cancellation", () => {
  const current = {
    task_session_id: "task_session_" + "a".repeat(26), phase: "conversing", revision: 4,
    creation: { recoverable_status: { code: "working" }, document_revision: 2, current_stage: "brief" },
    runs: [{ task_id: "task_original", selected: true, status: "failed" }],
    creation_composition_resume_available: true,
  } as unknown as TaskSessionDetailViewV1;
  expect(creationCliProgress(current, creationCliStatus(current))).toMatchObject({
    revision:4, state:"ready", next_action:"resume", task_id:"task_original",
    reason:"local_composition_stopped", retry_generation:false, automatic_retry:false,
  });
  expect(creationCliStatus({...current, runs:[{...current.runs[0]!,status:"running"}]})).toBe("pending");
});

it("never suggests re-dispatching an operation with unknown results", () => {
  const current = {
    ...emptyPlan(),
    task_session_id: "task_session_" + "a".repeat(26),
    revision: 4,
    creation: { recoverable_status: { code: "execution_result_unknown" }, document_revision: 2, current_stage: "final" },
    runs: [],
  } as unknown as TaskSessionDetailViewV1;
  expect(creationCliProgress(current, "unknown")).toMatchObject({
    task_session_id: current.task_session_id, document_revision: 2, reason: "execution_result_unknown",
    state: "unknown", next_action: "inspect",
  });
  expect(creationCliProgress({ ...current, creation_resume_available: true }, "unknown")).toMatchObject({
    next_action: "continue",
  });
});

it("distinguishes a live owner, a stopped checkpoint and a missing dispatch receipt",()=>{
 const current = {status:"running",checkpoint:"generate_video",owner:"busy",provider:"succeeded",available:false} as const;
 expect(directRecovery(current)).toMatchObject({next_action:"wait",retry_after_ms:5000});
 expect(directRecovery({...current,owner:"free"})).toMatchObject({next_action:"resume"});
 expect(directRecovery({...current,owner:"free",provider:"dispatched"})).toMatchObject({next_action:"reconcile",billing_status:"unknown"});
 expect(directRecovery({...current,owner:"free",status:"failed",provider:"dispatched"})).toMatchObject({next_action:"reconcile",failed_stage:"generate_video"});
 expect(directRecovery({...current,status:"completed",available:true})).toMatchObject({next_action:"export"});
});

it("uses the requested video canvas and duration for the initial brief and distinguishes unknown duration",()=>{
 const input={width:1920,height:1080,parameters:{duration:5}};
 expect(directVideoOutput("image-to-video",input)).toMatchObject({width:1920,height:1080,duration_frames:150});
 expect(directVideoOutput("image-to-video",{...input,parameters:{}})?.duration_frames).toBeUndefined();
 expect(directVideoOutput("standard",input)).toBeUndefined();
});

import { localRunProgress, journalProgress } from "../src/cli-recovery.js";
it("preserves a finalized shot and distinguishes a stale composition from a live worker",()=>{
 const finalized={completed_stage:"finalize",next_stage:null};
 expect(localRunProgress("image-to-video","failed",finalized,"free")).toMatchObject({
  publication_status:"pending_verification",next_action:"resume",recovery_scope:"publication_only",retry_generation:false});
 expect(localRunProgress("image-to-video","failed",{...finalized,next_stage:"generate"},"free")).toBeUndefined();
 const compose={completed_stage:"setup_environment",next_stage:"post_production"};
 expect(localRunProgress("creation.compose","running",compose,"free")).toMatchObject({next_action:"resume",execution_owner:"free"});
 expect(localRunProgress("creation.compose","running",compose,"busy")).toMatchObject({next_action:"wait"});
 expect(localRunProgress("creation.compose","running",compose,"unknown")).toMatchObject({next_action:"inspect"});
});
it("does not attribute an earlier shot's failure to a blocked summary",async()=>{
 const operation_id="task_session_operation_"+"a".repeat(26);
 const rows=[{type:"action.intent",operation_id:"previous"},{type:"user.message"},
  {type:"control.notice",text:"Creation intent grant: "+operation_id+" "+"b".repeat(64)},
  {type:"context.compaction.failure",reason:"invalid_summary"},{type:"continuation.yield",reason:"context_compaction_failed"}];
 const progress=await journalProgress({visit:async(_,visit)=>{for(const [sequence,payload] of rows.entries())visit({payload,sequence} as never);}},"test");
 expect(progress).toMatchObject({operation_id,dispatch_state:"not_dispatched",blocked_reason:"context_compaction_failed",next_action:"continue",automatic_retry:false});
});

it("finds the exact continue receipt even after a subsequent intent or user message",async()=>{
 const operation_id="task_session_operation_"+"c".repeat(26),task_session_id="task_session_"+"a".repeat(26);
 const rows=[{type:"action.intent",operation_id:"previous"},
  {type:"control.notice",text:"Continue creation: "+JSON.stringify({schema_version:1,operation_id,task_session_id,document_revision:28,expected_revision:201})},
  {type:"action.intent",operation_id:"compose"},
  {type:"user.message",text:"new turn"},{type:"action.intent",operation_id:"other"}];
 const progress=await journalProgress({visit:async(_,visit)=>{for(const [sequence,payload] of rows.entries())visit({payload,sequence} as never);}},task_session_id,operation_id);
 expect(progress).toMatchObject({operation_id,action_operation_id:"compose"});
 const {creationCliSchemas}=await import("@onepix/agent-execution");
 expect(creationCliSchemas.status.parse({schema_version:1,task_session_id,operation_id})).toMatchObject({operation_id});
});
