# Adaptive Project Workspace Renderer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current stacked Renderer document with the approved compact, adaptive project/task/file workspace while preserving every existing creation, Agent, Template, History, Provider, update, localization, and task-control flow.

**Architecture:** A route-like `WorkspaceController` owns selection and drawer state; `WorkspaceShell` renders the fixed top bar plus project, central, and context regions. Existing feature components stay focused and are mounted through workspace adapters, while project-aware task and Agent API wrappers attach the immutable selection supplied by the foundation plan. CSS uses shared theme tokens and three explicit viewport states without granting Renderer filesystem access.

**Tech Stack:** React 19, strict TypeScript 7, lucide-react 1.24, CSS custom properties and media queries, Testing Library, happy-dom, Vitest 4, Electron/Playwright layout gates.

## Global Constraints

- Product-facing copy uses exactly `onePix` and `一素`; do not introduce alternate spellings.
- Implement after `2026-08-12-project-workspace-foundation.md`; consume its typed APIs without widening them.
- Renderer code must not import Node.js modules, Electron, Provider SDKs, FFmpeg, absolute paths, raw directory handles, or arbitrary IPC.
- Existing Agent planning and six direct creation modes remain behaviorally intact and continue through the deterministic Pipeline.
- JSON task artifacts remain the runtime source of truth.
- Wide is `>= 1100px`, medium is `760-1099px`, and compact is `< 760px`.
- Wide mode has two accessible resizable separators. Sidebar width is 184-360
  px, context width is 220-480 px, and the central region remains at least 640
  px after every pointer, touch, keyboard, restore, and viewport-resize event.
- Ordinary controls are 30-36 px high; the top bar is 48 px high; one active surface exposes one visually primary action.
- The project list receives remaining sidebar height and scrolls independently; bottom configuration navigation remains pinned vertically.
- `打开文件夹`, rename, and delete actions are icon-only with `aria-label`, `title`, visible keyboard focus, and hover/focus tooltip.
- Drawers trap focus, close with Escape, restore trigger focus, never overlap each other, and produce no horizontal document overflow.
- Follow test-first development and preserve unrelated user changes.

---

## Delivery Boundary and File Map

This plan implements Projects, New Task, Files, grouped History, Template access, and current Settings inside the new shell. The complete Memory, Knowledge, Skill library, and theme surfaces are added by `2026-08-12-configuration-libraries-and-theme.md`; this plan establishes typed configuration route slots but renders only the currently functional Settings item. The next plan installs the final four-item navigation atomically with its working surfaces.

### Files to create

- `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts` — navigation, viewport, selection, and mutually exclusive drawer reducer.
- `apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx` — top-level three-region semantic layout.
- `apps/desktop/src/renderer/src/features/workspace/WorkspaceTopBar.tsx` — brand, location, Utility status, and drawer triggers.
- `apps/desktop/src/renderer/src/features/workspace/WorkspaceResizeHandle.tsx` — accessible pointer, touch, and keyboard region resizing.
- `apps/desktop/src/renderer/src/features/tasks/TaskResourceStatus.tsx` — selected task/project identity and bounded resource usage.
- `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx` — fixed New Task, scrollable project region, pinned configuration navigation.
- `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx` — real project groups plus the system Other group.
- `apps/desktop/src/renderer/src/features/projects/RowActionMenu.tsx` — reusable MoreHorizontal, Pencil, Trash2 menu and focus behavior.
- `apps/desktop/src/renderer/src/features/projects/CreateProjectDialog.tsx` — folder-backed creation confirmation.
- `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx` — optional project/output controls and scoped feature mounting.
- `apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx` — context switch for files, Template preview, History preview, and Settings status.
- `apps/desktop/src/renderer/src/features/projects/ProjectFileTree.tsx` — lazy projected file tree and selection.
- `apps/desktop/src/renderer/src/features/projects/ProjectFilePreview.tsx` — safe text/media metadata preview and reference action.
- `apps/desktop/src/renderer/src/features/workspace/FocusDrawer.tsx` — accessible overlay drawer primitive.
- Focused tests under `apps/desktop/test/renderer/`.

### Files to modify

- `apps/desktop/src/renderer/src/App.tsx` — replace stacked bands with controller and shell composition.
- `apps/desktop/src/renderer/src/app.css` — theme tokens, dense controls, three-column grid, scroll containment, and drawer layout.
- `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx` — accept scoped API and remove its outer page band.
- `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx` — use the workspace-aware Agent adapter supplied by New Task.
- `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx` — controlled group/task selection and split central/context output.
- `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx` — separate metadata/actions from media preview.
- `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx` — controlled selection and context-panel preview projection.
- `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx` — render as a central workspace surface without an outer band.
- `apps/desktop/src/renderer/src/localization/catalogs.ts` — exact Chinese and English workspace strings.
- typed UI-preference and task-resource-usage API adapters from the reconciled
  Foundation plan; no raw Provider response enters Renderer state.
- Existing Renderer, layout, localization, and Electron test fixtures.

## Task 1: Workspace state model and explicit viewport modes

**Files:**
- Create: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Test: `apps/desktop/test/renderer/workspace-state.test.ts`

**Interfaces:**
- Consumes: `ProjectId`, `TaskId`, and `TaskWorkspaceSelectionV1` from the foundation contracts.
- Produces: `WorkspaceViewport`, `WorkspaceDestination`, `WorkspaceContext`, `WorkspaceState`, `workspaceViewport`, `initialWorkspaceState`, and `reduceWorkspaceState`.

- [ ] **Step 1: Write failing reducer tests**

```ts
import { describe, expect, test } from "vitest";
import {
  initialWorkspaceState,
  reduceWorkspaceState,
  workspaceViewport,
} from "../../src/renderer/src/features/workspace/workspace-state.js";

describe("workspace state", () => {
  test.each([
    [1_280, "wide"],
    [1_100, "wide"],
    [1_099, "medium"],
    [760, "medium"],
    [759, "compact"],
  ] as const)("maps %d px to %s", (width, mode) => {
    expect(workspaceViewport(width)).toBe(mode);
  });

  test("opens only one compact drawer", () => {
    const compact = { ...initialWorkspaceState(), viewport: "compact" as const };
    const projects = reduceWorkspaceState(compact, { type: "drawer.open", drawer: "projects" });
    const files = reduceWorkspaceState(projects, { type: "drawer.open", drawer: "files" });
    expect(files.drawer).toBe("files");
  });

  test("resets a draft to global when its project is removed", () => {
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      type: "new-task.project-selected",
      project_id: "project_01k00000000000000000000000",
    });
    const removed = reduceWorkspaceState(selected, {
      type: "project.removed",
      project_id: "project_01k00000000000000000000000",
    });
    expect(removed.newTask).toMatchObject({
      output_policy: "global",
      project_id: undefined,
      reconfirmOutput: true,
    });
  });
});
```

- [ ] **Step 2: Run the state test**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-state.test.ts`

Expected: FAIL because the workspace state module is absent.

- [ ] **Step 3: Implement the closed reducer**

Use these exact state unions:

```ts
export type WorkspaceViewport = "compact" | "medium" | "wide";
export type WorkspaceDrawer = "files" | "projects";
export type ConfigurationDestination = "knowledge" | "memory" | "settings" | "skills";
export type WorkspaceDestination =
  | { readonly kind: "new-task" }
  | { readonly kind: "project"; readonly project_id: ProjectId }
  | { readonly kind: "other" }
  | { readonly kind: "task"; readonly task_id: TaskId }
  | { readonly kind: "templates" }
  | { readonly kind: "configuration"; readonly section: ConfigurationDestination };

export interface WorkspaceState {
  readonly destination: WorkspaceDestination;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly newTask: {
    readonly display_title: string;
    readonly output_policy: "global" | "project";
    readonly project_id: ProjectId | undefined;
    readonly reconfirmOutput: boolean;
  };
  readonly viewport: WorkspaceViewport;
  readonly panelWidths: {
    readonly context: number;
    readonly sidebar: number;
  };
}

export function workspaceViewport(width: number): WorkspaceViewport {
  if (!Number.isFinite(width) || width < 0) throw new TypeError("Invalid viewport width");
  return width >= 1_100 ? "wide" : width >= 760 ? "medium" : "compact";
}
```

The reducer must be exhaustive through a `never` assertion. Add explicit
`panels.resize`, `panels.viewport-resized`, and `panels.reset` events. Clamp the
sidebar to 184-360 px and context panel to 220-480 px while preserving a 640 px
central minimum; defaults are 220/260 px. Invalid, stale, or oversized persisted
values are clamped before first render. Changing from wide to medium closes no current central destination but converts the context panel to a closed drawer. Changing to compact closes the current drawer. Selecting a task or project closes an overlay drawer after navigation. Project selection defaults output to `project`; clearing it forces `global`. Once the parent reports `draft.locked` at Agent planning start or direct/batch start submission, project and output events are ignored until `new-task.reset`.

- [ ] **Step 4: Run the reducer test and typecheck**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-state.test.ts && pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the workspace state**

```bash
git add apps/desktop/src/renderer/src/features/workspace/workspace-state.ts apps/desktop/test/renderer/workspace-state.test.ts
git commit -m "feat: add adaptive workspace state"
```

## Task 2: Three-region shell, top bar, and scroll ownership

**Files:**
- Create: `apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx`
- Create: `apps/desktop/src/renderer/src/features/workspace/WorkspaceTopBar.tsx`
- Create: `apps/desktop/src/renderer/src/features/workspace/WorkspaceResizeHandle.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/workspace-shell.test.tsx`
- Test: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `WorkspaceState`, `HealthState`, and three React region nodes.
- Produces: semantic `WorkspaceShell` layout with fixed top bar and independent region scrolling.

- [ ] **Step 1: Write the failing shell test**

```tsx
render(
  <WorkspaceShell
    context={<div>项目文件</div>}
    location="新任务"
    main={<div>任务表单</div>}
    onOpenFiles={() => onOpenFiles()}
    onOpenProjects={() => onOpenProjects()}
    sidebar={<div>项目</div>}
    utilityState="ready"
    viewport="wide"
  />,
);
expect(screen.getByRole("banner")).toHaveAttribute("data-height", "48");
expect(screen.getByRole("navigation", { name: "项目导航" })).toBeVisible();
expect(screen.getByRole("main")).toHaveTextContent("任务表单");
expect(screen.getByRole("complementary", { name: "工作区上下文" })).toHaveTextContent("项目文件");
```

Also read `app.css` and assert `.workspace-layout` uses bounded sidebar/context
CSS variables around `minmax(640px, 1fr)` in wide mode,
`.workspace-main`, `.project-scroll-region`, and `.workspace-context` use
`min-height: 0; overflow: auto`, and `body` has no horizontal overflow.

Add tests that both separators expose `role="separator"`, `aria-orientation`,
`aria-valuenow`, `aria-valuemin`, and `aria-valuemax`; pointer and touch drag
update CSS variables; Arrow keys use an 8 px step and Shift+Arrow a 32 px step;
reset restores 220/260; focus remains on the separator; and extreme persisted
values plus viewport shrink preserve the 640 px central minimum. Medium and
compact modes must have no in-flow separator.

- [ ] **Step 2: Run the shell and application tests**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-shell.test.tsx apps/desktop/test/renderer-app.test.tsx`

Expected: FAIL because `WorkspaceShell` is absent and App still renders stacked bands.

- [ ] **Step 3: Implement semantic shell composition**

```tsx
interface WorkspaceShellProps {
  readonly context: React.ReactNode;
  readonly location: string;
  readonly main: React.ReactNode;
  readonly onOpenFiles(): void;
  readonly onOpenProjects(): void;
  readonly onRetryUtility(): void;
  readonly sidebar: React.ReactNode;
  readonly utilityState: HealthState;
  readonly viewport: WorkspaceViewport;
}

export function WorkspaceShell(props: WorkspaceShellProps): React.JSX.Element {
  return (
    <div className="workspace-root" data-viewport={props.viewport}>
      <WorkspaceTopBar
        location={props.location}
        onOpenFiles={props.onOpenFiles}
        onOpenProjects={props.onOpenProjects}
        onRetryUtility={props.onRetryUtility}
        utilityState={props.utilityState}
        viewport={props.viewport}
      />
      <div className="workspace-layout">
        <nav aria-label="项目导航" className="workspace-sidebar">{props.sidebar}</nav>
        <main className="workspace-main">{props.main}</main>
        <aside aria-label="工作区上下文" className="workspace-context">{props.context}</aside>
      </div>
    </div>
  );
}
```

The top bar renders the onePix icon/name, a separator and current location, then the compact Utility status. It renders the Projects trigger only below 760 px and the Files trigger below 1100 px. Utility retry stays beside the failed status; File folder-open does not appear in the top bar.

Set the root height to `100dvh`, rows to `48px minmax(0, 1fr)`, background to `var(--color-page)`, and region borders to theme tokens. Wide grid columns use
`var(--workspace-sidebar-width, 220px) minmax(640px, 1fr)
var(--workspace-context-width, 260px)`. Render the resize handles on the region
borders rather than adding visible columns. Persist only the two bounded numeric
preferences through the typed UI-preference adapter and re-clamp them against
the live viewport. Remove the old global max-width bands from the App composition while retaining feature-specific class rules used by existing tests.

- [ ] **Step 4: Run shell, current Renderer, and localization tests**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-shell.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS; current creation controls remain present in the central region.

- [ ] **Step 5: Commit the shell**

```bash
git add apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx apps/desktop/src/renderer/src/features/workspace/WorkspaceTopBar.tsx apps/desktop/src/renderer/src/features/workspace/WorkspaceResizeHandle.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/workspace-shell.test.tsx apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: add three-region workspace shell"
```

## Task 3: Project sidebar, Other group, and icon-only management

**Files:**
- Create: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Create: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Create: `apps/desktop/src/renderer/src/features/projects/RowActionMenu.tsx`
- Create: `apps/desktop/src/renderer/src/features/projects/CreateProjectDialog.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`
- Test: `apps/desktop/test/renderer/project-action-menu.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi["project"]`, grouped History summaries, `WorkspaceDestination`, and configuration route callbacks.
- Produces: pinned sidebar layout, folder-based project creation, real project/task menus, and virtual Other grouping.

- [ ] **Step 1: Write failing sidebar and menu tests**

Test this exact visible order and behavior:

```tsx
const sidebar = screen.getByRole("navigation", { name: "项目导航" });
expect(within(sidebar).getByRole("button", { name: "新任务" })).toBeVisible();
expect(within(sidebar).getByText("项目")).toBeVisible();
expect(within(sidebar).getByText("其他")).toBeVisible();
expect(within(sidebar).getAllByRole("button", { name: /更多操作/ })).toHaveLength(3);
expect(within(sidebar).getByTestId("configuration-nav")).toHaveTextContent("设置");
expect(within(sidebar).queryByText("配置")).not.toBeInTheDocument();
```

Open a project menu, assert only buttons named `重命名项目` and `从 onePix 移除项目`, assert both contain SVG and no visible text node, tab between them, press Escape, and verify focus returns to MoreHorizontal. Delete must open a confirmation whose body states that disk files are retained and tasks move to Other. Running task delete is disabled.

For a completed task, Trash2 opens a confirmation naming the task and reusing the existing History deletion copy that explains whether repository-owned retained media is removed. Confirmation calls `api.history.deleteTask`; cancelling restores focus to the task's MoreHorizontal button.

- [ ] **Step 2: Run sidebar tests**

Run: `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx`

Expected: FAIL because the sidebar components are absent.

- [ ] **Step 3: Implement sidebar loading and fixed regions**

Use this composition:

```tsx
<section className="project-sidebar">
  <button className="new-task-button" onClick={onNewTask} type="button">
    <Plus aria-hidden="true" size={16} />
    {t("workspace.newTask")}
  </button>
  <div className="project-section-heading">
    <span>{t("workspace.projects")}</span>
    <button aria-label={t("workspace.project.create")} className="icon-button" type="button">
      <FolderPlus aria-hidden="true" size={16} />
    </button>
  </div>
  <div className="project-scroll-region">
    <ProjectTree />
  </div>
  <nav aria-label={t("workspace.configuration")} className="configuration-nav" data-testid="configuration-nav">
    <button type="button">{t("workspace.settings")}</button>
  </nav>
</section>
```

Set the sidebar grid rows to `auto auto minmax(0, 1fr) auto`. `ProjectTree` requests bounded first-page History for expanded groups and uses Other as `{ kind: "other" }`. Other has no MoreHorizontal button. Project and task keys use opaque IDs, not display names. Loading, empty, missing-root, and failure states stay inside the scroll region. Keep the configuration nav component data-driven so the next plan can install Memory, Knowledge, Skill library, and Settings together without changing scroll ownership.

- [ ] **Step 4: Implement create, rename, and remove interactions**

`CreateProjectDialog` calls `api.project.pickFolder()` from a user gesture. If the native picker succeeds, show `derived_display_name` in a 32 px input and buttons `取消` and `创建并打开`; confirmation calls `api.project.create(selection_id, displayName)` exactly once, then selects the returned project. Cancel leaves no project record, and an expired selection returns to the picker state with one inline message. Use one reusable `RowActionMenu` whose actions are:

```ts
type RowAction = {
  readonly danger: boolean;
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly run: () => void;
};
```

Render labels only into accessibility/tooltip attributes. Use a native `<dialog>` for confirmations and place focus on Cancel by default. Project removal calls `api.project.remove(projectId, revision)` and dispatches `project.removed` to reset an affected New Task draft.

Project/task rename replaces the row label with one compact inline input and Save/Cancel icon buttons. On `PROJECT_NAME_CONFLICT`, keep the input and draft value active, render one inline localized error, and return focus to the input; no optimistic label is committed.

When a selected project reports `missing` or `unreadable`, keep it in the tree, render a closed `目录不可用` state in central, disable project output and file reference, and expose `重新定位` plus `从 onePix 移除项目`. Relocate calls `api.project.relocate(projectId, revision)` from a user gesture; cancellation preserves the current record, and success replaces only the matching revision.

- [ ] **Step 5: Run sidebar, localization, and accessibility-focused tests**

Run: `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/localization.test.ts apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS in Chinese and English catalogs.

- [ ] **Step 6: Commit the project sidebar**

```bash
git add apps/desktop/src/renderer/src/features/projects apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx
git commit -m "feat: add project sidebar and task menus"
```

## Task 4: New Task project context and existing creation surfaces

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/renderer-app.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: the current `OnePixApi`, `RendererProjectSummaryV1[]`, controlled New Task selection, and existing `TaskWorkspace`.
- Produces: a workspace-scoped API adapter that attaches the selected `TaskWorkspaceSelectionV1` to direct, batch, and Agent starts.

- [ ] **Step 1: Write failing context-transition tests**

Render New Task with two available projects. Assert the optional selector starts at `不选择项目`, output shows only `全局空间`, selecting a project changes the recommended output to `项目目录 / 生成结果` and enables `全局空间`, then clearing returns to global. Start a direct task and assert:

```ts
expect(api.task.start).toHaveBeenCalledWith(
  "task_01k00000000000000000000000",
  expect.objectContaining({ pipeline_id: "standard" }),
  {
    display_title: "春季新品短片",
    output_policy: "project",
    project_id: "project_01k00000000000000000000000",
  },
);
```

Assert project/output controls disable after starting. Repeat for `api.batch.start` and `api.agent.plan`.

- [ ] **Step 2: Run New Task and Agent tests**

Run: `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

Expected: FAIL because workspace context is not supplied.

- [ ] **Step 3: Build one scoped API adapter**

Keep the six direct forms unchanged by wrapping only the boundary methods:

```ts
function scopedApi(api: OnePixApi, workspace: TaskWorkspaceSelectionV1): OnePixApi {
  return {
    ...api,
    agent: {
      ...api.agent,
      plan: (request) => api.agent.plan(request, workspace),
    },
    batch: {
      ...api.batch,
      start: (input) => api.batch.start(input, workspace),
    },
    task: {
      ...api.task,
      start: (taskId, input) => api.task.start(taskId, input, workspace),
    },
  };
}
```

Use `useMemo` keyed by `api`, display title, project ID, and output policy. `NewTaskWorkspace` renders `智能 | 手动` first, defaults a fresh task to `智能` (`creationSurface: "agent"`), then renders project and output controls before passing the scoped API into `TaskWorkspace`. Rename existing direct/Agent control labels without changing their underlying values. Move infrequently changed form controls into their existing or newly introduced `高级参数` disclosure while preserving input values and validation.

- [ ] **Step 4: Remove the foundation API optionality**

Change `OnePixApi.task.start`, `batch.start`, and `agent.plan` so `workspace` is required. Update only tests and non-Renderer callers that intentionally create a global task to pass:

```ts
const GLOBAL_WORKSPACE = Object.freeze({
  display_title: "新任务",
  output_policy: "global" as const,
});
```

- [ ] **Step 5: Verify all six direct modes and Agent planning**

Run: `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx tests/renderer-layout/agent-planning-layout.test.tsx`

Expected: PASS; script, asset, digital human, image-to-video, action transfer, batch, and Agent entry points remain available.

- [ ] **Step 6: Commit New Task integration**

```bash
git add apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/src/preload/api.ts
git commit -m "feat: add project-aware new task workspace"
```

## Task 5: Project/global File context panel

**Files:**
- Create: `apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx`
- Create: `apps/desktop/src/renderer/src/features/projects/ProjectFileTree.tsx`
- Create: `apps/desktop/src/renderer/src/features/projects/ProjectFilePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/project-file-tree.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-context-panel.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi["project"]`, `WorkspaceFileScopeV1`, selected project/global context, prepared task ID, current Agent/direct creation surface, and foundation file projections.
- Produces: lazy project/global file expansion, safe preview, explicit direct/Agent reference, and FolderOpen anchored in the title row.

- [ ] **Step 1: Write failing File panel tests**

Assert a selected project renders title `项目文件`; no project renders `全局文件`. In project mode the right edge contains `打开项目文件夹` then `收起文件面板`; global mode uses `打开全局文件夹`. The first button must contain only the `FolderOpen` SVG. Expanding a project directory calls `listFiles({ kind: "project", project_id: projectId }, nodeId, null)`; global expansion calls `listFiles({ kind: "global" }, nodeId, null)`. A second page uses the returned cursor, stale results from an older scope revision are ignored, and preview errors leave New Task controls enabled.

- [ ] **Step 2: Run File panel tests**

Run: `pnpm vitest run apps/desktop/test/renderer/project-file-tree.test.tsx apps/desktop/test/renderer/workspace-context-panel.test.tsx`

Expected: FAIL because the context panel is absent.

- [ ] **Step 3: Implement cancellable lazy tree state**

Key each request by:

```ts
interface FileRequestKey {
  readonly generation: number;
  readonly parent_node_id: string | null;
  readonly scope: WorkspaceFileScopeV1;
  readonly scope_revision: number;
}
```

Increment generation when scope, revision, or parent changes; ignore any completion whose key differs. Render directories as buttons with `aria-expanded`; render files as selection buttons. Keep expanded children in a map keyed by opaque node ID. Never reconstruct or send a path from `relative_path`. The relative value is display-only.

- [ ] **Step 4: Implement safe preview and explicit reference**

Text preview renders inside `<pre>` as text content. Image and video previews render only the schema-validated expiring `onepix-project://` URL returned by Main; never synthesize a `file:` URL. Unsupported files show a concise empty state. In direct mode, `引用到当前任务` is enabled only when the New Task surface has a prepared task ID, calls `referenceFile(scope, nodeId, taskId)`, and offers the returned existing `ResourceRef` only to creation inputs compatible with its media type. In Agent mode it calls `referenceFileForAgent(scope, nodeId)` and adds the returned `AgentDocumentViewV1` to the visible Agent context list. Merely selecting or expanding a node performs no import.

The title controls are:

```tsx
<div className="context-panel-actions">
  <button aria-label={t("workspace.files.openFolder")} className="icon-button" title={t("workspace.files.openFolder")} type="button">
    <FolderOpen aria-hidden="true" size={16} />
  </button>
  <button aria-label={t("workspace.files.collapse")} className="icon-button" title={t("workspace.files.collapse")} type="button">
    <PanelRightClose aria-hidden="true" size={16} />
  </button>
</div>
```

- [ ] **Step 5: Run File, project, and resource tests**

Run: `pnpm vitest run apps/desktop/test/renderer/project-file-tree.test.tsx apps/desktop/test/renderer/workspace-context-panel.test.tsx apps/desktop/test/project-file-service.test.ts apps/desktop/test/resource-import-service.test.ts`

Expected: PASS; no Renderer test value contains an absolute path.

- [ ] **Step 6: Commit File context**

```bash
git add apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx apps/desktop/src/renderer/src/features/projects/ProjectFileTree.tsx apps/desktop/src/renderer/src/features/projects/ProjectFilePreview.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/project-file-tree.test.tsx apps/desktop/test/renderer/workspace-context-panel.test.tsx
git commit -m "feat: add project file context panel"
```

## Task 6: Grouped History, task selection, and Template reachability

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx`
- Create: `apps/desktop/src/renderer/src/features/history/HistoryPreviewPanel.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskResourceStatus.tsx`
- Modify: `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Test: `apps/desktop/test/history-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/task-resource-status.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-navigation.test.tsx`

**Interfaces:**
- Consumes: controlled `HistoryProjectGroupV1`, selected `TaskId`, existing History API, and existing Template API.
- Produces: central grouped task lists/details, context-panel media preview, and a one-click Template route from New Task.

- [ ] **Step 1: Write failing controlled-navigation tests**

Select project A and assert History list receives `{ group: { kind: "project", project_id: projectA } }`. Select Other and assert `{ group: { kind: "other" } }`; only Other renders Import Legacy. Select a task row and assert central metadata/actions remain in main while final video and frame list appear in `HistoryPreviewPanel`. Trigger `模板` from New Task, choose a template, and assert preview uses the context panel while `使用模板` returns to New Task.

- [ ] **Step 2: Run History and navigation tests**

Run: `pnpm vitest run apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer/workspace-navigation.test.tsx`

Expected: FAIL because History is self-contained and Template is still a stacked band.

- [ ] **Step 3: Make History group and task selection controlled**

Use this public interface:

```ts
export interface HistoryWorkbenchProps {
  readonly api: OnePixApi["history"];
  readonly group: HistoryProjectGroupV1;
  readonly onDetailChange(detail: HistoryDetailV1 | undefined): void;
  readonly onTaskSelected(taskId: TaskId | undefined): void;
  readonly selectedTaskId: TaskId | undefined;
  readonly utilityReady: boolean;
}
```

Merge `group` into every list query and reset page to 1 when it changes. Keep search/status/Pipeline/sort, save, export, delete, pagination, and detail actions intact. Move only final media and frames into `HistoryPreviewPanel`; facts, warnings, diagnostics, and destructive actions remain central. After task delete, clear selection and refresh the current group.

When a task is selected, mount `TaskResourceStatus` as the compact sticky first
row of the central workspace. It renders task title, currently resolving project
display name or Other, generation request count, input/output tokens,
first-response latency, active execution duration, and cache hit rate from the
strict Foundation projection. It must preserve `complete | partial |
not_applicable` reporting: partial token totals use a localized lower-bound
indicator; a missing first response or zero eligible cache lookups renders `—`.
It must not infer zero from missing data or calculate duration from task age.
Refresh the bounded snapshot after selected-task activity and when the selected
History detail changes; discard stale responses by task ID and request
generation. Use `aria-label`/tooltips for full metric names without making every
counter an assertive live region.

- [ ] **Step 4: Add Template route without global top navigation**

Place one compact secondary `模板` button in the New Task heading. Controlled `TemplatePreview` reports selected summary and preview to App; App renders the catalog in central and the current visual preview in `WorkspaceContextPanel`. `使用模板` dispatches New Task navigation and passes the existing `TemplateEntryRequest` unchanged.

Mount the existing `SettingsPanel` as the central surface for the Settings bottom item after removing its outer `workbench-band`. Keep Language, Provider profiles/credentials, update status/actions, and workflow refresh behavior intact. Project Provider connection/update operation status into `WorkspaceContextPanel`; no credential value is added to that projection.

- [ ] **Step 5: Run History, Template, and current regression tests**

Run: `pnpm vitest run apps/desktop/test/history-workbench.test.tsx apps/desktop/test/template-entry.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/workspace-navigation.test.tsx`

Expected: PASS.

- [ ] **Step 6: Commit central workspace navigation**

```bash
git add apps/desktop/src/renderer/src/features/history apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer/workspace-navigation.test.tsx
git commit -m "feat: integrate grouped history and templates"
```

## Task 7: Medium and compact accessible drawers

**Files:**
- Create: `apps/desktop/src/renderer/src/features/workspace/FocusDrawer.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceTopBar.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/focus-drawer.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-shell.test.tsx`

**Interfaces:**
- Consumes: mutually exclusive reducer drawer state and trigger refs.
- Produces: modal side drawers with focus trap, Escape close, backdrop close, and focus restoration.

- [ ] **Step 1: Write failing drawer interaction tests**

At medium width assert sidebar is in-flow, context aside is absent, and Files trigger opens a right drawer. At compact width assert both region triggers exist, opening Projects then Files closes Projects, Tab/Shift+Tab cycle inside the active drawer, Escape closes, and focus returns to the trigger. Assert the document `scrollWidth` equals `clientWidth` at 390x844, 759x900, 900x800, and 1280x800.

- [ ] **Step 2: Run drawer tests**

Run: `pnpm vitest run apps/desktop/test/renderer/focus-drawer.test.tsx apps/desktop/test/renderer/workspace-shell.test.tsx`

Expected: FAIL because overlay behavior is absent.

- [ ] **Step 3: Implement the drawer primitive**

```tsx
interface FocusDrawerProps {
  readonly children: React.ReactNode;
  readonly label: string;
  readonly onClose(): void;
  readonly open: boolean;
  readonly restoreFocusRef: React.RefObject<HTMLElement | null>;
  readonly side: "left" | "right";
}
```

Render a portal-free sibling overlay inside `workspace-root` so tests and Electron focus policy remain deterministic. Give the panel `role="dialog"`, `aria-modal="true"`, and the provided label. On open, save the currently focused element and focus the first enabled interactive descendant or the panel. Handle Tab using a fresh ordered query of buttons, inputs, selects, textareas, links, and non-negative tabindex elements. On close, restore the explicit trigger ref. Backdrop pointer down closes only when target equals currentTarget.

- [ ] **Step 4: Add exact responsive CSS**

At `max-width: 1099px`, `.workspace-layout` uses `220px minmax(0, 1fr)` and hides the in-flow context. At `max-width: 759px`, it uses `minmax(0, 1fr)` and hides the in-flow sidebar. Drawers are fixed below the 48 px top bar; project drawer width is `min(88vw, 320px)` and file drawer width is `min(90vw, 360px)`. Main content always has `min-width: 0`; root has `overflow: hidden`.

- [ ] **Step 5: Run unit and real Electron layout gates**

Run: `pnpm vitest run apps/desktop/test/renderer/focus-drawer.test.tsx apps/desktop/test/renderer/workspace-shell.test.tsx && pnpm test:renderer-layout`

Expected: PASS at wide, medium, and compact viewport fixtures.

- [ ] **Step 6: Commit adaptive drawers**

```bash
git add apps/desktop/src/renderer/src/features/workspace/FocusDrawer.tsx apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx apps/desktop/src/renderer/src/features/workspace/WorkspaceTopBar.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/focus-drawer.test.tsx apps/desktop/test/renderer/workspace-shell.test.tsx
git commit -m "feat: add accessible workspace drawers"
```

## Task 8: Renderer and Electron acceptance gate

**Files:**
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Create: `tests/e2e/project-workspace.electron.spec.ts`
- Modify only implementation files from Tasks 1-7 when a gate exposes a defect.

**Interfaces:**
- Consumes: full foundation API and all Renderer components in this plan.
- Produces: end-to-end evidence for the approved project workspace.

- [ ] **Step 1: Extend the Electron fixture API**

Add deterministic fixture responses for project create/list/rename/remove, lazy file listing, safe preview, reference, folder open, grouped History, and workspace-aware task/Agent/batch calls. Capture calls in fixture state without storing an absolute path in values exposed to the page.

- [ ] **Step 2: Add end-to-end user flows**

In `tests/e2e/project-workspace.electron.spec.ts`, cover:

1. create and select a folder-backed project;
2. restart the application fixture and restore the same project summary without exposing its root;
3. start one project task and one global task;
4. observe grouping beneath the project and Other;
5. expand and preview a file, explicitly reference it, and open the exact folder through the icon;
6. move the root, observe `目录不可用`, relocate it, then safely handle an empty, large, unreadable, and symlink-containing root;
7. rename and remove the project while the temporary folder and sentinel file remain unchanged;
8. rename and delete a completed task through icon-only menus;
9. switch 1280, 900, and 390 px widths and verify region/drawer visibility, focus return, and no horizontal overflow.
10. at 1280 px, drag and keyboard-resize both separators, assert the 640 px
    central minimum, restart and restore the clamped widths, then confirm 900
    and 390 px use drawers without invisible separators;
11. select running and completed project/global tasks and verify task/project
    identity plus complete, partial, unavailable, paused, resumed, and restored
    resource-usage projections.

- [ ] **Step 3: Run Renderer and Electron suites**

Run:

```bash
pnpm vitest run \
  apps/desktop/test/renderer/workspace-state.test.ts \
  apps/desktop/test/renderer/workspace-shell.test.tsx \
  apps/desktop/test/renderer/project-sidebar.test.tsx \
  apps/desktop/test/renderer/project-action-menu.test.tsx \
  apps/desktop/test/renderer/new-task-workspace.test.tsx \
  apps/desktop/test/renderer/project-file-tree.test.tsx \
  apps/desktop/test/renderer/workspace-context-panel.test.tsx \
  apps/desktop/test/renderer/workspace-navigation.test.tsx \
  apps/desktop/test/renderer/task-resource-status.test.tsx \
  apps/desktop/test/renderer/focus-drawer.test.tsx \
  apps/desktop/test/renderer-app.test.tsx \
  apps/desktop/test/history-workbench.test.tsx
pnpm test:renderer-layout
pnpm playwright test tests/e2e/project-workspace.electron.spec.ts
```

Expected: PASS.

- [ ] **Step 4: Run complete static and desktop regression gates**

Run: `pnpm typecheck && pnpm test && pnpm --filter @onepix/desktop build`

Expected: PASS with all existing Agent, direct creation, Template, History, localization, Provider, update, and window-security tests green.

- [ ] **Step 5: Inspect compact control and security invariants**

Run: `git diff --check && rg -n "from \"node:|from \"electron|file:|root_path" apps/desktop/src/renderer/src`

Expected: `git diff --check` exits 0 and the security search returns no matches.

- [ ] **Step 6: Commit acceptance coverage**

```bash
git add apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs apps/desktop/test/renderer-layout.electron.spec.ts tests/e2e/project-workspace.electron.spec.ts
git commit -m "test: cover adaptive project workspace"
```
