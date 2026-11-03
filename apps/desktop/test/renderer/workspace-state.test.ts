import { describe, expect, test } from "vitest";

import {
  clampWorkspacePanelWidths,
  initialWorkspaceState,
  reduceWorkspaceState,
  workspacePanelRange,
  workspacePanelWidthsFromSettings,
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
    [1_100, "wide"],
    [1_099, "medium"],
    [760, "medium"],
    [759, "compact"],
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

  test("opens only valid mutually exclusive drawers for the current viewport", () => {
    const compact = initialWorkspaceState({ viewportWidth: 759 });
    const projects = reduceWorkspaceState(compact, {
      drawer: "projects",
      type: "drawer.open",
    });
    const files = reduceWorkspaceState(projects, {
      drawer: "files",
      type: "drawer.open",
    });
    expect(files.drawer).toBe("files");

    const medium = reduceWorkspaceState(files, {
      type: "panels.viewport-resized",
      viewport_width: 900,
    });
    expect(medium).toMatchObject({ drawer: undefined, viewport: "medium" });
    expect(reduceWorkspaceState(medium, {
      drawer: "projects",
      type: "drawer.open",
    }).drawer).toBeUndefined();
    expect(reduceWorkspaceState(medium, {
      drawer: "files",
      type: "drawer.open",
    }).drawer).toBe("files");

    const wide = reduceWorkspaceState(medium, {
      type: "panels.viewport-resized",
      viewport_width: 1_280,
    });
    expect(reduceWorkspaceState(wide, {
      drawer: "files",
      type: "drawer.open",
    }).drawer).toBeUndefined();
  });

  test("collapses context independently and expands to the default width", () => {
    const resized = reduceWorkspaceState(
      initialWorkspaceState({ viewportWidth: 1_280 }),
      {
        panel: "context",
        type: "panels.resize",
        value: 420,
        viewport_width: 1_280,
      },
    );

    const collapsed = reduceWorkspaceState(resized, {
      type: "context.collapse",
    });
    expect(collapsed.contextCollapsed).toBe(true);
    expect(collapsed.panelWidths.context).toBe(418);

    const navigated = reduceWorkspaceState(collapsed, {
      destination: { kind: "configuration", section: "styles" },
      type: "destination.navigate",
    });
    expect(navigated.contextCollapsed).toBe(true);

    const expanded = reduceWorkspaceState(navigated, {
      type: "context.expand",
      viewport_width: 1_280,
    });
    expect(expanded.contextCollapsed).toBe(false);
    expect(expanded.panelWidths.context).toBe(260);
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

  test("resets a draft and selected project when that project is removed", () => {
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
      output_policy: "global",
      project_id: undefined,
      reconfirmOutput: true,
    });

    const reconfirmed = reduceWorkspaceState(removed, {
      output_policy: "global",
      type: "new-task.output-selected",
    });
    expect(reconfirmed.newTask.reconfirmOutput).toBe(false);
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
      output_policy: "project",
      project_id: PROJECT_A,
      reconfirmOutput: false,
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

  test("locks project and output mutations until a new-task reset", () => {
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      project_id: PROJECT_A,
      type: "new-task.project-selected",
    });
    const locked = reduceWorkspaceState(selected, { type: "draft.locked" });
    const ignoredProject = reduceWorkspaceState(locked, {
      project_id: PROJECT_B,
      type: "new-task.project-selected",
    });
    const ignoredOutput = reduceWorkspaceState(ignoredProject, {
      output_policy: "global",
      type: "new-task.output-selected",
    });
    expect(ignoredOutput.newTask).toMatchObject({
      locked: true,
      output_policy: "project",
      project_id: PROJECT_A,
    });

    const reset = reduceWorkspaceState(ignoredOutput, { type: "new-task.reset" });
    expect(reset.newTask).toMatchObject({
      draftRevision: 1,
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      project_id: undefined,
      reconfirmOutput: false,
    });
  });

  test("atomically starts a fresh project draft", () => {
    const edited = reduceWorkspaceState(
      reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 759 }), {
        drawer: "projects",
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
      output_policy: "project",
      project_id: PROJECT_A,
      reconfirmOutput: false,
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
      output_policy: "project",
      project_id: PROJECT_A,
    });

    const global = reduceWorkspaceState(started, {
      display_title: "未归属 · 新任务",
      type: "new-task.started-from-history",
    });
    expect(global.newTask).toMatchObject({
      display_title: "未归属 · 新任务",
      output_policy: "global",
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
      output_policy: "project",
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
      output_policy: "project",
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

  test("clamps invalid and oversized restored widths before first render", () => {
    expect(initialWorkspaceState({
      panelWidths: { context: Number.NaN, sidebar: -500 },
      viewportWidth: 1_280,
    }).panelWidths).toEqual({ context: 260, sidebar: 184 });

    const oversized = initialWorkspaceState({
      panelWidths: { context: 8_000, sidebar: 9_000 },
      viewportWidth: 1_280,
    });
    expect(oversized.panelWidths).toEqual({ context: 278, sidebar: 360 });
    expect(1_280 - 360 - 278 - 2).toBe(640);
  });

  test("reads only finite panel widths from the shared ordinary settings snapshot", () => {
    expect(workspacePanelWidthsFromSettings({
      ordinary: true,
      provider_metadata: { untouched: true },
      workspace_context_width: 310,
      workspace_sidebar_width: 280,
    })).toEqual({ context: 310, sidebar: 280 });
    expect(workspacePanelWidthsFromSettings({
      workspace_context_width: Number.POSITIVE_INFINITY,
      workspace_sidebar_width: "320",
    })).toEqual({ context: 260, sidebar: 220 });
  });

  test("re-clamps restored settings against the current viewport center budget", () => {
    const restored = reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 1_100 }), {
      type: "panels.preferences-restored",
      values: { context: 480, sidebar: 360 },
      viewport_width: 1_100,
    });
    expect(restored.panelWidths).toEqual({ context: 220, sidebar: 238 });
    expect(1_100 - restored.panelWidths.sidebar - restored.panelWidths.context - 2)
      .toBe(640);
  });

  test("simultaneously clamps default panels at 1100px around a 640px center", () => {
    const state = initialWorkspaceState({ viewportWidth: 1_100 });
    expect(state.panelWidths).toEqual({ context: 238, sidebar: 220 });
    expect(1_100 - state.panelWidths.sidebar - state.panelWidths.context - 2)
      .toBe(640);
  });

  test("re-clamps both widths after a viewport shrink", () => {
    const restored = initialWorkspaceState({
      panelWidths: { context: 480, sidebar: 360 },
      viewportWidth: 1_280,
    });
    const shrunk = reduceWorkspaceState(restored, {
      type: "panels.viewport-resized",
      viewport_width: 1_100,
    });
    expect(shrunk.panelWidths).toEqual({ context: 220, sidebar: 238 });
    expect(1_100 - shrunk.panelWidths.sidebar - shrunk.panelWidths.context - 2)
      .toBe(640);
  });

  test("clamps the panel being resized while preserving its opposite panel", () => {
    const state = initialWorkspaceState({ viewportWidth: 1_280 });
    const sidebar = reduceWorkspaceState(state, {
      panel: "sidebar",
      type: "panels.resize",
      value: 900,
      viewport_width: 1_280,
    });
    expect(sidebar.panelWidths).toEqual({ context: 260, sidebar: 360 });

    const context = reduceWorkspaceState(sidebar, {
      panel: "context",
      type: "panels.resize",
      value: 900,
      viewport_width: 1_280,
    });
    expect(context.panelWidths).toEqual({ context: 278, sidebar: 360 });
    expect(workspacePanelRange(context.panelWidths, "context", 1_280))
      .toEqual({ max: 278, min: 220 });
  });

  test("re-clamps a stale opposite panel during an explicit resize", () => {
    const sidebarResize = clampWorkspacePanelWidths(
      { context: 480, sidebar: 360 },
      1_100,
      "sidebar",
    );
    expect(sidebarResize).toEqual({ context: 274, sidebar: 184 });
    expect(1_100 - sidebarResize.sidebar - sidebarResize.context - 2).toBe(640);

    const contextResize = clampWorkspacePanelWidths(
      { context: 480, sidebar: 360 },
      1_100,
      "context",
    );
    expect(contextResize).toEqual({ context: 220, sidebar: 238 });
    expect(1_100 - contextResize.sidebar - contextResize.context - 2).toBe(640);
  });

  test("reset restores defaults when the viewport can preserve the center", () => {
    const resized = initialWorkspaceState({
      panelWidths: { context: 310, sidebar: 300 },
      viewportWidth: 1_280,
    });
    const reset = reduceWorkspaceState(resized, {
      type: "panels.reset",
      viewport_width: 1_280,
    });
    expect(reset.panelWidths).toEqual({ context: 260, sidebar: 220 });
  });

  test("navigation closes an active overlay drawer without changing the destination shape", () => {
    const open = reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 759 }), {
      drawer: "projects",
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
