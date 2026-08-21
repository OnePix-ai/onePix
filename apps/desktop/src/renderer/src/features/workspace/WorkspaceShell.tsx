import { FolderKanban, PanelRightOpen } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { FocusDrawer } from "./FocusDrawer.js";
import { WorkspaceResizeHandle } from "./WorkspaceResizeHandle.js";
import {
  workspacePanelRange,
  type WorkspaceDrawer,
  type WorkspacePanel,
  type WorkspacePanelWidths,
  type WorkspaceViewport,
} from "./workspace-state.js";

export interface WorkspaceShellProps {
  readonly appLabel: string;
  readonly context: React.ReactNode;
  readonly contextCollapsed: boolean;
  readonly contextLabel?: string;
  readonly contextOpenLabel: string;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly main: React.ReactNode;
  onContextExpand(): void;
  onDrawerClose(): void;
  onOpenContext(): void;
  onOpenProjects(): void;
  onPanelReset(): void;
  onPanelResize(panel: WorkspacePanel, value: number): void;
  onPanelResizeCommit(panel: WorkspacePanel, value: number): void;
  readonly panelResizeDisabled?: boolean;
  readonly panelWidths: WorkspacePanelWidths;
  readonly sidebar: React.ReactNode;
  readonly taskStatus?: React.ReactNode;
  readonly viewport: WorkspaceViewport;
  readonly viewportWidth: number;
}

type WorkspaceLayoutStyle = CSSProperties & {
  readonly "--workspace-context-column-width": string;
  readonly "--workspace-context-width": string;
  readonly "--workspace-sidebar-width": string;
};

export function WorkspaceShell({
  appLabel,
  context,
  contextCollapsed,
  contextLabel,
  contextOpenLabel,
  drawer,
  main,
  onContextExpand,
  onDrawerClose,
  onOpenContext,
  onOpenProjects,
  onPanelReset,
  onPanelResize,
  onPanelResizeCommit,
  panelResizeDisabled = false,
  panelWidths,
  sidebar,
  taskStatus,
  viewport,
  viewportWidth,
}: WorkspaceShellProps): React.JSX.Element {
  const { t } = useI18n();
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const projectsTriggerRef = useRef<HTMLButtonElement>(null);
  const contextColumnWidth = contextCollapsed ? 40 : panelWidths.context;
  const layoutStyle: WorkspaceLayoutStyle = {
    "--workspace-context-column-width": `${contextColumnWidth}px`,
    "--workspace-context-width": `${panelWidths.context}px`,
    "--workspace-sidebar-width": `${panelWidths.sidebar}px`,
  };
  const sidebarRange = workspacePanelRange(panelWidths, "sidebar", viewportWidth);
  const contextRange = workspacePanelRange(panelWidths, "context", viewportWidth);

  return (
    <div className="workspace-root" data-viewport={viewport}>
      <div
        className="workspace-layout"
        data-context-collapsed={contextCollapsed ? "true" : "false"}
        style={layoutStyle}
      >
        {viewport !== "compact" ? (
          <nav aria-label={t("workspace.projects.navigation")} className="workspace-sidebar">
            {sidebar}
          </nav>
        ) : null}
        <div
          className="workspace-center"
          data-task-status={taskStatus === undefined ? "false" : "true"}
        >
          {taskStatus === undefined ? null : (
            <div className="workspace-task-status">{taskStatus}</div>
          )}
          <main
            aria-label={appLabel}
            className="app-shell workspace-main"
            data-layout={viewport}
            data-onepix-workbench="ready"
          >
            {main}
          </main>
          {viewport === "wide" ? null : (
            <div className="workspace-floating-actions">
              {viewport === "compact" ? (
                <button
                  aria-label={t("workspace.projects.open")}
                  className="icon-button"
                  onClick={onOpenProjects}
                  ref={projectsTriggerRef}
                  title={t("workspace.projects.open")}
                  type="button"
                >
                  <FolderKanban aria-hidden="true" size={16} />
                </button>
              ) : null}
              <button
                aria-label={contextOpenLabel}
                className="icon-button"
                onClick={onOpenContext}
                ref={contextTriggerRef}
                title={contextOpenLabel}
                type="button"
              >
                <PanelRightOpen aria-hidden="true" size={16} />
              </button>
            </div>
          )}
        </div>
        {viewport === "wide" ? (
          contextCollapsed ? (
            <aside
              aria-label={t("workspace.context")}
              className="workspace-context-rail"
            >
              <button
                aria-label={t("workspace.context.expand")}
                className="icon-button"
                onClick={onContextExpand}
                title={t("workspace.context.expand")}
                type="button"
              >
                <PanelRightOpen aria-hidden="true" size={17} />
              </button>
            </aside>
          ) : (
            <aside aria-label={t("workspace.context")} className="workspace-context">
              {context}
            </aside>
          )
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
            {contextCollapsed ? null : (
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
            )}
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
        restoreFocusRef={contextTriggerRef}
        side="right"
      >
        <aside aria-label={t("workspace.context")} className="workspace-drawer-content">
          {context}
        </aside>
      </FocusDrawer>
    </div>
  );
}
