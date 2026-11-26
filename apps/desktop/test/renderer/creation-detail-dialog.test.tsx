// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { CreationWork } from "../../src/renderer/src/features/tasks/CreationWork.js";
import { AgentPlanReview } from "../../src/renderer/src/features/tasks/AgentPlanReview.js";
import { agentSessionViewSchema } from "@onepix/contracts";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

afterEach(cleanup);
function detail(): TaskSessionDetailViewV1 {
  const document = creationFixture();
  document.shots[0]!.intent = "仅弹层中展示的镜头内容";
  return { task_session_id: `task_session_${"a".repeat(26)}`, creation: { aggregate_revision: 7, document_revision: document.revision, current_stage: "script", current_mode: "interactive", pending_review: { id: "review_current", stage: "script", document_revision: document.revision } }, creation_document: document } as TaskSessionDetailViewV1;
}
const settings = { get: async () => ({ui_language:"zh-CN"}), update: async (next:Record<string,unknown>) => next };
it("keeps work details in the dialog while retaining the pending review quick action in its compact row", async () => {
  const current = detail();
  const confirm = vi.fn(async () => current);
  const props = { api: {creationConfirmReview:confirm} as unknown as TaskSessionApi, detail:current, busy:false, apply:(action:()=>Promise<TaskSessionDetailViewV1>)=>{void action();}, onFeedback:vi.fn() };
  const body=(value:TaskSessionDetailViewV1,busy=false)=><LocaleProvider settings={settings} systemLanguages={["zh-CN"]}><CreationWork {...props} detail={value} reviewBusy={busy}/></LocaleProvider>;
  const {rerender} = render(body(current));
  expect(screen.queryByText(/仅弹层中展示的镜头内容/)).toBeNull();
  expect(screen.getByRole("button",{name:"确认此版本并继续"})).toBeDefined();
  const view = screen.getByRole("button",{name:/查看当前作品/});
  expect(view.closest("details")).toBeNull();
  await userEvent.click(view);
  const dialog=screen.getByRole("dialog");
  expect(within(dialog).getByText(/仅弹层中展示的镜头内容/)).toBeDefined();
  const button=within(dialog).getByRole("button",{name:"确认此版本并继续"});
  await userEvent.click(button);
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,expected_revision:7,document_revision:current.creation_document!.revision,review_id:"review_current",stage:"script"}));
  rerender(body(current,true));
  expect(button).toHaveProperty("disabled",true);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(view);
  expect(screen.queryByText(/仅弹层中展示的镜头内容/)).toBeNull();
});

it("routes work quick actions at the current revisions without opening details or loading previews", async () => {
  const current=detail(),calls: Array<{kind:string;request:unknown}>=[];
  current.creation!.work_actions={undo:true,redo:true,continue:true};
  const api=Object.fromEntries(["creationUndo","creationRedo","creationContinue","creationConfirmReview"].map(kind=>[kind,async(request:unknown)=>{calls.push({kind,request});return current;}])) as unknown as TaskSessionApi;
  const get=vi.fn();api.get=get;
  const props={api,busy:false,apply:(action:()=>Promise<TaskSessionDetailViewV1>)=>{void action();},onFeedback:vi.fn()};
  const body=(value:TaskSessionDetailViewV1,extra:Partial<Parameters<typeof CreationWork>[0]>={})=><LocaleProvider settings={settings} systemLanguages={["zh-CN"]}><CreationWork {...props} {...extra} detail={value}/></LocaleProvider>;
  const {rerender}=render(body(current));
  for(const name of ["撤销","重做","继续制作","确认此版本并继续"])await userEvent.click(screen.getByRole("button",{name}));
  expect(calls.map(call=>call.kind)).toEqual(["creationUndo","creationRedo","creationContinue","creationConfirmReview"]);
  for(const {request} of calls)expect(request).toMatchObject({task_session_id:current.task_session_id,expected_revision:7,document_revision:0,operation_id:expect.stringMatching(/^task_session_operation_/)});
  expect(calls[3]!.request).toMatchObject({review_id:"review_current",stage:"script"});
  const next={...current,creation:{...current.creation!,aggregate_revision:12,pending_review:{id:"review_next",stage:"rough_cut",document_revision:3}},creation_document:{...current.creation_document!,revision:3}} as TaskSessionDetailViewV1;
  rerender(body(next));
  await userEvent.click(screen.getByRole("button",{name:"确认此版本并继续"}));
  expect(calls[4]!.request).toMatchObject({expected_revision:12,document_revision:3,review_id:"review_next",stage:"rough_cut"});
  expect(new Set(calls.map(call=>(call.request as {operation_id:string}).operation_id)).size).toBe(5);
  const onContinue=vi.fn();rerender(body(next,{onContinue}));
  await userEvent.click(screen.getByRole("button",{name:"继续制作"}));expect(onContinue).toHaveBeenCalledOnce();expect(calls).toHaveLength(5);
  rerender(body(next,{busy:true,reviewBusy:true,continueBusy:true}));
  for(const name of ["撤销","重做","继续制作","确认此版本并继续"]){const button=screen.getByRole("button",{name});expect(button).toHaveProperty("disabled",true);await userEvent.click(button);}
  expect(calls).toHaveLength(5);
  rerender(body(next,{continueDisabled:true}));expect(screen.getByRole("button",{name:"继续制作"})).toHaveProperty("disabled",true);
  expect(screen.queryByRole("dialog")).toBeNull();expect(screen.queryByRole("textbox")).toBeNull();expect(get).not.toHaveBeenCalled();
});
it("enables each history action only when the current work publishes its record", async () => {
  const current=detail(), undo=vi.fn(async()=>current), redo=vi.fn(async()=>current), onContinue=vi.fn();
  const api={creationUndo:undo,creationRedo:redo} as unknown as TaskSessionApi;
  const body=(work_actions:NonNullable<TaskSessionDetailViewV1["creation"]>["work_actions"])=>
    <LocaleProvider settings={settings} systemLanguages={["zh-CN"]}>
      <CreationWork detail={{...current,creation:{...current.creation!,work_actions}}} api={api} busy={false}
        onContinue={onContinue} apply={action=>{void action();}} onFeedback={vi.fn()} />
    </LocaleProvider>;
  const view=render(body({undo:false,redo:false,continue:false}));
  for(const name of ["撤销","重做","继续制作"]){
    const button=screen.getByRole("button",{name});
    expect(button).toHaveProperty("disabled",true);
    await userEvent.click(button);
  }
  expect(undo).not.toHaveBeenCalled();expect(redo).not.toHaveBeenCalled();expect(onContinue).not.toHaveBeenCalled();
  view.rerender(body({undo:true,redo:false,continue:true}));
  await userEvent.click(screen.getByRole("button",{name:"撤销"}));
  expect(undo).toHaveBeenCalledOnce();
  expect(screen.getByRole("button",{name:"重做"})).toHaveProperty("disabled",true);
  await userEvent.click(screen.getByRole("button",{name:"继续制作"}));
  expect(onContinue).toHaveBeenCalledOnce();
  view.rerender(body({undo:false,redo:true,continue:true}));
  expect(screen.getByRole("button",{name:"撤销"})).toHaveProperty("disabled",true);
  await userEvent.click(screen.getByRole("button",{name:"重做"}));
  expect(redo).toHaveBeenCalledOnce();
});
it("closes a work dialog on task change while preserving it across revisions of the same work", async () => {
  const current=detail();
  const body=(value:TaskSessionDetailViewV1)=><LocaleProvider settings={settings} systemLanguages={["zh-CN"]}><CreationWork detail={value} api={{} as TaskSessionApi} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/></LocaleProvider>;
  const {rerender}=render(body(current));
  await userEvent.click(screen.getByRole("button",{name:/查看当前作品/}));
  const next={...current,creation:{...current.creation!,pending_review:undefined},creation_document:{...current.creation_document!,revision:current.creation_document!.revision+1}} as TaskSessionDetailViewV1;
  rerender(body(next));
  expect(screen.getByRole("dialog")).toBeDefined();
  expect(screen.queryByRole("button",{name:"确认此版本并继续"})).toBeNull();
  rerender(body({...next,task_session_id:`task_session_${"b".repeat(26)}`}));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:/查看当前作品/}));
  expect(screen.getByRole("dialog")).toBeDefined();
});

it("commits a focused caption edit through its existing blur action before Escape closes the dialog", async () => {
  const current=detail(),edit=vi.fn(async()=>current);
  render(<LocaleProvider settings={settings} systemLanguages={["zh-CN"]}><CreationWork detail={current} api={{creationEdit:edit} as unknown as TaskSessionApi} busy={false} apply={action=>{void action();}} onFeedback={vi.fn()}/></LocaleProvider>);
  await userEvent.click(screen.getByRole("button",{name:/查看当前作品/}));
  const caption=within(screen.getByRole("dialog")).getByRole("textbox",{name:"镜头 1 字幕"});
  await userEvent.clear(caption);await userEvent.type(caption,"修改后的字幕");
  expect(edit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  const document=current.creation_document!;
  if(document.work_kind!=="video")throw Error("Expected video fixture");
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({
    task_session_id:current.task_session_id,document_revision:document.revision,
    edit:{type:"set_caption",expected_revision:document.revision,shot_id:document.shots[0]!.id,caption:"修改后的字幕"},
  }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shares plan quick actions and their authority gates with the full detail dialog", async () => {
  const session=agentSessionViewSchema.parse({
    schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,owner_token:`agt_owner_${"c".repeat(64)}`,revision:2,status:"awaiting_approval",created_at:"2026-11-02T00:00:00Z",updated_at:"2026-11-02T00:00:00Z",
    plan:{approval_points:[],budget:{max_approval_points:1,max_cost_microunits:50000,max_time_ms:60000,max_tool_calls:8},bundle_digest:"d".repeat(64),context_digest:"e".repeat(64),capability_selections:[],capability_requirements:[],citations:[],estimates:{approval_points:0,cost_microunits:10000,time_ms:20000,tool_calls:1},output_kinds:["video"],pipeline:{id:"standard",version:"1.0.0"},plan_id:`pln_${"b".repeat(32)}`,skill:{id:"script-to-video",version:"1.0.0"},steps:[{description:"弹层中的完整计划步骤",id:"script",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}]}],warnings:[]}
  });
  const approve=vi.fn(),reject=vi.fn(),revise=vi.fn();
  const props={busy:false,capabilityCatalog:[],onApprove:approve,onReject:reject,onRevise:revise,session};
  const body=(value=session,readOnly=false,busy=false)=><LocaleProvider settings={settings} systemLanguages={["zh-CN"]}><AgentPlanReview {...props} session={value} readOnly={readOnly} busy={busy}/></LocaleProvider>;
  const {rerender}=render(body());
  expect(screen.getByText(/1 个步骤 · 预计 20 秒/)).toBeDefined();
  expect(screen.queryByText("弹层中的完整计划步骤")).toBeNull();
  expect(approve).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button",{name:"修改"}));expect(revise).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button",{name:"拒绝"}));expect(reject).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button",{name:"批准并运行"}));expect(approve).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  approve.mockClear();reject.mockClear();revise.mockClear();
  rerender(body(session,false,true));
  for(const name of ["修改","拒绝","批准并运行"]){const button=screen.getByRole("button",{name});expect(button).toHaveProperty("disabled",true);await userEvent.click(button);}
  expect(approve).not.toHaveBeenCalled();expect(reject).not.toHaveBeenCalled();expect(revise).not.toHaveBeenCalled();
  rerender(body(session,true));
  for(const name of ["修改","拒绝","批准并运行"])expect(screen.queryByRole("button",{name})).toBeNull();
  rerender(body({...session,status:"started"}));expect(screen.getByRole("button",{name:"批准并运行"})).toHaveProperty("disabled",true);
  const drifted:typeof session={...session,plan:{...session.plan!,capability_selections:[{purpose:"text",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"missing",model_id:"missing"}]}};
  rerender(body(drifted));
  await userEvent.click(screen.getByRole("button",{name:"批准并运行"}));expect(approve).not.toHaveBeenCalled();
  expect(screen.getByRole("button",{name:"批准并运行"})).toHaveProperty("disabled",true);
  rerender(body());
  const view=screen.getByRole("button",{name:"查看计划审阅"});
  await userEvent.click(view);
  let dialog=screen.getByRole("dialog");
  expect(within(dialog).getByText("弹层中的完整计划步骤")).toBeDefined();
  await userEvent.click(within(dialog).getByRole("button",{name:"批准并运行"}));
  expect(approve).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(view);
  rerender(body(session,false,true));
  expect(within(screen.getByRole("dialog")).getByRole("button",{name:"批准并运行"})).toHaveProperty("disabled",true);
  rerender(body(session,true));
  expect(within(screen.getByRole("dialog")).queryByRole("button",{name:"批准并运行"})).toBeNull();
  rerender(body({...session,plan:{...session.plan!,bundle_digest:"f".repeat(64)}}));
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(view);
  dialog=screen.getByRole("dialog");
  fireEvent(dialog,new Event("cancel",{cancelable:true}));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(reject).not.toHaveBeenCalled();
  expect(revise).not.toHaveBeenCalled();
});
