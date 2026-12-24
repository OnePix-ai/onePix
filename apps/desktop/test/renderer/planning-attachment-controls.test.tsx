// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useEffect } from "react";
import type { AgentApi } from "../../src/preload/agent-api.js";
import { useAgentSession } from "../../src/renderer/src/hooks/useAgentSession.js";
import { agentDocumentViewSchema, agentPlanRequestIpcSchema, agentSessionViewSchema } from "@onepix/contracts";

afterEach(cleanup);
const workspace = { display_title: "Plan", output_policy: "global" as const };
const owner = { owner_id: "original", owner_token: "a".repeat(64) };
const originalRequest = agentPlanRequestIpcSchema.parse({ workspace, request: {
  schema_version: 1, goal: "Use original", budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 1 },
  capability_requirements: [], constraints: {}, context_scopes: [{ kind: "user", id: "global" }],
  desired_artifact_kinds: ["video"], prompt_version: "1.0.0", skill_set_version: "1.0.0",
} });
const document = agentDocumentViewSchema.parse({
  document_id: "original.document", display_label: "Original source", scope: { kind: "user", id: "global" },
  source_sha256: "b".repeat(64), attachment: { owner, operation_id: "original_import", receipt_digest: "c".repeat(64) },
});

function api(recovery: object = {}) {
  const value = {
    availability: { available: false as const, reason: "agent_disabled" as const }, session: null,
    planning_recovery: { owner, imports: [], plans: [], ...recovery }, planning_states: [],
  };
  const port = {
    current: vi.fn<AgentApi["current"]>(async (_request?: Parameters<AgentApi["current"]>[0]) => value),
    importDocument: vi.fn(async (_request: Parameters<AgentApi["importDocument"]>[0]) => document),
    plan: vi.fn(async () => { throw Error("controlled unknown original"); }),
    removeDocument: vi.fn(async () => undefined),
    activityForTask: vi.fn(async () => null),
    approveAndStart: vi.fn(), cancel: vi.fn(), reject: vi.fn(), subscribe: vi.fn((_listener: Parameters<AgentApi["subscribe"]>[0]) => () => undefined),
  } satisfies AgentApi;
  return port;
}

test("renderer restores host controls without refs, selects only a current explicit receipt and removes it without deleting sources", async () => {
  const port = api({ imports: [{ operation_id: "original_import", status: "committed", kind: "file_picker", receipt_digest: "c".repeat(64), document }] });
  const hook = renderHook(() => useAgentSession(port, true, { planning: { workspace } }));
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  expect(port.current).toHaveBeenCalledWith({ planning: { workspace } });
  expect(hook.result.current.documents).toEqual([]);
  await act(async () => hook.result.current.addDocument(document));
  await act(async () => { await hook.result.current.plan(originalRequest); });
  expect(port.plan).toHaveBeenCalledWith(expect.objectContaining({ planning: {
    owner, plan_operation_id: expect.stringMatching(/^planning_plan_/u),
    receipts: [{ operation_id: "original_import", receipt_digest: "c".repeat(64) }],
  } }));
  await act(async () => { await hook.result.current.removeDocument(document.document_id); });
  expect(port.removeDocument).not.toHaveBeenCalled();
  expect(hook.result.current.documents).toEqual([]);
});

test("lost renderer refs recover pending import and unknown original plan by status only with zero new operations", async () => {
  const selection = {
    schema_version: 1 as const, owner_id: owner.owner_id, plan_operation_id: "original_plan",
    original_request_digest: "d".repeat(64), selection_digest: "e".repeat(64), scope: { kind: "global" as const }, receipts: [],
    host_request: { ...originalRequest, kind: "agent_plan" as const, schema_version: 1 as const, plan_operation_id: "original_plan" },
  };
  const port = api({ imports: [{ operation_id: "original_unknown_import", status: "pending", kind: "file_picker" }],
    plans: [{ plan_operation_id: "original_plan", status: "admitted", selection }],
  });
  const hook = renderHook(() => useAgentSession(port, true, { planning: { workspace } }));
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  await act(async () => { await hook.result.current.importDocument(); await hook.result.current.plan(originalRequest); });
  expect(port.importDocument).not.toHaveBeenCalled();
  expect(port.plan).not.toHaveBeenCalled();
  expect(port.current.mock.calls.every(call => JSON.stringify(call[0]) === JSON.stringify({ planning: { workspace } }))).toBe(true);
  expect(hook.result.current.documents).toEqual([]);
});

test("fresh explicit attachment action carries recovered owner and one original operation; retry of unknown never mints another", async () => {
  const port = api();
  port.importDocument.mockRejectedValue(Error("original import unknown"));
  const hook = renderHook(() => useAgentSession(port, true, { planning: { workspace } }));
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  await act(async () => { await hook.result.current.importDocument(); });
  expect(port.importDocument).toHaveBeenCalledWith({ workspace, owner, operation_id: expect.stringMatching(/^planning_import_/u) });
  await act(async () => { await hook.result.current.importDocument(); });
  expect(port.importDocument).toHaveBeenCalledTimes(1);
});

test("an existing explicit project reference waits for host recovery and is selected without another import", async () => {
  const port = api();
  const hook = renderHook(() => {
    const controller = useAgentSession(port, true, { planning: { workspace } });
    useEffect(() => controller.addDocument(document), [controller.addDocument]);
    return controller;
  });
  await waitFor(() => expect(hook.result.current.documents).toEqual([document]));
  expect(port.importDocument).not.toHaveBeenCalled();
});


test("scoped planner ignores foreign reconciliation and clears selected attachments on a real scope change", async () => {
  const port = api();
  let listener: Parameters<AgentApi["subscribe"]>[0] | undefined;
  port.subscribe.mockImplementation(next => { listener = next; return () => undefined; });
  const hook = renderHook(({ taskId }) => useAgentSession(port, true, { planning: { workspace, ...(taskId ? { task_session_id: taskId } : {}) } }), { initialProps: { taskId: undefined as string | undefined } });
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  await act(async () => hook.result.current.addDocument(document));
  expect(hook.result.current.documents).toEqual([document]);
  const foreign = agentSessionViewSchema.parse({ schema_version: 1, agent_session_id: `agt_${"f".repeat(32)}`, owner_token: `agt_owner_${"f".repeat(64)}`, revision: 0, status: "idle", created_at: "2026-09-30T00:00:00Z", updated_at: "2026-09-30T00:00:00Z" });
  await act(async () => listener?.({ schema_version: 1, current: { availability: { available: false, reason: "agent_disabled" }, session: foreign } }));
  expect(hook.result.current.session).toBeUndefined();
  hook.rerender({ taskId: `task_session_${"a".repeat(26)}` });
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  expect(hook.result.current.documents).toEqual([]);
  expect(port.plan).not.toHaveBeenCalled();
  expect(port.importDocument).not.toHaveBeenCalled();
});


test("known refused import clears the original pending UI control so a new explicit attachment can be selected", async () => {
  const port = api();
  let recovery: import("@onepix/contracts").AgentCurrentSessionValueV1["planning_recovery"] = { owner, imports: [], plans: [] };
  port.current.mockImplementation(async () => ({ availability: { available: false, reason: "agent_disabled" },
    session: null, planning_states: [], planning_recovery: recovery! }));
  let attempts = 0;
  port.importDocument.mockImplementation(async () => {
    attempts++;
    if (attempts === 1) {
      const request = port.importDocument.mock.calls.at(-1)![0];
      recovery = { owner, imports: [{ operation_id: request.operation_id, status: "failed",
        kind: "file_picker", failure: { schema_version: 1, code: "malformed_utf8" } }], plans: [] };
      throw Object.assign(Error("Original input was refused"), { code: "document_invalid" });
    }
    return document;
  });
  const hook = renderHook(() => useAgentSession(port, true, { planning: { workspace } }));
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  await act(async () => { await hook.result.current.importDocument(); });
  expect(hook.result.current.errorCode).toBe("document_invalid");
  expect(hook.result.current.documents).toEqual([]);
  await act(async () => { await hook.result.current.importDocument(); });
  expect(port.importDocument).toHaveBeenCalledTimes(2);
  expect(port.importDocument.mock.calls[0]).not.toEqual(port.importDocument.mock.calls[1]);
  expect(hook.result.current.documents).toEqual([document]);
});

test.each(["slow read", "scope change"])("isolates planning status polls during %s", async scenario => {
  const port = api();
  const state = await port.current();
  const delayed = Promise.withResolvers<typeof state>();
  const pending = Promise.withResolvers<never>();
  port.plan.mockImplementationOnce(() => pending.promise);
  const hook = renderHook(({ taskId }) => useAgentSession(port, true, {
    planning: { workspace, ...(taskId ? {task_session_id:taskId} : {}) },
  }), {initialProps:{taskId:undefined as string | undefined}});
  await waitFor(() => expect(hook.result.current.operation).toBeUndefined());
  vi.useFakeTimers();
  let plan: Promise<unknown> | undefined;
  try {
    await act(async () => { plan = hook.result.current.plan(originalRequest); });
    expect(hook.result.current.operation).toBe("planning");
    port.current.mockClear().mockImplementationOnce(() => delayed.promise);
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(port.current).toHaveBeenCalledOnce();
    if (scenario === "slow read") {
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(port.current).toHaveBeenCalledOnce();
      await act(async () => delayed.resolve(state));
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(port.current.mock.calls.length).toBeGreaterThan(1);
      expect(port.current.mock.calls.length).toBeLessThanOrEqual(5);
    } else {
      // A -> B -> A still invalidates the original A response.
      await act(async () => hook.rerender({taskId:`task_session_${"a".repeat(26)}`}));
      await act(async () => hook.rerender({taskId:undefined}));
      const stale = agentSessionViewSchema.parse({
        schema_version:1,agent_session_id:`agt_${"e".repeat(32)}`,owner_token:`agt_owner_${"e".repeat(64)}`,
        revision:0,status:"idle",created_at:"2026-09-30T00:00:00Z",updated_at:"2026-09-30T00:00:00Z",
      });
      await act(async () => delayed.resolve({...state,session:stale}));
      expect(hook.result.current.session).toBeUndefined();
    }
  } finally {
    hook.unmount();
    delayed.resolve(state);
    pending.reject(Error("controlled plan cleanup"));
    await plan;
    vi.useRealTimers();
  }
});
