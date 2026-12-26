import type {
  HistoryListQueryV1,

  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import type { ProjectId,  TaskSessionId } from "@onepix/domain";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Circle,
  FileText,
  FileVideo,
  Folder,
  FolderArchive,
  FolderOpen,
  GripVertical,
  LoaderCircle,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useContext, useEffect, useId, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { WorkspaceDestination } from "../workspace/workspace-state.js";
import { RowActionMenu } from "./RowActionMenu.js";
import { canArchiveTask, SidebarArchiveContext } from "./sidebar-archive.js";
import { sidebarTaskRows, type SidebarTaskRow } from "./sidebar-task-rows.js";
import { SidebarReorderingContext, useSidebarReordering, type SidebarReorderBinding } from "./sidebar-reorder.js";

export type SidebarTaskActivity = "running" | "unread" | "unread-error";

const taskActivityLabels = {
  running: "workspace.task.activity.running",
  unread: "workspace.task.activity.unread",
  "unread-error": "workspace.task.activity.unreadError",
} as const;

export function SidebarTaskIcon({ kind }: { readonly kind: TaskSessionSummaryViewV1["kind"] }): React.JSX.Element {
  const { t } = useI18n();
  const Icon = kind === "agent" ? MessageSquare : FileText;
  return (
    <span aria-hidden="true" className="project-row-icon" title={t(`taskSession.kind.${kind}`)}>
      <Icon size={15} />
    </span>
  );
}

export function SidebarTaskActivityIcon({ activity }: {
  readonly activity: SidebarTaskActivity | undefined;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!activity) return null;
  const title = t(taskActivityLabels[activity]);
  return (
    <span aria-label={title} className="project-task-activity" data-task-activity={activity} role="img" title={title}>
      {activity === "running"
        ? <LoaderCircle aria-hidden="true" className="spin" size={15} />
        : <Circle aria-hidden="true" size={10} fill="currentColor" stroke="none" />}
    </span>
  );
}

interface ProjectTreeProps {
  readonly api: Pick<OnePixApi, "history" | "project" | "taskSession">;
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
  readonly activityForTask?: ((task: TaskSessionSummaryViewV1) => SidebarTaskActivity | undefined) | undefined;
  readonly kindForTask?: ((task: TaskSessionSummaryViewV1) => TaskSessionSummaryViewV1["kind"]) | undefined;
  readonly onTaskSummaries?: ((tasks: readonly TaskSessionSummaryViewV1[], startedAt: number) => void) | undefined;
  readonly selectedEpisodeVersionIds?: readonly TaskSessionId[] | undefined;
}

export function ProjectTree({
  activityForTask,
  kindForTask,
  api,
  destination,
  historyRefreshKey,
  newTaskDisabled,
  onNavigate,
  onCreateSimilar,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectUpdated,
  onTaskSummaries,
  projects,
  selectedEpisodeVersionIds,
}: ProjectTreeProps): React.JSX.Element {
  const reordering = useSidebarReordering();
  const orderedProjects = reordering.arrange(projects, project => project.project_id, { kind: "projects" });
  return (
    <SidebarReorderingContext.Provider value={reordering}>
    <div className="project-tree">
      {orderedProjects.items.map((project) => (
        <ProjectGroup
          activityForTask={activityForTask}
          kindForTask={kindForTask}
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
          onTaskSummaries={onTaskSummaries}
          project={project}
          reorder={orderedProjects.binding(project.project_id)}
          selectedEpisodeVersionIds={selectedEpisodeVersionIds}
        />
      ))}
      <OtherGroup
        activityForTask={activityForTask}
        kindForTask={kindForTask}
        api={api}
        destination={destination}
        historyRefreshKey={historyRefreshKey}
        onNavigate={onNavigate}
        onTaskSummaries={onTaskSummaries}
        {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
        newTaskDisabled={newTaskDisabled}
        selectedEpisodeVersionIds={selectedEpisodeVersionIds}
      />
    </div>
    </SidebarReorderingContext.Provider>
  );
}

function ProjectGroup({
  activityForTask,
  kindForTask,
  api,
  destination,
  historyRefreshKey,
  newTaskDisabled,
  onNavigate,
  onCreateSimilar,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectUpdated,
  onTaskSummaries,
  project,
  reorder,
  selectedEpisodeVersionIds,
}: Omit<ProjectTreeProps, "projects"> & {
  readonly project: RendererProjectSummaryV1;
  readonly reorder: SidebarReorderBinding | undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const unavailable = project.availability !== "available";
  const ProjectIcon = expanded ? FolderOpen : Folder;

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
      <div className="project-row" {...reorder?.target}>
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
          <span className="project-row-label" {...reorder?.handle}
            {...(reorder ? { tabIndex: 0, title: t("workspace.project.reorder") } : {})}>
            <span aria-hidden="true" className="project-row-icon" title={t("workspace.project.type.project")}>
              <ProjectIcon size={15} />
            </span>
            <span className="project-row-label-text">{project.display_name}</span>
            {reorder ? <GripVertical aria-hidden="true" className="sidebar-reorder-grip" size={13} /> : null}
          </span>
        )}
        {renaming ? null : (
          <>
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
          activityForTask={activityForTask}
          kindForTask={kindForTask}
          api={api}
          destination={destination}
          group={{ kind: "project", project_id: project.project_id }}
          historyRefreshKey={historyRefreshKey}
          onNavigate={onNavigate}
          onTaskSummaries={onTaskSummaries}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          similarDisabled={newTaskDisabled || unavailable}
          selectedEpisodeVersionIds={selectedEpisodeVersionIds}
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
  activityForTask,
  kindForTask,
  api,
  destination,
  historyRefreshKey,
  onNavigate,
  onTaskSummaries,
  onCreateSimilar,
  newTaskDisabled,
  selectedEpisodeVersionIds,
}: Pick<
  ProjectTreeProps,
  "activityForTask" | "kindForTask" | "api" | "destination" | "historyRefreshKey" | "newTaskDisabled" |
    "onCreateSimilar" | "onNavigate" | "onTaskSummaries" | "selectedEpisodeVersionIds"
>): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const name = t("workspace.project.other");
  return (
    <section className="project-group project-group--other">
      <div className="project-row project-row--other">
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
        <span className="project-row-label">
          <span aria-hidden="true" className="project-row-icon" title={t("workspace.project.type.other")}>
            <FolderArchive size={15} />
          </span>
          <span className="project-row-label-text">{name}</span>
        </span>
      </div>
      {expanded ? (
        <GroupTasks
          activityForTask={activityForTask}
          kindForTask={kindForTask}
          api={api}
          destination={destination}
          group={{ kind: "other" }}
          historyRefreshKey={historyRefreshKey}
          onNavigate={onNavigate}
          onTaskSummaries={onTaskSummaries}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          similarDisabled={newTaskDisabled}
          selectedEpisodeVersionIds={selectedEpisodeVersionIds}
        />
      ) : null}
    </section>
  );
}

function GroupTasks({
  activityForTask,
  kindForTask,
  api: { taskSession: api },
  destination,
  group,
  historyRefreshKey,
  onNavigate,
  onTaskSummaries,
  selectedEpisodeVersionIds,
}: Pick<
  ProjectTreeProps,
  "activityForTask" | "kindForTask" | "api" | "destination" | "historyRefreshKey" | "onCreateSimilar" |
    "onNavigate" | "onTaskSummaries" | "selectedEpisodeVersionIds"
> & {
  readonly group: NonNullable<HistoryListQueryV1["group"]>;
  readonly similarDisabled: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const reordering = useContext(SidebarReorderingContext)!;
  const [tasks, setTasks] = useState<readonly TaskSessionSummaryViewV1[]>();
  const archiveChange = useContext(SidebarArchiveContext)?.change;
  const seenArchiveChange = useRef(archiveChange);
  const tasksRef = useRef<readonly TaskSessionSummaryViewV1[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [retainTasks, setRetainTasks] = useState(false);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loadingPage, setLoadingPage] = useState(false);
  const generation = useRef(0);
  const loadedPageCount = useRef(0);
  const pending = useRef<{ request: number; refresh: boolean; discard: boolean } | undefined>(undefined);
  const load = (cursor?: string, invalidate = false): void => {
    // Progress publications may arrive faster than a full list snapshot. Keep
    // one original read and remember only the need for one later snapshot.
    if (pending.current) {
      if (!cursor) pending.current.refresh = true;
      if (invalidate) pending.current.discard = true;
      return;
    }
    if (!cursor) setNextCursor(undefined);
    setLoadingPage(true);
    const request = ++generation.current;
    const current = { request, refresh: false, discard: false };
    pending.current = current;
    setFailed(false);
    setRetainTasks(false);
    const stillCurrent = () => pending.current === current && generation.current === request;
    const fail = (error: unknown) => {
      if (!stillCurrent() || current.discard) return;
      const transient = error !== null && typeof error === "object" &&
        "code" in error && "retryable" in error && error.retryable === true &&
        (error.code === "conflict" || error.code === "unavailable");
      const retain = transient && tasksRef.current !== undefined;
      if (!retain) { tasksRef.current = undefined; setTasks(undefined); }
      setRetainTasks(retain); setFailed(true);
    };
    const startedAt = Date.now();
    void (async () => {
      let succeeded = false;
      try {
        // Refresh the pages the user opened so a parent on a later page stays in the tree.
        const pageLimit = cursor ? 1 : Math.max(1, loadedPageCount.current);
        const items = cursor ? [...tasksRef.current ?? []] : [];
        const previousItemCount = items.length;
        const seenCursors = new Set<string>();
        let next = cursor;
        let pagesRead = 0;
        do {
          if (next) seenCursors.add(next);
          const page = await api.list({
            ...(next ? { cursor: next } : {}),
            page_size: 100,
            project_id: group.kind === "project" ? group.project_id : null,
            schema_version: 1,
          });
          if (!stillCurrent() || current.discard) return;
          next = page.next_cursor;
          if (next && seenCursors.has(next)) throw new Error("task_session_cursor_cycle");
          items.push(...page.items);
          pagesRead += 1;
        } while (next && pagesRead < pageLimit);
        loadedPageCount.current = cursor ? loadedPageCount.current + pagesRead : pagesRead;
        tasksRef.current = items;
        setTasks(items);
        setNextCursor(next);
        onTaskSummaries?.(items.slice(previousItemCount), startedAt);
        succeeded = true;
      } catch (error) {
        fail(error);
      } finally {
        if (stillCurrent()) {
          pending.current = undefined;
          setLoadingPage(false);
          // Failed snapshots wait for explicit retry. Progress can queue one trailing read.
          if ((succeeded || current.discard) && current.refresh) load();
        }
      }
    })();
  };
  useEffect(() => {
    loadedPageCount.current = 0;
    tasksRef.current = undefined; setTasks(undefined); setFailed(false); setRetainTasks(false);
    return () => { generation.current += 1; pending.current = undefined; };
  }, [api, group.kind, group.kind === "project" ? group.project_id : "other"]);
  useEffect(() => {
    load();
  }, [api, group.kind, group.kind === "project" ? group.project_id : "other", historyRefreshKey]);
  useEffect(() => {
    if (!archiveChange || archiveChange === seenArchiveChange.current) return;
    seenArchiveChange.current = archiveChange;
    if (archiveChange.task.project_id !== (group.kind === "project" ? group.project_id : undefined)) return;
    if (archiveChange.succeeded) {
      const id = archiveChange.task.task_session_id;
      tasksRef.current = tasksRef.current?.filter(task => task.task_session_id !== id && task.parent_task_session_id !== id);
      setTasks(tasksRef.current);
    }
    // A pending page may predate the archive. Discard it and request a fresh snapshot.
    load(undefined, true);
  }, [archiveChange, group.kind, group.kind === "project" ? group.project_id : "other"]);

  const failure = () => (
    <div className="project-task-state" role="alert">
      <span>{t("workspace.project.tasksFailed")}</span>
      <button className="icon-button" onClick={() => load()} title={t("common.retry")} type="button">
        <RotateCcw aria-hidden="true" size={14} />
      </button>
    </div>
  );
  if (failed && !retainTasks) return failure();
  if (tasks === undefined) {
    return <div className="project-task-state" role="status">{t("workspace.project.tasksLoading")}</div>;
  }
  const selectedId = destination.kind === "task-session" ? destination.task_session_id : undefined;
  const rows = sidebarTaskRows(tasks, selectedId, selectedEpisodeVersionIds).sort((left, right) =>
    Math.max(Date.parse(right.task.created_at), Date.parse(right.task.updated_at)) -
      Math.max(Date.parse(left.task.created_at), Date.parse(left.task.updated_at)) || left.key.localeCompare(right.key));
  if (rows.length === 0 && !nextCursor) {
    return <>{failed ? failure() : null}<div className="project-task-state">{t("workspace.project.tasksEmpty")}</div></>;
  }

  const tasksById = new Map(rows.map(({ task }) => [task.task_session_id, task]));
  const childrenByParent = new Map<TaskSessionId, SidebarTaskRow[]>();
  const rootTasks: SidebarTaskRow[] = [];
  for (const row of rows) {
    const { task } = row;
    const parent = task.parent_task_session_id && tasksById.get(task.parent_task_session_id);
    // A parent may be outside the loaded page. Keep the child navigable until it loads.
    if (!parent || parent.parent_task_session_id || parent.project_id !== task.project_id) {
      rootTasks.push(row);
      continue;
    }
    const siblings = childrenByParent.get(parent.task_session_id);
    if (siblings) siblings.push(row);
    else childrenByParent.set(parent.task_session_id, [row]);
  }
  const orderedRoots = reordering.arrange(rootTasks.filter(({ task }) => !task.parent_task_session_id), row => row.key,
    group.kind === "project" ? { kind: "project-tasks", projectId: group.project_id } : { kind: "other-tasks" });
  // An orphan may be temporarily visible while its parent is on a later page.
  // Leave its slot intact and exclude it from the root siblings' manual order.
  let rootIndex = 0;
  const displayedRoots = rootTasks.map(row => row.task.parent_task_session_id ? row : orderedRoots.items[rootIndex++]!);

  const onDeleted = (id: TaskSessionId): void => {
    tasksRef.current = tasksRef.current?.flatMap(({ latest_episode, ...item }) => {
      if (item.task_session_id === id) return [];
      return [{ ...item, ...(latest_episode && latest_episode.task_session_id !== id ? { latest_episode } : {}) }];
    });
    setTasks(tasksRef.current);
    load(undefined, true);
    if (selectedId === id || selectedEpisodeVersionIds?.includes(id)) onNavigate({ kind: "new-task" });
  };

  return (
    <>
      {failed ? failure() : null}
      <ul className="project-task-list">
        {displayedRoots.map((row) => (
          <TaskSessionRow
            activityForTask={activityForTask}
            kindForTask={kindForTask}
            api={api}
            childTasks={childrenByParent.get(row.task.task_session_id)}
            key={row.task.task_session_id}
            onDeleted={onDeleted}
            onNavigate={onNavigate}
            onRenamed={() => load(undefined, true)}
            selectedId={selectedId}
            row={row}
            reorder={row.task.parent_task_session_id ? undefined : orderedRoots.binding(row.key)}
          />
        ))}
      </ul>
      {nextCursor ? <button type="button" className="secondary-button library-control" disabled={loadingPage} onClick={() => load(nextCursor)}>{t("workspace.task.loadMore")}</button> : null}
    </>
  );
}

function TaskSessionRow({
  activityForTask,
  kindForTask,
  api,
  childTasks,
  onDeleted,
  onNavigate,
  onRenamed,
  selectedId,
  row: { task, selected },
  reorder,
}: {
  readonly activityForTask: ProjectTreeProps["activityForTask"];
  readonly kindForTask: ProjectTreeProps["kindForTask"];
  readonly api: OnePixApi["taskSession"];
  readonly childTasks?: readonly SidebarTaskRow[] | undefined;
  readonly onDeleted: (taskSessionId: TaskSessionId) => void;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onRenamed: (taskSessionId: TaskSessionId, title: string, revision: number) => void;
  readonly selectedId: TaskSessionId | undefined;
  readonly row: SidebarTaskRow;
  readonly reorder: SidebarReorderBinding | undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const reordering = useContext(SidebarReorderingContext)!;
  const orderedChildren = childTasks && reordering.arrange(childTasks, row => row.key, { kind: "child-tasks", parentId: task.task_session_id });
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState(true);
  const childrenId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const active = ["planning", "running"].includes(task.phase);
  const episode = task.series_child?.kind === "episode";
  const kind = kindForTask?.(task) ?? task.kind;
  const kindLabel = t(`taskSession.kind.${kind}`);
  const activity = activityForTask?.(task);
  const archiving = useContext(SidebarArchiveContext);
  const archivePending = archiving?.pendingId === task.task_session_id;
  const activityLabel = activity ? t(taskActivityLabels[activity]) : undefined;
  const deleteLabel = t(episode ? "workspace.task.deleteEpisodeVersion" : "workspace.task.delete");
  const selectedChildId = childTasks?.some(child => child.selected) ? selectedId : undefined;
  useEffect(() => {
    if (selectedChildId) setExpanded(true);
  }, [selectedChildId]);
  const disclosureLabel = childTasks && t(expanded ? "workspace.project.collapse" : "workspace.project.expand", {
    name: task.display_title,
  });
  return (
    <li className="project-task-item" data-task-session-id={task.task_session_id}>
      <div
        aria-current={selected ? "page" : undefined}
        className={`project-task-row${childTasks ? " project-task-row--parent" : ""}`}
        {...reorder?.target}
      >
        {childTasks ? (
          <button
            aria-controls={expanded ? childrenId : undefined}
            aria-expanded={expanded}
            aria-label={disclosureLabel}
            className="icon-button project-expand-button"
            onClick={() => setExpanded(current => !current)}
            title={disclosureLabel}
            type="button"
          >
            {expanded
              ? <ChevronDown aria-hidden="true" size={15} />
              : <ChevronRight aria-hidden="true" size={15} />}
          </button>
        ) : null}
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
            aria-description={activityLabel ? `${kindLabel} · ${activityLabel}` : kindLabel}
            className="project-task-label"
            onClick={() => onNavigate({
              kind: "task-session",
              task_session_id: task.task_session_id,
            })}
            {...reorder?.handle}
            title={reorder ? t("workspace.project.reorder") : undefined}
            type="button"
          >
            <SidebarTaskIcon kind={kind} />
            <span className="project-row-label-text">{task.display_title}</span>
            {reorder ? <GripVertical aria-hidden="true" className="sidebar-reorder-grip" size={13} /> : null}
          </button>
        )}
        {renaming ? null : <SidebarTaskActivityIcon activity={activity} />}
        {renaming ? null : (
          <RowActionMenu
            actions={[
              ...(task.latest_run?.status === "completed" ? [{
                danger: false,
                icon: <FileVideo aria-hidden="true" size={15} />,
                label: t("workspace.task.viewResult"),
                run: () => onNavigate({
                  kind: "task",
                  task_id: task.latest_run!.task_id,
                  group: task.project_id === undefined
                    ? { kind: "other" }
                    : { kind: "project", project_id: task.project_id },
                }),
              }] : []),
              {
                danger: false,
                disabled: archivePending,
                icon: <Pencil aria-hidden="true" size={14} />,
                label: t("workspace.task.rename"),
                run: () => setRenaming(true),
              },
              ...(archiving && canArchiveTask(task, activity === "running") ? [{
                danger: false,
                disabled: archiving.pendingId !== undefined || busy,
                icon: <Archive aria-hidden="true" size={14} />,
                label: t("workspace.task.archive"),
                run: () => void archiving.archive(task, childTasks?.map(child => child.task.task_session_id) ?? []),
              }] : []),
              {
                danger: true,
                disabled: active || archivePending,
                icon: <Trash2 aria-hidden="true" size={14} />,
                label: deleteLabel,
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
          confirmLabel={deleteLabel}
          copy={t(episode ? "workspace.task.deleteEpisodeVersionCopy" : "workspace.task.deleteCopy")}
          onCancel={() => { setDeleting(false); menuTrigger.current?.focus(); }}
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
          title={episode ? deleteLabel : t("workspace.task.deleteTitle", { name: task.display_title })}
        />
      ) : null}
      {expanded && orderedChildren ? (
        <ul className="project-child-task-list" id={childrenId}>
          {orderedChildren.items.map(child => (
            <TaskSessionRow
              activityForTask={activityForTask}
              kindForTask={kindForTask}
              api={api}
              key={child.task.task_session_id}
              onDeleted={onDeleted}
              onNavigate={onNavigate}
              onRenamed={onRenamed}
              selectedId={selectedId}
              row={child}
              reorder={orderedChildren.binding(child.key)}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function taskSessionOperationId(): `task_session_operation_${string}` {
  return `task_session_operation_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`;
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
