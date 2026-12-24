import type {
  HistoryProjectGroupV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import type { ProjectId, TaskId, TaskSessionId } from "@onepix/domain";
import {workspacePathPermissionsSchema,type WorkspacePathPermissionV1} from "@onepix/agent-contracts";

export type WorkspaceViewport = "compact" | "medium" | "wide";
export type WorkspaceDrawer = "files";
export type ConfigurationDestination =
  | "knowledge"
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

type NewTaskSelection = Pick<TaskWorkspaceSelectionV1, "display_title" | "project_id">;

interface NewTaskState extends NewTaskSelection {
  readonly filePermissions?: Readonly<Record<string, readonly WorkspacePathPermissionV1[]>>;
  readonly draftRevision: number;
  readonly locked: boolean;
}

export interface WorkspaceState {
  readonly contextCollapsed: boolean;
  readonly destination: WorkspaceDestination;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly newTask: NewTaskState;
  readonly viewport: WorkspaceViewport;
}

export interface InitialWorkspaceStateOptions {
  readonly viewportWidth?: number;
}

export type WorkspaceAction =
  | { readonly type:"new-task.file-permissions-changed"; readonly scope:string; readonly rules:readonly WorkspacePathPermissionV1[] }
  | { readonly type: "context.collapse" }
  | { readonly type: "context.expand" }
  | { readonly type: "destination.navigate"; readonly destination: WorkspaceDestination }
  | { readonly type: "draft.locked" }
  | { readonly type: "drawer.close" }
  | { readonly type: "drawer.open"; readonly drawer: WorkspaceDrawer }
  | { readonly type: "new-task.project-cleared" }
  | { readonly type: "new-task.project-selected"; readonly project_id: ProjectId }
  | { readonly type: "new-task.reset" }
  | {
    readonly display_title: string;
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
  | { readonly type: "panels.viewport-resized"; readonly viewport_width: number }
  | { readonly type: "project.removed"; readonly project_id: ProjectId };

export function workspaceViewport(width: number): WorkspaceViewport {
  if (!Number.isFinite(width) || width < 0) {
    throw new TypeError("Invalid viewport width");
  }
  return width >= 1_120 ? "wide" : width >= 768 ? "medium" : "compact";
}

function freshNewTask(
  draftRevision: number,
  overrides: Partial<NewTaskSelection> = {},
): NewTaskState {
  return {
    display_title: "新任务",
    draftRevision,
    locked: false,
    project_id: undefined,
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
    viewport: workspaceViewport(viewportWidth),
  };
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
      return { ...state, contextCollapsed: false };
    case "destination.navigate":
      return { ...state, destination: action.destination, drawer: undefined };
    case "draft.locked":
      return { ...state, newTask: { ...state.newTask, locked: true } };
    case "drawer.close":
      return { ...state, drawer: undefined };
    case "drawer.open":
      return state.viewport !== "wide"
        ? { ...state, drawer: action.drawer }
        : state;
    case "new-task.project-cleared":
      return state.newTask.locked
        ? state
        : {
          ...state,
          newTask: {
            ...state.newTask,
            project_id: undefined,
          },
        };
    case "new-task.project-selected":
      return state.newTask.locked
        ? state
        : {
          ...state,
          newTask: {
            ...state.newTask,
            project_id: action.project_id,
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
    case "panels.viewport-resized": {
      const viewport = workspaceViewport(action.viewport_width);
      return viewport === state.viewport ? state : { ...state, drawer: undefined, viewport };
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
          project_id: undefined,
        },
      };
    }
    default:
      return assertNever(action);
  }
}
