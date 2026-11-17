import { useI18n } from "../../localization/LocaleProvider.js";

export function TaskSettingsStatus({
  titleControl,
  projectControl,
  children,
}: {
  readonly titleControl: React.ReactNode;
  readonly projectControl: React.ReactNode;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div
      aria-label={t("workspace.newTask.settings")}
      className="new-task-settings task-settings-status task-settings-row"
      role="group"
    >
      <div className="new-task-context-controls">
        <label className="task-settings-row__field new-task-title-field">
          <span className="task-settings-row__label">{t("workspace.newTask.title")}</span>
          {titleControl}
        </label>
        <label className="task-settings-row__field new-task-project-field">
          <span className="task-settings-row__label">{t("workspace.newTask.project")}</span>
          {projectControl}
        </label>
      </div>
      {children}
    </div>
  );
}
