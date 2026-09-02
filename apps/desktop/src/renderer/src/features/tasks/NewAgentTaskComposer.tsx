import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { Send, Sparkles } from "lucide-react";
import { useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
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
  readonly api: Pick<OnePixApi, "taskSession">;
  readonly contextControls?: React.ReactNode;
  readonly onCreated: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const create = async (generate: boolean): Promise<void> => {
    const text = message.trim();
    if (busy || !utilityReady || text.length === 0) return;
    setBusy(true);
    setError(undefined);
    const taskSessionId = newTaskSessionId();
    try {
      const created = await api.taskSession.createAgent({
        display_title: workspace.display_title,
        idempotency_key: newTaskSessionOperationId(),
        output_policy: workspace.output_policy,
        ...(workspace.project_id === undefined ? {} : { project_id: workspace.project_id }),
        schema_version: 1,
        task_session_id: taskSessionId,
      });
      onCreated(taskSessionId);
      const replied = await api.taskSession.send({
        expected_revision: created.revision,
        idempotency_key: newTaskSessionOperationId(),
        message: text,
        schema_version: 1,
        task_session_id: taskSessionId,
      });
      if (generate && replied.phase !== "awaiting_approval") {
        await api.taskSession.generate({
          expected_revision: replied.revision,
          idempotency_key: newTaskSessionOperationId(),
          schema_version: 1,
          task_session_id: taskSessionId,
        });
      }
    } catch (candidate) {
      setError(taskSessionError(candidate, t("taskSession.error.create")));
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
          disabled={busy}
          onChange={(event) => setMessage(event.currentTarget.value)}
          placeholder={t("agent.goal.placeholder")}
          value={message}
        />
      </label>
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      <div className="task-session-composer-actions">
        <button
          className="secondary-button"
          disabled={busy || !utilityReady || message.trim().length === 0}
          onClick={() => void create(false)}
          type="button"
        >
          <Send aria-hidden="true" size={16} />
          {t("taskSession.action.send")}
        </button>
        <button
          className="action-button"
          disabled={busy || !utilityReady || message.trim().length === 0}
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
  const code = typeof candidate === "object" && candidate !== null &&
      "code" in candidate && typeof candidate.code === "string"
    ? candidate.code
    : "internal_error";
  return `${fallback} (${code})`;
}
