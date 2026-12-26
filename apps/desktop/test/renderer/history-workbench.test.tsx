// @vitest-environment happy-dom

import {
  agentActivitySnapshotViewSchema,
  historyDetailSchema,
  historyPageSchema,
  historyTaskSummarySchema,
  type AgentActivitySnapshotViewV1,
  type HistoryDetailV1,
} from "@onepix/contracts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { HistoryWorkbench } from
  "../../src/renderer/src/features/history/HistoryWorkbench.js";
import { HistoryPreviewPanel } from "../../src/renderer/src/features/history/HistoryPreviewPanel.js";

const NOW = "2026-08-28T01:00:00.000Z";
const FIRST_TASK = "task_history_agent_first";
const SECOND_TASK = "task_history_agent_second";
const FIRST_SESSION = `agt_${"a".repeat(32)}`;
const SECOND_SESSION = `agt_${"b".repeat(32)}`;

function summary(taskId: string) {
  return historyTaskSummarySchema.parse({
    completed_at: NOW,
    created_at: NOW,
    diagnostic_code: null,
    duration_seconds: 5,
    export_available: true,
    frame_count: 0,
    has_final_video: false,
    persistence_warning: false,
    pipeline_id: "standard",
    resumable: false,
    schema_version: 1,
    status: "completed",
    task_id: taskId,
    title: taskId === FIRST_TASK ? "First Agent task" : "Second Agent task",
    updated_at: NOW,
  });
}

function detail(taskId: string) {
  return historyDetailSchema.parse({
    delete_eligible: true,
    export_eligible: true,
    facts: [],
    frames: [],
    schema_version: 1,
    summary: summary(taskId),
    terminal_diagnostic: null,
    warnings: [],
  });
}

it("uses the granted frame URL in the lightbox, and drops the preview when switching tasks", async () => {
  const user=userEvent.setup();
  const url=`onepix-media://history_media_${"a".repeat(26)}/${"c".repeat(64)}.png`;
  const media = {url,expires_at:"2099-01-01T00:00:00Z"};
  const first={...detail(FIRST_TASK),frames:[{index:0,media_kind:"image",media}]} as HistoryDetailV1;
  const {rerender}=render(<HistoryPreviewPanel detail={first} onMediaFailure={vi.fn()}/>);
  await user.click(screen.getByRole("button",{name:"Enlarge Frame 1 preview"}));
  expect(within(screen.getByRole("dialog")).getByRole("img").getAttribute("src")).toBe(url);
  rerender(<HistoryPreviewPanel detail={detail(SECOND_TASK)} onMediaFailure={vi.fn()}/>);
  expect(screen.queryByRole("dialog")).toBeNull();
});

function page() {
  return historyPageSchema.parse({
    items: [summary(FIRST_TASK), summary(SECOND_TASK)],
    page: 1,
    page_size: 20,
    schema_version: 1,
    stats: {
      cancelled: 0,
      completed: 2,
      failed: 0,
      interrupted: 0,
      pending: 0,
      running: 0,
      schema_version: 1,
      total: 2,
    },
    total: 2,
    total_pages: 1,
  });
}

function activity(
  sessionId: string,
  count = 1,
): AgentActivitySnapshotViewV1 {
  const activities = Array.from({ length: count }, (_, index) => ({
    activity_id: index === 0 ? "activity_knowledge_retrieval" : "activity_plan_generation",
    agent_session_id: sessionId,
    detail: index === 0
      ? { retrieved_count: 0, retained_count: 0, cited_count: 0, citations: [] }
      : { request_count: 1 },
    duration_ms: 5,
    kind: index === 0 ? "knowledge_retrieval" : "plan_generation",
    schema_version: 1,
    sequence: index + 1,
    status: "completed",
    timestamp: NOW,
  }));
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities,
      agent_session_id: sessionId,
      last_sequence: count,
      schema_version: 1,
    },
  });
}

function failedActivity(sessionId: string): AgentActivitySnapshotViewV1 {
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities: [{
        activity_id: "activity_plan_generation",
        agent_session_id: sessionId,
        error: {
          code: "provider_error",
          diagnostic: {
            reason: "provider_request_failed",
            schema_version: 1,
            stage: "model_planning",
          },
          retryable: true,
        },
        kind: "plan_generation",
        schema_version: 1,
        sequence: 1,
        status: "failed",
        timestamp: NOW,
      }],
      agent_session_id: sessionId,
      last_sequence: 1,
      schema_version: 1,
    },
  });
}

function historyApi(): OnePixApi["history"] {
  return {
    deleteTask: vi.fn(async () => ({ status: "deleted" as const, task_id: FIRST_TASK })),
    exportTask: vi.fn(async () => ({
      display_name: "task.onepix-history.json",
      status: "exported" as const,
    })),
    get: vi.fn(async (taskId) => detail(taskId)),
    list: vi.fn(async () => page()),
    resourceUsage: vi.fn(async () => ({ record_status: "unavailable" as const })),
    saveVideo: vi.fn(async () => ({ status: "cancelled" as const })),
  } as unknown as OnePixApi["history"];
}

function renderHistory(
  selectedTaskId: string,
  activityForTask: OnePixApi["agent"]["activityForTask"],
) {
  return render(
    <HistoryWorkbench
      agentApi={{ activityForTask }}
      api={historyApi()}
      group={{ kind: "other" }}
      onDetailChange={vi.fn()}
      onTaskSelected={vi.fn()}
      selectedTaskId={selectedTaskId}
      utilityReady
    />,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

afterEach(() => cleanup());

describe("History Agent process", () => {
  it("copies the displayed historical run ID from the detail header", async () => {
    const user = userEvent.setup();
    renderHistory(FIRST_TASK, vi.fn(async () => null));
    await screen.findByRole("heading", { name: "First Agent task" });
    await user.click(screen.getByRole("button", { name: "Copy run ID" }));
    expect(await navigator.clipboard.readText()).toBe(FIRST_TASK);
  });

  it("restores an Agent-created task as a collapsed read-only process", async () => {
    renderHistory(FIRST_TASK, vi.fn(async () => activity(FIRST_SESSION, 2)));

    expect(await screen.findByRole("heading", { name: "Agent process" })).toBeDefined();
    const toggle = screen.getByRole("button", { name: /Process complete · 2 steps/u });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("omits the Agent section for a direct-created task", async () => {
    renderHistory(FIRST_TASK, vi.fn(async () => null));

    await screen.findByRole("heading", { name: "First Agent task" });
    expect(screen.queryByRole("heading", { name: "Agent process" })).toBeNull();
  });

  it("keeps a historical Agent failure collapsed by default", async () => {
    renderHistory(FIRST_TASK, vi.fn(async () => failedActivity(FIRST_SESSION)));

    const toggle = await screen.findByRole("button", { name: /Failed during Model planning/u });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["missing", "unavailable", "lookup failure"] as const)("omits the Agent section for %s without breaking detail", async (kind) => {
    const lookup = deferred<AgentActivitySnapshotViewV1 | null>();
    renderHistory(FIRST_TASK, vi.fn(() => lookup.promise));

    expect(await screen.findByRole("heading", { name: "First Agent task" })).toBeDefined();
    await act(async () => {
      if (kind === "lookup failure") lookup.reject(new Error("Authorization: Bearer private-token"));
      else lookup.resolve({ agent_session_id: FIRST_SESSION, record_status: kind });
    });
    expect(screen.queryByRole("heading", { name: "Agent process" })).toBeNull();
    expect(document.body.textContent).not.toContain("private-token");
  });

  it("ignores stale lookup responses and resets disclosure state between tasks", async () => {
    const first = deferred<AgentActivitySnapshotViewV1 | null>();
    const second = deferred<AgentActivitySnapshotViewV1 | null>();
    const activityForTask = vi.fn((taskId: string) =>
      taskId === FIRST_TASK ? first.promise : second.promise
    );
    const { rerender } = renderHistory(FIRST_TASK, activityForTask);
    rerender(
      <HistoryWorkbench
        agentApi={{ activityForTask }}
        api={historyApi()}
        group={{ kind: "other" }}
        onDetailChange={vi.fn()}
        onTaskSelected={vi.fn()}
        selectedTaskId={SECOND_TASK}
        utilityReady
      />,
    );
    second.resolve(activity(SECOND_SESSION));
    expect(await screen.findByRole("button", { name: /Process complete · 1 step/u }))
      .toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: /Process complete · 1 step/u }));
    expect(screen.getByRole("region", { name: "Agent process details" })).toBeDefined();
    await act(async () => first.resolve(activity(FIRST_SESSION, 2)));

    await waitFor(() => expect(
      screen.queryByRole("button", { name: /Process complete · 2 steps/u }),
    ).toBeNull());
    expect(screen.getByRole("heading", { name: "Second Agent task" })).toBeDefined();
  });

  it("does not display the next task process under the previous task detail", async () => {
    const secondDetail = deferred<HistoryDetailV1>();
    const secondActivity = deferred<AgentActivitySnapshotViewV1 | null>();
    const api = historyApi();
    api.get = vi.fn((taskId: string) => taskId === FIRST_TASK
      ? Promise.resolve(detail(FIRST_TASK))
      : secondDetail.promise) as OnePixApi["history"]["get"];
    const activityForTask = vi.fn((taskId: string) => taskId === FIRST_TASK
      ? Promise.resolve(activity(FIRST_SESSION))
      : secondActivity.promise);
    const props = {
      agentApi: { activityForTask },
      api,
      group: { kind: "other" as const },
      onDetailChange: vi.fn(),
      onTaskSelected: vi.fn(),
      utilityReady: true,
    };
    const { rerender } = render(
      <HistoryWorkbench {...props} selectedTaskId={FIRST_TASK} />,
    );
    expect(await screen.findByRole("heading", { name: "First Agent task" })).toBeDefined();
    expect(await screen.findByRole("button", { name: /Process complete · 1 step/u }))
      .toBeDefined();

    rerender(<HistoryWorkbench {...props} selectedTaskId={SECOND_TASK} />);
    secondActivity.resolve(activity(SECOND_SESSION));
    await waitFor(() => expect(activityForTask).toHaveBeenCalledWith(SECOND_TASK));
    await Promise.resolve();
    expect(screen.getByRole("heading", { name: "First Agent task" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Agent process" })).toBeNull();

    secondDetail.resolve(detail(SECOND_TASK));
    expect(await screen.findByRole("heading", { name: "Second Agent task" })).toBeDefined();
    expect(await screen.findByRole("button", { name: /Process complete · 1 step/u }))
      .toBeDefined();
  });
});


describe("History task result route", () => {
  it("opens only the selected task result, then restores group browsing when leaving it", async () => {
    const api = historyApi();
    const callbacks = { onDetailChange: vi.fn(), onTaskSelected: vi.fn() };
    const { rerender } = render(
      <HistoryWorkbench
        api={api}
        group={{ kind: "other" }}
        {...callbacks}
        presentation="task"
        selectedTaskId={SECOND_TASK}
        utilityReady
      />,
    );

    expect(await screen.findByRole("heading", { name: "Second Agent task" })).toBeDefined();
    expect(api.get).toHaveBeenCalledWith(SECOND_TASK);
    expect(api.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("searchbox", { name: "Search history" })).toBeNull();
    expect(document.querySelector(".history-toolbar")).toBeNull();
    expect(document.querySelector(".history-list-pane")).toBeNull();
    expect(screen.getByRole("button", { name: "Export archive" })).toBeDefined();

    rerender(
      <HistoryWorkbench
        api={api}
        group={{ kind: "other" }}
        {...callbacks}
        presentation="group"
        selectedTaskId={undefined}
        utilityReady
      />,
    );
    expect(await screen.findByRole("button", { name: "Open First Agent task" })).toBeDefined();
    expect(screen.getByRole("searchbox", { name: "Search history" })).toBeDefined();
    expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ group: { kind: "other" } }));
  });
});
