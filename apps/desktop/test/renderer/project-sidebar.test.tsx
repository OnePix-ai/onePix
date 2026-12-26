// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  historyPageSchema,
  historyTaskSummarySchema,
  taskSessionSummaryViewSchema,
  taskSessionDetailViewSchema,
  type HistoryProjectGroupV1,
  type HistoryTaskSummaryV1,
  type RendererProjectSummaryV1,
  type TaskCreationPresetV1,
  type TaskSessionDetailViewV1,
  type TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { StudioFrame } from "@onepix/dsh-integration/client";
import { ConfigurationNavigation } from "../../src/renderer/src/features/projects/ConfigurationNavigation.js";
import { ProjectSidebar } from "../../src/renderer/src/features/projects/ProjectSidebar.js";
import { useSidebarTaskActivity } from "../../src/renderer/src/features/projects/useSidebarTaskActivity.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(join(testDirectory, "../../src/renderer/src/app.css"), "utf8");
const PROJECT_A = `project_${"a".repeat(26)}`;
const PROJECT_B = `project_${"b".repeat(26)}`;
const SELECTION = `project_selection_${"c".repeat(26)}`;
const SIMILAR_PRESET: TaskCreationPresetV1 = {
  configuration: {
    kind: "motion",
    parameters: { duration: 5 },
    selection: {
      model_id: "motion-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "motion-provider",
    },
  },
  draft: { kind: "motion", prompt: "缓慢推近" },
  kind: "motion",
  project_id: PROJECT_A,
  schema_version: 1,
  source_task_id: "task_sidebar_completed",
  source_display_title: "品牌短片 v2",
  warnings: ["images_omitted"],
};

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
} {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function project(
  projectId: string,
  displayName: string,
  availability: RendererProjectSummaryV1["availability"] = "available",
  revision = 1,
): RendererProjectSummaryV1 {
  return {
    availability,
    display_name: displayName,
    project_id: projectId,
    revision,
    schema_version: 1,
  } as RendererProjectSummaryV1;
}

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
  const counts = {
    cancelled: 0,
    completed: items.filter(({ status }) => status === "completed").length,
    failed: items.filter(({ status }) => status === "failed").length,
    interrupted: items.filter(({ status }) => status === "interrupted").length,
    pending: items.filter(({ status }) => status === "pending").length,
    running: items.filter(({ status }) => status === "running").length,
  };
  return historyPageSchema.parse({
    items,
    page: 1,
    page_size: 20,
    schema_version: 1,
    stats: {
      ...counts,
      schema_version: 1,
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
    },
    total: items.length,
    total_pages: items.length === 0 ? 0 : 1,
  });
}

function harness(options: {
  readonly projects?: readonly RendererProjectSummaryV1[];
  readonly listFailure?: boolean;
} = {}) {
  const projects = options.projects ?? [
    project(PROJECT_A, "春季新品"),
    project(PROJECT_B, "失联目录", "missing", 4),
  ];
  const taskByGroup = new Map<string, readonly HistoryTaskSummaryV1[]>([
    [`project:${PROJECT_A}`, [task({
      project_id: PROJECT_A,
      similar_task_available: true,
    })]],
    ["other", [task({
      completed_at: null,
      duration_seconds: null,
      export_available: false,
      frame_count: 0,
      has_final_video: false,
      project_id: undefined,
      status: "running",
      task_id: "task_sidebar_running",
      title: "临时口播测试",
      updated_at: "2026-08-14T02:00:30.000Z",
    })]],
  ]);
  const groupKey = (group: HistoryProjectGroupV1 | undefined): string =>
    group?.kind === "project" ? `project:${group.project_id}` : "other";
  const api = {
    taskSession: {
      list: vi.fn<OnePixApi["taskSession"]["list"]>(async query => ({schema_version:1 as const,items:(taskByGroup.get(query.project_id ? 'project:'+query.project_id : 'other') ?? []).map((task,index)=>({schema_version:1 as const,task_session_id:'task_session_'+String(index).padStart(26,'0'),created_at:task.created_at,updated_at:task.updated_at,display_title:task.title,revision:0,kind:'manual' as const,phase:task.status==='running'?'running' as const:'idle' as const,output_policy:'global' as const,run_count:1,...(task.project_id?{project_id:task.project_id}:{})}))})),
    } as unknown as OnePixApi["taskSession"],
    history: {
      deleteTask: vi.fn<OnePixApi["history"]["deleteTask"]>(async (taskId) => ({
        schema_version: 1,
        status: "deleted",
        task_id: taskId,
      })),
      list: vi.fn<OnePixApi["history"]["list"]>(async (query) =>
        page(taskByGroup.get(groupKey(query.group)) ?? [])
      ),
      get: vi.fn<OnePixApi["history"]["get"]>(async () => ({
        creation_preset: SIMILAR_PRESET,
      } as never)),
    } as unknown as OnePixApi["history"],
    project: {
      create: vi.fn<OnePixApi["project"]["create"]>(async (_selection, name) =>
        project(`project_${"d".repeat(26)}`, name)
      ),
      list: vi.fn<OnePixApi["project"]["list"]>(async () => {
        if (options.listFailure === true) throw new Error("closed failure");
        return projects;
      }),
      pickFolder: vi.fn<OnePixApi["project"]["pickFolder"]>(async () => ({
        derived_display_name: "新目录项目",
        expires_at: "2099-01-01T00:00:00.000Z",
        selection_id: SELECTION,
      })),
      relocate: vi.fn<OnePixApi["project"]["relocate"]>(async (id) =>
        project(id, "失联目录", "available", 5)
      ),
      remove: vi.fn<OnePixApi["project"]["remove"]>(async () => ({ removed: true })),
      rename: vi.fn<OnePixApi["project"]["rename"]>(async (id, name, revision) =>
        project(id, name, "available", revision + 1)
      ),
      renameTask: vi.fn<OnePixApi["project"]["renameTask"]>(async (taskId, title) => ({
        created_at: "2026-08-14T02:00:00.000Z",
        display_title: title,
        output_policy: "global",
        revision: 2,
        schema_version: 1,
        task_id: taskId,
        updated_at: "2026-08-14T02:02:00.000Z",
      })),
    } as unknown as OnePixApi["project"],
  };
  return { api, taskByGroup };
}

type SidebarFixtureProps = React.ComponentProps<typeof ProjectSidebar> & {
  readonly viewedTaskSession?: TaskSessionDetailViewV1 | undefined;
};

function SidebarFixture({ viewedTaskSession, ...props }: SidebarFixtureProps) {
  const taskActivity = useSidebarTaskActivity(props.api.taskSession, viewedTaskSession, undefined);
  return <StudioFrame panel="conversation" locale="zh-CN" title="onePix" showContext={false}
    main={null} context={null}
    projects={<ProjectSidebar {...props} taskActivity={taskActivity} />}
    footer={<ConfigurationNavigation destination={props.destination} onNavigate={props.onNavigate} />}
  />;
}

function renderSidebar(
  api: ReturnType<typeof harness>["api"],
  overrides: Partial<SidebarFixtureProps> = {},
) {
  const props: SidebarFixtureProps = {
    api,
    destination: { kind: "new-task" },
    newTaskDisabled: false,
    onNavigate: vi.fn(),
    onNewTask: vi.fn(),
    onNewTaskForProject: vi.fn(),
    onProjectRemoved: vi.fn(),
    onProjectsChanged: vi.fn(),
    ...overrides,
  };
  const localized = (
    nextProps: SidebarFixtureProps,
  ): React.JSX.Element => (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <SidebarFixture {...nextProps} />
    </LocaleProvider>
  );
  const rendered = render(localized(props));
  return {
    ...props,
    rerenderSidebar: (
      next: Partial<SidebarFixtureProps>,
    ) => rendered.rerender(localized({ ...props, ...next })),
  };
}

function projectTask(
  taskSessionId: TaskSessionSummaryViewV1["task_session_id"],
  title: string,
  parentTaskSessionId?: TaskSessionSummaryViewV1["task_session_id"],
) {
  return taskSessionSummaryViewSchema.parse({
    schema_version: 1, task_session_id: taskSessionId, display_title: title,
    kind: "manual", phase: "idle", revision: 1, output_policy: "project",
    project_id: PROJECT_A, run_count: 1,
    created_at: "2026-10-13T00:00:00Z", updated_at: "2026-10-13T00:01:00Z",
    ...(parentTaskSessionId ? { parent_task_session_id: parentTaskSessionId } : {}),
  });
}

function archivedDetail(task: TaskSessionSummaryViewV1): TaskSessionDetailViewV1 {
  const { run_count: _runCount, can_archive: _canArchive, ...fields } = task;
  return taskSessionDetailViewSchema.parse({
    ...fields, revision: task.revision + 1, archived_at: "2026-10-13T00:03:00Z",
    agent_attempt_ids: [], conversation: [], runs: [],
  });
}

afterEach(() => cleanup());

describe("ProjectSidebar", () => {
  it("uses the official navigation shell and retains the host's project admission rule", async () => {
    const { api } = harness({ projects: [] });
    const { onNewTask } = renderSidebar(api, { newTaskDisabled: true });
    const sidebar = screen.getByTestId("project-sidebar");
    expect(sidebar.closest('[data-slot="sidebar"]')?.querySelector("[data-sidebar-toggle]")).toBeTruthy();
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "新任务" });
    expect(button.disabled).toBe(true);
    button.click();
    expect(onNewTask).not.toHaveBeenCalled();
  });

  it("keeps creation-ordered projects and sorts root tasks and child siblings by their own latest changes", async () => {
    const { api } = harness({ projects: [project(PROJECT_B, "Zulu"), project(PROJECT_A, "Alpha")] });
    const id = (character: string) => `task_session_${character.repeat(26)}` as const;
    const parent = projectTask(id("p"), "父任务");
    const olderChild = projectTask(id("a"), "早期子任务", parent.task_session_id);
    const newerChild = { ...projectTask(id("b"), "最近修改的子任务", parent.task_session_id), updated_at: "2026-10-14T00:00:00Z" };
    const newerRoot = { ...projectTask(id("r"), "刚创建的任务"), created_at: "2026-10-15T00:00:00Z", updated_at: "2026-10-15T00:00:00Z" };
    const otherOld = { ...projectTask(id("o"), "早期其他任务"), project_id: undefined, output_policy: "global" as const };
    const otherNew = { ...projectTask(id("n"), "最近其他任务"), project_id: undefined, output_policy: "global" as const, updated_at: "2026-10-14T00:00:00Z" };
    let projectRows = [olderChild, parent, newerChild, newerRoot];
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.project_id === PROJECT_A ? projectRows : query.project_id === null ? [otherOld, otherNew] : [],
    }));
    const mounted = renderSidebar(api);
    await userEvent.click(await screen.findByRole("button", { name: "展开Alpha" }));
    await screen.findByRole("button", { name: newerRoot.display_title });
    const labels = (selector: string) => [...document.querySelectorAll(selector)].map(node => node.textContent);
    expect(labels(".project-tree > .project-group > .project-row .project-row-label-text")).toEqual(["Zulu", "Alpha", "其他"]);
    const roots = `[data-project-id='${PROJECT_A}'] .project-task-list > li > .project-task-row .project-task-label`;
    expect(labels(roots)).toEqual([newerRoot.display_title, parent.display_title]);
    expect(labels(".project-child-task-list .project-task-label")).toEqual([newerChild.display_title, olderChild.display_title]);
    expect(labels(".project-group--other .project-task-label")).toEqual([otherNew.display_title, otherOld.display_title]);

    projectRows = [olderChild, { ...parent, revision: 2, updated_at: "2026-10-16T00:00:00Z" }, newerChild, newerRoot];
    mounted.rerenderSidebar({ historyRefreshRevision: 1 });
    await waitFor(() => expect(labels(roots)).toEqual([parent.display_title, newerRoot.display_title]));
  });

  it("remembers scoped sibling drags and leaves Other fixed below the projects", async () => {
    const { api } = harness({ projects: [project(PROJECT_A, "项目甲"), project(PROJECT_B, "项目乙")] });
    const id = (character: string) => `task_session_${character.repeat(26)}` as const;
    const parent = projectTask(id("p"), "父任务甲");
    const root = projectTask(id("r"), "普通任务甲");
    const first = projectTask(id("a"), "子任务甲一", parent.task_session_id);
    const second = projectTask(id("b"), "子任务甲二", parent.task_session_id);
    const otherTask = (character: string, label: string) => ({ ...projectTask(id(character), label), project_id: undefined, output_policy: "global" as const });
    const otherFirst = otherTask("c", "其他任务一"), otherSecond = otherTask("d", "其他任务二");
    let projectRows = [parent, root, first, second];
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.project_id === PROJECT_A ? projectRows : query.project_id === null ? [otherFirst, otherSecond] : [],
    }));
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
    const reorder = (source: Element, target: Element, position: "before" | "after" = "before") => {
      const dataTransfer = { setData: vi.fn(), effectAllowed: "none", dropEffect: "none" };
      const clientY = position === "before" ? -10 : 10;
      fireEvent.dragStart(source, { dataTransfer });
      // happy-dom does not forward pointer coordinates from DragEventInit.
      for (const event of [createEvent.dragOver(target, { dataTransfer }), createEvent.drop(target, { dataTransfer })]) {
        Object.defineProperty(event, "clientY", { value: clientY });
        fireEvent(target, event);
      }
      fireEvent.dragEnd(source, { dataTransfer });
    };
    const taskButton = (name: string) => screen.getByRole("button", { name });
    const taskRow = (name: string) => taskButton(name).closest(".project-task-row")!;
    const projectLabel = (name: string) => screen.getByText(name, { exact: true }).closest(".project-row-label")!;
    const projectRow = (name: string) => projectLabel(name).closest(".project-row")!;
    const labels = (selector: string) => [...document.querySelectorAll(selector)].map(node => node.textContent);
    const projects = ".project-tree > .project-group > .project-row .project-row-label-text";
    const roots = `[data-project-id='${PROJECT_A}'] .project-task-list > li > .project-task-row .project-task-label`;
    const children = ".project-child-task-list .project-task-label";
    const otherRoots = ".project-group--other .project-task-label";
    try {
      const initial = renderSidebar(api);
      await userEvent.click(await screen.findByRole("button", { name: "展开项目甲" }));
      await screen.findByRole("button", { name: first.display_title });
      await screen.findByRole("button", { name: otherFirst.display_title });
      expect(projectLabel("其他").getAttribute("draggable")).not.toBe("true");
      reorder(projectLabel("项目甲"), projectRow("其他"), "after");
      reorder(taskButton(root.display_title), taskRow(first.display_title));
      reorder(taskButton(otherFirst.display_title), taskRow(parent.display_title));
      expect(labels(projects)).toEqual(["项目甲", "项目乙", "其他"]);
      expect(labels(roots)).toEqual([parent.display_title, root.display_title]);
      expect(labels(children)).toEqual([first.display_title, second.display_title]);

      reorder(projectLabel("项目乙"), projectRow("项目甲"));
      reorder(taskButton(parent.display_title), taskRow(root.display_title), "after");
      reorder(taskButton(second.display_title), taskRow(first.display_title));
      fireEvent.keyDown(taskButton(otherSecond.display_title), { altKey: true, key: "ArrowUp" });
      expect(labels(projects)).toEqual(["项目乙", "项目甲", "其他"]);
      expect(labels(roots)).toEqual([root.display_title, parent.display_title]);
      expect(labels(children)).toEqual([second.display_title, first.display_title]);
      expect(labels(otherRoots)).toEqual([otherSecond.display_title, otherFirst.display_title]);
      expect(initial.onNavigate).not.toHaveBeenCalled();

      const newcomer = { ...projectTask(id("x"), "新来的任务"), updated_at: "2026-10-16T00:00:00Z" };
      projectRows = [...projectRows, newcomer];
      cleanup();
      renderSidebar(api);
      await userEvent.click(await screen.findByRole("button", { name: "展开项目甲" }));
      await screen.findByRole("button", { name: newcomer.display_title });
      expect(labels(projects)).toEqual(["项目乙", "项目甲", "其他"]);
      expect(labels(roots)).toEqual([newcomer.display_title, root.display_title, parent.display_title]);
      expect(labels(children)).toEqual([second.display_title, first.display_title]);
      expect(labels(otherRoots)).toEqual([otherSecond.display_title, otherFirst.display_title]);
      expect(api.taskSession.list).not.toHaveBeenCalledWith(expect.objectContaining({ search: expect.anything() }));
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("shows background run activity and keeps an unread result until that exact run is viewed", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const { api } = harness({ projects: [] });
    const taskSessionId = `task_session_${"r".repeat(26)}`;
    const original = { ...projectTask(taskSessionId, "后台分集"), project_id: undefined, output_policy: "global" as const };
    const run = (taskId: string, status: "running" | "completed" | "failed") => ({
      task_id: taskId, status, selected: true, ordinal: 1, artifact_available: status === "completed", updated_at: original.updated_at,
    });
    const oldRun = run("task_previous_output", "completed");
    const currentRun = run("task_current_output", "completed");
    let summary: TaskSessionSummaryViewV1 = { ...original, latest_run: oldRun, last_outcome: "completed" };
    vi.mocked(api.taskSession.list).mockImplementation(async () => ({ schema_version: 1, items: [summary] }));
    const subscribe = vi.fn((_listener: (event: unknown) => void) => () => {});
    Object.assign(api.taskSession, { onActivity: subscribe });
    const activity = () => screen.getByRole("button", { name: original.display_title })
      .closest(".project-task-row")?.querySelector("[data-task-activity]")?.getAttribute("data-task-activity");
    const publish = (next: TaskSessionSummaryViewV1) => {
      summary = next;
      const listener = subscribe.mock.lastCall?.[0];
      act(() => listener?.({ schema_version: 1, task_session_id: taskSessionId, kind: next.kind, phase: next.phase,
        latest_run: next.latest_run, last_outcome: next.last_outcome, revision: next.revision,
        updated_at: next.updated_at, timestamp: new Date().toISOString() }));
    };
    const viewed = (selected: typeof oldRun) => {
      const { run_count: _count, ...fields } = original;
      return taskSessionDetailViewSchema.parse({ ...fields, agent_attempt_ids: [], conversation: [], runs: [selected], revision: 2, last_outcome: "completed" });
    };
    try {
      renderSidebar(api);
      await screen.findByRole("button", { name: original.display_title });
      expect(activity()).toBeUndefined();
      publish({ ...original, revision: 2, phase: "running", latest_run: run(currentRun.task_id, "running") });
      await waitFor(() => expect(activity()).toBe("running"));
      publish({ ...original, revision: 2, latest_run: currentRun, last_outcome: "cancelled" });
      await waitFor(() => expect(activity()).toBe("unread"));

      const target = { kind: "task-session" as const, task_session_id: taskSessionId };
      cleanup();
      const reopened = renderSidebar(api, { destination: target, viewedTaskSession: viewed(oldRun) });
      await screen.findByRole("button", { name: original.display_title });
      expect(activity()).toBe("unread");
      reopened.rerenderSidebar({ viewedTaskSession: viewed(currentRun) });
      await waitFor(() => expect(activity()).toBeUndefined());

      reopened.rerenderSidebar({ destination: { kind: "new-task" }, viewedTaskSession: undefined });
      publish({ ...original, revision: 3, last_outcome: "failed", latest_run: run("task_failed_output", "failed") });
      await waitFor(() => expect(activity()).toBe("unread-error"));
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("marks each background agent reply unread until that turn is viewed, even without a media run", () => {
    const { api } = harness();
    const original = { ...projectTask(`task_session_${"f".repeat(26)}`, "后台对话"), kind: "agent" as const, run_count: 0 };
    const turn = (revision: number, status: "active" | "yielded" | "cancelled" | "failed" | "finished") => ({
      ...original, phase: status === "active" ? "running" as const : "idle" as const,
      activity_turn: { id: "continuation_sidebar", status, revision },
    });
    const detail = (summary: ReturnType<typeof turn>): TaskSessionDetailViewV1 => {
      const {run_count: _count, ...fields} = summary;
      return { ...fields, conversation: [], runs: [], agent_attempt_ids: [] };
    };
    const subscribe = vi.fn((_listener: (event: unknown) => void) => () => {});
    Object.assign(api.taskSession, { onActivity: subscribe });
    const hook = renderHook(({ viewed }: { viewed?: TaskSessionDetailViewV1 }) =>
      useSidebarTaskActivity(api.taskSession, viewed, undefined), { initialProps: {} });
    const marker = () => hook.result.current.activityForTask(original);
    let observedAt = Date.now();
    const list = (summary: ReturnType<typeof turn>) =>
      act(() => hook.result.current.observeSummaries([summary], ++observedAt));
    const live = (summary: ReturnType<typeof turn>) =>
      act(() => subscribe.mock.lastCall?.[0]({ ...summary, timestamp: new Date(++observedAt).toISOString() }));

    list(turn(7, "yielded"));
    expect(marker()).toBeUndefined();
    live(turn(10, "active"));
    expect(marker()).toBe("running");
    list(turn(13, "yielded"));
    expect(marker()).toBe("unread");
    list(turn(10, "active"));
    hook.rerender({ viewed: detail(turn(7, "yielded")) });
    expect(marker()).toBe("unread");
    hook.rerender({ viewed: detail(turn(13, "yielded")) });
    expect(marker()).toBeUndefined();
    hook.rerender({});
    live(turn(16, "active"));
    live(turn(19, "yielded"));
    expect(marker()).toBe("unread");
    live(turn(21, "active"));
    live(turn(22, "cancelled"));
    expect(marker()).toBeUndefined();
    list(turn(25, "failed"));
    expect(marker()).toBe("unread-error");
    hook.rerender({ viewed: detail(turn(25, "failed")) });
    expect(marker()).toBeUndefined();
    list(turn(30, "finished"));
    expect(marker()).toBe("unread");
    live(turn(33, "active"));
    hook.rerender({ viewed: detail(turn(36, "yielded")) });
    hook.rerender({});
    live(turn(36, "yielded"));
    expect(marker()).toBeUndefined();
  });

  it("keeps a newer conversation reply unread while its previous media output is open", () => {
    const { api } = harness();
    const output = task();
    const agent = {
      ...projectTask(`task_session_${"g".repeat(26)}`, "继续对话"), kind: "agent" as const,
      latest_run: { ordinal: 1, artifact_available: true, selected: true, status: "completed" as const,
        updated_at: output.updated_at, task_id: output.task_id },
    };
    const { result } = renderHook(() => useSidebarTaskActivity(api.taskSession, undefined, output));
    act(() => result.current.observeSummaries([agent], 1));
    expect(result.current.activityForTask(agent)).toBeUndefined();
    act(() => result.current.observeSummaries([{ ...agent, phase: "running" }], 2));
    act(() => result.current.observeSummaries([{ ...agent, activity_turn: { id: "conversation_new", revision: 12, status: "yielded" } }], 3));
    expect(result.current.activityForTask(agent)).toBe("unread");
  });

  it("shows the result of a later media run after the previous reply was read", () => {
    const { api } = harness();
    const activity_turn = { id: "conversation_before_run", revision: 7, status: "yielded" as const };
    const agent = { ...projectTask(`task_session_${"k".repeat(26)}`, "审批后生成"), kind: "agent" as const, activity_turn };
    const { result } = renderHook(() => useSidebarTaskActivity(api.taskSession, undefined, undefined));
    act(() => result.current.observeSummaries([agent], 1));
    expect(result.current.activityForTask(agent)).toBeUndefined();
    const run = { ordinal: 1, artifact_available: false, selected: true, task_id: "task_after_approval",
      updated_at: agent.updated_at, status: "running" as const };
    act(() => result.current.observeSummaries([{ ...agent, phase: "running", latest_run: run }], 2));
    const completed = { ...agent, latest_run: { ...run, status: "completed" as const },
      activity_turn: { ...activity_turn, superseded_by_run: true as const } };
    act(() => result.current.observeSummaries([completed], 3));
    expect(result.current.activityForTask(agent)).toBe("unread");
  });

  it("uses the conversation skill puzzle icon in expanded and compact configuration navigation", async () => {
    const { api } = harness();
    renderSidebar(api);
    expect(screen.getByRole("button", { name: "技能" }).querySelector("svg.lucide-puzzle")).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "收起设置区" }));
    await userEvent.click(screen.getByRole("button", { name: "打开设置区菜单" }));
    expect(screen.getByRole("menuitem", { name: "技能" }).querySelector("svg.lucide-puzzle")).not.toBeNull();
  });

  it("collapses only the configuration entries and restores the selected entry when expanded", async () => {
    const { api } = harness();
    renderSidebar(api, { destination: { kind: "configuration", section: "knowledge" } });
    await screen.findByText("春季新品");
    expect(screen.getByRole("button", { name: "知识" }).getAttribute("aria-current")).toBe("page");
    await userEvent.click(screen.getByRole("button", { name: "收起设置区" }));
    expect(screen.queryByRole("navigation", { name: "配置" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开设置区菜单" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("project-scroll-region").contains(screen.getByText("春季新品"))).toBe(true);
    expect(screen.getByRole("button", { name: "新任务" })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "展开设置区" }));
    expect(screen.getByRole("navigation", { name: "配置" })).toBeDefined();
    expect(screen.getByRole("button", { name: "知识" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: "打开设置区菜单" })).toBeNull();
  });

  it.each([
    ["资产", "styles"], ["知识", "knowledge"],
    ["技能", "skills"], ["设置", "settings"],
  ] as const)("navigates to %s from the compact options-only configuration popup", async (label, section) => {
    const { api } = harness();
    const rendered = renderSidebar(api);
    await userEvent.click(screen.getByRole("button", { name: "收起设置区" }));
    const trigger = screen.getByRole("button", { name: "打开设置区菜单" });
    await userEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "配置" });
    expect(within(menu).getAllByRole("menuitem").map(item => item.textContent)).toEqual(["资产", "知识", "技能", "设置"]);
    expect(menu.textContent).toBe("资产知识技能设置");
    await userEvent.click(within(menu).getByRole("menuitem", { name: label }));
    expect(rendered.onNavigate).toHaveBeenCalledExactlyOnceWith({ kind: "configuration", section });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    rendered.rerenderSidebar({ destination: { kind: "configuration", section } });
    expect(screen.queryByRole("navigation", { name: "配置" })).toBeNull();
    await userEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: label }).getAttribute("aria-current")).toBe("page");
  });

  it("dismisses the compact configuration popup on outside interaction and Escape without navigating", async () => {
    const { api } = harness();
    const rendered = renderSidebar(api);
    await userEvent.click(screen.getByRole("button", { name: "收起设置区" }));
    const trigger = screen.getByRole("button", { name: "打开设置区菜单" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(document.activeElement).toBe(trigger);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("button", { name: "新任务" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(rendered.onNavigate).not.toHaveBeenCalled();
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("button", { name: "展开设置区" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("navigation", { name: "配置" })).toBeDefined();
  });

  it("supports keyboard selection in the compact configuration popup", async () => {
    const { api } = harness();
    const rendered = renderSidebar(api);
    await userEvent.click(screen.getByRole("button", { name: "收起设置区" }));
    await userEvent.click(screen.getByRole("button", { name: "打开设置区菜单" }));
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "资产" }));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "设置" }));
    await userEvent.keyboard("{Home}{ArrowDown}{Enter}");
    expect(rendered.onNavigate).toHaveBeenCalledExactlyOnceWith({ kind: "configuration", section: "knowledge" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([false, true])("opens the current retained run from a task menu (project=%s)", async projectScoped => {
    const { api } = harness();
    const current = taskSessionSummaryViewSchema.parse({
      schema_version: 1, task_session_id: `task_session_${"r".repeat(26)}`,
      display_title: "当前任务成片", kind: "manual", phase: "idle", revision: 1,
      output_policy: "global", run_count: 1,
      created_at: "2026-10-13T00:00:00Z", updated_at: "2026-10-13T00:01:00Z",
      ...(projectScoped ? { project_id: PROJECT_A } : {}),
      latest_run: { task_id: "task_current_result", ordinal: 1, selected: true,
        status: "completed", artifact_available: false, updated_at: "2026-10-13T00:01:00Z" },
    });
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.project_id === (projectScoped ? PROJECT_A : null) ? [current] : [],
    }));
    const rendered = renderSidebar(api);
    await screen.findByText("春季新品");
    if (projectScoped) await userEvent.click(screen.getByRole("button", { name: "展开春季新品" }));
    await screen.findByText(current.display_title);
    await userEvent.click(screen.getByRole("button", { name: `${current.display_title}更多操作` }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "查看产物" }));
    expect(rendered.onNavigate).toHaveBeenCalledWith({
      kind: "task", task_id: "task_current_result",
      group: projectScoped ? { kind: "project", project_id: PROJECT_A } : { kind: "other" },
    });
  });

  it("searches the durable task index and keeps group labels non-navigable", async () => {
    const { api } = harness();
    const firstId = `task_session_${"e".repeat(26)}` as const;
    const secondId = `task_session_${"f".repeat(26)}` as const;
    const list = vi.fn<OnePixApi["taskSession"]["list"]>(async (request) => ({
      items: [request.cursor === undefined ? {
        created_at: "2026-09-02T00:00:00.000Z",
        display_title: "兔子短片",
        kind: "agent" as const,
        output_policy: "global" as const,
        phase: "conversing" as const,
        project_id: PROJECT_A,
        revision: 1,
        run_count: 0,
        schema_version: 1 as const,
        task_session_id: firstId,
        updated_at: "2026-09-02T00:00:01.000Z",
      } : {
        created_at: "2026-09-02T00:00:02.000Z",
        display_title: "兔子短片续集",
        kind: "manual" as const,
        output_policy: "global" as const,
        phase: "idle" as const,
        revision: 2,
        run_count: 1,
        schema_version: 1 as const,
        task_session_id: secondId,
        updated_at: "2026-09-02T00:00:03.000Z",
      }],
      ...(request.cursor === undefined ? { next_cursor: firstId } : {}),
      schema_version: 1 as const,
    }));
    Object.assign(api, { taskSession: { list } });
    const rendered = renderSidebar(api);

    expect(await screen.findByText("春季新品")).toBeDefined();
    expect(screen.queryByRole("button", { name: "春季新品" })).toBeNull();
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索任务" }), "兔子");
    const results = await screen.findByRole("region", { name: "任务搜索结果" });
    await within(results).findByText("兔子短片");
    expect(within(results).queryByText("兔子短片续集")).toBeNull();
    await userEvent.click(within(results).getByRole("button", { name: "加载更多" }));
    expect(await within(results).findByText("兔子短片续集")).toBeDefined();
    expect(await within(results).findByText("春季新品")).toBeDefined();
    expect(within(results).queryByRole("button", { name: "春季新品" })).toBeNull();
    expect(within(results).getByText("其他")).toBeDefined();
    expect(within(results).queryByRole("button", { name: "其他" })).toBeNull();
    const agent = within(results).getByRole("button", { name: "兔子短片" });
    const manual = within(results).getByRole("button", { name: "兔子短片续集" });
    expect(within(agent).getByTitle("智能任务").querySelector("svg.lucide-message-square")).not.toBeNull();
    expect(within(manual).getByTitle("手动任务").querySelector("svg.lucide-file-text")).not.toBeNull();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({
      cursor: firstId,
      search: "兔子",
    }));
    await userEvent.click(screen.getByRole("button", { name: "兔子短片" }));
    expect(rendered.onNavigate).toHaveBeenCalledWith({
      kind: "task-session",
      task_session_id: firstId,
    });
  });

  it("keeps project and Other group labels static while preserving row controls", async () => {
    const { api } = harness();
    const rendered = renderSidebar(api);

    const projectLabel = await screen.findByText("春季新品");
    const otherLabel = screen.getByText("其他");
    expect(projectLabel.closest(".project-row-label")?.tagName).toBe("SPAN");
    expect(otherLabel.closest(".project-row-label")?.tagName).toBe("SPAN");
    expect(screen.queryByRole("button", { name: "春季新品" })).toBeNull();
    expect(screen.queryByRole("button", { name: "其他" })).toBeNull();
    expect(screen.getByRole("button", { name: "展开春季新品" })).toBeDefined();
    expect(screen.getByRole("button", { name: "收起其他" })).toBeDefined();
    expect(screen.getByRole("button", { name: "在春季新品中新建任务" })).toBeDefined();
    expect(screen.getByRole("button", { name: "春季新品更多操作" })).toBeDefined();
    expect(appCss).toMatch(/\.project-row-label\s*\{[^}]*cursor:\s*default;/u);
    expect(rendered.onNavigate).not.toHaveBeenCalled();
  });

  it("places task search directly between New Task and the project heading", async () => {
    const { api } = harness();
    renderSidebar(api);

    const sidebar = await screen.findByTestId("project-sidebar");
    const start = sidebar.querySelector(".new-task-button");
    const field = within(sidebar).getByRole("searchbox").closest(".task-search-field");
    expect(start?.nextElementSibling).toBe(field);
    expect(field?.nextElementSibling).toBe(sidebar.querySelector(".project-section-heading"));
  });

  it("disables global and project quick creation while a task workflow is active", async () => {
    const { api } = harness();
    renderSidebar(api, { newTaskDisabled: true });

    expect((await screen.findByRole("button", { name: "新任务" }) as HTMLButtonElement).disabled)
      .toBe(true);
    expect((screen.getByRole("button", {
      name: "在春季新品中新建任务",
    }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", {
      name: "在失联目录中新建任务",
    }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("loads projects and keeps New Task, the maximum scroll tree, Other, and bottom configuration in exact order", async () => {
    const { api } = harness();
    renderSidebar(api);

    const sidebar = await screen.findByTestId("project-sidebar");
    expect(within(sidebar).getByRole("button", { name: "新任务" })).toBeDefined();
    expect(within(sidebar).getByText("项目")).toBeDefined();
    expect(within(sidebar).getByText("春季新品")).toBeDefined();
    expect(within(sidebar).getByText("其他")).toBeDefined();
    const configuration = screen.getByTestId("configuration-nav");
    expect(configuration.closest('[data-slot="sidebar.settings"]')).toBeTruthy();
    expect([...configuration.querySelectorAll("button")].map(({ textContent }) => textContent))
      .toEqual(["资产", "知识", "技能", "设置"]);
    expect(within(sidebar).queryByText("配置")).toBeNull();
    const scroll = sidebar.querySelector(".project-scroll-region");
    expect(scroll?.previousElementSibling).toBe(sidebar.querySelector(".project-section-heading"));
    expect(scroll?.contains(configuration)).toBe(false);
    expect(scroll!.compareDocumentPosition(configuration) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.project.list).toHaveBeenCalledTimes(1);
  });

  it("keeps loading, empty, and bounded failure states inside the project scroll region", async () => {
    const empty = harness({ projects: [] });
    const rendered = renderSidebar(empty.api);
    const region = await screen.findByTestId("project-scroll-region");
    expect(within(region).getByText("还没有项目")).toBeDefined();
    cleanup();

    const failed = harness({ listFailure: true });
    renderSidebar(failed.api);
    expect((await screen.findByRole("alert")).textContent).toContain("项目暂时不可用");
    expect(screen.getByTestId("project-scroll-region").contains(screen.getByRole("alert")))
      .toBe(true);
    expect(screen.getByText("其他")).toBeDefined();
    expect(await screen.findByText("临时口播测试")).toBeDefined();
    expect(rendered).toBeDefined();
  });

  it("loads only expanded groups through the current task query before pagination", async () => {
    const { api } = harness();
    renderSidebar(api);

    await screen.findByText("春季新品");
    await waitFor(() => expect(api.taskSession.list).toHaveBeenCalledWith({
      project_id: null,
      page_size: 100,
      schema_version: 1,
    }));
    expect(await screen.findByText("临时口播测试")).toBeDefined();
    expect(api.taskSession.list).not.toHaveBeenCalledWith(expect.objectContaining({
      project_id: PROJECT_A,
    }));

    await userEvent.setup().click(screen.getByRole("button", { name: "展开春季新品" }));
    expect(await screen.findByText("品牌短片 v2")).toBeDefined();
    expect(api.taskSession.list).toHaveBeenCalledWith({
      project_id: PROJECT_A,
      page_size: 100,
      schema_version: 1,
    });
  });

  it("nests episodes under the owning task and preserves disclosure and navigation", async () => {
    const { api } = harness();
    const parent = projectTask(`task_session_${"p".repeat(26)}`, "分集交付");
    const other = projectTask(`task_session_${"o".repeat(26)}`, "另一部短剧");
    const first = projectTask(`task_session_${"a".repeat(26)}`, "光影谜题", parent.task_session_id);
    const second = projectTask(`task_session_${"b".repeat(26)}`, "星光地图", parent.task_session_id);
    const third = projectTask(`task_session_${"c".repeat(26)}`, "会长大的宝藏", parent.task_session_id);
    const otherEpisode = projectTask(`task_session_${"d".repeat(26)}`, "光影谜题", other.task_session_id);
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1,
      items: query.project_id === PROJECT_A ? [first, other, second, otherEpisode, third, parent] : [],
    }));
    const mounted = renderSidebar(api);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    const parentButton = await screen.findByRole("button", { name: "分集交付" });
    const branch = parentButton.closest("li")!;
    const sibling = screen.getByRole("button", { name: "另一部短剧" }).closest("li")!;
    expect(within(branch).getByRole("list").parentElement).toBe(branch);
    expect(within(branch).getAllByRole("listitem").map(item => item.textContent))
      .toEqual(["光影谜题", "星光地图", "会长大的宝藏"]);
    expect(within(sibling).getByRole("button", { name: "光影谜题" })).toBeDefined();

    const toggle = within(branch).getByRole("button", { name: "收起分集交付" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);
    expect(within(branch).queryByRole("list")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(mounted.onNavigate).not.toHaveBeenCalled();
    await user.click(parentButton);
    expect(mounted.onNavigate).toHaveBeenLastCalledWith({ kind: "task-session", task_session_id: parent.task_session_id });

    mounted.rerenderSidebar({ destination: { kind: "task-session", task_session_id: second.task_session_id } });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const episode = within(branch).getByRole("button", { name: "星光地图" });
    expect(episode.closest("[aria-current=page]")).not.toBeNull();
    await user.click(episode);
    expect(mounted.onNavigate).toHaveBeenLastCalledWith({ kind: "task-session", task_session_id: second.task_session_id });
  });

  it("keeps an episode reachable across pages and nests it once its parent arrives", async () => {
    const { api } = harness();
    const parent = projectTask(`task_session_${"p".repeat(26)}`, "较早的父任务");
    const child = projectTask(`task_session_${"c".repeat(26)}`, "最近更新的分集", parent.task_session_id);
    let currentParent = parent;
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1,
      items: query.project_id === PROJECT_A ? (query.cursor ? [currentParent] : [child]) : [],
      ...(query.project_id === PROJECT_A && !query.cursor ? { next_cursor: child.task_session_id } : {}),
    }));
    const mounted = renderSidebar(api);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    expect(await screen.findByRole("button", { name: child.display_title })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    const branch = (await screen.findByRole("button", { name: parent.display_title })).closest("li")!;
    expect(within(branch).getByRole("button", { name: child.display_title })).toBeDefined();
    expect(screen.getAllByRole("button", { name: child.display_title })).toHaveLength(1);

    // Opening a task refreshes the sidebar once its detail is loaded.
    await user.click(within(branch).getByRole("button", { name: child.display_title }));
    currentParent = { ...parent, display_title: "刷新后的父任务" };
    mounted.rerenderSidebar({
      destination: { kind: "task-session", task_session_id: child.task_session_id },
      historyRefreshRevision: 1,
    });
    const refreshedBranch = (await screen.findByRole("button", { name: currentParent.display_title })).closest("li")!;
    expect(within(refreshedBranch).getByRole("button", { name: child.display_title }).closest("[aria-current=page]")).not.toBeNull();
  });

  it("shows one row per episode across history and search, hiding shared preparation", async () => {
    const { api } = harness();
    const parent = projectTask(`task_session_${"p".repeat(26)}`, "短剧交付");
    const otherParent = projectTask(`task_session_${"q".repeat(26)}`, "另一部短剧");
    const old = {
      ...projectTask(`task_session_${"a".repeat(26)}`, "光影谜题", parent.task_session_id),
      series_child: { kind: "episode", series_id: "show", node_id: "episode_one", parent_run_ordinal: 2 } as const,
    };
    const latest = { ...old, task_session_id: `task_session_${"b".repeat(26)}` as const, kind: "agent" as const,
      series_child: { ...old.series_child, parent_run_ordinal: 3 } };
    const distinctEpisode = { ...old, task_session_id: `task_session_${"c".repeat(26)}` as const,
      series_child: { ...old.series_child, node_id: "episode_two" } };
    const distinctSeries = { ...old, task_session_id: `task_session_${"d".repeat(26)}` as const,
      display_title: "另一系列的光影谜题", series_child: { ...old.series_child, series_id: "another_show" } };
    const distinctParent = { ...old, task_session_id: `task_session_${"e".repeat(26)}` as const,
      parent_task_session_id: otherParent.task_session_id };
    const shared = { ...projectTask(`task_session_${"f".repeat(26)}`, "光影谜题素材", parent.task_session_id),
      series_child: { kind: "shared-assets" } as const };
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1,
      items: query.search ? [old, latest, shared] : query.project_id === PROJECT_A
        ? [old, shared, distinctEpisode, latest, distinctSeries, parent, distinctParent, otherParent]
        : [],
    }));
    const mounted = renderSidebar(api, { destination: { kind: "task-session", task_session_id: old.task_session_id } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));

    const branch = (await screen.findByRole("button", { name: parent.display_title })).closest("li")!;
    const visible = within(branch).getAllByRole("button", { name: "光影谜题" });
    expect(visible).toHaveLength(2);
    expect(within(branch).getByRole("button", { name: distinctSeries.display_title })).toBeDefined();
    expect(within(screen.getByRole("button", { name: otherParent.display_title }).closest("li")!)
      .getByRole("button", { name: "光影谜题" })).toBeDefined();
    expect(screen.queryByRole("button", { name: shared.display_title })).toBeNull();
    const activeEpisode = visible.find(button => button.closest("[aria-current=page]"))!;
    expect(activeEpisode).toBeDefined();
    expect(within(activeEpisode).getByTitle("智能任务").querySelector("svg.lucide-message-square")).not.toBeNull();
    await user.click(activeEpisode);
    expect(mounted.onNavigate).toHaveBeenLastCalledWith({ kind: "task-session", task_session_id: latest.task_session_id });

    await user.type(screen.getByRole("searchbox", { name: "搜索任务" }), "光影谜题");
    const results = within(screen.getByRole("region", { name: "任务搜索结果" }));
    const result = await results.findByRole("button", { name: "光影谜题" });
    expect(result.getAttribute("aria-current")).toBe("page");
    expect(within(result).getByTitle("智能任务").querySelector("svg.lucide-message-square")).not.toBeNull();
    expect(results.queryByRole("button", { name: shared.display_title })).toBeNull();
    await user.click(result);
    expect(mounted.onNavigate).toHaveBeenNthCalledWith(2, { kind: "task-session", task_session_id: latest.task_session_id });
  });

  it("opens the current episode when only an older version matches the query", async () => {
    const { api } = harness();
    const parentId = `task_session_${"p".repeat(26)}` as const;
    const latest = {
      ...projectTask(`task_session_${"a".repeat(26)}`, "光影谜题终版", parentId),
      kind: "agent" as const,
      series_child: { kind: "episode", series_id: "show", node_id: "episode_one", parent_run_ordinal: 3 } as const,
    };
    const match = {
      ...projectTask(`task_session_${"b".repeat(26)}`, "原分集标题", parentId),
      series_child: { ...latest.series_child, parent_run_ordinal: 2 }, latest_episode: latest,
    };
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.search === match.display_title ? [match] : [],
    }));
    const mounted = renderSidebar(api, { destination: { kind: "task-session", task_session_id: match.task_session_id } });
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), match.display_title);
    const result = await screen.findByRole("button", { name: latest.display_title });
    expect(result.getAttribute("aria-current")).toBe("page");
    expect(within(result).getByTitle("智能任务").querySelector("svg.lucide-message-square")).not.toBeNull();
    await user.click(result);
    expect(mounted.onNavigate).toHaveBeenLastCalledWith({ kind: "task-session", task_session_id: latest.task_session_id });
  });

  it("archives a completed parent and its selected episode without letting a stale page put either back", async () => {
    const { api } = harness();
    const parent = { ...projectTask(`task_session_${"p".repeat(26)}`, "短剧交付"), can_archive: true };
    const child = projectTask(`task_session_${"c".repeat(26)}`, "第一集", parent.task_session_id);
    const before = { schema_version: 1 as const, items: [parent, child] };
    const stale = deferred<typeof before>();
    const refreshed = deferred<Awaited<ReturnType<OnePixApi["taskSession"]["list"]>>>();
    let reads = 0;
    vi.mocked(api.taskSession.list).mockImplementation(async query => {
      if (query.project_id !== PROJECT_A) return { schema_version: 1, items: [] };
      reads++;
      return reads === 1 ? before : reads === 2 ? stale.promise : refreshed.promise;
    });
    api.taskSession.update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => archivedDetail(parent));
    const mounted = renderSidebar(api, { destination: { kind: "task-session", task_session_id: child.task_session_id } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await screen.findByText("第一集");
    mounted.rerenderSidebar({ historyRefreshRevision: 1 });
    await waitFor(() => expect(reads).toBe(2));
    await user.click(screen.getByRole("button", { name: "短剧交付更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "归档任务" }));
    await screen.findByText(/归档管理/);
    expect(api.taskSession.update).toHaveBeenCalledWith({
      schema_version: 1, task_session_id: parent.task_session_id, archived: true,
      expected_revision: 1, idempotency_key: expect.stringMatching(/^task_session_operation_/),
    });
    expect(mounted.onNavigate).toHaveBeenCalledWith({ kind: "new-task" });
    expect(api.history.deleteTask).not.toHaveBeenCalled();
    expect(screen.queryByText("短剧交付")).toBeNull();
    expect(screen.queryByText("第一集")).toBeNull();
    await act(async () => stale.resolve(before));
    expect(reads).toBe(3);
    expect(screen.queryByText("第一集")).toBeNull();
    await act(async () => refreshed.resolve({ schema_version: 1, items: [] }));
  });

  it.each(["parent", "unloaded episode"])("closes the selected %s after archiving from a search result", async selected => {
    const { api } = harness();
    const parent = { ...projectTask(`task_session_${"p".repeat(26)}`, "短剧交付"), can_archive: true };
    let archived = false;
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.search && !archived ? [parent] : [],
    }));
    api.taskSession.update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => {
      archived = true;
      return archivedDetail(parent);
    });
    const mounted = renderSidebar(api, {
      destination: {
        kind: "task-session",
        task_session_id: selected === "parent" ? parent.task_session_id : `task_session_${"c".repeat(26)}`,
      },
      selectedParentSessionId: selected === "parent" ? undefined : parent.task_session_id,
    });
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "短剧");
    await user.click(await screen.findByRole("button", { name: "归档短剧交付" }));
    await waitFor(() => expect(mounted.onNavigate).toHaveBeenCalledWith({ kind: "new-task" }));
  });

  it("only offers archive for eligible root sessions and keeps a conflicting row visible", async () => {
    const { api } = harness();
    const parent = { ...projectTask(`task_session_${"p".repeat(26)}`, "成片"), can_archive: true };
    const child = { ...projectTask(`task_session_${"c".repeat(26)}`, "分集", parent.task_session_id), can_archive: true };
    const active = { ...projectTask(`task_session_${"a".repeat(26)}`, "进行中"), can_archive: true, phase: "running" as const };
    const blocked = projectTask(`task_session_${"b".repeat(26)}`, "不可归档");
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.project_id === PROJECT_A ? [parent, child, active, blocked] : [],
    }));
    api.taskSession.update = vi.fn<OnePixApi["taskSession"]["update"]>().mockRejectedValue(new Error("revision conflict"));
    const mounted = renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    for (const name of ["分集", "进行中", "不可归档"]) {
      await user.click(await screen.findByRole("button", { name: name + "更多操作" }));
      expect(screen.queryByRole("menuitem", { name: "归档任务" })).toBeNull();
      await user.keyboard("{Escape}");
    }
    await user.click(screen.getByRole("button", { name: "成片更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "归档任务" }));
    expect((await screen.findByRole("alert")).textContent).toContain("归档失败");
    expect(screen.getByText("成片")).toBeDefined();
    expect(mounted.onNavigate).not.toHaveBeenCalled();
  });

  it("refreshes the current search after archiving without stealing a newer selection", async () => {
    const { api } = harness();
    const item = { ...projectTask(`task_session_${"m".repeat(26)}`, "木木的故事"), can_archive: true };
    const done = deferred<void>();
    let archived = false;
    vi.mocked(api.taskSession.list).mockImplementation(async query => ({
      schema_version: 1, items: query.search && !archived ? [item] : [],
    }));
    api.taskSession.update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => {
      await done.promise;
      archived = true;
      return archivedDetail(item);
    });
    const mounted = renderSidebar(api, { destination: { kind: "task-session", task_session_id: item.task_session_id } });
    const user = userEvent.setup();
    const search = screen.getByRole<HTMLInputElement>("searchbox");
    await user.type(search, "木木");
    const action = await screen.findByRole("button", { name: "归档木木的故事" });
    await user.click(action);
    expect(action.hasAttribute("disabled")).toBe(true);
    mounted.rerenderSidebar({ destination: { kind: "task-session", task_session_id: `task_session_${"z".repeat(26)}` } });
    await act(async () => done.resolve());
    await screen.findByText("没有匹配的任务");
    expect(search.value).toBe("木木");
    expect(mounted.onNavigate).not.toHaveBeenCalled();
  });

  it("removes a deleted episode version even while its earlier version awaits refresh", async () => {
    const { api } = harness();
    const parent = projectTask(`task_session_${"p".repeat(26)}`, "短剧交付");
    const latest = {
      ...projectTask(`task_session_${"a".repeat(26)}`, "光影谜题终版", parent.task_session_id),
      series_child: { kind: "episode", series_id: "show", node_id: "episode_one", parent_run_ordinal: 3 } as const,
    };
    const old = {
      ...projectTask(`task_session_${"b".repeat(26)}`, "光影谜题旧版", parent.task_session_id),
      series_child: { ...latest.series_child, parent_run_ordinal: 2 }, latest_episode: latest,
    };
    const nextPage = deferred<Awaited<ReturnType<OnePixApi["taskSession"]["list"]>>>();
    let deleted = false;
    vi.mocked(api.taskSession.list).mockImplementation(async query => query.project_id === PROJECT_A && deleted
      ? nextPage.promise : { schema_version: 1, items: query.project_id === PROJECT_A ? [parent, old, latest] : [] });
    api.taskSession.delete = vi.fn<OnePixApi["taskSession"]["delete"]>(async request => {
      deleted = true;
      return { removed: true, task_session_id: request.task_session_id };
    });
    renderSidebar(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await user.click(await screen.findByRole("button", { name: `${latest.display_title}更多操作` }));
    await user.click(screen.getByRole("menuitem", { name: "删除此分集版本" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除此分集版本" }));
    expect(await screen.findByRole("button", { name: old.display_title })).toBeDefined();
    expect(screen.queryByRole("button", { name: latest.display_title })).toBeNull();
    expect(api.taskSession.delete).toHaveBeenCalledWith(expect.objectContaining({ task_session_id: latest.task_session_id }));
  });

  it("creates a folder project only after confirmation and opens a new task for it", async () => {
    const { api } = harness();
    const props = renderSidebar(api);
    const user = userEvent.setup();
    await screen.findByText("春季新品");

    await user.click(screen.getByRole("button", { name: "新建文件夹项目" }));
    expect(api.project.pickFolder).toHaveBeenCalledTimes(1);
    const name = await screen.findByRole("textbox", { name: "项目名称" });
    expect((name as HTMLInputElement).value).toBe("新目录项目");
    await user.clear(name);
    await user.type(name, "发布会项目");
    await user.click(screen.getByRole("button", { name: "创建并打开" }));

    await waitFor(() => expect(api.project.create).toHaveBeenCalledTimes(1));
    expect(api.project.create).toHaveBeenCalledWith(SELECTION, "发布会项目");
    expect(props.onNewTaskForProject).toHaveBeenCalledWith(`project_${"d".repeat(26)}`);
    expect(props.onNavigate).not.toHaveBeenCalled();
  });

  it("does not let a stale initial project list overwrite a newly created project", async () => {
    const { api } = harness();
    const initialList = deferred<readonly RendererProjectSummaryV1[]>();
    const existing = project(PROJECT_A, "春季新品");
    const created = project(`project_${"d".repeat(26)}`, "新目录项目");
    vi.mocked(api.project.list)
      .mockReturnValueOnce(initialList.promise)
      .mockResolvedValueOnce([existing, created]);
    renderSidebar(api);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "新建文件夹项目" }));
    await user.click(await screen.findByRole("button", { name: "创建并打开" }));
    expect(await screen.findByText("新目录项目")).toBeDefined();

    await act(async () => {
      initialList.resolve([existing]);
      await initialList.promise;
    });
    expect(await screen.findByText("春季新品")).toBeDefined();
    expect(screen.getByText("新目录项目")).toBeDefined();
    expect(api.project.list).toHaveBeenCalledTimes(2);
  });

  it("reloads expanded grouped history when a completed execution advances the refresh revision", async () => {
    const { api, taskByGroup } = harness({ projects: [] });
    const rendered = renderSidebar(api, { historyRefreshRevision: 0 });
    expect(await screen.findByText("临时口播测试")).toBeDefined();
    const completed = task({
      project_id: undefined,
      task_id: "task_sidebar_newly_completed",
      title: "刚完成的全局任务",
    });
    taskByGroup.set("other", [completed]);

    rendered.rerenderSidebar({ historyRefreshRevision: 1 });

    expect(await screen.findByText("刚完成的全局任务")).toBeDefined();
    expect(api.taskSession.list).toHaveBeenCalledTimes(2);
  });

  it("refreshes projects and open task groups from the project heading", async () => {
    const { api, taskByGroup } = harness();
    const newProjectId = `project_${"c".repeat(26)}` as const;
    const user = userEvent.setup();
    renderSidebar(api);
    await user.click(await screen.findByRole("button", { name: "展开春季新品" }));
    await screen.findByText("品牌短片 v2");
    await screen.findByText("临时口播测试");

    vi.mocked(api.project.list).mockResolvedValue([
      project(PROJECT_A, "春季新品"),
      project(PROJECT_B, "失联目录", "missing", 4),
      project(newProjectId, "外部新增项目"),
    ]);
    taskByGroup.set(`project:${PROJECT_A}`, [task({
      project_id: PROJECT_A,
      title: "外部创建的项目任务",
    })]);
    taskByGroup.set("other", [task({ title: "外部创建的全局任务" })]);

    const refresh = screen.getByRole("button", { name: "刷新项目和任务" });
    expect(refresh.nextElementSibling).toBe(screen.getByRole("button", { name: "新建文件夹项目" }));
    await user.click(refresh);

    expect(await screen.findByText("外部新增项目")).toBeDefined();
    expect(await screen.findByText("外部创建的项目任务")).toBeDefined();
    expect(await screen.findByText("外部创建的全局任务")).toBeDefined();
    expect(api.taskSession.list).not.toHaveBeenCalledWith(expect.objectContaining({ project_id: newProjectId }));
  });

  it("refreshes active task search without clearing the query", async () => {
    const { api } = harness();
    let title = "口播草稿";
    vi.mocked(api.taskSession.list).mockImplementation(async (request) =>
      request.search === "口播" ? liveTaskPage(title) : { schema_version: 1, items: [] }
    );
    const user = userEvent.setup();
    renderSidebar(api);
    const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索任务" });
    await user.type(search, "口播");
    const results = screen.getByRole("region", { name: "任务搜索结果" });
    await within(results).findByText("口播草稿");

    title = "口播成片";
    await user.click(screen.getByRole("button", { name: "刷新项目和任务" }));

    expect(await within(results).findByText("口播成片")).toBeDefined();
    expect(within(results).queryByText("口播草稿")).toBeNull();
    expect(search.value).toBe("口播");
  });

  it("keeps a completed project rename when an older refresh finishes", async () => {
    const { api } = harness({ projects: [project(PROJECT_A, "春季新品")] });
    const pendingRefresh = deferred<readonly RendererProjectSummaryV1[]>();
    const user = userEvent.setup();
    renderSidebar(api);
    await screen.findByText("春季新品");
    vi.mocked(api.project.list).mockReturnValueOnce(pendingRefresh.promise);
    await user.click(screen.getByRole("button", { name: "刷新项目和任务" }));

    await user.click(screen.getByRole("button", { name: "春季新品更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名项目" }));
    const input = screen.getByRole("textbox", { name: "重命名春季新品" });
    await user.clear(input);
    await user.type(input, "新品推广");
    await user.click(screen.getByRole("button", { name: "保存项目名称" }));
    await screen.findByText("新品推广");

    await act(async () => pendingRefresh.resolve([project(PROJECT_A, "春季新品")]));
    expect(screen.getByText("新品推广")).toBeDefined();
    expect(screen.queryByText("春季新品")).toBeNull();
  });

  it("picker cancellation creates nothing and expired selection returns one inline error", async () => {
    const cancelled = harness();
    vi.mocked(cancelled.api.project.pickFolder).mockResolvedValueOnce(undefined);
    renderSidebar(cancelled.api);
    await screen.findByText("春季新品");
    await userEvent.setup().click(screen.getByRole("button", { name: "新建文件夹项目" }));
    await waitFor(() => expect(cancelled.api.project.pickFolder).toHaveBeenCalledTimes(1));
    expect(cancelled.api.project.create).not.toHaveBeenCalled();
    cleanup();

    const expired = harness();
    vi.mocked(expired.api.project.create).mockRejectedValueOnce({
      code: "PROJECT_INVALID_SELECTION",
    });
    renderSidebar(expired.api);
    const user = userEvent.setup();
    await screen.findByText("春季新品");
    await user.click(screen.getByRole("button", { name: "新建文件夹项目" }));
    await user.click(await screen.findByRole("button", { name: "创建并打开" }));
    expect((await screen.findByRole("alert")).textContent).toContain("文件夹选择已过期");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "重新选择文件夹" })).toBeDefined();
  });

  it("keeps an unavailable project visible and relocates only its matching revision", async () => {
    const { api } = harness();
    renderSidebar(api);
    const user = userEvent.setup();
    await screen.findByText("失联目录");
    expect(screen.getByText("目录不可用")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "重新定位失联目录" }));
    expect(api.project.relocate).toHaveBeenCalledWith(PROJECT_B, 4);
    await waitFor(() => expect(screen.queryByText("目录不可用")).toBeNull());
  });

  it("preserves an unavailable record when relocation is cancelled", async () => {
    const { api } = harness();
    vi.mocked(api.project.relocate).mockResolvedValueOnce(undefined);
    renderSidebar(api);

    await screen.findByText("失联目录");
    await userEvent.setup().click(screen.getByRole("button", {
      name: "重新定位失联目录",
    }));

    await waitFor(() => expect(api.project.relocate).toHaveBeenCalledWith(PROJECT_B, 4));
    expect(screen.getByText("失联目录")).toBeDefined();
    expect(screen.getByText("目录不可用")).toBeDefined();
  });

  it("ignores a stale relocation result after a successful project rename advances revision", async () => {
    const { api } = harness();
    const pendingRelocation = deferred<RendererProjectSummaryV1 | undefined>();
    vi.mocked(api.project.relocate).mockReturnValueOnce(pendingRelocation.promise);
    renderSidebar(api);
    const user = userEvent.setup();

    await screen.findByText("失联目录");
    await user.click(screen.getByRole("button", { name: "重新定位失联目录" }));
    await user.click(screen.getByRole("button", { name: "失联目录更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名项目" }));
    const input = screen.getByRole("textbox", { name: "重命名失联目录" });
    await user.clear(input);
    await user.type(input, "重新命名项目");
    await user.click(screen.getByRole("button", { name: "保存项目名称" }));
    expect(await screen.findByText("重新命名项目")).toBeDefined();

    pendingRelocation.resolve(project(PROJECT_B, "失联目录", "available", 5));
    await pendingRelocation.promise;
    await waitFor(() => expect(screen.getByText("重新命名项目")).toBeDefined());
    expect(screen.queryByText("失联目录")).toBeNull();
  });
});

function liveTaskPage(title:string){return {schema_version:1 as const,items:[taskSessionSummaryViewSchema.parse({schema_version:1,task_session_id:`task_session_${"e".repeat(26)}`,kind:"agent",phase:"running",revision:1,created_at:"2026-08-14T02:00:00.000Z",updated_at:"2026-08-14T02:00:00.000Z",display_title:title,output_policy:"global",run_count:0})]};}
it("coalesces frequent group refreshes into one in-flight list and one trailing read without starving snapshots",async()=>{
 const {api}=harness({projects:[]}),current=deferred<ReturnType<typeof liveTaskPage>>(),trailing=deferred<ReturnType<typeof liveTaskPage>>();
 vi.mocked(api.taskSession.list).mockResolvedValueOnce(liveTaskPage("初始任务")).mockReturnValueOnce(current.promise).mockReturnValueOnce(trailing.promise);
 const mounted=renderSidebar(api,{historyRefreshRevision:0});await screen.findByText("初始任务");
 mounted.rerenderSidebar({historyRefreshRevision:1});await waitFor(()=>expect(api.taskSession.list).toHaveBeenCalledTimes(2));
 mounted.rerenderSidebar({historyRefreshRevision:2});mounted.rerenderSidebar({historyRefreshRevision:3});
 expect(api.taskSession.list).toHaveBeenCalledTimes(2);
 await act(async()=>current.resolve(liveTaskPage("已读取的中间快照")));
 await screen.findByText("已读取的中间快照");expect(api.taskSession.list).toHaveBeenCalledTimes(3);
 await act(async()=>trailing.resolve(liveTaskPage("最新任务")));await screen.findByText("最新任务");expect(api.taskSession.list).toHaveBeenCalledTimes(3);
});
it.each(["conflict","unavailable"] as const)("keeps existing group tasks visible after finite retryable %s and uses the existing explicit retry",async code=>{
 const {api}=harness({projects:[]});vi.mocked(api.taskSession.list).mockResolvedValueOnce(liveTaskPage("保留的任务")).mockRejectedValueOnce({code,retryable:true}).mockResolvedValueOnce(liveTaskPage("刷新后的任务"));
 const mounted=renderSidebar(api,{historyRefreshRevision:0});await screen.findByText("保留的任务");mounted.rerenderSidebar({historyRefreshRevision:1});await screen.findByRole("alert");
 expect(screen.getByText("保留的任务")).toBeDefined();expect(api.taskSession.list).toHaveBeenCalledTimes(2);
 await userEvent.setup().click(screen.getByRole("button",{name:"重试"}));await screen.findByText("刷新后的任务");expect(screen.queryByRole("alert")).toBeNull();expect(api.taskSession.list).toHaveBeenCalledTimes(3);
});
it.each([{code:"denied",retryable:false},{code:"untrusted_sender",retryable:false},{code:"internal_error",retryable:true},{code:"conflict",retryable:false}])("keeps permanent or unclassified refresh errors visible and clears stale task access: $code/$retryable",async error=>{
 const {api}=harness({projects:[]});vi.mocked(api.taskSession.list).mockResolvedValueOnce(liveTaskPage("先前的任务")).mockRejectedValueOnce(error);
 const mounted=renderSidebar(api,{historyRefreshRevision:0});await screen.findByText("先前的任务");mounted.rerenderSidebar({historyRefreshRevision:1});await screen.findByRole("alert");expect(screen.queryByText("先前的任务")).toBeNull();
});
it("discards an old API scope response and its queued refresh after replacing the task source",async()=>{
 const first=harness({projects:[]}),second=harness({projects:[]}),old=deferred<ReturnType<typeof liveTaskPage>>(),fresh=deferred<ReturnType<typeof liveTaskPage>>();
 vi.mocked(first.api.taskSession.list).mockReturnValueOnce(old.promise);vi.mocked(second.api.taskSession.list).mockReturnValueOnce(fresh.promise);
 const mounted=renderSidebar(first.api,{historyRefreshRevision:0});await waitFor(()=>expect(first.api.taskSession.list).toHaveBeenCalledOnce());mounted.rerenderSidebar({historyRefreshRevision:1});
 mounted.rerenderSidebar({api:second.api});await waitFor(()=>expect(second.api.taskSession.list).toHaveBeenCalledOnce());
 await act(async()=>old.resolve(liveTaskPage("外来旧来源任务")));expect(screen.queryByText("外来旧来源任务")).toBeNull();expect(first.api.taskSession.list).toHaveBeenCalledOnce();
 await act(async()=>fresh.resolve(liveTaskPage("当前来源任务")));await screen.findByText("当前来源任务");
});
it("does not start a queued list refresh after its group unmounts",async()=>{
 const {api}=harness({projects:[]}),pending=deferred<ReturnType<typeof liveTaskPage>>();vi.mocked(api.taskSession.list).mockReturnValueOnce(pending.promise);
 const mounted=renderSidebar(api,{historyRefreshRevision:0});await waitFor(()=>expect(api.taskSession.list).toHaveBeenCalledOnce());mounted.rerenderSidebar({historyRefreshRevision:1});
 await userEvent.setup().click(screen.getByRole("button",{name:"收起其他"}));await act(async()=>pending.resolve(liveTaskPage("卸载后的任务")));
 expect(screen.queryByText("卸载后的任务")).toBeNull();expect(api.taskSession.list).toHaveBeenCalledOnce();
});
it.each(["success","failure"] as const)("never restores a deleted row from a pending %s snapshot and still performs one trailing read",async outcome=>{
 const {api}=harness({projects:[]}),pending=Promise.withResolvers<ReturnType<typeof liveTaskPage>>(),trailing=deferred<ReturnType<typeof liveTaskPage>>();
 const before=liveTaskPage("待删除任务");before.items[0]!.phase="idle";
 vi.mocked(api.taskSession.list).mockResolvedValueOnce(before).mockReturnValueOnce(pending.promise).mockReturnValueOnce(trailing.promise);
 api.taskSession.delete=vi.fn<OnePixApi["taskSession"]["delete"]>(async request=>({removed:true as const,task_session_id:request.task_session_id}));
 const mounted=renderSidebar(api,{historyRefreshRevision:0});await screen.findByText("待删除任务");mounted.rerenderSidebar({historyRefreshRevision:1});await waitFor(()=>expect(api.taskSession.list).toHaveBeenCalledTimes(2));
 const user=userEvent.setup();await user.click(screen.getByRole("button",{name:"待删除任务更多操作"}));await user.click(screen.getByRole("menuitem",{name:"删除任务"}));
 await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:"删除任务"}));await waitFor(()=>expect(screen.queryByText("待删除任务")).toBeNull());
 if(outcome==="success")await act(async()=>pending.resolve(before));
 else await act(async()=>pending.reject({code:"unavailable",retryable:true}));
 expect(screen.queryByText("待删除任务")).toBeNull();expect(api.taskSession.list).toHaveBeenCalledTimes(3);
 await act(async()=>trailing.resolve({schema_version:1,items:[]}));expect(screen.queryByText("待删除任务")).toBeNull();
});
