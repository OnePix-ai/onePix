import type { CSSProperties } from "react";
import { useRef } from "react";

import type { HealthState } from "../system/SystemStatus.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { WorkspaceResizeHandle } from "./WorkspaceResizeHandle.js";
import { WorkspaceTopBar } from "./WorkspaceTopBar.js";
import { FocusDrawer } from "./FocusDrawer.js";
import {
  workspacePanelRange,
  type WorkspacePanel,
  type WorkspacePanelWidths,
  type WorkspaceDrawer,
  type WorkspaceViewport,
} from "./workspace-state.js";

export interface WorkspaceShellProps {
  readonly appLabel: string;
  readonly context: React.ReactNode;
  readonly contextLabel?: string;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly location: string;
  readonly main: React.ReactNode;
  onDrawerClose(): void;
  onOpenFiles(): void;
  onOpenProjects(): void;
  onPanelReset(): void;
  onPanelResize(panel: WorkspacePanel, value: number): void;
  onPanelResizeCommit(panel: WorkspacePanel, value: number): void;
  onRetryUtility(): void;
  readonly panelResizeDisabled?: boolean;
  readonly panelWidths: WorkspacePanelWidths;
  readonly sidebar: React.ReactNode;
  readonly utilityState: HealthState;
  readonly viewport: WorkspaceViewport;
  readonly viewportWidth: number;
}

type WorkspaceLayoutStyle = CSSProperties & {
  readonly "--workspace-context-width": string;
  readonly "--workspace-sidebar-width": string;
};

export function WorkspaceShell({
  appLabel,
  context,
  contextLabel,
  drawer,
  location,
  main,
  onDrawerClose,
  onOpenFiles,
  onOpenProjects,
  onPanelReset,
  onPanelResize,
  onPanelResizeCommit,
  onRetryUtility,
  panelResizeDisabled = false,
  panelWidths,
  sidebar,
  utilityState,
  viewport,
  viewportWidth,
}: WorkspaceShellProps): React.JSX.Element {
  const { t } = useI18n();
  const filesTriggerRef = useRef<HTMLButtonElement>(null);
  const projectsTriggerRef = useRef<HTMLButtonElement>(null);
  const layoutStyle: WorkspaceLayoutStyle = {
    "--workspace-context-width": `${panelWidths.context}px`,
    "--workspace-sidebar-width": `${panelWidths.sidebar}px`,
  };
  const sidebarRange = workspacePanelRange(panelWidths, "sidebar", viewportWidth);
  const contextRange = workspacePanelRange(panelWidths, "context", viewportWidth);

  return (
    <div className="workspace-root" data-viewport={viewport}>
      <WorkspaceTopBar
        location={location}
        onOpenFiles={onOpenFiles}
        onOpenProjects={onOpenProjects}
        onRetryUtility={onRetryUtility}
        filesTriggerRef={filesTriggerRef}
        projectsTriggerRef={projectsTriggerRef}
        utilityState={utilityState}
        viewport={viewport}
      />
      <div className="workspace-layout" style={layoutStyle}>
        {viewport !== "compact" ? (
          <nav aria-label={t("workspace.projects.navigation")} className="workspace-sidebar">
            {sidebar}
          </nav>
        ) : null}
        <main
          aria-label={appLabel}
          className="app-shell workspace-main"
          data-layout={viewport}
          data-onepix-workbench="ready"
        >
          {main}
        </main>
        {viewport === "wide" ? (
          <aside aria-label={t("workspace.context")} className="workspace-context">
            {context}
          </aside>
        ) : null}
        {viewport === "wide" ? (
          <>
            <WorkspaceResizeHandle
              disabled={panelResizeDisabled}
              label={t("workspace.resize.sidebar")}
              max={sidebarRange.max}
              min={sidebarRange.min}
              onChange={(value) => onPanelResize("sidebar", value)}
              onCommit={(value) => onPanelResizeCommit("sidebar", value)}
              onReset={onPanelReset}
              panel="sidebar"
              value={panelWidths.sidebar}
            />
            <WorkspaceResizeHandle
              disabled={panelResizeDisabled}
              label={t("workspace.resize.context")}
              max={contextRange.max}
              min={contextRange.min}
              onChange={(value) => onPanelResize("context", value)}
              onCommit={(value) => onPanelResizeCommit("context", value)}
              onReset={onPanelReset}
              panel="context"
              value={panelWidths.context}
            />
          </>
        ) : null}
      </div>
      <FocusDrawer
        label={t("workspace.projects.navigation")}
        onClose={onDrawerClose}
        open={viewport === "compact" && drawer === "projects"}
        restoreFocusRef={projectsTriggerRef}
        side="left"
      >
        <nav aria-label={t("workspace.projects.navigation")} className="workspace-drawer-content">
          {sidebar}
        </nav>
      </FocusDrawer>
      <FocusDrawer
        label={contextLabel ?? t("workspace.files.projectTitle")}
        onClose={onDrawerClose}
        open={viewport !== "wide" && drawer === "files"}
        restoreFocusRef={filesTriggerRef}
        side="right"
      >
        <aside aria-label={t("workspace.context")} className="workspace-drawer-content">
          {context}
        </aside>
      </FocusDrawer>
    </div>
  );
}
