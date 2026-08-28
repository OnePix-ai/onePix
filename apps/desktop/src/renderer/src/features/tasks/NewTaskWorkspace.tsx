import type {
  AgentPlanRequestIpcV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import { ChevronDown, Folder, Globe2, Settings2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { createAgentSessionRecoveryScope } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { TemplateEntryRequest } from "../templates/template-entry.js";
import type { WorkspaceState } from "../workspace/workspace-state.js";
import { TaskWorkspace } from "./TaskWorkspace.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import type { TaskFileReferenceTarget } from "./task-file-reference.js";

interface NewTaskWorkspaceProps {
  readonly api: OnePixApi;
  readonly creationPreset?: TaskCreationPresetV1;
  readonly onActiveChange?: (active: boolean) => void;
  readonly onFileReferenceTargetChange?: ((
    target: TaskFileReferenceTarget | undefined,
  ) => void) | undefined;
  readonly onOpenTemplates?: (() => void) | undefined;
  readonly onOutputSelected: (output: "global" | "project") => void;
  readonly onProjectCleared: () => void;
  readonly onProjectSelected: (projectId: RendererProjectSummaryV1["project_id"]) => void;
  readonly onTitleChanged: (title: string) => void;
  readonly onWorkspaceLocked: () => void;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly selection: WorkspaceState["newTask"];
  readonly templateEntry?: TemplateEntryRequest;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

export function NewTaskWorkspace({
  api,
  creationPreset,
  onActiveChange,
  onFileReferenceTargetChange,
  onOpenTemplates,
  onOutputSelected,
  onProjectCleared,
  onProjectSelected,
  onTitleChanged,
  onWorkspaceLocked,
  projects,
  selection,
  templateEntry,
  utilityReady,
  workflowCatalogRevision,
}: NewTaskWorkspaceProps): React.JSX.Element {
  const { t } = useI18n();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const agentSessionRecoveryScope = useMemo(
    () => createAgentSessionRecoveryScope(),
    [selection.draftRevision],
  );
  const selectedProject = selection.project_id === undefined
    ? undefined
    : projects.find(({ project_id }) => project_id === selection.project_id);
  const projectUnavailable = selection.project_id !== undefined &&
    selectedProject?.availability !== "available";
  const workspace = useMemo<TaskWorkspaceSelectionV1>(() => ({
    display_title: selection.display_title,
    output_policy: selection.output_policy,
    ...(selection.project_id === undefined ? {} : { project_id: selection.project_id }),
  }), [selection.display_title, selection.output_policy, selection.project_id]);
  const workspaceRef = useRef(workspace);
  useLayoutEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);
  const apiForWorkspace = useMemo(
    () => scopedOnePixApi(api, () => workspaceRef.current),
    [api],
  );
  const creationReady = utilityReady && !projectUnavailable &&
    !selection.reconfirmOutput && selection.display_title.trim().length > 0;

  const contextControls = (
    <div className="new-task-settings collapsible-settings">
      <button
        aria-controls="new-task-settings-panel"
        aria-expanded={settingsOpen}
        aria-label={t("workspace.newTask.settings")}
        className="new-task-settings-summary collapsible-settings__summary"
        onClick={() => setSettingsOpen((open) => !open)}
        type="button"
      >
        <span className="new-task-settings-heading collapsible-settings__heading">
          <Settings2 aria-hidden="true" size={15} />
          {t("workspace.newTask.settings")}
        </span>
        <span className="new-task-settings-chips collapsible-settings__chips">
          <span>{selection.display_title.trim() || t("workspace.newTask.untitled")}</span>
          <span>{selectedProject?.display_name ?? t("workspace.newTask.summaryNoProject")}</span>
          <span>{selection.output_policy === "project"
            ? t("workspace.newTask.outputProject")
            : t("workspace.newTask.outputGlobal")}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="new-task-settings-chevron collapsible-settings__chevron"
          size={16}
        />
      </button>
      <div
        className="new-task-context-controls collapsible-settings__panel"
        hidden={!settingsOpen}
        id="new-task-settings-panel"
      >
        <label className="compact-field new-task-title-field">
          <span>{t("workspace.newTask.title")}</span>
          <input
            aria-label={t("workspace.newTask.title")}
            disabled={selection.locked}
            maxLength={256}
            onChange={(event) => onTitleChanged(event.currentTarget.value)}
            value={selection.display_title}
          />
        </label>
        <label className="compact-field new-task-project-field">
          <span>{t("workspace.newTask.project")}</span>
          <select
            aria-label={t("workspace.newTask.project")}
            disabled={selection.locked}
            onChange={(event) => {
              const projectId = event.currentTarget.value;
              if (projectId.length === 0) {
                onProjectCleared();
                return;
              }
              onProjectSelected(projectId as RendererProjectSummaryV1["project_id"]);
              const next = projects.find(({ project_id }) => project_id === projectId);
              if (next?.availability !== "available") onOutputSelected("global");
            }}
            value={selection.project_id ?? ""}
          >
            <option value="">{t("workspace.newTask.noProject")}</option>
            {projects.map((project) => (
              <option key={project.project_id} value={project.project_id}>
                {project.display_name}
                {project.availability === "available"
                  ? ""
                  : ` · ${t("workspace.project.unavailable")}`}
              </option>
            ))}
          </select>
        </label>
        <div className="compact-field new-task-output-field">
          <span>{t("workspace.newTask.output")}</span>
          <div
            aria-label={t("workspace.newTask.output")}
            className="segmented-control new-task-output-control"
            role="radiogroup"
          >
            {selection.project_id === undefined ? null : (
              <button
                aria-checked={selection.output_policy === "project"}
                disabled={selection.locked || projectUnavailable}
                onClick={() => onOutputSelected("project")}
                role="radio"
                type="button"
              >
                <Folder aria-hidden="true" size={15} />
                {t("workspace.newTask.outputProject")}
              </button>
            )}
            <button
              aria-checked={selection.output_policy === "global"}
              disabled={selection.locked}
              onClick={() => onOutputSelected("global")}
              role="radio"
              type="button"
            >
              <Globe2 aria-hidden="true" size={15} />
              {t("workspace.newTask.outputGlobal")}
            </button>
          </div>
        </div>
      </div>
      {projectUnavailable ? (
        <p className="new-task-context-warning" role="status">
          {t("workspace.newTask.projectUnavailable")}
        </p>
      ) : selection.reconfirmOutput ? (
        <p className="new-task-context-warning" role="status">
          {t("workspace.newTask.reconfirm")}
        </p>
      ) : creationPreset === undefined ? null : (
        <p className="new-task-context-warning" role="status">
          {t("workspace.newTask.similarNotice")}
        </p>
      )}
    </div>
  );

  return (
    <section
      aria-label={t("workspace.newTask")}
      className="new-task-workspace"
      id="tasks"
    >
      <TaskWorkspace
        agentWorkspace={workspace}
        agentSessionRecoveryScope={agentSessionRecoveryScope}
        api={apiForWorkspace}
        {...(creationPreset === undefined ? {} : { creationPreset })}
        contextControls={contextControls}
        defaultCreationSurface="agent"
        onActiveChange={(active) => {
          if (active && !selection.locked) onWorkspaceLocked();
          onActiveChange?.(active);
        }}
        onFileReferenceTargetChange={onFileReferenceTargetChange}
        onOpenTemplates={onOpenTemplates}
        {...(selection.project_id === undefined ? {} : { projectId: selection.project_id })}
        recoverAgentSession={selection.draftRevision === 0}
        {...(templateEntry === undefined ? {} : { templateEntry })}
        key={`${selection.draftRevision}:${creationPreset?.source_task_id ?? "fresh"}`}
        utilityReady={creationReady}
        workflowCatalogRevision={workflowCatalogRevision}
      />
    </section>
  );
}

export function scopedOnePixApi(
  api: OnePixApi,
  workspace: TaskWorkspaceSelectionV1 | (() => TaskWorkspaceSelectionV1),
): WorkspaceScopedOnePixApi {
  const currentWorkspace = typeof workspace === "function"
    ? (): TaskWorkspaceSelectionV1 => Object.freeze({ ...workspace() })
    : (() => {
      const immutableWorkspace = Object.freeze({ ...workspace });
      return (): TaskWorkspaceSelectionV1 => immutableWorkspace;
    })();
  return {
    ...api,
    agent: {
      ...api.agent,
      plan: (request: AgentPlanRequestIpcV1) => api.agent.plan({
        ...request,
        workspace: currentWorkspace(),
      }),
    },
    batch: {
      ...api.batch,
      start: (input) => api.batch.start(input, currentWorkspace()),
    },
    task: {
      ...api.task,
      start: (taskId, input) => api.task.start(
        taskId,
        input,
        currentWorkspace(),
      ),
    },
  };
}
