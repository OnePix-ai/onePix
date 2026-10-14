import { ContinueCreationIntent } from "./ContinueCreationIntent.js";
import type { TaskCreationPresetV1, TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useEffect } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useTaskSession } from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentTaskConversation } from "./AgentTaskConversation.js";
import { ManualTaskEditor } from "./ManualTaskEditor.js";

export function TaskSessionRoute({
  api,
  onChanged,
  onDetailChange,
  onEditManual,
  taskSessionId,
  utilityReady,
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
  ) => void;
  readonly taskSessionId: TaskSessionId;
  readonly utilityReady: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const state = useTaskSession(api.taskSession, taskSessionId, utilityReady);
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
  if (state.detail === undefined) {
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
  const detail = state.detail;
  const latestConversationEvent = detail.conversation.at(-1);
  const failureOwnedByConversation = detail.kind === "agent" &&
    latestConversationEvent?.payload.type === "assistant.failure";
  return (
    <section
      className={`task-session-route task-session-route--${detail.kind}`}
      data-task-session-id={taskSessionId}
    >
      <header className="task-session-header">
        <div>
          <p className="section-kicker">{t(detail.kind === "agent" ? "taskSession.kind.agent" : "taskSession.kind.manual")}</p>
          <h2 tabIndex={-1}>{detail.display_title}</h2>
        </div>
        <span className={`task-session-phase task-session-phase--${detail.phase}`}>
          {t(`taskSession.phase.${detail.phase}`)}
        </span>
      </header>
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
      {detail.kind === "agent" ? (
        <AgentTaskConversation
          api={api}
          detail={detail}
          {...(state.operation === undefined ? {} : { operation: state.operation })}
          run={state.run}
          {...(state.streamingReply === undefined ? {} : {
            streamingReply: state.streamingReply,
          })}
          utilityReady={utilityReady}
        />
      ) : (
        <>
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
            onEditAndRerun: async (current: TaskSessionDetailViewV1) => {
              let preset: TaskCreationPresetV1 | undefined;
              for (const linked of [...current.runs].reverse()) {
                try {
                  const history = await api.history.get(linked.task_id);
                  if (history.creation_preset !== undefined) {
                    preset = history.creation_preset;
                    break;
                  }
                } catch {
                  // The saved draft can still reopen using current model defaults.
                }
              }
              onEditManual(current, preset);
            },
          })}
          {...(state.operation === undefined ? {} : { operation: state.operation })}
          run={state.run}
        />
        {detail.runs.length&&detail.creation?<ContinueCreationIntent api={api} detail={detail} busy={state.operation!==undefined||detail.phase==="running"} run={action=>state.run("sending",action)}/>:null}
        </>
      )}
    </section>
  );
}
