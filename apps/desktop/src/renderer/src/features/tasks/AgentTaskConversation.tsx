import type { AgentPlanSummaryV1, TaskSessionDetailViewV1 } from "@onepix/contracts";
import { Bot, LoaderCircle, Send, Sparkles, Square } from "lucide-react";
import { useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import type { TaskSessionOperation } from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";

export function AgentTaskConversation({
  api,
  detail,
  operation,
  run,
}: {
  readonly api: Pick<OnePixApi, "taskSession">;
  readonly detail: TaskSessionDetailViewV1;
  readonly operation?: TaskSessionOperation;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const busy = operation !== undefined;
  const processEvents = detail.conversation.filter((event) =>
    event.payload.type === "process.activity"
  );
  const invoke = (
    nextOperation: Exclude<TaskSessionOperation, "loading">,
    method: (revision: number) => Promise<TaskSessionDetailViewV1>,
  ) => run(nextOperation, (current) => method(current.revision));

  const send = async (): Promise<void> => {
    const text = message.trim();
    if (text.length === 0) return;
    setMessage("");
    const result = await invoke("sending", (revision) => api.taskSession.send({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      message: text,
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
    if (result === undefined) setMessage(text);
  };

  return (
    <section className="task-session-conversation" aria-label={t("agent.conversation.label")}>
      {processEvents.length === 0 ? null : (
        <details className="task-session-process">
          <summary>{t("taskSession.process.summary", { count: processEvents.length })}</summary>
          <ul>
            {processEvents.map((event) => event.payload.type === "process.activity" ? (
              <li key={event.event_id}>
                <span>{t(`taskSession.process.${event.payload.kind}`)}</span>
                <strong>{event.payload.item_count}</strong>
              </li>
            ) : null)}
          </ul>
        </details>
      )}
      <div className="task-session-timeline" role="log" aria-live="polite">
        {detail.conversation.map((event) => event.payload.type === "user.message" ? (
          <article className="agent-message agent-message--user" key={event.event_id}>
            <div className="agent-message-bubble"><p>{event.payload.message}</p></div>
          </article>
        ) : event.payload.type === "assistant.reply" ? (
          <article className="agent-message agent-message--assistant" key={event.event_id}>
            <span aria-hidden="true" className="agent-message-avatar"><Bot size={18} /></span>
            <div className="agent-message-bubble"><p>{event.payload.message}</p></div>
          </article>
        ) : event.payload.type === "system.notice" ? (
          <article className="agent-message agent-message--assistant" key={event.event_id}>
            <span aria-hidden="true" className="agent-message-avatar"><Bot size={18} /></span>
            <div className="agent-message-bubble">
              <p role="alert">
                {t(`taskSession.notice.${event.payload.notice}`)}
                {event.payload.code === undefined ? null : <> (<code>{event.payload.code}</code>)</>}
              </p>
            </div>
          </article>
        ) : null)}
        {operation === undefined ? null : (
          <p className="task-session-operation" role="status">
            <LoaderCircle aria-hidden="true" className="spin" size={16} />
            {t(`taskSession.operation.${operation}`)}
          </p>
        )}
      </div>
      {detail.plan === undefined ? null : (
        <TaskSessionPlanReview
          busy={busy}
          interactive={detail.phase === "awaiting_approval"}
          onApprove={() => void invoke("approving", (revision) => api.taskSession.approve({
            expected_revision: revision,
            idempotency_key: newTaskSessionOperationId(),
            schema_version: 1,
            task_session_id: detail.task_session_id,
          }))}
          onReject={() => void invoke("rejecting", (revision) => api.taskSession.reject({
            expected_revision: revision,
            idempotency_key: newTaskSessionOperationId(),
            reason: t("agent.rejectReason"),
            schema_version: 1,
            task_session_id: detail.task_session_id,
          }))}
          plan={detail.plan}
        />
      )}
      <div className="task-session-composer">
        <label>
          <span className="sr-only">{t("taskSession.message.label")}</span>
          <textarea
            aria-label={t("taskSession.message.label")}
            disabled={busy}
            onChange={(event) => setMessage(event.currentTarget.value)}
            placeholder={t("taskSession.message.placeholder")}
            value={message}
          />
        </label>
        <div className="task-session-composer-actions">
          {detail.phase === "planning" || detail.phase === "running" ? (
            <button
              className="secondary-button secondary-button--danger"
              disabled={busy}
              onClick={() => void invoke("cancelling", (revision) => api.taskSession.cancel({
                expected_revision: revision,
                idempotency_key: newTaskSessionOperationId(),
                schema_version: 1,
                task_session_id: detail.task_session_id,
              }))}
              type="button"
            >
              <Square aria-hidden="true" size={15} />
              {t("taskSession.action.cancel")}
            </button>
          ) : null}
          <button
            className="secondary-button"
            disabled={busy || message.trim().length === 0}
            onClick={() => void send()}
            type="button"
          >
            <Send aria-hidden="true" size={15} />
            {t("taskSession.action.send")}
          </button>
          <button
            className="action-button"
            disabled={busy || detail.conversation.every(({ payload }) => payload.type !== "user.message")}
            onClick={() => void invoke("generating", (revision) => api.taskSession.generate({
              expected_revision: revision,
              idempotency_key: newTaskSessionOperationId(),
              schema_version: 1,
              task_session_id: detail.task_session_id,
            }))}
            type="button"
          >
            <Sparkles aria-hidden="true" size={15} />
            {t("taskSession.action.generate")}
          </button>
        </div>
      </div>
    </section>
  );
}

function TaskSessionPlanReview({
  busy,
  interactive,
  onApprove,
  onReject,
  plan,
}: {
  readonly busy: boolean;
  readonly interactive: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly plan: AgentPlanSummaryV1;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section className="agent-plan-review task-session-plan">
      <div className="agent-plan-heading">
        <div><p className="section-kicker">{t("agent.review.kicker")}</p><h3>{t("agent.review.heading")}</h3></div>
      </div>
      <ol className="agent-step-list">
        {plan.steps.map((step) => <li key={step.id}><strong>{step.description}</strong></li>)}
      </ol>
      <dl className="agent-plan-metrics">
        <div><dt>{t("agent.review.cost")}</dt><dd>{plan.estimates.cost_microunits.toLocaleString()}</dd></div>
        <div><dt>{t("agent.review.time")}</dt><dd>{Math.ceil(plan.estimates.time_ms / 1_000)} {t("taskSession.seconds")}</dd></div>
        <div><dt>{t("agent.review.tools")}</dt><dd>{plan.estimates.tool_calls}</dd></div>
        <div><dt>{t("agent.review.approvals")}</dt><dd>{plan.estimates.approval_points}</dd></div>
      </dl>
      <p className="quiet-text agent-plan-estimate-note">{t("agent.review.estimateNote")}</p>
      {!interactive ? null : (
        <div className="agent-plan-actions">
          <button className="secondary-button secondary-button--danger" disabled={busy} onClick={onReject} type="button">
            {t("agent.action.revise")}
          </button>
          <button className="action-button" disabled={busy} onClick={onApprove} type="button">
            {t("taskSession.action.approve")}
          </button>
        </div>
      )}
    </section>
  );
}
