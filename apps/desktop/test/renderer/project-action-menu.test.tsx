// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  historyPageSchema,
  historyTaskSummarySchema,
  type HistoryTaskSummaryV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OnePixApiError, type OnePixApi } from "../../src/preload/api.js";
import { ProjectSidebar } from "../../src/renderer/src/features/projects/ProjectSidebar.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT = `project_${"a".repeat(26)}`;

function task(overrides: Partial<HistoryTaskSummaryV1> = {}): HistoryTaskSummaryV1 {
  return historyTaskSummarySchema.parse({
    completed_at: "2026-08-14T02:01:00.000Z",
    created_at: "2026-08-14T02:00:00.000Z",
    diagnostic_code: null,
    duration_seconds: 60,
    export_available: true,
    frame_count: 3,
    has_final_video: true,
    persistence_warning: false,
    pipeline_id: "standard",
    project_id: PROJECT,
    resumable: false,
    schema_version: 1,
    status: "completed",
    task_id: "task_sidebar_completed",
    title: "品牌短片 v2",
    updated_at: "2026-08-14T02:01:00.000Z",
    ...overrides,
  });
}

function page(items: readonly HistoryTaskSummaryV1[]) {
  const completed = items.filter(({ status }) => status === "completed").length;
  const running = items.filter(({ status }) => status === "running").length;
  return historyPageSchema.parse({
    items,
    page: 1,
    page_size: 20,
    schema_version: 1,
    stats: {
      cancelled: 0,
      completed,
      failed: 0,
      interrupted: 0,
      pending: 0,
      running,
      schema_version: 1,
      total: items.length,
    },
    total: items.length,
    total_pages: items.length === 0 ? 0 : 1,
  });
}

function createHarness() {
  let projectRemoved = false;
  let tasks = [
    task(),
    task({
      completed_at: null,
      duration_seconds: null,
      export_available: false,
      has_final_video: false,
      status: "running",
      task_id: "task_sidebar_running",
      title: "运行中的任务",
      updated_at: "2026-08-14T02:00:30.000Z",
    }),
  ];
  const project = {
    availability: "available",
    display_name: "春季新品",
    project_id: PROJECT,
    revision: 3,
    schema_version: 1,
  } as const;
  const api = {
    history: {
      deleteTask: vi.fn<OnePixApi["history"]["deleteTask"]>(async (taskId) => {
        tasks = tasks.filter(({ task_id }) => task_id !== taskId);
        return {
          schema_version: 1,
          status: "deleted",
          task_id: taskId,
        };
      }),
      list: vi.fn<OnePixApi["history"]["list"]>(async (query) =>
        query.group?.kind === "project" || projectRemoved ? page(tasks) : page([])
      ),
    } as unknown as OnePixApi["history"],
    project: {
      create: vi.fn(),
      list: vi.fn(async () => [project]),
      pickFolder: vi.fn(),
      relocate: vi.fn(),
      remove: vi.fn<OnePixApi["project"]["remove"]>(async () => {
        projectRemoved = true;
        return { removed: true };
      }),
      rename: vi.fn<OnePixApi["project"]["rename"]>(async (_id, name) => ({
        ...project,
        display_name: name,
        revision: 4,
      })),
      renameTask: vi.fn<OnePixApi["project"]["renameTask"]>(async (taskId, title) => ({
        created_at: "2026-08-14T02:00:00.000Z",
        display_title: title,
        output_policy: "project",
        project_id: PROJECT,
        revision: 2,
        schema_version: 1,
        task_id: taskId,
        updated_at: "2026-08-14T02:02:00.000Z",
      })),
    } as unknown as OnePixApi["project"],
  };
  return { api };
}

function renderSidebar(api: ReturnType<typeof createHarness>["api"]) {
  const onProjectRemoved = vi.fn();
  const onNewTaskForProject = vi.fn();
  const onNavigate = vi.fn();
  render(
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <ProjectSidebar
        api={api}
        destination={{ kind: "new-task" }}
        newTaskDisabled={false}
        onNavigate={onNavigate}
        onNewTask={() => undefined}
        onNewTaskForProject={onNewTaskForProject}
        onProjectRemoved={onProjectRemoved}
        onProjectsChanged={() => undefined}
      />
    </LocaleProvider>,
  );
  return { onNavigate, onNewTaskForProject, onProjectRemoved };
}

afterEach(() => cleanup());

describe("project and task action menus", () => {
  it("starts a task from each real project plus without opening the more menu", async () => {
    const { api } = createHarness();
    const { onNewTaskForProject } = renderSidebar(api);
    const user = userEvent.setup();

    const add = await screen.findByRole("button", { name: "在春季新品中新建任务" });
    expect(screen.queryByRole("button", { name: "在其他中新建任务" })).toBeNull();
    await user.click(add);

    expect(onNewTaskForProject).toHaveBeenCalledWith(PROJECT);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("uses a MoreHorizontal trigger and an icon-only two-action menu with Escape focus return", async () => {
    const { api } = createHarness();
    renderSidebar(api);
    const user = userEvent.setup();
    const more = await screen.findByRole("button", { name: "春季新品更多操作" });
    await user.click(more);

    const menu = screen.getByRole("menu", { name: "春季新品操作" });
    const rename = within(menu).getByRole("menuitem", { name: "重命名项目" });
    const remove = within(menu).getByRole("menuitem", { name: "从 onePix 移除项目" });
    expect(rename.querySelector("svg")).not.toBeNull();
    expect(remove.querySelector("svg")).not.toBeNull();
    expect(rename.textContent).toBe("");
    expect(remove.textContent).toBe("");
    expect(document.activeElement).toBe(rename);
    await user.tab();
    expect(document.activeElement).toBe(remove);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("dismisses an open row action menu when the pointer moves outside it", async () => {
    const { api } = createHarness();
    renderSidebar(api);
    const user = userEvent.setup();
    const more = await screen.findByRole("button", { name: "春季新品更多操作" });
    await user.click(more);

    expect(screen.getByRole("menu", { name: "春季新品操作" })).toBeTruthy();
    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole("menu", { name: "春季新品操作" })).toBeNull();
    expect(document.activeElement).not.toBe(more);
  });

  it("navigates from project and Other labels without separate history buttons", async () => {
    const { api } = createHarness();
    const { onNavigate } = renderSidebar(api);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "春季新品" }));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "project", project_id: PROJECT });
    await user.click(screen.getByRole("button", { name: "其他" }));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "other" });
    expect(screen.queryByRole("button", { name: "打开春季新品历史记录" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开其他历史记录" })).toBeNull();
  });

  it("retains the compact rename draft and focus on a project name conflict", async () => {
    const { api } = createHarness();
    vi.mocked(api.project.rename).mockRejectedValueOnce(
      new OnePixApiError("PROJECT_NAME_CONFLICT", "Project operation failed"),
    );
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "春季新品更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名项目" }));
    const input = screen.getByRole("textbox", { name: "重命名春季新品" });
    expect(input.closest(".inline-rename--project")).not.toBeNull();
    await user.clear(input);
    await user.type(input, "品牌日常");
    await user.click(screen.getByRole("button", { name: "保存项目名称" }));

    expect((await screen.findByRole("alert")).textContent).toContain("项目名称已存在");
    expect((input as HTMLInputElement).value).toBe("品牌日常");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("renames a completed task inline through the bounded project API", async () => {
    const { api } = createHarness();
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await user.click(await screen.findByRole("button", { name: "品牌短片 v2更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名任务" }));
    const input = screen.getByRole("textbox", { name: "重命名品牌短片 v2" });
    await user.clear(input);
    await user.type(input, "品牌短片终版");
    await user.click(screen.getByRole("button", { name: "保存任务名称" }));

    expect(api.project.renameTask).toHaveBeenCalledWith(
      "task_sidebar_completed",
      "品牌短片终版",
    );
    expect(await screen.findByText("品牌短片终版")).toBeDefined();
  });

  it("removes only the onePix project record after disk-preserved confirmation and moves selection to Other", async () => {
    const { api } = createHarness();
    const { onProjectRemoved } = renderSidebar(api);
    const user = userEvent.setup();
    const more = await screen.findByRole("button", { name: "春季新品更多操作" });
    await user.click(more);
    await user.click(screen.getByRole("menuitem", { name: "从 onePix 移除项目" }));

    const dialog = screen.getByRole("dialog", { name: "移除春季新品" });
    expect(dialog.textContent).toContain("磁盘文件会保留");
    expect(dialog.textContent).toContain("任务将移到其他");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(api.project.remove).toHaveBeenCalledWith(PROJECT, 3);
    await waitFor(() => expect(onProjectRemoved).toHaveBeenCalledWith(PROJECT));
    expect(await screen.findByText("品牌短片 v2")).toBeDefined();
  });

  it("disables running deletion and deletes a completed task through bounded History semantics", async () => {
    const { api } = createHarness();
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await screen.findByText("品牌短片 v2");

    await user.click(screen.getByRole("button", { name: "运行中的任务更多操作" }));
    expect((screen.getByRole("menuitem", { name: "删除任务" }) as HTMLButtonElement).disabled)
      .toBe(true);
    await user.keyboard("{Escape}");

    const completedMore = screen.getByRole("button", { name: "品牌短片 v2更多操作" });
    await user.click(completedMore);
    await user.click(screen.getByRole("menuitem", { name: "删除任务" }));
    const dialog = screen.getByRole("dialog", { name: "删除品牌短片 v2" });
    expect(dialog.textContent).toContain("任务及 onePix 管理的保留媒体将被删除");
    await user.click(within(dialog).getByRole("button", { name: "删除任务" }));
    expect(api.history.deleteTask).toHaveBeenCalledWith("task_sidebar_completed");
    await waitFor(() => expect(screen.queryByText("品牌短片 v2")).toBeNull());
  });

  it("cancels a task delete confirmation and returns focus to its MoreHorizontal button", async () => {
    const { api } = createHarness();
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    const more = await screen.findByRole("button", { name: "品牌短片 v2更多操作" });
    await user.click(more);
    await user.click(screen.getByRole("menuitem", { name: "删除任务" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(api.history.deleteTask).not.toHaveBeenCalled();
  });
});
