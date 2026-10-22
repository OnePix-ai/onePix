// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultStyleLayout, type StyleAssetBodyV2 } from "@onepix/domain";
import { resourceDescriptor } from "../task-resource-fixtures.js";
import { TypedResourceEditor } from "../../src/renderer/src/features/libraries/TypedResourceEditor.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import type { OnePixApi } from "../../src/preload/api.js";

afterEach(cleanup);
function fixture(body: StyleAssetBodyV2,protectedSource=false) {
  const descriptor = { ...resourceDescriptor("style.editable", "style", "Editable", 0), style_type: body.style_type,system_protected:protectedSource };
  const mutate = vi.fn(async (_scope: import("@onepix/domain").ResourceScope, _action: import("@onepix/contracts").SettingsResourceAction) => true), settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async () => { throw Error("Browsing this local asset must not start generation"); });
  render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async value => value }} systemLanguages={["zh-CN"]}><TypedResourceEditor kind="style" api={{ settings } as unknown as OnePixApi["taskResources"]} projects={[]} record={{ descriptor, body }} scope={descriptor.ref.scope} busy={false} mutate={mutate} onSaved={() => {}} /></LocaleProvider>);
  return { mutate, settings };
}
it("shows protected art intent readiness without starting validation or a local layout preview",async()=>{
 const f=fixture({schema_version:2,style_type:"art",description:"",spec:{schema_version:1,medium:"watercolor",palette:"",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}},true);
 expect(await screen.findByText("已启用 · 可用")).toBeDefined();
 expect(screen.getByText("已保存版本 0 · 校验 已通过 · 索引 无需索引")).toBeDefined();
 expect(screen.queryByTestId("style-preview-media")).toBeNull();
 expect(screen.queryByRole("button",{name:"验证生成意图"})).toBeNull();
 expect(f.mutate).not.toHaveBeenCalled();
 expect(f.settings.mock.calls.every(([request])=>request.action.kind==="style_preview_media")).toBe(true);
});
it("keeps fixed-layout density disabled and edits real typography in the existing form", async () => {
  const f = fixture({ schema_version: 2, style_type: "layout", description: "Fixed geometry", spec: { ...defaultStyleLayout, mode: "fixed", layout_recipes: [{ id: "fixed", description: "", regions: { media: { x: 0, y: 0, width: 1, height: 0.6 }, title: { x: 0.06, y: 0.65, width: 0.88, height: 0.1 }, caption: { x: 0.06, y: 0.78, width: 0.88, height: 0.1 } }, layers: ["media", "title", "caption"] }] } });
  expect((await screen.findByLabelText("布局疏密") as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText("固定区域已定义间距，此参数不适用。" )).toBeDefined();
  fireEvent.change(screen.getByLabelText("标题字号"), { target: { value: "88" } });
  fireEvent.submit(screen.getByRole("form"));
  await waitFor(() => expect(f.mutate).toHaveBeenCalled());
  expect(f.mutate.mock.calls[0]?.[1]).toMatchObject({ kind: "save_style", body: { schema_version: 2, style_type: "layout", spec: { typography: { title_size_px: 88 } } } });
  expect(f.settings).not.toHaveBeenCalled();
});
it("saves art guidance without showing local layout as a generated style specimen", async () => {
  const f = fixture({ schema_version: 2, style_type: "art", description: "", spec: { schema_version: 1, medium: "watercolor", palette: "", texture: "", lighting: "soft light", details: "", reference_images: [], native_preset: null, policy: { importance: "preferred", mechanisms: ["prompt-guidance"] } } });
  fireEvent.change(await screen.findByLabelText("布光"), { target: { value: "warm side light" } });
  expect(screen.getByText("暂无当前修订的生成样片；本地排版预览不能证明美术或镜头效果。" )).toBeDefined();
  fireEvent.submit(screen.getByRole("form"));
  await waitFor(() => expect(f.mutate).toHaveBeenCalled());
  expect(f.mutate.mock.calls[0]?.[1]).toMatchObject({ kind: "save_style", body: { style_type: "art", spec: { lighting: "warm side light" } } });
  expect(f.settings).not.toHaveBeenCalled();
});

it("offers case and aspect selectors in the existing preview box and reads the cache without starting a render",async()=>{
 const f=fixture({schema_version:2,style_type:"layout",description:"",spec:defaultStyleLayout});
 fireEvent.change(await screen.findByLabelText("预览内容"),{target:{value:"scene-long-zh"}});
 fireEvent.change(screen.getByLabelText("预览画幅"),{target:{value:"16:9"}});
 await waitFor(()=>expect(f.settings).toHaveBeenCalledWith(expect.objectContaining({action:expect.objectContaining({kind:"style_preview_media",sample:expect.objectContaining({id:"scene-long-zh",aspect:"16:9"})})})));
 expect(f.mutate).not.toHaveBeenCalled();expect(screen.getByTestId("style-preview-media")).toBeDefined();
});

it("offers a safe explicit upgrade for preserved custom sources inside the same detail form",async()=>{
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const body=source().body,descriptor=resourceDescriptor("style.old","style","Preserved",0),mutate=vi.fn(async()=>true);
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TypedResourceEditor kind="style" api={{settings:vi.fn()} as unknown as OnePixApi["taskResources"]} projects={[]} record={{descriptor,body}} scope={descriptor.ref.scope} busy={false} mutate={mutate} onSaved={()=>{}}/></LocaleProvider>);
 fireEvent.click(await screen.findByRole("button",{name:"升级为可复用组件"}));
 await waitFor(()=>expect(mutate).toHaveBeenCalledWith(descriptor.ref.scope,{kind:"upgrade_style",ref:descriptor.ref}));
});
