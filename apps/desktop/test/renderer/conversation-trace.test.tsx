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

it("keeps timing and reported usage separate from input estimates and links request and response records",()=>{
  render(<ConversationTraceButton trace={trace([model(0),model(1,false)])} host={undefined}/>);
  fireEvent.click(screen.getByRole("button",{name:"Trace"}));
  const view=within(screen.getByRole("dialog"));
  expect(view.getByText("Input ≈ 1,600 tok")).toBeDefined();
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
