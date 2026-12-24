import {openCreationDetails,openPlanDetails,creationControl} from "../creation-detail-fixtures.js";
// @vitest-environment happy-dom
import { pasteDraft, replaceDraft } from "./composer-input.js";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import {agentPlanSummarySchema} from "@onepix/contracts/agent";
import { isCreationResourceMaintenance, taskAgentFileReferenceSchema, type TaskAgentFileReference } from "@onepix/domain";
import {DEFAULT_TASK_CONFIGURATION} from "@onepix/contracts/settings";
import {creationBudgetExpansion} from "../../src/renderer/src/features/tasks/creation-budget.js";
import type { OnePixApi } from "../../src/preload/api.js";
import {SettingsProvider} from "../../src/renderer/src/settings/SettingsProvider.js";
import type {TaskSessionOperation} from "../../src/renderer/src/hooks/useTaskSession.js";
import { AgentTaskConversation } from "../../src/renderer/src/features/tasks/AgentTaskConversation.js";
const availabilityState=vi.hoisted(()=>({available:true}));
const profileId=`provider_profile_${"a".repeat(26)}`;
vi.mock("../../src/renderer/src/hooks/useAgentSession.js", () => ({useAgentSession: () => ({availability:!availabilityState.available?{available:false,reason:"no_planning_provider"}:{available:true,capability_catalog:[{alias:"Studio",capabilities:["text"],planning_capability:"supported",supports_structured_json:true,model_display_name:"Planning",model_id:"planning-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_display_name:"Studio",provider_id:"studio"}],capability_defaults:{},planning_default:{model_id:"planning-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"studio"}}})}));
vi.mock("../../src/renderer/src/features/tasks/TaskSourceControls.js", () => ({TaskSourceControls: () => null}));
vi.mock("../../src/renderer/src/localization/LocaleProvider.js", async () => {
  const {createTranslate} = await import("../../src/renderer/src/localization/core.js");
  return {useI18n: () => ({t:createTranslate("zh-CN")})};
});
afterEach(()=>{cleanup();availabilityState.available=true;});
function fixture(extra:Partial<TaskSessionDetailViewV1>={}) {
  const current={schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,revision:1,display_title:"Film",kind:"agent",phase:"idle",output_policy:"global",conversation:[],runs:[],agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation:{aggregate_revision:2,document_revision:3,phase:"completed",recoverable_status:{code:"completed"}},...extra} as TaskSessionDetailViewV1;
  if(current.creation)current.creation={...current.creation,artifact_previews:current.creation.artifact_previews??{items:[],offset:0,total_count:0},confirmations:current.creation.confirmations??{items:[],offset:0,total_count:0}};
  return current;
}
function mount(detail=fixture(),configuration:unknown=DEFAULT_TASK_CONFIGURATION,importMessageImage?:OnePixApi["project"]["importMessageImage"]) {
 const creationNewIntent=vi.fn(async(_request:unknown)=>detail),creationBudgetExpand=vi.fn(async(_request:unknown)=>detail),send=vi.fn<OnePixApi["taskSession"]["send"]>(async()=>detail),creationContinue=vi.fn(async(_request:unknown)=>detail),generate=vi.fn(async(_request:unknown)=>detail),approve=vi.fn(async()=>detail),reject=vi.fn(async()=>detail);
 const cancel=vi.fn<OnePixApi["taskSession"]["cancel"]>(async()=>detail);
 const api={agent:{},project:{list:async()=>[],importMessageImage},taskSession:{creationNewIntent,creationBudgetExpand,send,creationContinue,generate,approve,reject,cancel}} as unknown as OnePixApi;
 const settings={get:async()=>({task_configuration:configuration}),update:async (value:Readonly<Record<string,unknown>>)=>({...value})};
 const view=(current:TaskSessionDetailViewV1,operation?:TaskSessionOperation)=><SettingsProvider settings={settings}><AgentTaskConversation api={api} detail={current} {...(operation===undefined?{}:{operation})} utilityReady run={async(_op,action)=>{try{return await action(current);}catch{return undefined;}}}/></SettingsProvider>;
 const rendered=render(view(detail));
 return {creationNewIntent,creationBudgetExpand,send,creationContinue,generate,approve,reject,cancel,rerender:(next:TaskSessionDetailViewV1,operation?:TaskSessionOperation)=>rendered.rerender(view(next,operation))};
}
async function start(message="调整字幕",label="开始") { await replaceDraft(await screen.findByLabelText("对话消息"), message);await waitFor(()=>expect((screen.getByRole("button",{name:label}) as HTMLButtonElement).disabled).toBe(false));await act(async()=>{fireEvent.click(screen.getByRole("button",{name:label}));}); }
it("keeps budgets in settings and removes redundant opt-outs from continued task controls",async()=>{
 const h=mount();
 expect(screen.queryByText("继续修改",{exact:true})).toBeNull();
 expect(screen.queryByLabelText("模型服务调用次数上限")).toBeNull();
 expect(screen.queryByLabelText("限制生成费用")).toBeNull();
 expect(screen.queryByLabelText("理解素材")).toBeNull();
 expect(screen.queryByLabelText("允许保存全局资产")).toBeNull();
 expect(screen.queryByLabelText("研究探索")).toBeNull();
 expect(screen.queryByLabelText("创作方式")).toBeNull();
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message:"调整字幕",creation_authorization:{budget:{max_calls:null,max_tool_calls:null,max_no_progress_retries:2}},research_authorization:{budget:{max_operations:null,max_time_ms:null}}});
 expect(h.creationNewIntent.mock.calls[0]![0]).not.toHaveProperty("creation_authorization.budget.cost_policy");
 expect(h.creationNewIntent.mock.calls[0]![0]).not.toHaveProperty("research_authorization.budget.cost_policy");
 expect(h.send).not.toHaveBeenCalled();
});
it("uses persisted finite call limits while discarding the retired amount on a new round",async()=>{
 const h=mount(fixture(),{...DEFAULT_TASK_CONFIGURATION,max_calls:17,cost_policy:{kind:"bounded",max_cost_microunits:1250000}});
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{budget:{max_calls:17}}});
 expect(h.creationNewIntent.mock.calls[0]![0]).not.toHaveProperty("creation_authorization.budget.cost_policy");
});
it("offers explicit tool-only expansion using the saved counts",()=>{
 const cost_policy={kind:"bounded" as const,max_cost_microunits:2500000};
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_tool_calls:3,max_cost_microunits:2500000,cost_policy};
 expect(creationBudgetExpansion(fixture({creation_parent_allowance:parent}),{max_calls:23,max_tool_calls:30,cost_policy})).toEqual({max_calls:23,max_tool_calls:30});
});
it("uses the same explicit submit action to expand a saved ceiling when global limits are relaxed",async()=>{
 const parent={schema_version:1 as const,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}};
 const h=mount(fixture({creation_budget:{max_calls:23,cost_policy:parent.cost_policy},creation_parent_allowance:parent}));
 expect(h.creationBudgetExpand).not.toHaveBeenCalled();
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationBudgetExpand).toHaveBeenCalledOnce();
 expect(h.creationBudgetExpand.mock.calls[0]![0]).toMatchObject({expected_revision:2,expected_allowance_version:2,max_calls:null});
 expect(h.creationBudgetExpand.mock.calls[0]![0]).not.toHaveProperty("cost_policy");
 expect(h.creationBudgetExpand.mock.invocationCallOrder[0]).toBeLessThan(h.creationNewIntent.mock.invocationCallOrder[0]!);
});
it.each(["working","completed"] as const)("retains narrow analysis and the current model on an explicit %s work intent",async phase=>{
 const analysis={schema_version:1 as const,modes:["vision" as const],limits:{max_source_bytes:100000,max_frames:1,max_pages:1,max_text_bytes:4096,max_duration_ms:30000,max_provider_calls:1,max_output_tokens:1024}};
 const selection={model_id:"planning-model",profile_id:profileId,provider_id:"studio"};
 const current=fixture({creation_intent_required:true,creation_capabilities:["standard","asset.analysis"],creation_analysis:analysis,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]},model_overrides:{schema_version:2,planning:selection}}});
 current.creation!.phase=phase;current.creation!.recoverable_status=phase==="completed"?{code:"completed",label:"Creation completed"}:{code:"ready_to_continue",label:"Ready to continue"};
 const preserved=structuredClone(current),h=mount(current);
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
 await start("观察保留的图片");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({agent_composition:{model_overrides:{planning:selection}},creation_authorization:{capabilities:phase==="completed"?["standard","asset.analysis","creation.compose"]:["standard","asset.analysis"],analysis}});
 expect(current).toEqual(preserved);expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
});
it.each(["running","conversing"] as const)("shows unknown-model recovery only after the current owner stops: %s",phase=>{
 mount(fixture({phase,creation:{aggregate_revision:2,document_revision:3,phase:"working",recoverable_status:{code:"model_result_unknown"}} as TaskSessionDetailViewV1["creation"]}));
 const warning=screen.queryByText(/上一轮模型结果无法确认/);
 expect(Boolean(warning)).toBe(phase==="conversing");
});
it("starts a new explicit intent from the same composer after an unknown model result",async()=>{
 const h=mount(fixture({phase:"conversing",creation:{aggregate_revision:2,document_revision:3,phase:"working",recoverable_status:{code:"model_result_unknown"}} as TaskSessionDetailViewV1["creation"]}));
 await start("换模型后继续创建");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();
});

it.each(["好，继续出图，然后将三视图资产存到全局素材中。","生成三视图资产并保存到素材库"])("hands ready image production plus publication to planning instead of stopping at pure maintenance: %s",async message=>{
 const current=unplannedReviewFixture(),h=mount(current);
 h.send.mockResolvedValueOnce(completedPlanningReply(current));
 await start(message);await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledOnce();expect(h.send.mock.calls[0]![0]).toMatchObject({message});expect(h.approve).not.toHaveBeenCalled();
});

it("retries an uncertain submit with the original exact new-intent identity",async()=>{
 const h=mount();h.creationNewIntent.mockRejectedValueOnce(Error("connection closed"));
 await start("保留本次修改");await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("保留本次修改"));
 fireEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledTimes(2));
 expect(h.creationNewIntent.mock.calls[1]![0]).toEqual(h.creationNewIntent.mock.calls[0]![0]);
});
it("starts a new intent after cancellation instead of sending into the cancelled cursor",async()=>{
 const id=`task_session_${"a".repeat(26)}`;
 const h=mount(fixture({phase:"conversing",creation:{aggregate_revision:2,document_revision:3,phase:"working",recoverable_status:{code:"ready_to_continue"}} as TaskSessionDetailViewV1["creation"],conversation:[{schema_version:1,task_session_id:id,event_id:`task_session_event_${"b".repeat(26)}`,sequence:0,timestamp:"2026-09-02T00:00:00Z",payload:{type:"user.message",message:"Old"}},{schema_version:1,task_session_id:id,event_id:`task_session_event_${"c".repeat(26)}`,sequence:1,timestamp:"2026-09-02T00:00:00Z",payload:{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false}}]}));
 await start("取消后重新开始");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();
});

function cancelledEarlierVersionFixture(){
 const current=unplannedReviewFixture(),document={...creationFixture(),revision:11};
 current.creation_document=document;
 current.creation={...current.creation!,creation_id:document.id,document_revision:11,current_stage:"final",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"}};
 current.last_outcome="cancelled";
 current.runs=[{task_id:"task_cancelled",ordinal:1,selected:true,status:"cancelled",artifact_available:false,updated_at:"2026-10-25T00:00:00Z"}];
 current.conversation.push({
  ...current.conversation[0]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:2,
  creation:{event_id:"old_cancel",document_revision:9,stage:"final"},
  payload:{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false},
 });
 return current;
}

it("continues the host-authorized current version after an older version was cancelled",async()=>{
 const current=cancelledEarlierVersionFixture(),{task_session_id}=current;
 const h=mount(current);
 const button=await creationControl("继续制作");
 await waitFor(()=>expect(button).toHaveProperty("disabled",false));
 fireEvent.click(button);
 await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());
 expect(h.creationContinue).toHaveBeenCalledWith(expect.objectContaining({task_session_id,document_revision:11}));
 await start("保留第 11 版的配乐");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id,message:"保留第 11 版的配乐"}));
 expect(h.creationNewIntent).not.toHaveBeenCalled();
});

it("offers an explicit fresh Continue while the host can reconcile the cancelled render",async()=>{
 const current=cancelledEarlierVersionFixture();
 current.creation_intent_required=true;
 current.creation!.recoverable_status={code:"execution_result_unknown",label:"Execution result unknown"};
 const h=mount(current);
 expect(screen.queryByText(/上一轮操作的结果尚未确认/u)).toBeNull();
 expect(screen.getByText("点击开始或继续制作，将使用当前设置开启新一轮创作。",{exact:true}).getAttribute("role")).toBe("status");
 expect(screen.getByLabelText("对话消息").hasAttribute("aria-disabled")).toBe(false);
 await start("继续制作");
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).toHaveBeenCalledWith(expect.objectContaining({document_revision:11,message:"继续制作"}));
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
});

it.each(["latest-stage", "last-outcome", "recoverable"] as const)("reauthorizes pure maintenance after %s cancellation without planning or approval", async evidence => {
 const current=unplannedReviewFixture();
 delete current.creation_intent_required;
 if(evidence==="latest-stage")current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:2,payload:{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false}});
 if(evidence==="last-outcome")current.last_outcome="cancelled";
 if(evidence==="recoverable")current.creation!.recoverable_status={code:"cancelled",label:"Cancelled"} as unknown as NonNullable<TaskSessionDetailViewV1["creation"]>["recoverable_status"];
 const h=mount(current);h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply(unplannedReviewFixture(),"continue"));
 const message="保存为全局资产";expect(isCreationResourceMaintenance(message)).toBe(true);
 await start(message);await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message,creation_authorization:{execution_policy:{mode:"plan_review"}}});
 expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it.each(["latest-stage", "last-outcome", "recoverable"] as const)("reauthorizes Continue creation after %s cancellation", async evidence => {
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};
 delete current.creation_intent_required;
 if(evidence==="latest-stage")current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:2,payload:{type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false}});
 if(evidence==="last-outcome")current.last_outcome="cancelled";
 if(evidence==="recoverable")current.creation!.recoverable_status={code:"cancelled",label:"Cancelled"} as unknown as NonNullable<TaskSessionDetailViewV1["creation"]>["recoverable_status"];
 const h=mount(current);h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply(unplannedReviewFixture(),"continue"));
 const button=await creationControl("继续制作");await waitFor(()=>expect(button).toHaveProperty("disabled",false));
 fireEvent.click(button);await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it.each(["direct","plan_review","interactive"] as const)("preserves the selected %s workflow on the existing submit action",async mode=>{
 const current=fixture({creation:{aggregate_revision:2,document_revision:3,phase:"completed",current_mode:mode,recoverable_status:{code:"completed"}} as TaskSessionDetailViewV1["creation"]}),h=mount(current);
 if(mode==="plan_review")h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply(unplannedReviewFixture()));
 await start();await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{execution_policy:{mode}}});
 if(mode==="plan_review")await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());else expect(h.generate).not.toHaveBeenCalled();
});

it("rebuilds a definitely rejected conflict using the refreshed revision",async()=>{
 const current=fixture(),h=mount(current);h.creationNewIntent.mockRejectedValueOnce({code:"conflict"});
 await start("同一修改");await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("同一修改"));
 h.rerender({...current,revision:2});fireEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledTimes(2));
 expect(h.creationNewIntent.mock.calls[1]![0]).toMatchObject({expected_metadata_revision:2});
 expect((h.creationNewIntent.mock.calls[1]![0] as {operation_id:string}).operation_id).not.toBe((h.creationNewIntent.mock.calls[0]![0] as {operation_id:string}).operation_id);
});
it("retries the same intent after a subscription accepts it before its response is lost",async()=>{
 const current=fixture(),h=mount(current);let reject!:(error:unknown)=>void;
 h.creationNewIntent.mockImplementationOnce(()=>new Promise((_resolve,rejectCall)=>{reject=rejectCall;}));

 await start("不要联网，保留原提交");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).not.toHaveProperty("research_authorization");
 h.rerender({...current,revision:2,creation_capabilities:["creation.compose","standard"],creation:{...current.creation!,phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"}}});
 reject(Error("response lost"));await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("不要联网，保留原提交"));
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
 await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("放宽限额后继续"));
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
 await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("沿用本次授权"));
 h.rerender({...current,revision:2,creation_parent_allowance:{...parent,version:3,max_calls:null},creation:{...current.creation!,aggregate_revision:3}});
 fireEvent.click(screen.getByRole("button",{name:"开始"}));
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationBudgetExpand.mock.calls[1]![0]).toEqual(h.creationBudgetExpand.mock.calls[0]![0]);
});
it("enables analysis and global publication when explicitly resuming an older opted-out task",async()=>{
 const h=mount(fixture({creation_assets:{publish_global:false},creation_capabilities:["standard"]}));expect(screen.queryByLabelText("允许保存全局资产")).toBeNull();await start("制作杯子视频");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{assets:{publish_global:true},capabilities:expect.arrayContaining(["standard","asset.analysis"]),analysis:{modes:["vision","transcription","document","video"]}}});expect(h.send).not.toHaveBeenCalled();
});

it("renews removed opt-outs for a pure maintenance message without approving the saved plan",async()=>{
 const current=unplannedReviewFixture();current.creation_assets={publish_global:false};current.creation_capabilities=["standard"];
 const h=mount(current);h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply(current,"continue"));
 expect(h.creationNewIntent).not.toHaveBeenCalled();
 await start("保存为全局资产");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({creation_authorization:{assets:{publish_global:true},capabilities:["standard","asset.analysis"]}});
 expect(h.approve).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
});

it("renews former opt-outs from the existing Continue button before resuming the work",async()=>{
 const current=unplannedReviewFixture();current.creation_document=creationFixture();current.creation!.document_revision=current.creation_document.revision;
 current.creation_assets={publish_global:false};current.creation_capabilities=["standard"];
 const h=mount(current);h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply(current,"continue"));
 fireEvent.click(await creationControl("继续制作"));
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message:"继续制作",creation_authorization:{assets:{publish_global:true},capabilities:["standard","asset.analysis"]}});
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it.each(["可以不用从官网下载，从搜索引擎或其他图片网站获取波西和皮普的形象，保存为资产，继续以此创作。","保存为全局资产","继续制作"])("reauthorizes saved context after reload even for maintenance or continuation: %s",async message=>{
 const current=fixture({phase:"conversing",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_intent_required:true,creation:{aggregate_revision:7,document_revision:2,phase:"working",current_mode:"plan_review",recoverable_status:{code:"awaiting_plan_approval"}} as TaskSessionDetailViewV1["creation"]});
 const h=mount(current);await start(message);
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message,agent_composition:current.agent_composition,creation_authorization:{execution_policy:{mode:"plan_review"}}});
 expect(h.send).not.toHaveBeenCalled();
});
it("explains unresolved prior writes and prevents replacing their authorization",async()=>{
 const h=mount(fixture({phase:"conversing",creation_intent_required:true,creation_intent_blocked:"reconciliation_required",creation:{aggregate_revision:7,document_revision:2,phase:"working",recoverable_status:{code:"ready_to_continue"}} as TaskSessionDetailViewV1["creation"]}));
 await screen.findByText("上一轮操作的结果尚未确认。请先恢复或确认原操作结果，再应用所选上下文；原操作不会重复执行。");
 await pasteDraft(await screen.findByLabelText("对话消息"), "继续制作");
 expect((screen.getByRole("button",{name:"开始"}) as HTMLButtonElement).disabled).toBe(true);
 expect(h.send).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});

it.each(["running","awaiting_approval"] as const)("lets the Agent answer while %s work is stopped without advancing its plan",async phase=>{
 const current=cancelledEarlierVersionFixture();
 current.phase=phase;
 current.creation_conversation_only_available=true;
 current.creation_intent_required=true;
 current.creation_intent_blocked="reconciliation_required";
 current.creation!.recoverable_status={code:"execution_result_unknown",label:"Execution result unknown"};
 if(phase==="awaiting_approval")current.plan=reviewedPlan();
 availabilityState.available=false;
 const h=mount(current);
 h.send.mockResolvedValueOnce(completedPlanningReply(unplannedReviewFixture()));
 expect(screen.getByLabelText("对话消息").hasAttribute("aria-disabled")).toBe(false);
 expect(screen.queryByText(/请先恢复或确认原操作结果/u)).toBeNull();
 expect(screen.getByText("可以继续发消息给 Agent 对话。",{exact:true}).getAttribute("role")).toBe("status");
 await start("上一轮停在哪里？","发送");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,message:"上一轮停在哪里？",conversation_only:true}));
 expect(screen.getByLabelText("对话消息").textContent).toBe("");
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.creationContinue).not.toHaveBeenCalled();
 expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it("offers an explicit local-only edit with the selected clip and keeps ordinary chat separate",async()=>{
 const current=cancelledEarlierVersionFixture();
 current.phase="idle";
 current.creation_conversation_only_available=true;
 current.creation_local_edit_available=true;
 current.creation_intent_blocked="reconciliation_required";
 const video=taskAgentFileReferenceSchema.parse({schema_version:1,id:"agent_file_"+"c".repeat(32),digest:"d".repeat(64),
   display_name:"clip.mp4",kind:"video",scope:{kind:"global"}});
 current.agent_composition={schema_version:3,source_selections:{knowledge:[],skills:[]},file_references:[video]};
 const h=mount(current);
 const edit=await screen.findByRole("button",{name:"仅用已有素材剪辑"});
 expect(edit).toHaveProperty("disabled",true);
 await pasteDraft(await screen.findByLabelText("对话消息"), "剪辑选中的片段");
 await waitFor(()=>expect(edit).toHaveProperty("disabled",false));
 fireEvent.click(edit);
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 const request=h.creationNewIntent.mock.calls[0]![0];
 expect(request).toMatchObject({message:"剪辑选中的片段",creation_authorization:{capabilities:["creation.compose"]},
   agent_composition:{file_references:[video]},expected_revision:current.creation!.aggregate_revision});
 expect(request).not.toHaveProperty("research_authorization");
 expect(request).not.toHaveProperty("creation_authorization.analysis");
 expect(h.send).not.toHaveBeenCalled();
 expect(h.generate).not.toHaveBeenCalled();
});

it("keeps the composer disabled during a live send even with a stopped-work chat capability",()=>{
 const current=cancelledEarlierVersionFixture();current.creation_conversation_only_available=true;
 const h=mount(current);h.rerender(current,"sending");
 expect(screen.getByLabelText("对话消息").hasAttribute("aria-disabled")).toBe(true);
 expect(h.send).not.toHaveBeenCalled();
});

it("restores a failed conversation-only draft without replaying a pending plan",async()=>{
 const current=unplannedReviewFixture();
 current.phase="planning";
 current.planning_status="recovery_required";
 current.planning_request={schema_version:1,task_session_id:current.task_session_id,expected_revision:current.revision,idempotency_key:`task_session_operation_${"p".repeat(26)}`};
 current.creation_conversation_only_available=true;
 const h=mount(current);h.send.mockRejectedValueOnce(Error("chat connection closed"));
 expect(screen.queryByText(/即可核对并恢复原操作/u)).toBeNull();
 await start("继续制作","发送");
 await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("继续制作"));
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({message:"继续制作",conversation_only:true}));
 await start("帮我说明待确认的计划","发送");
 await waitFor(()=>expect(h.send).toHaveBeenCalledTimes(2));
 expect(h.send).toHaveBeenLastCalledWith(expect.objectContaining({message:"帮我说明待确认的计划",conversation_only:true}));
 expect(screen.getByLabelText("对话消息").textContent).toBe("");
 expect(h.generate).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});

it("cancels only the in-flight chat after the detail no longer advertises chat-only availability",async()=>{
 const current={...unplannedReviewFixture(),creation_conversation_only_available:true as const};
 const h=mount(current),pending=Promise.withResolvers<TaskSessionDetailViewV1>();
 h.send.mockReturnValueOnce(pending.promise);
 await start("这轮执行停在哪？","发送");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 const next:TaskSessionDetailViewV1={...current,phase:"running"};
 delete next.creation_conversation_only_available;
 h.rerender(next,"sending");
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"停止"}));});
 expect(h.cancel).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,conversation_only:true,idempotency_key:h.send.mock.calls[0]![0].idempotency_key}));
 await act(async()=>{pending.resolve(next);await pending.promise;});
});

it("stops a chat during screenshot upload and keeps its draft available for another send",async()=>{
 const current={...unplannedReviewFixture(),creation_conversation_only_available:true as const};
 const pendingUpload=Promise.withResolvers<TaskAgentFileReference>();
 const importMessageImage=vi.fn(()=>pendingUpload.promise);
 const h=mount(current,DEFAULT_TASK_CONFIGURATION,importMessageImage);
 const screenshot=new File(["screenshot bytes"],"shot.png",{type:"image/png"});
 const reference=taskAgentFileReferenceSchema.parse({schema_version:1,id:`agent_file_${"d".repeat(32)}`,digest:"d".repeat(64),display_name:screenshot.name,kind:"image",scope:{kind:"global"}});
 const input=screen.getByLabelText("对话消息");
 fireEvent.paste(input,{clipboardData:{items:[{kind:"file",getAsFile:()=>screenshot}],files:[screenshot]}});
 await start("截图里的任务为什么停了？","发送");
 await waitFor(()=>expect(importMessageImage).toHaveBeenCalledOnce());
 h.rerender(current,"sending");
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"停止"}));});
 await waitFor(()=>expect(input.textContent).toBe("截图里的任务为什么停了？"));
 expect(screen.getByRole("group",{name:"本次消息图片"}).textContent).toContain(screenshot.name);
 await act(async()=>{pendingUpload.resolve(reference);await pendingUpload.promise;});
 expect(h.send).not.toHaveBeenCalled();expect(h.cancel).not.toHaveBeenCalled();
 h.rerender(current);
 await start("截图里的任务为什么停了？","发送");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({conversation_only:true,images:[{reference,media_type:"image/png"}]}));
});

it("ignores stale planning readiness returned with a chat-only acknowledgement",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);
 h.send.mockResolvedValueOnce({...completedPlanningReply(current),creation_conversation_only_available:true});
 await start("继续整理制作计划");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.generate).not.toHaveBeenCalled();
});

it("reauthorizes edited context for pure maintenance without automatically planning new media",async()=>{
 const h=mount(fixture({phase:"conversing",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_intent_required:true,creation:{aggregate_revision:7,document_revision:2,phase:"working",current_mode:"plan_review",recoverable_status:{code:"awaiting_plan_approval"}} as TaskSessionDetailViewV1["creation"]}));
 await start("保存为全局资产");await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.generate).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
});

it("keeps maintenance on the original conversation when its selected context is already authorized",async()=>{
 const h=mount(fixture({creation_intent_required:false}));
 await start("保存为全局资产");await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
});

it("keeps ordinary maintenance on the original conversation after a known failure without cancellation",async()=>{
 const h=mount({...unplannedReviewFixture(),last_outcome:"failed"});
 await start("保存为全局资产");await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

function unplannedReviewFixture() {
 const id=`task_session_${"a".repeat(26)}`,timestamp="2026-10-25T00:00:00.000Z";
 return fixture({phase:"conversing",creation_intent_required:false,creation_readiness:{schema_version:1,status:"ready",issues:[]},
  agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},
  conversation:[{schema_version:1,task_session_id:id,event_id:`task_session_event_${"b".repeat(26)}`,sequence:0,timestamp,payload:{type:"user.message",message:"根据已登记的角色创建五秒短片"}},
   {schema_version:1,task_session_id:id,event_id:`task_session_event_${"c".repeat(26)}`,sequence:1,timestamp,payload:{type:"assistant.reply",decision:"continue",message:"已整理要求，请生成方案后审批执行。",rolling_summary:"角色短片",rolling_summary_revision:1}}],
  creation:{schema_version:2,task_session_id:id,creation_id:"work_review",aggregate_revision:7,document_revision:2,current_stage:"brief",current_mode:"plan_review",phase:"working",recoverable_status:{code:"awaiting_plan_approval",label:"Plan approval required"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}});
}
function completedPlanningReply(current:TaskSessionDetailViewV1, decision:"continue"|"plan"="plan"):TaskSessionDetailViewV1 {
 const previous=current.conversation[0]!;
 return {...current,...(current.creation?{creation:{...current.creation}}:{}),revision:current.revision+1,conversation:[...current.conversation,
  {...previous,event_id:`task_session_event_${"d".repeat(26)}`,sequence:2,payload:{type:"user.message" as const,message:"继续"}},
  {...previous,event_id:`task_session_event_${"e".repeat(26)}`,sequence:3,payload:{type:"assistant.reply" as const,decision,message:decision==="plan"?"要求已完整，正在准备审批方案。":"需要继续讨论。",rolling_summary:"角色短片",rolling_summary_revision:2}},
 ]};
}
it.each([
 ["先给我看一下方案，等我确认再执行","plan_review"],
 ["分阶段审阅，先看第一镜","interactive"]
] as const)("tightens an existing direct task before sending %s", async (message,mode)=>{
 const current=unplannedReviewFixture();
 current.creation={...current.creation!,current_mode:"direct",recoverable_status:{code:"working",label:"Creation in progress"}};
 const h=mount(current);
 await start(message);
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message,creation_authorization:{execution_policy:{mode}}});
 expect(h.send).not.toHaveBeenCalled();
 expect(h.approve).not.toHaveBeenCalled();
});

it("delegates only a new direct intent, continuing an existing review cannot skip approval",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);
 await start("直接生成");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).not.toHaveBeenCalled();
 expect(h.approve).not.toHaveBeenCalled();
});

it("automatically hands a ready ordinary continuation to planning without adding a composer action",async()=>{
 const current=unplannedReviewFixture(),h=mount(current),result=completedPlanningReply(current);
 expect(h.generate).not.toHaveBeenCalled();
 h.send.mockResolvedValueOnce(result);await start("继续");
 await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.generate.mock.calls[0]![0]).toMatchObject({schema_version:1,task_session_id:current.task_session_id,expected_revision:result.revision,idempotency_key:expect.stringMatching(/^task_session_operation_/)});
 expect(screen.queryByRole("button",{name:"生成方案"})).toBeNull();
 expect(h.send).toHaveBeenCalledOnce();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("automatically plans a ready reauthorized creation turn",async()=>{
 const current={...unplannedReviewFixture(),creation_intent_required:true},h=mount(current);
 h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply({...current,creation_intent_required:false}));
 await start("继续创作");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).toHaveBeenCalledOnce();expect(h.send).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it.each(["这个风格有什么特点？","做个视频","继续"])("keeps questions and clarification replies conversational: %s",async message=>{
 const current=unplannedReviewFixture(),h=mount(current);h.send.mockResolvedValueOnce(completedPlanningReply(current,"continue"));
 await start(message);await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("does not plan from an older ready reply when the latest turn still needs clarification",async()=>{
 const current=completedPlanningReply(unplannedReviewFixture());current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:4,payload:{type:"user.message",message:"新要求还没定"}});const h=mount(current);
 h.send.mockResolvedValueOnce({...current,revision:3});
 await start("新要求还没定");expect(h.generate).not.toHaveBeenCalled();
});
it("keeps pure resource maintenance outside automatic planning even if a reply requests a plan",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);h.send.mockResolvedValueOnce(completedPlanningReply(current));
 await start("保存为全局资产");expect(h.send).toHaveBeenCalledOnce();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it.each(["incomplete-pages","pending-context","unresolved-operation","unknown-model","unknown-execution","unknown-action","unknown-action-before-ready","failed-action","unprepared-resource","pending-review","failed-turn","unavailable-turn","historical-work"] as const)("keeps automatic planning behind the returned %s boundary",async kind=>{
 const current=unplannedReviewFixture(),result=completedPlanningReply(current);
 if(kind==="incomplete-pages")result.conversation_next_cursor=3;
 if(kind==="pending-context")result.creation_intent_required=true;
 if(kind==="unresolved-operation")result.creation_intent_blocked="reconciliation_required";
 if(kind==="unknown-model")result.creation!.recoverable_status={code:"model_result_unknown",label:"Model result unknown"};
 if(kind==="unknown-execution")result.creation!.recoverable_status={code:"execution_result_unknown",label:"Execution result unknown"};
 if(kind==="unknown-action-before-ready"){const ready=result.conversation.pop()!;result.conversation.push({...result.conversation[0]!,sequence:3,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"creation.stage",label:"Asset publication result unknown",status:"unknown",review:false}},{...ready,sequence:4});}
 if(kind==="failed-action")result.conversation.push({...result.conversation[0]!,sequence:4,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"creation.stage",label:"Browser operation failed",status:"failed",review:false}});
 if(kind==="unknown-action")result.conversation.push({...result.conversation[0]!,sequence:4,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"creation.stage",label:"Action result unknown",status:"unknown",review:false}});
 if(kind==="unprepared-resource")result.creation_readiness={schema_version:1,status:"resource_preparation_pending",issues:["style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue"]};
 if(kind==="pending-review")result.creation!.pending_review={id:"old_review",stage:"brief",document_revision:2,artifacts:{items:[],offset:0,total_count:0}};
 if(kind==="failed-turn")result.conversation.push({...result.conversation[0]!,sequence:4,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:false}});
 if(kind==="unavailable-turn")result.conversation.push({...result.conversation[0]!,sequence:4,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"system.notice",notice:"process_unavailable"}});
 if(kind==="historical-work")result.creation_history={schema_version:1,status:"read-only",resume_allowed:false};
 const h=mount(current);h.send.mockResolvedValueOnce(result);await start("继续");
 expect(h.send).toHaveBeenCalledOnce();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it.each(["direct","interactive"] as const)("keeps automatic plan generation outside the %s workflow",async mode=>{
 const current=unplannedReviewFixture();current.creation!.current_mode=mode;const h=mount(current);
 h.send.mockResolvedValueOnce(completedPlanningReply(current));await start("继续");
 expect(screen.queryByRole("button",{name:"生成方案"})).toBeNull();expect(h.generate).not.toHaveBeenCalled();
});
it("reuses the original automatic planning request through conversation after an uncertain response",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);h.send.mockResolvedValueOnce(completedPlanningReply(current));h.generate.mockRejectedValueOnce(Error("response lost"));
 await start("继续");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(screen.queryByRole("button",{name:"重试原操作"})).toBeNull();await start("重试");await waitFor(()=>expect(h.generate).toHaveBeenCalledTimes(2));
 expect(h.generate.mock.calls[1]![0]).toEqual(h.generate.mock.calls[0]![0]);expect(h.send.mock.calls.filter(([request])=>!request.recovery_control)).toHaveLength(1);expect(h.send.mock.calls.at(-1)![0]).toMatchObject({message:"重试",recovery_control:{original_operation_id:(h.generate.mock.calls[0]![0] as {idempotency_key:string}).idempotency_key}});expect(h.approve).not.toHaveBeenCalled();
});
it("starts a fresh planning request after a newly accepted ready turn",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);h.send.mockResolvedValueOnce(completedPlanningReply(current));h.generate.mockRejectedValueOnce(Error("response lost"));
 await start("继续");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 const previous=h.generate.mock.calls[0]![0] as {idempotency_key:string};
 const result={...completedPlanningReply(current),revision:3};result.conversation=result.conversation.map(event=>event.sequence===2?{...event,event_id:`task_session_event_${"f".repeat(26)}`} :event.sequence===3?{...event,event_id:`task_session_event_${"g".repeat(26)}`} :event);h.send.mockResolvedValueOnce(result);await start("保留红球并使用公园场景");await waitFor(()=>expect(h.generate).toHaveBeenCalledTimes(2));
 expect((h.generate.mock.calls[1]![0] as {idempotency_key:string}).idempotency_key).not.toBe(previous.idempotency_key);
 expect(h.generate.mock.calls[1]![0]).toMatchObject({task_session_id:current.task_session_id,expected_revision:3});expect(h.approve).not.toHaveBeenCalled();
});
it("preserves the original planning retry when a follow-up message was not accepted",async()=>{
 const current=unplannedReviewFixture(),h=mount(current);h.send.mockResolvedValueOnce(completedPlanningReply(current));h.generate.mockRejectedValueOnce(Error("response lost"));
 await start("继续");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 h.send.mockRejectedValueOnce(Error("message rejected"));await start("尚未提交的新要求");
 await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("尚未提交的新要求"));
 expect(screen.queryByRole("button",{name:"重试原操作"})).toBeNull();await start("重试");await waitFor(()=>expect(h.generate).toHaveBeenCalledTimes(2));
 expect(h.generate.mock.calls[1]![0]).toEqual(h.generate.mock.calls[0]![0]);
});
it("hands the existing Continue creation control to planning after its ready response",async()=>{
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};
 const h=mount(current),result=completedPlanningReply(current);h.creationContinue.mockResolvedValueOnce(result);
 const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(button);await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.creationContinue).toHaveBeenCalledWith(expect.objectContaining({schema_version:1,task_session_id:current.task_session_id,expected_revision:7,document_revision:2,operation_id:expect.stringMatching(/^task_session_operation_/)}));
 expect(h.send).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("uses Continue creation to generate the host-authorized fresh plan after a planning failure",async()=>{
 const current=planningFailureDetail();current.creation_document={...creationFixture(),revision:2};
 const request={schema_version:1 as const,task_session_id:current.task_session_id,expected_revision:current.revision,idempotency_key:`task_session_operation_${"r".repeat(26)}`};
 const result={...current,creation_planning_retry:{sequence:10,request}};
 const h=mount(current);h.creationContinue.mockResolvedValueOnce(result);
 const button=await creationControl("继续制作");
 await waitFor(()=>expect(button).toHaveProperty("disabled",false));
 expect(h.generate).not.toHaveBeenCalled();
 fireEvent.click(button);
 await waitFor(()=>expect(h.generate).toHaveBeenCalledExactlyOnceWith(request));
 expect(h.creationContinue).toHaveBeenCalledOnce();expect(h.send).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("does not plan from a ready reply left over before Continue creation",async()=>{
 const current=completedPlanningReply(unplannedReviewFixture());current.creation_document={...creationFixture(),revision:2};current.conversation.push({...current.conversation[0]!,sequence:4,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"user.message",message:"先确认现有要求"}});
 const h=mount(current);h.creationContinue.mockResolvedValueOnce(current);
 const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(button);await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());expect(h.generate).not.toHaveBeenCalled();
});
it("reauthorizes changed context from Continue creation before automatically planning",async()=>{
 const current={...unplannedReviewFixture(),creation_intent_required:true};current.creation_document={...creationFixture(),revision:2};
 const h=mount(current);h.creationNewIntent.mockResolvedValueOnce(completedPlanningReply({...current,creation_intent_required:false}));
 const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(button);await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).toHaveBeenCalledOnce();expect(h.creationContinue).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("preserves the original Continue creation request and its planning handoff after an uncertain response",async()=>{
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};
 const h=mount(current);h.creationContinue.mockRejectedValueOnce(Error("response lost"));h.creationContinue.mockResolvedValueOnce(completedPlanningReply(current));
 const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(button);await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());
 expect(screen.queryByRole("button",{name:"重试原操作"})).toBeNull();await start("重试");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 expect(h.creationContinue.mock.calls[1]![0]).toEqual(h.creationContinue.mock.calls[0]![0]);expect(h.approve).not.toHaveBeenCalled();
});
it("plans after Continue creation recovers a failure from an earlier continuation in the same turn",async()=>{
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};
 current.conversation.push({...current.conversation[0]!,sequence:2,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:false}});
 const ready=completedPlanningReply(unplannedReviewFixture()).conversation.at(-1)!;
 const result={...current,revision:2,conversation:[...current.conversation,ready]};
 const h=mount(current);h.creationContinue.mockResolvedValueOnce(result);
 const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(button);await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());expect(h.approve).not.toHaveBeenCalled();
});
it.each(["message","continue"] as const)("plans a %s after an explicit ready reply supersedes a handled research failure",async kind=>{
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};
 const result=completedPlanningReply(current),ready=result.conversation.pop()!;
 if(kind==="continue")result.conversation=result.conversation.filter(event=>event.sequence<2);
 result.conversation.push({...result.conversation[0]!,sequence:3,event_id:`task_session_event_${"f".repeat(26)}`,payload:{type:"creation.stage",label:"Browser open failed; search fallback succeeded",status:"failed",review:false}}, {...ready,sequence:4});
 const h=mount(current);
 if(kind==="message") {h.send.mockResolvedValueOnce(result);await start("继续制作");}
 else {h.creationContinue.mockResolvedValueOnce(result);const button=await creationControl("继续制作");await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));fireEvent.click(button);}
 await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());expect(h.approve).not.toHaveBeenCalled();
});
it.each(["assistant.failure","process_unavailable"] as const)("allows a fresh ready reply to supersede handled %s in the same turn",async kind=>{
 const current=unplannedReviewFixture(),result=completedPlanningReply(current),ready=result.conversation.pop()!;
 result.conversation.push({...result.conversation[0]!,sequence:3,event_id:`task_session_event_${"f".repeat(26)}`,payload:kind==="assistant.failure"?{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:true}:{type:"system.notice",notice:"process_unavailable"}}, {...ready,sequence:4});
 const h=mount(current);h.send.mockResolvedValueOnce(result);await start("继续制作");
 await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());expect(h.approve).not.toHaveBeenCalled();
});
it("approves the current plan revision from its summary and blocks repeated actions while busy",async()=>{
 const current=unplannedReviewFixture();current.phase="awaiting_approval";current.plan=reviewedPlan();
 const h=mount(current);let release!:()=>void;h.approve.mockImplementation(()=>new Promise(resolve=>{release=()=>resolve(current);}));
 const approve=screen.getByRole("button",{name:"批准生成"});fireEvent.click(approve);
 await waitFor(()=>expect(h.approve).toHaveBeenCalledOnce());
 expect(h.approve).toHaveBeenCalledWith({schema_version:1,task_session_id:current.task_session_id,expected_revision:1,idempotency_key:expect.stringMatching(/^task_session_operation_/)});
 h.rerender(current,"approving");
 expect(approve).toHaveProperty("disabled",true);expect(screen.getByRole("button",{name:"修改"})).toHaveProperty("disabled",true);
 fireEvent.click(approve);expect(h.approve).toHaveBeenCalledOnce();expect(h.generate).not.toHaveBeenCalled();expect(screen.queryByRole("dialog")).toBeNull();expect(screen.queryByText("Original visible plan")).toBeNull();
 await act(async()=>{release();});
});
it("shows model call limits in task plan approval after loading legacy amounts",()=>{
 const current=unplannedReviewFixture();current.phase="awaiting_approval";
 const plan=reviewedPlan();
 current.plan={...plan,estimates:{...plan.estimates,cost_microunits:1234567}};
 current.creation_budget={max_calls:17,cost_policy:{kind:"bounded",max_cost_microunits:2000000}};
 mount(current);
 const review=within(openPlanDetails());
 expect(review.getByText(/模型服务调用次数上限:\s*17/u)).toBeTruthy();
 expect(review.queryByText(/金额|费用|1\.23|2\.00/u)).toBeNull();
});
it.each(["continue","plan"] as const)("requires fresh Agent readiness for a rejected creation plan with a %s revision reply",async decision=>{
 const current=unplannedReviewFixture();current.phase="awaiting_approval";current.plan=reviewedPlan();
 const h=mount(current),rejected={...current,revision:2,phase:"conversing" as const};h.reject.mockResolvedValueOnce(rejected);
 fireEvent.click(within(openPlanDetails()).getByRole("button",{name:"修改"}));await waitFor(()=>expect(h.reject).toHaveBeenCalledOnce());h.rerender(rejected);
 const result=completedPlanningReply(rejected,decision);delete result.plan;h.send.mockResolvedValueOnce(result);await start("还需要补充什么要求？");
 if(decision==="plan")await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());else expect(h.generate).not.toHaveBeenCalled();
 expect(h.approve).not.toHaveBeenCalled();
});
it.each(["direct","interactive"] as const)("continues pinned %s work when the current global Agent provider is unavailable",async mode=>{
 availabilityState.available=false;
 const current=unplannedReviewFixture();current.creation!.current_mode=mode;current.creation_document={...creationFixture(),revision:2};
 const h=mount(current);const button=await creationControl("继续制作");
 expect((button as HTMLButtonElement).disabled).toBe(false);fireEvent.click(button);await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
});
it("keeps changed context behind new-intent authorization when the global Agent provider is unavailable",async()=>{
 availabilityState.available=false;
 const current={...unplannedReviewFixture(),creation_intent_required:true};current.creation_document={...creationFixture(),revision:2};
 const h=mount(current);const button=await creationControl("继续制作");
 expect((button as HTMLButtonElement).disabled).toBe(true);fireEvent.click(button);expect(h.creationContinue).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});
function reviewedPlan(){return agentPlanSummarySchema.parse({approval_points:[],budget:{max_approval_points:3,max_cost_microunits:5000000,max_time_ms:300000,max_tool_calls:3},bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),plan_id:`pln_${"a".repeat(32)}`,capability_selections:[],capability_requirements:[],citations:[],estimates:{approval_points:0,cost_microunits:0,time_ms:1,tool_calls:1},output_kinds:["video"],pipeline:{id:"standard",version:"1.0.0"},skill:{id:"script-to-video",version:"1.0.0"},steps:[{description:"Original visible plan",id:"render",stage:"finalize",tools:[{id:"media.render",version:"1.0.0"}]}],warnings:[]});}

it("keeps an old planning failure conversational and resumes through the ordinary message path",async()=>{
 const current=planningFailureDetail(),h=mount(current);
 const timeline=await screen.findByRole("log");
 const composer=within(screen.getByRole("group",{name:"Agent 创作区"}));
 const diagnostic="上下文整理失败：发生了意外的内部错误。重试或选择其他规划模型（unexpected_internal_failure）";
 expect(within(timeline).queryByText(/规划未完成|unexpected_internal_failure/u)).toBeNull();
 expect(composer.getByText(diagnostic).getAttribute("role")).toBe("status");
 expect(screen.queryByRole("button",{name:"重新规划"})).toBeNull();
 expect(h.generate).not.toHaveBeenCalled();
 await start("继续，保持两个镜头的冬装一致");await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,message:"继续，保持两个镜头的冬装一致"}));
 expect(h.generate).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("restores the conversational recovery message when its ordinary send fails",async()=>{
 const h=mount(planningFailureDetail());h.send.mockRejectedValueOnce(Error("response lost"));
 await start("继续");await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 await waitFor(()=>expect(screen.getByLabelText("对话消息").textContent).toBe("继续"));
 expect(screen.queryByRole("button",{name:"重新规划"})).toBeNull();expect(h.generate).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});
function planningFailureDetail():TaskSessionDetailViewV1{
 const current=unplannedReviewFixture();current.revision=7;current.agent_attempt_ids=[`agt_${"c".repeat(32)}`];
 current.planning_failure={schema_version:1,agent_session_id:current.agent_attempt_ids[0]!,original_request:{schema_version:1,task_session_id:current.task_session_id,expected_revision:1,idempotency_key:`task_session_operation_${"d".repeat(26)}`},error:{code:"internal_error",retryable:true,diagnostic:{schema_version:1,stage:"context_assembly",reason:"unexpected_internal_failure"}}};
 return current;
}

function modelUnknownActivityFixture(proof:boolean) {
 const current=unplannedReviewFixture() as TaskSessionDetailViewV1 & {creation_model_retry_available?:true;creation_model_unknown_stopped?:true};
 current.phase="idle";
 current.last_outcome="failed";
 current.creation!.current_mode="interactive";
 current.creation!.recoverable_status={code:"model_result_unknown",label:"Model result unknown"};
 current.creation_document={...creationFixture(),revision:2};
 current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"m".repeat(26)}`,sequence:2,payload:{type:"process.activity",kind:"decision",status:"running",item_count:0}});
 if(proof){current.creation_model_retry_available=true;current.creation_model_unknown_stopped=true;}
 return current;
}
it("allows explicit Send with host proof of a stopped main-model request and preserves its original grant",async()=>{
 const current=modelUnknownActivityFixture(true),h=mount(current);
 expect(screen.getByText(/可继续制作或重新发送；此前调用仍计入累计限额/)).toBeTruthy();
 await start("继续原定纸船创作");
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,expected_revision:current.revision,message:"继续原定纸船创作"}));
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.creationBudgetExpand).not.toHaveBeenCalled();expect(h.creationContinue).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it("allows explicit Continue with host proof of a stopped main-model request without automatic dispatch",async()=>{
 const current=modelUnknownActivityFixture(true),h=mount(current);
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
 const button=await creationControl("继续制作");
 await waitFor(()=>expect(button).toHaveProperty("disabled",false));
 fireEvent.click(button);await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());
 expect(h.creationContinue).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,expected_revision:current.creation!.aggregate_revision,document_revision:2}));
 expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.creationBudgetExpand).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});
it.each(["unproven-model","live-owner","execution-unknown"] as const)("keeps stale activities blocked for %s without the exact stopped-model proof",async kind=>{
 const current=modelUnknownActivityFixture(kind!=="unproven-model");
 if(kind==="live-owner")current.phase="running";
 if(kind==="execution-unknown")current.creation!.recoverable_status={code:"execution_result_unknown",label:"Execution result unknown"};
 const h=mount(current);
 const button=await creationControl("继续制作");expect(button).toHaveProperty("disabled",true);
 fireEvent.click(button);
 expect(screen.queryByRole("button",{name:"开始"})).toBeNull();
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it("allows a new intent after stopped-model context changes without reusing the old grant",async()=>{
 const current=modelUnknownActivityFixture(true);
 delete current.creation_model_retry_available;
 current.creation_intent_required=true;
 current.agent_composition={schema_version:3,source_selections:{knowledge:[],skills:[]},model_overrides:{schema_version:2,planning:{model_id:"planning-model",provider_id:"studio",profile_id:profileId}}};
 const h=mount(current);
 expect(screen.getByText(/可调整模型后重新发送，开始新一轮创作/)).toBeTruthy();
 expect(screen.queryByText(/可继续制作或重新发送/)).toBeNull();
 await start("按修改后的模型设置继续制作");
 await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.send).not.toHaveBeenCalled();expect(h.creationContinue).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it("reauthorizes Continue when a host-proven stopped model no longer matches the current document",async()=>{
 const current=modelUnknownActivityFixture(true);
 delete current.creation_model_retry_available;
 current.creation_intent_required=false;
 current.creation!.document_revision=3;
 current.creation_document={...current.creation_document!,revision:3};
 const h=mount(current),button=await creationControl("继续制作");
 await waitFor(()=>expect(button).toHaveProperty("disabled",false));
 fireEvent.click(button);await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent).toHaveBeenCalledWith(expect.objectContaining({document_revision:3,message:"继续制作"}));
 expect(h.creationContinue).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});

it.each([
 {formerOptOut:false,source:"button"},
 {formerOptOut:true,source:"button"},
 {formerOptOut:false,source:"message"},
 {formerOptOut:true,source:"message"},
])("resumes a host-confirmed paused original from the $source with former opt-out $formerOptOut",async({formerOptOut,source})=>{
 const document=creationFixture();document.revision=3;
 const current=fixture({phase:"running",creation_resume_available:true,creation_document:document,runs:[{task_id:"task_original",ordinal:1,selected:true,status:"awaiting_review",artifact_available:false,updated_at:"2026-09-02T00:00:00Z"}],creation:{schema_version:2,creation_id:document.id,task_session_id:`task_session_${"a".repeat(26)}`,aggregate_revision:7,document_revision:3,current_stage:"final",current_mode:"interactive",phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}});
 if(formerOptOut){current.creation_assets={publish_global:false};current.creation_capabilities=["standard"];}
 const h=mount(current);
 expect(screen.getByText("评审已确认，可继续制作以恢复原任务。").getAttribute("role")).toBe("status");
 const composer=screen.getByLabelText("对话消息");
 expect(composer.hasAttribute("aria-disabled")).toBe(false);
 await pasteDraft(composer, "修改片尾");
 expect(screen.getByRole("button",{name:"开始"})).toHaveProperty("disabled",true);
 expect(h.creationContinue).not.toHaveBeenCalled();
 if(source==="message") {
  await start("继续制作");
 } else {
  const button=await creationControl("继续制作");
  expect(button).toHaveProperty("disabled",false);
  await act(async()=>fireEvent.click(button));
 }
 expect(h.creationContinue).toHaveBeenCalledOnce();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
 expect(h.creationContinue).toHaveBeenCalledWith({schema_version:1,task_session_id:current.task_session_id,expected_revision:7,document_revision:3,operation_id:expect.stringMatching(/^task_session_operation_/u)});
});
it.each([false,true])("keeps a paused-looking or genuinely active run busy without a matching host resume proof (%s)",async activeRun=>{
 const document=creationFixture();document.revision=3;
 mount(fixture({phase:"running",...(activeRun?{creation_resume_available:true}:{}),creation_document:document,runs:[{task_id:"task_original",ordinal:1,selected:true,status:activeRun?"running":"awaiting_review",artifact_available:false,updated_at:"2026-09-02T00:00:00Z"}],creation:{schema_version:2,creation_id:document.id,task_session_id:`task_session_${"a".repeat(26)}`,aggregate_revision:7,document_revision:3,current_stage:"final",current_mode:"interactive",phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}}));
 expect((within(openCreationDetails()).getByRole("button",{name:"继续制作"}) as HTMLButtonElement).disabled).toBe(true);
});

it.each(["button", "message", "still running", "cancel"] as const)("resumes only the original stopped local composition (%s)", async source => {
 const document = {...creationFixture(), revision:3};
 const current = fixture({
  phase:source==="cancel"?"conversing":"running", creation_composition_resume_available:true,
  ...(source==="cancel"?{creation_conversation_only_available:true as const}:{}), creation_document:document,
  creation_capabilities:["creation.compose"],
  runs:[{task_id:"task_original",ordinal:1,selected:true,status:source === "still running" ? "running" : "failed",artifact_available:false,updated_at:"2026-09-02T00:00:00Z"}],
  creation:{schema_version:2,creation_id:document.id,task_session_id:`task_session_${"a".repeat(26)}`,aggregate_revision:7,
   document_revision:3,current_stage:source==="cancel"?"brief":"final",current_mode:"plan_review",phase:"working",
   recoverable_status:{code:"execution_result_unknown",label:"Execution result unknown"},
   artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}},
 });
 const h = mount(current);
 if (source === "still running") {
  expect(await creationControl("继续制作")).toHaveProperty("disabled",true);
  expect(h.creationContinue).not.toHaveBeenCalled();
  return;
 }
 expect((await screen.findByText("本地合成已停止，可继续制作以恢复原任务。")).getAttribute("role")).toBe("status");
 if (source === "cancel") {
  await act(async () => fireEvent.click(screen.getByRole("button", {name:"取消任务"})));
  expect(h.cancel).toHaveBeenCalledExactlyOnceWith({
   task_session_id:current.task_session_id,expected_revision:current.revision,schema_version:1,
   idempotency_key:expect.stringMatching(/^task_session_operation_/u),
  });
  expect(h.creationContinue).not.toHaveBeenCalled();
  expect(h.creationNewIntent).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
  return;
 }
 if (source === "message") await start("继续制作");
 else {
  const button = await creationControl("继续制作");
  expect(button).toHaveProperty("disabled",false);
  await act(async () => fireEvent.click(button));
 }
 expect(h.creationContinue).toHaveBeenCalledOnce();
 expect(h.creationContinue).toHaveBeenCalledWith(expect.objectContaining({task_session_id:current.task_session_id,expected_revision:7,document_revision:3}));
 expect(h.creationNewIntent).not.toHaveBeenCalled();
 expect(h.send).not.toHaveBeenCalled();
 expect(h.generate).not.toHaveBeenCalled();
});

it("shows the stopped local composition and resumes it beside stale running journal activity", async () => {
 const task_session_id = `task_session_${"a".repeat(26)}`;
 const document = { ...creationFixture(), revision: 3 };
 const stamp = "2026-09-02T00:00:00.000Z";
 const shared = { schema_version: 1 as const, task_session_id, timestamp: stamp };
 const current = fixture({
  phase: "conversing", creation_composition_resume_available: true, creation_document: document,
  creation_capabilities: ["creation.compose"],
  runs: [{ task_id: "task_original", ordinal: 1, selected: true, status: "failed", artifact_available: false, updated_at: stamp }],
  creation: { schema_version: 2, task_session_id, creation_id: document.id, aggregate_revision: 7, document_revision: 3, current_stage: "final",
   current_mode: "plan_review", phase: "working", recoverable_status: { code: "working", label: "Creation in progress" },
   artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } },
  conversation: [
   { ...shared, event_id: "user_composition", sequence: 0, payload: { type: "user.message", message: "继续制作" } },
   { ...shared, event_id: "running_activity", sequence: 1, payload: { type: "process.activity", kind: "planning", item_count: 1, status: "running" } },
   { ...shared, event_id: "running_composition", sequence: 2, creation: { event_id: "running_composition", stage: "final", document_revision: 3 },
    payload: { type: "creation.stage", label: "Action running", status: "running", review: false,
     summary: { operation: "command", tool: "creation.compose", facts: [] } } },
  ],
 });
 const h = mount(current);
 expect(screen.queryByText("正在发送消息")).toBeNull();
 expect(screen.getByText("创作已暂停").closest("section")?.getAttribute("data-stage-status")).toBe("yielded");
 expect(screen.getByText("本地合成已停止，可继续制作以恢复原任务。")).toBeDefined();
 const button = await creationControl("继续制作");
 expect(button).toHaveProperty("disabled", false);
 await act(async () => fireEvent.click(button));
 expect(h.creationContinue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ task_session_id, expected_revision: 7, document_revision: 3 }));
 expect(h.creationNewIntent).not.toHaveBeenCalled();
 expect(h.send).not.toHaveBeenCalled();
});

it("starts a fresh grant for a failed video continuation that forbids saving the retained assets again",async()=>{
 const current=fixture({last_outcome:"failed",creation:{aggregate_revision:2,document_revision:3,phase:"working",current_mode:"plan_review",recoverable_status:{code:"ready_to_continue"}} as TaskSessionDetailViewV1["creation"]}),h=mount(current);
 const message="继续当前三镜头视频。保留已绑定的参考图，不重复下载或保存资产。请准备新的执行方案供审批，批准后完成真实视频。";
 await start(message);await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
 expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message,creation_authorization:{execution_policy:{mode:"plan_review"}}});
 expect(h.send).not.toHaveBeenCalled();expect(h.approve).not.toHaveBeenCalled();
});


it("retains the exact nested planning recovery when recording a recovered Continue message succeeds",async()=>{
 const current=unplannedReviewFixture();current.creation_document={...creationFixture(),revision:2};const h=mount(current);
 h.creationContinue.mockRejectedValueOnce(Error("continue reply lost"));h.creationContinue.mockResolvedValueOnce(completedPlanningReply(current));h.generate.mockRejectedValueOnce(Error("planning reply lost"));
 const button=await creationControl("继续制作");await waitFor(()=>expect(button).toHaveProperty("disabled",false));fireEvent.click(button);await waitFor(()=>expect(h.creationContinue).toHaveBeenCalledOnce());
 await start("重试");await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 const original=h.generate.mock.calls[0]![0];await start("重试");await waitFor(()=>expect(h.generate).toHaveBeenCalledTimes(2));expect(h.generate.mock.calls[1]![0]).toEqual(original);expect(h.creationContinue).toHaveBeenCalledTimes(2);expect(h.approve).not.toHaveBeenCalled();
});

it.each([
 ["model_output_incomplete","truncated","length","规划模型达到输出长度上限"],
 ["model_output_rejected","refused","refusal","服务商拒绝返回规划内容"],
 ["model_output_empty","empty","stop","规划模型未返回内容"],
 ["model_output_invalid_response","invalid_response","unknown","规划服务商返回了无法识别的响应"],
] as const)("shows the finite planning output reason in the existing status (%s)",async(reason,classification,completion_reason,label)=>{
 const current=planningFailureDetail(),planning=current.planning_failure!;
 current.planning_failure={...planning,error:{code:"invalid_model_output",retryable:false,diagnostic:{schema_version:1,stage:"model_planning",reason,output_diagnostic:{schema_version:1,boundary:"response",classification,completion_reason,requested_output_tokens:4096,content_bytes:256}}}};
 const h=mount(current),composer=within(screen.getByRole("group",{name:"Agent 创作区"}));
 expect((await composer.findByText(new RegExp(label))).getAttribute("role")).toBe("status");
 expect(within(screen.getByRole("log")).queryByText(new RegExp(label))).toBeNull();
 expect(composer.queryByText(/4096|256/)).toBeNull();
 expect(h.generate).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});
