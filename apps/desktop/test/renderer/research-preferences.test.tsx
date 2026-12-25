// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OnePixApi } from "../../src/preload/api.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { ThemeProvider } from "../../src/renderer/src/theme/ThemeProvider.js";
import { SettingsPanel } from "../../src/renderer/src/features/settings/SettingsPanel.js";
import { taskResearchAuthorization } from "../../src/renderer/src/features/tasks/task-research-authorization.js";

afterEach(cleanup);
const search = {
  get: vi.fn(async () => ({ schema_version:1, connectors:[
    { id:"exa", enabled:false, configured:true, primary:false },
    { id:"tavily", enabled:true, configured:true, primary:true },
  ] })),
} as unknown as NonNullable<OnePixApi["searchConnectors"]>;

it("skips connector access when disabled, never falls back from search to browsing, and binds enabled engines only", async () => {
  await expect(taskResearchAuthorization(search, { research:{scope:"off"} })).resolves.toBeUndefined();
  expect(search.get).not.toHaveBeenCalled();
  await expect(taskResearchAuthorization(undefined, { research:{scope:"search"} })).resolves.toBeUndefined();
  await expect(taskResearchAuthorization(search, { research:{scope:"search"} })).resolves.toMatchObject({
    allowed_actions:["web.search"], connectors:["tavily"],
  });
  expect((await taskResearchAuthorization(undefined, {}))?.allowed_actions).toContain("browser.download");
});

it("keeps local work available without a grant if the search settings cannot be loaded", async () => {
  const broken = { get:async()=>{ throw Error("unavailable"); } } as unknown as OnePixApi["searchConnectors"];
  const invalid = { get:async()=>({ connectors:[] }) } as unknown as OnePixApi["searchConnectors"];
  await expect(taskResearchAuthorization(broken,{})).resolves.toBeUndefined();
  await expect(taskResearchAuthorization(invalid,{research:{scope:"search"}})).resolves.toBeUndefined();
});

it("persists scope, budgets and units in ordinary settings and applies them to the next grant", async () => {
  let snapshot: Record<string, unknown> = { ui_language:"en-US", theme:"dark" };
  const settings = { get:async()=>snapshot, update:vi.fn(async (next:Record<string,unknown>)=>snapshot=next) };
  const api = {
    providers: { settings: async () => ({ profiles: [] }), templates: async () => [] },
    searchConnectors: search,
  } as unknown as OnePixApi;
  function mount() {
    return render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><ThemeProvider>
      <SettingsPanel api={api} onWorkflowCatalogChanged={vi.fn()}/>
    </ThemeProvider></LocaleProvider>);
  }
  const first = mount();
  const scope = await screen.findByRole("combobox", {name:"Web access"});
  await waitFor(()=>expect(scope).toHaveProperty("disabled",false));
  expect(scope).toHaveProperty("value","browser");
  fireEvent.change(scope, {target:{value:"search"}});
  await waitFor(()=>expect(snapshot.research).toMatchObject({scope:"search"}));
  async function edit(name:string, value:string) {
    const input = screen.getByLabelText(name);
    await waitFor(()=>expect(input).toHaveProperty("disabled",false));
    fireEvent.change(input,{target:{value}});
    fireEvent.blur(input);
  }
  await edit("Research operations","1001");
  expect(screen.getByLabelText("Research operations").getAttribute("aria-invalid")).toBe("true");
  expect(settings.update).toHaveBeenCalledTimes(1);
  await edit("Research operations","10");
  await edit("Network requests","60");
  await edit("Transfer limit (MiB)","4");
  await edit("Total time (seconds)","90");
  const budget = {max_operations:10,max_network_requests:60,max_bytes:4194304,max_time_ms:90000};
  await waitFor(()=>expect(snapshot).toEqual({ui_language:"en-US", theme:"dark", research:{scope:"search",budget}}));
  const original = await taskResearchAuthorization(search,snapshot);
  first.unmount();
  mount();
  await waitFor(()=>expect(screen.getByLabelText("Transfer limit (MiB)")).toHaveProperty("value","4"));
  await edit("Network requests","");
  await waitFor(()=>expect(snapshot.research).toMatchObject({budget:{max_network_requests:null}}));
  fireEvent.change(screen.getByRole("combobox",{name:"Web access"}),{target:{value:"off"}});
  await waitFor(()=>expect(snapshot.research).toMatchObject({scope:"off"}));
  expect(original).toMatchObject({allowed_actions:["web.search"],budget});
  await expect(taskResearchAuthorization(search,snapshot)).resolves.toBeUndefined();
});
