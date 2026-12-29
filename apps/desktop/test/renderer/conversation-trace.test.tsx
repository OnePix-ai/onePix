// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from "vitest";
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react";
import {conversationTrace, type TaskConversationEventV1} from "@onepix/domain";
import {ConversationTraceButton} from "../../src/renderer/src/features/tasks/ConversationTrace.js";

const id="task_session_"+"e".repeat(26);
function model(index:number,started=true):TaskConversationEventV1 {
  return {
    schema_version:1,task_session_id:id,event_id:"task_session_event_"+String(index).padStart(26,"0"),
    sequence:index,timestamp:new Date(index*1000).toISOString(),
    creation:{stage:"brief",event_id:"event."+index,request_event_id:"r."+(started?index:index-1),document_revision:2},
    payload:{type:"creation.stage",status:started?"running":"completed",review:false,
      label:started?"Model request started":"Model response received",
      summary:{operation:"model",facts:[{kind:started?"input_tokens":"elapsed_ms",value:started?1600:1000}]}},
  };
}
function trace(conversation:TaskConversationEventV1[]) {
  return conversationTrace({task_session_id:id,conversation},{
    task_id:"task_run_identifier",usage:{schema_version:1,active_execution_ms:8500,generation_requests:1,
      token_reporting:"partial",input_tokens:650,output_tokens:270,first_response_ms:602,cache_hits:1,cache_eligible_lookups:4},
  });
}
afterEach(cleanup);
it("explains execution timing in the inspector and keeps the reply gap out of the model duration",()=>{
  const start=model(0),end=model(1,false);
  start.creation={...start.creation!,timing:{kind:"request_gap",elapsed_ms:244000}};
  end.creation={...end.creation!,timing:{kind:"model",elapsed_ms:1000,execution_ms:744,other_ms:256}};
  render(<ConversationTraceButton trace={trace([start,end])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const inspector=within(screen.getByRole("region",{name:"Record details"}));
  for(const text of ["1,000 ms","Timed execution","744 ms","Other time","256 ms"])expect(inspector.getByText(text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Previous record"}));
  expect(inspector.getByText("Since last reply")).toBeTruthy();
  expect(inspector.getByText("244,000 ms")).toBeTruthy();
  expect(inspector.queryByText("Duration")).toBeNull();
});
it("shows a rate limit wait under model issues and exposes only the hashed provider request identifier",async()=>{
  const limited:TaskConversationEventV1={...model(1,false),payload:{type:"creation.stage",status:"running",label:"Model request retried",review:false,
    rate_limit:{schema_version:1,http_status:429,attempt:1,outcome:"retrying",reason:"concurrency",model_id:"text-1",request_id_hash:"0123456789ab",delay_ms:1250}}};
  render(<ConversationTraceButton trace={trace([model(0),limited])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  fireEvent.click(screen.getByRole("checkbox",{name:"Issues only"}));
  fireEvent.change(screen.getByRole("combobox",{name:"Event category"}),{target:{value:"model"}});
  const inspector=within(screen.getByRole("region",{name:"Record details"}));
  for(const text of ["Planning model rate limit","text-1","HTTP 429","1.25 s","0123456789ab","r.0"]) {
    expect(screen.getByRole("region",{name:"Record details"}).textContent).toContain(text);
  }
  fireEvent.click(inspector.getByText("Failure reason"));
  expect((await inspector.findByRole("tree",{name:"Failure reason"})).textContent).toContain("request_id_hash");
});

it("expands only the public parameters, measured outcome and failure code of the selected receipt",async()=>{
  const summary = {
    operation:"command" as const,tool:"asset.read",facts:[{kind:"items" as const,value:3},{kind:"error" as const,value:"scope_denied" as const}],
    raw_input:"private arguments",result:"private output",
  };
  const failed:TaskConversationEventV1 = {...model(1),payload:{type:"creation.stage",label:"Action failed",status:"failed",review:false,summary}};
  render(<ConversationTraceButton trace={trace([model(0),failed])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const inspector=within(screen.getByRole("region",{name:"Record details"}));
  expect(inspector.queryByRole("tree")).toBeNull();
  for(const [name,fields] of [["Parameters",["asset.read","document_revision"]],["Result summary",["items","3"]],["Failure reason",["scope_denied"]]] as const){
    fireEvent.click(inspector.getByText(name));
    const tree=await inspector.findByRole("tree",{name});
    for(const field of fields) expect(tree.textContent).toContain(field);
    expect(tree.textContent).not.toContain("private");
  }
  fireEvent.click(inspector.getByText("Safe event data"));
  expect((await inspector.findByRole("tree",{name:"Safe event data"})).textContent).toContain("event_id");
  fireEvent.click(inspector.getByRole("button",{name:"Copy record"}));
  expect(await navigator.clipboard.readText()).not.toContain("private");
  fireEvent.click(screen.getByRole("button",{name:"Previous record"}));
  expect(inspector.queryByText("Failure reason")).toBeNull();
  expect(inspector.queryByRole("tree")).toBeNull();
});

it("separates concurrent collaboration histories by role without putting private advice into the trace",async()=>{
  const rows=[model(0),...(["director","editor","director"] as const).map((role,i)=>({
    ...model(i+1),creation:{...model(i+1).creation!,action_event_id:"panel.1"},
    payload:{type:"creation.stage" as const,status:i===2?"completed" as const:"running" as const,review:false,
      label:"Collaboration progress",collaboration:{role,round:1 as const,status:i===2?"succeeded" as const:"running" as const,
        task:"Private prompt",tools:["read_brief"],...(i===2?{elapsed_ms:1500,input_tokens:50,output_tokens:10,advice:"Private answer"}:{})}},
  }))];
  render(<ConversationTraceButton trace={trace(rows)} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  const chart=view.getByRole("group",{name:"Timeline"});
  expect(chart.querySelector("[data-agent=director]")?.getAttribute("y")).not.toBe(chart.querySelector("[data-agent=editor]")?.getAttribute("y"));
  fireEvent.change(view.getByRole("combobox",{name:"Agent"}),{target:{value:"director"}});
  const list=view.getByRole("region",{name:"Event ledger"});
  expect(list.querySelectorAll(".trace-row")).toHaveLength(2);
  expect(list.textContent).toContain("Director");
  expect(list.textContent).not.toContain("Editor");
  expect(view.getByRole("region",{name:"Record details"}).textContent).toContain("1,500 ms");
  expect(view.getByRole("region",{name:"Record details"}).textContent).toContain("read_brief");
  expect(view.queryByText(/Private/)).toBeNull();
  fireEvent.click(view.getByRole("button",{name:"Copy trace"}));
  const copied=await navigator.clipboard.readText();
  expect(copied).toContain("director");
  expect(copied).not.toContain("editor");
  expect(copied).not.toContain("Private");
  fireEvent.change(view.getByRole("combobox",{name:"Agent"}),{target:{value:"all"}});
  expect(within(chart).getByText("Director")).toBeDefined();
  expect(within(chart).getByText("Editor")).toBeDefined();
  fireEvent.change(view.getByRole("combobox",{name:"Agent"}),{target:{value:"main"}});
  expect(list.querySelectorAll(".trace-row")).toHaveLength(1);
  expect(list.textContent).not.toContain("Director");
});

it("distinguishes an in-flight process receipt from a measured outcome without assuming a duration",()=>{
  const pending={...model(0),payload:{type:"process.activity" as const,kind:"planning" as const,
    status:"running" as const,item_count:1}};
  render(<ConversationTraceButton trace={trace([pending])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  expect(view.getByRole("region",{name:"Event ledger"}).textContent).toContain("In progress");
  const details=view.getByRole("region",{name:"Record details"});
  expect(details.textContent).toContain("In progress");
  expect(details.textContent).not.toContain("Duration");
});

it("inspects the exact marker under the pointer and filters by overlapping measured spans",()=>{
  const history=[model(0),model(1,false),model(2),model(3,false)];
  render(<ConversationTraceButton trace={trace(history)} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  const chart=view.getByRole("group",{name:"Timeline"}).querySelector("svg")!;
  vi.spyOn(chart,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,100,40));
  const marker=chart.querySelectorAll("rect")[1]!;
  fireEvent.pointerDown(marker,{button:0,pointerId:1,clientX:1});
  fireEvent.pointerUp(chart,{pointerId:1,clientX:1});
  expect(view.getByRole("region",{name:"Record details"}).textContent).toContain("1,000 ms");
  fireEvent.pointerDown(chart,{button:0,pointerId:2,clientX:10});
  fireEvent.pointerMove(chart,{pointerId:2,clientX:25});
  fireEvent.pointerUp(chart,{pointerId:2,clientX:25});
  const ledger=view.getByRole("region",{name:"Event ledger"});
  expect(ledger.querySelectorAll(".trace-row")).toHaveLength(1);
  expect(ledger.textContent).toContain("#1");
  fireEvent.click(view.getByRole("button",{name:"Show the full timeline"}));
  expect(ledger.querySelectorAll(".trace-row")).toHaveLength(4);
});

it("distinguishes total estimated input and the latest request's context in the trace",()=>{
  const latest=model(2);
  if (latest.payload.type!=="creation.stage") throw new Error("expected model request");
  const request={...latest,payload:{...latest.payload,summary:{
    operation:"model" as const,facts:[{kind:"input_tokens" as const,value:800}],
    context_budget:{source:"declared" as const,input_budget_tokens:2000},
  }}};
  render(<ConversationTraceButton trace={trace([model(0),model(1,false),request])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  expect(view.getByText("Total input ≈ 2,400 tok")).toBeDefined();
  expect(view.getByText("Latest context 40% · 800 / 2,000 tokens")).toBeDefined();
});

it("keeps timing and reported usage separate from input estimates and links request and response records",()=>{
  render(<ConversationTraceButton trace={trace([model(0),model(1,false)])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  expect(view.getByText("Total input ≈ 1,600 tok")).toBeDefined();
  expect(view.queryByText(/Latest context/)).toBeNull();
  const inspector=view.getByRole("region",{name:"Record details"});
  expect(inspector.textContent).toContain("1,000 ms");
  expect(inspector.textContent).toContain("r.0");
  fireEvent.click(within(inspector).getByRole("button",{name:/Model request started/}));
  expect(inspector.textContent).not.toContain("1,000 ms");
  expect(inspector.textContent).toContain("1,600");
  const usage=view.getByText(/Run usage/).parentElement!;
  expect(usage.textContent).toContain("25%");
  expect(usage.textContent).toContain("602 ms");
  expect(usage.textContent).toContain("8,500 ms");
  expect(usage.textContent).toContain("650");
  expect(usage.textContent).toContain("270");
});

it("starts at the tail and keeps a pinned record in the window across live updates",()=>{
  const history=Array.from({length:125},(_,i)=>model(i));
  const mount=(items:TaskConversationEventV1[])=> <ConversationTraceButton trace={trace(items)} host={undefined}/>;
  const {rerender}=render(mount(history));
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  const list=view.getByRole("region",{name:"Event ledger"});
  const first=list.querySelector<HTMLButtonElement>(".trace-row")!;
  expect(first.textContent).toContain("#5");
  fireEvent.click(first);
  const inspector=view.getByRole("region",{name:"Record details"});
  expect(inspector.textContent).toContain("r.5");
  rerender(mount([...history,model(125)]));
  expect(inspector.textContent).toContain("r.5");
  fireEvent.click(view.getByRole("button",{name:"Load earlier records"}));
  expect(list.querySelector(".trace-row")!.textContent).toContain("#0");
  fireEvent.click(view.getByRole("button",{name:"Follow latest"}));
  expect(inspector.textContent).toContain("r.125");
});
