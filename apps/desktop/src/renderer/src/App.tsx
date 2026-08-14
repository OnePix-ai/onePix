import type {
  RendererProjectSummaryV1,
  TemplateSummary,
} from "@onepix/contracts";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { HistoryWorkbench } from "./features/history/HistoryWorkbench.js";
import { ProjectSidebar } from "./features/projects/ProjectSidebar.js";
import { SettingsPanel } from "./features/settings/SettingsPanel.js";
import { SystemStatus, type HealthState } from "./features/system/SystemStatus.js";
import { NewTaskWorkspace } from "./features/tasks/NewTaskWorkspace.js";
import { TemplatePreview } from "./features/templates/TemplatePreview.js";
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

function Workbench(): React.JSX.Element {
  const api = window.onePix;
  const { t } = useI18n();
  const [health, setHealth] = useState<HealthState>("loading");
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [workspace, dispatchWorkspace] = useReducer(
    reduceWorkspaceState,
    { viewportWidth: window.innerWidth },
    initialWorkspaceState,
  );
  const [templateEntry, setTemplateEntry] = useState<TemplateEntryRequest>();
  const [projects, setProjects] = useState<readonly RendererProjectSummaryV1[]>([]);
  const [historyRefreshRevision, setHistoryRefreshRevision] = useState(0);
  const [workflowActive, setWorkflowActive] = useState(false);
  const [workflowCatalogRevision, setWorkflowCatalogRevision] = useState(0);
  const healthGeneration = useRef(0);
  const mounted = useRef(false);
  const templateEntryCounter = useRef(0);
  const workflowWasActive = useRef(false);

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

  const workflowCatalogChanged = useCallback(() => {
    setWorkflowCatalogRevision((revision) => revision + 1);
  }, []);

  const useTemplate = useCallback((template: TemplateSummary) => {
    if (workflowActive) return;
    const requestId = ++templateEntryCounter.current;
    setTemplateEntry(templateEntryRequest(template, requestId));
    window.location.hash = "tasks";
  }, [workflowActive]);

  const navigate = useCallback((destination: WorkspaceDestination) => {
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
  }, []);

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
  const currentSurfaces = (
    <>
      {workspace.viewport === "wide" ? null : (
        <SystemStatus onRetry={() => void refreshHealth()} state={health} />
      )}
      <NewTaskWorkspace
        api={api}
        onActiveChange={workflowActiveChanged}
        onOutputSelected={(outputPolicy) => dispatchWorkspace({
          output_policy: outputPolicy,
          type: "new-task.output-selected",
        })}
        onProjectCleared={() => dispatchWorkspace({
          type: "new-task.project-cleared",
        })}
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
      <TemplatePreview
        active={workflowActive}
        api={api}
        onUseTemplate={useTemplate}
        utilityReady={health === "ready"}
      />
      <HistoryWorkbench api={api.history} utilityReady={health === "ready"} />
      <SettingsPanel
        api={api}
        onWorkflowCatalogChanged={workflowCatalogChanged}
      />
    </>
  );

  return (
    <WorkspaceShell
      appLabel={t("app.label")}
      context={<SystemStatus onRetry={() => void refreshHealth()} state={health} />}
      location={t("workspace.newTask")}
      main={currentSurfaces}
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

export default function App(): React.JSX.Element {
  const api = window.onePix;
  return (
    <LocaleProvider settings={api.settings}>
      <Workbench />
    </LocaleProvider>
  );
}
