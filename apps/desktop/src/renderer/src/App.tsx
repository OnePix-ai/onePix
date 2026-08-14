import {
  History,
  LayoutTemplate,
  ListTodo,
  Settings,
} from "lucide-react";
import type { TemplateSummary } from "@onepix/contracts";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { HistoryWorkbench } from "./features/history/HistoryWorkbench.js";
import { SettingsPanel } from "./features/settings/SettingsPanel.js";
import { SystemStatus, type HealthState } from "./features/system/SystemStatus.js";
import { TaskWorkspace } from "./features/tasks/TaskWorkspace.js";
import { TemplatePreview } from "./features/templates/TemplatePreview.js";
import { WorkspaceShell } from "./features/workspace/WorkspaceShell.js";
import {
  initialWorkspaceState,
  reduceWorkspaceState,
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
  const [workflowActive, setWorkflowActive] = useState(false);
  const [workflowCatalogRevision, setWorkflowCatalogRevision] = useState(0);
  const healthGeneration = useRef(0);
  const mounted = useRef(false);
  const templateEntryCounter = useRef(0);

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

  const navigation = (
    <div aria-label={t("app.navigation")} className="app-nav" role="group">
      <a aria-label={t("nav.tasks")} href="#tasks" title={t("nav.tasks")}>
        <ListTodo aria-hidden="true" size={18} />
      </a>
      <a aria-label={t("nav.templates")} href="#templates" title={t("nav.templates")}>
        <LayoutTemplate aria-hidden="true" size={18} />
      </a>
      <a aria-label={t("nav.history")} href="#history" title={t("nav.history")}>
        <History aria-hidden="true" size={18} />
      </a>
      <a aria-label={t("nav.settings")} href="#settings" title={t("nav.settings")}>
        <Settings aria-hidden="true" size={18} />
      </a>
    </div>
  );
  const currentSurfaces = (
    <>
      {workspace.viewport === "wide" ? null : (
        <SystemStatus onRetry={() => void refreshHealth()} state={health} />
      )}
      <TaskWorkspace
        api={api}
        onActiveChange={setWorkflowActive}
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
