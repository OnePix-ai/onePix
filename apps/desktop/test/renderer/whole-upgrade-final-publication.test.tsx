// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { taskSessionDetailViewSchema, type HistoryDetailV1, type TaskSessionDetailViewV1 } from "@onepix/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createTaskSessionApi } from "../../src/preload/task-session-api.js";
import type { OnePixApi } from "../../src/preload/api.js";
import type { IpcRendererPort } from "../../src/preload/ipc-renderer-port.js";
import { useTaskSession } from "../../src/renderer/src/hooks/useTaskSession.js";
import { TaskRunPanel } from "../../src/renderer/src/features/tasks/TaskRunPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const ID = `task_session_${"a".repeat(26)}`, OTHER = `task_session_${"b".repeat(26)}`, TASK = `task_${"c".repeat(26)}`;
const TIME = "2026-10-07T00:00:00.000Z";
afterEach(cleanup);
function detail(status: "running" | "completed" | "failed" = "running", id = ID): TaskSessionDetailViewV1 {
  return taskSessionDetailViewSchema.parse({
    schema_version: 1, task_session_id: id, kind: "agent", revision: status === "running" ? 1 : 2,
    created_at: TIME, updated_at: TIME, display_title: "Current composition", output_policy: "global",
    phase: status === "running" ? "running" : "conversing", agent_attempt_ids: [], conversation: [],
    runs: [{ task_id: TASK, ordinal: 1, selected: true, status, artifact_available: status === "completed", updated_at: TIME }],
    creation: { schema_version: 1, task_session_id: id, creation_id: "current-work", aggregate_revision: status === "running" ? 5 : 6,
      document_revision: status === "completed" ? 3 : 2, current_stage: "brief", current_mode: "direct",
      phase: status === "completed" ? "completed" : "working", recoverable_status: { code: status === "completed" ? "completed" : "working", label: status === "completed" ? "Creation completed" : "Creation in progress" },
      artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } },
  });
}
function fixture() {
  let receive!: (event: unknown) => void;
  let backend = detail();
  let historyAvailable = false;
  const invoke = vi.fn<IpcRendererPort["invoke"]>(async channel => {
    if (channel !== "task-session:get" && channel !== "task-session:subscribe") throw Error("unexpected_effect");
    return { ok: true, value: backend };
  });
  const taskSession = createTaskSessionApi({ invoke, subscribe: (_channel, listener) => { receive = listener; return () => undefined; } });
  const history = { get: vi.fn(async (id: string) => ({
    export_eligible: historyAvailable,
    summary: { status: historyAvailable ? "completed" : "running", task_id: id },
    ...(historyAvailable ? { final_media: { url: `onepix-media://history_media_${"d".repeat(26)}/${"e".repeat(64)}.mp4` } } : {}),
  } as unknown as HistoryDetailV1)) };
  const api = { history } as unknown as OnePixApi;
  function Surface() {
    const state = useTaskSession(taskSession, ID, true);
    return <><span data-testid="session-phase">{state.detail?.phase}</span><TaskRunPanel api={api} runs={state.detail?.runs ?? []} /></>;
  }
  render(<LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }} systemLanguages={["en-US"]}><Surface /></LocaleProvider>);
  return { invoke, history, setBackend(value: TaskSessionDetailViewV1) { backend = value; },
    publish(value: TaskSessionDetailViewV1) { receive({ schema_version: 1, task_session_id: value.task_session_id, sequence: value.revision, timestamp: TIME, detail: value }); },
    completeHistory() { historyAvailable = true; } };
}

it("requires matching session and history publication after backend completion before observing final video", async () => {
  const f = fixture();
  await screen.findByText("Final video unavailable");
  expect(f.history.get).toHaveBeenCalledExactlyOnceWith(TASK);
  // This is the original04 ordering boundary, not a claim that its callback eventually succeeded.
  f.setBackend(detail("completed")); f.completeHistory();
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByLabelText("Final video")).toBeNull();
  expect(screen.getByTestId("session-phase").textContent).toBe("running");
  await act(async () => f.publish(detail("completed")));
  await waitFor(() => expect(screen.getByLabelText("Final video").tagName).toBe("VIDEO"));
  expect(f.history.get).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("session-phase").textContent).toBe("conversing");
  expect(f.invoke.mock.calls.every(([channel]) => channel === "task-session:get" || channel === "task-session:subscribe")).toBe(true);
});

it("refuses a final publication belonging to another session", async () => {
  const f = fixture(); await screen.findByText("Final video unavailable");
  f.completeHistory(); await act(async () => f.publish(detail("completed", OTHER)));
  expect(screen.queryByLabelText("Final video")).toBeNull();
  expect(f.history.get).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("session-phase").textContent).toBe("running");
});

it("does not treat failed session publication without history media as final video", async () => {
  const f = fixture(); await screen.findByText("Final video unavailable");
  await act(async () => f.publish(detail("failed")));
  await waitFor(() => expect(f.history.get).toHaveBeenCalledTimes(2));
  expect(screen.queryByLabelText("Final video")).toBeNull();
  expect(screen.getByText("Final video unavailable")).toBeDefined();
});
