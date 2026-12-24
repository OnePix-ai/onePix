import { expect, it } from "vitest";
import { conversationTrace, type TaskConversationEventV1 } from "../src/index.js";

const session = "task_session_" + "s".repeat(26);
function event(sequence: number, payload: TaskConversationEventV1["payload"], action?: string): TaskConversationEventV1 {
  return {
    schema_version: 1, task_session_id: session, sequence, payload,
    timestamp: new Date(sequence * 1000).toISOString(), event_id: "task_session_event_" + String(sequence).padStart(26, "0"),
    ...(action ? {creation:{event_id:"event" + sequence, stage:"brief", document_revision:2, action_event_id:action}} : {}),
  };
}

it("summarizes only the visible ordered task receipts, counting a request or tool once across outcomes", () => {
  const request = event(1, {type:"creation.stage",status:"running",label:"Model request started",review:false,
    summary:{operation:"model",facts:[{kind:"input_tokens",value:1800}], context_budget:{source:"declared",input_budget_tokens:3000}}});
  const trace = conversationTrace({task_session_id:session,conversation_next_cursor:5, conversation:[
    request, request, event(0, {type:"user.message",message:"private prompt"}),
    {...event(3,{type:"assistant.failure",stage:"planning",retryable:false,code:"WORKFLOW_FAILED"}),task_session_id:"other"},
    event(2, {type:"creation.stage",status:"running",label:"Action started",review:false,summary:{operation:"command",tool:"creation.compose",facts:[]}},"compose"),
    event(3, {type:"creation.stage",status:"failed",label:"Action failed",review:false,summary:{operation:"command",tool:"creation.compose",facts:[{kind:"elapsed_ms",value:72}]}},"compose"),
    event(4, {type:"assistant.reply",message:"private reply",rolling_summary:"private summary",rolling_summary_revision:1,decision:"continue"}),
  ]});
  expect(trace).toMatchObject({ partial:true, turns:1, steps:2, model_requests:1, tools:1,
    estimated_input_tokens:1800, context:{input_tokens:1800,input_budget_tokens:3000, source:"declared"} });
  expect(trace.events.map(item=>item.sequence)).toEqual([1,2,3]);
  expect(trace.events.at(-1)).toMatchObject({status:"failed",action_event_id:"compose",summary:{tool:"creation.compose"}});
  expect(JSON.stringify(trace)).not.toMatch(/private|WORKFLOW_FAILED/u);
});

it("does not mistake retries, missing measurements or unknown labels for observed usage", () => {
  const trace=conversationTrace({task_session_id:session,conversation:[
    event(8, {type:"creation.stage",status:"failed",label:"Model request failed",review:false,summary:{operation:"model",facts:[{kind:"input_tokens",value:200}]}}),
    event(9, {type:"creation.stage",status:"running",label:"private operation",review:false}),
    event(10, {type:"system.notice",notice:"planning_failed",code:"invalid"}),
  ]});
  expect(trace.partial).toBe(true);
  expect(trace.estimated_input_tokens).toBeUndefined();
  expect(trace.context).toBeUndefined();
  expect(trace.events.at(-1)).toMatchObject({code:"invalid"});
  expect(JSON.stringify(trace)).not.toContain("private");
});
