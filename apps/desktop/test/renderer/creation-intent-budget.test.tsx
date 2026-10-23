// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../src/preload/api.js";
import {SettingsProvider} from "../../src/renderer/src/settings/SettingsProvider.js";
import { AgentTaskConversation } from "../../src/renderer/src/features/tasks/AgentTaskConversation.js";
const profileId=`provider_profile_${"a".repeat(26)}`;
vi.mock("../../src/renderer/src/hooks/useAgentSession.js", () => ({useAgentSession: () => ({availability:{available:true,capability_catalog:[{alias:"Studio",capabilities:["text"],planning_capability:"supported",supports_structured_json:true,model_display_name:"Planning",model_id:"planning-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_display_name:"Studio",provider_id:"studio"}],capability_defaults:{},planning_default:{model_id:"planning-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"studio"}}})}));
vi.mock("../../src/renderer/src/features/tasks/TaskSourceControls.js", () => ({TaskSourceControls: () => null}));
vi.mock("../../src/renderer/src/features/tasks/CreationWork.js", () => ({CreationWork:()=>null}));
vi.mock("../../src/renderer/src/localization/LocaleProvider.js", async () => {
  const {createTranslate} = await import("../../src/renderer/src/localization/core.js");
  return {useI18n: () => ({t:createTranslate("zh-CN")})};
});
afterEach(cleanup);
function fixture(extra:Partial<TaskSessionDetailViewV1>={}) {
  return {schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,revision:1,display_title:"Film",kind:"agent",phase:"idle",output_policy:"global",conversation:[],runs:[],agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation:{aggregate_revision:2,document_revision:3,phase:"completed",recoverable_status:{code:"completed"}},...extra} as TaskSessionDetailViewV1;
}
function mount(detail=fixture(),configuration:import("@onepix/contracts").TaskConfigurationV1={schema_version:1,max_calls:null,cost_policy:{kind:"unknown_allowed"}}) {
 const creationNewIntent=vi.fn(async(_request:unknown)=>detail),creationBudgetExpand=vi.fn(async(_request:unknown)=>detail),send=vi.fn(async()=>detail),generate=vi.fn(async()=>detail);
 const api={agent:{},project:{list:async()=>[]},taskSession:{creationNewIntent,creationBudgetExpand,send,generate}} as unknown as OnePixApi;
 const settings={get:async()=>({task_configuration:configuration}),update:async (value:Readonly<Record<string,unknown>>)=>({...value})};
 const view=(current:TaskSessionDetailViewV1)=><SettingsProvider settings={settings}><AgentTaskConversation api={api} detail={current} utilityReady run={async(_op,action)=>{try{return await action(current);}catch{return undefined;}}}/></SettingsProvider>;
 const rendered=render(view(detail));
 return {creationNewIntent,creationBudgetExpand,send,generate,rerender:(next:TaskSessionDetailViewV1)=>rendered.rerender(view(next))};
}
async function start(message="调整字幕") { fireEvent.change(screen.getByLabelText("对话消息"),{target:{value:message}});await waitFor(()=>expect((screen.getByRole("button",{name:"开始"}) as HTMLButtonElement).disabled).toBe(false));await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"开始"}));}); }
it("keeps limits in settings and puts the three compact task choices before context",async()=>{
 const h=mount();
 expect(screen.queryByText("继续修改",{exact:true})).toBeNull();
 expect(screen.queryByLabelText("模型服务调用次数上限")).toBeNull();
 expect(screen.queryByLabelText("限制生成费用")).toBeNull();
 expect(screen.getByLabelText<HTMLInputElement>("理解素材").checked).toBe(true);
 expect(screen.getByLabelText<HTMLInputElement>("研究探索").checked).toBe(true);
 expect(screen.getByLabelText("创作方式").closest(".agent-composer-toolbar")).toBeTruthy();
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message:"调整字幕",creation_authorization:{budget:{max_calls:null,cost_policy:{kind:"unknown_allowed"}}},research_authorization:{budget:{max_operations:null,max_time_ms:null,cost_policy:{kind:"unknown_allowed"}}}});
 expect(h.send).not.toHaveBeenCalled();
});
it("uses a persisted finite setting on a new explicit creation round",async()=>{
 const h=mount(fixture(),{schema_version:1,max_calls:17,cost_policy:{kind:"bounded",max_cost_microunits:1250000}});
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{budget:{max_calls:17,cost_policy:{kind:"bounded",max_cost_microunits:1250000}}}});
});
it("uses the same explicit submit action to expand a saved ceiling when global limits are relaxed",async()=>{
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const h=mount(fixture({creation_budget:{max_calls:23,cost_policy:parent.cost_policy},creation_parent_allowance:parent}));
 expect(h.creationBudgetExpand).not.toHaveBeenCalled();
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationBudgetExpand).toHaveBeenCalledOnce();
 expect(h.creationBudgetExpand.mock.calls[0]![0]).toMatchObject({expected_revision:2,expected_allowance_version:2,max_calls:null,cost_policy:{kind:"unknown_allowed"}});
 expect(h.creationBudgetExpand.mock.invocationCallOrder[0]).toBeLessThan(h.creationNewIntent.mock.invocationCallOrder[0]!);
});
it("preserves exact capabilities, narrow analysis and the current model when starting a new intent",async()=>{
 const analysis={schema_version:1 as const,modes:["vision" as const],limits:{max_source_bytes:100000,max_frames:1,max_pages:1,max_text_bytes:4096,max_duration_ms:30000,max_provider_calls:1,max_output_tokens:1024}};
 const selection={model_id:"planning-model",profile_id:profileId,provider_id:"studio"};
 const h=mount(fixture({creation_capabilities:["standard","asset.analysis"],creation_analysis:analysis,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]},model_overrides:{schema_version:2,planning:selection}}}));
 await start("观察保留的图片");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({agent_composition:{model_overrides:{planning:selection}},creation_authorization:{capabilities:["standard","asset.analysis"],analysis}});
});
it("starts a new explicit intent from the same composer after an unknown model result",async()=>{
 const h=mount(fixture({phase:"conversing",creation:{aggregate_revision:2,document_revision:3,phase:"working",recoverable_status:{code:"model_result_unknown"}} as TaskSessionDetailViewV1["creation"]}));
 await start("换模型后继续创建");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();
});

it("retries an uncertain submit with the original exact new-intent identity",async()=>{
 const h=mount();h.creationNewIntent.mockRejectedValueOnce(Error("connection closed"));
 await start("保留本次修改");await waitFor(()=>expect((screen.getByLabelText("对话消息") as HTMLTextAreaElement).value).toBe("保留本次修改"));
 fireEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledTimes(2));
 expect(h.creationNewIntent.mock.calls[1]![0]).toEqual(h.creationNewIntent.mock.calls[0]![0]);
});
it("starts a new intent after cancellation instead of sending into the cancelled cursor",async()=>{
 const id=`task_session_${"a".repeat(26)}`;
 const h=mount(fixture({phase:"conversing",creation:{aggregate_revision:2,document_revision:3,phase:"working",recoverable_status:{code:"ready_to_continue"}} as TaskSessionDetailViewV1["creation"],conversation:[{schema_version:1,task_session_id:id,event_id:`task_session_event_${"b".repeat(26)}`,sequence:0,timestamp:"2026-09-02T00:00:00Z",payload:{type:"user.message",message:"Old"}},{schema_version:1,task_session_id:id,event_id:`task_session_event_${"c".repeat(26)}`,sequence:1,timestamp:"2026-09-02T00:00:00Z",payload:{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false}}]}));
 await start("取消后重新开始");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();
});

it.each(["direct","plan_review","interactive"] as const)("preserves the selected %s workflow on the existing submit action",async mode=>{
 const h=mount(fixture({creation:{aggregate_revision:2,document_revision:3,phase:"completed",current_mode:mode,recoverable_status:{code:"completed"}} as TaskSessionDetailViewV1["creation"]}));
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{execution_policy:{mode}}});
 if(mode==="plan_review")await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());else expect(h.generate).not.toHaveBeenCalled();
});

it("rebuilds a definitely rejected conflict using the refreshed revision",async()=>{
 const current=fixture(),h=mount(current);h.creationNewIntent.mockRejectedValueOnce({code:"conflict"});
 await start("同一修改");await waitFor(()=>expect((screen.getByLabelText("对话消息") as HTMLTextAreaElement).value).toBe("同一修改"));
 h.rerender({...current,revision:2});fireEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledTimes(2));
 expect(h.creationNewIntent.mock.calls[1]![0]).toMatchObject({expected_metadata_revision:2});
 expect((h.creationNewIntent.mock.calls[1]![0] as {operation_id:string}).operation_id).not.toBe((h.creationNewIntent.mock.calls[0]![0] as {operation_id:string}).operation_id);
});
it("retries the same intent after a subscription accepts it before its response is lost",async()=>{
 const current=fixture(),h=mount(current);let reject!:(error:unknown)=>void;
 h.creationNewIntent.mockImplementationOnce(()=>new Promise((_resolve,rejectCall)=>{reject=rejectCall;}));
 fireEvent.click(screen.getByLabelText("研究探索"));
 await start("保留原提交");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 h.rerender({...current,revision:2,creation_capabilities:["creation.compose","standard"],creation:{...current.creation!,phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"}}});
 reject(Error("response lost"));await waitFor(()=>expect((screen.getByLabelText("对话消息") as HTMLTextAreaElement).value).toBe("保留原提交"));
 fireEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledTimes(2));
 expect(h.creationNewIntent.mock.calls[1]![0]).toEqual(h.creationNewIntent.mock.calls[0]![0]);expect(h.send).not.toHaveBeenCalled();
});
it("preserves the interactive automatic stage interval",async()=>{
 const current=fixture();current.creation={...current.creation!,current_mode:"interactive",automatic_interval:"script"};
 const h=mount(current);await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{execution_policy:{mode:"interactive",auto_advance_through:"script"}}});
});

it("rebuilds a definitely rejected budget expansion from the refreshed allowance",async()=>{
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const current=fixture({creation_parent_allowance:parent}),h=mount(current);
 h.creationBudgetExpand.mockRejectedValueOnce({code:"conflict"});
 await start("放宽限额后继续");
 await waitFor(()=>expect((screen.getByLabelText("对话消息") as HTMLTextAreaElement).value).toBe("放宽限额后继续"));
 expect(h.creationNewIntent).not.toHaveBeenCalled();
 h.rerender({...current,revision:2,creation_parent_allowance:{...parent,version:3,max_calls:25},creation:{...current.creation!,aggregate_revision:3}});
 fireEvent.click(screen.getByRole("button",{name:"开始"}));
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationBudgetExpand.mock.calls[1]![0]).toMatchObject({expected_revision:3,expected_allowance_version:3});
 expect((h.creationBudgetExpand.mock.calls[1]![0] as {operation_id:string}).operation_id).not.toBe((h.creationBudgetExpand.mock.calls[0]![0] as {operation_id:string}).operation_id);
});
it("retains the exact expansion request after an uncertain response even if the allowance changed",async()=>{
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const current=fixture({creation_parent_allowance:parent}),h=mount(current);
 h.creationBudgetExpand.mockRejectedValueOnce(Error("response lost"));
 await start("沿用本次授权");
 await waitFor(()=>expect((screen.getByLabelText("对话消息") as HTMLTextAreaElement).value).toBe("沿用本次授权"));
 h.rerender({...current,revision:2,creation_parent_allowance:{...parent,version:3,max_calls:null},creation:{...current.creation!,aggregate_revision:3}});
 fireEvent.click(screen.getByRole("button",{name:"开始"}));
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationBudgetExpand.mock.calls[1]![0]).toEqual(h.creationBudgetExpand.mock.calls[0]![0]);
});
it("submits global asset publication only from the existing composer's explicit optional choice",async()=>{
 const h=mount();expect(screen.getByLabelText<HTMLInputElement>("允许保存全局资产").checked).toBe(false);fireEvent.click(screen.getByLabelText("允许保存全局资产"));await start("制作杯子视频");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{assets:{publish_global:true}}});expect(h.send).not.toHaveBeenCalled();
});
