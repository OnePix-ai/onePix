import type {
  AgentAvailabilityV1,
  AgentSessionViewV1,
} from "@onepix/contracts";
import type {
  AgentPublicErrorV1,
} from "@onepix/agent-contracts";
import { useWorkspaceClient } from "../../workspace-client.js";
import "./conversation.css";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { AgentOperation } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { Translate } from "../../localization/core.js";
import { AgentPlanReview } from "./AgentPlanReview.js";
import { AgentProcessDisclosure } from "./AgentProcessDisclosure.js";
import { agentDiagnosticFailureLabel } from "./agent-failure-format.js";
import { agentTurnTiming, type AgentConversationTurn } from "./agent-conversation.js";
import { ConversationElapsed, ConversationSentTime, useConversationClock } from "./ConversationMessageMeta.js";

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
  const Chat = useWorkspaceClient().chat;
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
      <Chat.Rows sessionId={currentSession?.agent_session_id ?? "planning"} keys={turns.map(turn => turn.key)}>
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
          <div className="agent-conversation-turn" key={turn.key} data-row-key={turn.key}>
            <article
              aria-label={t("agent.message.you")}
              className="agent-message agent-message--user"
            >
              <Chat.User text={turn.goal} />
              <ConversationSentTime timestamp={turn.sentAt} />
            </article>
            {session?.plan !== undefined && session.status !== "failed" ? (
              <article
                aria-label={t("agent.message.agent")}
                className="agent-message agent-message--assistant"
              >
                <div className="agent-message-bubble agent-message-bubble--plan">
                  <AgentTurnElapsed turn={turn} />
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
                <div className="agent-message-bubble">
                  <AgentTurnElapsed turn={turn} />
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
                      ? <Chat.Indicator state="ongoing" size={16} />
                      : null}
                    {status}
                  </p>
                </div>
              </article>
            )}
          </div>
        );
      })}
      </Chat.Rows>
      {orphanedPlan !== undefined && currentSession !== undefined ? (
        <article
          aria-label={t("agent.message.agent")}
          className="agent-message agent-message--assistant"
        >
          <div className="agent-message-bubble agent-message-bubble--plan">
            <AgentTurnElapsed turn={{ goal: currentSession.goal ?? "", key: currentSession.agent_session_id, session: currentSession }} />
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
          <div className="agent-message-bubble">
            <AgentTurnElapsed turn={{ goal: orphanedSession.goal ?? "", key: orphanedSession.agent_session_id, session: orphanedSession }} />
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
          <div className="agent-message-bubble agent-message-bubble--activity">
            {workActivity}
          </div>
        </section>
      )}
    </div>
  );
}

function AgentTurnElapsed({ turn }: { readonly turn: AgentConversationTurn }): React.JSX.Element {
  const live = agentTurnTiming(turn, Date.now()).live;
  const now = useConversationClock(live);
  return <ConversationElapsed {...agentTurnTiming(turn, now)} />;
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
  if (errorCode === "operation_unknown") return t("agent.status.operationUnknown");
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
  return agentDiagnosticFailureLabel(error, t) ?? legacyAgentErrorStatusLabel(error, t);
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
