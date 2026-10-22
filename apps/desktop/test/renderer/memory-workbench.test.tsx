// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { MemoryWorkbench } from "../../src/renderer/src/features/libraries/MemoryWorkbench.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";
afterEach(cleanup);
it("keeps the existing workbench and saves a human draft through actual typed settings intents", async () => {
 const f=settingsFixture("memory");renderSettings(MemoryWorkbench,f.api);const user=userEvent.setup();
 expect(await screen.findByRole("button",{name:"选择语言偏好"})).toBeTruthy();
 expect(screen.getByTestId("library-workbench")).toBeTruthy();
 const content=await screen.findByLabelText("内容");await user.clear(content);await user.type(content,"以后请保持简洁");
 await user.click(screen.getByRole("button",{name:"保存记忆"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"save_memory",id:"memory.first",expected_revision:0,content:"以后请保持简洁"})})));
 const save=f.settings.mock.calls.find(([input])=>input.action.kind==="save_memory")![0];expect(JSON.stringify(save)).not.toMatch(/evidence|actor|operation_id/);
});
it("preserves conflict drafts and leaves inferred evidence visible", async () => {
 const f=settingsFixture("memory");f.setFailure();renderSettings(MemoryWorkbench,f.api);const user=userEvent.setup();
 const content=await screen.findByLabelText("内容");await user.clear(content);await user.type(content,"保留这份草稿");await user.click(screen.getByRole("button",{name:"保存记忆"}));
 await screen.findByText("资源已有更新版本，请比较后再保存保留的草稿。");expect(screen.getByText(/revision_conflict/).closest("details")).not.toBeNull();expect((content as HTMLTextAreaElement).value).toBe("保留这份草稿");expect(screen.getByText(/推断偏好 · 推断依据/)).toBeTruthy();
});
it("does not disguise clearing a default as setting an unavailable candidate",async()=>{
 const f=settingsFixture("memory");f.descriptor.status.effective_ref=null;renderSettings(MemoryWorkbench,f.api);
 await screen.findByLabelText("内容");expect(screen.queryByRole("button",{name:"设为创作默认"})).toBeNull();
});
it("clears a default only through its explicitly named action with binding CAS",async()=>{
 const f=settingsFixture("memory"), original=f.settings.getMockImplementation()!;
 const binding={schema_version:1 as const,scope:{kind:"global" as const},kind:"memory" as const,purpose:"creation",revision:7,target:f.descriptor.ref,updated_at:"2026-09-12T00:00:00Z"};f.descriptor.default_bindings=[binding];
 f.settings.mockImplementation(async request=>request.action.kind==="get_default"?{kind:"settings",value:{kind:"get_default",binding}}:original(request));
 renderSettings(MemoryWorkbench,f.api);const user=userEvent.setup();await user.click(await screen.findByRole("button",{name:"清除创作默认"}));
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:{kind:"set_default",resource_kind:"memory",expected_revision:7,target:null}})));
});
