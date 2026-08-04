import {
  Grid2X2,
  History,
  LayoutTemplate,
  ListTodo,
  Settings,
} from "lucide-react";
import type { TemplateSummary } from "@onepix/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { HistoryWorkbench } from "./features/history/HistoryWorkbench.js";
import { SettingsPanel } from "./features/settings/SettingsPanel.js";
import { SystemStatus, type HealthState } from "./features/system/SystemStatus.js";
import { TaskWorkspace } from "./features/tasks/TaskWorkspace.js";
import { TemplatePreview } from "./features/templates/TemplatePreview.js";
import {
  templateEntryRequest,
  type TemplateEntryRequest,
} from "./features/templates/template-entry.js";
import { LocaleProvider } from "./localization/LocaleProvider.js";

function layoutFor(width: number): "compact" | "wide" {
  return width < 640 ? "compact" : "wide";
}

function Workbench(): React.JSX.Element {
  const api = window.onePix;
  const [health, setHealth] = useState<HealthState>("loading");
  const [layout, setLayout] = useState(() => layoutFor(window.innerWidth));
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
    const updateLayout = (): void => setLayout(layoutFor(window.innerWidth));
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

  return (
    <main aria-label="onePix workbench" className="app-shell" data-layout={layout}>
      <header className="app-header">
        <div className="header-content">
          <a className="brand" href="#tasks">
            <Grid2X2 aria-hidden="true" size={19} />
            <h1>onePix / 一素</h1>
          </a>
          <nav aria-label="Workbench navigation" className="app-nav">
            <a aria-label="Tasks" href="#tasks" title="Tasks">
              <ListTodo aria-hidden="true" size={18} />
            </a>
            <a aria-label="Templates" href="#templates" title="Templates">
              <LayoutTemplate aria-hidden="true" size={18} />
            </a>
            <a aria-label="History" href="#history" title="History">
              <History aria-hidden="true" size={18} />
            </a>
            <a aria-label="Settings" href="#settings" title="Settings">
              <Settings aria-hidden="true" size={18} />
            </a>
          </nav>
        </div>
      </header>
      <SystemStatus onRetry={() => void refreshHealth()} state={health} />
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
    </main>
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
