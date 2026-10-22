// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSettingsResources } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { settingsFixture } from "./settings-resource-fixture.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
afterEach(cleanup);
it("loads only selected body and does not drain catalog continuation", async () => {
 const f=settingsFixture("memory");for(let i=1;i<32;i++)f.records.push(resourceDescriptor(`memory.${i}`,"memory",`Memory ${i}`,0));
 const original=f.settings.getMockImplementation()!;
 f.settings.mockImplementation(async request=>{const result=await original(request);if(result.kind==="settings"&&result.value.kind==="list")return {...result,value:{kind:"list",page:{...result.value.page,total_count:10000,next_cursor:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:32}}}};return result;});
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true},"memory","global","","all"));
 await waitFor(()=>expect(result.current.loading).toBe(false));
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="list")).toHaveLength(1);
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="read")).toHaveLength(1);
});
it("settles a deferred save after catalog polling refresh without stranding busy state", async () => {
 const f=settingsFixture("memory"), original=f.settings.getMockImplementation()!;
 let finish:((value:Awaited<ReturnType<typeof original>>)=>void)|undefined;
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="save_memory")return new Promise(resolve=>{finish=resolve;});
  const value=await original(request);
  if(request.action.kind==="changes"&&finish&&value.kind==="settings"&&value.value.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{...value.value.page,catalog_revision:1,through_revision:1}}};
  return value;
 });
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true},"memory","global","","all"));
 await waitFor(()=>expect(result.current.loading).toBe(false));
 let operation:Promise<boolean>;
 const action={kind:"save_memory" as const,id:"memory.first",expected_revision:0,fields:{name:"Preference",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},preference_key:"language",content:"Concise"};
 act(()=>{operation=result.current.mutate({kind:"global"},action);});await waitFor(()=>expect(result.current.submitting).toBe(true));
 await waitFor(()=>expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="list").length).toBeGreaterThan(1),{timeout:4000});await waitFor(()=>expect(result.current.loading).toBe(false));
 await act(async()=>{finish!(await original({target:{kind:"workspace"},action}));await operation;});
 expect(result.current.submitting).toBe(false);expect(await operation!).toBe(true);
});
it("ignores old API save completion while allowing the replacement API to submit", async()=>{
 const f=settingsFixture("memory"), replacement=settingsFixture("memory"), original=f.settings.getMockImplementation()!;
 let finish:((value:Awaited<ReturnType<typeof original>>)=>void)|undefined;
 f.settings.mockImplementation(async request=>request.action.kind==="save_memory"?new Promise(resolve=>{finish=resolve;}):original(request));
 const {result,rerender}=renderHook(({api})=>useSettingsResources({api,projects:[],onDetailChange:()=>{},utilityReady:true},"memory","global","","all"),{initialProps:{api:f.api}});
 await waitFor(()=>expect(result.current.loading).toBe(false));const action={kind:"save_memory" as const,id:"memory.first",expected_revision:0,fields:{name:"Preference",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},preference_key:"language",content:"Concise"};
 let operation:Promise<boolean>;act(()=>{operation=result.current.mutate({kind:"global"},action);});await waitFor(()=>expect(result.current.submitting).toBe(true));
 rerender({api:replacement.api});await waitFor(()=>expect(result.current.submitting).toBe(false));
 await act(async()=>{finish!(await original({target:{kind:"workspace"},action}));expect(await operation).toBe(false);});
 expect(replacement.settings.mock.calls.some(([request])=>request.action.kind==="save_memory")).toBe(false);
});
it("keeps the selected second-page identity and refreshes its head when a cursor expires",async()=>{
 const f=settingsFixture("memory"),original=f.settings.getMockImplementation()!,second=resourceDescriptor("memory.second","memory","Second page",0);f.records.push(second);
 const cursor={schema_version:1 as const,scope:{kind:"global" as const},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:1};let expired=false;
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="list"){
   if(request.action.cursor&&expired)return {kind:"error",code:"cursor_expired"};
   return {kind:"settings",value:{kind:"list",page:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:request.action.cursor?1:0,total_count:2,items:[request.action.cursor?second:f.descriptor],...(request.action.cursor?{}:{next_cursor:cursor})}}};
  }
  return original(request);
 });
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true},"memory","global","","all"));
 await waitFor(()=>expect(result.current.next).toBeTypeOf("function"));act(()=>result.current.next!());await waitFor(()=>expect(result.current.records[0]?.descriptor.ref.id).toBe(second.ref.id));
 const key=JSON.stringify([second.ref.kind,second.ref.scope,second.ref.id]);act(()=>result.current.select(key));await waitFor(()=>expect(result.current.detail?.descriptor.ref.id).toBe(second.ref.id));
 expired=true;act(()=>result.current.refresh());await waitFor(()=>expect(result.current.records[0]?.descriptor.ref.id).toBe(f.descriptor.ref.id));
 expect(result.current.selected).toBe(key);await waitFor(()=>expect(result.current.detail?.descriptor.ref.id).toBe(second.ref.id));
 // Selecting the stale next cursor must explicitly recover its page, retaining the same detail.
 act(()=>result.current.next!());await waitFor(()=>expect(f.settings.mock.calls.some(([request])=>request.action.kind==="list"&&!!request.action.cursor)).toBe(true));
 await waitFor(()=>expect(result.current.loading).toBe(false));expect(result.current.selected).toBe(key);
});
it("opens a receipt reference independently of the first catalog page",async()=>{
 const f=settingsFixture("memory"),original=f.settings.getMockImplementation()!,selected=resourceDescriptor("memory.receipt","memory","Receipt memory",3);f.records.push(selected);
 f.settings.mockImplementation(async request=>{const result=await original(request);if(request.action.kind==="list"&&result.kind==="settings"&&result.value.kind==="list")return {...result,value:{...result.value,page:{...result.value.page,items:[f.records[0]!],total_count:2}}};return result;});
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true,initialReference:selected.ref},"memory","global","","all"));
 await waitFor(()=>expect(result.current.detail?.descriptor.ref.id).toBe(selected.ref.id));
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="get").map(([request])=>request.action)).toContainEqual({kind:"get",identity:{id:selected.ref.id,kind:"memory",scope:{kind:"global"}}});
 expect(result.current.selected).toContain(selected.ref.id);
});
