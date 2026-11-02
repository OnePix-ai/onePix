import type {
  HistoryProjectGroupV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import type { ProjectId, TaskId, TaskSessionId } from "@onepix/domain";
import {workspacePathPermissionsSchema,type WorkspacePathPermissionV1} from "@onepix/agent-contracts";

export type WorkspaceViewport = "compact" | "medium" | "wide";
export type WorkspaceDrawer = "files" | "projects";
export type WorkspacePanel = "context" | "sidebar";
export type ConfigurationDestination =
  | "knowledge"
  | "memory"
  | "settings"
  | "skills"
  | "styles";

export type WorkspaceDestination =
  | { readonly kind: "new-task" }
  | { readonly kind: "project"; readonly project_id: ProjectId }
  | { readonly kind: "other" }
  | { readonly kind: "task-session"; readonly task_session_id: TaskSessionId }
  | {
    readonly group: HistoryProjectGroupV1;
    readonly kind: "task";
    readonly task_id: TaskId;
  }
  | {
    readonly kind: "configuration";
    readonly section: ConfigurationDestination;
  };

export interface WorkspacePanelWidths {
  readonly context: number;
  readonly sidebar: number;
}

interface NewTaskState extends TaskWorkspaceSelectionV1 {
  readonly filePermissions?: Readonly<Record<string, readonly WorkspacePathPermissionV1[]>>;
  readonly draftRevision: number;
  readonly locked: boolean;
  readonly reconfirmOutput: boolean;
}

export interface WorkspaceState {
  readonly contextCollapsed: boolean;
  readonly destination: WorkspaceDestination;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly newTask: NewTaskState;
  readonly panelWidths: WorkspacePanelWidths;
  readonly viewport: WorkspaceViewport;
}

export interface InitialWorkspaceStateOptions {
  readonly panelWidths?: Partial<WorkspacePanelWidths>;
  readonly viewportWidth?: number;
}

export type WorkspaceAction =
  | { readonly type:"new-task.file-permissions-changed"; readonly scope:string; readonly rules:readonly WorkspacePathPermissionV1[] }
  | { readonly type: "context.collapse" }
  | { readonly type: "context.expand"; readonly viewport_width: number }
  | { readonly type: "destination.navigate"; readonly destination: WorkspaceDestination }
  | { readonly type: "draft.locked" }
  | { readonly type: "drawer.close" }
  | { readonly type: "drawer.open"; readonly drawer: WorkspaceDrawer }
  | { readonly type: "new-task.output-selected"; readonly output_policy: "global" | "project" }
  | { readonly type: "new-task.project-cleared" }
  | { readonly type: "new-task.project-selected"; readonly project_id: ProjectId }
  | { readonly type: "new-task.reset" }
  | {
    readonly display_title: string;
    readonly output_policy: "global" | "project";
    readonly project_id?: ProjectId;
    readonly type: "manual-task.edit-started";
  }
  | {
    readonly display_title: string;
    readonly project_id: ProjectId;
    readonly type: "new-task.started-for-project";
  }
  | {
    readonly display_title: string;
    readonly project_id?: ProjectId;
    readonly type: "new-task.started-from-history";
  }
  | { readonly type: "new-task.title-changed"; readonly display_title: string }
  | { readonly type: "panels.reset"; readonly viewport_width: number }
  | {
    readonly type: "panels.preferences-restored";
    readonly values: Partial<WorkspacePanelWidths>;
    readonly viewport_width: number;
  }
  | {
    readonly panel: WorkspacePanel;
    readonly type: "panels.resize";
    readonly value: number;
    readonly viewport_width: number;
  }
  | { readonly type: "panels.viewport-resized"; readonly viewport_width: number }
  | { readonly type: "project.removed"; readonly project_id: ProjectId };

export const WORKSPACE_PANEL_DEFAULTS = Object.freeze({
  context: 260,
  sidebar: 220,
}) satisfies WorkspacePanelWidths;

export const WORKSPACE_PANEL_LIMITS = Object.freeze({
  context: Object.freeze({ max: 480, min: 220 }),
  sidebar: Object.freeze({ max: 360, min: 184 }),
});

export const WORKSPACE_CENTER_MINIMUM = 640;
export const WORKSPACE_SEPARATOR_LAYOUT_WIDTH = 1;

export function workspacePanelWidthsFromSettings(
  snapshot: Readonly<Record<string, unknown>>,
): WorkspacePanelWidths {
  return {
    context: typeof snapshot.workspace_context_width === "number" &&
        Number.isFinite(snapshot.workspace_context_width)
      ? snapshot.workspace_context_width
      : WORKSPACE_PANEL_DEFAULTS.context,
    sidebar: typeof snapshot.workspace_sidebar_width === "number" &&
        Number.isFinite(snapshot.workspace_sidebar_width)
      ? snapshot.workspace_sidebar_width
      : WORKSPACE_PANEL_DEFAULTS.sidebar,
  };
}

export function workspaceViewport(width: number): WorkspaceViewport {
  if (!Number.isFinite(width) || width < 0) {
    throw new TypeError("Invalid viewport width");
  }
  return width >= 1_100 ? "wide" : width >= 760 ? "medium" : "compact";
}

function boundedPanelValue(
  panel: WorkspacePanel,
  value: number | undefined,
): number {
  const fallback = WORKSPACE_PANEL_DEFAULTS[panel];
  const candidate =
    value !== undefined && Number.isFinite(value) ? value : fallback;
  const { max, min } = WORKSPACE_PANEL_LIMITS[panel];
  return Math.min(max, Math.max(min, Math.round(candidate)));
}

function panelBudget(viewportWidth: number): number {
  return viewportWidth - WORKSPACE_CENTER_MINIMUM -
    (WORKSPACE_SEPARATOR_LAYOUT_WIDTH * 2);
}

export function clampWorkspacePanelWidths(
  values: Partial<WorkspacePanelWidths>,
  viewportWidth: number,
  preferredPanel?: WorkspacePanel,
): WorkspacePanelWidths {
  const viewport = workspaceViewport(viewportWidth);
  let context = boundedPanelValue("context", values.context);
  let sidebar = boundedPanelValue("sidebar", values.sidebar);
  if (viewport !== "wide") {
    return { context, sidebar };
  }

  const budget = panelBudget(viewportWidth);
  if (preferredPanel === "sidebar") {
    sidebar = Math.max(
      WORKSPACE_PANEL_LIMITS.sidebar.min,
      Math.min(sidebar, budget - context),
    );
    context = Math.max(
      WORKSPACE_PANEL_LIMITS.context.min,
      Math.min(context, budget - sidebar),
    );
  } else if (preferredPanel === "context") {
    context = Math.max(
      WORKSPACE_PANEL_LIMITS.context.min,
      Math.min(context, budget - sidebar),
    );
    sidebar = Math.max(
      WORKSPACE_PANEL_LIMITS.sidebar.min,
      Math.min(sidebar, budget - context),
    );
  } else {
    let excess = sidebar + context - budget;
    if (excess > 0) {
      const contextReduction = Math.min(
        excess,
        context - WORKSPACE_PANEL_LIMITS.context.min,
      );
      context -= contextReduction;
      excess -= contextReduction;
      sidebar -= Math.min(
        excess,
        sidebar - WORKSPACE_PANEL_LIMITS.sidebar.min,
      );
    }
  }

  return {
    context: Math.max(WORKSPACE_PANEL_LIMITS.context.min, context),
    sidebar: Math.max(WORKSPACE_PANEL_LIMITS.sidebar.min, sidebar),
  };
}

export function workspacePanelRange(
  widths: WorkspacePanelWidths,
  panel: WorkspacePanel,
  viewportWidth: number,
): { readonly max: number; readonly min: number } {
  const limits = WORKSPACE_PANEL_LIMITS[panel];
  if (workspaceViewport(viewportWidth) !== "wide") {
    return limits;
  }
  const opposite = panel === "sidebar" ? widths.context : widths.sidebar;
  return {
    max: Math.max(limits.min, Math.min(limits.max, panelBudget(viewportWidth) - opposite)),
    min: limits.min,
  };
}

function freshNewTask(
  draftRevision: number,
  overrides: Partial<TaskWorkspaceSelectionV1> = {},
): NewTaskState {
  return {
    display_title: "新任务",
    draftRevision,
    locked: false,
    output_policy: "global",
    project_id: undefined,
    reconfirmOutput: false,
    filePermissions: {},
    ...overrides,
  };
}

export function initialWorkspaceState(
  options: InitialWorkspaceStateOptions = {},
): WorkspaceState {
  const viewportWidth = options.viewportWidth ?? 1_280;
  return {
    contextCollapsed: false,
    destination: { kind: "new-task" },
    drawer: undefined,
    newTask: freshNewTask(0),
    panelWidths: clampWorkspacePanelWidths(
      options.panelWidths ?? WORKSPACE_PANEL_DEFAULTS,
      viewportWidth,
    ),
    viewport: workspaceViewport(viewportWidth),
  };
}

function drawerAllowed(
  viewport: WorkspaceViewport,
  drawer: WorkspaceDrawer,
): boolean {
  return viewport === "compact" || (viewport === "medium" && drawer === "files");
}

function assertNever(value: never): never {
  throw new TypeError(`Unhandled workspace action: ${JSON.stringify(value)}`);
}

export function reduceWorkspaceState(
  state: WorkspaceState,
  action: WorkspaceAction,
): WorkspaceState {
  switch (action.type) {
    case "new-task.file-permissions-changed":
      return state.newTask.locked ? state : {...state,newTask:{...state.newTask,filePermissions:{...state.newTask.filePermissions,[action.scope]:workspacePathPermissionsSchema.parse(action.rules)}}};
    case "context.collapse":
      return { ...state, contextCollapsed: true };
    case "context.expand":
      return {
        ...state,
        contextCollapsed: false,
        panelWidths: clampWorkspacePanelWidths(
          {
            ...state.panelWidths,
            context: WORKSPACE_PANEL_DEFAULTS.context,
          },
          action.viewport_width,
          "context",
        ),
      };
    case "destination.navigate":
      return { ...state, destination: action.destination, drawer: undefined };
    case "draft.locked":
      return { ...state, newTask: { ...state.newTask, locked: true } };
    case "drawer.close":
      return { ...state, drawer: undefined };
    case "drawer.open":
      return drawerAllowed(state.viewport, action.drawer)
        ? { ...state, drawer: action.drawer }
        : state;
    case "new-task.output-selected": {
      if (state.newTask.locked) return state;
      if (action.output_policy === "project" && state.newTask.project_id === undefined) {
        return state;
      }
      return {
        ...state,
        newTask: {
          ...state.newTask,
          output_policy: action.output_policy,
          reconfirmOutput: false,
        },
      };
    }
    case "new-task.project-cleared":
      return state.newTask.locked
        ? state
        : {
          ...state,
          newTask: {
            ...state.newTask,
            output_policy: "global",
            project_id: undefined,
            reconfirmOutput: false,
          },
        };
    case "new-task.project-selected":
      return state.newTask.locked
        ? state
        : {
          ...state,
          newTask: {
            ...state.newTask,
            output_policy: "project",
            project_id: action.project_id,
            reconfirmOutput: false,
          },
        };
    case "new-task.reset":
      return {
        ...state,
        destination: { kind: "new-task" },
        drawer: undefined,
        newTask: freshNewTask(state.newTask.draftRevision + 1),
      };
    case "manual-task.edit-started":
      return {
        ...state,
        drawer: undefined,
        newTask: freshNewTask(state.newTask.draftRevision + 1, {
          display_title: action.display_title,
          output_policy: action.output_policy,
          ...(action.project_id === undefined ? {} : { project_id: action.project_id }),
        }),
      };
    case "new-task.started-for-project":
      return state.newTask.locked
        ? state
        : {
          ...state,
          destination: { kind: "new-task" },
          drawer: undefined,
          newTask: freshNewTask(state.newTask.draftRevision + 1, {
            display_title: action.display_title,
            output_policy: "project",
            project_id: action.project_id,
          }),
        };
    case "new-task.started-from-history":
      return state.newTask.locked
        ? state
        : {
          ...state,
          destination: { kind: "new-task" },
          drawer: undefined,
          newTask: freshNewTask(state.newTask.draftRevision + 1, {
            display_title: action.display_title,
            output_policy: action.project_id === undefined ? "global" : "project",
            ...(action.project_id === undefined ? {} : { project_id: action.project_id }),
          }),
        };
    case "new-task.title-changed":
      return state.newTask.locked
        ? state
        : {
          ...state,
          newTask: { ...state.newTask, display_title: action.display_title },
        };
    case "panels.reset":
      return {
        ...state,
        panelWidths: clampWorkspacePanelWidths(
          WORKSPACE_PANEL_DEFAULTS,
          action.viewport_width,
        ),
      };
    case "panels.preferences-restored":
      return {
        ...state,
        panelWidths: clampWorkspacePanelWidths(
          action.values,
          action.viewport_width,
        ),
      };
    case "panels.resize": {
      if (!Number.isFinite(action.value)) return state;
      return {
        ...state,
        panelWidths: clampWorkspacePanelWidths(
          { ...state.panelWidths, [action.panel]: action.value },
          action.viewport_width,
          action.panel,
        ),
      };
    }
    case "panels.viewport-resized": {
      const viewport = workspaceViewport(action.viewport_width);
      return {
        ...state,
        drawer: viewport === state.viewport ? state.drawer : undefined,
        panelWidths: clampWorkspacePanelWidths(
          state.panelWidths,
          action.viewport_width,
        ),
        viewport,
      };
    }
    case "project.removed": {
      let destination =
        state.destination.kind === "project" &&
          state.destination.project_id === action.project_id
          ? { kind: "other" as const }
          : state.destination;
      if (
        destination.kind === "task" &&
        destination.group.kind === "project" &&
        destination.group.project_id === action.project_id
      ) {
        destination = { ...destination, group: { kind: "other" } };
      }
      if (
        state.newTask.locked ||
        state.newTask.project_id !== action.project_id
      ) {
        return { ...state, destination };
      }
      return {
        ...state,
        destination,
        newTask: {
          ...state.newTask,
          output_policy: "global",
          project_id: undefined,
          reconfirmOutput: true,
        },
      };
    }
    default:
      return assertNever(action);
  }
}
