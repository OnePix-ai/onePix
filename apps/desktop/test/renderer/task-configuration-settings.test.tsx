// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {cleanup,render,screen,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {TaskConfigurationSettings} from "../../src/renderer/src/features/settings/TaskConfigurationSettings.js";
import {DEFAULT_TASK_CONFIGURATION} from "@onepix/contracts/settings";

afterEach(cleanup);
it("defaults both limits to off and persists enabled limits without replacing other settings",async()=>{
 let saved:Record<string,unknown>={ui_language:"en-US",theme:"dark"};
 const update=vi.fn(async(value:Record<string,unknown>)=>{saved=value;return value;});
 const settings={get:async()=>saved,update},user=userEvent.setup();
 const view=render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 const calls=await screen.findByRole<HTMLInputElement>("checkbox",{name:"Limit model service calls"});
 await waitFor(()=>expect(calls.disabled).toBe(false));
 expect(calls.checked).toBe(false);
 expect(screen.getByRole<HTMLInputElement>("checkbox",{name:"Limit generation cost"}).checked).toBe(false);
 expect(screen.queryByRole("spinbutton",{name:"Model service call limit"})).toBeNull();
 await user.click(calls);
 const count=await screen.findByRole("spinbutton",{name:"Model service call limit"});
 await user.clear(count);await user.type(count,"17");
 await user.click(screen.getByRole("checkbox",{name:"Limit generation cost"}));
 const amount=await screen.findByRole("spinbutton",{name:"Maximum cost (accounting units)"});
 await user.clear(amount);await user.type(amount,"2.5");
 await waitFor(()=>expect(saved).toMatchObject({ui_language:"en-US",theme:"dark",task_configuration:{...DEFAULT_TASK_CONFIGURATION,max_calls:17,cost_policy:{kind:"bounded",max_cost_microunits:2500000}}}));
 view.unmount();
 render(<LocaleProvider settings={settings} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 await waitFor(()=>expect(screen.getByRole<HTMLInputElement>("spinbutton",{name:"Model service call limit"}).value).toBe("17"));
 await user.click(screen.getByRole("checkbox",{name:"Limit model service calls"}));
 await user.click(screen.getByRole("checkbox",{name:"Limit generation cost"}));
 await waitFor(()=>expect(saved.task_configuration).toEqual(DEFAULT_TASK_CONFIGURATION));
});
it("does not save an invalid enabled limit",async()=>{
 const update=vi.fn(async value=>value),user=userEvent.setup();
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US",task_configuration:{...DEFAULT_TASK_CONFIGURATION,max_calls:8}}),update}} systemLanguages={["en-US"]}><TaskConfigurationSettings/></LocaleProvider>);
 const count=await screen.findByRole("spinbutton",{name:"Model service call limit"});
 await user.clear(count);await user.type(count,"0");
 expect(await screen.findByRole("alert")).toBeTruthy();
 expect(update).not.toHaveBeenCalled();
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
