import {
  CircleAlert,
  CircleCheck,
  Files,
  FolderKanban,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import type { Ref } from "react";

import brandIconUrl from "../../../../../../../resources/brand/onepix-icon.svg";
import type { HealthState } from "../system/SystemStatus.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { WorkspaceViewport } from "./workspace-state.js";

interface WorkspaceTopBarProps {
  readonly location: string;
  readonly onOpenFiles: () => void;
  readonly onOpenProjects: () => void;
  readonly onRetryUtility: () => void;
  readonly filesTriggerRef?: Ref<HTMLButtonElement>;
  readonly projectsTriggerRef?: Ref<HTMLButtonElement>;
  readonly utilityState: HealthState;
  readonly viewport: WorkspaceViewport;
}

export function WorkspaceTopBar({
  filesTriggerRef,
  location,
  onOpenFiles,
  onOpenProjects,
  onRetryUtility,
  projectsTriggerRef,
  utilityState,
  viewport,
}: WorkspaceTopBarProps): React.JSX.Element {
  const { t } = useI18n();
  const utility = {
    failed: { Icon: CircleAlert, label: t("system.unavailable"), tone: "error" },
    loading: { Icon: LoaderCircle, label: t("system.checking"), tone: "loading" },
    ready: { Icon: CircleCheck, label: t("system.ready"), tone: "healthy" },
  }[utilityState];
  const UtilityIcon = utility.Icon;

  return (
    <header
      aria-label={t("workspace.header")}
      className="workspace-top-bar"
      data-height="48"
    >
      <a className="brand workspace-brand" href="#tasks">
        <img alt="" aria-hidden="true" className="brand-icon" src={brandIconUrl} />
        <strong>{t("app.brand")}</strong>
      </a>
      <span aria-hidden="true" className="workspace-top-bar-divider" />
      <span className="workspace-location">{location}</span>
      <div className="workspace-top-bar-actions">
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
        {viewport !== "wide" ? (
          <button
            aria-label={t("workspace.files.open")}
            className="icon-button"
            onClick={onOpenFiles}
            ref={filesTriggerRef}
            title={t("workspace.files.open")}
            type="button"
          >
            <Files aria-hidden="true" size={16} />
          </button>
        ) : null}
        <div
          aria-label={utility.label}
          className={`workspace-utility health-state--${utility.tone}`}
          role="status"
          title={utility.label}
        >
          <UtilityIcon
            aria-hidden="true"
            className={utilityState === "loading" ? "spin" : undefined}
            size={15}
          />
        </div>
        {utilityState === "failed" ? (
          <button
            aria-label={t("system.retry")}
            className="icon-button"
            onClick={onRetryUtility}
            title={t("system.retry")}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={15} />
          </button>
        ) : null}
      </div>
    </header>
  );
}
