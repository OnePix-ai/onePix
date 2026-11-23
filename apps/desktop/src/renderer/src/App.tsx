import type { DraftMessageImage } from "./features/tasks/MessageImages.js";
import { observeWorkspaceViewport } from "./features/workspace/observe-workspace-viewport.js";
import type { ManagedReference, TaskId, TaskSessionId } from "@onepix/domain";
import type {
  HistoryDetailV1,
  HistoryProjectGroupV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionDetailViewV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { TemplateEntryRequest } from "./features/templates/template-entry.js";

import type { OnePixApi } from "../../preload/api.js";

import { HistoryPreviewPanel } from "./features/history/HistoryPreviewPanel.js";
import {
  HistoryWorkbench,
  type HistoryDetailState,
} from "./features/history/HistoryWorkbench.js";
import { ProjectSidebar } from "./features/projects/ProjectSidebar.js";
import { useSidebarTaskActivity } from "./features/projects/useSidebarTaskActivity.js";
import {MaterialWorkbench} from "./features/libraries/MaterialWorkbench.js";
import { KnowledgeWorkbench } from "./features/libraries/KnowledgeWorkbench.js";
import { SkillWorkbench } from "./features/libraries/SkillWorkbench.js";
import { ProjectInformation } from
  "./features/settings/ProjectInformation.js";
import { SettingsPanel } from "./features/settings/SettingsPanel.js";
import { UpdateReminder } from "./features/settings/UpdateStatus.js";
import { useUpdateStatus } from "./features/settings/useUpdateStatus.js";
import { SystemStatus, type HealthState } from "./features/system/SystemStatus.js";
import { NewTaskWorkspace } from "./features/tasks/NewTaskWorkspace.js";
import { TaskSessionRoute } from "./features/tasks/TaskSessionRoute.js";
import { TaskResourceStatus } from "./features/tasks/TaskResourceStatus.js";
import type { TaskFileReferenceTarget } from "./features/tasks/task-file-reference.js";
import { WorkspaceContextPanel } from "./features/workspace/WorkspaceContextPanel.js";
import { WorkspaceShell } from "./features/workspace/WorkspaceShell.js";
import { WorkspaceTaskContextPanel } from
  "./features/workspace/WorkspaceTaskContextPanel.js";
import {
  clampWorkspacePanelWidths,
  initialWorkspaceState,
  reduceWorkspaceState,
  WORKSPACE_PANEL_DEFAULTS,
  workspacePanelWidthsFromSettings,
  type WorkspaceDestination,
  type WorkspacePanel,
} from "./features/workspace/workspace-state.js";
import { LocaleProvider, useI18n } from "./localization/LocaleProvider.js";
import { SettingsProvider, useSettings } from "./settings/SettingsProvider.js";
import { ThemeProvider } from "./theme/ThemeProvider.js";

function Workbench(): React.JSX.Element {
  const api = window.onePix;
  const taskSessionApi = (api as Partial<OnePixApi>).taskSession;
  const durableTasksAvailable =
    typeof taskSessionApi?.approve === "function" &&
    typeof taskSessionApi.cancel === "function" &&
    typeof taskSessionApi?.createAgent === "function" &&
    typeof taskSessionApi.createManual === "function" &&
    typeof taskSessionApi.delete === "function" &&
    typeof taskSessionApi.generate === "function" &&
    typeof taskSessionApi.get === "function" &&
    typeof taskSessionApi.list === "function" &&
    typeof taskSessionApi.reject === "function" &&
    typeof taskSessionApi.send === "function" &&
    typeof taskSessionApi.subscribe === "function" &&
    typeof taskSessionApi.update === "function";
  const { t } = useI18n();
  const settings = useSettings();
  const updates = useUpdateStatus(api.updates);
  const [health, setHealth] = useState<HealthState>("loading");
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [workspace, dispatchWorkspace] = useReducer(
    reduceWorkspaceState,
    { viewportWidth: window.innerWidth },
    initialWorkspaceState,
  );
  const [resourceEntry, setResourceEntry] = useState<ManagedReference>();
  const [styleEntry, setStyleEntry] = useState<import("@onepix/domain").StyleRevisionRef>();
  const [templateEntry, setTemplateEntry] = useState<TemplateEntryRequest>();
  const [creationPreset, setCreationPreset] = useState<TaskCreationPresetV1>();
  const [editingManualSession, setEditingManualSession] =
    useState<TaskSessionDetailViewV1>();
  const [editingCreationSurface, setEditingCreationSurface] = useState<"agent" | "direct">("direct");
  const [projects, setProjects] = useState<readonly RendererProjectSummaryV1[]>([]);
  const [fileReferenceTarget, setFileReferenceTarget] =
    useState<TaskFileReferenceTarget>();
  const [outputReveal, setOutputReveal] = useState<{
    readonly path: string;
    readonly requestId: number;
    readonly scope: WorkspaceFileScopeV1;
    readonly taskSessionId: TaskSessionId;
  }>();
  const outputRevealSequence = useRef(0);
  const [historyDetail, setHistoryDetail] = useState<HistoryDetailV1>();
  const [historyDetailState, setHistoryDetailState] = useState<{
    readonly state: HistoryDetailState;
    readonly taskId: HistoryDetailV1["summary"]["task_id"] | undefined;
  }>({ state: "empty", taskId: undefined });
  const [runVideoFeedback,setRunVideoFeedback]=useState<{sessionId:TaskSessionId;image:DraftMessageImage}>();
  const [historyRefreshRevision, setHistoryRefreshRevision] = useState(0);
  const [libraryDetail, setLibraryDetail] = useState<React.ReactNode>();
  const [renderStyleDetail, setRenderStyleDetail] = useState<React.ReactNode>();
  const [taskSessionDetailState, setTaskSessionDetailState] = useState<{
    readonly detail: TaskSessionDetailViewV1 | undefined;
    readonly taskSessionId: TaskSessionDetailViewV1["task_session_id"];
  }>();
  const [workflowActive, setWorkflowActive] = useState(false);
  const [workflowCatalogRevision, setWorkflowCatalogRevision] = useState(0);
  const healthGeneration = useRef(0);
  const mounted = useRef(false);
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
    return observeWorkspaceViewport((width) => {
      setViewportWidth(width);
      dispatchWorkspace({
        type: "panels.viewport-resized",
        viewport_width: width,
      });
    });
  }, []);

  useEffect(() => {
    if (settings.state !== "ready") return;
    dispatchWorkspace({
      type: "panels.preferences-restored",
      values: workspacePanelWidthsFromSettings(settings.snapshot),
      viewport_width: viewportWidth,
    });
  }, [
    settings.snapshot.workspace_context_width,
    settings.snapshot.workspace_sidebar_width,
    settings.state,
    viewportWidth,
  ]);

  const persistPanelResize = useCallback((
    panel: WorkspacePanel,
    value: number,
  ): void => {
    const next = clampWorkspacePanelWidths(
      { ...workspace.panelWidths, [panel]: value },
      viewportWidth,
      panel,
    );
    dispatchWorkspace({ panel, type: "panels.resize", value, viewport_width: viewportWidth });
    void settings.patch({
      workspace_context_width: next.context,
      workspace_sidebar_width: next.sidebar,
    });
  }, [settings.patch, viewportWidth, workspace.panelWidths]);

  const resetPanelWidths = useCallback((): void => {
    const next = clampWorkspacePanelWidths(WORKSPACE_PANEL_DEFAULTS, viewportWidth);
    dispatchWorkspace({ type: "panels.reset", viewport_width: viewportWidth });
    void settings.patch({
      workspace_context_width: next.context,
      workspace_sidebar_width: next.sidebar,
    });
  }, [settings.patch, viewportWidth]);

  const workflowCatalogChanged = useCallback(() => {
    setWorkflowCatalogRevision((revision) => revision + 1);
  }, []);
  const taskSessionDetailChanged = useCallback((
    taskSessionId: TaskSessionDetailViewV1["task_session_id"],
    detail: TaskSessionDetailViewV1 | undefined,
  ): void => {
    setTaskSessionDetailState({ detail, taskSessionId });
  }, []);

  const useStyle = useCallback((ref: import("@onepix/domain").StyleRevisionRef) => {
    if (workflowActive || workspace.newTask.locked) return;
    setEditingManualSession(undefined);
    setCreationPreset(undefined);
    setTemplateEntry(undefined);
    setStyleEntry(ref);
    dispatchWorkspace({ destination: { kind: "new-task" }, type: "destination.navigate" });
    window.location.hash = "tasks";
  }, [workflowActive, workspace.newTask.locked]);

  const navigate = useCallback((destination: WorkspaceDestination) => {
    setEditingManualSession(undefined);
    setOutputReveal(undefined);
    dispatchWorkspace({ destination, type: "destination.navigate" });
    switch (destination.kind) {
      case "new-task":
      case "task-session":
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
    }
  }, []);

  const resetNewTask = useCallback(() => {
    setEditingManualSession(undefined);
    setCreationPreset(undefined);
    setTemplateEntry(undefined);
    setStyleEntry(undefined);
    dispatchWorkspace({ type: "new-task.reset" });
    window.location.hash = "tasks";
  }, []);

  const newTaskForProject = useCallback((projectId: RendererProjectSummaryV1["project_id"]) => {
    if (workflowActive) return;
    setEditingManualSession(undefined);
    setTemplateEntry(undefined);
    setStyleEntry(undefined);
    setCreationPreset(undefined);
    dispatchWorkspace({
      display_title: t("workspace.newTask"),
      project_id: projectId,
      type: "new-task.started-for-project",
    });
    window.location.hash = "tasks";
  }, [t, workflowActive]);

  const createSimilarTask = useCallback((preset: TaskCreationPresetV1): boolean => {
    if (workflowActive) return false;
    const projectId = preset.project_id;
    if (
      projectId !== undefined &&
      !projects.some((project) => project.project_id === projectId &&
        project.availability === "available")
    ) {
      return false;
    }
    setEditingManualSession(undefined);
    setTemplateEntry(undefined);
    setStyleEntry(undefined);
    setCreationPreset(preset);
    const localizedSuffix = t("workspace.newTask.similarTitle", { title: "" });
    const boundedSourceTitle = [...preset.source_display_title]
      .slice(0, Math.max(0, 256 - [...localizedSuffix].length))
      .join("");
    dispatchWorkspace({
      display_title: t("workspace.newTask.similarTitle", { title: boundedSourceTitle }),
      ...(projectId === undefined ? {} : { project_id: projectId }),
      type: "new-task.started-from-history",
    });
    window.location.hash = "tasks";
    return true;
  }, [projects, t, workflowActive]);

  const editManualTask = useCallback((
    detail: TaskSessionDetailViewV1,
    preset: TaskCreationPresetV1 | undefined,
    surface: "agent" | "direct" = "direct",
  ): void => {
    if (workflowActive || detail.kind !== "manual" || detail.manual_draft === undefined) return;
    setTemplateEntry(undefined);
    setStyleEntry(undefined);
    setCreationPreset(preset);
    setEditingManualSession(detail);
    setEditingCreationSurface(surface);
    dispatchWorkspace({
      display_title: detail.display_title,
      ...(detail.project_id === undefined ? {} : { project_id: detail.project_id }),
      type: "manual-task.edit-started",
    });
    window.location.hash = "tasks";
  }, [workflowActive]);

  const workflowActiveChanged = useCallback((active: boolean) => {
    setWorkflowActive(active);
    if (workflowWasActive.current && !active) {
      setHistoryRefreshRevision((revision) => revision + 1);
    }
    workflowWasActive.current = active;
  }, []);

  const taskSessionChanged = useCallback(() => {
    setHistoryRefreshRevision((revision) => revision + 1);
  }, []);

  const currentTaskSession = workspace.destination.kind === "task-session" &&
    taskSessionDetailState?.taskSessionId === workspace.destination.task_session_id
    ? taskSessionDetailState.detail : undefined;
  const selectedEpisodeVersions = currentTaskSession?.series_episode_versions;
  const viewedOutput = workspace.destination.kind === "task" && historyDetail?.summary.task_id === workspace.destination.task_id
    ? historyDetail.summary : undefined;
  const taskActivity = useSidebarTaskActivity(
    api.taskSession,
    editingManualSession?.task_session_id === currentTaskSession?.task_session_id ? undefined : currentTaskSession,
    viewedOutput,
  );
  const updateState = updates.status?.state;
  const settingsUpdateBadge = updateState === "ready" || updateState === "deferred"
    ? t("updates.badge.ready")
    : updateState === "available" || updateState === "downloading"
    ? t("updates.badge.available")
    : undefined;
  const navigation = (
    <ProjectSidebar
      api={api}
      destination={workspace.destination}
      historyRefreshRevision={historyRefreshRevision}
      newTaskDisabled={workflowActive}
      {...(selectedEpisodeVersions ? { selectedEpisodeVersionIds: selectedEpisodeVersions.map(version => version.task_session_id) } : {})}
      onCreateSimilar={createSimilarTask}
      onNavigate={navigate}
      onNewTask={resetNewTask}
      onNewTaskForProject={newTaskForProject}
      onProjectRemoved={(projectId) => dispatchWorkspace({
        project_id: projectId,
        type: "project.removed",
      })}
      onProjectsChanged={setProjects}
      settingsUpdateBadge={settingsUpdateBadge}
      taskActivity={taskActivity}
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

  const activeTaskSessionDetail = workspace.destination.kind === "task-session" &&
      editingManualSession?.task_session_id !== workspace.destination.task_session_id &&
      taskSessionDetailState?.taskSessionId === workspace.destination.task_session_id
    ? taskSessionDetailState.detail
    : undefined;
  const defaultFileProjectId = workspace.destination.kind === "project"
    ? workspace.destination.project_id
    : workspace.destination.kind === "new-task"
    ? workspace.newTask.project_id
    : workspace.destination.kind === "task-session" &&
      editingManualSession?.task_session_id === workspace.destination.task_session_id
    ? editingManualSession.project_id
    : activeTaskSessionDetail?.project_id;
  const activeOutputReveal = outputReveal?.taskSessionId === activeTaskSessionDetail?.task_session_id
    ? outputReveal : undefined;
  const fileScope: WorkspaceFileScopeV1 = activeOutputReveal?.scope ?? (defaultFileProjectId === undefined
    ? { kind: "global" }
    : { kind: "project", project_id: defaultFileProjectId });
  const fileProjectId = fileScope.kind === "project" ? fileScope.project_id : undefined;
  const otherOutputScope = fileProjectId !== defaultFileProjectId;
  const fileProject = fileProjectId === undefined
    ? undefined
    : projects.find(({ project_id }) => project_id === fileProjectId);
  const fileScopeKey=fileScope.kind==="global"?"global":`project:${fileScope.project_id}`;
  const draftFileRules=workspace.newTask.filePermissions?.[fileScopeKey]??[];
  const fileRootLabel=fileProject?.display_name??t(fileScope.kind==="global"?"workspace.files.globalRoot":"workspace.files.projectRoot");
  const fileAvailable=fileScope.kind==="global"||fileProject?.availability==="available";
  const taskProject = historyGroup.kind === "project"
    ? projects.find(({ project_id }) => project_id === historyGroup.project_id)
    : undefined;

  const locateOutputFolder = (taskId: TaskId, scope: WorkspaceFileScopeV1): void => {
    if (workspace.destination.kind !== "task-session") return;
    setOutputReveal({
      path: `onepix-output/${taskId}`,
      requestId: ++outputRevealSequence.current,
      scope,
      taskSessionId: workspace.destination.task_session_id,
    });
    if (workspace.viewport !== "wide") {
      dispatchWorkspace({ type: "drawer.open", drawer: "files" });
    } else if (workspace.contextCollapsed) {
      dispatchWorkspace({ type: "context.expand", viewport_width: viewportWidth });
    }
  };

  const newTaskSurface = (
    <NewTaskWorkspace
      api={api}
      {...(creationPreset === undefined ? {} : { creationPreset })}
      {...(styleEntry === undefined ? {} : { initialStyleRef: styleEntry })}
      {...(templateEntry === undefined ? {} : { templateEntry })}
      {...(editingManualSession === undefined ? {} : { existingManualSession: editingManualSession, initialCreationSurface: editingCreationSurface })}
      key={workspace.newTask.draftRevision}
      onActiveChange={workflowActiveChanged}
      onFileReferenceTargetChange={setFileReferenceTarget}
      {...(durableTasksAvailable ? {
        onTaskSessionCreated: (taskSessionId) => {
          setEditingManualSession(undefined);
          setHistoryRefreshRevision((revision) => revision + 1);
          navigate({ kind: "task-session", task_session_id: taskSessionId });
        },
      } : {})}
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
      workspacePermissions={draftFileRules}
      utilityReady={health === "ready"}
      workflowCatalogRevision={workflowCatalogRevision}
    />
  );
  const historySurface = (
    <div className="history-route">
      <HistoryWorkbench
        agentApi={api.agent}
        api={api.history}
        group={historyGroup}
        onCreateSimilar={createSimilarTask}
        onDetailChange={setHistoryDetail}
        onDetailStateChange={onHistoryDetailStateChange}
        onTaskSelected={onHistoryTaskSelected}
        presentation={workspace.destination.kind === "task" ? "task" : "group"}
        refreshKey={historyRefreshRevision}
        selectedTaskId={selectedTaskId}
        utilityReady={health === "ready"}
      />
    </div>
  );
  const currentSurface = workspace.destination.kind === "new-task"
      || (
        workspace.destination.kind === "task-session" &&
        editingManualSession?.task_session_id === workspace.destination.task_session_id
      )
    ? newTaskSurface
    : workspace.destination.kind === "task-session"
    ? (
      <TaskSessionRoute
        incomingVideoFeedback={runVideoFeedback?.sessionId===workspace.destination.task_session_id?runVideoFeedback.image:undefined}
        onVideoFeedbackAccepted={()=>setRunVideoFeedback(undefined)}
        onFileReferenceTargetChange={setFileReferenceTarget}
        onOpenResource={reference=>{setResourceEntry(reference);navigate({kind:"configuration",section:reference.kind==="asset"||reference.ref.kind==="style"?"styles":reference.ref.kind==="skill"?"skills":reference.ref.kind});}}
        onOpenTaskSession={taskSessionId=>navigate({kind:"task-session",task_session_id:taskSessionId})}
        onOpenEpisodeOutput={(taskId, projectId) => navigate({kind:"task",task_id:taskId,group:{kind:"project",project_id:projectId}})}
        api={api}
        onChanged={taskSessionChanged}
        onDetailChange={taskSessionDetailChanged}
        onEditManual={editManualTask}
        onLocateOutput={locateOutputFolder}
        taskSessionId={workspace.destination.task_session_id}
        utilityReady={health === "ready"}
        workflowCatalogRevision={workflowCatalogRevision}
      />
    )
    : workspace.destination.kind === "configuration" &&
        workspace.destination.section === "styles"
    ? (
      <MaterialWorkbench
        key={resourceEntry?JSON.stringify(resourceEntry):"assets"}
        initialReference={resourceEntry?.kind==="resource"&&resourceEntry.ref.kind==="style"?resourceEntry.ref:undefined}
        initialAsset={resourceEntry?.kind==="asset"?resourceEntry.ref:undefined}
        active={workflowActive}
        api={api}
        projects={projects}
        onDetailChange={setRenderStyleDetail}
        onUseStyle={useStyle}
        useDisabled={workflowActive || workspace.newTask.locked}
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
    : workspace.destination.section === "knowledge"
    ? (
      <KnowledgeWorkbench
        key={resourceEntry?.kind==="resource"&&resourceEntry.ref.kind==="knowledge"?JSON.stringify(resourceEntry.ref):"knowledge"}
        initialReference={resourceEntry?.kind==="resource"&&resourceEntry.ref.kind==="knowledge"?resourceEntry.ref:undefined}
        api={api.taskResources}
        onDetailChange={setLibraryDetail}
        projects={projects}
        utilityReady={health === "ready"}
      />
    )
    : (
      <SkillWorkbench
        key={resourceEntry?.kind==="resource"&&resourceEntry.ref.kind==="skill"?JSON.stringify(resourceEntry.ref):"skill"}
        initialReference={resourceEntry?.kind==="resource"&&resourceEntry.ref.kind==="skill"?resourceEntry.ref:undefined}
        api={api.taskResources}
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
  const closeContext = (): void => {
    setOutputReveal(undefined);
    dispatchWorkspace(workspace.viewport === "wide"
      ? { type: "context.collapse" }
      : { type: "drawer.close" });
  };
  const activeFileReferenceTarget=otherOutputScope?undefined:workspace.destination.kind==="new-task"?fileReferenceTarget
    : workspace.destination.kind==="task-session"&&editingManualSession?.task_session_id===workspace.destination.task_session_id?fileReferenceTarget
    : workspace.destination.kind==="task-session"&&fileReferenceTarget?.kind==="creation"&&fileReferenceTarget.taskSessionId===workspace.destination.task_session_id?fileReferenceTarget:undefined;
  const fileContext = (
    <WorkspaceContextPanel
      api={api.project}
      available={fileAvailable}
      onCollapse={closeContext}
      referenceTarget={activeFileReferenceTarget}
      reveal={activeOutputReveal}
      scope={fileScope}
      rootLabel={fileRootLabel}
      {...(workspace.destination.kind==="new-task"&&!editingManualSession?{draftPermissions:{rules:draftFileRules,disabled:workflowActive||workspace.newTask.locked,onChange:rules=>dispatchWorkspace({type:"new-task.file-permissions-changed",scope:fileScopeKey,rules})}}:{})}
      scopeRevision={fileProject?.revision}
      {...(otherOutputScope ? {} : activeTaskSessionDetail ? {taskSessionId:activeTaskSessionDetail.task_session_id}
        : workspace.destination.kind==="task-session"&&editingManualSession?.task_session_id===workspace.destination.task_session_id
        ? {taskSessionId:editingManualSession.task_session_id} : {})}
    />
  );
  const currentContext = workspace.destination.kind === "task"
    ? (
      <HistoryPreviewPanel
        detail={selectedHistoryDetail}
        onSaveVideo={selectedHistoryDetail ? async()=>{ await api.history.saveVideo(selectedHistoryDetail.summary.task_id); } : undefined}
        onMediaFailure={() => setHistoryRefreshRevision((revision) => revision + 1)}
        state={historyDetailState.taskId === selectedTaskId
          ? historyDetailState.state
          : "loading"}
      />
    )
    : workspace.destination.kind === "configuration" &&
        workspace.destination.section === "settings"
    ? (
      <div className="settings-context">
        <SystemStatus onRetry={() => void refreshHealth()} state={health} />
        <ProjectInformation
          cliSkillApi={api.cliSkill}
          onOpenRepository={api.app.openRepository}
          updates={updates}
        />
      </div>
    )
    : workspace.destination.kind === "configuration"
    ? (
      <WorkspaceContextPanel
        detail={(workspace.destination.section === "styles"
          ? renderStyleDetail
          : libraryDetail) ?? <p className="library-detail-state">{t("library.detail.empty")}</p>}
        onCollapse={closeContext}
        title={configurationLabel(workspace.destination.section, t)}
        variant="library"
      />
    )
    : activeTaskSessionDetail !== undefined && activeTaskSessionDetail.runs.length > 0
    ? (
      <WorkspaceTaskContextPanel
        api={api}
        available={fileAvailable}
        detail={activeTaskSessionDetail}
        onVideoFeedback={api.project?.importMessageImage && !activeTaskSessionDetail.creation_history &&
          (activeTaskSessionDetail.kind==="agent" ||
            (fileReferenceTarget?.kind==="creation" && fileReferenceTarget.taskSessionId===activeTaskSessionDetail.task_session_id)) ?
          image=>setRunVideoFeedback({sessionId:activeTaskSessionDetail.task_session_id,image}) : undefined}
        referenceTarget={activeFileReferenceTarget}
        reveal={activeOutputReveal}
        onCollapse={closeContext}
        scope={fileScope}
        rootLabel={fileRootLabel}
        scopeRevision={fileProject?.revision}
      />
    )
    : fileContext;
  const taskStatus = selectedTaskId === undefined ? undefined : (
    <TaskResourceStatus
      api={api.history}
      projectName={taskProject?.display_name}
      refreshKey={`${historyRefreshRevision}:${selectedHistoryDetail?.summary.updated_at ?? "loading"}`}
      taskId={selectedTaskId}
      taskTitle={selectedHistoryDetail?.summary.title ?? selectedTaskId}
    />
  );
  const contextLabel = workspace.destination.kind === "task"
    ? t("history.previewHeading")
    : workspace.destination.kind === "configuration"
    ? workspace.destination.section === "settings"
      ? t("system.heading")
      : configurationLabel(workspace.destination.section, t)
    : fileScope.kind === "global"
    ? t("workspace.files.globalTitle")
    : t("workspace.files.projectTitle");
  const contextOpenLabel = workspace.destination.kind === "task" ||
      workspace.destination.kind === "configuration"
    ? t("workspace.context.openNamed", { name: contextLabel })
    : t("workspace.files.open");

  const shell = (
    <WorkspaceShell
      appLabel={t("app.label")}
      context={currentContext}
      contextCollapsed={workspace.contextCollapsed}
      contextLabel={contextLabel}
      contextOpenLabel={contextOpenLabel}
      drawer={workspace.drawer}
      main={currentSurfaces}
      onContextExpand={() => dispatchWorkspace({
        type: "context.expand",
        viewport_width: viewportWidth,
      })}
      onDrawerClose={closeContext}
      onOpenContext={() => dispatchWorkspace({ drawer: "files", type: "drawer.open" })}
      onOpenProjects={() => dispatchWorkspace({ drawer: "projects", type: "drawer.open" })}
      onPanelReset={resetPanelWidths}
      onPanelResize={(panel, value) => dispatchWorkspace({
        panel,
        type: "panels.resize",
        value,
        viewport_width: viewportWidth,
      })}
      onPanelResizeCommit={persistPanelResize}
      panelResizeDisabled={settings.state !== "ready"}
      panelWidths={workspace.panelWidths}
      sidebar={navigation}
      taskStatus={taskStatus}
      viewport={workspace.viewport}
      viewportWidth={viewportWidth}
    />
  );
  return (
    <>
      {shell}
      <UpdateReminder updates={updates} />
    </>
  );
}

function configurationLabel(
  section: "knowledge" | "settings" | "skills" | "styles",
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (section) {
    case "knowledge":
      return t("workspace.configuration.knowledge");
    case "settings":
      return t("workspace.configuration.settings");
    case "skills":
      return t("workspace.configuration.skills");
    case "styles":
      return t("materials.heading");
  }
}

export default function App(): React.JSX.Element {
  const api = window.onePix;
  return (
    <SettingsProvider settings={api.settings}>
      <LocaleProvider>
        <ThemeProvider>
          <Workbench />
        </ThemeProvider>
      </LocaleProvider>
    </SettingsProvider>
  );
}
