// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {cleanup,render,screen,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {TaskConfigurationSettings} from "../../src/renderer/src/features/settings/TaskConfigurationSettings.js";
import {DEFAULT_TASK_CONFIGURATION} from "@onepix/contracts/settings";

afterEach(cleanup);
it("keeps call and tool limits and removes the amount controls from legacy settings",async()=>{
 let saved:Record<string,unknown>={ui_language:"en-US",theme:"dark"};
 saved.task_configuration={...DEFAULT_TASK_CONFIGURATION,cost_policy:{kind:"bounded",max_cost_microunits:2_500_000}};
 const update=vi.fn(async(value:Record<string,unknown>)=>{saved=value;return value;});
 const settings={get:async()=>saved,update},user=userEvent.setup();
 const view=render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 const calls=await screen.findByRole<HTMLInputElement>("checkbox",{name:"Limit model service calls"});
 await waitFor(()=>expect(calls.disabled).toBe(false));
 expect(calls.checked).toBe(false);
 expect(screen.queryByRole("checkbox",{name:"Limit generation cost"})).toBeNull();
 expect(screen.queryByRole("spinbutton",{name:"Maximum cost (accounting units)"})).toBeNull();
 expect(screen.getByRole<HTMLInputElement>("checkbox",{name:"Limit tool calls"}).checked).toBe(false);
 expect(screen.queryByRole("spinbutton",{name:"Model service call limit"})).toBeNull();
 await user.click(calls);
 const count=await screen.findByRole("spinbutton",{name:"Model service call limit"});
 await user.clear(count);await user.type(count,"17");
 await waitFor(()=>expect(saved).toEqual({ui_language:"en-US",theme:"dark",task_configuration:{schema_version:2,max_calls:17,max_tool_calls:null,max_no_progress_retries:2}}));
 view.unmount();
 render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 await waitFor(()=>expect(screen.getByRole<HTMLInputElement>("spinbutton",{name:"Model service call limit"}).value).toBe("17"));
 await user.click(screen.getByRole("checkbox",{name:"Limit model service calls"}));
 await waitFor(()=>expect(saved.task_configuration).toEqual(DEFAULT_TASK_CONFIGURATION));
});
it("does not save an invalid enabled limit",async()=>{
 const update=vi.fn(async value=>value),user=userEvent.setup();
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US",task_configuration:{...DEFAULT_TASK_CONFIGURATION,max_calls:8}}),update}} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 const count=await screen.findByRole<HTMLInputElement>("spinbutton",{name:"Model service call limit"});
 await user.clear(count);await user.type(count,"0");
 expect(count.value).toBe("0");
 expect(await screen.findByRole("alert")).toBeTruthy();
 expect(update).not.toHaveBeenCalled();
});
it("keeps an invalid call limit visible while saving another setting", async () => {
  let saved: Record<string, unknown> = {ui_language: "en-US", task_configuration: {...DEFAULT_TASK_CONFIGURATION, max_calls: 8}};
  const user = userEvent.setup();
  const settings = {
    get: async () => saved,
    update: async (value: Readonly<Record<string, unknown>>) => {
      saved = {...value};
      return saved;
    },
  };
  render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
  const count = await screen.findByRole<HTMLInputElement>("spinbutton", {name: "Model service call limit"});
  await user.clear(count);
  expect(await screen.findByRole("alert")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", {name: "Limit tool calls"}));
  await waitFor(() => expect(saved.task_configuration).toMatchObject({max_calls: 8, max_tool_calls: 30}));
  expect(count.value).toBe("");
  expect(screen.getByRole("alert")).toBeTruthy();
  await user.type(count, "12");
  await waitFor(() => expect(saved.task_configuration).toMatchObject({max_calls: 12, max_tool_calls: 30}));
  expect(screen.queryByRole("alert")).toBeNull();
});
it("blocks malformed saved task limits until they are explicitly reset",async()=>{
 let saved:Record<string,unknown>={ui_language:"en-US",task_configuration:null};
 const update=vi.fn(async(value:Readonly<Record<string,unknown>>)=>{saved={...value};return saved;}),user=userEvent.setup();
 render(<LocaleProvider settings={{get:async()=>saved,update}} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 expect(await screen.findByRole("alert")).toBeTruthy();
 expect(screen.getByRole<HTMLInputElement>("checkbox",{name:"Limit model service calls"}).disabled).toBe(true);
 expect(update).not.toHaveBeenCalled();
 await user.click(screen.getByRole("button",{name:"Reset task limits to unlimited"}));
 await waitFor(()=>expect(saved.task_configuration).toEqual(DEFAULT_TASK_CONFIGURATION));
 await waitFor(()=>expect(screen.getByRole<HTMLInputElement>("checkbox",{name:"Limit model service calls"}).disabled).toBe(false));
});
it("defaults tool calls to unlimited and bounded automatic recovery to two additional attempts",async()=>{
 let saved:Record<string,unknown>={ui_language:"en-US"};const user=userEvent.setup();
 render(<LocaleProvider settings={{get:async()=>saved,update:async(value)=>{saved={...value};return saved;}}} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 const tools=await screen.findByRole<HTMLInputElement>("checkbox",{name:"Limit tool calls"});await waitFor(()=>expect(tools.disabled).toBe(false));expect(tools.checked).toBe(false);
 expect(screen.getByRole<HTMLInputElement>("checkbox",{name:"Automatically recover failures"}).checked).toBe(true);
 expect(screen.getByRole<HTMLInputElement>("spinbutton",{name:"Additional recovery attempts"}).value).toBe("2");
 await user.click(tools);const count=await screen.findByRole("spinbutton",{name:"Tool call limit"});await user.clear(count);await user.type(count,"30");
 await user.click(screen.getByRole("checkbox",{name:"Automatically recover failures"}));
 await waitFor(()=>expect(saved.task_configuration).toMatchObject({max_calls:null,max_tool_calls:30,max_no_progress_retries:0}));
});

it.each([
  ["en-US", "Allow temporary video uploads to beacon.host", /Anyone with the link can read/i, /24 hours/i, /5 transfers per hour per IP address/i],
  ["zh-CN", "允许临时上传视频到 beacon.host", /持有链接的人都可以读取/, /24 小时/, /每个 IP 地址每小时最多可发起 5 次免费匿名传输/],
] as const)("shows the upload destination and sharing terms before opt-in in %s", async (locale, label, disclosure, expiry, rateLimit) => {
  let saved: Record<string, unknown> = { ui_language: locale, theme: "dark", filebin_enabled: true };
  const settings = { get: async () => saved, update: vi.fn(async (next: Record<string, unknown>) => (saved = next)) };
  const panel = () => <LocaleProvider settings={settings} systemLanguages={[locale]}><TaskConfigurationSettings/></LocaleProvider>;
  const view = render(panel());
  const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: label });
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(false);
  const terms = screen.getByText(disclosure);
  expect(terms.textContent).toMatch(expiry);
  expect(terms.textContent).toMatch(rateLimit);
  await userEvent.click(toggle);
  await waitFor(() => expect(saved).toMatchObject({ theme: "dark", beacon_enabled: true }));
  view.unmount();
  render(panel());
  const restored = await screen.findByRole<HTMLInputElement>("checkbox", { name: label });
  await waitFor(() => expect(restored.checked).toBe(true));
  await userEvent.click(restored);
  await waitFor(() => expect(saved.beacon_enabled).toBe(false));
});
