// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSettingsResources } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { settingsFixture } from "./settings-resource-fixture.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
afterEach(cleanup);
it("loads only selected body and does not drain catalog continuation", async () => {
 const f=settingsFixture();for(let i=1;i<32;i++)f.records.push(resourceDescriptor(`knowledge.${i}`,"knowledge",`Collection ${i}`,0));
 const original=f.settings.getMockImplementation()!;
 f.settings.mockImplementation(async request=>{const result=await original(request);if(result.kind==="settings"&&result.value.kind==="list")return {...result,value:{kind:"list",page:{...result.value.page,total_count:10000,next_cursor:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:32}}}};return result;});
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true},"knowledge","global","","all"));
 await waitFor(()=>expect(result.current.loading).toBe(false));
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="list")).toHaveLength(1);
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="read")).toHaveLength(1);
});
it("settles a deferred save after catalog polling refresh without stranding busy state", async () => {
 const f=settingsFixture(), original=f.settings.getMockImplementation()!;
 let finish:((value:Awaited<ReturnType<typeof original>>)=>void)|undefined;
 f.settings.mockImplementation(async request=>{
  if(request.action.kind==="save_collection")return new Promise(resolve=>{finish=resolve;});
  const value=await original(request);
  if(request.action.kind==="changes"&&finish&&value.kind==="settings"&&value.value.kind==="changes")return {kind:"settings",value:{kind:"changes",page:{...value.value.page,catalog_revision:1,through_revision:1}}};
  return value;
 });
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true},"knowledge","global","","all"));
 await waitFor(()=>expect(result.current.loading).toBe(false));
 let operation:Promise<boolean>;
 const action={kind:"save_collection" as const,id:"knowledge.first",expected_revision:0,fields:{name:"Collection",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},description:"Concise"};
 act(()=>{operation=result.current.mutate({kind:"global"},action);});await waitFor(()=>expect(result.current.submitting).toBe(true));
 await waitFor(()=>expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="list").length).toBeGreaterThan(1),{timeout:4000});await waitFor(()=>expect(result.current.loading).toBe(false));
 await act(async()=>{finish!(await original({target:{kind:"workspace"},action}));await operation;});
 expect(result.current.submitting).toBe(false);expect(await operation!).toBe(true);
});
it("ignores old API save completion while allowing the replacement API to submit", async()=>{
 const f=settingsFixture(), replacement=settingsFixture(), original=f.settings.getMockImplementation()!;
 let finish:((value:Awaited<ReturnType<typeof original>>)=>void)|undefined;
 f.settings.mockImplementation(async request=>request.action.kind==="save_collection"?new Promise(resolve=>{finish=resolve;}):original(request));
 const {result,rerender}=renderHook(({api})=>useSettingsResources({api,projects:[],onDetailChange:()=>{},utilityReady:true},"knowledge","global","","all"),{initialProps:{api:f.api}});
 await waitFor(()=>expect(result.current.loading).toBe(false));const action={kind:"save_collection" as const,id:"knowledge.first",expected_revision:0,fields:{name:"Collection",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},description:"Concise"};
 let operation:Promise<boolean>;act(()=>{operation=result.current.mutate({kind:"global"},action);});await waitFor(()=>expect(result.current.submitting).toBe(true));
 rerender({api:replacement.api});await waitFor(()=>expect(result.current.submitting).toBe(false));
 await act(async()=>{finish!(await original({target:{kind:"workspace"},action}));expect(await operation).toBe(false);});
 expect(replacement.settings.mock.calls.some(([request])=>request.action.kind==="save_collection")).toBe(false);
});
function pagedKnowledgeFixture() {
 const fixture = settingsFixture();
 const original = fixture.settings.getMockImplementation()!;
 const second = resourceDescriptor("knowledge.second", "knowledge", "Second page", 0);
 const third = resourceDescriptor("knowledge.third", "knowledge", "Third page", 0);
 fixture.records.push(second, third);
 let revision = 0;
 const pending = { wait: undefined as Promise<void> | undefined, error: false };
 fixture.settings.mockImplementation(async request => {
  if (request.action.kind !== "list") return original(request);
  const cursor = request.action.cursor;
  if (cursor) {
   await pending.wait;
   if (cursor.catalog_revision !== revision) return { kind: "error", code: "cursor_expired" };
   if (pending.error) return { kind: "error", code: "recovery_required" };
  }
  const records = request.action.query ? [third] : fixture.records;
  const offset = cursor?.offset ?? 0;
  const token = { schema_version: 1 as const, scope: { kind: "global" as const }, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: revision };
  return { kind: "settings", value: { kind: "list", page: { ...token, offset, total_count: records.length, items: records.slice(offset, offset + 1), ...(offset + 1 < records.length ? { next_cursor: { ...token, offset: offset + 1 } } : {}) } } };
 });
 return { ...fixture, second, third, pending, expire: () => { revision++; } };
}
it("appends one page per request and keeps loaded rows while waiting", async () => {
 const f = pagedKnowledgeFixture();
 const { result } = renderHook(() => useSettingsResources({ api: f.api, projects: [], onDetailChange: () => {}, utilityReady: true }, "knowledge", "global", "", "all"));
 await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
 let release!: () => void;
 f.pending.wait = new Promise<void>(resolve => { release = resolve; });
 const loadMore = result.current.loadMore!;
 act(() => { loadMore(); loadMore(); });
 expect(result.current.loadingMore).toBe(true);
 expect(result.current.loading).toBe(false);
 expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.descriptor.ref.id]);
 expect(f.settings.mock.calls.filter(([request]) => request.action.kind === "list")).toHaveLength(2);
 await act(async () => release());
 expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.descriptor.ref.id, f.second.ref.id]);
 expect(result.current.loadingMore).toBe(false);
 expect(result.current.selected).toContain(f.descriptor.ref.id);
 expect(result.current.loadMore).not.toBe(loadMore);
 act(() => loadMore());
 expect(f.settings.mock.calls.filter(([request]) => request.action.kind === "list")).toHaveLength(2);
});
it("discards an in-flight append after changing the query", async () => {
 const f = pagedKnowledgeFixture();
 const { result, rerender } = renderHook(({ query }) => useSettingsResources({ api: f.api, projects: [], onDetailChange: () => {}, utilityReady: true }, "knowledge", "global", query, "all"), { initialProps: { query: "" } });
 await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
 let release!: () => void;
 f.pending.wait = new Promise<void>(resolve => { release = resolve; });
 act(() => result.current.loadMore!());
 rerender({ query: "Third page" });
 await waitFor(() => expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.third.ref.id]));
 await act(async () => release());
 expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.third.ref.id]);
 expect(result.current.loadMore).toBeUndefined();
 expect(result.current.loadingMore).toBe(false);
});
it("recovers an expired append cursor from a fresh snapshot and keeps the selection", async () => {
 const f = pagedKnowledgeFixture();
 const { result } = renderHook(() => useSettingsResources({ api: f.api, projects: [], onDetailChange: () => {}, utilityReady: true }, "knowledge", "global", "", "all"));
 await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
 act(() => result.current.loadMore!());
 await waitFor(() => expect(result.current.records).toHaveLength(2));
 const key = JSON.stringify([f.second.ref.kind, f.second.ref.scope, f.second.ref.id]);
 act(() => result.current.select(key));
 await waitFor(() => expect(result.current.detail?.descriptor.ref.id).toBe(f.second.ref.id));
 f.expire();
 act(() => result.current.loadMore!());
 await waitFor(() => expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.descriptor.ref.id, f.second.ref.id, f.third.ref.id]));
 expect(result.current.selected).toBe(key);
 expect(result.current.detail?.descriptor.ref.id).toBe(f.second.ref.id);
 expect(result.current.loadMoreError).toBeUndefined();
 expect(result.current.loadMore).toBeUndefined();
});
it("retains the current list and allows retry after a failed append", async () => {
 const f = pagedKnowledgeFixture();
 const { result } = renderHook(() => useSettingsResources({ api: f.api, projects: [], onDetailChange: () => {}, utilityReady: true }, "knowledge", "global", "", "all"));
 await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
 f.pending.error = true;
 act(() => result.current.loadMore!());
 await waitFor(() => expect(result.current.loadMoreError).toContain("recovery_required"));
 expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([f.descriptor.ref.id]);
 expect(result.current.error).toBeUndefined();
 f.pending.error = false;
 act(() => result.current.loadMore!());
 await waitFor(() => expect(result.current.records).toHaveLength(2));
 expect(result.current.loadMoreError).toBeUndefined();
});
it("unblocks continuation after a transient catalog polling failure clears", async () => {
 const f = pagedKnowledgeFixture();
 const original = f.settings.getMockImplementation()!;
 let failPoll = true;
 f.settings.mockImplementation(async request => request.action.kind === "changes" && failPoll ? { kind: "error", code: "recovery_required" } : original(request));
 vi.useFakeTimers();
 try {
  const { result, unmount } = renderHook(() => useSettingsResources({ api: f.api, projects: [], onDetailChange: () => {}, utilityReady: true }, "knowledge", "global", "", "all"));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.loadMoreError).toContain("recovery_required");
  failPoll = false;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.loadMoreError).toBeUndefined();
  act(() => result.current.loadMore!());
  await act(async () => {});
  expect(result.current.records).toHaveLength(2);
  unmount();
 } finally {
  vi.useRealTimers();
 }
});
it("opens a receipt reference independently of the first catalog page",async()=>{
 const f=settingsFixture(),original=f.settings.getMockImplementation()!,selected=resourceDescriptor("knowledge.receipt","knowledge","Receipt collection",3);f.records.push(selected);
 f.settings.mockImplementation(async request=>{const result=await original(request);if(request.action.kind==="list"&&result.kind==="settings"&&result.value.kind==="list")return {...result,value:{...result.value,page:{...result.value.page,items:[f.records[0]!],total_count:2}}};return result;});
 const {result}=renderHook(()=>useSettingsResources({api:f.api,projects:[],onDetailChange:()=>{},utilityReady:true,initialReference:selected.ref},"knowledge","global","","all"));
 await waitFor(()=>expect(result.current.detail?.descriptor.ref.id).toBe(selected.ref.id));
 expect(f.settings.mock.calls.filter(([request])=>request.action.kind==="get").map(([request])=>request.action)).toContainEqual({kind:"get",identity:{id:selected.ref.id,kind:"knowledge",scope:{kind:"global"}}});
 expect(result.current.selected).toContain(selected.ref.id);
});
