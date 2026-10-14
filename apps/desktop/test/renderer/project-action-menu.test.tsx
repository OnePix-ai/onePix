// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  historyPageSchema,
  historyTaskSummarySchema,
  taskSessionDetailViewSchema,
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
    taskSession: {
      list: vi.fn<OnePixApi["taskSession"]["list"]>(async query => ({ schema_version:1, items: query.project_id || projectRemoved ? tasks.map(task => ({schema_version:1 as const,task_session_id:task.task_id.replace('task_sidebar_','task_session_').padEnd(39,'0'),created_at:task.created_at,updated_at:task.updated_at,display_title:task.title,revision:0,kind:'manual' as const,phase:task.status==='running'?'running' as const:'idle' as const,output_policy:'global' as const,run_count:1,...(projectRemoved?{}:{project_id:PROJECT})})) : [] })),
      update: vi.fn<OnePixApi["taskSession"]["update"]>(async request => { tasks = tasks.map(item => item.task_id.replace('task_sidebar_','task_session_').padEnd(39,'0') === request.task_session_id ? { ...item, title: request.display_title ?? item.title } : item); return taskSessionDetailViewSchema.parse({schema_version:1,task_session_id:request.task_session_id,created_at:'2026-08-14T02:00:00Z',updated_at:'2026-08-14T02:02:00Z',display_title:request.display_title,revision:1,kind:'manual',phase:'idle',output_policy:'global',agent_attempt_ids:[],conversation:[],runs:[]}); }),
      delete: vi.fn<OnePixApi["taskSession"]["delete"]>(async request => {tasks=tasks.filter(task=>task.task_id.replace('task_sidebar_','task_session_').padEnd(39,'0')!==request.task_session_id);return {removed:true,task_session_id:request.task_session_id};}),
    } as unknown as OnePixApi["taskSession"],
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

async function pagedHarness(count: number) {
  const { api } = createHarness();
  const template = (await api.taskSession.list({ schema_version: 1, project_id: PROJECT } as Parameters<OnePixApi["taskSession"]["list"]>[0])).items[0]!;
  let rows = Array.from({ length: count }, (_, index) => ({
    ...template,
    task_session_id: `task_session_${String(index).padStart(26, "0")}` as typeof template.task_session_id,
    display_title: `分页任务 ${index}`,
  }));
  vi.mocked(api.taskSession.list).mockImplementation(async query => {
    if (query.project_id !== PROJECT) return { schema_version: 1, items: [] };
    const start = query.cursor ? rows.findIndex(item => item.task_session_id === query.cursor) + 1 : 0;
    if (query.cursor && start === 0) throw new Error("invalid_page_cursor");
    const items = rows.slice(start, start + 100);
    return { schema_version: 1, items, ...(start + items.length < rows.length ? { next_cursor: items.at(-1)!.task_session_id } : {}) };
  });
  vi.mocked(api.taskSession.delete).mockImplementation(async request => {
    rows = rows.filter(item => item.task_session_id !== request.task_session_id);
    return { removed: true, task_session_id: request.task_session_id };
  });
  vi.mocked(api.taskSession.update).mockImplementation(async request => {
    const selected = rows.find(item => item.task_session_id === request.task_session_id)!;
    const updated = { ...selected, display_title: request.display_title ?? selected.display_title, revision: selected.revision + 1, updated_at: "2026-08-14T02:02:00.000Z" };
    rows = [updated, ...rows.filter(item => item.task_session_id !== request.task_session_id)];
    const { run_count: _count, ...detail } = updated;
    return taskSessionDetailViewSchema.parse({ ...detail, agent_attempt_ids: [], conversation: [], runs: [] });
  });
  return api;
}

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

  it("keeps project and Other labels non-navigable without history buttons", async () => {
    const { api } = createHarness();
    const { onNavigate } = renderSidebar(api);

    expect(await screen.findByText("春季新品")).toBeDefined();
    expect(screen.getByText("其他")).toBeDefined();
    expect(screen.queryByRole("button", { name: "春季新品" })).toBeNull();
    expect(screen.queryByRole("button", { name: "其他" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开春季新品历史记录" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开其他历史记录" })).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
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

  it("renames an idle task inline through the current task API", async () => {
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

    expect(api.taskSession.update).toHaveBeenCalledWith(expect.objectContaining({ display_title:"品牌短片终版", expected_revision:0, task_session_id:"task_session_completed".padEnd(39,"0") }));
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

  it("disables running deletion and deletes a completed task through the current task API", async () => {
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
    expect(dialog.textContent).toContain("onePix 管理的任务记录将被删除");
    await user.click(within(dialog).getByRole("button", { name: "删除任务" }));
    expect(api.taskSession.delete).toHaveBeenCalledWith({schema_version:1,expected_revision:0,task_session_id:"task_session_completed".padEnd(39,"0")});
    await waitFor(() => expect(screen.queryByText("品牌短片 v2")).toBeNull());
  });

  it("rebuilds pagination after deleting the last item on the first page", async () => {
    const api = await pagedHarness(101);
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await user.click(await screen.findByRole("button", { name: "分页任务 99更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "删除任务" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除任务" }));
    expect(await screen.findByText("分页任务 100")).toBeDefined();
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rebuilds pagination after renaming the cursor item without appending duplicate tasks", async () => {
    const api = await pagedHarness(102);
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await user.click(await screen.findByRole("button", { name: "分页任务 99更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名任务" }));
    const input = screen.getByRole("textbox", { name: "重命名分页任务 99" });
    await user.clear(input);
    await user.type(input, "改名页尾任务");
    await user.click(screen.getByRole("button", { name: "保存任务名称" }));
    await screen.findByText("改名页尾任务");
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText("分页任务 101");
    const ids = [...document.querySelectorAll("[data-task-session-id]")].map(row => row.getAttribute("data-task-session-id"));
    expect(ids).toHaveLength(102);
    expect(new Set(ids).size).toBe(102);
    expect(screen.queryByRole("alert")).toBeNull();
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
    expect(api.taskSession.delete).not.toHaveBeenCalled();
  });
});
