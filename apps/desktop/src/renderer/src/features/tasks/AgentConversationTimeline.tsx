import type {
  AgentAvailabilityV1,
  AgentSessionViewV1,
} from "@onepix/contracts";
import type {
  AgentPlanningFailureReason,
  AgentPlanningFailureStage,
  AgentPublicErrorV1,
} from "@onepix/agent-contracts";
import { Bot, LoaderCircle } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { AgentOperation } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/catalogs.js";
import type { Translate } from "../../localization/core.js";
import { AgentPlanReview } from "./AgentPlanReview.js";
import { AgentProcessDisclosure } from "./AgentProcessDisclosure.js";
import type { AgentConversationTurn } from "./agent-conversation.js";

interface AgentConversationTimelineProps {
  readonly busy: boolean;
  readonly capabilityCatalog: Extract<
    AgentAvailabilityV1,
    { readonly available: true }
  >["capability_catalog"];
  readonly currentSession?: AgentSessionViewV1;
  readonly interactiveSessionId?: string;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onRevise: () => void;
  readonly operation?: AgentOperation;
  readonly turns: readonly AgentConversationTurn[];
  readonly workActivity?: React.ReactNode;
}

export function AgentConversationTimeline({
  busy,
  capabilityCatalog,
  currentSession,
  interactiveSessionId,
  onApprove,
  onReject,
  onRevise,
  operation,
  turns,
  workActivity,
}: AgentConversationTimelineProps): React.JSX.Element | null {
  const { t } = useI18n();
  const logRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const handleProcessLayoutChange = useCallback(() => {
    setLayoutRevision((current) => current + 1);
  }, []);
  const currentSessionRepresented = currentSession === undefined || turns.some((turn) =>
    turn.session?.agent_session_id === currentSession.agent_session_id
  );
  const orphanedSession = currentSessionRepresented ? undefined : currentSession;
  const orphanedPlan = orphanedSession?.status === "failed"
    ? undefined
    : orphanedSession?.plan;
  const interactiveTurnKey = [...turns].reverse().find((turn) =>
    turn.session?.status === "awaiting_approval" &&
    turn.session.agent_session_id === interactiveSessionId
  )?.key;
  const visible = turns.length > 0 || orphanedPlan !== undefined ||
    orphanedSession?.status === "failed" || workActivity !== undefined;

  useLayoutEffect(() => {
    const log = logRef.current;
    if (log !== null && followLatest.current) log.scrollTop = log.scrollHeight;
  }, [layoutRevision, operation, turns, workActivity]);

  if (!visible) return null;

  return (
    <div
      aria-label={t("agent.conversation.label")}
      aria-live="polite"
      aria-relevant="additions text"
      className="agent-conversation"
      onScroll={(event) => {
        const log = event.currentTarget;
        followLatest.current = log.scrollHeight - log.clientHeight - log.scrollTop <= 48;
      }}
      ref={logRef}
      role="log"
    >
      {turns.map((turn, index) => {
        const session = turn.session;
        const isLatest = index === turns.length - 1;
        const isInteractive = turn.key === interactiveTurnKey;
        const status = conversationTurnStatus(
          turn,
          isLatest ? operation : undefined,
          t,
        );
        return (
          <div className="agent-conversation-turn" key={turn.key}>
            <article
              aria-label={t("agent.message.you")}
              className="agent-message agent-message--user"
            >
              <div className="agent-message-bubble"><p>{turn.goal}</p></div>
            </article>
            {session?.plan !== undefined && session.status !== "failed" ? (
              <article
                aria-label={t("agent.message.agent")}
                className="agent-message agent-message--assistant"
              >
                <AgentAvatar />
                <div className="agent-message-bubble agent-message-bubble--plan">
                  {turn.activity === undefined
                    ? null
                    : <AgentProcessDisclosure
                      onLayoutChange={handleProcessLayoutChange}
                      snapshot={turn.activity}
                    />}
                  <AgentPlanReview
                    busy={busy}
                    capabilityCatalog={capabilityCatalog}
                    onApprove={onApprove}
                    onReject={onReject}
                    onRevise={onRevise}
                    readOnly={!isInteractive}
                    session={session}
                    statusText={agentStatusLabel(
                      session,
                      isLatest ? operation : undefined,
                      t,
                    ) ?? t("agent.status.awaitingApproval")}
                  />
                </div>
              </article>
            ) : status === undefined ? null : (
              <article
                aria-label={t("agent.message.agent")}
                className="agent-message agent-message--assistant"
              >
                <AgentAvatar />
                <div className="agent-message-bubble">
                  {turn.activity === undefined
                    ? null
                    : <AgentProcessDisclosure
                      onLayoutChange={handleProcessLayoutChange}
                      snapshot={turn.activity}
                    />}
                  <p role={turn.errorCode !== undefined || session?.status === "failed"
                    ? "alert"
                    : "status"}>
                    {isLatest && operation === "planning"
                      ? <LoaderCircle aria-hidden="true" className="spin" size={16} />
                      : null}
                    {status}
                  </p>
                </div>
              </article>
            )}
          </div>
        );
      })}
      {orphanedPlan !== undefined && currentSession !== undefined ? (
        <article
          aria-label={t("agent.message.agent")}
          className="agent-message agent-message--assistant"
        >
          <AgentAvatar />
          <div className="agent-message-bubble agent-message-bubble--plan">
            <AgentPlanReview
              busy={busy}
              capabilityCatalog={capabilityCatalog}
              onApprove={onApprove}
              onReject={onReject}
              onRevise={onRevise}
              readOnly={currentSession.agent_session_id !== interactiveSessionId}
              session={currentSession}
              statusText={agentStatusLabel(currentSession, operation, t) ??
                t("agent.status.awaitingApproval")}
            />
          </div>
        </article>
      ) : null}
      {orphanedSession?.status === "failed" ? (
        <article
          aria-label={t("agent.message.agent")}
          className="agent-message agent-message--assistant"
        >
          <AgentAvatar />
          <div className="agent-message-bubble">
            <p role="alert">
              {agentStatusLabel(orphanedSession, undefined, t) ?? t("agent.status.failed")}
            </p>
          </div>
        </article>
      ) : null}
      {workActivity === undefined ? null : (
        <section
          aria-label={t("agent.message.agent")}
          className="agent-message agent-message--assistant agent-message--activity"
        >
          <AgentAvatar />
          <div className="agent-message-bubble agent-message-bubble--activity">
            {workActivity}
          </div>
        </section>
      )}
    </div>
  );
}

function AgentAvatar(): React.JSX.Element {
  return (
    <span aria-hidden="true" className="agent-message-avatar">
      <Bot size={18} />
    </span>
  );
}

function conversationTurnStatus(
  turn: AgentConversationTurn,
  operation: AgentOperation | undefined,
  t: Translate,
): string | undefined {
  if (turn.errorCode !== undefined) return agentErrorStatusLabel(turn.errorCode, t);
  return agentStatusLabel(turn.session, operation, t) ?? t("agent.status.planning");
}

export function agentErrorStatusLabel(
  errorCode: string,
  t: Translate,
): string {
  return agentFailureStatusLabel(
    errorCode === "invalid_request"
      ? { code: "invalid_request", retryable: false }
      : errorCode === "invalid_model_output"
      ? { code: "invalid_model_output", retryable: false }
      : { code: "provider_error", retryable: true },
    t,
  );
}

export function agentFailureStatusLabel(
  error: AgentPublicErrorV1,
  t: Translate,
): string {
  if (error.diagnostic === undefined) return legacyAgentErrorStatusLabel(error, t);
  return t("agent.failure.message", {
    action: t(actionKey(error.diagnostic.reason, error.retryable)),
    code: error.diagnostic.reason,
    reason: t(reasonKey(error.diagnostic.reason)),
    stage: t(stageKey(error.diagnostic.stage)),
  });
}

function legacyAgentErrorStatusLabel(error: AgentPublicErrorV1, t: Translate): string {
  if (error.code === "execution_model_unavailable" && error.capability !== undefined) {
    return t("agent.status.executionModelUnavailable", {
      capability: t(`agent.modelSettings.${error.capability}`),
    });
  }
  switch (error.code) {
    case "invalid_request": return t("agent.status.invalidRequest");
    case "invalid_model_output": return t("agent.status.invalidModelOutput");
    case "provider_error": return t("agent.status.providerFailure");
    default: return t("agent.status.failed");
  }
}

function stageKey(stage: AgentPlanningFailureStage): MessageKey {
  switch (stage) {
    case "context_assembly": return "agent.failure.stage.contextAssembly";
    case "model_planning": return "agent.failure.stage.modelPlanning";
    case "plan_validation": return "agent.failure.stage.planValidation";
    case "task_start": return "agent.failure.stage.taskStart";
    case "session_recovery": return "agent.failure.stage.sessionRecovery";
  }
}

function reasonKey(reason: AgentPlanningFailureReason): MessageKey {
  switch (reason) {
    case "agent_unavailable": return "agent.failure.reason.agentUnavailable";
    case "execution_model_unavailable": return "agent.failure.reason.executionModelUnavailable";
    case "invalid_planning_input": return "agent.failure.reason.invalidPlanningInput";
    case "model_output_invalid_json": return "agent.failure.reason.modelOutputInvalidJson";
    case "model_output_schema_mismatch": return "agent.failure.reason.modelOutputSchemaMismatch";
    case "prompt_too_large": return "agent.failure.reason.promptTooLarge";
    case "provider_authentication_failed": return "agent.failure.reason.providerAuthenticationFailed";
    case "provider_configuration_invalid": return "agent.failure.reason.providerConfigurationInvalid";
    case "provider_network_unavailable": return "agent.failure.reason.providerNetworkUnavailable";
    case "provider_permission_denied": return "agent.failure.reason.providerPermissionDenied";
    case "provider_quota_exceeded": return "agent.failure.reason.providerQuotaExceeded";
    case "provider_rate_limited": return "agent.failure.reason.providerRateLimited";
    case "provider_request_rejected": return "agent.failure.reason.providerRequestRejected";
    case "provider_request_failed": return "agent.failure.reason.providerRequestFailed";
    case "provider_timeout": return "agent.failure.reason.providerTimeout";
    case "provider_unavailable": return "agent.failure.reason.providerUnavailable";
    case "stale_context": return "agent.failure.reason.staleContext";
    case "unexpected_internal_failure": return "agent.failure.reason.unexpectedInternalFailure";
  }
}

function actionKey(
  reason: AgentPlanningFailureReason,
  retryable: boolean,
): MessageKey {
  switch (reason) {
    case "execution_model_unavailable": return "agent.failure.action.changeModel";
    case "invalid_planning_input": return "agent.failure.action.checkSettings";
    case "prompt_too_large": return "agent.failure.action.reduceContext";
    case "provider_authentication_failed":
    case "provider_configuration_invalid":
    case "provider_permission_denied":
      return "agent.failure.action.checkSettings";
    case "provider_quota_exceeded": return "agent.failure.action.checkQuota";
    case "provider_rate_limited": return "agent.failure.action.retry";
    case "provider_request_rejected": return "agent.failure.action.changeModel";
    case "provider_network_unavailable":
    case "provider_request_failed": return "agent.failure.action.checkProvider";
    case "provider_timeout":
    case "provider_unavailable":
      return "agent.failure.action.checkProvider";
    case "agent_unavailable":
    case "model_output_invalid_json":
    case "model_output_schema_mismatch":
    case "stale_context":
    case "unexpected_internal_failure":
      return retryable ? "agent.failure.action.retry" : "agent.failure.action.checkSettings";
  }
}

export function agentStatusLabel(
  session: AgentSessionViewV1 | undefined,
  operation: AgentOperation | undefined,
  t: Translate,
): string | undefined {
  if (operation === "loading") return t("agent.status.loading");
  if (operation === "planning") return t("agent.status.planning");
  if (operation === "approving") return t("agent.status.starting");
  if (operation === "rejecting") return t("agent.status.rejecting");
  if (operation === "cancelling") return t("agent.status.cancelling");
  if (operation === "importing") return t("agent.status.importing");
  if (operation === "removing") return t("agent.status.removing");
  if (session === undefined) return undefined;
  switch (session.status) {
    case "idle": return t("agent.status.idle");
    case "assembling": return t("agent.status.assembling");
    case "planning": return t("agent.status.planning");
    case "awaiting_approval": return t("agent.status.awaitingApproval");
    case "rejected": return t("agent.status.rejected");
    case "stale": return t("agent.status.stale");
    case "starting": return t("agent.status.starting");
    case "started": return t("agent.status.started");
    case "cancelled": return t("agent.status.cancelled");
    case "failed": return session.error === undefined
      ? t("agent.status.failed")
      : agentFailureStatusLabel(session.error, t);
    case "interrupted": return t("agent.status.interrupted");
  }
}
