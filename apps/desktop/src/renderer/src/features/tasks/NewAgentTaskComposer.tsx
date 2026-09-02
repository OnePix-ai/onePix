import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { Send, Sparkles } from "lucide-react";
import { useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  newTaskSessionId,
  newTaskSessionOperationId,
} from "./task-session-identities.js";

export function NewAgentTaskComposer({
  api,
  contextControls,
  onCreated,
  utilityReady,
  workspace,
}: {
  readonly api: Pick<OnePixApi, "agent" | "taskSession">;
  readonly contextControls?: React.ReactNode;
  readonly onCreated: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pendingAttempt, setPendingAttempt] = useState<{
    readonly displayTitle: string;
    readonly idempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
    readonly message: string;
    readonly outputPolicy: TaskWorkspaceSelectionV1["output_policy"];
    readonly projectId?: NonNullable<TaskWorkspaceSelectionV1["project_id"]>;
    readonly taskSessionId: ReturnType<typeof newTaskSessionId>;
  }>();
  const agent = useAgentSession(api.agent, utilityReady, {
    recoverExistingSession: false,
  });
  const agentReady = utilityReady && agent.availability?.available === true;

  const create = async (generate: boolean): Promise<void> => {
    const text = message.trim();
    if (busy || !agentReady || text.length === 0) return;
    setBusy(true);
    setError(undefined);
    const attempt = pendingAttempt ?? {
      displayTitle: workspace.display_title,
      idempotencyKey: newTaskSessionOperationId(),
      message: text,
      outputPolicy: workspace.output_policy,
      ...(workspace.project_id === undefined ? {} : { projectId: workspace.project_id }),
      taskSessionId: newTaskSessionId(),
    };
    if (pendingAttempt === undefined) setPendingAttempt(attempt);
    try {
      const created = await api.taskSession.createAgent({
        display_title: attempt.displayTitle,
        idempotency_key: attempt.idempotencyKey,
        initial_message: attempt.message,
        output_policy: attempt.outputPolicy,
        ...(attempt.projectId === undefined ? {} : { project_id: attempt.projectId }),
        schema_version: 1,
        task_session_id: attempt.taskSessionId,
      });
      if (generate && created.phase !== "awaiting_approval") {
        await api.taskSession.generate({
          expected_revision: created.revision,
          idempotency_key: newTaskSessionOperationId(),
          schema_version: 1,
          task_session_id: attempt.taskSessionId,
        });
      }
      onCreated(attempt.taskSessionId);
    } catch (candidate) {
      try {
        const persisted = await api.taskSession.get({
          schema_version: 1,
          task_session_id: attempt.taskSessionId,
        });
        onCreated(persisted.task_session_id);
      } catch (recoveryError) {
        if (["TASK_SESSION_NOT_FOUND", "not_found", "task_session_not_found"].includes(
          taskSessionErrorCode(recoveryError),
        )) {
          setPendingAttempt(undefined);
        }
        setError(taskSessionError(candidate, t("taskSession.error.create")));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="new-agent-task-composer">
      {contextControls}
      <div className="agent-welcome">
        <h3>{t("agent.welcome.heading")}</h3>
        <p>{t("agent.welcome.copy")}</p>
      </div>
      <label className="agent-goal-field">
        <span>{t("agent.goal.label")}</span>
        <textarea
          aria-label={t("agent.goal.label")}
          disabled={busy || pendingAttempt !== undefined}
          onChange={(event) => setMessage(event.currentTarget.value)}
          placeholder={t("agent.goal.placeholder")}
          value={message}
        />
      </label>
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      {agent.availability?.available === false ? (
        <p className="inline-status" role="status">{t("agent.status.unavailable")}</p>
      ) : null}
      <div className="task-session-composer-actions">
        <button
          className="secondary-button"
          disabled={busy || !agentReady || message.trim().length === 0}
          onClick={() => void create(false)}
          type="button"
        >
          <Send aria-hidden="true" size={16} />
          {t("taskSession.action.send")}
        </button>
        <button
          className="action-button"
          disabled={busy || !agentReady || message.trim().length === 0}
          onClick={() => void create(true)}
          type="button"
        >
          <Sparkles aria-hidden="true" size={16} />
          {t("taskSession.action.generate")}
        </button>
      </div>
    </div>
  );
}

function taskSessionError(candidate: unknown, fallback: string): string {
  return `${fallback} (${taskSessionErrorCode(candidate)})`;
}

function taskSessionErrorCode(candidate: unknown): string {
  return typeof candidate === "object" && candidate !== null &&
      "code" in candidate && typeof candidate.code === "string"
    ? candidate.code
    : "internal_error";
}
