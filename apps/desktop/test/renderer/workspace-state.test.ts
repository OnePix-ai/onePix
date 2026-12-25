import { describe, expect, test } from "vitest";

import {
  initialWorkspaceState,
  reduceWorkspaceState,
  workspaceViewport,
} from "../../src/renderer/src/features/workspace/workspace-state.js";

const PROJECT_A = "project_01k00000000000000000000000";
const PROJECT_B = "project_01k00000000000000000000001";

describe("workspace state", () => {
  test("isolates draft file permissions by root and clears them for a fresh task", () => {
    let state = initialWorkspaceState();
    state=reduceWorkspaceState(state,{type:"new-task.file-permissions-changed",scope:"global",rules:[{schema_version:1,path:"",write:true}]});
    state=reduceWorkspaceState(state,{type:"new-task.project-selected",project_id:PROJECT_A});
    state=reduceWorkspaceState(state,{type:"new-task.file-permissions-changed",scope:`project:${PROJECT_A}`,rules:[{schema_version:1,path:"private",read:false}]});
    expect(state.newTask.filePermissions).toEqual({global:[{schema_version:1,path:"",write:true}],[`project:${PROJECT_A}`]:[{schema_version:1,path:"private",read:false}]});
    state=reduceWorkspaceState(state,{type:"new-task.project-selected",project_id:PROJECT_B});
    expect(state.newTask.filePermissions?.[`project:${PROJECT_B}`]).toBeUndefined();
    expect(reduceWorkspaceState(state,{type:"new-task.reset"}).newTask.filePermissions).toEqual({});
  });
  test.each([
    [1_280, "wide"],
    [1_120, "wide"],
    [1_119, "medium"],
    [768, "medium"],
    [767, "compact"],
    [0, "compact"],
  ] as const)("maps %d px to %s", (width, mode) => {
    expect(workspaceViewport(width)).toBe(mode);
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "rejects invalid viewport width %s",
    (width) => {
      expect(() => workspaceViewport(width)).toThrow(TypeError);
    },
  );

  test.each([390, 900])("opens and closes the file drawer at %d px", (viewportWidth) => {
    const state = initialWorkspaceState({ viewportWidth });
    const files = reduceWorkspaceState(state, { type: "drawer.open", drawer: "files" });
    expect(files.drawer).toBe("files");
    expect(reduceWorkspaceState(files, { type: "drawer.close" })).toEqual(state);
  });

  test("keeps an open file drawer within a viewport and closes it on breakpoint changes", () => {
    const files = reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 390 }), {
      drawer: "files",
      type: "drawer.open",
    });
    expect(reduceWorkspaceState(files, {
      type: "panels.viewport-resized",
      viewport_width: 767,
    })).toBe(files);

    const medium = reduceWorkspaceState(files, {
      type: "panels.viewport-resized",
      viewport_width: 768,
    });
    expect(medium).toMatchObject({ drawer: undefined, viewport: "medium" });
    const reopened = reduceWorkspaceState(medium, { type: "drawer.open", drawer: "files" });
    const wide = reduceWorkspaceState(reopened, {
      type: "panels.viewport-resized",
      viewport_width: 1_120,
    });
    expect(wide).toMatchObject({ drawer: undefined, viewport: "wide" });
    expect(reduceWorkspaceState(wide, { type: "drawer.open", drawer: "files" })).toBe(wide);
  });

  test("collapses context across navigation and expands without owning frame widths", () => {
    const state = initialWorkspaceState();
    expect(state).not.toHaveProperty("panelWidths");
    const collapsed = reduceWorkspaceState(state, { type: "context.collapse" });
    expect(collapsed.contextCollapsed).toBe(true);

    const navigated = reduceWorkspaceState(collapsed, {
      destination: { kind: "configuration", section: "styles" },
      type: "destination.navigate",
    });
    expect(navigated.contextCollapsed).toBe(true);
    expect(reduceWorkspaceState(navigated, { type: "context.expand" })).toEqual({
      ...navigated,
      contextCollapsed: false,
    });
  });

  test("keeps collapse session state across viewport changes without opening a drawer", () => {
    const collapsed = reduceWorkspaceState(
      initialWorkspaceState({ viewportWidth: 1_280 }),
      { type: "context.collapse" },
    );
    const medium = reduceWorkspaceState(collapsed, {
      type: "panels.viewport-resized",
      viewport_width: 900,
    });

    expect(medium).toMatchObject({
      contextCollapsed: true,
      drawer: undefined,
      viewport: "medium",
    });
  });

  test("clears the removed project while retaining the draft", () => {
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      project_id: PROJECT_A,
      type: "new-task.project-selected",
    });
    const viewingProject = reduceWorkspaceState(selected, {
      destination: { kind: "project", project_id: PROJECT_A },
      type: "destination.navigate",
    });
    const removed = reduceWorkspaceState(viewingProject, {
      project_id: PROJECT_A,
      type: "project.removed",
    });
    expect(removed.destination).toEqual({ kind: "other" });
    expect(removed.newTask).toMatchObject({
      display_title: selected.newTask.display_title,
      draftRevision: selected.newTask.draftRevision,
      locked: false,
      project_id: undefined,
    });
  });

  test("does not reset an unrelated selected draft when another project is removed", () => {
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      project_id: PROJECT_A,
      type: "new-task.project-selected",
    });
    const removed = reduceWorkspaceState(selected, {
      project_id: PROJECT_B,
      type: "project.removed",
    });
    expect(removed.newTask).toMatchObject({
      project_id: PROJECT_A,
    });
  });

  test("keeps a selected task and moves it to Other when its project is removed", () => {
    const viewingTask = reduceWorkspaceState(initialWorkspaceState(), {
      destination: {
        group: { kind: "project", project_id: PROJECT_A },
        kind: "task",
        task_id: "task_project_removed_01",
      },
      type: "destination.navigate",
    });
    const removed = reduceWorkspaceState(viewingTask, {
      project_id: PROJECT_A,
      type: "project.removed",
    });

    expect(removed.destination).toEqual({
      group: { kind: "other" },
      kind: "task",
      task_id: "task_project_removed_01",
    });
  });

  test("locks project changes until a new-task reset", () => {
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      project_id: PROJECT_A,
      type: "new-task.project-selected",
    });
    const locked = reduceWorkspaceState(selected, { type: "draft.locked" });
    const ignoredProject = reduceWorkspaceState(locked, {
      project_id: PROJECT_B,
      type: "new-task.project-selected",
    });
    expect(ignoredProject.newTask).toMatchObject({
      locked: true,
      project_id: PROJECT_A,
    });

    const reset = reduceWorkspaceState(ignoredProject, { type: "new-task.reset" });
    expect(reset.newTask).toMatchObject({
      draftRevision: 1,
      display_title: "新任务",
      locked: false,
      project_id: undefined,
    });
  });

  test("atomically starts a fresh project draft", () => {
    const edited = reduceWorkspaceState(
      reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 767 }), {
        drawer: "files",
        type: "drawer.open",
      }),
      { display_title: "旧任务", type: "new-task.title-changed" },
    );
    const started = reduceWorkspaceState(edited, {
      display_title: "春季新品任务",
      project_id: PROJECT_A,
      type: "new-task.started-for-project",
    });

    expect(started.destination).toEqual({ kind: "new-task" });
    expect(started.drawer).toBeUndefined();
    expect(started.newTask).toEqual({
      filePermissions: {},
      display_title: "春季新品任务",
      draftRevision: 1,
      locked: false,
      project_id: PROJECT_A,
    });
  });

  test("starts a fresh similar-task draft with an optional source project", () => {
    const started = reduceWorkspaceState(initialWorkspaceState(), {
      display_title: "春季发布 · 新任务",
      project_id: PROJECT_A,
      type: "new-task.started-from-history",
    });
    expect(started.destination).toEqual({ kind: "new-task" });
    expect(started.newTask).toMatchObject({
      display_title: "春季发布 · 新任务",
      draftRevision: 1,
      locked: false,
      project_id: PROJECT_A,
    });

    const global = reduceWorkspaceState(started, {
      display_title: "未归属 · 新任务",
      type: "new-task.started-from-history",
    });
    expect(global.newTask).toMatchObject({
      display_title: "未归属 · 新任务",
      project_id: undefined,
    });
  });

  test("edits a persisted manual task without leaving its stable task route", () => {
    const taskSessionId = `task_session_${"m".repeat(26)}` as const;
    const selected = reduceWorkspaceState(
      reduceWorkspaceState(initialWorkspaceState(), { type: "draft.locked" }),
      {
        destination: { kind: "task-session", task_session_id: taskSessionId },
        type: "destination.navigate",
      },
    );
    const editing = reduceWorkspaceState(selected, {
      display_title: "手动兔子短片",
      project_id: PROJECT_A,
      type: "manual-task.edit-started",
    });

    expect(editing.destination).toEqual({
      kind: "task-session",
      task_session_id: taskSessionId,
    });
    expect(editing.newTask).toMatchObject({
      display_title: "手动兔子短片",
      draftRevision: 1,
      locked: false,
      project_id: PROJECT_A,
    });
  });

  test("does not replace a locked running draft", () => {
    const locked = reduceWorkspaceState(
      reduceWorkspaceState(initialWorkspaceState(), {
        project_id: PROJECT_A,
        type: "new-task.project-selected",
      }),
      { type: "draft.locked" },
    );

    expect(reduceWorkspaceState(locked, {
      display_title: "不应替换",
      project_id: PROJECT_B,
      type: "new-task.started-for-project",
    })).toBe(locked);
  });

  test("viewport changes preserve the active draft and its permissions", () => {
    const state = reduceWorkspaceState(initialWorkspaceState(), {
      type: "new-task.file-permissions-changed",
      scope: "global",
      rules: [{ schema_version: 1, path: "", write: true }],
    });
    const compact = reduceWorkspaceState(state, {
      type: "panels.viewport-resized",
      viewport_width: 390,
    });
    expect(compact.newTask).toBe(state.newTask);
    expect(compact.destination).toBe(state.destination);
    expect(compact.viewport).toBe("compact");
  });

  test("navigation closes an active overlay drawer without changing the destination shape", () => {
    const open = reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 767 }), {
      drawer: "files",
      type: "drawer.open",
    });
    const task = reduceWorkspaceState(open, {
      destination: {
        group: { kind: "other" },
        kind: "task",
        task_id: "task_workspace_a",
      },
      type: "destination.navigate",
    });
    expect(task.drawer).toBeUndefined();
    expect(task.destination).toEqual({
      group: { kind: "other" },
      kind: "task",
      task_id: "task_workspace_a",
    });
  });
});
