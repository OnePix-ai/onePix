// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../src/preload/api.js";
import { ContinueCreationIntent } from "../../src/renderer/src/features/tasks/ContinueCreationIntent.js";
vi.mock("../../src/renderer/src/hooks/useAgentSession.js", () => ({useAgentSession: () => ({})}));
vi.mock("../../src/renderer/src/features/tasks/TaskSourceControls.js", () => ({TaskSourceControls: () => null}));
vi.mock("../../src/renderer/src/localization/LocaleProvider.js", async () => {
  const {createTranslate} = await import("../../src/renderer/src/localization/core.js");
  return {useI18n: () => ({t:createTranslate("zh-CN")})};
});
afterEach(cleanup);
it("uses the same accounting units as new creation and keeps unknown-cost authorization explicit", async () => {
  const detail = { task_session_id: `task_session_${"a".repeat(26)}`, revision: 1,
    creation: { aggregate_revision: 2, document_revision: 3 },
  } as TaskSessionDetailViewV1;
  const creationNewIntent = vi.fn(async () => detail);
  render(<ContinueCreationIntent api={{taskSession:{creationNewIntent}} as unknown as OnePixApi} detail={detail} busy={false} run={action=>action()} />);
  fireEvent.change(screen.getByLabelText("新一轮修改要求"), {target:{value:"调整字幕"}});
  const cost = screen.getByLabelText("费用上限（记账单位）");
  fireEvent.change(cost, {target:{value:"1.25"}});
  expect(screen.getByText("无法确定可信费用上限时，暂停该生成操作。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"授权并开始新一轮交互创作"}));
  await waitFor(() => expect(creationNewIntent).toHaveBeenCalledWith(expect.objectContaining({
    creation_authorization:expect.objectContaining({budget:{max_calls:8,cost_policy:{kind:"bounded",max_cost_microunits:1250000}}}),
  })));
  await waitFor(() => expect((screen.getByLabelText("新一轮修改要求") as HTMLTextAreaElement).value).toBe(""));
  fireEvent.change(screen.getByLabelText("新一轮修改要求"), {target:{value:"明确允许未知费用"}});
  fireEvent.click(screen.getByLabelText("允许价格未知的调用"));
  fireEvent.click(screen.getByRole("button", {name:"授权并开始新一轮交互创作"}));
  await waitFor(() => expect(creationNewIntent).toHaveBeenLastCalledWith(expect.objectContaining({
    creation_authorization:expect.objectContaining({budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}),
  })));
});

it("keeps new research consent explicit on the current continuation request",async()=>{
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,revision:1,creation:{aggregate_revision:2,document_revision:3}} as TaskSessionDetailViewV1;
 const creationNewIntent=vi.fn(async(_request:unknown)=>detail);
 render(<ContinueCreationIntent api={{taskSession:{creationNewIntent}} as unknown as OnePixApi} detail={detail} busy={false} run={action=>action()} />);
 fireEvent.change(screen.getByLabelText("新一轮修改要求"),{target:{value:"补充资料"}});
 fireEvent.click(screen.getByLabelText("允许本任务研究资料"));
 fireEvent.click(screen.getByRole("button",{name:"授权并开始新一轮交互创作"}));
 await waitFor(()=>expect(creationNewIntent).toHaveBeenCalledOnce());
 expect(creationNewIntent.mock.calls[0]![0]).toMatchObject({research_authorization:{connectors:[],network_policy:"public_only",budget:{cost_policy:{kind:"bounded",max_cost_microunits:0}}}});
});
it("uses the saved ceiling and sends an expansion only from the separate human budget control",async()=>{
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,revision:1,creation:{aggregate_revision:8,document_revision:3},creation_budget:{max_calls:23,cost_policy:parent.cost_policy},creation_parent_allowance:parent} as TaskSessionDetailViewV1;
 const budgets:unknown[]=[],intents:unknown[]=[];
 const api={taskSession:{creationBudgetExpand:async(request:unknown)=>{budgets.push(request);return detail;},creationNewIntent:async(request:unknown)=>{intents.push(request);return detail;}}} as unknown as OnePixApi;
 render(<ContinueCreationIntent api={api} detail={detail} busy={false} run={action=>action()} />);
 expect((screen.getByLabelText("最多调用次数") as HTMLInputElement).value).toBe("23");
 fireEvent.change(screen.getByLabelText("新一轮修改要求"),{target:{value:"仅替换第三镜头"}});fireEvent.click(screen.getByRole("button",{name:"授权并开始新一轮交互创作"}));
 await waitFor(()=>expect(intents).toHaveLength(1));expect(budgets).toEqual([]);
 fireEvent.change(screen.getByLabelText("最多调用次数"),{target:{value:"30"}});fireEvent.click(screen.getByRole("button",{name:"明确增加作品累计预算"}));
 await waitFor(()=>expect(budgets).toHaveLength(1));expect(budgets[0]).toMatchObject({expected_revision:8,expected_allowance_version:2,max_calls:30,cost_policy:{kind:"unknown_allowed"}});expect(intents).toHaveLength(1);
});

it("preserves the saved narrow analysis modes and30second limits on ordinary continuation",async()=>{
 const analysis={schema_version:1 as const,modes:["vision" as const],limits:{max_source_bytes:100000,max_frames:1,max_pages:1,max_text_bytes:4096,max_duration_ms:30000,max_provider_calls:1,max_output_tokens:1024}};
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,revision:1,creation:{aggregate_revision:2,document_revision:3},creation_analysis:analysis} as TaskSessionDetailViewV1;
 const creationNewIntent=vi.fn(async(_request:unknown)=>detail);render(<ContinueCreationIntent api={{taskSession:{creationNewIntent}} as unknown as OnePixApi} detail={detail} busy={false} run={action=>action()} />);
 fireEvent.change(screen.getByLabelText("新一轮修改要求"),{target:{value:"观察保留的图片"}});fireEvent.click(screen.getByLabelText("理解选定素材"));fireEvent.click(screen.getByRole("button",{name:"授权并开始新一轮交互创作"}));await waitFor(()=>expect(creationNewIntent).toHaveBeenCalledOnce());expect(creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{analysis}});
});
