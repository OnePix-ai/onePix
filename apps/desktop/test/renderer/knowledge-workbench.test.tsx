// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";
afterEach(cleanup);
it("keeps collection and document controls and edits real collection metadata", async () => {
 const f=settingsFixture("knowledge");renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 expect(await screen.findByRole("button",{name:"选择资料集合"})).toBeTruthy();
 expect(screen.getByRole("button",{name:"新建文档"})).toBeTruthy();
 const description=await screen.findByLabelText("说明");await user.clear(description);await user.type(description,"修订后的集合说明");await user.click(screen.getByRole("button",{name:"保存"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"save_collection",description:"修订后的集合说明",expected_revision:0})})));
});
it("offers clone instead of editing protected resources and reads history without mutation", async () => {
 const f=settingsFixture("knowledge");f.descriptor.system_protected=true;f.descriptor.allowed_operations=["read","history","clone"];renderSettings(KnowledgeWorkbench,f.api);const user=userEvent.setup();
 await screen.findByRole("button",{name:"选择资料集合"});expect(screen.queryByRole("button",{name:"保存"})).toBeNull();
 expect(await screen.findByRole("button",{name:"克隆为自定义"})).toBeTruthy();await user.click(screen.getByRole("button",{name:"版本历史"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"history"})})));
 expect(f.settings.mock.calls.some(([input])=>input.action.kind==="restore_version")).toBe(false);
});
it("retains an explicitly selected project collection across pages when importing",async()=>{
 const f=settingsFixture("knowledge"),original=f.settings.getMockImplementation()!,project_id=`project_${"p".repeat(26)}`;
 f.descriptor.ref.scope={kind:"project",project_id};const second=structuredClone(f.descriptor);second.ref.id="knowledge.second";second.name="其他集合";f.records.push(second);
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="list") {
   const page={schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:request.action.cursor?1:0,total_count:2,items:[request.action.cursor?second:f.descriptor],...(request.action.cursor?{}:{next_cursor:{schema_version:1 as const,scope:{kind:"project" as const,project_id},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:1}})};
   return {kind:"settings",value:{kind:"list",page}};
  }
  return original(request);
 });
 const imports:unknown[]=[];f.api.importKnowledge=async request=>{imports.push(request);return {kind:"import",descriptor:null};};
 renderSettings(KnowledgeWorkbench,f.api,[{project_id,display_name:"项目甲"}]);const user=userEvent.setup();await user.selectOptions(screen.getByRole("combobox",{name:"范围"}),`project:${project_id}`);
 await user.click(await screen.findByRole("button",{name:"选择资料集合"}));await user.click(screen.getByRole("button",{name:"下一页资源"}));await screen.findByRole("button",{name:"选择其他集合"});
 await user.click(screen.getByRole("button",{name:"导入源文件"}));await waitFor(()=>expect(imports).toHaveLength(1));expect(imports[0]).toMatchObject({target:{kind:"workspace",project_id},collection_ref:f.descriptor.ref});
});
