import type {
  AgentPlanRequestIpcV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionDetailViewV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import {useTaskConfiguration} from "../../settings/useTaskConfiguration.js";
import {creationBudgetExpansion} from "./creation-budget.js";
import type {CreationAuthorizationV1, ManualTaskCreationDraftV1, TaskSessionId } from "@onepix/domain";
import { Folder, Globe2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { createAgentSessionRecoveryScope } from "../../hooks/useAgentSession.js";
import { useTaskSession, type TaskSessionOperation } from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { TemplateEntryRequest } from "../templates/template-entry.js";
import type { WorkspaceState } from "../workspace/workspace-state.js";
import { TaskWorkspace } from "./TaskWorkspace.js";
import { NewAgentTaskComposer } from "./NewAgentTaskComposer.js";
import { AgentTaskConversation } from "./AgentTaskConversation.js";
import { TaskSettingsStatus } from "./TaskSettingsStatus.js";
import { newTaskSessionId, newTaskSessionOperationId } from "./task-session-identities.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import type { TaskFileReferenceTarget } from "./task-file-reference.js";
import type {WorkspacePathPermissionV1} from "@onepix/agent-contracts";
import {applyInitialWorkspacePermissions} from "../workspace/initial-workspace-permissions.js";

interface NewTaskWorkspaceProps {
  readonly api: OnePixApi;
  readonly creationPreset?: TaskCreationPresetV1;
  readonly existingManualSession?: TaskSessionDetailViewV1;
  readonly initialCreationSurface?: "agent" | "direct";
  readonly initialStyleRef?: import("@onepix/domain").StyleRevisionRef;
  readonly onActiveChange?: (active: boolean) => void;
  readonly onFileReferenceTargetChange?: ((
    target: TaskFileReferenceTarget | undefined,
  ) => void) | undefined;
  readonly onTaskSessionCreated?: (taskSessionId: TaskSessionId) => void;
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
  readonly workspacePermissions?: readonly WorkspacePathPermissionV1[] | undefined;
}

export function NewTaskWorkspace({
  api,
  creationPreset,
  existingManualSession,
  initialCreationSurface,
  initialStyleRef,
  onActiveChange,
  onFileReferenceTargetChange,
  onTaskSessionCreated,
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
  workspacePermissions,
}: NewTaskWorkspaceProps): React.JSX.Element {
  const { t } = useI18n();
  const taskConfiguration=useTaskConfiguration();
  const configurationRef=useRef(taskConfiguration);
  useLayoutEffect(()=>{configurationRef.current=taskConfiguration;},[taskConfiguration]);
  const [existingAgentActive, setExistingAgentActive] = useState(false);
  const [durableFileTarget,setDurableFileTarget]=useState<TaskFileReferenceTarget>();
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
  const workspacePermissionsRef = useRef(workspacePermissions);
  useLayoutEffect(()=>{workspacePermissionsRef.current=workspacePermissions;},[workspacePermissions]);
  const manualDraftRef = useRef<ManualTaskCreationDraftV1 | undefined>(
    existingManualSession?.manual_draft,
  );
  const pendingManualSessionRef = useRef<TaskSessionId | undefined>(
    existingManualSession?.task_session_id,
  );
  const durableTasksEnabled = onTaskSessionCreated !== undefined;
  useLayoutEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);
  const apiForWorkspace = useMemo(
    () => scopedOnePixApi(
      api,
      () => workspaceRef.current,
      durableTasksEnabled ? {
        draft: () => manualDraftRef.current,
        workspacePermissions:()=>workspacePermissionsRef.current,
        creationAuthorization:()=>{
          const settings=configurationRef.current;
          if(!settings.ready||!settings.configuration)throw Error("Task settings unavailable");
          return {schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard","asset-based","digital-human","image-to-video","action-transfer","audio-transcription","creation.compose","asset-preparation","short-drama","series-production"],budget:{max_calls:settings.configuration.max_calls,cost_policy:settings.configuration.cost_policy}};
        },
        ...(existingManualSession === undefined ? {} : { existing: existingManualSession }),
        persisted: (taskSessionId) => {
          pendingManualSessionRef.current = taskSessionId;
        },
      } : undefined,
    ),
    [api, durableTasksEnabled, existingManualSession],
  );
  const creationReady = utilityReady && !projectUnavailable &&
    !selection.reconfirmOutput && selection.display_title.trim().length > 0;
  const openPersistedManualTask = (): void => {
    const taskSessionId = pendingManualSessionRef.current;
    if (taskSessionId === undefined) return;
    pendingManualSessionRef.current = undefined;
    onTaskSessionCreated?.(taskSessionId);
  };

  const editableContextControls = (
    <TaskSettingsStatus
      displayTitle={selection.display_title.trim() || t("workspace.newTask.untitled")}
      outputPolicy={selection.output_policy}
      projectLabel={selectedProject?.display_name ?? t("workspace.newTask.summaryNoProject")}
      titleControl={(
        <input
          aria-label={t("workspace.newTask.title")}
          disabled={selection.locked}
          maxLength={256}
          onChange={(event) => onTitleChanged(event.currentTarget.value)}
          value={selection.display_title}
        />
      )}
      projectControl={(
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
      )}
      outputControl={(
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
              title={t("workspace.newTask.outputProject")}
              type="button"
            >
              <Folder aria-hidden="true" size={15} />
              <span>{t("workspace.newTask.outputProject")}</span>
            </button>
          )}
          <button
            aria-checked={selection.output_policy === "global"}
            disabled={selection.locked}
            onClick={() => onOutputSelected("global")}
            role="radio"
            title={t("workspace.newTask.outputGlobal")}
            type="button"
          >
            <Globe2 aria-hidden="true" size={15} />
            <span>{t("workspace.newTask.outputGlobal")}</span>
          </button>
        </div>
      )}
    >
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
    </TaskSettingsStatus>
  );
  const contextControls = existingManualSession === undefined
    ? editableContextControls
    : (
      <TaskSettingsStatus
        displayTitle={selection.display_title.trim() || t("workspace.newTask.untitled")}
        outputPolicy={selection.output_policy}
        projectLabel={selectedProject?.display_name ??
          existingManualSession.project_id ?? t("workspace.newTask.summaryNoProject")}
      />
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
        {...(initialStyleRef ? { initialStyleRef } : {})}
        {...(creationPreset === undefined ? {} : { creationPreset })}
        contextControls={contextControls}
        defaultCreationSurface="agent"
        durableAgentActive={existingAgentActive}
        durableAgentFileReferenceTarget={durableFileTarget}
        {...(initialCreationSurface === undefined ? {} : {initialCreationSurface})}
        {...(existingManualSession?.manual_draft === undefined
          ? {}
          : { initialManualDraft: existingManualSession.manual_draft })}
        {...(onTaskSessionCreated === undefined ? {} : { durableAgentComposer: (
          existingManualSession ? <ExistingManualTaskComposer
            api={api}
            taskSessionId={existingManualSession.task_session_id}
            onActiveChange={setExistingAgentActive}
            onFileReferenceTargetChange={setDurableFileTarget}
            onOpened={onTaskSessionCreated}
            utilityReady={creationReady}
          /> : <NewAgentTaskComposer
            api={api}
            contextControls={contextControls}
            {...(initialStyleRef ? { initialStyleRef } : {})}
            onCreated={onTaskSessionCreated}
            utilityReady={creationReady}
            workspace={workspace}
            workspacePermissions={workspacePermissions}
            onActiveChange={setExistingAgentActive}
            onFileReferenceTargetChange={setDurableFileTarget}
          />
        ) })}
        onActiveChange={(active) => {
          if (active && !selection.locked) onWorkspaceLocked();
          onActiveChange?.(active);
        }}
        onDirectStarted={openPersistedManualTask}
        onFileReferenceTargetChange={onFileReferenceTargetChange}
        onPlanningDraftChange={(draft) => {
          manualDraftRef.current = draft;
        }}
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

function ExistingManualTaskComposer({api, taskSessionId, onActiveChange, onOpened, utilityReady,onFileReferenceTargetChange}: {
  readonly api: OnePixApi;
  readonly taskSessionId: TaskSessionId;
  readonly onActiveChange: (active: boolean) => void;
  readonly onOpened: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly onFileReferenceTargetChange?:((target:TaskFileReferenceTarget|undefined)=>void)|undefined;
}) {
  const {t} = useI18n();
  const state = useTaskSession(api.taskSession, taskSessionId, utilityReady, api.task);
  const active = state.operation !== undefined || state.detail?.phase === "running" || (state.detail?.phase === "planning" && state.detail.planning_status !== "recovery_required");
  useEffect(() => {onActiveChange(active);}, [active, onActiveChange]);
  useEffect(() => () => onActiveChange(false), [onActiveChange]);
  const run = useCallback(async (operation: Exclude<TaskSessionOperation, "loading">, action: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>) => {
    const result = await state.run(operation, action);
    if (result?.kind === "agent") onOpened(result.task_session_id);
    return result;
  }, [onOpened, state.run]);
  const error = state.error ? <p role="alert">{t(state.detail ? "taskSession.error.operation" : "taskSession.error.load")} ({state.error.code})
    {state.error.retryable ? <button className="secondary-button" type="button" onClick={() => void state.refresh()}>{t("common.retry")}</button> : null}</p> : undefined;
  if (!state.detail) return error ?? <p role="status">{t("taskSession.loading")}</p>;
  return <>
    {error}
    <AgentTaskConversation onFileReferenceTargetChange={onFileReferenceTargetChange} onOpenTaskSession={onOpened} api={api} detail={state.detail} utilityReady={utilityReady} run={run}
      {...(state.operation === undefined ? {} : {operation: state.operation})}
      {...(state.streamingReply === undefined ? {} : {streamingReply: state.streamingReply})}/>
  </>;
}

export function scopedOnePixApi(
  api: OnePixApi,
  workspace: TaskWorkspaceSelectionV1 | (() => TaskWorkspaceSelectionV1),
  manual?: {
    readonly draft: () => ManualTaskCreationDraftV1 | undefined;
    readonly creationAuthorization?:()=>CreationAuthorizationV1;
    readonly existing?: TaskSessionDetailViewV1;
    readonly persisted: (taskSessionId: TaskSessionId) => void;
    readonly workspacePermissions?: ()=>readonly WorkspacePathPermissionV1[]|undefined;
  },
): WorkspaceScopedOnePixApi {
  const currentWorkspace = typeof workspace === "function"
    ? (): TaskWorkspaceSelectionV1 => Object.freeze({ ...workspace() })
    : (() => {
      const immutableWorkspace = Object.freeze({ ...workspace });
      return (): TaskWorkspaceSelectionV1 => immutableWorkspace;
    })();
  let manualSession: Awaited<ReturnType<OnePixApi["taskSession"]["createManual"]>> | undefined =
    manual?.existing;
  let pendingWorkspacePermissions: readonly WorkspacePathPermissionV1[]|undefined;
  const ensureManualSession = async (creationAuthorization=manual?.creationAuthorization?.()) => {
    const draft = manual?.draft();
    if (manual === undefined || draft === undefined) return undefined;
    if (manualSession === undefined) {
      const selection = currentWorkspace();
      pendingWorkspacePermissions=structuredClone(manual.workspacePermissions?.());
      manualSession = await api.taskSession.createManual({
        display_title: selection.display_title,
        ...(creationAuthorization?{creation_authorization:creationAuthorization}:{}),
        draft,
        idempotency_key: newTaskSessionOperationId(),
        output_policy: selection.output_policy,
        ...(selection.project_id === undefined ? {} : { project_id: selection.project_id }),
        schema_version: 1,
        task_session_id: newTaskSessionId(),
      });
      await applyInitialWorkspacePermissions(api.project,manualSession.task_session_id,pendingWorkspacePermissions);
      pendingWorkspacePermissions=undefined;
      manual.persisted(manualSession.task_session_id);
      return manualSession;
    }
    await applyInitialWorkspacePermissions(api.project,manualSession.task_session_id,pendingWorkspacePermissions);
    if(pendingWorkspacePermissions){pendingWorkspacePermissions=undefined;manual.persisted(manualSession.task_session_id);}
    if (JSON.stringify(manualSession.manual_draft) !== JSON.stringify(draft)) {
      const current = await api.taskSession.get({
        schema_version: 1,
        task_session_id: manualSession.task_session_id,
      });
      // Run publication advances metadata independently of the draft being edited.
      // Refresh that revision only when the original editable state still matches.
      if (manualEditBaseline(current) !== manualEditBaseline(manualSession)) {
        throw Error("task_session_edit_conflict");
      }
      manualSession = await api.taskSession.update({
        draft,
        expected_revision: current.revision,
        idempotency_key: newTaskSessionOperationId(),
        schema_version: 1,
        task_session_id: manualSession.task_session_id,
      });
    }
    if(creationAuthorization){
      const current=await api.taskSession.get({schema_version:1,task_session_id:manualSession.task_session_id});
      if(manualEditBaseline(current)!==manualEditBaseline(manualSession))throw Error("task_session_edit_conflict");
      manualSession=current;
      const expansion=creationBudgetExpansion(current,creationAuthorization.budget);
      if(expansion)manualSession=await api.taskSession.creationBudgetExpand({schema_version:1,task_session_id:current.task_session_id,operation_id:newTaskSessionOperationId(),expected_revision:current.creation!.aggregate_revision,expected_allowance_version:current.creation_parent_allowance!.version,...expansion});
    }
    return manualSession;
  };
  const linkRun = async (taskId: Parameters<OnePixApi["task"]["cancel"]>[0]) => {
    const session = manualSession;
    if (session === undefined) return;
    const request = {
      expected_revision: session.revision,
      idempotency_key: newTaskSessionOperationId(),
      run_task_id: taskId,
      schema_version: 1,
      task_session_id: session.task_session_id,
    } as const;
    try {
      manualSession = await api.taskSession.update(request);
    } catch (error) {
      if (!isRetryableTaskSessionError(error)) throw error;
      try {
        manualSession = await api.taskSession.update(request);
      } catch (retryError) {
        if (!isRetryableTaskSessionError(retryError)) throw retryError;
        let reconciled: Awaited<ReturnType<OnePixApi["taskSession"]["get"]>>;
        try {
          reconciled = await api.taskSession.get({
            schema_version: 1,
            task_session_id: session.task_session_id,
          });
        } catch (reconcileError) {
          if (isRetryableTaskSessionError(reconcileError)) return;
          throw reconcileError;
        }
        if (!reconciled.runs.some((run) => run.task_id === taskId)) throw retryError;
        manualSession = reconciled;
      }
    }
  };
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
      start: async (input) => {
        if (manual === undefined) return api.batch.start(input, currentWorkspace());
        const creationAuthorization=manual.creationAuthorization?.();
        const session=await ensureManualSession(creationAuthorization);
        const started=creationAuthorization===undefined?api.batch.start(input,currentWorkspace(),session?.task_session_id):api.batch.start(input,currentWorkspace(),session?.task_session_id,creationAuthorization);
        const accepted=await started;
        try {
          await linkRun(accepted.batch_id);
          return accepted;
        } catch (error) {
          await api.batch.cancel(accepted.batch_id).catch(() => undefined);
          throw error;
        }
      },
    },
    task: {
      ...api.task,
      start: async (taskId, input) => {
        if (manual === undefined) return api.task.start(taskId, input, currentWorkspace());
        const creationAuthorization=manual.creationAuthorization?.();
        const session = await ensureManualSession(creationAuthorization);
        return creationAuthorization===undefined?api.task.start(taskId,input,currentWorkspace(),session?.task_session_id):api.task.start(taskId,input,currentWorkspace(),session?.task_session_id,creationAuthorization);
      },
    },
  };
}

function manualEditBaseline(session: TaskSessionDetailViewV1): string {
  return JSON.stringify({
    agent_composition: session.agent_composition,
    display_title: session.display_title,
    kind: session.kind,
    manual_draft: session.manual_draft,
    mode: session.creation?.requested_mode ?? session.creation?.current_mode ?? "direct",
    output_policy: session.output_policy,
    project_id: session.project_id,
    task_session_id: session.task_session_id,
  });
}

function isRetryableTaskSessionError(error: unknown): boolean {
  return error !== null && typeof error === "object" &&
    Reflect.get(error, "retryable") === true;
}
