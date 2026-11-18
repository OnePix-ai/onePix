// @vitest-environment happy-dom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { taskSessionSummaryViewSchema } from "@onepix/contracts";
import { afterEach, expect, it } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { ProjectTree, type SidebarTaskActivity } from "../../src/renderer/src/features/projects/ProjectTree.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const projectId = `project_${"a".repeat(26)}`;
const parentId = `task_session_${"b".repeat(26)}`;
const episodeId = `task_session_${"c".repeat(26)}`;
const ordinaryId = `task_session_${"d".repeat(26)}`;
const timestamp = "2026-11-15T00:00:00.000Z";
const base = {
  schema_version: 1,
  created_at: timestamp,
  updated_at: timestamp,
  phase: "idle",
  kind: "manual",
  output_policy: "global",
  revision: 0,
  run_count: 1,
};
const tasks = [
  taskSessionSummaryViewSchema.parse({ ...base, task_session_id: parentId, display_title: "分集交付", project_id: projectId }),
  taskSessionSummaryViewSchema.parse({
    ...base,
    kind: "agent",
    task_session_id: episodeId,
    display_title: "光影谜题",
    project_id: projectId,
    parent_task_session_id: parentId,
    series_child: { kind: "episode", series_id: "series_demo", node_id: "episode_demo", parent_run_ordinal: 1 },
  }),
];
const ordinary = taskSessionSummaryViewSchema.parse({ ...base, task_session_id: ordinaryId, display_title: "人物素材" });
const api = {
  history: {},
  project: {},
  taskSession: {
    list: async (query: Parameters<OnePixApi["taskSession"]["list"]>[0]) => ({
      schema_version: 1 as const,
      items: query.project_id === projectId ? tasks : [ordinary],
    }),
  },
} as Pick<OnePixApi, "history" | "project" | "taskSession">;
const projects = [{
  availability: "available" as const,
  display_name: "木木",
  project_id: projectId,
  revision: 0,
  schema_version: 1 as const,
}];
const settings = {
  get: async () => ({ ui_language: "zh-CN" as const }),
  update: async (snapshot: Parameters<OnePixApi["settings"]["update"]>[0]) => snapshot,
};

afterEach(cleanup);

function tree(rowActivity: ReadonlyMap<string, SidebarTaskActivity> = new Map()) {
  return (
    <LocaleProvider settings={settings} systemLanguages={["zh-CN"]}>
      <ProjectTree
        activityForTask={task => rowActivity.get(task.task_session_id)}
        api={api}
        destination={{ kind: "new-task" }}
        historyRefreshKey=""
        newTaskDisabled={false}
        onNavigate={() => undefined}
        onNewTaskForProject={() => undefined}
        onProjectRemoved={() => undefined}
        onProjectUpdated={() => undefined}
        projects={projects}
      />
    </LocaleProvider>
  );
}

it("distinguishes manual and Agent task icons independently of groups and episodes", async () => {
  render(tree());

  expect(screen.getByTitle("项目").querySelector("svg.lucide-folder")).not.toBeNull();
  expect(screen.getByTitle("其他任务分组").querySelector("svg.lucide-folder-archive")).not.toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "展开木木" }));

  for (const { name, label, icon } of [
    { name: "分集交付", label: "手动任务", icon: "file-text" },
    { name: "光影谜题", label: "智能任务", icon: "message-square" },
    { name: "人物素材", label: "手动任务", icon: "file-text" },
  ]) {
    const button = await screen.findByRole("button", { name });
    expect(within(button).getByTitle(label).querySelector(`svg.lucide-${icon}`)).not.toBeNull();
  }
});

it("shows the running spinner and distinguishes the two unread outcomes beside the matching rows", async () => {
  const { rerender } = render(tree(new Map([
    [parentId, "running"],
    [episodeId, "unread"],
    [ordinaryId, "unread-error"],
  ])));
  await userEvent.click(screen.getByRole("button", { name: "展开木木" }));

  const parent = (await screen.findByRole("button", { name: "分集交付" })).closest("[data-task-session-id]")!;
  const episode = screen.getByRole("button", { name: "光影谜题" }).closest("[data-task-session-id]")!;
  const other = screen.getByRole("button", { name: "人物素材" }).closest("[data-task-session-id]")!;
  expect(within(parent as HTMLElement).getByRole("img", { name: "处理中" }).querySelector("svg.spin")).not.toBeNull();
  for (const [row, label, activity] of [
    [episode, "未读运行结果", "unread"],
    [other, "未读运行异常", "unread-error"],
  ] as const) {
    const indicator = within(row as HTMLElement).getByRole("img", { name: label });
    expect(indicator.dataset.taskActivity).toBe(activity);
    expect(indicator.querySelector('svg[fill="currentColor"] circle')).not.toBeNull();
  }

  rerender(tree());
  expect(screen.queryByRole("img", { name: "未读运行结果" })).toBeNull();
  expect(screen.queryByRole("img", { name: "未读运行异常" })).toBeNull();
});
