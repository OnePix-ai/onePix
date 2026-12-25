// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { resourceDescriptor,taskResourceApi } from "../task-resource-fixtures.js";
import { renderSettings } from "./settings-resource-fixture.js";
import { mockSettingsScroll } from "./settings-scroll-fixture.js";
import { SkillWorkbench } from "../../src/renderer/src/features/libraries/SkillWorkbench.js";
import type { OnePixApi } from "../../src/preload/api.js";
import { RenderStyleWorkbench } from "../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js";
import { PendingSettingsEffect } from "../../src/renderer/src/features/libraries/PendingSettingsEffect.js";
import { resourceIdentityKey, useSettingsResources } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { resourceRefSchema } from "@onepix/domain";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it.each(["initial","trial-only-refresh"] as const)("shows a proved protected method on the existing Skill page: %s",async variant=>{
  let updated=false;
  const base=resourceDescriptor("web-research","skill","Web research",0);
  const descriptor={...base,origin:"system" as const,system_protected:true};
  const body={schema_version:1,manifest:{schema_version:2,id:"web-research",version:"1.0.0",description:"Search public sources",capabilities:["research.web"],dependencies:{commands:[{id:"web.search",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1,research:{network:{kind:"public_only"},actions:["web.search"]}},execution:{worker_role:"researcher",max_turns:1,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: web-research\ndescription: Search public sources\n---\nUse the original search result.",files:[],resource_dependencies:[],examples:[{id:"source",input:"Search",execution:{kind:"effect",schema_version:1,checks:[{id:"source",kind:"research",action:"web.search",min_sources:1}]},criteria:[{id:"source",instruction:"Retain a source",assessment:"deterministic"}]}]};
  const settings=vi.fn<OnePixApi["taskResources"]["settings"]>(async({action})=>{
    if(action.kind==="list")return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:descriptor.ref.scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:1,items:[descriptor]}}};
    if(action.kind==="pending")return {kind:"settings",value:{kind:"pending",action:null,running:false}};
    if(action.kind==="get")return {kind:"settings",value:{kind:"get",descriptor,body_summary:{subtype:"skill"},skill_trials:[{schema_version:1,trial_id:"trial_"+"a".repeat(32),candidate_ref:{...descriptor.ref,kind:"skill" as const},state:updated?"closed":"passed",issues:updated?["Original trial closed with retained evidence"]:[],evidence:[{action_event_id:updated?"updated_original_action":"original_search_action",command:"web.search",status:"succeeded"}]}]}};
    if(action.kind==="read")return {kind:"settings",value:{kind:"read",page:{format:"json",ref:descriptor.ref,metadata:descriptor,recorded_state:{ref:descriptor.ref,state_revision:descriptor.state_revision,status:descriptor.status},current_state:null,text:JSON.stringify(body),offset:0,total_bytes:new TextEncoder().encode(JSON.stringify(body)).length}}};
    if(action.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:descriptor.ref.scope,system_inventory_digest:"b".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]}}};
    if(action.kind==="effect_for_resource")return {kind:"settings",value:{kind:"effect_absent"}};
    throw Error(`Unexpected ${action.kind}`);
  });
  renderSettings(SkillWorkbench,{settings} as unknown as OnePixApi["taskResources"]);
  const row=(await screen.findByRole("button",{name:"选择Web research"})).closest("tr")!;
  expect(within(row).getByRole("cell", { name: /可用/ })).toBeDefined();
  expect(within(row).getByRole("cell", { name: "内置" })).toBeDefined();
  if(variant==="trial-only-refresh"){
   updated=true;
   fireEvent.click(screen.getByRole("button",{name:/刷新/}));
   await screen.findByText("Original trial closed with retained evidence");
   expect(await screen.findByText(/updated_original_action/)).toBeDefined();
  }
  expect(await screen.findByText("可用版本 0")).toBeDefined();
  expect((screen.getByLabelText("说明") as HTMLTextAreaElement).value).toContain("Use the original search result.");
  expect(await screen.findByText(updated?"试验 已关闭":"试验 已通过")).toBeDefined();
  expect(screen.getByText("web.search · 已完成")).toBeDefined();
  expect(screen.getByText(updated?"updated_original_action":"original_search_action")).toBeDefined();
  expect(settings.mock.calls.some(([request])=>request.action.kind==="lifecycle"||request.action.kind==="save_skill")).toBe(false);
});
it("shows shared Skill catalog headers and reads only the selected method body", async () => {
  const descriptor = resourceDescriptor("skill.method", "skill", "Method", 0);
  const dependency = resourceDescriptor("skill.dependency", "skill", "Dependency", 0);
  const body = { schema_version: 1, manifest: { schema_version: 2, id: descriptor.ref.id, version: "1.0.0", description: "Edit text", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: "---\nname: skill.method\ndescription: Edit text\n---\nEdit only supplied text.", files: [], resource_dependencies: [], examples: [{ id: "case", input: "Original", execution: { kind: "text" }, criteria: [{ id: "fact", instruction: "Keep original fact" }] }] };
  let cancelled=false;
  const settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async ({ action }) => {
    if (action.kind === "list") return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: descriptor.ref.scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: 1, items: [action.query?dependency:descriptor] } } };
    if (action.kind === "pending") return { kind: "settings", value: { kind: "pending", action: null, running: false } };
    if (action.kind === "get") return { kind: "settings", value: { kind: "get", descriptor, body_summary: { subtype: "skill" } } };
    if (action.kind === "effect_for_resource" || action.kind === "effect_status" || action.kind === "cancel_effect") {if(action.kind==="cancel_effect")cancelled=true;return { kind: "settings", value: { kind: "effect_status", effect_operation_id: "resource_operation_original_skill_effect", resource_kind: "skill", phase: "admitted", cancelled, revision: 1 } };}
    if (action.kind === "read") { const selected=action.page.ref.id===dependency.ref.id?dependency:descriptor;const selectedBody=selected===dependency?{...body,manifest:{...body.manifest,id:"skill.dependency",version:"2.0.0"}}:body;return { kind: "settings", value: { kind: "read", page: { format: "json", ref: selected.ref, metadata: selected, recorded_state: { ref: selected.ref, state_revision: selected.state_revision, status: selected.status }, current_state: null, text: JSON.stringify(selectedBody), offset: 0, total_bytes: new TextEncoder().encode(JSON.stringify(selectedBody)).length } } }; }
    if (action.kind === "changes") return { kind: "settings", value: { kind: "changes", page: { schema_version: 1, scope: descriptor.ref.scope, system_inventory_digest: "b".repeat(64), after_revision: 0, through_revision: 0, catalog_revision: 0, items: [] } } };
    if (action.kind === "save_skill") return { kind: "settings", value: { kind: "mutation", outcome: { receipt: { schema_version: 1, catalog_revision: 1, operation_id: "resource_operation_ui_save", action: "update", resource_ref: descriptor.ref, state_revision: 3, command_digest: "c".repeat(64), default_bindings: [], committed_at: "2026-09-27T00:00:00Z", result: { saved: true, live: true, validation: "unverified", projection: "not_required", enabled: true } }, settlement: "not_required" } } };
    if (action.kind === "lifecycle") return { kind: "settings", value: { kind: "mutation", outcome: { receipt: { schema_version: 1, catalog_revision: 1, operation_id: "resource_operation_new_skill_effect", action: "validate", resource_ref: descriptor.ref, state_revision: 3, command_digest: "c".repeat(64), default_bindings: [], committed_at: "2026-09-27T00:00:00Z", result: { saved: true, live: true, validation: "pending", projection: "not_required", enabled: false } }, settlement: "settled" } } };
    throw Error(`Unexpected ${action.kind}`);
  });
  renderSettings(SkillWorkbench, { settings } as unknown as OnePixApi["taskResources"]);
  const table = within(await screen.findByRole("table", { name: "技能列表" }));
  expect(table.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["名称", "来源", "范围", "版本", "状态", "更新时间"]);
  expect(table.getByRole("button", { name: /Method/ }).getAttribute("aria-current")).toBe("true");
  expect(table.getByRole("cell", { name: "@0" })).toBeDefined();
  expect(await screen.findByDisplayValue("Method")).toBeDefined();
  expect(settings.mock.calls.filter(([request]) => request.action.kind === "read")).toHaveLength(1);
  expect(await screen.findByText(/原操作仍在进行/)).toBeDefined();
  const user = userEvent.setup();
  expect((screen.getByLabelText("方法描述") as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByRole("button", {name:"开始新的校验或预览"})).toBeNull();
  expect(settings.mock.calls.some(([request])=>request.action.kind==="save_skill"||request.action.kind==="lifecycle")).toBe(false);
  await user.click(screen.getByRole("button",{name:"取消"}));
  await waitFor(()=>expect((screen.getByLabelText("方法描述") as HTMLInputElement).disabled).toBe(false));
  const description = screen.getByLabelText("方法描述");
  expect(description.closest(".management-input")).toBeTruthy();
  await user.clear(description);
  expect(screen.getByLabelText("方法描述")).toBeDefined();
  await user.type(description, "Useful text method");
  await user.click(screen.getByText("高级协议 JSON"));
  const json = screen.getByLabelText("高级协议 JSON") as HTMLTextAreaElement;
  fireEvent.change(json, { target: { value: json.value.replace("Useful text method", "Advanced method") } });
  await user.click(screen.getByText("高级协议 JSON"));
  await user.click(screen.getByRole("button",{name:"添加通过条件"}));
  await user.click(screen.getByRole("button",{name:"添加示例"}));
  await user.click(screen.getAllByRole("button",{name:"移除示例"})[1]!);
  await user.type(screen.getByLabelText("查找精确依赖"),"Dependency");
  await user.click(screen.getByRole("button",{name:"查找依赖"}));
  await user.click(await screen.findByRole("button",{name:/Dependency @0/}));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(settings.mock.calls.find(([request]) => request.action.kind === "save_skill")?.[0].action).toMatchObject({ kind: "save_skill", body: { manifest: { description: "Advanced method",dependencies:{skills:[{id:"skill.dependency",version:"2.0.0"}]} }, resource_dependencies:[dependency.ref], examples:[{criteria:[{id:"fact"},{id:"criterion.1"}]}] } }));
  await user.click(screen.getByRole("button", {name:"开始新的校验或预览"}));
  await waitFor(()=>expect(settings.mock.calls.find(([request])=>request.action.kind==="lifecycle")?.[0].action).toMatchObject({kind:"lifecycle",resource_kind:"skill",action:"validate",id:descriptor.ref.id}));
});

it("refreshes the same recovered effect from pending to completed and clears an old status error",async()=>{
  const descriptor=resourceDescriptor("skill.refresh","skill","Refresh",0);
  const operation="resource_operation_refresh_skill";
  const pending={kind:"effect_status" as const,effect_operation_id:operation,resource_kind:"skill" as const,phase:"admitted" as const,cancelled:false,revision:1};
  const completed={...pending,phase:"completed" as const,revision:2,completion_receipt:{schema_version:1 as const,catalog_revision:2,operation_id:"resource_operation_settle_refresh_skill",action:"validate" as const,resource_ref:descriptor.ref,state_revision:3,command_digest:"c".repeat(64),default_bindings:[],committed_at:"2026-09-27T00:00:00Z",result:{saved:true as const,live:true,validation:"passed" as const,projection:"not_required" as const,enabled:true}}};
  const api={settings:vi.fn(async()=>{throw Error("temporary status read failure");})} as unknown as OnePixApi["taskResources"];
  const action={kind:"lifecycle" as const,resource_kind:"skill" as const,action:"validate" as const,id:descriptor.ref.id,expected_revision:0,expected_state_revision:2};
  const view=(status:typeof pending|typeof completed)=><LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><PendingSettingsEffect api={api} scope={descriptor.ref.scope} action={action} running={false} effectOperationId={operation} initialStatus={status} recovered onRetry={()=>{}} onChanged={()=>{}}/></LocaleProvider>;
  const mounted=render(view(pending));
  expect(await screen.findByText(/temporary status read failure/)).toBeDefined();
  expect(screen.getByRole("button",{name:"取消"})).toBeDefined();
  mounted.rerender(view(completed));
  expect(await screen.findByText("校验已通过")).toBeDefined();
  expect(screen.queryByText(/temporary status read failure/)).toBeNull();
  expect(screen.queryByRole("button",{name:"取消"})).toBeNull();
});

it("retains an unsafe recovery fence across filters and ignores a stale success until an authoritative refresh",async()=>{
  const descriptor=resourceDescriptor("skill.unsafe-filter","skill","Unsafe filter",0);
  const safeDescriptor=resourceDescriptor("skill.safe-filter","skill","Safe filter",0);
  const body={schema_version:1,manifest:{schema_version:2,id:descriptor.ref.id,version:"1.0.0",description:"Original method",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:1,max_retries:0,completion_artifact_kinds:["text"]}},markdown:`---\nname: ${descriptor.ref.id}\ndescription: Original method\n---\nKeep facts.`,files:[],resource_dependencies:[],examples:[{id:"case",input:"A",execution:{kind:"text"},criteria:[{id:"fact",instruction:"Keep A"}]}]};
  let effectCalls=0,mutations=0,resolveStale:(value:unknown)=>void=()=>{};
  const stale=new Promise<unknown>(resolve=>{resolveStale=resolve;});
  const api={settings:vi.fn(async ({action}:{action:import("@onepix/contracts").SettingsResourceAction})=>{
    if(action.kind==="list")return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:descriptor.ref.scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:2,items:[descriptor,safeDescriptor]}}};
    if(action.kind==="pending")return {kind:"settings",value:{kind:"pending",action:null,running:false}};
    if(action.kind==="get")return {kind:"settings",value:{kind:"get",descriptor:action.identity.id===descriptor.ref.id?descriptor:safeDescriptor,body_summary:{subtype:"skill"}}};
    if(action.kind==="read"){const target=action.page.ref.id===descriptor.ref.id?descriptor:safeDescriptor;const targetBody={...body,manifest:{...body.manifest,id:target.ref.id},markdown:body.markdown.replaceAll(descriptor.ref.id,target.ref.id)};return {kind:"settings",value:{kind:"read",page:{format:"json",ref:target.ref,metadata:target,recorded_state:{ref:target.ref,state_revision:target.state_revision,status:target.status},current_state:null,text:JSON.stringify(targetBody),offset:0,total_bytes:new TextEncoder().encode(JSON.stringify(targetBody)).length}}};}
    if(action.kind==="effect_for_resource"){
      if(action.identity.id===safeDescriptor.ref.id)return {kind:"settings",value:{kind:"effect_absent"}};
      effectCalls++;
      if(effectCalls===2)return stale;
      if(effectCalls>=4)return {kind:"settings",value:{kind:"effect_absent"}};
      throw Error("Original settings effect control is missing or differs");
    }
    if(action.kind==="lifecycle"){mutations++;return {kind:"error",code:"revision_conflict"};}
    if(action.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:descriptor.ref.scope,system_inventory_digest:"b".repeat(64),after_revision:action.after_revision,through_revision:action.after_revision,catalog_revision:0,items:[]}}};
    throw Error(`Unexpected ${action.kind}`);
  })} as unknown as OnePixApi["taskResources"];
  const props={api,projects:[{project_id:`project_${"a".repeat(26)}`}],utilityReady:true,onDetailChange:()=>{}} as unknown as import("../../src/renderer/src/features/libraries/ResourceSettingsData.js").ResourceSettingsProps;
  const mounted=renderHook(({query})=>useSettingsResources(props,"skill","global",query,"live"),{initialProps:{query:""}});
  await waitFor(()=>expect(mounted.result.current.recoveryUnsafe).toMatch(/Original settings effect control/));
  act(()=>mounted.result.current.select(resourceIdentityKey(safeDescriptor.ref)));
  await waitFor(()=>expect(mounted.result.current.detail?.descriptor.ref.id).toBe(safeDescriptor.ref.id));
  expect(mounted.result.current.recoveryUnsafe).toBeUndefined();
  const safeValidate={kind:"lifecycle" as const,resource_kind:"skill" as const,action:"validate" as const,id:safeDescriptor.ref.id,expected_revision:0,expected_state_revision:safeDescriptor.state_revision};
  await act(async()=>{await mounted.result.current.mutate(safeDescriptor.ref.scope,safeValidate);});
  expect(mutations).toBe(1);
  act(()=>mounted.result.current.select(resourceIdentityKey(descriptor.ref)));
  await waitFor(()=>expect(effectCalls).toBe(2));
  const validate={kind:"lifecycle" as const,resource_kind:"skill" as const,action:"validate" as const,id:descriptor.ref.id,expected_revision:0,expected_state_revision:descriptor.state_revision};
  expect(await mounted.result.current.mutate(descriptor.ref.scope,validate)).toBe(false);
  expect(mutations).toBe(1);
  mounted.rerender({query:"again"});
  await waitFor(()=>expect(effectCalls).toBe(3));
  await act(async()=>{resolveStale({kind:"settings",value:{kind:"effect_absent"}});await stale;});
  expect(mounted.result.current.recoveryUnsafe).toMatch(/Original settings effect control/);
  expect(await mounted.result.current.mutate(descriptor.ref.scope,validate)).toBe(false);
  expect(mutations).toBe(1);
  act(()=>mounted.result.current.restart());
  await waitFor(()=>expect(effectCalls).toBeGreaterThanOrEqual(4));
  await waitFor(()=>expect(mounted.result.current.recoveryUnsafe).toBeUndefined());
  await act(async()=>{await mounted.result.current.mutate(descriptor.ref.scope,validate);});
  expect(mutations).toBe(2);
});

it.each([false,true])("shows the compact StyleProfile table and reads the selected exact style body (material category %s)", async embedded => {
  const { source } = await import("../../../../packages/resources/test/style-profile-fixture.js");
  const original = resourceDescriptor("style.documentary", "style", "Documentary", 0);
  const descriptor = { ...original, status: { ...original.status, projection: { ref: original.ref, state: "ready" as const, issues: [], manifest_ref: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: `task_${"b".repeat(26)}`, digest: "c".repeat(64) }) } } };
  const body = source().body;
  const video = { schema_version: 1 as const, id: `history_media_${"a".repeat(26)}`, task_id: `task_${"b".repeat(26)}`, digest: "d".repeat(64), media_type: "video/mp4" as const, purpose: "final_playback" as const, size: 24, expires_at: "2026-09-27T01:00:00Z", url: `onepix-media://history_media_${"a".repeat(26)}/${"d".repeat(64)}.mp4` };
  const thumbnail = { ...video, id: `history_media_${"e".repeat(26)}`, digest: "f".repeat(64), media_type: "image/png" as const, purpose: "frame_preview" as const, url: `onepix-media://history_media_${"e".repeat(26)}/${"f".repeat(64)}.png` };
  const settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async ({ action }) => {
    if (action.kind === "list") {const items=[descriptor].filter(row=>!action.origin||row.origin===action.origin);return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: descriptor.ref.scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: items.length, items } } };}
    if (action.kind === "pending") return { kind: "settings", value: { kind: "pending", action: null, running: false } };
    if (action.kind === "get") return { kind: "settings", value: { kind: "get", descriptor, body_summary: { subtype: "style" } } };
    if (action.kind === "effect_for_resource" || action.kind === "effect_status") return { kind: "settings", value: {kind:"effect_status",effect_operation_id:"resource_operation_original_style_effect",resource_kind:"style",phase:"completed",cancelled:false,revision:3,completion_receipt:{schema_version:1,catalog_revision:1,operation_id:"resource_operation_settle_style_preview",action:"rebuild_projection",resource_ref:descriptor.ref,state_revision:3,command_digest:"c".repeat(64),default_bindings:[],committed_at:"2026-09-27T00:00:00Z",result:{saved:true,live:true,validation:"passed",projection:"ready",enabled:true}}} };
    if (action.kind === "read") return { kind: "settings", value: { kind: "read", page: { format: "json", ref: descriptor.ref, metadata: descriptor, recorded_state: { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status }, current_state: null, text: JSON.stringify(body), offset: 0, total_bytes: new TextEncoder().encode(JSON.stringify(body)).length } } };
    if (action.kind === "changes") return { kind: "settings", value: { kind: "changes", page: { schema_version: 1, scope: descriptor.ref.scope, system_inventory_digest: "b".repeat(64), after_revision: 0, through_revision: 0, catalog_revision: 0, items: [] } } };
    if (action.kind === "style_preview_media") return { kind: "settings", value: { kind: "style_preview_media", video, thumbnail } };
    if (action.kind === "clone") return {kind:"settings",value:{kind:"mutation",outcome:{receipt:{schema_version:1,catalog_revision:1,operation_id:"resource_operation_clone_style",action:"clone",resource_ref:{...descriptor.ref,id:action.id},state_revision:0,command_digest:"c".repeat(64),default_bindings:[],committed_at:"2026-09-27T00:00:00Z",result:{saved:true,live:true,validation:"unverified",projection:"pending",enabled:false}},settlement:"not_required"}}};
    throw Error(`Unexpected ${action.kind}`);
  });
  const api = { taskResources: { settings }, renderStyles: { list: () => { throw Error("old style runtime must not be read"); } } } as unknown as OnePixApi;
  const onUseStyle = vi.fn();
  function Host() {
    const [detail, setDetail] = useState<React.ReactNode>();
    const publish = useCallback((value: React.ReactNode | undefined) => setDetail(value), []);
    return <><RenderStyleWorkbench embedded={embedded} {...(embedded?{scopeFilter:"global" as const}:{})} active={false} api={api} projects={[]} onDetailChange={publish} onUseStyle={onUseStyle} useDisabled={false} utilityReady /><aside>{detail}</aside></>;
  }
  render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async value => value }} systemLanguages={["zh-CN"]}><Host /></LocaleProvider>);
  expect(await screen.findByRole("button", { name: /Documentary/ })).toBeDefined();
  expect(await screen.findByDisplayValue("Documentary")).toBeDefined();
  const table=within(screen.getByRole("table",{name:"样式目录"}));
  expect(table.getAllByRole("columnheader").map(header=>header.textContent)).toEqual(["名称","类型","来源","范围","版本","状态","操作"]);
  expect(table.getAllByRole("row")).toHaveLength(2);
  if(embedded){
    const workbench=within(screen.getByTestId("render-style-workbench"));
    expect(workbench.queryByRole("heading",{name:/^样式$/})).toBeNull();
    expect(screen.getByRole("region",{name:/^样式$/})).toBeDefined();
    expect(workbench.queryByRole("combobox",{name:"范围"})).toBeNull();
    expect(workbench.getByRole("searchbox",{name:"搜索样式"}).closest(".management-search")?.querySelector("svg")).toBeTruthy();
    expect(workbench.getByRole("combobox",{name:"样式来源"}).closest("details")).toBeNull();
    expect(workbench.getByRole("combobox",{name:"资源状态"}).closest("details")).toBeNull();
    expect(workbench.getByRole("combobox",{name:"资产类型"})).toBeDefined();
    const actions=within(workbench.getByRole("group",{name:"样式"}));
    expect(actions.getByRole("button",{name:"创建样式"})).toBeDefined();
    expect(actions.getByRole("button",{name:"刷新资源"})).toBeDefined();
  }
  expect(settings.mock.calls.filter(([request]) => request.action.kind === "read")).toHaveLength(1);
  await waitFor(() => expect(screen.getByTestId("style-preview-media").querySelector("video")?.getAttribute("src")).toBe(video.url));
  expect(await screen.findByText("预览已生成")).toBeDefined();
  expect(screen.queryByText(/重新打开后找回/)).toBeNull();
  expect(screen.getByText("预览已生成").closest("[role=alert]")).toBeNull();
  expect(screen.getByRole("checkbox",{name:"简述"})).toBeDefined();
  expect(screen.getByRole("checkbox",{name:"粗剪"})).toBeDefined();
  const originalReceipt=screen.getByText("原操作详情");
  expect(originalReceipt.closest("details")?.open).toBe(false);
  expect(screen.getByTestId("style-preview-media").querySelector("video")?.getAttribute("poster")).toBe(thumbnail.url);
  fireEvent.click(screen.getAllByRole("button", { name: "用于任务" })[0]!);
  expect(onUseStyle).toHaveBeenCalledWith({ ...descriptor.ref, kind: "style" });
  const user=userEvent.setup();
  await user.click(screen.getByRole("button",{name:"创建样式"}));
  const cloneId=await screen.findByLabelText("新的自定义 ID");
  await user.type(cloneId,"style.new-custom");
  expect((cloneId as HTMLInputElement).value).toBe("style.new-custom");
  await user.click(screen.getByRole("button",{name:"克隆为自定义"}));
  await waitFor(()=>expect(settings.mock.calls.find(([request])=>request.action.kind==="clone")?.[0].action).toMatchObject({kind:"clone",id:"style.new-custom",source:descriptor.ref}));
  if(embedded){
    const workbench=within(screen.getByTestId("render-style-workbench"));
    fireEvent.change(workbench.getByRole("combobox",{name:"样式来源"}),{target:{value:"system"}});
    expect(await workbench.findByText("没有匹配的样式")).toBeDefined();
    expect(workbench.queryByRole("button",{name:/Documentary/})).toBeNull();
    fireEvent.change(workbench.getByRole("combobox",{name:"样式来源"}),{target:{value:"all"}});
    expect(await workbench.findByRole("button",{name:/Documentary/})).toBeDefined();
    fireEvent.change(workbench.getByRole("searchbox",{name:"搜索样式"}),{target:{value:"Documentary"}});
    fireEvent.change(workbench.getByRole("combobox",{name:"资源状态"}),{target:{value:"trashed"}});
    fireEvent.change(workbench.getByRole("combobox",{name:"资产类型"}),{target:{value:"layout"}});
    await waitFor(()=>expect(settings.mock.calls.filter(([request])=>request.action.kind==="list").at(-1)?.[0]).toMatchObject({target:{kind:"workspace"},action:{kind:"list",resource_kind:"style",query:"Documentary",lifecycle:"trashed",style_type:"layout"}}));
    await waitFor(()=>expect((workbench.getByRole("button",{name:"刷新资源"}) as HTMLButtonElement).disabled).toBe(false));
    const lists=settings.mock.calls.filter(([request])=>request.action.kind==="list").length;
    fireEvent.click(workbench.getByRole("button",{name:"刷新资源"}));
    await waitFor(()=>expect(settings.mock.calls.filter(([request])=>request.action.kind==="list").length).toBeGreaterThan(lists));
    expect(settings.mock.calls.filter(([request])=>request.action.kind==="list").at(-1)?.[0]).toMatchObject({target:{kind:"workspace"},action:{kind:"list",resource_kind:"style",query:"Documentary",lifecycle:"trashed",style_type:"layout"}});
  }
});
it("includes every asset type by default and preserves row controls as styles are appended",async()=>{
 const scroll=mockSettingsScroll();
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const first=resourceDescriptor("style.first","style","First",0),second={...resourceDescriptor("style.second","style","Second",1),origin:"agent" as const},component={...resourceDescriptor("style.brand","style","Brand",0),style_type:"brand" as const,applicability:{...first.applicability,tags:["recommended"]}};
 const records=[first,second,component],body=source().body;
 const settings=vi.fn<OnePixApi["taskResources"]["settings"]>(async({action})=>{
  if(action.kind==="list"){
   const rows=records.filter(row=>!action.style_type||("style_type" in row?row.style_type:"preset")===action.style_type);
   const offset=action.cursor?.offset??0, items=rows.slice(offset,offset+2);
   const cursor={schema_version:1 as const,scope:first.ref.scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0};
   return {kind:"settings",value:{kind:"list",page:{...cursor,offset,total_count:rows.length,items,...(offset+items.length<rows.length?{next_cursor:{...cursor,offset:offset+items.length}}:{})}}};
  }
  if(action.kind==="pending")return {kind:"settings",value:{kind:"pending",action:null,running:false}};
  if(action.kind==="get")return {kind:"settings",value:{kind:"get",descriptor:records.find(row=>row.ref.id===action.identity.id)!,body_summary:{subtype:"style"}}};
  if(action.kind==="read"){const descriptor=records.find(row=>row.ref.id===action.page.ref.id)!;return {kind:"settings",value:{kind:"read",page:{format:"json",ref:descriptor.ref,metadata:descriptor,recorded_state:{ref:descriptor.ref,state_revision:descriptor.state_revision,status:descriptor.status},current_state:null,text:JSON.stringify(body),offset:0,total_bytes:new TextEncoder().encode(JSON.stringify(body)).length}}};}
  if(action.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:first.ref.scope,system_inventory_digest:"b".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]}}};
  if(action.kind==="effect_for_resource")return {kind:"settings",value:{kind:"effect_absent"}};
  if(action.kind==="style_preview_media")return {kind:"settings",value:{kind:"style_preview_unavailable",state:"missing",issues:[]}};
  throw Error(`Unexpected ${action.kind}`);
 });
 const use=vi.fn(),api={taskResources:{settings}} as unknown as OnePixApi;
 function Host(){const[detail,setDetail]=useState<React.ReactNode>();const publish=useCallback((value:React.ReactNode|undefined)=>setDetail(value),[]);return <><RenderStyleWorkbench embedded scopeFilter="global" api={api} active={false} projects={[]} utilityReady useDisabled={false} onUseStyle={use} onDetailChange={publish}/><aside>{detail}</aside></>;}
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Host/></LocaleProvider>);
 await screen.findByRole("button",{name:"选择First"});
 await act(async()=>scroll.reveal());
 await screen.findByRole("button",{name:"选择Brand"});
 const table=await screen.findByRole("table",{name:"样式目录"}),firstRow=within(table).getByRole("button",{name:"选择First"}).closest("tr")!,secondRow=within(table).getByRole("button",{name:"选择Second"}).closest("tr")!,brandRow=within(table).getByRole("button",{name:"选择Brand"}).closest("tr")!;
 expect(within(table).getAllByRole("row").slice(1)).toEqual([firstRow,secondRow,brandRow]);
 fireEvent.click(within(secondRow).getByRole("cell",{name:"Agent 添加"}));await screen.findByDisplayValue("Second");
 expect(within(secondRow).getByRole("button",{name:"选择Second"}).getAttribute("aria-pressed")).toBe("true");
 fireEvent.keyDown(firstRow,{key:"Enter"});await screen.findByDisplayValue("First");
 fireEvent.keyDown(secondRow,{key:" "});await screen.findByDisplayValue("Second");
 fireEvent.click(within(firstRow).getByRole("button",{name:"用于任务"}));expect(use).toHaveBeenCalledOnce();expect(use).toHaveBeenCalledWith(first.ref);
 expect(within(secondRow).getByRole("button",{name:"选择Second"}).getAttribute("aria-pressed")).toBe("true");
 expect((within(brandRow).getByRole("button",{name:"用于任务"}) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps a Style detail readable but mutation-fenced when original preview recovery is unsafe",async()=>{
  const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
  const descriptor=resourceDescriptor("style.unsafe-preview","style","Unsafe preview",0);
  const body=source().body;
  let mutations=0;
  const settings=vi.fn<OnePixApi["taskResources"]["settings"]>(async({action})=>{
    if(action.kind==="list")return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:descriptor.ref.scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:1,items:[descriptor]}}};
    if(action.kind==="pending")return {kind:"settings",value:{kind:"pending",action:null,running:false}};
    if(action.kind==="get")return {kind:"settings",value:{kind:"get",descriptor,body_summary:{subtype:"style"}}};
    if(action.kind==="read")return {kind:"settings",value:{kind:"read",page:{format:"json",ref:descriptor.ref,metadata:descriptor,recorded_state:{ref:descriptor.ref,state_revision:descriptor.state_revision,status:descriptor.status},current_state:null,text:JSON.stringify(body),offset:0,total_bytes:new TextEncoder().encode(JSON.stringify(body)).length}}};
    if(action.kind==="effect_for_resource")throw Error("Original Style effect control is missing");
    if(action.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:descriptor.ref.scope,system_inventory_digest:"b".repeat(64),after_revision:action.after_revision,through_revision:action.after_revision,catalog_revision:0,items:[]}}};
    mutations++;return {kind:"error",code:"revision_conflict"};
  });
  const api={taskResources:{settings}} as unknown as OnePixApi;
  function Host(){const [detail,setDetail]=useState<React.ReactNode>();const publish=useCallback((value:React.ReactNode|undefined)=>setDetail(value),[]);return <><RenderStyleWorkbench active={false} api={api} projects={[]} onDetailChange={publish} onUseStyle={()=>{}} useDisabled={false} utilityReady/><aside>{detail}</aside></>;}
  render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Host/></LocaleProvider>);
  expect(await screen.findByText(/Original Style effect control is missing/)).toBeDefined();
  expect((await screen.findByRole("button",{name:"保存"}) as HTMLButtonElement).disabled).toBe(true);
  const preview=screen.queryByRole("button",{name:"预览与使用"}) as HTMLButtonElement|null;
  if(preview)expect(preview.disabled).toBe(true);
  fireEvent.submit(document.querySelector("form.typed-resource-editor")!);
  expect(mutations).toBe(0);
  fireEvent.click(screen.getByRole("button",{name:"创建样式"}));
  fireEvent.change(await screen.findByLabelText("新的自定义 ID"),{target:{value:"style.clone-unsafe"}});
  expect((screen.getByRole("button",{name:"克隆为自定义"}) as HTMLButtonElement).disabled).toBe(true);
  expect(mutations).toBe(0);
});

it.each(["same-scope","selected-other-scope"] as const)("refreshes protected readiness from the system digest in %s polling",async variant=>{
 const base={...resourceDescriptor("web-research","skill","Web research",0),origin:"system" as const,system_protected:true};
 const candidate={...base,state_revision:0,status:{...base.status,enabled:false,effective_ref:null,validation:{ref:base.ref,state:"unverified" as const,issues:[]}}};
 const body={schema_version:1,manifest:{schema_version:2,id:base.ref.id,version:"1.0.0",description:"Research",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"researcher",max_turns:1,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: web-research\ndescription: Research\n---\nUse original sources.",files:[],resource_dependencies:[],examples:[{id:"source",input:"Research",execution:{kind:"text"},criteria:[{id:"source",instruction:"Keep source",assessment:"deterministic"}]}]};
 const sourceText=JSON.stringify(body);
 let ready=false;
 const descriptor=()=>ready?{...base,state_revision:1}:candidate;
 const api={settings:vi.fn(async({action,target}:{action:import("@onepix/contracts").SettingsResourceAction;target:import("@onepix/contracts").SettingsResourceRequest["target"]})=>{
  if(action.kind==="list"){
   const scope=target.project_id?{kind:"project" as const,project_id:target.project_id}:base.ref.scope;
   const item=target.project_id?{...resourceDescriptor("project-method","skill","Project method",0),ref:{...base.ref,id:"project-method",scope}}:descriptor();
   return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope,query_digest:"a".repeat(64),system_inventory_digest:(ready?"c":"b").repeat(64),catalog_revision:0,offset:0,total_count:1,items:[item]}}};
  }
  if(action.kind==="get")return {kind:"settings",value:{kind:"get",descriptor:descriptor(),body_summary:{subtype:"skill"}}};
  if(action.kind==="read")return {kind:"settings",value:{kind:"read",page:{format:"json",ref:base.ref,metadata:descriptor(),recorded_state:{ref:base.ref,state_revision:descriptor().state_revision,status:descriptor().status},current_state:null,text:sourceText,offset:0,total_bytes:new TextEncoder().encode(sourceText).length}}};
  if(action.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:base.ref.scope,system_inventory_digest:(ready?"c":"b").repeat(64),after_revision:action.after_revision,through_revision:action.after_revision,catalog_revision:0,items:[]}}};
  if(action.kind==="pending")return {kind:"settings",value:{kind:"pending",action:null,running:false}};
  if(action.kind==="effect_for_resource")return {kind:"settings",value:{kind:"effect_absent"}};
  throw Error(`Unexpected ${action.kind}`);
 })} as unknown as OnePixApi["taskResources"];
 const props={api,projects:[{project_id:`project_${"a".repeat(26)}`}],utilityReady:true,onDetailChange:()=>{}} as unknown as import("../../src/renderer/src/features/libraries/ResourceSettingsData.js").ResourceSettingsProps;
 const mounted=renderHook(({scope})=>useSettingsResources(props,"skill",scope as import("../../src/renderer/src/features/libraries/ResourceSettingsData.js").SettingsScopeFilter,"","live"),{initialProps:{scope:variant==="selected-other-scope"?"all":"global"}});
 await waitFor(()=>expect(mounted.result.current.records).toHaveLength(1));
 act(()=>mounted.result.current.select(resourceIdentityKey(base.ref)));
 await waitFor(()=>expect(mounted.result.current.detail?.descriptor.status.effective_ref).toBeNull());
 if(variant==="selected-other-scope"){
  await waitFor(()=>expect(mounted.result.current.loadMore).toBeDefined());
  act(()=>mounted.result.current.loadMore?.());
  await waitFor(()=>expect(api.settings).toHaveBeenCalledWith(expect.objectContaining({target:{kind:"workspace"},action:expect.objectContaining({kind:"changes"})})));
  await act(async()=>{await Promise.resolve();});
 }
 ready=true;
 await waitFor(()=>expect(mounted.result.current.detail?.descriptor.status.effective_ref).toEqual(base.ref),{timeout:5000});
 expect(mounted.result.current.detail?.descriptor.state_revision).toBe(1);
 if(variant==="same-scope")expect(mounted.result.current.records[0]?.descriptor.status.effective_ref).toEqual(base.ref);
 expect((api.settings as ReturnType<typeof vi.fn>).mock.calls.some(([request])=>request.action.kind==="lifecycle"||request.action.kind==="save_skill")).toBe(false);
});
it.each(["missing","failed"] as const)("builtin UI: ready style remains usable with independent %s preview",async state=>{
 const {TypedResourceEditor}=await import("../../src/renderer/src/features/libraries/TypedResourceEditor.js");
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const base=resourceDescriptor("builtin.style","style","Builtin style",0),descriptor={...base,origin:"system" as const,system_protected:true};
 const settings=vi.fn<OnePixApi["taskResources"]["settings"]>(async({action})=>{
  if(action.kind==="style_preview_media")return {kind:"settings",value:{kind:"style_preview_unavailable",state:"missing",issues:state==="failed"?["preview render failed"]:[]}};
  throw Error(`Unexpected ${action.kind}`);
 });
 const use=vi.fn(),mutate=vi.fn(async()=>true);
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TypedResourceEditor api={{...taskResourceApi(),settings}} projects={[]} kind="style" record={{descriptor,body:source().body}} scope={descriptor.ref.scope} busy={false} mutate={mutate} onSaved={()=>{}} onUseStyle={use}/></LocaleProvider>);
 await waitFor(()=>expect(settings).toHaveBeenCalled());
 expect(settings.mock.calls[0]![0].action).toMatchObject({kind:"style_preview_media",ref:descriptor.ref,sample:{schema_version:1,id:"scene-long-zh",aspect:"9:16"}});
 expect(await screen.findByText("已启用 · 可用")).toBeDefined();
 const button=screen.getByRole("button",{name:"用于任务"}) as HTMLButtonElement;expect(button.disabled).toBe(false);fireEvent.click(button);expect(use).toHaveBeenCalledWith(descriptor.ref);
 expect(mutate).not.toHaveBeenCalled();expect(screen.queryByRole("button",{name:"启用"})).toBeNull();
 expect(screen.getByRole("button",{name:"本地渲染预览"})).toBeDefined();
 if(state==="failed")expect(screen.getByText("preview render failed")).toBeDefined();else expect(screen.getByText("尚未生成样片，可按需生成；不影响样式使用。")).toBeDefined();
 fireEvent.click(screen.getByRole("button",{name:"本地渲染预览"}));
 await waitFor(()=>expect(mutate).toHaveBeenCalledWith(descriptor.ref.scope,{kind:"prepare_style_preview",ref:descriptor.ref,sample:{schema_version:1,id:"scene-long-zh",aspect:"9:16"}}));
});
it("builtin UI: source failures remain explicit and cannot be selected",async()=>{
 const {TypedResourceEditor}=await import("../../src/renderer/src/features/libraries/TypedResourceEditor.js");
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const base=resourceDescriptor("builtin.broken","style","Broken",0),descriptor={...base,origin:"system" as const,system_protected:true,status:{...base.status,effective_ref:null,validation:{ref:base.ref,state:"failed" as const,issues:["Packaged font is missing"]}}};
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TypedResourceEditor api={taskResourceApi()} projects={[]} kind="style" record={{descriptor,body:source().body}} scope={descriptor.ref.scope} busy={false} mutate={vi.fn()} onSaved={()=>{}} onUseStyle={vi.fn()}/></LocaleProvider>);
 expect(await screen.findByText("Packaged font is missing")).toBeDefined();expect(screen.queryByRole("button",{name:"用于任务"})).toBeNull();
});
