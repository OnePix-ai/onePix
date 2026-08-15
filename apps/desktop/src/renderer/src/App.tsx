import type {
  HistoryDetailV1,
  HistoryProjectGroupV1,
  RendererProjectSummaryV1,
  TemplateSummary,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { HistoryPreviewPanel } from "./features/history/HistoryPreviewPanel.js";
import {
  HistoryWorkbench,
  type HistoryDetailState,
} from "./features/history/HistoryWorkbench.js";
import { ProjectSidebar } from "./features/projects/ProjectSidebar.js";
import { KnowledgeWorkbench } from "./features/libraries/KnowledgeWorkbench.js";
import { MemoryWorkbench } from "./features/libraries/MemoryWorkbench.js";
import { SkillWorkbench } from "./features/libraries/SkillWorkbench.js";
import { SettingsPanel } from "./features/settings/SettingsPanel.js";
import { SystemStatus, type HealthState } from "./features/system/SystemStatus.js";
import { NewTaskWorkspace } from "./features/tasks/NewTaskWorkspace.js";
import { TaskResourceStatus } from "./features/tasks/TaskResourceStatus.js";
import type { TaskFileReferenceTarget } from "./features/tasks/task-file-reference.js";
import {
  TemplateContextPreview,
  TemplatePreview,
  type TemplateContextProjection,
} from "./features/templates/TemplatePreview.js";
import { WorkspaceContextPanel } from "./features/workspace/WorkspaceContextPanel.js";
import { WorkspaceShell } from "./features/workspace/WorkspaceShell.js";
import {
  initialWorkspaceState,
  reduceWorkspaceState,
  type WorkspaceDestination,
} from "./features/workspace/workspace-state.js";
import {
  templateEntryRequest,
  type TemplateEntryRequest,
} from "./features/templates/template-entry.js";
import { LocaleProvider, useI18n } from "./localization/LocaleProvider.js";

const workspacePanelWidthsStorageKey = "onepix.workspace.panel-widths.v1";

function restoredPanelWidths(): { readonly context?: number; readonly sidebar?: number } {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(
      workspacePanelWidthsStorageKey,
    ) ?? "null");
    if (value === null || typeof value !== "object") return {};
    const candidate = value as Record<string, unknown>;
    return {
      ...(typeof candidate.context === "number" ? { context: candidate.context } : {}),
      ...(typeof candidate.sidebar === "number" ? { sidebar: candidate.sidebar } : {}),
    };
  } catch {
    return {};
  }
}

function Workbench(): React.JSX.Element {
  const api = window.onePix;
  const { t } = useI18n();
  const [health, setHealth] = useState<HealthState>("loading");
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [workspace, dispatchWorkspace] = useReducer(
    reduceWorkspaceState,
    { panelWidths: restoredPanelWidths(), viewportWidth: window.innerWidth },
    initialWorkspaceState,
  );
  const [templateEntry, setTemplateEntry] = useState<TemplateEntryRequest>();
  const [projects, setProjects] = useState<readonly RendererProjectSummaryV1[]>([]);
  const [fileReferenceTarget, setFileReferenceTarget] =
    useState<TaskFileReferenceTarget>();
  const [historyDetail, setHistoryDetail] = useState<HistoryDetailV1>();
  const [historyDetailState, setHistoryDetailState] = useState<{
    readonly state: HistoryDetailState;
    readonly taskId: HistoryDetailV1["summary"]["task_id"] | undefined;
  }>({ state: "empty", taskId: undefined });
  const [historyRefreshRevision, setHistoryRefreshRevision] = useState(0);
  const [libraryDetail, setLibraryDetail] = useState<React.ReactNode>();
  const [templateContext, setTemplateContext] =
    useState<TemplateContextProjection>();
  const [workflowActive, setWorkflowActive] = useState(false);
  const [workflowCatalogRevision, setWorkflowCatalogRevision] = useState(0);
  const healthGeneration = useRef(0);
  const mounted = useRef(false);
  const templateEntryCounter = useRef(0);
  const workflowWasActive = useRef(false);
  const selectedTaskSubscriptionGeneration = useRef(0);

  const refreshHealth = useCallback(async () => {
    const generation = ++healthGeneration.current;
    if (mounted.current) {
      setHealth("loading");
    }
    try {
      await api.health.get();
      if (mounted.current && generation === healthGeneration.current) {
        setHealth("ready");
      }
    } catch {
      if (mounted.current && generation === healthGeneration.current) {
        setHealth("failed");
      }
    }
  }, [api]);

  useEffect(() => {
    mounted.current = true;
    void refreshHealth();
    return () => {
      mounted.current = false;
      healthGeneration.current += 1;
    };
  }, [refreshHealth]);

  useEffect(() => {
    const updateLayout = (): void => {
      const width = window.innerWidth;
      setViewportWidth(width);
      dispatchWorkspace({
        type: "panels.viewport-resized",
        viewport_width: width,
      });
    };
    window.addEventListener("resize", updateLayout);
    return () => window.removeEventListener("resize", updateLayout);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        workspacePanelWidthsStorageKey,
        JSON.stringify(workspace.panelWidths),
      );
    } catch {
      // A blocked browser storage area only loses this cosmetic preference.
    }
  }, [workspace.panelWidths]);

  const workflowCatalogChanged = useCallback(() => {
    setWorkflowCatalogRevision((revision) => revision + 1);
  }, []);

  const useTemplate = useCallback((template: TemplateSummary) => {
    if (workflowActive) return;
    const requestId = ++templateEntryCounter.current;
    setTemplateEntry(templateEntryRequest(template, requestId));
    dispatchWorkspace({ destination: { kind: "new-task" }, type: "destination.navigate" });
    window.location.hash = "tasks";
  }, [workflowActive]);

  const navigate = useCallback((destination: WorkspaceDestination) => {
    if (workflowActive && destination.kind !== "new-task") return;
    dispatchWorkspace({ destination, type: "destination.navigate" });
    switch (destination.kind) {
      case "new-task":
        window.location.hash = "tasks";
        break;
      case "configuration":
        if (destination.section === "settings") window.location.hash = "settings";
        break;
      case "other":
      case "project":
      case "task":
        window.location.hash = "history";
        break;
      case "templates":
        window.location.hash = "templates";
        break;
    }
  }, [workflowActive]);

  const resetNewTask = useCallback(() => {
    dispatchWorkspace({ type: "new-task.reset" });
    window.location.hash = "tasks";
  }, []);

  const workflowActiveChanged = useCallback((active: boolean) => {
    setWorkflowActive(active);
    if (workflowWasActive.current && !active) {
      setHistoryRefreshRevision((revision) => revision + 1);
    }
    workflowWasActive.current = active;
  }, []);

  const navigation = (
    <ProjectSidebar
      api={api}
      destination={workspace.destination}
      historyRefreshRevision={historyRefreshRevision}
      newTaskDisabled={workflowActive}
      onNavigate={navigate}
      onNewTask={resetNewTask}
      onProjectRemoved={(projectId) => dispatchWorkspace({
        project_id: projectId,
        type: "project.removed",
      })}
      onProjectsChanged={setProjects}
    />
  );
  const historyGroup = useMemo<HistoryProjectGroupV1>(() => {
    const destination = workspace.destination;
    if (destination.kind === "project") {
      return { kind: "project", project_id: destination.project_id };
    }
    if (destination.kind === "task") return destination.group;
    return { kind: "other" };
  }, [workspace.destination]);
  const selectedTaskId = workspace.destination.kind === "task"
    ? workspace.destination.task_id
    : undefined;
  const selectedHistoryDetail = selectedTaskId !== undefined &&
      historyDetail?.summary.task_id === selectedTaskId
    ? historyDetail
    : undefined;
  const onHistoryDetailStateChange = useCallback((
    taskId: HistoryDetailV1["summary"]["task_id"] | undefined,
    state: HistoryDetailState,
  ) => setHistoryDetailState({ state, taskId }), []);
  useEffect(() => {
    const generation = ++selectedTaskSubscriptionGeneration.current;
    if (selectedTaskId === undefined) return;
    let dispose = (): void => undefined;
    try {
      dispose = api.task.subscribe(selectedTaskId, () => {
        if (
          mounted.current &&
          generation === selectedTaskSubscriptionGeneration.current
        ) {
          setHistoryRefreshRevision((revision) => revision + 1);
        }
      });
    } catch {
      return;
    }
    return () => {
      if (generation === selectedTaskSubscriptionGeneration.current) {
        selectedTaskSubscriptionGeneration.current += 1;
      }
      dispose();
    };
  }, [api.task, selectedTaskId]);
  const onHistoryTaskSelected = useCallback((taskId: typeof selectedTaskId) => {
    if (taskId === undefined) {
      navigate(historyGroup.kind === "other"
        ? { kind: "other" }
        : { kind: "project", project_id: historyGroup.project_id });
      return;
    }
    navigate({ group: historyGroup, kind: "task", task_id: taskId });
  }, [historyGroup, navigate]);

  const fileProjectId = workspace.destination.kind === "project"
    ? workspace.destination.project_id
    : workspace.destination.kind === "new-task"
    ? workspace.newTask.project_id
    : undefined;
  const fileProject = fileProjectId === undefined
    ? undefined
    : projects.find(({ project_id }) => project_id === fileProjectId);
  const fileScope: WorkspaceFileScopeV1 = fileProject === undefined
    ? { kind: "global" }
    : { kind: "project", project_id: fileProject.project_id };
  const taskProject = historyGroup.kind === "project"
    ? projects.find(({ project_id }) => project_id === historyGroup.project_id)
    : undefined;

  const newTaskSurface = (
    <NewTaskWorkspace
      api={api}
      onActiveChange={workflowActiveChanged}
      onFileReferenceTargetChange={setFileReferenceTarget}
      onOpenTemplates={() => navigate({ kind: "templates" })}
      onOutputSelected={(outputPolicy) => dispatchWorkspace({
        output_policy: outputPolicy,
        type: "new-task.output-selected",
      })}
      onProjectCleared={() => dispatchWorkspace({ type: "new-task.project-cleared" })}
      onProjectSelected={(projectId) => dispatchWorkspace({
        project_id: projectId,
        type: "new-task.project-selected",
      })}
      onTitleChanged={(title) => dispatchWorkspace({
        display_title: title,
        type: "new-task.title-changed",
      })}
      onWorkspaceLocked={() => dispatchWorkspace({ type: "draft.locked" })}
      projects={projects}
      selection={workspace.newTask}
      {...(templateEntry === undefined ? {} : { templateEntry })}
      utilityReady={health === "ready"}
      workflowCatalogRevision={workflowCatalogRevision}
    />
  );
  const historySurface = (
    <div className="history-route">
      {selectedTaskId === undefined ? null : (
        <TaskResourceStatus
          api={api.history}
          projectName={taskProject?.display_name}
          refreshKey={`${historyRefreshRevision}:${selectedHistoryDetail?.summary.updated_at ?? "loading"}`}
          taskId={selectedTaskId}
          taskTitle={selectedHistoryDetail?.summary.title ?? selectedTaskId}
        />
      )}
      <HistoryWorkbench
        api={api.history}
        group={historyGroup}
        onDetailChange={setHistoryDetail}
        onDetailStateChange={onHistoryDetailStateChange}
        onTaskSelected={onHistoryTaskSelected}
        refreshKey={historyRefreshRevision}
        selectedTaskId={selectedTaskId}
        utilityReady={health === "ready"}
      />
    </div>
  );
  const currentSurface = workspace.destination.kind === "new-task"
    ? newTaskSurface
    : workspace.destination.kind === "templates"
    ? (
      <TemplatePreview
        active={workflowActive}
        api={api}
        onContextChange={setTemplateContext}
        onUseTemplate={useTemplate}
        showPreview={false}
        utilityReady={health === "ready"}
      />
    )
    : workspace.destination.kind === "project" ||
        workspace.destination.kind === "other" ||
        workspace.destination.kind === "task"
    ? historySurface
    : workspace.destination.section === "settings"
    ? (
      <SettingsPanel
        api={api}
        onWorkflowCatalogChanged={workflowCatalogChanged}
      />
    )
    : workspace.destination.section === "memory"
    ? (
      <MemoryWorkbench
        api={api.library}
        onDetailChange={setLibraryDetail}
        projects={projects}
        utilityReady={health === "ready"}
      />
    )
    : workspace.destination.section === "knowledge"
    ? (
      <KnowledgeWorkbench
        api={api.library}
        onDetailChange={setLibraryDetail}
        projects={projects}
        utilityReady={health === "ready"}
      />
    )
    : (
      <SkillWorkbench
        api={api.library}
        onDetailChange={setLibraryDetail}
        projects={projects}
        utilityReady={health === "ready"}
      />
    );
  const currentSurfaces = (
    <>
      {workspace.viewport === "wide" || selectedTaskId !== undefined ? null : (
        <SystemStatus onRetry={() => void refreshHealth()} state={health} />
      )}
      {currentSurface}
    </>
  );
  const fileContext = (
    <WorkspaceContextPanel
      api={api.project}
      available={fileProject === undefined || fileProject.availability === "available"}
      onCollapse={() => dispatchWorkspace({
        panel: "context",
        type: "panels.resize",
        value: 220,
        viewport_width: viewportWidth,
      })}
      {...(workspace.destination.kind === "new-task" && fileReferenceTarget !== undefined
        ? { referenceTarget: fileReferenceTarget }
        : {})}
      scope={fileScope}
      scopeRevision={fileProject?.revision}
    />
  );
  const currentContext = workspace.destination.kind === "task"
    ? (
      <HistoryPreviewPanel
        detail={selectedHistoryDetail}
        onMediaFailure={() => setHistoryRefreshRevision((revision) => revision + 1)}
        state={historyDetailState.taskId === selectedTaskId
          ? historyDetailState.state
          : "loading"}
      />
    )
    : workspace.destination.kind === "templates" && templateContext !== undefined
    ? <TemplateContextPreview projection={templateContext} />
    : workspace.destination.kind === "configuration" &&
        workspace.destination.section === "settings"
    ? <SystemStatus onRetry={() => void refreshHealth()} state={health} />
    : workspace.destination.kind === "configuration"
    ? (
      <WorkspaceContextPanel
        detail={libraryDetail ?? <p className="library-detail-state">{t("library.detail.empty")}</p>}
        onCollapse={() => dispatchWorkspace({
          panel: "context",
          type: "panels.resize",
          value: 220,
          viewport_width: viewportWidth,
        })}
        title={configurationLabel(workspace.destination.section, t)}
        variant="library"
      />
    )
    : fileContext;
  const location = workspaceLocation(workspace.destination, projects, historyDetail, t);
  const contextLabel = workspace.destination.kind === "configuration" &&
      workspace.destination.section !== "settings"
    ? configurationLabel(workspace.destination.section, t)
    : fileProject === undefined
    ? t("workspace.files.globalTitle")
    : t("workspace.files.projectTitle");

  return (
    <WorkspaceShell
      appLabel={t("app.label")}
      context={currentContext}
      contextLabel={contextLabel}
      drawer={workspace.drawer}
      location={location}
      main={currentSurfaces}
      onDrawerClose={() => dispatchWorkspace({ type: "drawer.close" })}
      onOpenFiles={() => dispatchWorkspace({ drawer: "files", type: "drawer.open" })}
      onOpenProjects={() => dispatchWorkspace({ drawer: "projects", type: "drawer.open" })}
      onPanelReset={() => dispatchWorkspace({
        type: "panels.reset",
        viewport_width: viewportWidth,
      })}
      onPanelResize={(panel, value) => dispatchWorkspace({
        panel,
        type: "panels.resize",
        value,
        viewport_width: viewportWidth,
      })}
      onRetryUtility={() => void refreshHealth()}
      panelWidths={workspace.panelWidths}
      sidebar={navigation}
      utilityState={health}
      viewport={workspace.viewport}
      viewportWidth={viewportWidth}
    />
  );
}

function workspaceLocation(
  destination: WorkspaceDestination,
  projects: readonly RendererProjectSummaryV1[],
  detail: HistoryDetailV1 | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (destination.kind) {
    case "new-task":
      return t("workspace.newTask");
    case "project":
      return projects.find(({ project_id }) => project_id === destination.project_id)
        ?.display_name ?? t("workspace.project.other");
    case "other":
      return t("workspace.project.other");
    case "task":
      return detail?.summary.task_id === destination.task_id
        ? detail.summary.title
        : t("history.heading");
    case "templates":
      return t("templates.heading");
    case "configuration":
      return configurationLabel(destination.section, t);
  }
}

function configurationLabel(
  section: "knowledge" | "memory" | "settings" | "skills",
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (section) {
    case "knowledge":
      return t("workspace.configuration.knowledge");
    case "memory":
      return t("workspace.configuration.memory");
    case "settings":
      return t("workspace.configuration.settings");
    case "skills":
      return t("workspace.configuration.skills");
  }
}

export default function App(): React.JSX.Element {
  const api = window.onePix;
  return (
    <LocaleProvider settings={api.settings}>
      <Workbench />
    </LocaleProvider>
  );
}
