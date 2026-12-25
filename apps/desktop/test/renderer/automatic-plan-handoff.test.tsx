// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskSessionDetailViewV1, TaskSessionSubscriptionEventV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import type { OnePixApi } from "../../src/preload/api.js";
import { automaticPlanningClaim } from "../../src/renderer/src/features/tasks/automatic-plan-handoff.js";
import { TaskSessionRoute } from "../../src/renderer/src/features/tasks/TaskSessionRoute.js";
import { NewAgentTaskComposer } from "../../src/renderer/src/features/tasks/NewAgentTaskComposer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { taskResourceApi } from "../task-resource-fixtures.js";

vi.mock("../../src/renderer/src/hooks/useAgentSession.js", () => ({ useAgentSession: () => ({ availability: { available: true, capability_catalog: [{ alias: "Studio", capabilities: ["text"], planning_capability: "supported", supports_structured_json: true, model_display_name: "Planning", model_id: "planning-model", profile_id: `provider_profile_${"a".repeat(26)}`, provider_display_name: "Studio", provider_id: "studio" }], capability_defaults: {}, planning_default: { model_id: "planning-model", profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "studio" } } }) }));
afterEach(cleanup);
const ID = `task_session_${"p".repeat(26)}` as TaskSessionId;
const timestamp = "2026-10-26T00:00:00.000Z";
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(accept => { resolve = accept; }); return { promise, resolve }; }
function initial(id = ID): TaskSessionDetailViewV1 {
  return { schema_version: 1, task_session_id: id, created_at: timestamp, updated_at: timestamp, revision: 1, display_title: "Character film", kind: "agent", phase: "conversing", output_policy: "global", runs: [], agent_attempt_ids: [], agent_composition: { schema_version: 3, source_selections: { knowledge: [], skills: [] } }, creation_intent_required: false, creation_readiness: { schema_version: 1, status: "ready", issues: [] }, creation: { schema_version: 2, task_session_id: id, creation_id: "work_character", aggregate_revision: 2, document_revision: 0, current_stage: "brief", current_mode: "plan_review", phase: "working", recoverable_status: { code: "awaiting_plan_approval", label: "Plan approval required" }, artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } }, conversation: [{ schema_version: 1, task_session_id: id, event_id: `task_session_event_${"a".repeat(26)}`, sequence: 0, timestamp, payload: { type: "user.message", message: "Research the character, save its image and make a five-second video" } }] };
}
function ready(current: TaskSessionDetailViewV1): TaskSessionDetailViewV1 {
  const sequence = Math.max(...current.conversation.map(event => event.sequence), -1) + 1;
  return { ...current, phase: "conversing", revision: current.revision + 1, conversation: [...current.conversation, { schema_version: 1, task_session_id: current.task_session_id, event_id: `task_session_event_${"b".repeat(26)}`, sequence, timestamp, payload: { type: "assistant.reply", decision: "plan", message: "The character image is saved; the video brief is ready.", rolling_summary: "Character film", rolling_summary_revision: 1 } }] };
}
function fixture(value = initial()) {
  let current = value, sequence = 0;
  const listeners = new Set<(event: TaskSessionSubscriptionEventV1) => void>();
  const generate = vi.fn<OnePixApi["taskSession"]["generate"]>(async () => { current = { ...current, phase: "planning", revision: current.revision + 1 }; return current; });
  const send = vi.fn<OnePixApi["taskSession"]["send"]>(async () => current);
  const approve = vi.fn();
  const api = { agent: {}, project: { list: async () => [] }, taskResources: taskResourceApi(), taskSession: { generate, send, approve, get: vi.fn(async () => current), createAgent: vi.fn(async request => { current = { ...initial(request.task_session_id), conversation: [], phase: "draft" }; return current; }), subscribe: vi.fn((_id, listener) => { listeners.add(listener); return () => listeners.delete(listener); }) } } as unknown as OnePixApi;
  async function progress(row:TaskSessionDetailViewV1["conversation"][number]) {
    await act(async () => { for (const listener of listeners) listener({schema_version:1,task_session_id:row.task_session_id,timestamp,sequence:++sequence,progress:row}); });
  }
  return { api, generate, send, approve, progress, set(next: TaskSessionDetailViewV1) { current = next; }, current: () => current, async publish(next: TaskSessionDetailViewV1) { current = next; await act(async () => { for (const listener of listeners) listener({ schema_version: 1, task_session_id: next.task_session_id, timestamp, sequence: ++sequence, detail: next }); }); } };
}
function shell(children: React.ReactNode) { return <LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }} systemLanguages={["en-US"]}>{children}</LocaleProvider>; }

it("shows live thinking and linked tool progress, then folds work without duplicating the authoritative reply", async () => {
  const running = {...initial(),phase:"running" as const};
  const h=fixture(running);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByText("Agent is working", {}, {timeout:10_000});
  const history = within(screen.getByRole("log"));
  type Event=TaskSessionDetailViewV1["conversation"][number];
  function row(sequence:number,label:string,done:boolean,tool=false):Event {
    return {schema_version:1,task_session_id:ID,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,sequence,timestamp,
      creation:{event_id:`record${sequence}`,stage:"brief",document_revision:0,...(tool?{action_event_id:"record3"}:{request_event_id:"record1"})},
      payload:{type:"creation.stage",status:done?"completed":"running",label,review:false,
        summary:{...(tool?{tool:"assets.query",operation:"command" as const}:{operation:"model" as const}),facts:[]}}};
  }
  const steps=[row(1,"Model request started",false),row(2,"Model response received",true),row(3,"Action started",false,true),row(4,"Action completed",true,true)];
  await h.progress({...steps[0]!,task_session_id:`task_session_${"z".repeat(26)}`});
  expect(history.queryByText("Thinking")).toBeNull();
  await h.progress(steps[0]!);
  expect(await history.findByText("Thinking")).toBeDefined();
  expect(screen.queryByText("Agent is working")).toBeNull();
  for(const next of [steps[1]!,steps[2]!,steps[2]!]) await h.progress(next);
  expect(history.queryByText("Thinking")).toBeNull();
  expect(screen.getAllByText(/assets\.query/u)).toHaveLength(1);
  expect(h.api.taskSession.get).toHaveBeenCalledTimes(1);
  await h.progress(steps[3]!);
  const reply:Event={...running.conversation[0]!,sequence:5,event_id:`task_session_event_${"e".repeat(26)}`,
    creation:{event_id:"note5",stage:"brief",document_revision:0},
    payload:{type:"assistant.reply",message:"Work ready",decision:"continue",rolling_summary:"Work ready",rolling_summary_revision:1}};
  await h.progress(reply);
  expect(history.getAllByText("Work ready")).toHaveLength(1);
  expect(h.generate).not.toHaveBeenCalled();
  await h.publish({...running,phase:"conversing",revision:2,conversation:[...running.conversation,...steps,reply]});
  await h.progress(steps[0]!);
  expect(screen.getAllByText("Work ready")).toHaveLength(1);
  expect(history.queryByText("Thinking")).toBeNull();
  const group=screen.getByRole("button",{name:/Process details · 2 steps/u});
  expect(group.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(group);
  expect(screen.getAllByText(/assets\.query/u)).toHaveLength(1);
  expect(h.generate).not.toHaveBeenCalled();
});

it("folds earlier work once a later step starts without hiding the intermediate reply", async () => {
  const running={...initial(),phase:"running" as const};
  const h=fixture(running);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByText("Agent is working", {}, {timeout:10_000});
  const base=running.conversation[0]!;
  await h.publish({...running,revision:2,conversation:[base,
    {...base,sequence:1,event_id:"step1",payload:{type:"creation.stage",label:"Action completed",review:false,status:"completed"}},
    {...base,sequence:2,event_id:"note",payload:{type:"assistant.reply",message:"I found the scene.",decision:"continue",rolling_summary:"Scene",rolling_summary_revision:1}},
    {...base,sequence:3,event_id:"step2",payload:{type:"creation.stage",label:"Model request started",review:false,status:"running"}},
  ]});
  const log=within(screen.getByRole("log"));
  expect(log.getByText("I found the scene.")).toBeDefined();
  const groups=log.getAllByRole("button",{name:/Process details/u});
  expect(groups.map(x=>x.getAttribute("aria-expanded"))).toEqual(["false","true"]);
  expect(log.getByText("Thinking")).toBeDefined();
});

it("hands a durable early acknowledgement to planning only after a later complete ready subscription", async () => {
  const h = fixture(), ack = deferred<TaskSessionDetailViewV1>(), planning = deferred<TaskSessionDetailViewV1>();
  h.send.mockImplementation(() => ack.promise); h.generate.mockImplementation(() => planning.promise);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await pasteDraft(await screen.findByRole("textbox", { name: "Message" }, { timeout: 10_000 }), "Continue with the requested character video");
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Start" })); await waitFor(() => expect(h.send).toHaveBeenCalledOnce());
  const running = { ...initial(), revision: 2, phase: "running" as const };
  await act(async () => { h.set(running); ack.resolve(running); });
  expect(h.generate).not.toHaveBeenCalled();
  await screen.findByText("Agent is working");
  expect(screen.queryByText("Generating deliverables")).toBeNull();
  const completed = ready(running); await h.publish(completed);
  await waitFor(() => expect(h.generate).toHaveBeenCalledOnce());
  await h.publish({ ...completed }); await h.publish({ ...completed });
  expect(h.generate).toHaveBeenCalledOnce(); expect(h.approve).not.toHaveBeenCalled();
  await act(async () => planning.resolve({ ...completed, phase: "planning" }));
});

it("shares one original Generate between initial composer, route subscriptions and duplicate ready delivery", async () => {
  const h = fixture(), reply = deferred<TaskSessionDetailViewV1>(), planning = deferred<TaskSessionDetailViewV1>();
  h.send.mockImplementation(() => reply.promise); h.generate.mockImplementation(() => planning.promise);
  function Entry() { const [id, setId] = useState<TaskSessionId>(); return <><NewAgentTaskComposer api={h.api} onCreated={setId} utilityReady workspace={{ display_title: "Character film", output_policy: "global" }} />{id ? <TaskSessionRoute api={h.api} taskSessionId={id} utilityReady /> : null}</>; }
  render(shell(<Entry />));
  await pasteDraft(await screen.findByRole("textbox", { name: "Describe what you want to create" }), "Create the requested character video");
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Start" })); await waitFor(() => expect(h.send).toHaveBeenCalledOnce());
  await screen.findByRole("textbox", { name: "Message" });
  const completed = ready({ ...h.current(), conversation: initial(h.current().task_session_id).conversation });
  await h.publish(completed); await waitFor(() => expect(h.generate).toHaveBeenCalledOnce());
  const original = h.generate.mock.calls[0]![0];
  await act(async () => reply.resolve(completed));
  await h.publish({ ...completed });
  expect(h.generate).toHaveBeenCalledOnce(); expect(h.generate.mock.calls[0]![0]).toEqual(original); expect(h.approve).not.toHaveBeenCalled();
  await act(async () => planning.resolve({ ...completed, phase: "planning" }));
});

it("plans an unconsumed ready reply after opening a saved task without resending its message", async () => {
  const h = fixture(ready(initial()));
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await waitFor(() => expect(h.generate).toHaveBeenCalledOnce());
  expect(h.send).not.toHaveBeenCalled(); expect(h.approve).not.toHaveBeenCalled();
});

it("uses the host's original planning request even when the ready reply is on another page", async () => {
  const request = { schema_version: 1 as const, task_session_id: ID, expected_revision: 1, idempotency_key: `task_session_operation_${"k".repeat(26)}` };
  const detail = { ...initial(), conversation_next_cursor: 0, creation_planning_ready: { reply_sequence: 83, user_event_id: "latest-user-message", request } };
  const h = fixture(detail);
  const claim = automaticPlanningClaim(h.api.taskSession, detail, { expectedTaskSessionId: ID });
  expect(claim?.request).toEqual(request);
  expect(automaticPlanningClaim(h.api.taskSession, detail, { expectedTaskSessionId: ID })).toBe(claim);
  await claim?.start();
  expect(h.generate).toHaveBeenCalledExactlyOnceWith(request);
  expect(h.approve).not.toHaveBeenCalled();
  expect(automaticPlanningClaim(h.api.taskSession, { ...ready(initial()), creation_planning_ready: null }, { expectedTaskSessionId: ID })).toBeUndefined();
});

function authorizedPlanningRetry() {
  const current = initial();
  const original_request = { schema_version: 1 as const, task_session_id: ID, expected_revision: 0, idempotency_key: `task_session_operation_${"f".repeat(26)}` };
  const request = { ...original_request, expected_revision: current.revision, idempotency_key: `task_session_operation_${"r".repeat(26)}` };
  const detail = {
    ...current,
    planning_failure: { schema_version: 1 as const, agent_session_id: `agt_${"a".repeat(32)}`, original_request, error: { code: "invalid_model_output" as const, retryable: false } },
    creation_planning_ready: null,
    creation_planning_retry: { sequence: 12, request },
  };
  return { detail, request };
}

it("hands a persisted Continue retry to a fresh Generate once while keeping the old failure", async () => {
  const { detail, request } = authorizedPlanningRetry();
  const h = fixture(detail);
  const claim = automaticPlanningClaim(h.api.taskSession, detail, { expectedTaskSessionId: ID, afterSequence: 11 });
  expect(claim?.request).toEqual(request);
  expect(automaticPlanningClaim(h.api.taskSession, { ...detail }, { expectedTaskSessionId: ID })).toBe(claim);
  await Promise.all([claim!.start(), claim!.start()]);
  expect(h.generate).toHaveBeenCalledExactlyOnceWith(request);
  expect(h.approve).not.toHaveBeenCalled();
});

it("refuses stale or out-of-scope Continue retry claims without falling back to an old planning reply", () => {
  const { detail } = authorizedPlanningRetry();
  const h = fixture(detail);
  const opts = { expectedTaskSessionId: ID };
  const active: TaskSessionDetailViewV1["runs"][number] = { task_id: "task_running", ordinal: 1, selected: true, status: "running", artifact_available: false, updated_at: timestamp };
  const other = `task_session_${"q".repeat(26)}`;
  expect(automaticPlanningClaim(h.api.taskSession, detail, { ...opts, afterSequence: 12 })).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, detail, { ...opts, management: true })).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, { ...detail, revision: 2 }, opts)).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, { ...detail, runs: [active] }, opts)).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, { ...detail, creation_conversation_only_available: true }, opts)).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, { ...detail, creation_planning_retry: { ...detail.creation_planning_retry, request: { ...detail.creation_planning_retry.request, task_session_id: other } } }, opts)).toBeUndefined();
  expect(h.generate).not.toHaveBeenCalled();
});

it.each(["maintenance", "collaboration", "newer-user", "unknown", "cancelled", "later-failure", "no-progress", "rejected-plan", "planning-failure", "planning-observation", "direct", "review"])("does not auto-plan a saved %s boundary", async kind => {
  let current = ready(initial());
  if (kind === "collaboration") current.conversation[0] = { ...current.conversation[0]!, payload: { type: "user.message", message: "@director#panel.1 What would you change in the plan?" } };
  if (kind === "maintenance") current.conversation[0] = { ...current.conversation[0]!, payload: { type: "user.message", message: "Save this as a global asset" } };
  if (kind === "newer-user") current.conversation.push({ ...current.conversation[0]!, sequence: 2, event_id: `task_session_event_${"c".repeat(26)}`, payload: { type: "user.message", message: "Which formats are available?" } });
  if (kind === "unknown") current.creation!.recoverable_status = { code: "model_result_unknown", label: "Model result unknown" };
  if(kind==="no-progress")current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"j".repeat(26)}`,sequence:10,payload:{type:"system.notice",notice:"creation_no_progress",code:"repeated_success_no_progress"}});
  if(kind==="planning-observation")current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"j".repeat(26)}`,sequence:10,payload:{type:"system.notice",notice:"planning_failed"}});
  if (kind === "cancelled") current.conversation.push({ ...current.conversation[0]!, sequence: 2, event_id: `task_session_event_${"c".repeat(26)}`, payload: { type: "creation.stage", status: "cancelled", label: "Creation cancelled", review: false } });
  if (kind === "later-failure") current.conversation.push({ ...current.conversation[0]!, sequence: 2, event_id: `task_session_event_${"c".repeat(26)}`, payload: { type: "assistant.failure", stage: "conversation", code: "WORKFLOW_FAILED", retryable: true } });
  if (kind === "rejected-plan") current.conversation.push({ ...current.conversation[0]!, sequence: 2, event_id: `task_session_event_${"c".repeat(26)}`, payload: { type: "plan.linked", agent_session_id: `agt_${"c".repeat(32)}`, request_sequence: 1 } });
  if (kind === "planning-failure") { current.agent_attempt_ids = [`agt_${"c".repeat(32)}`]; current.planning_failure = { schema_version: 1, agent_session_id: current.agent_attempt_ids[0]!, original_request: { schema_version: 1, task_session_id: ID, expected_revision: 1, idempotency_key: `task_session_operation_${"c".repeat(26)}` }, error: { code: "internal_error", retryable: true } }; }
  if (kind === "direct") current.creation!.current_mode = "direct";
  if (kind === "review") current.creation!.pending_review = { id: "review_current", stage: "script", document_revision: 0, artifacts: { items: [], offset: 0, total_count: 0 } };
  const h = fixture(current);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByRole("textbox", { name: "Message" });
  expect(h.generate).not.toHaveBeenCalled(); expect(h.approve).not.toHaveBeenCalled();
});

it("does not replan an approved working flow when a current ready reply has no displayed plan pointer", async () => {
  const current = ready(initial());
  current.creation!.recoverable_status = { code: "working", label: "Creation in progress" };
  current.conversation[current.conversation.length - 1] = { ...current.conversation.at(-1)!, creation: { event_id: "native-ready-approved", document_revision: 0, stage: "brief" } };
  const h = fixture(current);
  expect(automaticPlanningClaim(h.api.taskSession, current, { expectedTaskSessionId: ID })).toBeUndefined();
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByRole("textbox", { name: "Message" });
  expect(h.generate).not.toHaveBeenCalled();
  expect(h.approve).not.toHaveBeenCalled();
});

it("retains deliverable generation status for an actual selected running pipeline", async () => {
  const current = { ...initial(), phase: "running" as const, runs: [{ task_id: "task_real_pipeline", selected: true, status: "running" as const, ordinal: 1, artifact_available: false, updated_at: timestamp }] } as TaskSessionDetailViewV1;
  const h = fixture(current);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByText("Generating deliverables");
  expect(screen.queryByText("Agent is working")).toBeNull();
});

it("recovers an uncertain automatic claim through conversation with its exact original request after reopen", async () => {
  const h = fixture(ready(initial()));
  h.generate.mockRejectedValueOnce(Error("response lost"));
  const first = render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await waitFor(() => expect(h.generate).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "重试原操作" })).toBeNull();
  const original = h.generate.mock.calls[0]![0];
  first.unmount();
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  const input = await screen.findByRole("textbox", { name: "Message" });
  expect(screen.queryByRole("button", { name: "重试原操作" })).toBeNull();
  expect(h.generate).toHaveBeenCalledOnce();
  await pasteDraft(input, "Retry the original operation");
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
  expect(h.generate.mock.calls[1]![0]).toEqual(original);
  await waitFor(() => expect(h.send).toHaveBeenCalledOnce());
  expect(h.send.mock.calls[0]![0]).toMatchObject({message:"Retry the original operation",recovery_control:{original_operation_id:original.idempotency_key}});
  expect(h.approve).not.toHaveBeenCalled();
});

it("bounds settled readiness claims while keeping consumed host proofs and uncertain original identities authoritative", async () => {
  const firstDetail = ready(initial()), h = fixture(firstDetail);
  const hostRevisions = new Map<string, number>();
  let providerCalls = 0;
  h.generate.mockImplementation(async request => {
    if (request.expected_revision !== (hostRevisions.get(request.task_session_id) ?? 2)) throw Object.assign(Error("conflict"), { code: "conflict" });
    hostRevisions.set(request.task_session_id, request.expected_revision + 1); providerCalls++;
    return { ...initial(request.task_session_id), phase: "planning", planning_request: request };
  });
  const first = automaticPlanningClaim(h.api.taskSession, firstDetail, { expectedTaskSessionId: ID })!;
  await first.start();
  const uncertainDetail = ready(initial(`task_session_${"u".repeat(26)}` as TaskSessionId));
  h.generate.mockRejectedValueOnce(Error("response lost"));
  const uncertain = automaticPlanningClaim(h.api.taskSession, uncertainDetail, { expectedTaskSessionId: uncertainDetail.task_session_id })!;
  await expect(uncertain.start()).rejects.toThrow();
  for (let index = 0; index < 65; index++) {
    const current = ready(initial(`task_session_${index.toString(36).padStart(26, "a")}` as TaskSessionId));
    await automaticPlanningClaim(h.api.taskSession, current, { expectedTaskSessionId: current.task_session_id })!.start();
  }
  const evicted = automaticPlanningClaim(h.api.taskSession, firstDetail, { expectedTaskSessionId: ID })!;
  expect(evicted).not.toBe(first);
  expect(evicted.request.expected_revision).toBe(firstDetail.revision);
  const priorProviderCalls = providerCalls;
  await expect(evicted.start()).rejects.toMatchObject({ code: "conflict" });
  expect(providerCalls).toBe(priorProviderCalls);
  expect(automaticPlanningClaim(h.api.taskSession, uncertainDetail, { expectedTaskSessionId: uncertainDetail.task_session_id })).toBe(uncertain);
  expect(automaticPlanningClaim(h.api.taskSession, { ...firstDetail, phase: "planning", planning_request: first.request }, { expectedTaskSessionId: ID })).toBeUndefined();
  const consumed = { ...firstDetail, conversation: [...firstDetail.conversation, { ...firstDetail.conversation[0]!, sequence: 2, event_id: `task_session_event_${"c".repeat(26)}`, payload: { type: "plan.linked" as const, agent_session_id: `agt_${"c".repeat(32)}`, request_sequence: 1 } }] };
  expect(automaticPlanningClaim(h.api.taskSession, consumed, { expectedTaskSessionId: ID })).toBeUndefined();
  const beforeRetry = h.generate.mock.calls.length;
  await expect(uncertain.start()).rejects.toThrow();
  expect(h.generate).toHaveBeenCalledTimes(beforeRetry);
  await uncertain.retry();
  expect(h.generate.mock.calls.at(-1)![0]).toEqual(uncertain.request);
});

it("bounds active claims without evicting unknown original requests or dispatching a replacement", async () => {
  const h = fixture();
  const pending = deferred<void>();
  h.generate.mockImplementation(async request => { await pending.promise; return { ...initial(request.task_session_id), phase: "planning", planning_request: request }; });
  const firstDetail = ready(initial()), first = automaticPlanningClaim(h.api.taskSession, firstDetail, { expectedTaskSessionId: ID })!;
  const waiting = [first.start()];
  for (let index = 0; index < 63; index++) {
    const current = ready(initial(`task_session_${index.toString(36).padStart(26, "v")}` as TaskSessionId));
    waiting.push(automaticPlanningClaim(h.api.taskSession, current, { expectedTaskSessionId: current.task_session_id })!.start());
  }
  const extra = ready(initial(`task_session_${"z".repeat(26)}` as TaskSessionId));
  expect(automaticPlanningClaim(h.api.taskSession, extra, { expectedTaskSessionId: extra.task_session_id })).toBeUndefined();
  expect(automaticPlanningClaim(h.api.taskSession, firstDetail, { expectedTaskSessionId: ID })).toBe(first);
  await act(async () => pending.resolve(undefined));
  await Promise.all(waiting);
  expect(h.generate).toHaveBeenCalledTimes(64);
});

it.each(["unchanged", "edited document", "changed stage", "inconsistent loaded document"])("binds native readiness to its current creation provenance: %s", async kind => {
  const current = ready(initial());
  current.conversation[current.conversation.length - 1] = { ...current.conversation.at(-1)!, creation: { event_id: "native-ready", document_revision: 0, stage: "brief" } };
  if (kind === "edited document") { current.creation!.document_revision = 1; current.creation_document = { ...creationFixture(), revision: 1 }; }
  if (kind === "changed stage") current.creation!.current_stage = "script";
  if (kind === "inconsistent loaded document") current.creation_document = { ...creationFixture(), revision: 1 };
  const h = fixture(current);
  render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady />));
  await screen.findByRole("textbox", { name: "Message" });
  if (kind === "unchanged") await waitFor(() => expect(h.generate).toHaveBeenCalledOnce());
  else expect(h.generate).not.toHaveBeenCalled();
  expect(h.approve).not.toHaveBeenCalled();
});


it("persists a recovery instruction once and retries only its record after the original action succeeds",async()=>{
 const h=fixture(ready(initial()));
 h.generate.mockRejectedValueOnce(Error("original response lost"));
 h.generate.mockImplementationOnce(async()=>{const next={...h.current(),phase:"awaiting_approval" as const};h.set(next);return next;});
 let loseRecord=true;
 h.send.mockImplementation(async request=>{
   if(!request.recovery_control)throw Error("Unexpected ordinary send");
   const current=h.current();
   const record={idempotency_key:request.idempotency_key,original_operation_id:request.recovery_control.original_operation_id,message:request.message,timestamp:request.recovery_control.sent_at??"2026-10-26T00:00:02.000Z",recorded_at:"2026-10-26T00:00:02.000Z",after_sequence:request.recovery_control.after_sequence};
   const next={...current,revision:current.revision+1,recovery_messages:current.recovery_messages??[record]};h.set(next);
   if(loseRecord){loseRecord=false;throw Error("record reply lost");}
   return next;
 });
 const rendered=render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady/>));
 await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 const input=screen.getByRole("textbox",{name:"Message"});await pasteDraft(input, "Retry the original operation");
 await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));fireEvent.click(screen.getByRole("button",{name:"Start"}));
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());await waitFor(()=>expect(input.textContent).toBe("Retry the original operation"));
 expect(input.hasAttribute("aria-disabled")).toBe(false);expect(h.generate).toHaveBeenCalledTimes(2);
 await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));fireEvent.click(screen.getByRole("button",{name:"Start"}));
 await waitFor(()=>expect(h.send).toHaveBeenCalledTimes(2));expect(h.send.mock.calls[1]![0]).toEqual(h.send.mock.calls[0]![0]);expect(h.generate).toHaveBeenCalledTimes(2);
 await waitFor(()=>expect(screen.getAllByText("Retry the original operation")).toHaveLength(1));
 expect(document.querySelector(`.agent-message--user time[datetime="${h.send.mock.calls[0]![0].recovery_control!.sent_at}"]`)).not.toBeNull();
 rendered.unmount();render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady/>));
 await screen.findByText("Retry the original operation");expect(h.generate).toHaveBeenCalledTimes(2);expect(h.approve).not.toHaveBeenCalled();
});


it("rebases only recovery-message CAS after an uncommitted conflict without replaying the recovered action",async()=>{
 const h=fixture(ready(initial()));h.generate.mockRejectedValueOnce(Error("original response lost"));
 h.generate.mockImplementationOnce(async()=>{const next={...h.current(),phase:"awaiting_approval" as const};h.set(next);return next;});
 let conflict=true;
 h.send.mockImplementation(async request=>{
   if(!request.recovery_control)throw Error("No ordinary request");
   if(conflict){conflict=false;await h.publish({...h.current(),revision:h.current().revision+1});throw Object.assign(Error("metadata advanced"),{code:"conflict",retryable:true});}
   const next={...h.current(),revision:h.current().revision+1,recovery_messages:[{idempotency_key:request.idempotency_key,original_operation_id:request.recovery_control.original_operation_id,message:request.message,timestamp:request.recovery_control.sent_at!,recorded_at:"2026-10-26T00:00:11.000Z",after_sequence:request.recovery_control.after_sequence}]};h.set(next);return next;
 });
 render(shell(<TaskSessionRoute api={h.api} taskSessionId={ID} utilityReady/>));await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
 const input=screen.getByRole("textbox",{name:"Message"});await pasteDraft(input, "Retry");await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));fireEvent.click(screen.getByRole("button",{name:"Start"}));
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());await waitFor(()=>expect(input.textContent).toBe("Retry"));await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));fireEvent.click(screen.getByRole("button",{name:"Start"}));
 await waitFor(()=>expect(h.send).toHaveBeenCalledTimes(2));expect(h.generate).toHaveBeenCalledTimes(2);
 const {expected_revision:firstRevision,...first}=h.send.mock.calls[0]![0],{expected_revision:secondRevision,...second}=h.send.mock.calls[1]![0];expect(secondRevision).toBeGreaterThan(firstRevision);expect(second).toEqual(first);expect(h.approve).not.toHaveBeenCalled();
});

it("hands off a ready reply after the exact pending tool operation settled, keeping a different unknown operation blocking",()=>{
 const value=initial(),base=value.conversation[0]!;
 for(const [index,status] of (["unknown","completed"] as const).entries()){
  const sequence=index+1;
  value.conversation.push({...base,sequence,event_id:`task_session_event_${String(sequence).repeat(26)}`,creation:{event_id:`source_${sequence}`,document_revision:0,stage:"brief",action_event_id:"action_search"},
   payload:{type:"creation.stage",label:status,status,review:false}});
 }
 const h=fixture(),complete=ready(value);
 expect(automaticPlanningClaim(h.api.taskSession,complete,{expectedTaskSessionId:ID})).toBeDefined();
 const latest=value.conversation[2]!;
 if(latest.payload.type!=="creation.stage")throw Error("expected original operation status");
 latest.payload.status="running";
 expect(automaticPlanningClaim(h.api.taskSession,ready(value),{expectedTaskSessionId:ID})).toBeUndefined();
 latest.payload.status="completed";
 latest.creation!.action_event_id="different_search";
 expect(automaticPlanningClaim(h.api.taskSession,ready(value),{expectedTaskSessionId:ID})).toBeUndefined();
});
