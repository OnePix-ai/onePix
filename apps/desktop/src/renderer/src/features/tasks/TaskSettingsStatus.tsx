import { Settings2 } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";

export function TaskSettingsStatus({
  displayTitle,
  outputPolicy,
  projectLabel,
}: {
  readonly displayTitle: string;
  readonly outputPolicy: "global" | "project";
  readonly projectLabel: string;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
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
}
