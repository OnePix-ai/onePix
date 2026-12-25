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

it("preserves turn boundaries and request numbers without retaining message bodies or attachment references", () => {
  const first = event(0, {type:"user.message",message:"private user message"}, "start");
  const next = event(4, {type:"user.message",message:"private second message"}, "second");
  const reply = event(6, {type:"assistant.reply",message:"private reply",rolling_summary:"private summary",
    rolling_summary_revision:1,decision:"continue"}, "reply");
  const model = {type:"creation.stage",status:"running",label:"Model request started",review:false} as const;
  const tool: TaskConversationEventV1["payload"] = {type:"creation.stage",status:"running",label:"Action started",review:false,
    summary:{operation:"command",tool:"creation.compose",facts:[]}};
  const trace = conversationTrace({task_session_id:session,conversation:[
    next,first,first,event(1,model),event(2,tool,"read"),event(3,model),event(5,model),
    {...reply,creation:{...reply.creation!,reply_to_event_id:first.creation!.event_id}},
  ]});
  expect(trace.boundaries.map(item => [item.type,item.turn,item.sequence])).toEqual([
    ["user.message",1,0],["user.message",2,4],["assistant.reply",1,6],
  ]);
  expect(trace.events.map(item => [item.turn,item.request_number])).toEqual([[1,1],[1,1],[1,2],[2,3]]);
  expect(trace).toMatchObject({turns:2,model_requests:3,tools:1});
  expect(JSON.stringify(trace)).not.toContain("private");
});

it("does not attach a previous turn's request or infer a start time when earlier records are absent", () => {
  const trace=conversationTrace({task_session_id:session,conversation:[
    event(7,{type:"creation.stage",status:"completed",label:"Action completed",review:false},"earlier"),
    event(8,{type:"creation.stage",status:"running",label:"Model request started",review:false}),
    event(9,{type:"user.message",message:"private"}),
    event(10,{type:"system.notice",notice:"task_cancelled"}),
  ]});
  expect(trace.events.map(item=>[item.turn,item.request_number])).toEqual([[0,undefined],[0,1],[1,undefined]]);
  expect(trace.partial).toBe(true);
});

it("pairs model and compaction receipts by their public request identities without counting an outcome twice", () => {
  const stage = (sequence:number,label:string,id:string) => {
    const value=event(sequence,{type:"creation.stage",status:label.endsWith("started")?"running":"completed",label,review:false},"sample");
    return {...value,creation:{...value.creation!,request_event_id:id}};
  };
  const trace = conversationTrace({task_session_id:session,conversation:[
    stage(0,"Model request started","req.1"),stage(1,"Context compaction started","pack.2"),
    stage(2,"Context compaction completed","pack.2"),stage(3,"Model response received","req.1"),
    stage(4,"Context compaction failed","/private/file.html"),
  ]});
  expect(trace.events.map(item=>item.request_event_id)).toEqual(["req.1","pack.2","pack.2","req.1",undefined]);
  expect(trace.events.map(item=>item.type==="creation.stage" && item.label)).toEqual([
    "Model request started","Context compaction started","Context compaction completed","Model response received","Context compaction failed",
  ]);
  expect(trace.model_requests).toBe(1);
  expect(JSON.stringify(trace)).not.toContain("private");
});
