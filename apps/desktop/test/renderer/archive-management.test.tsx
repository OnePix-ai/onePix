// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { RendererProjectSummaryV1, TaskSessionPageViewV1, TaskSessionSummaryViewV1 } from "@onepix/contracts";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { ArchiveManagement } from "../../src/renderer/src/features/settings/ArchiveManagement.js";

const project: RendererProjectSummaryV1 = {
  project_id: `project_${"a".repeat(26)}`, display_name: "木木", revision: 1,
  schema_version: 1, availability: "available",
};
const task: TaskSessionSummaryViewV1 = {
  task_session_id: `task_session_${"a".repeat(26)}`, project_id: project.project_id,
  display_title: "第一集", kind: "agent", phase: "idle", output_policy: "project",
  last_outcome: "completed", run_count: 1, revision: 4, schema_version: 1,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", archived_at: "2026-12-03T10:00:00Z",
};
const other: TaskSessionSummaryViewV1 = {
  ...task, task_session_id: `task_session_${"b".repeat(26)}`, kind: "manual", display_title: "预告片",
  output_policy: "global", project_id: undefined,
};
function restoredDetail(row: TaskSessionSummaryViewV1): Awaited<ReturnType<TaskSessionApi["update"]>> {
  return {...row, archived_at: undefined, revision: row.revision + 1, agent_attempt_ids: [], conversation: [], runs: []};
}
function fixture() {
  const api = {
    list: vi.fn<TaskSessionApi["list"]>().mockResolvedValue({ schema_version: 1, items: [task, other] }),
    update: vi.fn<TaskSessionApi["update"]>(),
  };
  const onRestored = vi.fn();
  const onOpen = vi.fn();
  return {
    api, onRestored, onOpen,
    mount: () => render(<ArchiveManagement api={api} projects={[project]} active onRestored={onRestored} onOpen={onOpen} />),
  };
}

afterEach(cleanup);

it("filters archived tasks by project and search, ignores stale responses and loads the next cursor", async () => {
  const { api, mount } = fixture();
  mount();
  const group = await screen.findByRole("group", { name: "木木" });
  expect(within(group).getByText("第一集")).toBeTruthy();
  expect(within(group).queryByText("预告片")).toBeNull();
  expect(group.querySelector("time")?.dateTime).toBe(task.archived_at);
  expect(screen.getByRole("option", {name: "Other"})).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Other" })).getByText("预告片")).toBeTruthy();
  expect(api.list).toHaveBeenCalledWith({ schema_version: 1, archived: true, page_size: 100 });
  let complete!: (page: TaskSessionPageViewV1) => void;
  api.list.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const projects = screen.getByRole("combobox", { name: "Filter by project" });
  fireEvent.change(projects, { target: { value: project.project_id } });
  await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ project_id: project.project_id })));
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [other], next_cursor: other.task_session_id });
  fireEvent.change(projects, { target: { value: "none" } });
  const more = await screen.findByRole("button", { name: "Load more" });
  expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ project_id: null }));
  await act(async () => complete({ schema_version: 1, items: [task] }));
  expect(screen.queryByText("第一集")).toBeNull();
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [{ ...other, task_session_id: `task_session_${"c".repeat(26)}`, display_title: "第三集" }] });
  fireEvent.click(more);
  expect(await screen.findByText("第三集")).toBeTruthy();
  expect(screen.getByText("预告片")).toBeTruthy();
  expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ archived: true, cursor: other.task_session_id, project_id: null }));
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [] });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: " R01 " } });
  expect(await screen.findByText("No matching tasks")).toBeTruthy();
  expect(api.list).toHaveBeenLastCalledWith({ schema_version: 1, archived: true, search: "R01", project_id: null, page_size: 100 });
});

it("restores using the current revision, notifies the sidebar and offers to reopen the original session", async () => {
  const { api, mount, onRestored, onOpen } = fixture();
  api.update.mockResolvedValue(restoredDetail(task));
  mount();
  const restore = await screen.findByRole("button", { name: "Restore 第一集" });
  api.list.mockResolvedValue({ schema_version: 1, items: [other] });
  fireEvent.click(restore);
  expect(api.update).toHaveBeenCalledExactlyOnceWith({
    schema_version: 1, task_session_id: task.task_session_id, expected_revision: 4,
    idempotency_key: expect.stringMatching(/^task_session_operation_[a-z0-9]{26}$/u), archived: false,
  });
  const open = await screen.findByRole("button", { name: "Open task" });
  expect(onRestored).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Restore 第一集" })).toBeNull();
  fireEvent.click(open);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(task.task_session_id);
});

it("allows retry on a failed query and keeps failed restores visible", async () => {
  const { api, mount, onRestored } = fixture();
  api.list.mockRejectedValueOnce(Error("unavailable"));
  api.update.mockRejectedValueOnce(Error("conflict"));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  fireEvent.click(await screen.findByRole("button", { name: "Restore 第一集" }));
  expect((await screen.findByRole("alert")).textContent).toContain("restore");
  expect(screen.getByText("第一集")).toBeTruthy();
  expect(onRestored).not.toHaveBeenCalled();
});

it("continues without a stale cursor after restoring the last row, even on a one-item page", async () => {
  const { api, mount, onRestored } = fixture();
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [task, other], next_cursor: other.task_session_id });
  api.update.mockResolvedValueOnce(restoredDetail(other));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Restore 预告片" }));
  await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [] });
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: task.task_session_id })));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Load more" })).toBeNull());
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [task], next_cursor: task.task_session_id });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("button", { name: "Load more" });
  api.update.mockResolvedValueOnce(restoredDetail(task));
  api.list.mockResolvedValueOnce({ schema_version: 1, items: [other] });
  fireEvent.click(screen.getByRole("button", { name: "Restore 第一集" }));
  await screen.findByRole("button", { name: "Restore 预告片" });
  expect(api.list).toHaveBeenLastCalledWith({ schema_version: 1, archived: true, page_size: 100 });
});

it("retains the selected project when it is missing from the sidebar and a query is empty", async () => {
  const { api } = fixture();
  render(<ArchiveManagement api={api} projects={[]} active />);
  await screen.findByText("第一集");
  api.list.mockResolvedValue({ schema_version: 1, items: [] });
  const select = screen.getByRole("combobox", { name: "Filter by project" });
  fireEvent.change(select, { target: { value: project.project_id } });
  await screen.findByText("No matching tasks");
  expect(select).toHaveProperty("value", project.project_id);
});
