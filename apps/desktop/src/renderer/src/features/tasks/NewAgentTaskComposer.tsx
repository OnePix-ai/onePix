import type { AgentModelOverrides, AgentSkillReferenceV1 } from "@onepix/agent-contracts";
import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { TaskAgentCompositionV1, TaskSessionId } from "@onepix/domain";
import { Paperclip, Play, Square, Trash2 } from "lucide-react";
import { useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  AgentModelSettings,
  areAgentModelSelectionsValid,
} from "./AgentModelSettings.js";
import { AgentSkillPicker } from "./AgentSkillPicker.js";
import {
  newTaskSessionId,
  newTaskSessionOperationId,
} from "./task-session-identities.js";

type ComposerApi = Pick<OnePixApi, "agent" | "library" | "taskSession">;

interface PendingAttempt {
  readonly composition: TaskAgentCompositionV1;
  readonly createIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly displayTitle: string;
  readonly message: string;
  readonly outputPolicy: TaskWorkspaceSelectionV1["output_policy"];
  readonly projectId?: NonNullable<TaskWorkspaceSelectionV1["project_id"]>;
  readonly sendIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly taskSessionId: ReturnType<typeof newTaskSessionId>;
}

interface ActiveAttempt {
  readonly revision: number;
  readonly taskSessionId: TaskSessionId;
}

export function NewAgentTaskComposer({
  api,
  contextControls,
  onCreated,
  utilityReady,
  workspace,
}: {
  readonly api: ComposerApi;
  readonly contextControls?: React.ReactNode;
  readonly onCreated: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState<PendingAttempt>();
  const [activeAttempt, setActiveAttempt] = useState<ActiveAttempt>();
  const [modelOverrides, setModelOverrides] = useState<AgentModelOverrides>();
  const [selectedSkills, setSelectedSkills] = useState<readonly AgentSkillReferenceV1[]>([]);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const agent = useAgentSession(api.agent, utilityReady, { recoverExistingSession: false });
  const busy = creating || activeAttempt !== undefined;
  const settingsLocked = busy || pendingAttempt !== undefined;
  const availability = agent.availability?.available === true ? agent.availability : undefined;
  const composition = taskComposition(agent.documents, modelOverrides, selectedSkills);
  const canStart = utilityReady && availability !== undefined &&
    areAgentModelSelectionsValid(availability, modelOverrides) && selectedSkillsValid &&
    message.trim().length > 0 && !busy;

  const start = async (): Promise<void> => {
    const text = message.trim();
    if (!canStart || text.length === 0) return;
    setError(undefined);
    const attempt: PendingAttempt = pendingAttempt ?? {
      composition,
      createIdempotencyKey: newTaskSessionOperationId(),
      displayTitle: workspace.display_title,
      message: text,
      outputPolicy: workspace.output_policy,
      ...(workspace.project_id === undefined ? {} : { projectId: workspace.project_id }),
      sendIdempotencyKey: newTaskSessionOperationId(),
      taskSessionId: newTaskSessionId(),
    };
    if (pendingAttempt === undefined) setPendingAttempt(attempt);
    setCreating(true);
    let created;
    try {
      created = await api.taskSession.createAgent({
        agent_composition: attempt.composition,
        display_title: attempt.displayTitle,
        idempotency_key: attempt.createIdempotencyKey,
        output_policy: attempt.outputPolicy,
        ...(attempt.projectId === undefined ? {} : { project_id: attempt.projectId }),
        schema_version: 1,
        task_session_id: attempt.taskSessionId,
      });
    } catch (candidate) {
      try {
        created = await api.taskSession.get({
          schema_version: 1,
          task_session_id: attempt.taskSessionId,
        });
      } catch (recoveryError) {
        if (["TASK_SESSION_NOT_FOUND", "not_found", "task_session_not_found"].includes(
          taskSessionErrorCode(recoveryError),
        )) setPendingAttempt(undefined);
        setError(taskSessionError(candidate, t("taskSession.error.create")));
        setCreating(false);
        return;
      }
    }
    setCreating(false);
    setPendingAttempt(undefined);
    setActiveAttempt({ revision: created.revision, taskSessionId: created.task_session_id });
    onCreated(created.task_session_id);
    try {
      await api.taskSession.send({
        expected_revision: created.revision,
        idempotency_key: attempt.sendIdempotencyKey,
        message: attempt.message,
        schema_version: 1,
        task_session_id: created.task_session_id,
      });
      setMessage("");
    } catch {
      // The durable task route owns and renders the persisted per-turn failure.
    } finally {
      setActiveAttempt(undefined);
    }
  };

  const cancel = async (): Promise<void> => {
    if (activeAttempt === undefined) return;
    try {
      await api.taskSession.cancel({
        expected_revision: activeAttempt.revision,
        idempotency_key: newTaskSessionOperationId(),
        schema_version: 1,
        task_session_id: activeAttempt.taskSessionId,
      });
    } catch (candidate) {
      setError(taskSessionError(candidate, t("taskSession.error.operation")));
    } finally {
      setActiveAttempt(undefined);
    }
  };

  return (
    <div className="agent-composer new-agent-task-composer" role="group" aria-label={t("agent.composer.label")}>
      <div className="agent-composer__body">
        {contextControls}
        <label className="field-label" htmlFor="new-agent-task-message">
          <span>{t("agent.goal.label")}</span>
          <textarea
            aria-label={t("agent.goal.label")}
            disabled={settingsLocked}
            id="new-agent-task-message"
            onChange={(event) => setMessage(event.currentTarget.value)}
            placeholder={t("agent.goal.placeholder")}
            rows={4}
            value={message}
          />
        </label>
        {agent.documents.length === 0 ? null : (
          <ul aria-label={t("agent.context.list")} className="agent-context-list">
            {agent.documents.map((document) => (
              <li key={document.document_id}>
                <span>{document.display_label}</span>
                <button
                  aria-label={t("agent.action.removeContext", { name: document.display_label })}
                  className="icon-button"
                  disabled={settingsLocked}
                  onClick={() => void agent.removeDocument(document.document_id)}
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
            disabled={settingsLocked}
            onChange={setModelOverrides}
            {...(modelOverrides === undefined ? {} : { modelOverrides })}
          />
        )}
        {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
        {agent.availability?.available === false ? (
          <p className="inline-status" role="status">{t("agent.status.unavailable")}</p>
        ) : null}
      </div>
      <div className="agent-planning-actions">
        <div className="agent-composer-toolbar">
          <button
            className="agent-attachment-button"
            disabled={settingsLocked}
            onClick={() => void agent.importDocument()}
            title={t("agent.action.addContext")}
            type="button"
          >
            <Paperclip aria-hidden="true" size={16} />
            {t("agent.action.addContext")}
          </button>
          <AgentSkillPicker
            disabled={settingsLocked}
            libraryApi={api.library}
            onChange={setSelectedSkills}
            onValidityChange={setSelectedSkillsValid}
            selected={selectedSkills}
          />
        </div>
        <button
          aria-label={t(activeAttempt === undefined ? "agent.action.start" : "taskSession.action.cancel")}
          className={`agent-run-control ${activeAttempt === undefined
            ? "action-button"
            : "icon-button icon-button--danger"}`}
          disabled={activeAttempt === undefined ? !canStart : false}
          onClick={() => void (activeAttempt === undefined ? start() : cancel())}
          title={t(activeAttempt === undefined ? "agent.action.start" : "taskSession.action.cancel")}
          type="button"
        >
          {activeAttempt === undefined
            ? <Play aria-hidden="true" fill="currentColor" size={15} />
            : <Square aria-hidden="true" size={15} />}
        </button>
      </div>
    </div>
  );
}

function taskComposition(
  documents: ReturnType<typeof useAgentSession>["documents"],
  modelOverrides: AgentModelOverrides | undefined,
  selectedSkills: readonly AgentSkillReferenceV1[],
): TaskAgentCompositionV1 {
  return {
    context_documents: documents.map(({ display_label, document_id }) => ({
      display_label,
      document_id,
    })),
    ...(modelOverrides === undefined ? {} : { model_overrides: modelOverrides }),
    selected_skills: [...selectedSkills],
  };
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
