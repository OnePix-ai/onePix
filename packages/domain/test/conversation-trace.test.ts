import { expect, it } from "vitest";
import { isCollaborationAddress, collaborationIndex, conversationTrace, taskConversationEventSchema, type CollaborationProgress, type TaskConversationEventV1 } from "../src/index.js";

const session = "task_session_" + "s".repeat(26);
it("excludes invalid and private timing records even when given structurally typed input",()=>{
  const row=event(1,{type:"creation.stage",label:"Action completed",status:"completed",review:false},"op1");
  const timing={kind:"tool",elapsed_ms:800,execution_ms:500,other_ms:300} as const;
  for(const patch of [{raw:"PRIVATE"},{other_ms:201},{execution_ms:-1},{elapsed_ms:0.5},{at_limit:"PRIVATE"}]){
    const unsafe={...row,creation:{...row.creation!,timing:{...timing,...patch}}} as TaskConversationEventV1;
    expect(taskConversationEventSchema.safeParse(unsafe).success).toBe(false);
    expect(conversationTrace({task_session_id:session,conversation:[unsafe]}).events[0]).not.toHaveProperty("timing");
  }
});
it("exports a workspace failure without private diagnostics or unrelated action data",()=>{
 const stage=event(1,{type:"creation.stage",label:"Action failed",status:"failed",review:false,
   summary:{tool:"workspace.read",operation:"command",facts:[]}},"read1");
 const inspect=(code:string,tool="workspace.read")=>{
  const item={...stage,payload:{...stage.payload,summary:{tool,operation:"command",facts:[]},workspace_failure:code}} as TaskConversationEventV1;
  return {valid:taskConversationEventSchema.safeParse(item).success,
    receipt:conversationTrace({task_session_id:session,conversation:[item]}).events[0]};
 };
 expect(inspect("workspace_file_not_found")).toMatchObject({valid:true,receipt:{workspace_failure:"workspace_file_not_found"}});
 expect(inspect("/private/path").valid).toBe(false);
 expect(inspect("/private/path").receipt).not.toHaveProperty("workspace_failure");
 expect(inspect("workspace_file_not_found","assets.query").receipt).not.toHaveProperty("workspace_failure");
 const history={...stage,payload:{...stage.payload,summary:{tool:"creation.history.read",operation:"command",facts:[]},
  history_failure:"history_offset_not_utf8_boundary"}} as TaskConversationEventV1;
 expect(taskConversationEventSchema.safeParse(history).success).toBe(true);
 expect(conversationTrace({task_session_id:session,conversation:[history]}).events[0]).toHaveProperty("history_failure","history_offset_not_utf8_boundary");
});
it("exports only bounded interruption evidence without attributing an unsent turn to a provider call",()=>{
  const interruption={schema_version:1,reason:"execution_lease_lost",request_status:"not_dispatched",
    model_id:"provider/text-v1",lease_reason:"keepalive",heartbeat_gap_ms:2400} as const;
  const paused=event(2,{type:"creation.stage",label:"Creation interrupted",status:"yielded",review:false,interruption});
  expect(taskConversationEventSchema.parse(paused).payload).toMatchObject({interruption});
  const trace=conversationTrace({task_session_id:session,conversation:[
    event(1,{type:"creation.stage",label:"Model request started",status:"running",review:false}),paused,
  ]});
  expect(trace.events.at(-1)).toMatchObject({type:"creation.stage",label:"Creation interrupted",interruption});
  expect(trace.events.at(-1)).not.toHaveProperty("request_number");
  for(const patch of [{model_id:"sk-private-key"},{heartbeat_gap_ms:-1},{heartbeat_gap_ms:86400001},
    {request_status:"private"},{lease_reason:"private"},{raw:"private"}]){
    const unsafe={...paused,payload:{...paused.payload,interruption:{...interruption,...patch}}} as TaskConversationEventV1;
    expect(taskConversationEventSchema.safeParse(unsafe).success).toBe(false);
    expect(conversationTrace({task_session_id:session,conversation:[unsafe]}).events[0]).not.toHaveProperty("interruption");
  }
});
it("publishes only bounded model rate limit evidence in inspect and trace copies",()=>{
  const rate_limit = {schema_version:1, http_status:429, reason:"tokens", outcome:"paused", attempt:3,
    request_id_hash:"0123456789ab", model_id:"provider/text-model:latest", retry_after_ms:5_000, retry_at:"2026-12-01T00:00:05Z"} as const;
  const failed=event(1,{type:"assistant.failure",stage:"conversation",code:"PROVIDER_RATE_LIMITED",retryable:true,rate_limit});
  expect(taskConversationEventSchema.parse(failed).payload).toMatchObject({rate_limit});
  const trace=conversationTrace({task_session_id:session,conversation:[failed]});
  expect(trace.events).toMatchObject([{type:"assistant.failure",code:"PROVIDER_RATE_LIMITED",rate_limit}]);
  for(const patch of [{model_id:"sk-private-key"}, {model_id:"text:sk-private-key"}, {model_id:"provider/github_pat_private"},
    {model_id:"https://host/private"}, {model_id:"../secret"}, {model_id:"private prompt"},
    {request_id_hash:"raw-private"}, {message:"private"}, {attempt:0}, {delay_ms:-1}, {retry_at:"private"}]) {
    const unsafe={...failed,payload:{...failed.payload,rate_limit:{...rate_limit,...patch}}};
    expect(taskConversationEventSchema.safeParse(unsafe).success).toBe(false);
    expect(JSON.stringify(conversationTrace({task_session_id:session,conversation:[unsafe]}))).not.toMatch(/private|secret/);
  }
});
function event(sequence: number, payload: TaskConversationEventV1["payload"], action?: string): TaskConversationEventV1 {
  return {
    schema_version: 1, task_session_id: session, sequence, payload,
    timestamp: new Date(sequence * 1000).toISOString(), event_id: "task_session_event_" + String(sequence).padStart(26, "0"),
    ...(action ? {creation:{event_id:"event" + sequence, stage:"brief", document_revision:2, action_event_id:action}} : {}),
  };
}

const review: CollaborationProgress = {
  role:"director", round:1, status:"queued", task:"private assignment", tools:[], skill:"director",
};
const child = (sequence:number, progress:CollaborationProgress) => event(sequence, {
  type:"creation.stage", label:"Collaboration progress", review:false,
  status:progress.status === "succeeded" ? "completed" : progress.status === "failed" ? "failed" : "running",
  collaboration:progress,
}, "delegation");

it("retains bounded collaboration details for the conversation, excluding raw tool payloads", () => {
  expect(taskConversationEventSchema.parse(child(0, review)).payload).toMatchObject({collaboration:review});
  for (const invalid of [
    {role:"owner"}, {round:3}, {task:"a".repeat(1025)}, {advice:"a".repeat(4097)},
    {tools:["private path"]}, {tools:Array(13).fill("read")}, {sources:["a".repeat(129)]}, {raw_output:{}},
  ]) expect(taskConversationEventSchema.safeParse(child(0,{...review,...invalid} as CollaborationProgress)).success).toBe(false);
});

it("groups dispatched child calls by action, role and round without copying private text or counting queued work", () => {
  const running:CollaborationProgress = {...review,status:"running",tools:["creation.read"]};
  const done:CollaborationProgress = {...running,status:"succeeded",advice:"private advice",sources:["private location"],
    elapsed_ms:72,input_tokens:260,output_tokens:75};
  const second:CollaborationProgress = {...review, round:2, peers:["editor"], tools:["creation.read"]};
  const stage = (seq:number, label:string) => event(seq, {type:"creation.stage",label,review:false,
    status:label==="Action completed" ? "completed" : "running"}, "delegation");
  const trace = conversationTrace({task_session_id:session,conversation:[
    stage(0,"Model request started"),stage(1,"Action started"),child(2,review),
    child(3,running), child(3,running), child(4,{...review,role:"editor",status:"failed"}),
    child(5,done), child(6,second), child(7,{...second,status:"running"}),
    child(8,{...second,status:"succeeded"}), stage(9,"Action completed"),
  ]});
  expect(trace).toMatchObject({model_requests:3,child_model_requests:2,child_tools:1,tools:1});
  expect(trace.events.map(item=>item.request_number)).toEqual([1,1,undefined,2,undefined,2,undefined,3,3,1]);
  expect(trace.events[5]).toMatchObject({action_event_id:"delegation",collaboration:{
    role:"director",round:1,status:"succeeded",tools:["creation.read"],skill:"director",input_tokens:260,output_tokens:75,
  }});
  expect(JSON.stringify(trace)).not.toMatch(/private|sources|advice/u);
  expect(trace.estimated_input_tokens).toBeUndefined();
});

it("indexes the latest report per role and round, refusing ambiguous cross-revision history links", () => {
  const first = child(0,review);
  const revised = child(4,review);
  revised.creation!.document_revision++;
  const {panels,byAction} = collaborationIndex([revised,child(2,{...review,status:"succeeded"}),first,
    child(1,{...review,role:"editor"}),child(3,{...review,round:2})]);
  expect(panels.size).toBe(2);
  expect(panels.get(first.event_id)?.reports.map(p=>[p.role,p.round,p.status])).toEqual([
    ["director",1,"succeeded"],["editor",1,"queued"],["director",2,"queued"],
  ]);
  expect(byAction.has("delegation")).toBe(false);
});

it("resolves unfinished child statuses after cancellation or a stopped parent without rewriting original dispatch events", () => {
  const running = child(1,{...review,status:"running"});
  const trace = conversationTrace({task_session_id:session,conversation:[child(0,review),running,
    event(2,{type:"creation.stage",label:"Action failed",status:"failed",review:false},"delegation")]});
  expect(trace.collaborations).toMatchObject([{action_event_id:"delegation",reports:[{status:"interrupted"}]}]);
  expect(trace.events[1]).toMatchObject({collaboration:{status:"running"}});
  expect(JSON.stringify(trace.collaborations)).not.toContain("private");
  const cancelled=conversationTrace({task_session_id:session,conversation:[running,
    event(2,{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false})]});
  expect(cancelled.collaborations[0]?.reports[0]?.status).toBe("cancelled");
  const partial=conversationTrace({task_session_id:session,conversation:[running],phase:"idle",conversation_next_cursor:1});
  expect(partial.collaborations[0]?.reports[0]?.status).toBe("running");
});

it("does not turn a text-filtered child into the parent outcome or count borrowed reads on a later page", () => {
  const report = child(8,{...review,status:"running",round:2,tools:["work.read"]});
  const hidden = event(9,{type:"creation.stage",label:"Collaboration progress",review:false,status:"failed"},"delegation");
  const trace = conversationTrace({task_session_id:session,conversation:[report,hidden]});
  expect(trace.collaborations[0]?.reports[0]?.status).toBe("running");
  expect(trace).toMatchObject({partial:true,tools:0,child_tools:0,child_model_requests:1});
});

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

it("compares only the latest input against its own budget even when the total exceeds that budget", () => {
  const started = (sequence:number, value:number, budget?:number) => event(sequence, {
    type:"creation.stage",status:"running",label:"Model request started",review:false,
    summary:{operation:"model",facts:[{kind:"input_tokens",value}],
      ...(budget && {context_budget:{source:"declared" as const,input_budget_tokens:budget}})},
  });
  const conversation = [started(0,798000,850000),started(1,598841,900000),started(2,202967,959040)];
  const page={task_session_id:session,conversation};
  expect(conversationTrace(page)).toMatchObject({
    estimated_input_tokens:1599808,measured_requests:3,
    context:{input_tokens:202967,input_budget_tokens:959040,utilization_percent:21.2},
  });
  const older = conversationTrace({...page,conversation:[...conversation,started(3,750)]});
  expect(older.estimated_input_tokens).toBe(1600558);
  expect(older.context).toBeUndefined();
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

it("reserves even malformed specialist addresses for read-only follow-up",()=>{
 expect(isCollaborationAddress(" @director#act 修改镜头 ")).toBe(true);
 expect(isCollaborationAddress("@unknown#")).toBe(true);
 expect(isCollaborationAddress("the @director#act note")).toBe(false);
});
