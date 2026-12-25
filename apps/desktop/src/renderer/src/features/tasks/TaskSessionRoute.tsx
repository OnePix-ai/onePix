import type { DraftMessageImage } from "./MessageImages.js";
import {ProductionWorkDetails} from "./ProductionWorkDetails.js";
import {ProductionAssessmentDetails} from "./ProductionAssessmentDetails.js";
import type { TaskCreationPresetV1, TaskSessionDetailViewV1, WorkspaceFileScopeV1 } from "@onepix/contracts";
import type { ManagedReference, TaskId, TaskSessionId } from "@onepix/domain";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useTaskSession } from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentTaskConversation } from "./AgentTaskConversation.js";
import { CopyableTaskId } from "./CopyableTaskId.js";
import { ManualTaskEditor } from "./ManualTaskEditor.js";
import type {TaskFileReferenceTarget} from "./task-file-reference.js";

export function TaskSessionRoute({
  api,
  onChanged,
  onDetailChange,
  onEditManual,
  onLocateOutput,
  taskSessionId,
  utilityReady,onOpenTaskSession,onOpenResource,
  onFileReferenceTargetChange,
  incomingVideoFeedback,onVideoFeedbackAccepted,
  workflowCatalogRevision = 0,
}: {
  readonly api: OnePixApi;
  readonly onChanged?: (revision: number) => void;
  readonly onDetailChange?: (
    taskSessionId: TaskSessionId,
    detail: TaskSessionDetailViewV1 | undefined,
  ) => void;
  readonly onEditManual?: (
    detail: TaskSessionDetailViewV1,
    preset: TaskCreationPresetV1 | undefined,
    surface?: "agent" | "direct",
  ) => void;
  readonly onLocateOutput?: ((taskId: TaskId, scope: WorkspaceFileScopeV1) => void) | undefined;
  readonly taskSessionId: TaskSessionId;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision?: number;
  readonly onOpenTaskSession?:((id:string)=>void)|undefined;
  readonly onOpenResource?:((reference:ManagedReference)=>void)|undefined;
  readonly incomingVideoFeedback?: DraftMessageImage | undefined;
  readonly onVideoFeedbackAccepted?: (()=>void) | undefined;
  readonly onFileReferenceTargetChange?:((target:TaskFileReferenceTarget|undefined)=>void)|undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const [manualConversationOwner,setManualConversationOwner]=useState<TaskSessionId>();
  const [traceHost, setTraceHost] = useState<HTMLDivElement | null>(null);
  useEffect(()=>setManualConversationOwner(undefined),[taskSessionId]);
  const state = useTaskSession(api.taskSession, taskSessionId, utilityReady, api.task);
  const revision = state.detail?.revision;
  const publishedDetail = state.detail?.task_session_id === taskSessionId
    ? state.detail
    : undefined;
  useEffect(() => {
    if (revision !== undefined) onChanged?.(revision);
  }, [onChanged, revision]);
  useEffect(() => {
    onDetailChange?.(taskSessionId, publishedDetail);
  }, [onDetailChange, publishedDetail, taskSessionId]);
  const visibleDetail = publishedDetail ?? (state.loadingDetail?.task_session_id === taskSessionId ? state.loadingDetail : undefined);
  if (visibleDetail === undefined) {
    return (
      <section className="task-session-route task-session-route--state">
        {state.error === undefined ? (
          <p role="status">{t("taskSession.loading")}</p>
        ) : (
          <div role="alert">
            <AlertCircle aria-hidden="true" size={18} />
            <p>{t("taskSession.error.load")} ({state.error.code})</p>
            {state.error.retryable ? (
              <button className="secondary-button" onClick={() => void state.refresh()} type="button">
                <RefreshCw aria-hidden="true" size={16} />{t("common.retry")}
              </button>
            ) : null}
          </div>
        )}
      </section>
    );
  }
  const detail = visibleDetail;
  const outputTaskId = publishedDetail?.output_owner_task_id;
  const outputProjectId = publishedDetail?.project_id;
  const outputOwnerKind = publishedDetail?.output_owner_scope ?? (outputProjectId === undefined ? "global" : "project");
  const outputScope: WorkspaceFileScopeV1 | undefined = outputOwnerKind === "global"
    ? { kind: "global" }
    : outputProjectId === undefined ? undefined : { kind: "project", project_id: outputProjectId };
  const outputRoot = outputProjectId !== undefined && outputOwnerKind === "global"
    ? `${t("workspace.files.globalRoot")} / ` : "";
  const episodeVersions = detail.series_episode_versions ?? [];
  const episodeDelivery = detail.series_episode_adoption?.kind === "episode" && !detail.creation_history
    ? detail.series_episode_adoption
    : undefined;
  const parentTaskSession = episodeDelivery?.parent_task_session_id ?? episodeDelivery?.candidate?.parent_task_session_id;
  const deliveredEpisode = episodeDelivery?.candidate?.status === "adopted" ? episodeDelivery.candidate : undefined;
  const deliveredRun = deliveredEpisode && detail.runs.find(run => run.task_id === deliveredEpisode.task_id);
  const openParent = parentTaskSession && onOpenTaskSession ? () => onOpenTaskSession(parentTaskSession) : undefined;
  const editableEpisode = episodeVersions.length > 0 && detail.creation_document?.work_kind === "video" &&
    detail.creation !== undefined && detail.creation_history === undefined;
  const canOpenManualConversation = detail.kind === "manual" && detail.manual_draft === undefined &&
    detail.creation !== undefined && detail.creation_history === undefined;
  const showConversation = detail.kind === "agent" || editableEpisode ||
    (canOpenManualConversation && manualConversationOwner === detail.task_session_id);
  const editManual = async (current: TaskSessionDetailViewV1, surface: "agent" | "direct") => {
    let preset: TaskCreationPresetV1 | undefined;
    for (const linked of [...current.runs].reverse()) {
      try {
        const history = await api.history.get(linked.task_id);
        if (history.creation_preset !== undefined) {preset = history.creation_preset; break;}
      } catch {
        // The original editable draft remains available when its provider preset cannot be read.
      }
    }
    onEditManual?.(current, preset, surface);
  };
  const latestConversationEvent = detail.conversation.at(-1);
  const failureOwnedByConversation = state.error?.operation==="sending" && detail.kind === "agent" &&
    latestConversationEvent?.payload.type === "assistant.failure" && latestConversationEvent.sequence > (state.error.afterSequence ?? -1);
  return (
    <section
      className={`task-session-route task-session-route--${showConversation ? "agent" : "manual"}`}
      data-task-session-id={taskSessionId}
    >
      <header className="task-session-header">
        <p className="section-kicker">{t(detail.kind === "agent" ? "taskSession.kind.agent" : "taskSession.kind.manual")}</p>
        <div className="task-session-header__title-row">
          <h2 tabIndex={-1} title={detail.display_title}>{detail.display_title}</h2>
          <div className="task-session-header__actions">
            {onOpenTaskSession && episodeVersions.length > 1 ? (
              <select
                aria-label={t("taskSession.seriesEpisodeVersion")}
                className="task-session-header__episode-version"
                onChange={event => onOpenTaskSession(event.currentTarget.value)}
                value={detail.task_session_id}
              >
                {episodeVersions.map(({ task_session_id }, index) => (
                  <option key={task_session_id} value={task_session_id}>
                    {t("taskSession.runs.version", { ordinal: index + 1 })}
                  </option>
                )).reverse()}
              </select>
            ) : null}
            <span className={`task-session-phase task-session-phase--${detail.phase}`}>
              {detail.creation?.recoverable_status.code === "execution_result_unknown"
                ? t("creation.process.action.unknown") : t(`taskSession.phase.${detail.phase}`)}
            </span>
          </div>
        </div>
        {outputTaskId !== undefined || showConversation ? (
          <div className="task-session-header__meta">
            {outputTaskId === undefined ? null : <CopyableTaskId
              key={outputTaskId} taskId={outputTaskId} outputFolder={`${outputRoot}onepix-output/${outputTaskId}`}
              onLocate={onLocateOutput && outputScope ? () => onLocateOutput(outputTaskId, outputScope) : undefined}
            />}
            {showConversation && <div className="task-session-header__trace" ref={setTraceHost} />}
          </div>
        ) : null}
      </header>
      {state.loadingDetail !== undefined ? <p role="status">{t("taskSession.loading")}</p> : null}
      {state.error?.code === "refresh_required" ? (
        <p className="inline-error" role="alert">
          最新状态读取失败；已保存的操作不会重复执行。
          <button className="secondary-button" onClick={() => void state.refresh()} type="button">重新读取状态</button>
        </p>
      ) : state.error === undefined || failureOwnedByConversation ? null : (
        <p className="inline-error" role="alert">
          {t("taskSession.error.operation")} ({state.error.code})
        </p>
      )}
      {detail.persistence_warning ? (
        <p className="inline-error" role="alert">{t("taskSession.persistenceWarning")}</p>
      ) : null}
      {deliveredEpisode || openParent ? (
        <div className="series-episode-delivery-status">
          {deliveredRun ? <span className="quiet-text">{t("taskSession.runs.version", { ordinal: deliveredRun.ordinal })}</span> : null}
          {deliveredEpisode ? <span role="status">{t("creation.series.episodeDelivered")}</span> : null}
          {openParent ? <button className="secondary-button" type="button" onClick={openParent}>{t("creation.series.openParent")}</button> : null}
        </div>
      ) : null}
      {showConversation ? (
        <AgentTaskConversation
          traceHost={traceHost}
          progress={state.progress}
          incomingVideoFeedback={incomingVideoFeedback}
          onVideoFeedbackAccepted={onVideoFeedbackAccepted}
          onOpenResource={onOpenResource}
          onOpenTaskSession={onOpenTaskSession}
          api={api}
          detail={detail}
          {...(state.operation === undefined ? {} : { operation: state.operation })}
          run={state.run}
          {...(state.streamingReply === undefined ? {} : {
            streamingReply: state.streamingReply,
          })}
          utilityReady={utilityReady}
          workflowCatalogRevision={workflowCatalogRevision}
          onFileReferenceTargetChange={onFileReferenceTargetChange}
        />
      ) : (
        <>
        {detail.creation_production?<ProductionWorkDetails api={api.taskSession} detail={detail} onOpenTaskSession={onOpenTaskSession}/>:null}
        <ProductionAssessmentDetails api={api.taskSession} detail={detail} busy={state.operation!==undefined} apply={action=>{void state.run("updating",action);}}/>
        <ManualTaskEditor
          api={api}
          detail={detail}
          {...(detail.manual_draft?.kind !== "batch" || detail.runs.at(-1) === undefined
            ? {}
            : {
              onCancelLatestRun: async (current: TaskSessionDetailViewV1) => {
                await api.batch.cancel(detail.runs.at(-1)!.task_id);
                return current;
              },
            })}
          {...(onEditManual === undefined ? {} : {
            onEditAndRerun: (current: TaskSessionDetailViewV1) => editManual(current, "direct"),
          })}
          {...(state.operation === undefined ? {} : { operation: state.operation })}
          run={state.run}
        />
        {canOpenManualConversation ? (
          <div className="task-session-composer-actions">
            <button
              className="secondary-button"
              disabled={!publishedDetail || !utilityReady || state.operation !== undefined || detail.phase === "running" || detail.phase === "planning"}
              onClick={() => setManualConversationOwner(detail.task_session_id)}
              type="button"
            >
              {t("taskSession.manual.conversationEdit")}
            </button>
          </div>
        ) : null}
        </>
      )}
    </section>
  );
}
