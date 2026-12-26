// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { LibraryWorkbench } from "../../src/renderer/src/features/libraries/LibraryWorkbench.js";
import { SettingsPanel } from "../../src/renderer/src/features/settings/SettingsPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { ThemeProvider } from "../../src/renderer/src/theme/ThemeProvider.js";
import type { SettingsPort } from "../../src/renderer/src/settings/SettingsProvider.js";

afterEach(cleanup);

it("mounts the upstream preference groups, switches their locale and retains production controls", async () => {
  const update = vi.fn<SettingsPort["update"]>(async value => value);
  const api = {
    providers: { settings: async () => ({ profiles: [] }), templates: async () => [] },
    searchConnectors: { get: async () => ({ connectors: [] }) },
    taskSession: { list: async () => ({ schema_version: 1, items: [] }) },
  } as unknown as OnePixApi;
  render(
    <StrictMode>
      <LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update }}>
        <ThemeProvider>
          <SettingsPanel api={api} onWorkflowCatalogChanged={vi.fn()} />
        </ThemeProvider>
      </LocaleProvider>
    </StrictMode>,
  );
  const general = (await screen.findByRole("heading", { name: "Preferences" })).closest("section")!;
  const tasks = screen.getByRole("region", { name: "Task configuration" });
  expect(general.querySelectorAll('[data-slot="settings.general.item"] > [data-slot-item]')).toHaveLength(3);
  const shortcut = screen.getByRole("combobox", { name: "Send shortcut" });
  expect(shortcut).toHaveProperty("value","enter");
  expect(within(shortcut).getByRole("option", { name: "Enter" })).toHaveProperty("value", "enter");
  expect(within(shortcut).getByRole("option", { name: "Ctrl / ⌘ + Enter" })).toHaveProperty("value", "mod-enter");
  expect(screen.getByRole("option", { name: "17 px" })).toHaveProperty("value", "17");
  expect(screen.getByRole("combobox", { name: "Default permission" })).toHaveProperty("value","workspace-write");
  const nav = screen.getByRole("navigation",{ name: "Settings" });
  const links = within(nav).getAllByRole("button");
  expect(links).toHaveLength(7);
  expect(within(nav).getByRole("button", { name: "Model providers" }).getAttribute("aria-controls")).toBe("settings-models");
  const targets = links.map(link => document.getElementById(link.getAttribute("aria-controls") ?? "")?.dataset.preference);
  expect(targets).toEqual(["general","models","plugins","presets","taskLimits","search","archive"]);
  for (const toggle of [...screen.getAllByRole("switch"), ...screen.getAllByRole("radio")]) {
    expect(toggle.closest("label")?.querySelector("strong")).toBeTruthy();
  }
  for(const name of ["Auto review","Session search","Voice input"]) expect(screen.getByRole("switch",{name})).toHaveProperty("checked",true);
  expect(screen.queryByRole("heading", { name: "Interaction and shortcuts" })).toBeNull();
  for (const name of ["Task configuration", "Search services", "Model providers", "Archived tasks"]) {
    const region = screen.getByRole("region", { name });
    expect(region.querySelector('[data-slot="settings.general.group"] > [data-slot-item]')).toBeTruthy();
  }
  const language = within(general).getByRole("combobox", { name: "Interface language" });
  await waitFor(() => expect(language).toHaveProperty("disabled", false));
  const retries = within(tasks).getByRole("spinbutton", { name: "Additional recovery attempts" });
  expect(retries.parentElement?.tagName).toBe("SPAN");
  fireEvent.change(retries, { target: { value: "0" } });
  expect(within(tasks).getByRole("alert")).toBeTruthy();
  fireEvent.change(language, { target: { value: "zh-CN" } });
  expect(await screen.findByRole("heading", { name: "常规" })).toBeTruthy();
  const translated = screen.getByRole("combobox", { name: "发送快捷键" });
  expect(within(translated).getByRole("option", { name: "回车" })).toHaveProperty("value", "enter");
  expect(within(translated).getByRole("option", { name: "Ctrl / ⌘ + 回车" })).toHaveProperty("value", "mod-enter");
  expect(screen.getByRole("option", { name: "17 像素" })).toHaveProperty("value", "17");
  expect(screen.getByRole("heading", { name: "任务配置" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "搜索服务" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "归档管理" })).toBeTruthy();
  expect(screen.getByRole("searchbox", { name: "搜索任务名称或 ID" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "模型服务商" }).getAttribute("aria-controls")).toBe("settings-models");
  expect(screen.getByRole("heading", { name: "模型服务商" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "添加服务商" })).toBeTruthy();
  expect(screen.getByRole("spinbutton")).toHaveProperty("value", "0");
  expect(update).toHaveBeenCalledExactlyOnceWith({ ui_language: "zh-CN" });
  expect(document.querySelector("[data-slot-error], [data-factory-error]")).toBeNull();
  expect(document.querySelector('[data-slot="settings.general.group.updates.item"]')).toBeNull();
  expect(document.querySelector('[data-slot="settings.launcher"]')).toBeNull();
});

it("keeps the management search controlled and accessible through the shared input", () => {
  const change = vi.fn();
  render(<LibraryWorkbench actions={null} detail={null} filters={null} heading="Knowledge" list={null}
    loading={false} search="original" onSearchChange={change} />);
  const search = screen.getByRole("searchbox", { name: "Search Knowledge" });
  expect(search.parentElement?.tagName).toBe("SPAN");
  expect(document.head.querySelector('svg[data-dsh-icon-sprite][aria-hidden="true"] symbol')).toBeTruthy();
  expect(document.body.querySelector("svg[data-dsh-icon-sprite]")).toBeNull();
  expect(search).toHaveProperty("value", "original");
  fireEvent.change(search, { target: { value: "episode" } });
  expect(change).toHaveBeenCalledExactlyOnceWith("episode");
});

it("persists permission, font and plugin settings without dropping unrelated fields",async()=>{
  const update = vi.fn<SettingsPort["update"]>(async value => value);
  const api = {
    providers:{settings:async()=>({profiles:[]}),templates:async()=>[]},
    searchConnectors:{get:async()=>({connectors:[]})},
  } as unknown as OnePixApi;
  render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US",ui_theme:"dark"}), update}}>
    <ThemeProvider><SettingsPanel api={api} onWorkflowCatalogChanged={vi.fn()}/></ThemeProvider>
  </LocaleProvider>);
  const access=await screen.findByRole("combobox",{name:"Default permission"});
  await waitFor(()=>expect(access).toHaveProperty("disabled",false));
  fireEvent.change(access,{target:{value:"read-only"}});
  const font=screen.getByRole("combobox",{name:"Font size"});
  await waitFor(()=>expect(font).toHaveProperty("disabled",false));
  fireEvent.change(font,{target:{value:"17"}});
  const voice=screen.getByRole("switch",{name:"Voice input"});
  await waitFor(()=>expect(voice).toHaveProperty("disabled",false));
  // The description and title share the switch's click target on narrow screens.
  fireEvent.click(voice.closest("label")!.querySelector("strong")!);
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith({
    ui_language:"en-US",ui_theme:"dark",
    conversation:{permission:"read-only",fontSize:17,sendKey:"enter",autoReview:true,voiceInput:false,sessionSearch:true}
  }));
});
