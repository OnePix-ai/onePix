// @vitest-environment happy-dom

import type {ResourceRevisionRef} from "@onepix/domain";
import {resourceDescriptor,taskResourceApi} from "../task-resource-fixtures.js";
import type {TaskResourceResult} from "@onepix/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { AgentSkillPicker } from
  "../../src/renderer/src/features/tasks/AgentSkillPicker.js";
import { AgentComposerAttachments } from "../../src/renderer/src/features/tasks/AgentComposerAttachments.js";
import {TaskSourceControls} from "../../src/renderer/src/features/tasks/TaskSourceControls.js";
import { removeTaskSourceAttachments, useTaskSourceAttachments } from "../../src/renderer/src/features/tasks/task-source-attachments.js";
import { sourceIdentity } from "../../src/renderer/src/features/tasks/task-source-composition.js";
import { LocaleProvider } from
  "../../src/renderer/src/localization/LocaleProvider.js";

const DESCRIPTORS=[resourceDescriptor(),resourceDescriptor("shot-rhythm","skill","Shot rhythm",3)];
const ACTIVE_SKILLS:Extract<TaskResourceResult,{kind:"list"}>={kind:"list",page:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:2,items:DESCRIPTORS}};

afterEach(cleanup);

it("resolves selections for the attachment tray without rendering duplicate toolbar chips", async () => {
 const attachment = resourceDescriptor("imported", "knowledge", "Imported brief");
 const knowledge = resourceDescriptor("manual", "knowledge", "Knowledge notes");
 const missing = resourceDescriptor("missing", "skill", "Missing skill");
 const api = taskResourceApi([attachment, knowledge]);
 const { taskSourceSelectionsSchema } = await import("@onepix/domain");
 const selected = taskSourceSelectionsSchema.parse({
  knowledge: [attachment.ref, knowledge.ref], skills: [missing.ref], context_attachments: [attachment.ref],
 });
 function Host() {
  const { items, onResourceLabels } = useTaskSourceAttachments(selected);
  return <>
   <TaskSourceControls api={api} target={{kind:"workspace"}} selected={selected} onChange={()=>{}} onValidityChange={()=>{}} onResourceLabels={onResourceLabels}/>
   <AgentComposerAttachments items={items} onRemove={()=>{}}/>
  </>;
 }
 render(<Host/>);
 const tray = within(screen.getByRole("group", {name:"Added context"}));
 expect((await tray.findByText("Imported brief")).closest("[data-kind]")?.getAttribute("data-kind")).toBe("context");
 expect(tray.getByText("Knowledge notes").closest("[data-kind]")?.getAttribute("data-kind")).toBe("knowledge");
 expect(await tray.findByText("missing · Unavailable")).toBeDefined();
 expect(screen.getByRole("button", {name:"Add context"})).toBeDefined();
 expect(screen.getAllByRole("button", {name:"Remove Imported brief"})).toHaveLength(1);
});

it("removes a context attachment from both selections and preserves unrelated sources", async () => {
 const attachment = resourceDescriptor("imported", "knowledge", "Imported brief");
 const knowledge = resourceDescriptor("manual", "knowledge", "Knowledge notes");
 const skill = resourceDescriptor("editing", "skill", "Editing skill");
 const style = resourceDescriptor("preset", "style", "Visual preset");
 const { taskSourceSelectionsSchema } = await import("@onepix/domain");
 const selected = taskSourceSelectionsSchema.parse({
  knowledge: [attachment.ref, knowledge.ref], skills: [skill.ref], context_attachments: [attachment.ref],
  style: { schema_version: 1, preset: style.ref },
 });
 expect(removeTaskSourceAttachments(selected, [sourceIdentity(attachment.ref), sourceIdentity(style.ref)])).toEqual({
  knowledge: [knowledge.ref], skills: [skill.ref], context_attachments: [], style: { schema_version: 1, preset: null },
 });
 expect(removeTaskSourceAttachments(selected, [sourceIdentity(knowledge.ref)]).context_attachments).toEqual([attachment.ref]);
});

it("locks attachment removal while an external import is pending", async () => {
 const record = resourceDescriptor("outline", "knowledge", "Outline");
 const { taskSourceSelectionsSchema } = await import("@onepix/domain");
 const selected = taskSourceSelectionsSchema.parse({knowledge:[record.ref],skills:[]});
 const api = taskResourceApi([record]);
 let finishImport!: () => void;
 api.importKnowledge = () => new Promise(resolve => {
  finishImport = () => resolve({kind:"import",descriptor:null});
 });
 function Host() {
  const [importing, setImporting] = useState(false);
  const { items, onResourceLabels } = useTaskSourceAttachments(selected);
  return <>
   <TaskSourceControls api={api} target={{kind:"workspace"}} selected={selected} onChange={()=>{}} onValidityChange={()=>{}} onResourceLabels={onResourceLabels} onImportingChange={setImporting}/>
   <AgentComposerAttachments disabled={importing} items={items} onRemove={()=>{}}/>
  </>;
 }
 render(<Host/>);
 const remove = await screen.findByRole("button", {name:"Remove Outline"});
 await userEvent.click(screen.getByRole("button", {name:"Add context"}));
 try {
  await waitFor(() => expect(remove).toHaveProperty("disabled", true));
 } finally {
  finishImport();
 }
 await waitFor(() => expect(remove).toHaveProperty("disabled", false));
});

it("keeps the imported attachment label while its catalog reloads", async () => {
 const existing = resourceDescriptor("outline", "knowledge", "Outline");
 const imported = resourceDescriptor("incoming", "knowledge", "Imported brief");
 const { taskSourceSelectionsSchema } = await import("@onepix/domain");
 const initial = taskSourceSelectionsSchema.parse({knowledge:[existing.ref],skills:[]});
 const records = [existing];
 const api = taskResourceApi(records);
 let completeReload!: () => void;
 const reload = new Promise<void>(resolve => { completeReload = resolve; });
 const list = api.list;
 let knowledgeLoads = 0;
 api.list = async request => {
  if (request.kind === "knowledge" && ++knowledgeLoads > 1) await reload;
  return list(request);
 };
 api.importKnowledge = async () => {
  records.push(imported);
  return {kind:"import",descriptor:imported};
 };
 function Host() {
  const [selected, setSelected] = useState(initial);
  const { items, onResourceLabels } = useTaskSourceAttachments(selected);
  return <>
   <TaskSourceControls api={api} target={{kind:"workspace"}} selected={selected} onChange={setSelected} onValidityChange={()=>{}} onResourceLabels={onResourceLabels}/>
   <AgentComposerAttachments items={items} onRemove={()=>{}}/>
  </>;
 }
 render(<Host/>);
 const tray = within(screen.getByRole("group", {name:"Added context"}));
 await tray.findByText("Outline");
 try {
  await userEvent.click(screen.getByRole("button", {name:"Add context"}));
  await waitFor(() => expect(knowledgeLoads).toBe(2));
  expect(tray.getByText("Imported brief", {exact:true})).toBeDefined();
 } finally {
  completeReload();
 }
});

it("disables external import at the knowledge attachment cap while allowing directory context",async()=>{
 const records=Array.from({length:32},(_,index)=>resourceDescriptor(`knowledge-${index}`,"knowledge",`Knowledge ${index}`)),api=taskResourceApi(records);
 api.importKnowledge=vi.fn(api.importKnowledge);
 const {taskSourceSelectionsSchema}=await import("@onepix/domain"),selected=taskSourceSelectionsSchema.parse({knowledge:records.map(record=>record.ref),skills:[]});
 const reference={schema_version:1 as const,id:`agent_file_${"c".repeat(32)}`,digest:"c".repeat(64),display_name:"Sources",kind:"directory" as const,scope:{kind:"global" as const}},onAdd=vi.fn();
 const node={schema_version:1 as const,node_id:`project_node_${"c".repeat(26)}`,relative_path:"Sources",label:"Sources",kind:"directory" as const,expandable:true};
 const project={captureFileForCreation:vi.fn(async()=>reference),listFiles:vi.fn(async(_scope,parent)=>({schema_version:1,scope:{kind:"global"},scope_revision:0,cursor:null,items:parent?[]:[node]}))} as unknown as OnePixApi["project"];
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async settings=>settings}} systemLanguages={["en-US"]}><TaskSourceControls api={api} target={{kind:"workspace"}} selected={selected} onChange={()=>{}} onValidityChange={()=>{}} onResourceLabels={()=>{}} fileContext={{api:project,scope:{kind:"global"},references:[],onAdd}}/></LocaleProvider>);
 const trigger=screen.getByRole("button",{name:"Add context"});expect(trigger).toHaveProperty("disabled",false);await userEvent.click(trigger);
 const picker=screen.getByRole("dialog",{name:"Files and directories"});
 expect(within(picker).getByRole("button",{name:"Import external file"})).toHaveProperty("disabled",true);
 await userEvent.click(await within(picker).findByRole("button",{name:"Sources"}));await userEvent.click(within(picker).getByRole("button",{name:"Reference in current task"}));
 await waitFor(()=>expect(onAdd).toHaveBeenCalledWith(reference));expect(api.importKnowledge).not.toHaveBeenCalled();
});

it("uses the chosen preset unchanged and replaces an existing choice without component overrides",async()=>{
 const first={...resourceDescriptor("preset","style","Preset"),style_type:"preset" as const};
 const second={...resourceDescriptor("second","style","Second preset",3),style_type:"preset" as const};
 const art={...resourceDescriptor("art","style","Ink study"),style_type:"art" as const};
 const changed=vi.fn(),user=userEvent.setup(),api=taskResourceApi([first,second,art]);
 function Host(){
  const [selected,setSelected]=useState({knowledge:[],skills:[],style:{schema_version:1,preset:{...first.ref,kind:"style"},components:{art:{...art.ref,kind:"style"}}}} as import("@onepix/domain").TaskSourceSelections);
  return <TaskSourceControls api={api} target={{kind:"workspace"}} selected={selected} onChange={next=>{changed(next);setSelected(next);}} onValidityChange={()=>{}} onResourceLabels={()=>{}}/>;
 }
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async value=>value}} systemLanguages={["en-US"]}><Host/></LocaleProvider>);
 await user.click(await screen.findByRole("button",{name:"Render styles"}));
 const dialog=await screen.findByRole("dialog",{name:"Style picker"});
 expect(within(dialog).queryByText("Advanced components")).toBeNull();
 expect(within(dialog).queryByRole("combobox")).toBeNull();
 await user.click(await within(dialog).findByRole("checkbox",{name:/Second preset/}));
 expect(changed).toHaveBeenLastCalledWith({knowledge:[],skills:[],style:{schema_version:1,preset:{...second.ref,kind:"style"}}});
 expect(await within(dialog).findByRole("checkbox",{name:/Second preset/})).toHaveProperty("checked",true);
 expect(within(dialog).getByRole("checkbox",{name:/^Preset/})).toHaveProperty("checked",false);
});

function renderPicker(
  list: OnePixApi["taskResources"]["list"],
  initial: readonly ResourceRevisionRef[] = [],
  systemLanguages: readonly string[] = ["en-US"],
  resolve?: OnePixApi["taskResources"]["resolve"],
  kind: "knowledge" | "skill" | "style" = "skill",
) {
  const validity: boolean[] = [];
  const api={...taskResourceApi(DESCRIPTORS),list,...(resolve?{resolve}:{})};
  function Host(): React.JSX.Element {
    const [selected, setSelected] = useState(initial);
    return (
      <AgentSkillPicker
        kind={kind}
        resourceApi={api}
        target={{kind:"workspace"}}
        onChange={setSelected}
        onValidityChange={(valid) => validity.push(valid)}
        selected={selected}
      />
    );
  }
  return {
    validity,
    ...render(
      <LocaleProvider
        settings={{
          get: async () => ({
            ui_language: systemLanguages[0] === "zh-CN" ? "zh-CN" : "en-US",
          }),
          update: async (settings) => settings,
        }}
        systemLanguages={systemLanguages}
      >
        <Host />
      </LocaleProvider>,
    ),
  };
}

describe("AgentSkillPicker", () => {
  it.each([
    ["en-US", "knowledge", "Add knowledge", "Knowledge picker", "No active knowledge available"],
    ["zh-CN", "knowledge", "添加知识", "知识选择", "没有可用的已启用知识"],
    ["en-US", "style", "Render styles", "Style picker", "No active styles available"],
    ["zh-CN", "style", "渲染样式", "样式选择", "没有可用的已启用样式"],
  ] as const)("uses %s %s copy and the matching resource catalog", async (language, kind, trigger, heading, empty) => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ({
      ...ACTIVE_SKILLS, page: {...ACTIVE_SKILLS.page, items: [], total_count: 0},
    }));
    const user = userEvent.setup();
    renderPicker(list, [], [language], undefined, kind);
    await user.click(await screen.findByRole("button", {name: trigger}));
    const dialog = await screen.findByRole("dialog", {name: heading});
    expect(await within(dialog).findByText(empty)).toBeDefined();
    expect(dialog.textContent).not.toMatch(/skill|技能/iu);
    expect(list).toHaveBeenCalledWith({target: {kind: "workspace"}, kind});
  });

  it("loads one active skill page in a top-level interaction shield and preserves exact multi-selection", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { container } = renderPicker(list);

    expect(list).not.toHaveBeenCalled();
    const toggle = screen.getByRole("button", { name: "Add skill" });
    expect(toggle.getAttribute("aria-haspopup")).toBe("dialog");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(list).toHaveBeenCalledWith({
      kind: "skill",
      target:{kind:"workspace"},
    }));
    const picker = await screen.findByRole("dialog", { name: "Skill picker" });
    const shield = picker.closest(".agent-skill-picker__backdrop");
    expect(shield?.parentElement).toBe(document.body);
    expect(picker.closest(".agent-skill-picker")).toBeNull();
    await user.click(within(picker).getByRole("checkbox", { name: /Shot rhythm/ }));
    await user.click(within(picker).getByRole("checkbox", { name: /Brand tone/ }));

    expect([...container.querySelectorAll(".agent-skill-tag")].map((tag) => tag.textContent))
      .toEqual(["Shot rhythm", "Brand tone"]);
    await user.click(toggle);
    expect(screen.queryByRole("dialog", { name: "Skill picker" })).toBeNull();
    await user.click(toggle);
    expect(await screen.findByRole("checkbox", { name: /Shot rhythm/ }))
      .toHaveProperty("checked", true);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("dismisses with Escape, close, and interaction-shield pointer input", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    renderPicker(list);
    const trigger = screen.getByRole("button", { name: "Add skill" });

    await user.click(trigger);
    await screen.findByRole("dialog", { name: "Skill picker" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Skill picker" })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Skill picker" })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    fireEvent.pointerDown(document.querySelector(".agent-skill-picker__backdrop")!);
    expect(screen.queryByRole("dialog", { name: "Skill picker" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("uses language-pure Chinese copy", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { container } = renderPicker(list, [], ["zh-CN"]);

    const trigger = await screen.findByRole("button", { name: "添加技能" });
    await user.click(trigger);
    const picker = await screen.findByRole("dialog", { name: "技能选择" });
    expect(picker.textContent).not.toMatch(/Skill/iu);
    expect(container.querySelector(".agent-skill-picker")?.textContent)
      .not.toMatch(/Skill/iu);
  });

  it("shows a safe localized failure and retries without exposing exception text", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>()
      .mockRejectedValueOnce(new Error("Authorization: Bearer private-token"))
      .mockResolvedValueOnce(ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { container } = renderPicker(list);

    await user.click(screen.getByRole("button", { name: "Add skill" }));
    expect((await screen.findByRole("alert")).textContent)
      .toBe("Skill library could not be loaded");
    expect(container.textContent).not.toContain("private-token");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("checkbox", { name: /Brand tone/ })).toBeDefined();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps an unavailable recovered reference removable and invalid until removed", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { validity } = renderPicker(list, [resourceDescriptor("retired-skill","skill","Retired",3).ref]);

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("retired-skill · Unavailable"))
      .toBeDefined();
    await waitFor(() => expect(validity.at(-1)).toBe(false));
    await user.click(screen.getByRole("button", { name: "Remove retired-skill" }));
    await waitFor(() => expect(validity.at(-1)).toBe(true));
  });

  it("shows the localized empty state for an empty active Skill library", async () => {
    const list = vi.fn<OnePixApi["taskResources"]["list"]>(async () => ({
      ...ACTIVE_SKILLS,page:{...ACTIVE_SKILLS.page,items:[],total_count:0},
    }));
    const user = userEvent.setup();
    renderPicker(list);

    await user.click(screen.getByRole("button", { name: "Add skill" }));
    expect(await screen.findByText("No active skills available")).toBeDefined();
  });

  it("rejects stale responses after API and scope changes without replacing an exact selection",async()=>{
    type ListResult = Awaited<ReturnType<OnePixApi["taskResources"]["list"]>>;
    let complete!:(value:ListResult)=>void;
    const pending=new Promise<ListResult>(resolve=>{complete=resolve;});
    const first={...taskResourceApi(),list:async()=>pending};
    const changed=vi.fn();
    const {rerender}=render(<AgentSkillPicker resourceApi={first} target={{kind:"workspace"}} selected={[DESCRIPTORS[0]!.ref]} onChange={changed}/>);
    await waitFor(()=>expect(screen.getByText(/brand-tone/)).toBeDefined());
    const next=taskResourceApi([]);
    rerender(<AgentSkillPicker resourceApi={next} target={{kind:"workspace",project_id:`project_${"a".repeat(26)}`}} selected={[DESCRIPTORS[0]!.ref]} onChange={changed}/>);
    complete(ACTIVE_SKILLS);
    await screen.findByText(/Unavailable/);
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByText("Brand tone")).toBeNull();
  });
});

it("marks a listed selected revision unavailable when its deferred exact resolution fails", async () => {
  let reject!: (error: Error) => void;
  type ResolveResult = Awaited<ReturnType<OnePixApi["taskResources"]["resolve"]>>;
  const resolve = vi.fn(() => new Promise<ResolveResult>((_, fail) => { reject = fail; }));
  const view = renderPicker(async () => ACTIVE_SKILLS, [DESCRIPTORS[0]!.ref], ["en-US"], resolve);
  await waitFor(() => expect(resolve).toHaveBeenCalled());
  reject(Error("Selected revision disabled"));
  await waitFor(() => expect(view.validity.at(-1)).toBe(false));
  expect(await screen.findByText(/unavailable/i)).toBeTruthy();
  await waitFor(() => expect(view.validity.at(-1)).toBe(false));
  expect(screen.getByRole("button", {name: /remove/i})).toBeTruthy();
});
it.each(["knowledge","skill","style"] as const)("builtin UI: ready %s uses exact source before any preview or trial",async kind=>{
 const base=resourceDescriptor(`builtin.${kind}`,kind,`Builtin ${kind}`,0),ready={...base,origin:"system" as const,system_protected:true};
 const broken={...ready,ref:{...ready.ref,id:`broken.${kind}`},name:"Broken",status:{...ready.status,effective_ref:null,validation:{...ready.status.validation,state:"failed" as const,issues:["Source mismatch"]}}};
 const api=taskResourceApi([ready,broken]),changed=vi.fn();
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async value=>value}} systemLanguages={["en-US"]}><AgentSkillPicker resourceApi={api} target={{kind:"workspace"}} kind={kind} selected={[]} onChange={changed}/></LocaleProvider>);
 fireEvent.click(await screen.findByRole("button",{name:kind==="knowledge"?"Add knowledge":kind==="skill"?"Add skill":"Render styles"}));
 const choice=await screen.findByRole("checkbox",{name:new RegExp(`Builtin ${kind}`)});
 expect((choice as HTMLInputElement).disabled).toBe(false);expect(screen.queryByRole("checkbox",{name:/Broken/})).toBeNull();
 fireEvent.click(choice);expect(changed).toHaveBeenCalledWith([ready.ref]);
});

it.each(["knowledge","skill","style"] as const)("hides revision numbers in %s choices and tags while preserving exact selected references",async kind=>{
 const record=resourceDescriptor("selected-resource",kind,"Reusable resource",7),api=taskResourceApi([record]),changed=vi.fn();
 render(<AgentSkillPicker kind={kind} resourceApi={api} target={{kind:"workspace"}} selected={[record.ref]} onChange={changed}/>);
 await screen.findByText("Reusable resource");
 expect(document.querySelector(".agent-skill-tag")?.textContent).toBe("Reusable resource");
 fireEvent.click(screen.getByRole("button",{name:kind==="knowledge"?"Add knowledge":kind==="skill"?"Add skill":"Render styles"}));
 const dialog=await screen.findByRole("dialog");
 const checkbox=await within(dialog).findByRole("checkbox",{name:"Reusable resource"});
 expect(within(dialog).queryByText("7")).toBeNull();
 fireEvent.click(checkbox);expect(changed).toHaveBeenCalledWith([]);
});
