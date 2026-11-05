// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
import { mockSettingsScroll } from "./settings-scroll-fixture.js";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("finds documents when the keyword or lifecycle filter has no matching collection row", async () => {
 const f = settingsFixture("knowledge"), original = f.settings.getMockImplementation()!;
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
it("separates collection navigation from documents and retains the selected collection while reading a document", async () => {
 const f = settingsFixture("knowledge"), original = f.settings.getMockImplementation()!;
 const second = resourceDescriptor("knowledge.second", "knowledge", "角色资料", 0);
 const firstDocument = resourceDescriptor("knowledge.first-document", "knowledge", "拍摄规范", 0);
 const secondDocument = resourceDescriptor("knowledge.second-document", "knowledge", "人物设定", 0);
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
   const file = { schema_version: 1, id: `resource_file_${"a".repeat(64)}`, owner: { kind: "knowledge", scope: descriptor.ref.scope, id: descriptor.ref.id }, digest: "a".repeat(64), manifest_digest: "a".repeat(64), media_type: "text/plain", byte_length: 4 };
   const body = { schema_version: 1, subtype: "document", collection: documents.get(descriptor.ref.id), source: { origin: { kind: "url", url: "https://example.org/research" }, snapshot: file, captured_at: descriptor.updated_at, attribution: "", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "text", title: "正文", format: "text", content: file }] };
   return { kind: "settings", value: { kind: "read", page: { format: "json", ref: descriptor.ref, metadata: descriptor, recorded_state: { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status }, current_state: { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status }, text: JSON.stringify(body), offset: 0, total_bytes: new TextEncoder().encode(JSON.stringify(body)).length } } };
  }
  if (action.kind === "read_section") return { kind: "settings", value: { kind: "read_section", page: { text: "正文", offset: 0, total_bytes: 6 } } };
  return original(request);
 });
 renderSettings(KnowledgeWorkbench, f.api);
 const user = userEvent.setup();
 await screen.findByRole("region", { name: "知识集合" });
 const collections = () => screen.getByRole("region", { name: "知识集合" });
 const documentsPane = () => screen.getByRole("region", { name: "集合文档" });
 const all = within(collections()).getByRole("button", { name: "全部文档" });
 expect(all.getAttribute("aria-current")).toBe("true");
 expect(within(documentsPane()).getByRole("button", { name: "选择拍摄规范" })).toBeTruthy();
 expect(within(documentsPane()).getByRole("button", { name: "选择人物设定" })).toBeTruthy();
 const collection = within(collections()).getByRole("button", { name: "选择角色资料" });
 await user.click(collection);
 await screen.findByDisplayValue("角色资料");
 await waitFor(() => expect(within(documentsPane()).queryByRole("button", { name: "选择拍摄规范" })).toBeNull());
 await user.click(within(documentsPane()).getByRole("button", { name: "选择人物设定" }));
 expect(within(collections()).getByRole("button", { name: "选择角色资料" }).getAttribute("aria-current")).toBe("true");
 expect(await screen.findByDisplayValue("正文")).toBeTruthy();
 await user.click(within(collections()).getByRole("button", { name: "全部文档" }));
 expect(await screen.findByRole("button", { name: "选择拍摄规范" })).toBeTruthy();
 expect(within(collections()).queryByRole("button", { name: "选择拍摄规范" })).toBeNull();
});
it("keeps collection and document controls and edits real collection metadata", async () => {
 const f=settingsFixture("knowledge");renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 expect(await screen.findByRole("button",{name:"选择资料集合"})).toBeTruthy();
 expect(screen.getByRole("button",{name:"新建文档"})).toBeTruthy();
 const description=await screen.findByLabelText("说明");await user.clear(description);await user.type(description,"修订后的集合说明");await user.click(screen.getByRole("button",{name:"保存"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"save_collection",description:"修订后的集合说明",expected_revision:0})})));
});
it("refreshes the collection heading after renaming without replacing the selected import reference", async () => {
 const f = settingsFixture("knowledge"), original = f.settings.getMockImplementation()!;
 f.settings.mockImplementation(async request => {
  const result = await original(request);
  if (request.action.kind !== "save_collection") return result;
  const renamed = resourceDescriptor(f.descriptor.ref.id, "knowledge", request.action.fields.name, 1);
  renamed.state_revision = 3;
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
 await screen.findByRole("button", { name: "选择改名后的资料集合" });
 expect(within(screen.getByRole("region", { name: "集合文档" })).getByRole("heading", { name: "改名后的资料集合" })).toBeTruthy();
 await user.click(screen.getByRole("button", { name: "导入源文件" }));
 await waitFor(() => expect(imports).toHaveLength(1));
 expect(imports[0]).toMatchObject({ collection_ref: f.descriptor.ref });
});
it("offers clone instead of editing protected resources and reads history without mutation", async () => {
 const f=settingsFixture("knowledge");f.descriptor.system_protected=true;f.descriptor.allowed_operations=["read","history","clone"];renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 await screen.findByRole("button",{name:"选择资料集合"});expect(screen.queryByRole("button",{name:"保存"})).toBeNull();
 expect(await screen.findByRole("button",{name:"克隆为自定义"})).toBeTruthy();await user.click(screen.getByRole("button",{name:"版本历史"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"history"})})));
 expect(f.settings.mock.calls.some(([input])=>input.action.kind==="restore_version")).toBe(false);
});
it("retains an explicitly selected project collection while appending before import",async()=>{
 const scroll=mockSettingsScroll();
 const f=settingsFixture("knowledge"),original=f.settings.getMockImplementation()!,project_id=`project_${"p".repeat(26)}`;
 f.descriptor.ref.scope={kind:"project",project_id};const second=structuredClone(f.descriptor);second.ref.id="knowledge.second";second.name="其他集合";f.records.push(second);
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="list") {
   if(request.action.knowledge_subtype==="document") return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:{kind:"project",project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]}}};
   const page={schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:request.action.cursor?1:0,total_count:2,items:[request.action.cursor?second:f.descriptor],...(request.action.cursor?{}:{next_cursor:{schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:1}})};
   return {kind:"settings",value:{kind:"list",page}};
  }
  return original(request);
 });
 const imports:unknown[]=[];f.api.importKnowledge=async request=>{imports.push(request);return {kind:"import",descriptor:null};};
 renderSettings(KnowledgeWorkbench,f.api,[{project_id,display_name:"项目甲"}]);const user=userEvent.setup();await user.selectOptions(screen.getByRole("combobox",{name:"范围"}),`project:${project_id}`);
 await user.click(await screen.findByRole("button",{name:"选择资料集合"}));act(()=>scroll.reveal(screen.getByRole("region",{name:"知识集合"})));await screen.findByRole("button",{name:"选择其他集合"});
 await user.click(screen.getByRole("button",{name:"导入源文件"}));await waitFor(()=>expect(imports).toHaveLength(1));expect(imports[0]).toMatchObject({target:{kind:"workspace",project_id},collection_ref:f.descriptor.ref});
});
