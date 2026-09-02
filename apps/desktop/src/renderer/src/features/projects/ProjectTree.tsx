import type {
  HistoryListQueryV1,
  HistoryTaskSummaryV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import type { ProjectId, TaskId, TaskSessionId } from "@onepix/domain";
import {
  ChevronDown,
  ChevronRight,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { listAllTaskSessions } from "../tasks/task-session-pages.js";
import type { WorkspaceDestination } from "../workspace/workspace-state.js";
import { RowActionMenu } from "./RowActionMenu.js";

const FIRST_GROUP_PAGE = Object.freeze({
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
} as const);

interface ProjectTreeProps {
  readonly api: Pick<OnePixApi, "history" | "project"> &
    Partial<Pick<OnePixApi, "taskSession">>;
  readonly destination: WorkspaceDestination;
  readonly historyRefreshKey: string;
  readonly newTaskDisabled: boolean;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly onNewTaskForProject: (projectId: ProjectId) => void;
  readonly onProjectRemoved: (projectId: ProjectId) => void;
  readonly onProjectUpdated: (
    expectedRevision: number,
    project: RendererProjectSummaryV1,
  ) => void;
  readonly projects: readonly RendererProjectSummaryV1[];
}

export function ProjectTree({
  api,
  destination,
  historyRefreshKey,
  newTaskDisabled,
  onNavigate,
  onCreateSimilar,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectUpdated,
  projects,
}: ProjectTreeProps): React.JSX.Element {
  return (
    <div className="project-tree">
      {projects.map((project) => (
        <ProjectGroup
          api={api}
          destination={destination}
          historyRefreshKey={historyRefreshKey}
          key={project.project_id}
          newTaskDisabled={newTaskDisabled}
          onNavigate={onNavigate}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          onNewTaskForProject={onNewTaskForProject}
          onProjectRemoved={onProjectRemoved}
          onProjectUpdated={onProjectUpdated}
          project={project}
        />
      ))}
      <OtherGroup
        api={api}
        destination={destination}
        historyRefreshKey={historyRefreshKey}
        onNavigate={onNavigate}
        {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
        newTaskDisabled={newTaskDisabled}
      />
    </div>
  );
}

function ProjectGroup({
  api,
  destination,
  historyRefreshKey,
  newTaskDisabled,
  onNavigate,
  onCreateSimilar,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectUpdated,
  project,
}: Omit<ProjectTreeProps, "projects"> & {
  readonly project: RendererProjectSummaryV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const unavailable = project.availability !== "available";

  const replace = (next: RendererProjectSummaryV1): void => {
    onProjectUpdated(project.revision, next);
  };

  const relocate = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.project.relocate(project.project_id, project.revision);
      if (next !== undefined) replace(next);
    } catch {
      setError(t("workspace.project.operationFailed"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.project.remove(project.project_id, project.revision);
      if (result.removed) onProjectRemoved(project.project_id);
      setRemoving(false);
    } catch {
      setError(t("workspace.project.operationFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="project-group" data-project-id={project.project_id}>
      <div
        aria-current={destination.kind === "project" &&
          destination.project_id === project.project_id ? "page" : undefined}
        className="project-row project-row--project"
      >
        <button
          aria-label={t(expanded ? "workspace.project.collapse" : "workspace.project.expand", {
            name: project.display_name,
          })}
          className="icon-button project-expand-button"
          onClick={() => setExpanded((current) => !current)}
          title={t(expanded ? "workspace.project.collapse" : "workspace.project.expand", {
            name: project.display_name,
          })}
          type="button"
        >
          {expanded
            ? <ChevronDown aria-hidden="true" size={15} />
            : <ChevronRight aria-hidden="true" size={15} />}
        </button>
        {renaming ? (
          <InlineRename
            cancelLabel={t("workspace.project.cancelRename")}
            className="inline-rename--project"
            initialValue={project.display_name}
            inputLabel={t("workspace.project.renameInput", { name: project.display_name })}
            onCancel={() => {
              setRenaming(false);
              setError(undefined);
              menuTrigger.current?.focus();
            }}
            onSave={async (displayName) => {
              try {
                replace(await api.project.rename(
                  project.project_id,
                  displayName,
                  project.revision,
                ));
                setRenaming(false);
                setError(undefined);
                return true;
              } catch (candidate) {
                setError(errorCode(candidate) === "PROJECT_NAME_CONFLICT"
                  ? t("workspace.project.nameConflict")
                  : t("workspace.project.operationFailed"));
                return false;
              }
            }}
            saveLabel={t("workspace.project.saveName")}
          />
        ) : (
          <span className="project-row-label project-row-label--static">
            <span>{project.display_name}</span>
          </span>
        )}
        {renaming ? null : (
          <>
            <button
              aria-label={t("workspace.project.openHistory", { name: project.display_name })}
              className="icon-button project-history-button"
              onClick={() => onNavigate({ kind: "project", project_id: project.project_id })}
              title={t("workspace.project.openHistory", { name: project.display_name })}
              type="button"
            >
              <History aria-hidden="true" size={15} />
            </button>
            <button
              aria-label={t("workspace.project.newTask", {
                name: project.display_name,
              })}
              className="icon-button project-new-task-button"
              disabled={newTaskDisabled}
              onClick={() => onNewTaskForProject(project.project_id)}
              title={t("workspace.project.newTask", { name: project.display_name })}
              type="button"
            >
              <Plus aria-hidden="true" size={15} />
            </button>
            <RowActionMenu
              actions={[
                {
                  danger: false,
                  icon: <Pencil aria-hidden="true" size={15} />,
                  label: t("workspace.project.rename"),
                  run: () => setRenaming(true),
                },
                {
                  danger: true,
                  icon: <Trash2 aria-hidden="true" size={15} />,
                  label: t("workspace.project.remove"),
                  run: () => setRemoving(true),
                },
              ]}
              menuLabel={t("workspace.project.menu", { name: project.display_name })}
              triggerLabel={t("workspace.project.more", { name: project.display_name })}
              triggerRef={menuTrigger}
            />
          </>
        )}
      </div>
      {unavailable ? (
        <div className="project-unavailable-row">
          <span>{t("workspace.project.unavailable")}</span>
          <button
            aria-label={t("workspace.project.relocate", { name: project.display_name })}
            className="compact-link-button"
            disabled={busy}
            onClick={() => void relocate()}
            type="button"
          >
            {t("workspace.project.relocate", { name: project.display_name })}
          </button>
        </div>
      ) : null}
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      {expanded ? (
        <GroupTasks
          api={api}
          destination={destination}
          group={{ kind: "project", project_id: project.project_id }}
          historyRefreshKey={historyRefreshKey}
          onNavigate={onNavigate}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          similarDisabled={newTaskDisabled || unavailable}
        />
      ) : null}
      {removing ? (
        <ConfirmationDialog
          busy={busy}
          confirmLabel={t("workspace.project.removeConfirm")}
          copy={t("workspace.project.removeCopy")}
          onCancel={() => {
            setRemoving(false);
            menuTrigger.current?.focus();
          }}
          onConfirm={() => void remove()}
          title={t("workspace.project.removeTitle", { name: project.display_name })}
        />
      ) : null}
    </section>
  );
}

function OtherGroup({
  api,
  destination,
  historyRefreshKey,
  onNavigate,
  onCreateSimilar,
  newTaskDisabled,
}: Pick<
  ProjectTreeProps,
  "api" | "destination" | "historyRefreshKey" | "newTaskDisabled" |
    "onCreateSimilar" | "onNavigate"
>): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const name = t("workspace.project.other");
  return (
    <section className="project-group project-group--other">
      <div
        aria-current={destination.kind === "other" ? "page" : undefined}
        className="project-row"
      >
        <button
          aria-label={t(expanded ? "workspace.project.collapse" : "workspace.project.expand", {
            name,
          })}
          className="icon-button project-expand-button"
          onClick={() => setExpanded((current) => !current)}
          title={t(expanded ? "workspace.project.collapse" : "workspace.project.expand", {
            name,
          })}
          type="button"
        >
          {expanded
            ? <ChevronDown aria-hidden="true" size={15} />
            : <ChevronRight aria-hidden="true" size={15} />}
        </button>
        <span className="project-row-label project-row-label--static">
          <span>{name}</span>
        </span>
        <button
          aria-label={t("workspace.project.openHistory", { name })}
          className="icon-button project-history-button"
          onClick={() => onNavigate({ kind: "other" })}
          title={t("workspace.project.openHistory", { name })}
          type="button"
        >
          <History aria-hidden="true" size={15} />
        </button>
      </div>
      {expanded ? (
        <GroupTasks
          api={api}
          destination={destination}
          group={{ kind: "other" }}
          historyRefreshKey={historyRefreshKey}
          onNavigate={onNavigate}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          similarDisabled={newTaskDisabled}
        />
      ) : null}
    </section>
  );
}

function GroupTasks({
  api,
  destination,
  group,
  historyRefreshKey,
  onNavigate,
  onCreateSimilar,
  similarDisabled,
}: Pick<
  ProjectTreeProps,
  "api" | "destination" | "historyRefreshKey" | "onCreateSimilar" |
    "onNavigate"
> & {
  readonly group: NonNullable<HistoryListQueryV1["group"]>;
  readonly similarDisabled: boolean;
}): React.JSX.Element {
  return typeof api.taskSession?.list !== "function" ? (
    <LegacyGroupTasks
      api={api}
      destination={destination}
      group={group}
      historyRefreshKey={historyRefreshKey}
      onNavigate={onNavigate}
      {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
      similarDisabled={similarDisabled}
    />
  ) : (
    <TaskSessionGroupTasks
      api={api.taskSession}
      destination={destination}
      group={group}
      historyRefreshKey={historyRefreshKey}
      onNavigate={onNavigate}
    />
  );
}

function LegacyGroupTasks({
  api,
  destination,
  group,
  historyRefreshKey,
  onNavigate,
  onCreateSimilar,
  similarDisabled,
}: Pick<
  ProjectTreeProps,
  "api" | "destination" | "historyRefreshKey" | "onCreateSimilar" |
    "onNavigate"
> & {
  readonly group: NonNullable<HistoryListQueryV1["group"]>;
  readonly similarDisabled: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<readonly HistoryTaskSummaryV1[]>();
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);

  const load = (): void => {
    const request = ++generation.current;
    setFailed(false);
    void api.history.list({ ...FIRST_GROUP_PAGE, group }).then(
      (result) => {
        if (generation.current === request) setTasks(result.items);
      },
      () => {
        if (generation.current === request) setFailed(true);
      },
    );
  };

  useEffect(() => {
    load();
    return () => {
      generation.current += 1;
    };
  }, [
    api.history,
    group.kind,
    group.kind === "project" ? group.project_id : "other",
    historyRefreshKey,
  ]);

  if (failed) {
    return (
      <div className="project-task-state" role="alert">
        <span>{t("workspace.project.tasksFailed")}</span>
        <button
          aria-label={t("common.retry")}
          className="icon-button"
          onClick={load}
          title={t("common.retry")}
          type="button"
        >
          <RotateCcw aria-hidden="true" size={14} />
        </button>
      </div>
    );
  }
  if (tasks === undefined) {
    return <div className="project-task-state" role="status">{t("workspace.project.tasksLoading")}</div>;
  }
  if (tasks.length === 0) {
    return <div className="project-task-state">{t("workspace.project.tasksEmpty")}</div>;
  }
  return (
    <ul className="project-task-list">
      {tasks.map((task) => (
        <TaskRow
          api={api}
          group={group}
          key={task.task_id}
          onDeleted={(taskId) => setTasks((current) =>
            current?.filter(({ task_id }) => task_id !== taskId)
          )}
          onNavigate={onNavigate}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          onRenamed={(taskId, title) => setTasks((current) => current?.map((item) =>
            item.task_id === taskId ? { ...item, title } : item
          ))}
          selected={destination.kind === "task" && destination.task_id === task.task_id}
          similarDisabled={similarDisabled}
          task={task}
        />
      ))}
    </ul>
  );
}

function TaskSessionGroupTasks({
  api,
  destination,
  group,
  historyRefreshKey,
  onNavigate,
}: {
  readonly api: OnePixApi["taskSession"];
  readonly destination: WorkspaceDestination;
  readonly group: NonNullable<HistoryListQueryV1["group"]>;
  readonly historyRefreshKey: string;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<readonly TaskSessionSummaryViewV1[]>();
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const load = (): void => {
    const request = ++generation.current;
    setFailed(false);
    void listAllTaskSessions(api, {
      page_size: 100,
      project_id: group.kind === "project" ? group.project_id : null,
      schema_version: 1,
    }).then(
      (items) => {
        if (generation.current === request) setTasks(items);
      },
      () => {
        if (generation.current === request) setFailed(true);
      },
    );
  };
  useEffect(() => {
    load();
    return () => { generation.current += 1; };
  }, [api, group.kind, group.kind === "project" ? group.project_id : "other", historyRefreshKey]);

  if (failed) {
    return (
      <div className="project-task-state" role="alert">
        <span>{t("workspace.project.tasksFailed")}</span>
        <button className="icon-button" onClick={load} title={t("common.retry")} type="button">
          <RotateCcw aria-hidden="true" size={14} />
        </button>
      </div>
    );
  }
  if (tasks === undefined) {
    return <div className="project-task-state" role="status">{t("workspace.project.tasksLoading")}</div>;
  }
  if (tasks.length === 0) {
    return <div className="project-task-state">{t("workspace.project.tasksEmpty")}</div>;
  }
  return (
    <ul className="project-task-list">
      {tasks.map((task) => (
        <TaskSessionRow
          api={api}
          key={task.task_session_id}
          onDeleted={(id) => {
            setTasks((current) => current?.filter((item) => item.task_session_id !== id));
            if (destination.kind === "task-session" && destination.task_session_id === id) {
              onNavigate({ kind: "new-task" });
            }
          }}
          onNavigate={onNavigate}
          onRenamed={(id, title, revision) => setTasks((current) => current?.map((item) =>
            item.task_session_id === id
              ? { ...item, display_title: title, revision }
              : item
          ))}
          selected={destination.kind === "task-session" &&
            destination.task_session_id === task.task_session_id}
          task={task}
        />
      ))}
    </ul>
  );
}

function TaskSessionRow({
  api,
  onDeleted,
  onNavigate,
  onRenamed,
  selected,
  task,
}: {
  readonly api: OnePixApi["taskSession"];
  readonly onDeleted: (taskSessionId: TaskSessionId) => void;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onRenamed: (taskSessionId: TaskSessionId, title: string, revision: number) => void;
  readonly selected: boolean;
  readonly task: TaskSessionSummaryViewV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const active = ["planning", "running"].includes(task.phase);
  return (
    <li className="project-task-item" data-task-session-id={task.task_session_id}>
      <div aria-current={selected ? "page" : undefined} className="project-task-row">
        {renaming ? (
          <InlineRename
            cancelLabel={t("workspace.task.cancelRename")}
            initialValue={task.display_title}
            inputLabel={t("workspace.task.renameInput", { name: task.display_title })}
            onCancel={() => setRenaming(false)}
            onSave={async (title) => {
              setBusy(true);
              try {
                const updated = await api.update({
                  display_title: title,
                  expected_revision: task.revision,
                  idempotency_key: taskSessionOperationId(),
                  schema_version: 1,
                  task_session_id: task.task_session_id,
                });
                onRenamed(task.task_session_id, updated.display_title, updated.revision);
                setRenaming(false);
                setError(undefined);
                return true;
              } catch {
                setError(t("workspace.task.operationFailed"));
                return false;
              } finally {
                setBusy(false);
              }
            }}
            saveLabel={t("workspace.task.saveName")}
          />
        ) : (
          <button
            className="project-task-label"
            onClick={() => onNavigate({
              kind: "task-session",
              task_session_id: task.task_session_id,
            })}
            type="button"
          >
            {task.display_title}
          </button>
        )}
        {renaming ? null : (
          <RowActionMenu
            actions={[
              {
                danger: false,
                icon: <Pencil aria-hidden="true" size={14} />,
                label: t("workspace.task.rename"),
                run: () => setRenaming(true),
              },
              {
                danger: true,
                disabled: active,
                icon: <Trash2 aria-hidden="true" size={14} />,
                label: t("workspace.task.delete"),
                run: () => setDeleting(true),
              },
            ]}
            menuLabel={t("workspace.project.menu", { name: task.display_title })}
            triggerLabel={t("workspace.project.more", { name: task.display_title })}
            triggerRef={menuTrigger}
          />
        )}
      </div>
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      {deleting ? (
        <ConfirmationDialog
          busy={busy}
          confirmLabel={t("workspace.task.delete")}
          copy={t("workspace.task.deleteCopy")}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setBusy(true);
            void api.delete({
              expected_revision: task.revision,
              schema_version: 1,
              task_session_id: task.task_session_id,
            }).then(() => onDeleted(task.task_session_id), () => {
              setError(t("workspace.task.operationFailed"));
            }).finally(() => setBusy(false));
          }}
          title={t("workspace.task.deleteTitle", { name: task.display_title })}
        />
      ) : null}
    </li>
  );
}

function taskSessionOperationId(): `task_session_operation_${string}` {
  return `task_session_operation_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`;
}

function TaskRow({
  api,
  group,
  onDeleted,
  onNavigate,
  onCreateSimilar,
  onRenamed,
  selected,
  similarDisabled,
  task,
}: {
  readonly api: Pick<OnePixApi, "history" | "project">;
  readonly group: NonNullable<HistoryListQueryV1["group"]>;
  readonly onDeleted: (taskId: TaskId) => void;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly onRenamed: (taskId: TaskId, title: string) => void;
  readonly selected: boolean;
  readonly similarDisabled: boolean;
  readonly task: HistoryTaskSummaryV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const deleteDisabled = task.status === "running" || task.status === "pending";

  const createSimilar = async (): Promise<void> => {
    if (busy || similarDisabled || onCreateSimilar === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const detail = await api.history.get(task.task_id);
      if (
        detail.creation_preset === undefined ||
        !onCreateSimilar(detail.creation_preset)
      ) {
        setError(t("history.operation.similarFailed"));
      }
    } catch {
      setError(t("history.operation.similarFailed"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.history.deleteTask(task.task_id);
      if (result.status === "deleted") {
        onDeleted(task.task_id);
        if (selected) {
          onNavigate(group.kind === "other"
            ? { kind: "other" }
            : { kind: "project", project_id: group.project_id });
        }
      }
      setDeleting(false);
    } catch {
      setError(t("workspace.task.operationFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="project-task-item" data-task-id={task.task_id}>
      <div aria-current={selected ? "page" : undefined} className="project-task-row">
        {renaming ? (
          <InlineRename
            cancelLabel={t("workspace.task.cancelRename")}
            initialValue={task.title}
            inputLabel={t("workspace.task.renameInput", { name: task.title })}
            onCancel={() => {
              setRenaming(false);
              setError(undefined);
              menuTrigger.current?.focus();
            }}
            onSave={async (title) => {
              try {
                await api.project.renameTask(task.task_id, title);
                onRenamed(task.task_id, title);
                setRenaming(false);
                setError(undefined);
                return true;
              } catch {
                setError(t("workspace.task.operationFailed"));
                return false;
              }
            }}
            saveLabel={t("workspace.task.saveName")}
          />
        ) : (
          <button
            className="project-task-label"
            onClick={() => onNavigate({ group, kind: "task", task_id: task.task_id })}
            type="button"
          >
            {task.title}
          </button>
        )}
        {renaming ? null : (
          <>
            {task.similar_task_available === true && onCreateSimilar !== undefined ? (
              <button
                aria-label={t("history.createSimilar", { title: task.title })}
                className="icon-button project-task-similar-button"
                disabled={busy || similarDisabled}
                onClick={() => void createSimilar()}
                title={t("history.createSimilar", { title: task.title })}
                type="button"
              >
                <Plus aria-hidden="true" size={14} />
              </button>
            ) : null}
            <RowActionMenu
              actions={[
                {
                  danger: false,
                  icon: <Pencil aria-hidden="true" size={14} />,
                  label: t("workspace.task.rename"),
                  run: () => setRenaming(true),
                },
                {
                  danger: true,
                  disabled: deleteDisabled,
                  icon: <Trash2 aria-hidden="true" size={14} />,
                  label: t("workspace.task.delete"),
                  run: () => setDeleting(true),
                },
              ]}
              menuLabel={t("workspace.project.menu", { name: task.title })}
              triggerLabel={t("workspace.project.more", { name: task.title })}
              triggerRef={menuTrigger}
            />
          </>
        )}
      </div>
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      {deleting ? (
        <ConfirmationDialog
          busy={busy}
          confirmLabel={t("workspace.task.delete")}
          copy={t(task.has_final_video
            ? "workspace.task.deleteMediaCopy"
            : "workspace.task.deleteCopy")}
          onCancel={() => {
            setDeleting(false);
            menuTrigger.current?.focus();
          }}
          onConfirm={() => void remove()}
          title={t("workspace.task.deleteTitle", { name: task.title })}
        />
      ) : null}
    </li>
  );
}

function InlineRename({
  cancelLabel,
  className,
  initialValue,
  inputLabel,
  onCancel,
  onSave,
  saveLabel,
}: {
  readonly cancelLabel: string;
  readonly className?: string;
  readonly initialValue: string;
  readonly inputLabel: string;
  readonly onCancel: () => void;
  readonly onSave: (value: string) => Promise<boolean>;
  readonly saveLabel: string;
}): React.JSX.Element {
  const [draft, setDraft] = useState(initialValue);
  const [focusAfterFailure, setFocusAfterFailure] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    if (!saving && focusAfterFailure) {
      input.current?.focus();
      setFocusAfterFailure(false);
    }
  }, [focusAfterFailure, saving]);
  const save = async (): Promise<void> => {
    if (saving || draft.trim().length === 0) return;
    setSaving(true);
    const saved = await onSave(draft.trim());
    setSaving(false);
    if (!saved) setFocusAfterFailure(true);
  };
  return (
    <span className={`inline-rename${className === undefined ? "" : ` ${className}`}`}>
      <input
        aria-label={inputLabel}
        disabled={saving}
        maxLength={256}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save();
          if (event.key === "Escape") onCancel();
        }}
        ref={input}
        value={draft}
      />
      <button
        aria-label={saveLabel}
        className="icon-button"
        disabled={saving || draft.trim().length === 0}
        onClick={() => void save()}
        title={saveLabel}
        type="button"
      >
        <Save aria-hidden="true" size={14} />
      </button>
      <button
        aria-label={cancelLabel}
        className="icon-button"
        disabled={saving}
        onClick={onCancel}
        title={cancelLabel}
        type="button"
      >
        <X aria-hidden="true" size={14} />
      </button>
    </span>
  );
}

function ConfirmationDialog({
  busy,
  confirmLabel,
  copy,
  onCancel,
  onConfirm,
  title,
}: {
  readonly busy: boolean;
  readonly confirmLabel: string;
  readonly copy: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly title: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const cancel = useRef<HTMLButtonElement>(null);
  const headingId = `confirmation-${title.replaceAll(/[^a-z0-9]/giu, "-")}`;
  useEffect(() => cancel.current?.focus(), []);
  return (
    <dialog aria-labelledby={headingId} className="compact-dialog" open>
      <h2 id={headingId}>{title}</h2>
      <p>{copy}</p>
      <div className="compact-dialog-actions">
        <button
          className="secondary-button"
          disabled={busy}
          onClick={onCancel}
          ref={cancel}
          type="button"
        >
          {t("common.cancel")}
        </button>
        <button
          className="danger-button"
          disabled={busy}
          onClick={onConfirm}
          type="button"
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

function errorCode(value: unknown): string | undefined {
  return value !== null && typeof value === "object" && "code" in value &&
      typeof value.code === "string"
    ? value.code
    : undefined;
}
