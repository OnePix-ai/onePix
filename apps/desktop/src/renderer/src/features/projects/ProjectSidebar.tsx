import { WorkspaceNavigation } from "@onepix/dsh-integration/client";
import type {
  ProjectFolderSelectionV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import type { ProjectId, TaskSessionId } from "@onepix/domain";
import {
  Archive,
  FolderPlus,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type {
  WorkspaceDestination,
} from "../workspace/workspace-state.js";
import { CreateProjectDialog } from "./CreateProjectDialog.js";
import { ProjectTree, SidebarTaskActivityIcon, SidebarTaskIcon } from "./ProjectTree.js";
import { canArchiveTask, SidebarArchiveContext, useSidebarArchive } from "./sidebar-archive.js";
import { sidebarTaskRows, type SidebarTaskRow } from "./sidebar-task-rows.js";
import type { useSidebarTaskActivity } from "./useSidebarTaskActivity.js";

interface ProjectSidebarProps {
  readonly api: Pick<OnePixApi, "history" | "project" | "taskSession">;
  readonly destination: WorkspaceDestination;
  readonly historyRefreshRevision?: number;
  readonly newTaskDisabled: boolean;
  readonly selectedEpisodeVersionIds?: readonly TaskSessionId[];
  readonly selectedParentSessionId?: TaskSessionId | undefined;
  readonly taskActivity?: ReturnType<typeof useSidebarTaskActivity>;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onNewTask: () => void;
  readonly onNewTaskForProject: (projectId: ProjectId) => void;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly onProjectRemoved: (projectId: ProjectId) => void;
  readonly onProjectsChanged: (
    projects: readonly RendererProjectSummaryV1[],
  ) => void;
}

export function ProjectSidebar({
  api,
  destination,
  historyRefreshRevision = 0,
  newTaskDisabled,
  selectedEpisodeVersionIds,
  selectedParentSessionId,
  taskActivity,
  onNavigate,
  onCreateSimilar,
  onNewTask,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectsChanged,
}: ProjectSidebarProps): React.JSX.Element {
  const { t } = useI18n();
  const archiving = useSidebarArchive(api.taskSession, destination, selectedParentSessionId, onNavigate);
  const { activityForTask, kindForTask, observeSummaries, refreshRevision = 0 } = taskActivity ?? {};
  const [projects, setProjects] = useState<readonly RendererProjectSummaryV1[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [selection, setSelection] = useState<ProjectFolderSelectionV1>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectionExpired, setSelectionExpired] = useState(false);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] =
    useState<readonly TaskSessionSummaryViewV1[]>();
  const [searchFailed, setSearchFailed] = useState(false);
  const [searchNext, setSearchNext] = useState<string>();
  const [searchPageBusy, setSearchPageBusy] = useState(false);
  const [sidebarHistoryRevision, setSidebarHistoryRevision] = useState(0);
  const listGeneration = useRef(0);
  const pickGeneration = useRef(0);
  const projectsRef = useRef<readonly RendererProjectSummaryV1[] | undefined>(
    undefined,
  );
  const searchGeneration = useRef(0);

  useEffect(() => {
    const query = search.trim();
    const generation = ++searchGeneration.current;
    setSearchFailed(false);
    setSearchNext(undefined);
    setSearchPageBusy(false);
    setSearchResults(undefined);
    if (query.length === 0) {
      setSearchResults(undefined);
      return;
    }
    const timer = setTimeout(() => {
      const startedAt = Date.now();
      void api.taskSession.list({
        page_size: 100,
        schema_version: 1,
        search: query,
      }).then(
        (page) => {
          if (searchGeneration.current === generation) {
            observeSummaries?.(page.items, startedAt);
            setSearchResults(page.items);
            setSearchNext(page.next_cursor);
          }
        },
        () => {
          if (searchGeneration.current === generation) setSearchFailed(true);
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      if (searchGeneration.current === generation) searchGeneration.current += 1;
    };
  }, [api.taskSession, archiving.change, historyRefreshRevision, observeSummaries, search, sidebarHistoryRevision]);

  const loadMoreSearch = async (): Promise<void> => {
    if (!searchNext || searchPageBusy) return;
    const cursor = searchNext;
    const generation = ++searchGeneration.current;
    setSearchPageBusy(true);
    setSearchFailed(false);
    try {
      const startedAt = Date.now();
      const page = await api.taskSession.list({ schema_version: 1, page_size: 100, search: search.trim(), cursor });
      if (searchGeneration.current !== generation) return;
      if (page.next_cursor === cursor) throw new Error("task_session_cursor_cycle");
      observeSummaries?.(page.items, startedAt);
      setSearchResults(current => [...current ?? [], ...page.items]);
      setSearchNext(page.next_cursor);
    } catch { if (searchGeneration.current === generation) setSearchFailed(true); }
    finally { if (searchGeneration.current === generation) setSearchPageBusy(false); }
  };

  const commitProjects = useCallback((next: readonly RendererProjectSummaryV1[]) => {
    const ordered = Object.freeze([...next]);
    projectsRef.current = ordered;
    setProjects(ordered);
    onProjectsChanged(ordered);
  }, [onProjectsChanged]);

  const loadProjects = useCallback(() => {
    const generation = ++listGeneration.current;
    setLoadFailed(false);
    void api.project.list().then(
      (next) => {
        if (generation === listGeneration.current) commitProjects(next);
      },
      () => {
        if (
          generation === listGeneration.current &&
          projectsRef.current === undefined
        ) {
          setLoadFailed(true);
        }
      },
    );
  }, [api.project, commitProjects]);

  useEffect(() => {
    loadProjects();
    return () => {
      listGeneration.current += 1;
      pickGeneration.current += 1;
    };
  }, [loadProjects]);

  const refreshProjectsAndTasks = (): void => {
    loadProjects();
    setSidebarHistoryRevision((revision) => revision + 1);
  };

  const pickFolder = async (): Promise<void> => {
    if (picking) return;
    const generation = ++pickGeneration.current;
    setPicking(true);
    setSelectionExpired(false);
    setCreateOpen(true);
    setSelection(undefined);
    try {
      const selected = await api.project.pickFolder();
      if (generation !== pickGeneration.current) return;
      if (selected === undefined) {
        setCreateOpen(false);
        return;
      }
      setSelection(selected);
    } catch {
      if (generation === pickGeneration.current) {
        setSelectionExpired(true);
      }
    } finally {
      if (generation === pickGeneration.current) setPicking(false);
    }
  };

  const closeCreate = (): void => {
    pickGeneration.current += 1;
    setCreateOpen(false);
    setSelection(undefined);
    setSelectionExpired(false);
    setPicking(false);
  };

  const updateProject = (
    expectedRevision: number,
    nextProject: RendererProjectSummaryV1,
  ): void => {
    const current = projectsRef.current;
    if (current === undefined) return;
    const matching = current.find(({ project_id }) =>
      project_id === nextProject.project_id
    );
    if (matching?.revision !== expectedRevision) return;
    const next = current.map((project) =>
      project.project_id === nextProject.project_id &&
        project.revision === expectedRevision
        ? nextProject
        : project
    );
    listGeneration.current += 1;
    commitProjects(next);
  };

  const removeProject = (projectId: ProjectId): void => {
    const current = projectsRef.current;
    if (current !== undefined) {
      listGeneration.current += 1;
      commitProjects(current.filter(({ project_id }) => project_id !== projectId));
    }
    setSidebarHistoryRevision((revision) => revision + 1);
    onProjectRemoved(projectId);
  };
  const searchRows = sidebarTaskRows(
    searchResults ?? [],
    destination.kind === "task-session" ? destination.task_session_id : undefined,
    selectedEpisodeVersionIds,
  );
  const searchGroups = groupTaskSearchResults(
    searchRows,
    projects ?? [],
    t("workspace.project.other"),
  );

  return (
    <section className="project-sidebar" data-testid="project-sidebar">
      <WorkspaceNavigation
        newLabel={t("workspace.newTask")} disabled={newTaskDisabled} onNew={onNewTask}
        searchLabel={t("workspace.task.search")} search={search} onSearch={setSearch}
      >
      <div className="project-section-heading">
        <span>{t("workspace.projects")}</span>
        <div className="project-section-actions">
          <button
            aria-label={t("workspace.project.refresh")}
            className="icon-button"
            onClick={refreshProjectsAndTasks}
            title={t("workspace.project.refresh")}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={16} />
          </button>
          <button
            aria-label={t("workspace.project.create")}
            className="icon-button"
            disabled={picking}
            onClick={() => void pickFolder()}
            title={t("workspace.project.create")}
            type="button"
          >
            <FolderPlus aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
      <div
        className="project-scroll-region"
        data-testid="project-scroll-region"
      >
        {archiving.notice && (
          <div className="sidebar-archive-notice" role={archiving.notice === "success" ? "status" : "alert"}>
            {t(archiving.notice === "success" ? "workspace.task.archived" : "workspace.task.archiveFailed")}
          </div>
        )}
        {search.trim().length === 0 ? null : (
          <div className="task-search-results" role="region" aria-label={t("workspace.task.searchResults")}>
            {searchFailed ? (
              <p role="alert">{t("workspace.project.tasksFailed")}</p>
            ) : searchResults === undefined ? (
              <p role="status">{t("workspace.project.tasksLoading")}</p>
            ) : searchRows.length === 0 && !searchNext ? (
              <p>{t("workspace.task.searchEmpty")}</p>
            ) : (
              searchGroups.map((group) => (
                <section className="task-search-group" key={group.key}>
                  <h3>{group.label}</h3>
                  <ul>
                    {group.tasks.map(({ key, selected, task }) => {
                      const kind = kindForTask?.(task) ?? task.kind;
                      const activity = activityForTask?.(task);
                      return (
                        <li className="project-task-row" key={key}>
                          <button
                            aria-current={selected ? "page" : undefined}
                            aria-description={t(`taskSession.kind.${kind}`)}
                            aria-label={task.display_title}
                            className="task-search-task"
                            onClick={() => onNavigate({
                              kind: "task-session",
                              task_session_id: task.task_session_id,
                            })}
                            type="button"
                          >
                            <SidebarTaskIcon kind={kind} />
                            <span className="task-search-task__title">{task.display_title}</span>
                            <SidebarTaskActivityIcon activity={activity} />
                          </button>
                          {canArchiveTask(task, activity === "running") && (
                            <button
                              aria-label={t("workspace.task.archiveNamed", { name: task.display_title })}
                              className="icon-button"
                              disabled={archiving.pendingId !== undefined}
                              onClick={() => void archiving.archive(task, searchRows
                                .filter(row => row.task.parent_task_session_id === task.task_session_id)
                                .map(row => row.task.task_session_id))}
                              title={t("workspace.task.archive")}
                              type="button"
                            >
                              <Archive aria-hidden="true" size={15} />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            )}
            {searchNext ? <button type="button" disabled={searchPageBusy} onClick={() => void loadMoreSearch()}>{t("workspace.task.loadMore")}</button> : null}
          </div>
        )}
        <div hidden={search.trim().length > 0}>
        {loadFailed ? (
          <div className="project-list-state" role="alert">
            <span>{t("workspace.project.loadFailed")}</span>
            <button
              className="secondary-button"
              onClick={loadProjects}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={15} />
              {t("workspace.project.retry")}
            </button>
          </div>
        ) : projects === undefined ? (
          <div className="project-list-state" role="status">
            {t("workspace.project.loading")}
          </div>
        ) : null}
        {projects?.length === 0 ? (
          <p className="project-empty-copy">{t("workspace.project.empty")}</p>
        ) : null}
        <SidebarArchiveContext.Provider value={archiving}>
          <ProjectTree
            activityForTask={activityForTask}
            kindForTask={kindForTask}
            api={api}
            destination={destination}
            historyRefreshKey={`${historyRefreshRevision}:${sidebarHistoryRevision}:${refreshRevision}`}
            newTaskDisabled={newTaskDisabled}
            onNavigate={onNavigate}
            {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
            onNewTaskForProject={onNewTaskForProject}
            onProjectRemoved={removeProject}
            onTaskSummaries={observeSummaries}
            onProjectUpdated={updateProject}
            projects={projects ?? []}
            {...(selectedEpisodeVersionIds ? { selectedEpisodeVersionIds } : {})}
          />
        </SidebarArchiveContext.Provider>
        </div>
      </div>
      </WorkspaceNavigation>
      {createOpen ? (
        <CreateProjectDialog
          api={api.project}
          expired={selectionExpired}
          onCancel={closeCreate}
          onCreated={(created) => {
            listGeneration.current += 1;
            commitProjects([created, ...(projectsRef.current ?? []).filter(project => project.project_id !== created.project_id)]);
            closeCreate();
            onNewTaskForProject(created.project_id);
            loadProjects();
          }}
          onPickAgain={() => void pickFolder()}
          selection={selection}
        />
      ) : null}
    </section>
  );
}

function groupTaskSearchResults(
  tasks: readonly SidebarTaskRow[],
  projects: readonly RendererProjectSummaryV1[],
  otherLabel: string,
): readonly {
  readonly key: string;
  readonly label: string;
  readonly tasks: readonly SidebarTaskRow[];
}[] {
  const byProject = new Map<string, SidebarTaskRow[]>();
  const knownProjectIds = new Set(projects.map(({ project_id }) => project_id));
  const other: SidebarTaskRow[] = [];
  for (const row of tasks) {
    const { task } = row;
    if (task.project_id === undefined || !knownProjectIds.has(task.project_id)) {
      other.push(row);
      continue;
    }
    const grouped = byProject.get(task.project_id) ?? [];
    grouped.push(row);
    byProject.set(task.project_id, grouped);
  }
  return Object.freeze([
    ...projects.flatMap((project) => {
      const grouped = byProject.get(project.project_id);
      return grouped === undefined ? [] : [{
        key: project.project_id,
        label: project.display_name,
        tasks: Object.freeze(grouped),
      }];
    }),
    ...(other.length === 0 ? [] : [{
      key: "other",
      label: otherLabel,
      tasks: Object.freeze(other),
    }]),
  ]);
}
