// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceActivity } from "@onepix/domain";
import { ResourceActivityCard } from "../../src/renderer/src/features/tasks/ResourceActivityCard.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
const activity:ResourceActivity={command_id:"resources.author",operation_id:"resource_operation_one",action:"create",reference:{kind:"resource",ref:{kind:"knowledge",id:"scene-summary",scope:{kind:"global"},revision:0,digest:"a".repeat(64)}},state:"saved",validation:"unverified",projection:"pending",applied:false};
afterEach(cleanup);
function show(value=activity){const open=vi.fn(),restore=vi.fn();render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><ResourceActivityCard activity={value} onOpen={open} onRestore={restore}/></LocaleProvider>);return{open,restore};}
it("shows saved and pending validation separately from actual task application and opens the exact reference",()=>{const {open}=show();expect(screen.getByText("已保存")).toBeTruthy();expect(screen.getByText("验证未开始")).toBeTruthy();expect(screen.getByText("索引/编译待完成")).toBeTruthy();expect(screen.getByText("未用于当前任务")).toBeTruthy();fireEvent.click(screen.getByRole("button",{name:"打开资源详情"}));expect(open).toHaveBeenCalledWith(activity.reference);expect(screen.getByText(activity.reference.ref.digest)).toBeTruthy();});
it("offers restore only for an archived real receipt and keeps its exact version",()=>{const archived={...activity,action:"trash" as const,state:"archived" as const};const {restore}=show(archived);fireEvent.click(screen.getByRole("button",{name:"恢复资源"}));expect(restore).toHaveBeenCalledWith(archived);});
it("labels a partial read accurately without claiming saved or applied",()=>{show({...activity,action:"read",state:"read",coverage:"partial",validation:"unverified",projection:"pending"});expect(screen.getByText("已读取部分内容")).toBeTruthy();expect(screen.queryByText("已保存")).toBeNull();});

it("makes replayed receipt state distinct from the current asset lifecycle",()=>{show({...activity,replayed:true});expect(screen.getByText("原操作回执 · 当前状态请打开详情查看")).toBeTruthy();});

it.each([true,false])("shows the actual enabled state and action: %s",enabled=>{show({...activity,action:"set_enabled",enabled});expect(screen.getByText("切换启用状态")).toBeTruthy();expect(screen.getByText(enabled?"已启用":"已停用")).toBeTruthy();});
