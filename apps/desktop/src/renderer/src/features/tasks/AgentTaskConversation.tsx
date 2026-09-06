import type { AgentModelOverrides, AgentSkillReferenceV1 } from "@onepix/agent-contracts";
import type { AgentPlanSummaryV1, TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskAgentCompositionV1 } from "@onepix/domain";
import {
  Bot,
  LoaderCircle,
  Paperclip,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import type {
  TaskSessionOperation,
  TaskSessionStreamingReply,
} from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentModelSettings, areAgentModelSelectionsValid } from "./AgentModelSettings.js";
import { AgentSkillPicker } from "./AgentSkillPicker.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";
import { TaskSettingsStatus } from "./TaskSettingsStatus.js";
import {
  projectTaskConversation,
  type TaskConversationActivity,
  type TaskConversationFailure,
} from "./task-conversation-turns.js";

const emptyComposition: TaskAgentCompositionV1 = {
  context_documents: [],
  selected_skills: [],
};

export function AgentTaskConversation({
  api,
  detail,
  operation,
  run,
  streamingReply,
  utilityReady,
}: {
  readonly api: OnePixApi;
  readonly detail: TaskSessionDetailViewV1;
  readonly operation?: TaskSessionOperation;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
  readonly streamingReply?: TaskSessionStreamingReply;
  readonly utilityReady: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [composition, setComposition] = useState<TaskAgentCompositionV1>(
    detail.agent_composition ?? emptyComposition,
  );
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const timelineRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const timelineTaskSessionId = useRef(detail.task_session_id);
  const agent = useAgentSession(api.agent, utilityReady, { recoverExistingSession: false });
  const turns = useMemo(() => projectTaskConversation(detail.conversation), [detail.conversation]);
  const availability = agent.availability?.available === true ? agent.availability : undefined;
  const modelOverrides = composition.model_overrides as AgentModelOverrides | undefined;
  const active = operation === "sending" || operation === "generating" ||
    operation === "cancelling" || detail.phase === "planning" || detail.phase === "running" ||
    turns.at(-1)?.activities.some(({ status }) => status === "running") === true;
  const settingsBusy = operation !== undefined || active || detail.phase === "awaiting_approval";
  const canStart = !settingsBusy && selectedSkillsValid && message.trim().length > 0 &&
    availability !== undefined && areAgentModelSelectionsValid(availability, modelOverrides);
  const invoke = (
    nextOperation: Exclude<TaskSessionOperation, "loading">,
    method: (revision: number) => Promise<TaskSessionDetailViewV1>,
  ) => run(nextOperation, (current) => method(current.revision));

  useEffect(() => {
    setComposition(detail.agent_composition ?? emptyComposition);
  }, [detail.agent_composition, detail.task_session_id]);

  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (timeline === null) return;
    const taskChanged = timelineTaskSessionId.current !== detail.task_session_id;
    timelineTaskSessionId.current = detail.task_session_id;
    if (taskChanged) followLatest.current = true;
    if (followLatest.current) timeline.scrollTop = timeline.scrollHeight;
  }, [detail.task_session_id, operation, streamingReply?.text, turns]);

  const persistComposition = async (next: TaskAgentCompositionV1): Promise<void> => {
    setComposition(next);
    const result = await invoke("updating", (revision) => api.taskSession.update({
      agent_composition: next,
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
    if (result === undefined) setComposition(detail.agent_composition ?? emptyComposition);
  };

  const send = async (): Promise<void> => {
    const text = message.trim();
    if (!canStart || text.length === 0) return;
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

  const cancel = (): void => {
    void invoke("cancelling", (revision) => api.taskSession.cancel({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
  };

  const addContext = async (): Promise<void> => {
    const document = await agent.importDocument();
    if (document === undefined) return;
    await persistComposition({
      ...composition,
      context_documents: [
        ...composition.context_documents.filter(({ document_id }) =>
          document_id !== document.document_id
        ),
        { display_label: document.display_label, document_id: document.document_id },
      ],
    });
  };

  const removeContext = async (documentId: string): Promise<void> => {
    if (!(await agent.removeDocument(documentId))) return;
    await persistComposition({
      ...composition,
      context_documents: composition.context_documents.filter(({ document_id }) =>
        document_id !== documentId
      ),
    });
  };

  const linkedPlanTurn = [...turns].reverse().find((turn) => turn.planLinks.length > 0);
  const operationStatus = operation ?? (detail.phase === "running"
    ? "running"
    : detail.phase === "planning" ? "generating" : "sending");
  const approvePlan = (): void => {
    void invoke("approving", (revision) => api.taskSession.approve({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
  };
  const rejectPlan = (): void => {
    void invoke("rejecting", (revision) => api.taskSession.reject({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      reason: t("agent.rejectReason"),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
  };
  return (
    <section className="task-session-conversation" aria-label={t("agent.conversation.label")}>
      <div
        aria-live="polite"
        className="task-session-timeline"
        onScroll={(event) => {
          const timeline = event.currentTarget;
          followLatest.current =
            timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop <= 48;
        }}
        ref={timelineRef}
        role="log"
      >
        {turns.map((turn, index) => {
          const latest = index === turns.length - 1;
          const transientReply = streamingReply?.turnSequence === turn.user.sequence
            ? streamingReply
            : undefined;
          const showAssistant = turn.activities.length > 0 || turn.reply !== undefined ||
            turn.failure !== undefined || turn.notices.length > 0 || transientReply !== undefined ||
            (latest && active);
          return (
            <div className="task-session-turn" key={turn.key}>
              <article className="agent-message agent-message--user">
                <div className="agent-message-bubble"><p>{turn.user.message}</p></div>
              </article>
              {!showAssistant ? null : (
                <article className="agent-message agent-message--assistant">
                  <span aria-hidden="true" className="agent-message-avatar"><Bot size={18} /></span>
                  <div className="agent-message-bubble task-session-assistant-bubble">
                    <TurnProcessDisclosure activities={turn.activities} live={latest && active} />
                    {turn.reply === undefined ? null : <p>{turn.reply.message}</p>}
                    {turn.reply !== undefined || transientReply === undefined ? null : (
                      <p className={`task-session-streaming-reply${turn.failure === undefined
                        ? ""
                        : " task-session-streaming-reply--incomplete"}`}>
                        {transientReply.text}
                        {turn.failure === undefined ? null : (
                          <small>{t("taskSession.reply.incomplete")}</small>
                        )}
                      </p>
                    )}
                    {turn.failure === undefined ? null : <TurnFailure failure={turn.failure} />}
                    {turn.notices.map((notice, noticeIndex) => (
                      <p key={`${notice.notice}:${String(noticeIndex)}`} role="alert">
                        {t(`taskSession.notice.${notice.notice}`)}
                        {notice.code === undefined ? null : <> (<code>{notice.code}</code>)</>}
                      </p>
                    ))}
                    {latest && active ? (
                      <p className="task-session-operation" role="status">
                        <LoaderCircle aria-hidden="true" className="spin" size={16} />
                        {t(`taskSession.operation.${operationStatus}`)}
                      </p>
                    ) : null}
                    {detail.plan === undefined || linkedPlanTurn?.key !== turn.key ? null : (
                      <TaskSessionPlanReview
                        busy={operation !== undefined}
                        interactive={detail.phase === "awaiting_approval"}
                        onApprove={approvePlan}
                        onReject={rejectPlan}
                        plan={detail.plan}
                      />
                    )}
                  </div>
                </article>
              )}
            </div>
          );
        })}
      </div>
      {detail.plan === undefined || linkedPlanTurn !== undefined ? null : (
        <TaskSessionPlanReview
          busy={operation !== undefined}
          interactive={detail.phase === "awaiting_approval"}
          onApprove={approvePlan}
          onReject={rejectPlan}
          plan={detail.plan}
        />
      )}
      <div className="agent-composer task-session-composer" role="group" aria-label={t("agent.composer.label")}>
        <div className="agent-composer__body">
          <TaskSettingsSummary detail={detail} projectApi={api.project} />
          <label className="field-label" htmlFor="task-session-message">
            <span>{t("taskSession.message.label")}</span>
            <textarea
              aria-label={t("taskSession.message.label")}
              disabled={settingsBusy}
              id="task-session-message"
              onChange={(event) => setMessage(event.currentTarget.value)}
              placeholder={t("taskSession.message.placeholder")}
              rows={4}
              value={message}
            />
          </label>
          {composition.context_documents.length === 0 ? null : (
            <ul aria-label={t("agent.context.list")} className="agent-context-list">
              {composition.context_documents.map((document) => (
                <li key={document.document_id}>
                  <span>{document.display_label}</span>
                  <button
                    aria-label={t("agent.action.removeContext", { name: document.display_label })}
                    className="icon-button"
                    disabled={settingsBusy}
                    onClick={() => void removeContext(document.document_id)}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {availability === undefined ? null : (
            <AgentModelSettings
              availability={availability}
              disabled={settingsBusy}
              onChange={(next) => void persistComposition({
                ...composition,
                ...(next === undefined ? { model_overrides: undefined } : { model_overrides: next }),
              })}
              {...(modelOverrides === undefined ? {} : { modelOverrides })}
            />
          )}
        </div>
        <div className="agent-planning-actions">
          <div className="agent-composer-toolbar">
            <button
              className="agent-attachment-button"
              disabled={settingsBusy}
              onClick={() => void addContext()}
              title={t("agent.action.addContext")}
              type="button"
            >
              <Paperclip aria-hidden="true" size={16} />
              {t("agent.action.addContext")}
            </button>
            <AgentSkillPicker
              disabled={settingsBusy}
              libraryApi={api.library}
              onChange={(selected: readonly AgentSkillReferenceV1[]) => void persistComposition({
                ...composition,
                selected_skills: [...selected],
              })}
              onValidityChange={setSelectedSkillsValid}
              selected={composition.selected_skills}
            />
          </div>
          <button
            aria-label={t(active ? "taskSession.action.cancel" : "agent.action.start")}
            className={`agent-run-control ${active
              ? "icon-button icon-button--danger"
              : "action-button"}`}
            disabled={active ? operation === "cancelling" : !canStart}
            onClick={() => active ? cancel() : void send()}
            title={t(active ? "taskSession.action.cancel" : "agent.action.start")}
            type="button"
          >
            {active
              ? <Square aria-hidden="true" size={15} />
              : <Play aria-hidden="true" fill="currentColor" size={15} />}
          </button>
        </div>
      </div>
    </section>
  );
}

function TurnProcessDisclosure({
  activities,
  live,
}: {
  readonly activities: readonly TaskConversationActivity[];
  readonly live: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (activities.length === 0) return null;
  return (
    <details className="task-session-process" open={live || undefined}>
      <summary>{t("taskSession.process.summary", { count: activities.length })}</summary>
      <ul>
        {activities.map((activity) => (
          <li key={activity.kind}>
            <span>{t(`taskSession.process.${activity.kind}`)}</span>
            <span>{t(`taskSession.process.status.${activity.status}`)}</span>
            <strong>{activity.itemCount}</strong>
          </li>
        ))}
      </ul>
    </details>
  );
}

function TurnFailure({ failure }: { readonly failure: TaskConversationFailure }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="task-session-turn-failure" role="alert">
      <strong>{t("taskSession.failure.heading")}</strong>
      <p>{t(`taskSession.failure.stage.${failure.stage}`)} · <code>{failure.code}</code></p>
      {failure.reason === undefined ? null : <p><code>{failure.reason}</code></p>}
      <p>{t(failure.retryable ? "taskSession.failure.retryable" : "taskSession.failure.notRetryable")}</p>
    </div>
  );
}

function TaskSettingsSummary({
  detail,
  projectApi,
}: {
  readonly detail: TaskSessionDetailViewV1;
  readonly projectApi: Pick<OnePixApi["project"], "list">;
}): React.JSX.Element {
  const { t } = useI18n();
  const projectId = detail.project_id;
  const [resolvedProject, setResolvedProject] = useState<{
    readonly displayName: string;
    readonly projectId: string;
  }>();
  useEffect(() => {
    if (projectId === undefined) return;
    let active = true;
    void projectApi.list().then(
      (projects) => {
        if (!active) return;
        const project = projects.find(({ project_id }) => project_id === projectId);
        if (project !== undefined) {
          setResolvedProject({ displayName: project.display_name, projectId });
        }
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [projectApi, projectId]);
  const projectLabel = projectId === undefined
    ? t("workspace.newTask.summaryNoProject")
    : resolvedProject?.projectId === projectId ? resolvedProject.displayName : projectId;
  return (
    <TaskSettingsStatus
      displayTitle={detail.display_title}
      outputPolicy={detail.output_policy}
      projectLabel={projectLabel}
    />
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
