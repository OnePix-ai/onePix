import { ipcChannels, projectTaskSessionActivity, taskSessionDetailViewSchema } from "@onepix/contracts";
import { expect, it, vi } from "vitest";

import * as taskSessionActivity from "../../src/main/task-session-activity.js";

const { broadcastTaskSessionActivity } = taskSessionActivity;

const task_session_id = `task_session_${"a".repeat(26)}`;
const project_id = `project_${"b".repeat(26)}`;
const updated_at = "2026-09-02T00:00:01.000Z";
const timestamp = "2026-09-02T00:00:02.000Z";

function detail(overrides: Record<string, unknown>) {
  return taskSessionDetailViewSchema.parse({ schema_version: 1, kind: "agent", task_session_id, phase: "idle", revision: 5,
    created_at: "2026-09-02T00:00:00.000Z", updated_at, project_id, output_policy: "project",
    display_title: "Private task title", agent_attempt_ids: [], conversation: [], runs: [], ...overrides });
}

it("emits only the owning task's public activity fields and latest run", () => {
  const run = { ordinal: 1, selected: false, updated_at, status: "completed", artifact_available: true, task_id: "task_first" };
  expect(projectTaskSessionActivity(detail({ last_outcome: "failed", runs: [run,
    { ...run, ordinal: 2, selected: true, status: "failed", task_id: "task_latest" }] }), timestamp)).toEqual({
    schema_version: 1, task_session_id, project_id, kind: "agent", phase: "idle", revision: 5, updated_at, timestamp,
    last_outcome: "failed", latest_run: { task_id: "task_latest", status: "failed" }, abnormal: true,
  });
});

it("reports an abandoned planning attempt as abnormal while a new plan can still run", () => {
  const planning = { phase: "planning", last_outcome: "failed", planning_request: {
    schema_version: 1, task_session_id, idempotency_key: `task_session_operation_${"e".repeat(26)}`, expected_revision: 5,
  } };
  expect(projectTaskSessionActivity(detail({ ...planning, planning_status: "recovery_required" }), timestamp))
    .toMatchObject({ phase: "planning", abnormal: true });
  expect(projectTaskSessionActivity(detail({ ...planning, planning_status: "running" }), timestamp))
    .not.toHaveProperty("abnormal");
});
it("reports the current Agent reply independently of a previous failed media run", () => {
  const turn = {id: "followup", revision: 12, status: "yielded"};
  const history = {last_outcome: "failed", runs: [{ordinal: 1, selected: true, updated_at, status: "failed",
    artifact_available: false, task_id: "task_earlier_media"}]};
  const activity = projectTaskSessionActivity(detail({...history, activity_turn: turn}), timestamp);
  expect(activity).toMatchObject({activity_turn: turn, last_outcome: "failed", latest_run: {status: "failed"}});
  expect(activity).not.toHaveProperty("abnormal");
  expect(projectTaskSessionActivity(detail({activity_turn: {...turn, status: "failed"}}), timestamp)).toHaveProperty("abnormal", true);
  expect(projectTaskSessionActivity(detail({...history, activity_turn: turn, phase: "planning", planning_status: "recovery_required",
    planning_request: {schema_version: 1, task_session_id, idempotency_key: `task_session_operation_${"e".repeat(26)}`, expected_revision: 5},
  }), timestamp)).toHaveProperty("abnormal", true);
});

it("lets intentional cancellation settle without an abnormal status", () => {
  const run = { ordinal: 1, selected: true, updated_at, status: "cancelled", artifact_available: false, task_id: "task_cancelled" };
  expect(projectTaskSessionActivity(detail({ last_outcome: "cancelled", runs: [run] }), timestamp))
    .toMatchObject({ phase: "idle", last_outcome: "cancelled" });
  expect(projectTaskSessionActivity(detail({ last_outcome: "cancelled", runs: [run] }), timestamp))
    .not.toHaveProperty("abnormal");
});

it("keeps an in-flight model request running until its unknown result is confirmed stopped", () => {
  const creation = {
    schema_version: 2, task_session_id, creation_id: "work_activity", aggregate_revision: 2, document_revision: 1,
    current_stage: "brief", current_mode: "direct", phase: "working",
    recoverable_status: { code: "model_result_unknown", label: "Model result unknown" },
    artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 },
  };
  expect(projectTaskSessionActivity(detail({ phase: "running", creation }), timestamp)).not.toHaveProperty("abnormal");
  expect(projectTaskSessionActivity(detail({ phase: "running", creation, creation_model_unknown_stopped: true }), timestamp))
    .toHaveProperty("abnormal", true);
});

it.each([
  { resume: true, runStatus: "failed", phase: "conversing", abnormal: true },
  { resume: false, runStatus: "failed", phase: "running", abnormal: false },
  { resume: true, runStatus: "running", phase: "running", abnormal: false },
] as const)("uses the exact stopped composition state instead of the working journal hint ($resume, $runStatus)", ({ resume, runStatus, phase, abnormal }) => {
  const creation = {
    schema_version: 2, task_session_id, creation_id: "work_composition", aggregate_revision: 2, document_revision: 1,
    current_stage: "final", current_mode: "plan_review", phase: "working", recoverable_status: { code: "working", label: "Creation in progress" },
    artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 },
  };
  const run = { ordinal: 1, selected: true, updated_at, status: runStatus, artifact_available: false, task_id: "task_composition" };
  const activity = projectTaskSessionActivity(detail({ phase: "conversing", creation, runs: [run],
    ...(resume ? { creation_composition_resume_available: true } : {}) }), timestamp);
  expect(activity.phase).toBe(phase);
  expect(activity.abnormal === true).toBe(abnormal);
});

it("converts a native interruption to an abnormal status for the exact previously active task session", () => {
  const observe = taskSessionActivity.createTaskSessionActivityProjection();
  const run = { ordinal: 1, selected: true, updated_at, status: "running", artifact_available: false, task_id: "task_interrupted" };
  const begun = detail({ phase: "running", runs: [run] });
  const envelope = { schema_version: 1 as const, request_id: "request_task_activity", timestamp };
  expect(observe({ ...envelope, type: "task-session.changed", event: { schema_version: 1, task_session_id, sequence: 1, timestamp, detail: begun } }))
    .toMatchObject({ task_session_id, phase: "running" });
  expect(observe({ ...envelope, type: "task.interrupted", task_id: "task_unrelated" })).toBeUndefined();
  const interrupted = { ...envelope, type: "task.interrupted" as const, task_id: run.task_id };
  expect(observe(interrupted)).toMatchObject({ task_session_id, phase: "idle", abnormal: true, last_outcome: "failed",
    latest_run: { task_id: run.task_id, status: "failed" } });
  expect(observe(interrupted)).toBeUndefined();
});

it("delivers activity on the trusted app's hash routes and excludes other documents", () => {
  const activity = projectTaskSessionActivity(detail({ phase: "running" }), timestamp);
  const windows = [
    "onepix://app/index.html",
    "onepix://app/index.html#tasks",
    "onepix://app/index.html#settings",
    "onepix://app/index.html#history",
    "onepix://app/other.html#tasks",
    "onepix://app/index.html?foreign=true#tasks",
    "https://app/index.html#tasks",
  ].map(url => ({ webContents: { getURL: () => url, send: vi.fn() } }));

  broadcastTaskSessionActivity(windows, activity);

  for (const window of windows.slice(0, 4)) {
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(ipcChannels.taskSessionActivity, activity);
  }
  for (const window of windows.slice(4)) expect(window.webContents.send).not.toHaveBeenCalled();
});

it("isolates a closing window during broadcast so open task trees still update", () => {
  const activity = projectTaskSessionActivity(detail({ phase: "running" }), timestamp);
  const send = vi.fn();
  broadcastTaskSessionActivity([
    { webContents: { getURL: () => "onepix://app/index.html", send: () => { throw new Error("Window closed"); } } },
    { webContents: { getURL: () => "onepix://app/index.html", send } },
  ], activity);

  expect(send).toHaveBeenCalledExactlyOnceWith(ipcChannels.taskSessionActivity, activity);
});
