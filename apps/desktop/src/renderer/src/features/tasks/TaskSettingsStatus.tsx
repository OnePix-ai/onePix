import { useI18n } from "../../localization/LocaleProvider.js";

export function TaskSettingsStatus({
  displayTitle,
  outputPolicy,
  projectLabel,
  titleControl,
  projectControl,
  outputControl,
  children,
}: {
  readonly displayTitle: string;
  readonly outputPolicy: "global" | "project";
  readonly projectLabel: string;
  readonly titleControl?: React.ReactNode;
  readonly projectControl?: React.ReactNode;
  readonly outputControl?: React.ReactNode;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const TitleField = titleControl === undefined ? "div" : "label";
  const ProjectField = projectControl === undefined ? "div" : "label";
  const outputLabel = t(outputPolicy === "project"
    ? "workspace.newTask.outputProject"
    : "workspace.newTask.outputGlobal");
  return (
    <div
      aria-label={t("workspace.newTask.settings")}
      className="new-task-settings task-settings-status task-settings-row"
      role="group"
    >
      <div className="new-task-context-controls">
        <TitleField className="task-settings-row__field new-task-title-field">
          <span className="task-settings-row__label">{t("workspace.newTask.title")}</span>
          {titleControl ?? <span className="task-settings-row__value" title={displayTitle}>{displayTitle}</span>}
        </TitleField>
        <ProjectField className="task-settings-row__field new-task-project-field">
          <span className="task-settings-row__label">{t("workspace.newTask.project")}</span>
          {projectControl ?? <span className="task-settings-row__value" title={projectLabel}>{projectLabel}</span>}
        </ProjectField>
        <div className="task-settings-row__field new-task-output-field">
          <span className="task-settings-row__label">{t("workspace.newTask.output")}</span>
          {outputControl ?? <span className="task-settings-row__value" title={outputLabel}>{outputLabel}</span>}
        </div>
      </div>
      {children}
    </div>
  );
}
