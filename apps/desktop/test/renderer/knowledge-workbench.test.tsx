// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceDescriptor, ResourceRevisionRef } from "@onepix/domain";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { knowledgeDocumentRead, renderSettings, settingsFixture } from "./settings-resource-fixture.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
import { mockSettingsScroll } from "./settings-scroll-fixture.js";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("finds documents when the keyword or lifecycle filter has no matching collection row", async () => {
 const f = settingsFixture(), original = f.settings.getMockImplementation()!;
 const document = resourceDescriptor("knowledge.document-only", "knowledge", "孤立命中的文档", 0);
 f.records.push(document);
 f.settings.mockImplementation(async request => {
  const action = request.action;
  if (action.kind !== "list") return original(request);
  const items = action.knowledge_subtype === "document" ? [document] : action.query ? [] : [f.descriptor];
  return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: { kind: "global" }, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: items.length, items } } };
 });
 renderSettings(KnowledgeWorkbench, f.api);
 await screen.findByRole("button", { name: "选择资料集合" });
 fireEvent.change(screen.getByRole("searchbox", { name: "搜索知识" }), { target: { value: "孤立" } });
 await waitFor(() => expect(within(screen.getByRole("region", { name: "知识集合" })).queryByRole("button", { name: "选择资料集合" })).toBeNull());
 expect(await screen.findByRole("button", { name: "选择孤立命中的文档" })).toBeDefined();
 for (const lifecycle of ["trashed", "all"] as const) {
  fireEvent.change(screen.getByRole("combobox", { name: "资源状态" }), { target: { value: lifecycle } });
  await waitFor(() => expect(f.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "document" && request.action.query === "孤立" && request.action.lifecycle === lifecycle)).toBe(true));
  expect(await screen.findByRole("button", { name: "选择孤立命中的文档" })).toBeDefined();
 }
});
function setFixtureReference(descriptor: ResourceDescriptor, changes: Partial<ResourceRevisionRef>) {
 const ref = { ...descriptor.ref, ...changes };
 descriptor.ref = ref;
 descriptor.status.effective_ref = ref;
 descriptor.status.validation.ref = ref;
 descriptor.status.projection.ref = ref;
}
function knowledgeNavigationFixture() {
 const f = settingsFixture(), original = f.settings.getMockImplementation()!;
 const second = resourceDescriptor("knowledge.second", "knowledge", "角色资料", 0);
 const firstDocument = resourceDescriptor("knowledge.first-document", "knowledge", "拍摄规范", 0);
 const secondDocument = resourceDescriptor("knowledge.second-document", "knowledge", "人物设定", 0);
 setFixtureReference(second, { digest: "b".repeat(64) });
 setFixtureReference(firstDocument, { digest: "c".repeat(64) });
 setFixtureReference(secondDocument, { digest: "d".repeat(64) });
 f.records.push(second, firstDocument, secondDocument);
 const documents = new Map([[firstDocument.ref.id, f.descriptor.ref], [secondDocument.ref.id, second.ref]]);
 f.settings.mockImplementation(async request => {
  const action = request.action;
  if (action.kind === "list") {
   const items = f.records.filter(item => action.knowledge_subtype === "document" ? documents.has(item.ref.id) && (!action.knowledge_collection || documents.get(item.ref.id)?.id === action.knowledge_collection.id) : !documents.has(item.ref.id));
   return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: { kind: "global" }, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: items.length, items } } };
  }
  if (action.kind === "get" && documents.has(action.identity.id)) return { kind: "settings", value: { kind: "get", descriptor: f.records.find(item => item.ref.id === action.identity.id)!, body_summary: { subtype: "document", collection: documents.get(action.identity.id)! } } };
  if (action.kind === "read" && documents.has(action.page.ref.id)) {
   const descriptor = f.records.find(item => item.ref.id === action.page.ref.id)!;
   return { kind: "settings", value: knowledgeDocumentRead(descriptor, documents.get(descriptor.ref.id)!) };
  }
  if (action.kind === "read_section") return { kind: "settings", value: { kind: "read_section", page: { text: "正文", offset: 0, total_bytes: 6 } } };
  return original(request);
 });
 return { f, secondDocument };
}
it("opens the first collection and its first document, then preserves explicit collection and document choices", async () => {
 const { f } = knowledgeNavigationFixture();
 renderSettings(KnowledgeWorkbench, f.api);
 const user = userEvent.setup();
 await screen.findByRole("region", { name: "知识集合" });
 const collections = () => screen.getByRole("region", { name: "知识集合" });
 const documentsPane = () => screen.getByRole("region", { name: "集合文档" });
 const firstCollection = await within(collections()).findByRole("button", { name: "选择资料集合" });
 await waitFor(() => expect(firstCollection.getAttribute("aria-current")).toBe("true"));
 expect(within(collections()).queryByRole("button", { name: "全部文档" })).toBeNull();
 const firstDocumentButton = await within(documentsPane()).findByRole("button", { name: "选择拍摄规范" });
 await waitFor(() => expect(firstDocumentButton.getAttribute("aria-current")).toBe("true"));
 expect((await screen.findByDisplayValue("拍摄规范")).closest(".management-input")).toBeTruthy();
 expect(within(documentsPane()).queryByRole("button", { name: "选择人物设定" })).toBeNull();
 const collection = within(collections()).getByRole("button", { name: "选择角色资料" });
 await user.click(collection);
 await screen.findByDisplayValue("角色资料");
 await waitFor(() => expect(within(documentsPane()).queryByRole("button", { name: "选择拍摄规范" })).toBeNull());
 const secondDocumentButton = await within(documentsPane()).findByRole("button", { name: "选择人物设定" });
 expect(secondDocumentButton.getAttribute("aria-current")).toBeNull();
 await user.click(secondDocumentButton);
 expect(within(collections()).getByRole("button", { name: "选择角色资料" }).getAttribute("aria-current")).toBe("true");
 expect(await screen.findByDisplayValue("正文")).toBeTruthy();
 expect(within(collections()).queryByRole("button", { name: "选择拍摄规范" })).toBeNull();
});
it("opens a pinned knowledge document in its own collection", async () => {
 const { f, secondDocument } = knowledgeNavigationFixture();
 renderSettings(props => <KnowledgeWorkbench {...props} initialReference={secondDocument.ref} />, f.api);
 const document = await screen.findByRole("button", { name: "选择人物设定" });
 expect(document.getAttribute("aria-current")).toBe("true");
 expect(screen.getByRole("button", { name: "选择角色资料" }).getAttribute("aria-current")).toBe("true");
 expect(await screen.findByDisplayValue("人物设定")).toBeTruthy();
 expect(screen.queryByRole("button", { name: "选择拍摄规范" })).toBeNull();
});
it("keeps collection and document controls and edits real collection metadata", async () => {
 const f=settingsFixture();renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 expect(await screen.findByRole("button",{name:"选择资料集合"})).toBeTruthy();
 expect(screen.getByRole("button",{name:"新建文档"})).toBeTruthy();
 const description=await screen.findByLabelText("说明");await user.clear(description);await user.type(description,"修订后的集合说明");await user.click(screen.getByRole("button",{name:"保存"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"save_collection",id:"knowledge.first",description:"修订后的集合说明",expected_revision:0})})));
 const save = f.settings.mock.calls.find(([request]) => request.action.kind === "save_collection")![0];
 expect(JSON.stringify(save)).not.toMatch(/evidence|actor|operation_id/);
});
it("keeps collections selectable after a rejected import so the retained source can be retried", async () => {
 const f = settingsFixture();
 const alternate = resourceDescriptor("knowledge.alternate", "knowledge", "备用集合", 0);
 f.records.push(alternate);
 const importKnowledge = vi.fn<typeof f.api.importKnowledge>()
  .mockResolvedValueOnce({ kind: "error", code: "collection_unavailable" })
  .mockResolvedValueOnce({ kind: "import", descriptor: null });
 f.api.importKnowledge = importKnowledge;
 renderSettings(KnowledgeWorkbench, f.api);
 const user = userEvent.setup();
 await user.click(await screen.findByRole("button", { name: "选择资料集合" }));
 await user.click(screen.getByRole("button", { name: "导入源文件" }));
 const retry = await screen.findByRole("button", { name: "重试保留的导入" });
 expect(screen.getByRole("alert").textContent).toContain("导入集合不可用，原文件已保留。");
 await user.click(screen.getByRole("button", { name: "选择备用集合" }));
 await user.click(retry);

 expect(importKnowledge).toHaveBeenNthCalledWith(2, { target: { kind: "workspace" }, collection_ref: alternate.ref });
});
it("requires a collection before importing a source into an empty knowledge library", async () => {
 const f = settingsFixture();
 f.records.length = 0;
 const importKnowledge = vi.spyOn(f.api, "importKnowledge");
 renderSettings(KnowledgeWorkbench, f.api);
 const collections = await screen.findByRole("region", { name: "知识集合" });
 await waitFor(() => expect(within(collections).queryByRole("status")).toBeNull());
 const importButton = screen.getByRole("button", { name: "导入源文件" });
 expect(importButton.hasAttribute("disabled")).toBe(true);
 await userEvent.setup().click(importButton);
 expect(importKnowledge).not.toHaveBeenCalled();
 expect(screen.getByRole("button", { name: "新建知识" }).hasAttribute("disabled")).toBe(false);
});
it("leaves a disabled collection available for management while preventing source import", async () => {
 const f = settingsFixture();
 f.descriptor.status.requested_enabled = false;
 f.descriptor.status.effective_ref = null;
 const importKnowledge = vi.spyOn(f.api, "importKnowledge");
 renderSettings(KnowledgeWorkbench, f.api);
 const user = userEvent.setup();
 await user.click(await screen.findByRole("button", { name: "选择资料集合" }));
 const importButton = screen.getByRole("button", { name: "导入源文件" });
 expect(importButton.hasAttribute("disabled")).toBe(true);
 await user.click(importButton);
 expect(importKnowledge).not.toHaveBeenCalled();
 expect((await screen.findByRole("button", { name: "启用" })).hasAttribute("disabled")).toBe(false);
});
it("retains a knowledge collection draft when a save reports a conflict", async () => {
 const fixture = settingsFixture();
 fixture.setFailure();
 renderSettings(KnowledgeWorkbench, fixture.api);
 const user = userEvent.setup();
 const description = await screen.findByLabelText("说明") as HTMLTextAreaElement;
 await user.clear(description);
 await user.type(description, "保留这份草稿");
 await user.click(screen.getByRole("button", { name: "保存" }));
 await screen.findByText("资源已有更新版本，请比较后再保存保留的草稿。");
 expect(description.value).toBe("保留这份草稿");
});
it("clears the displayed creation default with its exact binding revision", async () => {
 const fixture = settingsFixture();
 const settings = fixture.settings.getMockImplementation()!;
 const binding = {
  schema_version: 1 as const,
  scope: { kind: "global" as const },
  kind: "knowledge" as const,
  purpose: "creation",
  revision: 7,
  target: fixture.descriptor.ref,
  updated_at: "2026-09-12T00:00:00Z",
 };
 fixture.descriptor.default_bindings = [binding];
 fixture.descriptor.status.effective_ref = null;
 fixture.settings.mockImplementation(async request => request.action.kind === "get_default"
  ? { kind: "settings", value: { kind: "get_default", binding } }
  : settings(request));
 renderSettings(KnowledgeWorkbench, fixture.api);
 const clear = await screen.findByRole("button", { name: "清除创作默认" });
 expect(screen.queryByRole("button", { name: "设为创作默认" })).toBeNull();
 await userEvent.setup().click(clear);
 await waitFor(() => expect(fixture.settings).toHaveBeenCalledWith(expect.objectContaining({
  action: { kind: "set_default", resource_kind: "knowledge", expected_revision: 7, target: null },
 })));
});
it("keeps a renamed collection selected and imports to its current effective revision", async () => {
 const f = settingsFixture(), original = f.settings.getMockImplementation()!;
 const renamed = resourceDescriptor(f.descriptor.ref.id, "knowledge", "改名后的资料集合", 1);
 renamed.state_revision = 3;
 f.settings.mockImplementation(async request => {
  const result = await original(request);
  if (request.action.kind !== "save_collection") return result;
  f.records[0] = renamed;
  if (result.kind !== "settings" || result.value.kind !== "mutation") throw Error("Expected mutation fixture");
  return { ...result, value: { ...result.value, outcome: { ...result.value.outcome, receipt: { ...result.value.outcome.receipt, resource_ref: renamed.ref, state_revision: renamed.state_revision } } } };
 });
 const imports: unknown[] = [];
 f.api.importKnowledge = async request => { imports.push(request); return { kind: "import", descriptor: null }; };
 renderSettings(KnowledgeWorkbench, f.api);
 const user = userEvent.setup();
 await user.click(await screen.findByRole("button", { name: "选择资料集合" }));
 const name = await screen.findByLabelText("名称");
 await user.clear(name);
 await user.type(name, "改名后的资料集合");
 await user.click(screen.getByRole("button", { name: "保存" }));
 const updatedCollection = await screen.findByRole("button", { name: "选择改名后的资料集合" });
 expect(updatedCollection.getAttribute("aria-current")).toBe("true");
 expect(within(screen.getByRole("region", { name: "集合文档" })).getByRole("heading", { name: "改名后的资料集合" })).toBeTruthy();
 await user.click(screen.getByRole("button", { name: "导入源文件" }));
 await waitFor(() => expect(imports).toHaveLength(1));
 expect(imports[0]).toMatchObject({ collection_ref: renamed.ref });
});
it("offers clone instead of editing protected resources and reads history without mutation", async () => {
 const f=settingsFixture();f.descriptor.system_protected=true;f.descriptor.allowed_operations=["read","history","clone"];renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 await screen.findByRole("button",{name:"选择资料集合"});expect(screen.queryByRole("button",{name:"保存"})).toBeNull();
 const importButton = screen.getByRole("button", { name: "导入源文件" });
 expect(importButton.hasAttribute("disabled")).toBe(true);
 expect(importButton.getAttribute("title")).toContain("已启用的自定义集合");
 expect(await screen.findByRole("button",{name:"克隆为自定义"})).toBeTruthy();await user.click(screen.getByRole("button",{name:"版本历史"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"history"})})));
 expect(f.settings.mock.calls.some(([input])=>input.action.kind==="restore_version")).toBe(false);
});
it("selects the first collection in a project scope and retains it while paging before import",async()=>{
 const scroll=mockSettingsScroll();
 const f=settingsFixture(),original=f.settings.getMockImplementation()!,project_id=`project_${"p".repeat(26)}`;
 setFixtureReference(f.descriptor, { scope: { kind: "project", project_id } });
 const second=structuredClone(f.descriptor);setFixtureReference(second, { id: "knowledge.second", digest: "b".repeat(64) });second.name="其他集合";f.records.push(second);
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="list") {
   if(!request.target.project_id) return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]}}};
   if(request.action.knowledge_subtype==="document") return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:{kind:"project",project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]}}};
   const page={schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:request.action.cursor?1:0,total_count:2,items:[request.action.cursor?second:f.descriptor],...(request.action.cursor?{}:{next_cursor:{schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:1}})};
   return {kind:"settings",value:{kind:"list",page}};
  }
  return original(request);
 });
 const imports:unknown[]=[];f.api.importKnowledge=async request=>{imports.push(request);return {kind:"import",descriptor:null};};
 renderSettings(KnowledgeWorkbench,f.api,[{project_id,display_name:"项目甲"}]);const user=userEvent.setup();await user.selectOptions(screen.getByRole("combobox",{name:"范围"}),`project:${project_id}`);
 const collection=await screen.findByRole("button",{name:"选择资料集合"});
 await waitFor(()=>expect(collection.getAttribute("aria-current")).toBe("true"));
 act(()=>scroll.reveal(screen.getByRole("region",{name:"知识集合"})));await screen.findByRole("button",{name:"选择其他集合"});
 expect(collection.getAttribute("aria-current")).toBe("true");
 await user.click(screen.getByRole("button",{name:"导入源文件"}));await waitFor(()=>expect(imports).toHaveLength(1));expect(imports[0]).toMatchObject({target:{kind:"workspace",project_id},collection_ref:f.descriptor.ref});
});
