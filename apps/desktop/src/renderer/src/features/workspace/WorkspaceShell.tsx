import { StudioFrame, type StudioPanel } from "@onepix/dsh-integration/client";
import { PanelRightOpen } from "lucide-react";
import { useRef } from "react";
import onePixIcon from "../../../../../../../resources/brand/onepix-icon.svg";
import { useI18n } from "../../localization/LocaleProvider.js";
import { FocusDrawer } from "./FocusDrawer.js";
import type { WorkspaceDrawer, WorkspaceViewport } from "./workspace-state.js";

export interface WorkspaceShellProps {
  readonly appLabel: string;
  readonly headerLabel?: string;
  readonly chatFontSize?: number;
  readonly context: React.ReactNode;
  readonly contextCollapsed: boolean;
  readonly contextLabel?: string;
  readonly contextOpenLabel: string;
  readonly drawer: WorkspaceDrawer | undefined;
  readonly main: React.ReactNode;
  readonly navigationFooter?: React.ReactNode;
  readonly navigationTarget?: object;
  readonly panel?: StudioPanel;
  readonly theme?: "light" | "dark";
  readonly overlay?: React.ReactNode;
  onContextExpand(): void;
  onDrawerClose(): void;
  onOpenContext(): void;
  readonly sidebar: React.ReactNode;
  readonly taskStatus?: React.ReactNode;
  readonly viewport: WorkspaceViewport;
}

export function WorkspaceShell({
  appLabel, headerLabel, chatFontSize, context, contextCollapsed, contextLabel, contextOpenLabel, drawer,
  main, navigationFooter, navigationTarget, panel = "conversation", theme, overlay,
  onContextExpand, onDrawerClose, onOpenContext, sidebar, taskStatus, viewport,
}: WorkspaceShellProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const wide = viewport === "wide";
  const showContext = wide && !contextCollapsed;
  const opener = wide ? t("workspace.context.expand") : contextOpenLabel;
  return (
    <div className="workspace-root" data-viewport={viewport}
      style={chatFontSize === undefined ? undefined : { "--onepix-chat-font-size": chatFontSize + "px" } as React.CSSProperties}>
      <StudioFrame
        title={t("app.brand")} mark={<img src={onePixIcon} alt="" width={24} height={24} />}
        locale={locale} {...(theme && { theme })} panel={panel}
        {...(navigationTarget && { navigationTarget })}
        projects={<nav aria-label={t("workspace.projects.navigation")} className="workspace-sidebar">{sidebar}</nav>}
        footer={navigationFooter}
        main={<div className="workspace-center" data-task-status={taskStatus !== undefined}>
          <header className="workspace-titlebar" data-window-drag="">
            <span className="workspace-titlebar__title" title={headerLabel}>{headerLabel}</span>
            {!showContext && <button aria-label={opener} className="icon-button" onClick={wide ? onContextExpand : onOpenContext}
              ref={contextTriggerRef} title={opener} type="button">
              <PanelRightOpen aria-hidden="true" size={17} />
            </button>}
          </header>
          {taskStatus === undefined ? null : <div className="workspace-task-status">{taskStatus}</div>}
          <main aria-label={appLabel} className="app-shell workspace-main"
            data-layout={viewport} data-onepix-workbench="ready">
            {main}
          </main>
        </div>}
        showContext={showContext}
        context={<aside aria-label={t("workspace.context")} className="workspace-context">{context}</aside>}
        overlay={<>
          <FocusDrawer label={contextLabel ?? t("workspace.files.projectTitle")} onClose={onDrawerClose}
            open={!wide && drawer === "files"} restoreFocusRef={contextTriggerRef} side="right">
            <aside aria-label={t("workspace.context")} className="workspace-drawer-content">{context}</aside>
          </FocusDrawer>
          {overlay}
        </>}
      />
    </div>
  );
}
