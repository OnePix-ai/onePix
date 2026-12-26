// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskSessionDetailViewV1, TaskSessionSubscriptionEventV1 } from "@onepix/contracts";
import { artifactRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import type { OnePixApi, TaskEvent } from "../../src/preload/api.js";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { useTaskSession } from "../../src/renderer/src/hooks/useTaskSession.js";

const ID = `task_session_${"a".repeat(26)}`;
afterEach(() => { cleanup(); vi.useRealTimers(); });
function detail(aggregate = 1): TaskSessionDetailViewV1 {
 return {
  schema_version: 1, task_session_id: ID, kind: "agent", revision: 1,
  created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z",
  display_title: "Paged work", output_policy: "global", phase: "conversing", agent_attempt_ids: [], runs: [],
  conversation: Array.from({ length: 101 }, (_, sequence) => ({
   schema_version: 1, task_session_id: ID, event_id: `event_${sequence}`, sequence,
   timestamp: "2026-09-02T00:00:00.000Z", payload: { type: "user.message", message: `Feedback ${sequence}` },
  })),
  creation: { schema_version: 2, task_session_id: ID, creation_id: "work", aggregate_revision: aggregate,
   document_revision: aggregate, current_stage: "script", current_mode: "interactive", phase: "working",
   recoverable_status: { code: "working", label: "Creation in progress" }, artifact_previews: { items: [], offset: 0, total_count: 0 },
   confirmations: { items: [], offset: 0, total_count: 0 } },
 };
}
function deferred<T>() {
 let resolve!: (value: T) => void;
 const promise = new Promise<T>(done => { resolve = done; });
 return { promise, resolve };
}
function partial(value: TaskSessionDetailViewV1) {
 return { ...value, conversation: value.conversation.slice(0, 50), conversation_next_cursor: 49 };
}

it.each(["load","send"])("does not let a late %s hide a running subscription with the same revision", async (origin) => {
 const outstanding=deferred<TaskSessionDetailViewV1>();
 let receive!: (event:TaskSessionSubscriptionEventV1)=>void;
 const get=vi.fn<TaskSessionApi["get"]>().mockImplementation(()=>origin==="load"?outstanding.promise:Promise.resolve(detail()));
 const api={get, subscribe:(_id:string,callback:typeof receive)=>{receive=callback;return()=>undefined;}} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));
 await waitFor(()=>expect(get).toHaveBeenCalledOnce());
 let send:Promise<unknown>|undefined;
 if(origin==="send"){
   await waitFor(()=>expect(result.current.detail).toBeDefined());
   await act(async()=>{send=result.current.run("sending",()=>outstanding.promise);});
 }
 const base={schema_version:1 as const,task_session_id:ID,timestamp:detail().updated_at};
 const progress={...base,event_id:"model1",sequence:101,creation:{event_id:"req",request_event_id:"req",stage:"script" as const,document_revision:1},
   payload:{type:"creation.stage" as const,label:"Model request started",status:"running" as const,review:false}};
 await act(async()=>{
   receive({...base,sequence:1,detail:{...detail(),phase:"running"}});
   receive({...base,sequence:2,progress});
 });
 await act(async()=>{outstanding.resolve(detail());await send;});
 expect(result.current.detail?.phase).toBe("running");
 expect(result.current.progress).toEqual([progress]);
 await act(async()=>receive({...base,sequence:3,detail:detail()}));
 expect(result.current.detail?.phase).toBe("conversing");
 expect(result.current.progress).toHaveLength(0);
});

it("keeps a notified series creative version when an earlier read completes at the same parent revision", async () => {
 const outstanding = deferred<TaskSessionDetailViewV1>();
 const version = (document_revision:number):TaskSessionDetailViewV1=>({ ...detail(), series_iteration:{episodes:[{
  episode_id:"E1",task_session_id:`task_session_${"e".repeat(26)}`,task_id:`task_${"v".repeat(26)}`,document_revision,
 }]}});
 let receive!: (event:TaskSessionSubscriptionEventV1)=>void;
 const get = vi.fn<TaskSessionApi["get"]>().mockImplementationOnce(()=>outstanding.promise).mockResolvedValue(version(2));
 const api = {get,subscribe:(_id:string,callback:typeof receive)=>{receive=callback;return()=>undefined;}} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));
 await waitFor(()=>expect(get).toHaveBeenCalledTimes(1));
 await act(async()=>receive({schema_version:1,task_session_id:ID,detail:version(2),sequence:1,timestamp:detail().updated_at}));
 await act(async()=>outstanding.resolve(version(1)));
 expect(result.current.detail?.series_iteration?.episodes[0]?.document_revision).toBe(2);
});

it("keeps a queued message cancellation when an older read finishes at the same task revision", async () => {
 const outstanding = deferred<TaskSessionDetailViewV1>();
 const operationId = `task_session_operation_${"q".repeat(26)}`;
 const preview = (status: "queued" | "cancelled"): TaskSessionDetailViewV1 => ({ ...detail(), creation_series_queue: [{
  operation_id: operationId, user_event_id: operationId, status, message: "调整本集配乐", timestamp: detail().updated_at,
 }] });
 let receive!: (event: TaskSessionSubscriptionEventV1) => void;
 const get = vi.fn<TaskSessionApi["get"]>().mockImplementationOnce(() => outstanding.promise).mockResolvedValue(preview("cancelled"));
 const api = { get, subscribe: (_id: string, callback: typeof receive) => { receive = callback; return () => undefined; } } as unknown as TaskSessionApi;
 const { result } = renderHook(() => useTaskSession(api, ID, true));
 await waitFor(() => expect(get).toHaveBeenCalledOnce());
 await act(async () => receive({ schema_version: 1, task_session_id: ID, detail: preview("cancelled"), sequence: 1, timestamp: detail().updated_at }));
 await act(async () => outstanding.resolve(preview("queued")));
 expect(result.current.detail?.creation_series_queue?.[0]?.status).toBe("cancelled");
});

it("retains episode versions when newer updates omit them and clears them on replacement or navigation", async () => {
 const first = deferred<TaskSessionDetailViewV1>();
 const oldId = `task_session_${"p".repeat(26)}`;
 const otherId = `task_session_${"b".repeat(26)}`;
 const versions = [{ task_session_id: oldId }, { task_session_id: ID }];
 let receive!: (event: TaskSessionSubscriptionEventV1) => void;
 const get = vi.fn<TaskSessionApi["get"]>().mockImplementationOnce(() => first.promise)
  .mockResolvedValueOnce({ ...detail(3), revision: 3, series_episode_versions: [] })
  .mockResolvedValue({ ...detail(), task_session_id: otherId });
 const api = { get, subscribe: (_id: string, callback: typeof receive) => { receive = callback; return () => undefined; } } as unknown as TaskSessionApi;
 const { result, rerender } = renderHook(({ id }) => useTaskSession(api, id, true), { initialProps: { id: ID } });
 const update = (next: TaskSessionDetailViewV1) => receive({
  schema_version: 1, task_session_id: ID, detail: next, sequence: next.revision, timestamp: next.updated_at,
 });
 await act(async () => update({ ...detail(2), revision: 2 }));
 const firstWithVersions = { ...detail(), series_episode_versions: versions };
 await act(async () => first.resolve(firstWithVersions));
 expect(result.current.detail?.revision).toBe(2);
 expect(result.current.detail?.creation?.aggregate_revision).toBe(2);
 expect(result.current.detail?.series_episode_versions).toEqual(versions);

 await act(async () => { await result.current.run("updating", async () => ({ ...detail(3), revision: 3 })); });
 expect(result.current.detail?.series_episode_versions).toEqual(versions);
 await act(async () => result.current.refresh());
 expect(result.current.detail?.series_episode_versions).toEqual([]);
 await act(async () => update({ ...detail(4), revision: 4, series_episode_versions: versions }));
 expect(result.current.detail?.series_episode_versions).toEqual(versions);

 rerender({ id: otherId });
 await waitFor(() => expect(result.current.detail?.task_session_id).toBe(otherId));
 expect(result.current.detail?.series_episode_versions).toBeUndefined();
});

it("shows the first page while retaining mutation authority until all pages are complete", async () => {
 const tail = deferred<TaskSessionDetailViewV1>();
 const first = partial(detail());
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(first).mockImplementationOnce(() => tail.promise);
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const mutation = vi.fn(async () => detail(2));
 const { result } = renderHook(() => useTaskSession(api, ID, true));
 try {
  await waitFor(() => expect(result.current.loadingDetail?.conversation).toHaveLength(50));
  expect(result.current.detail).toBeUndefined();
  expect(result.current.operation).toBe("loading");
  await act(async () => { await result.current.run("sending", mutation); });
  expect(mutation).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(2);
 } finally {
  await act(async () => tail.resolve({ ...detail(), conversation: detail().conversation.slice(50) }));
 }
 await waitFor(() => expect(result.current.operation).toBeUndefined());
 expect(result.current.detail?.conversation).toHaveLength(101);
 expect(result.current.loadingDetail).toBeUndefined();
 expect(first.conversation).toHaveLength(50);
});

it("keeps the displayed creation page immutable while accumulating its remaining previews", async () => {
 const tail=deferred<TaskSessionDetailViewV1>(),first=detail();
 const cursor={schema_version:2 as const,task_session_id:ID,aggregate_revision:1,document_revision:1,next_index:0};
 first.creation!.artifact_previews={items:[],offset:0,total_count:1,next_cursor:cursor};
 const preview={artifact:{id:"caption-1",revision:1},preview:artifactRefSchema.parse({schema_version:1,id:`art_${"c".repeat(26)}`,task_id:`task_${"d".repeat(26)}`,digest:"a".repeat(64),kind:"image"})};
 const last=detail();last.creation!.artifact_previews={items:[preview],offset:0,total_count:1};
 const api={get:vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(first).mockImplementationOnce(()=>tail.promise),subscribe:()=>()=>undefined} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));
 let displayed:TaskSessionDetailViewV1|undefined;
 try {
  await waitFor(()=>expect(result.current.loadingDetail?.creation).toBeDefined());
  displayed=result.current.loadingDetail;
  expect(displayed?.creation?.artifact_previews.items).toEqual([]);
 } finally {
  await act(async()=>tail.resolve(last));
 }
 await waitFor(()=>expect(result.current.operation).toBeUndefined());
 expect(result.current.detail?.creation?.artifact_previews.items).toEqual([preview]);
 expect(displayed?.creation?.artifact_previews).toEqual({items:[],offset:0,total_count:1,next_cursor:cursor});
 expect(first.creation?.artifact_previews).toEqual({items:[],offset:0,total_count:1,next_cursor:cursor});
});

it("discards the first-page display when another task replaces a pending pagination read", async () => {
 const tail = deferred<TaskSessionDetailViewV1>(), nextId = `task_session_${"b".repeat(26)}`;
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(partial(detail())).mockImplementationOnce(() => tail.promise).mockResolvedValue({ ...detail(2), task_session_id: nextId });
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const { result, rerender } = renderHook(({ id }) => useTaskSession(api, id, true), { initialProps: { id: ID } });
 try {
  await waitFor(() => expect(result.current.loadingDetail?.task_session_id).toBe(ID));
  rerender({ id: nextId });
  await waitFor(() => expect(result.current.detail?.task_session_id).toBe(nextId));
  expect(result.current.loadingDetail).toBeUndefined();
 } finally {
  await act(async () => tail.resolve(partial(detail())));
 }
 expect(result.current.detail?.task_session_id).toBe(nextId);
 expect(result.current.loadingDetail).toBeUndefined();
 expect(get).toHaveBeenCalledTimes(3);
});

it("keeps a successful paged mutation busy until its complete authoritative revision is accepted", async () => {
 const tail = deferred<TaskSessionDetailViewV1>(), latest = detail(2);
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(detail()).mockResolvedValueOnce(partial(latest)).mockImplementationOnce(() => tail.promise);
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const { result } = renderHook(() => useTaskSession(api, ID, true));
 await waitFor(() => expect(result.current.operation).toBeUndefined());
 await waitFor(() => expect(result.current.detail?.creation?.aggregate_revision).toBe(1));
 const mutation = vi.fn(async () => partial(latest));
 let pending!: ReturnType<typeof result.current.run>;
 let returned:TaskSessionDetailViewV1|undefined;
 await act(async () => { pending = result.current.run("updating", mutation); });
 await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
 try {
  expect(result.current.operation).toBe("updating");
  expect(mutation).toHaveBeenCalledTimes(1);
 } finally {
  await act(async () => { tail.resolve({ ...latest, conversation: latest.conversation.slice(50) }); returned=await pending; });
 }
 await waitFor(() => expect(result.current.operation).toBeUndefined());
 expect(result.current.detail?.creation?.aggregate_revision).toBe(2);
 expect(result.current.detail?.conversation).toHaveLength(101);
 expect(new Set(result.current.detail?.conversation.map(event => event.event_id)).size).toBe(101);
 expect(returned).toBe(result.current.detail);
 expect(returned?.conversation).toHaveLength(101);
 expect(returned?.conversation_next_cursor).toBeUndefined();
});

it("coalesces paged subscription bursts and follows the dirty latest revision with one inflight load", async () => {
 const blocked = deferred<TaskSessionDetailViewV1>();
 let receive!: (event: TaskSessionSubscriptionEventV1) => void;
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(detail()).mockImplementationOnce(() => blocked.promise).mockResolvedValue(detail(3));
 const api = { get, subscribe: (_id: string, callback: typeof receive) => { receive = callback; return () => undefined; } } as unknown as TaskSessionApi;
 const { result } = renderHook(() => useTaskSession(api, ID, true));
 await waitFor(() => expect(result.current.detail).toBeDefined());
 await act(async () => { for (let index = 0; index < 10; index++) receive({ detail: partial(detail(2)), schema_version: 1, task_session_id: ID } as TaskSessionSubscriptionEventV1); });
 try { expect(get).toHaveBeenCalledTimes(2); }
 finally { await act(async () => blocked.resolve(detail(2))); }
 await waitFor(() => expect(result.current.detail?.creation?.aggregate_revision).toBe(3));
 expect(get).toHaveBeenCalledTimes(3);
});

it("keeps a committed mutation successful but blocks stale edits until an explicit read-only refresh recovers", async () => {
 const latest = detail(2);
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(detail()).mockRejectedValueOnce(new Error("read disconnected")).mockResolvedValue(latest);
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const { result } = renderHook(() => useTaskSession(api, ID, true));
 await waitFor(() => expect(result.current.detail).toBeDefined());
 const mutation = vi.fn(async () => partial(latest));
 let committed: TaskSessionDetailViewV1 | undefined;
 await act(async () => { committed = await result.current.run("updating", mutation); });
 expect(committed?.creation?.aggregate_revision).toBe(2);
 expect(result.current.error?.code).toBe("refresh_required");
 const staleEdit = vi.fn(async () => latest);
 await act(async () => { await result.current.run("updating", staleEdit); });
 expect(staleEdit).not.toHaveBeenCalled();
 await act(async () => { await result.current.refresh(); });
 expect(result.current.error).toBeUndefined();
 expect(result.current.detail?.creation?.aggregate_revision).toBe(2);
 expect(mutation).toHaveBeenCalledTimes(1);
 await act(async () => { await result.current.run("updating", staleEdit); });
 expect(staleEdit).toHaveBeenCalledTimes(1);
});

it("isolates a changed task from an old in-flight page and stops reading its remaining cursors", async () => {
 const oldPage = deferred<TaskSessionDetailViewV1>();
 const nextId = `task_session_${"b".repeat(26)}`;
 const next = { ...detail(5), task_session_id: nextId };
 const get = vi.fn<TaskSessionApi["get"]>().mockImplementationOnce(() => oldPage.promise).mockResolvedValue(next);
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const { result, rerender } = renderHook(({ id }) => useTaskSession(api, id, true), { initialProps: { id: ID } });
 await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
 rerender({ id: nextId });
 await waitFor(() => expect(result.current.detail?.task_session_id).toBe(nextId));
 await act(async () => oldPage.resolve(partial(detail())));
 expect(get).toHaveBeenCalledTimes(2);
 expect(result.current.detail?.task_session_id).toBe(nextId);
 expect(result.current.error).toBeUndefined();
});

it.each(["preview", "confirmation", "pending artifacts", "confirmed artifacts"] as const)(
 "loads a subscription containing only a %s cursor before accepting it", async kind => {
  let receive!: (event: TaskSessionSubscriptionEventV1) => void;
  const first = detail(2);
  const creation = first.creation!;
  const cursor = { schema_version: 2 as const, task_session_id: ID, aggregate_revision: 2, document_revision: 2, next_index: 0 };
  const review = { id: "review-2", stage: "script" as const, document_revision: 2, artifacts: { items: [], offset: 0, total_count: 1, next_cursor: { ...cursor, review_id: "review-2" } } };
  if (kind === "preview") creation.artifact_previews = { items: [], offset: 0, total_count: 1, next_cursor: cursor };
  if (kind === "confirmation") creation.confirmations = { items: [], offset: 0, total_count: 1, next_cursor: cursor };
  if (kind === "pending artifacts") creation.pending_review = structuredClone(review);
  if (kind === "confirmed artifacts") creation.confirmations = { items: [{ ...structuredClone(review), confirmed_at: first.updated_at }], offset: 0, total_count: 1 };
  const tail = deferred<TaskSessionDetailViewV1>();
  const last = detail(2);
  if (kind === "preview") last.creation!.artifact_previews = { items: [{ artifact: { id: "caption-2", revision: 2 }, preview: artifactRefSchema.parse({ schema_version: 1, id: `art_${"c".repeat(26)}`, task_id: `task_${"d".repeat(26)}`, digest: "a".repeat(64), kind: "image" }) }], offset: 0, total_count: 1 };
  if (kind === "confirmation" || kind === "confirmed artifacts") last.creation!.confirmations = { items: [{ ...review, confirmed_at: first.updated_at, artifacts: { items: [{ id: "caption-2", revision: 2 }], offset: 0, total_count: 1 } }], offset: 0, total_count: 1 };
  if (kind === "pending artifacts") last.creation!.pending_review = { ...review, artifacts: { items: [{ id: "caption-2", revision: 2 }], offset: 0, total_count: 1 } };
  const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(detail()).mockResolvedValueOnce(structuredClone(first)).mockImplementationOnce(() => tail.promise);
  const api = { get, subscribe: (_id: string, callback: typeof receive) => { receive = callback; return () => undefined; } } as unknown as TaskSessionApi;
  const { result } = renderHook(() => useTaskSession(api, ID, true));
  await waitFor(() => expect(result.current.detail).toBeDefined());
  await act(async () => receive({ schema_version: 1, task_session_id: ID, detail: first } as TaskSessionSubscriptionEventV1));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(result.current.detail?.creation?.aggregate_revision).toBe(1);
  expect(result.current.operation).toBe("loading");
  const request = get.mock.calls[2]![0];
  if (kind === "preview") expect(request.artifact_preview_cursor).toEqual(cursor);
  else if (kind === "confirmation") expect(request.confirmation_cursor).toEqual(cursor);
  else expect(request.review_artifact_cursors).toEqual([{ ...cursor, review_id: "review-2" }]);
  await act(async () => tail.resolve(last));
  await waitFor(() => expect(result.current.detail?.creation?.aggregate_revision).toBe(2));
  expect(result.current.operation).toBeUndefined();
  if (kind === "preview") expect(result.current.detail?.creation?.artifact_previews.items).toEqual(last.creation!.artifact_previews.items);
  if (kind === "pending artifacts") expect(result.current.detail?.creation?.pending_review?.artifacts.items).toEqual([{ id: "caption-2", revision: 2 }]);
  if (kind === "confirmed artifacts") expect(result.current.detail?.creation?.confirmations.items[0]?.artifacts.items).toEqual([{ id: "caption-2", revision: 2 }]);
 });


it("refreshes a terminal run until its exact final film is adopted without a session callback or repeated effects", async () => {
 const task = `task_${"c".repeat(26)}` as const;
 const final = artifactRefSchema.parse({ schema_version: 1, task_id: task, id: `art_${"d".repeat(26)}`, kind: "video", digest: "e".repeat(64) });
 const initial = { ...detail(), runs: [{ task_id: task, ordinal: 1, selected: true, status: "running" as const, artifact_available: false, updated_at: detail().updated_at }] };
 const pending = { ...detail(2), runs: [{ ...initial.runs[0]!, status: "completed" as const, artifact_available: true }] };
 const work = creationFixture();
 const completed = { ...pending, creation_document: videoCreationDocumentSchema.parse({ ...work, id: "work", revision: 2, artifacts: [...work.artifacts, { id: "final", revision: 0, kind: "video", digest: final.digest, content: final, dependencies: [] }] }) };
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(initial).mockResolvedValueOnce(pending).mockResolvedValue(completed);
 const effect = vi.fn(async () => { throw Error("unexpected effect"); });
 const api = { get, subscribe: () => () => undefined, send: effect, approve: effect, generate: effect } as unknown as TaskSessionApi;
 let terminal!: (event: TaskEvent) => void;
 const subscribe = vi.fn<OnePixApi["task"]["subscribe"]>((_id, listener) => { terminal = listener; return () => undefined; });
 const tasks = { subscribe };
 const { result } = renderHook(() => useTaskSession(api, ID, true, tasks));
 await waitFor(() => expect(result.current.detail).toBeDefined());
 expect(subscribe).toHaveBeenCalledWith(task, expect.any(Function));
 vi.useFakeTimers();
 const event: TaskEvent = { event_type: "completed", action: "Completed", progress: 1, output: { final_video: final } };
 await act(async () => terminal(event));
 expect(get).toHaveBeenCalledTimes(2);
 await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
 expect(result.current.detail?.creation_document?.artifacts.at(-1)?.content).toEqual(final);
 expect(get).toHaveBeenCalledTimes(3);
 await act(async () => { terminal(event); await vi.advanceTimersByTimeAsync(10000); });
 expect(get).toHaveBeenCalledTimes(3);
 expect(effect).not.toHaveBeenCalled();
});

it("bounds terminal refreshes and preserves explicit read recovery when final adoption remains unavailable", async () => {
 const task = `task_${"c".repeat(26)}` as const;
 const final = artifactRefSchema.parse({ schema_version: 1, task_id: task, id: `art_${"d".repeat(26)}`, kind: "video", digest: "e".repeat(64) });
 const current = { ...detail(), runs: [{ task_id: task, ordinal: 1, selected: true, status: "completed" as const, artifact_available: true, updated_at: detail().updated_at }] };
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValue(current);
 const effect = vi.fn(async () => current);
 const api = { get, subscribe: () => () => undefined, send: effect } as unknown as TaskSessionApi;
 let terminal!: (event: TaskEvent) => void;
 const subscribe = vi.fn<OnePixApi["task"]["subscribe"]>((_id, listener) => { terminal = listener; return () => undefined; });
 const tasks = { subscribe };
 const { result } = renderHook(() => useTaskSession(api, ID, true, tasks));
 await waitFor(() => expect(result.current.detail).toBeDefined());
 expect(subscribe).toHaveBeenCalledWith(task, expect.any(Function));
 vi.useFakeTimers();
 await act(async () => { terminal({ event_type: "completed", action: "Completed", progress: 1, output: { final_video: final } }); await vi.runAllTimersAsync(); });
 expect(get).toHaveBeenCalledTimes(13);
 expect(result.current.error?.code).toBe("refresh_required");
 await act(async () => { await result.current.run("sending", effect); });
 expect(effect).not.toHaveBeenCalled();
});

it("stops an old terminal refresh when another task replaces the current view", async () => {
 const task = `task_${"c".repeat(26)}` as const, nextId = `task_session_${"b".repeat(26)}` as const;
 const final = artifactRefSchema.parse({ schema_version: 1, task_id: task, id: `art_${"d".repeat(26)}`, kind: "video", digest: "e".repeat(64) });
 const initial = { ...detail(), runs: [{ task_id: task, ordinal: 1, selected: true, status: "running" as const, artifact_available: false, updated_at: detail().updated_at }] };
 const blocked = deferred<TaskSessionDetailViewV1>();
 const get = vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(initial).mockImplementationOnce(() => blocked.promise).mockResolvedValue({ ...detail(), task_session_id: nextId });
 const api = { get, subscribe: () => () => undefined } as unknown as TaskSessionApi;
 const dispose = vi.fn();
 let terminal!: (event: TaskEvent) => void;
 const tasks = { subscribe: vi.fn<OnePixApi["task"]["subscribe"]>((_id, listener) => { terminal = listener; return dispose; }) };
 const { result, rerender } = renderHook(({ id }) => useTaskSession(api, id, true, tasks), { initialProps: { id: ID } });
 await waitFor(() => expect(result.current.detail).toBeDefined());
 expect(tasks.subscribe).toHaveBeenCalledWith(task, expect.any(Function));
 await act(async () => terminal({ event_type: "completed", action: "Completed", progress: 1, output: { final_video: final } }));
 expect(get).toHaveBeenCalledTimes(2);
 rerender({ id: nextId });
 await waitFor(() => expect(result.current.detail?.task_session_id).toBe(nextId));
 vi.useFakeTimers();
 await act(async () => { blocked.resolve(detail(2)); await vi.advanceTimersByTimeAsync(10000); });
 expect(get).toHaveBeenCalledTimes(3);
 expect(result.current.detail?.task_session_id).toBe(nextId);
 expect(dispose).toHaveBeenCalledTimes(1);
 expect(vi.getTimerCount()).toBe(0);
});

it("does not return an old mutation result after the task changes",async()=>{
 const old=deferred<TaskSessionDetailViewV1>(),nextId=`task_session_${"b".repeat(26)}`;
 const get=vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(detail()).mockResolvedValue({...detail(3),task_session_id:nextId});
 const api={get,subscribe:()=>()=>undefined} as unknown as TaskSessionApi;
 const {result,rerender}=renderHook(({id})=>useTaskSession(api,id,true),{initialProps:{id:ID}});
 await waitFor(()=>expect(result.current.operation).toBeUndefined());
 let pending!:ReturnType<typeof result.current.run>;await act(async()=>{pending=result.current.run("sending",()=>old.promise);});
 rerender({id:nextId});await waitFor(()=>expect(result.current.detail?.task_session_id).toBe(nextId));
 let returned:TaskSessionDetailViewV1|undefined;await act(async()=>{old.resolve(detail(2));returned=await pending;});
 expect(returned).toBeUndefined();expect(result.current.detail?.task_session_id).toBe(nextId);expect(get).toHaveBeenCalledTimes(2);
});
it("returns the current accepted detail when an older mutation response arrives after a subscription",async()=>{
 const response=deferred<TaskSessionDetailViewV1>();let receive!:(event:TaskSessionSubscriptionEventV1)=>void;
 const api={get:vi.fn(async()=>detail()),subscribe:(_id:string,next:typeof receive)=>{receive=next;return()=>undefined;}} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));await waitFor(()=>expect(result.current.operation).toBeUndefined());
 let pending!:ReturnType<typeof result.current.run>;await act(async()=>{pending=result.current.run("sending",()=>response.promise);});
 await act(async()=>{receive({schema_version:1,task_session_id:ID,detail:detail(3)} as TaskSessionSubscriptionEventV1);});
 let returned:TaskSessionDetailViewV1|undefined;await act(async()=>{response.resolve(detail(2));returned=await pending;});
 expect(returned).toBe(result.current.detail);expect(returned?.creation?.aggregate_revision).toBe(3);
});
it("rejects a page from another task before accepting its details",async()=>{
 const get=vi.fn(async()=>({...detail(),task_session_id:`task_session_${"b".repeat(26)}`}));
 const api={get,subscribe:()=>()=>undefined} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));await waitFor(()=>expect(result.current.error?.code).toBe("refresh_required"));
 expect(result.current.detail).toBeUndefined();expect(result.current.error?.code).toBe("refresh_required");expect(get).toHaveBeenCalledOnce();
});
it("rejects a repeated conversation cursor without accepting a partial snapshot",async()=>{
 const get=vi.fn<TaskSessionApi["get"]>().mockResolvedValue(partial(detail()));
 const api={get,subscribe:()=>()=>undefined} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));await waitFor(()=>expect(result.current.error?.code).toBe("refresh_required"));
 expect(result.current.detail).toBeUndefined();expect(result.current.error?.code).toBe("refresh_required");expect(get).toHaveBeenCalledTimes(2);
});
it("restarts a paged read when its aggregate revision changes",async()=>{
 const latest=detail(2),get=vi.fn<TaskSessionApi["get"]>().mockResolvedValueOnce(partial(detail())).mockResolvedValueOnce({...latest,conversation:latest.conversation.slice(50)}).mockResolvedValueOnce(partial(latest)).mockResolvedValueOnce({...latest,conversation:latest.conversation.slice(50)});
 const api={get,subscribe:()=>()=>undefined} as unknown as TaskSessionApi;
 const {result}=renderHook(()=>useTaskSession(api,ID,true));await waitFor(()=>expect(result.current.operation).toBeUndefined());
 expect(result.current.detail?.creation?.aggregate_revision).toBe(2);expect(result.current.detail?.conversation).toHaveLength(101);expect(get).toHaveBeenCalledTimes(4);
});

it("requests the newest conversation window without walking earlier pages", async () => {
  const {loadCompleteTaskSession} = await import("../../src/renderer/src/hooks/useTaskSession.js");
  const page = {...detail(), conversation_previous_cursor:1, conversation:detail().conversation.slice(1)};
  const get = vi.fn().mockResolvedValue(page);
  const result = await loadCompleteTaskSession({get} as unknown as TaskSessionApi, ID, () => true);
  expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({conversation_latest:true}));
  expect(result.conversation_previous_cursor).toBe(1);
  expect(result.conversation[0]?.sequence).toBe(1);
});

it("prepends an older page without mutating the live conversation or duplicating messages", async () => {
  const {useEarlierConversation} = await import("../../src/renderer/src/features/tasks/useEarlierConversation.js");
  const page = {...detail(),conversation_previous_cursor:100,conversation:detail().conversation.slice(100)};
  const get = vi.fn(async () => ({...detail(),conversation:detail().conversation.slice(0,100)}));
  const {result,rerender} = renderHook((current)=>useEarlierConversation({get} as unknown as TaskSessionApi,current,null),
    {initialProps:page});
  await act(()=>result.current.load());
  expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({task_session_id:ID,conversation_before_sequence:100}));
  expect(result.current.conversation).toHaveLength(101);
  expect(result.current.more).toBe(false);
  expect(page.conversation).toHaveLength(1);
  rerender({...page,task_session_id:"other", conversation:[]});
  expect(result.current.conversation).toHaveLength(0);
});
