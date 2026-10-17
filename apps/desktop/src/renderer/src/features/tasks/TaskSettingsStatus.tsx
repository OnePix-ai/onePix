import { ChevronDown, Settings2 } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";

export function TaskSettingsStatus({
  displayTitle,
  outputPolicy,
  projectLabel,
  children,
}: {
  readonly displayTitle: string;
  readonly outputPolicy: "global" | "project";
  readonly projectLabel: string;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const summary = (
    <div
      aria-label={t("workspace.newTask.settings")}
      className="new-task-settings collapsible-settings task-settings-status"
      role="group"
    >
      <span className="new-task-settings-heading collapsible-settings__heading">
        <Settings2 aria-hidden="true" size={15} />
        {t("workspace.newTask.settings")}
      </span>
      <span className="new-task-settings-chips collapsible-settings__chips">
        <span>{displayTitle}</span>
        <span>{projectLabel}</span>
        <span>{t(outputPolicy === "project"
          ? "workspace.newTask.outputProject"
          : "workspace.newTask.outputGlobal")}</span>
      </span>
    </div>
  );
  return children ? (
    <details className="task-settings-disclosure">
      <summary>
        {summary}
        <ChevronDown
          aria-hidden="true"
          className="task-settings-disclosure__chevron collapsible-settings__chevron"
          size={16}
        />
      </summary>
      <div className="task-settings-disclosure__body">{children}</div>
    </details>
  ) : summary;
}
