import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { ManualTaskCreationDraftV1 } from "@onepix/domain";
import { RotateCcw, Save, Square } from "lucide-react";
import { useEffect, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { TaskSessionOperation } from "../../hooks/useTaskSession.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";

export function ManualTaskEditor({
  api,
  detail,
  onCancelLatestRun,
  onEditAndRerun,
  operation,
  run,
}: {
  readonly api: Pick<OnePixApi, "taskSession">;
  readonly detail: TaskSessionDetailViewV1;
  readonly onCancelLatestRun?: (
    detail: TaskSessionDetailViewV1,
  ) => Promise<TaskSessionDetailViewV1>;
  readonly onEditAndRerun?: (detail: TaskSessionDetailViewV1) => void | Promise<void>;
  readonly operation?: TaskSessionOperation;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
}): React.JSX.Element {
  const { t } = useI18n();
  const [draft, setDraft] = useState<ManualTaskCreationDraftV1 | undefined>(detail.manual_draft);
  useEffect(() => setDraft(detail.manual_draft), [detail.manual_draft]);
  if (draft === undefined) return <p role="alert">{t("taskSession.manual.unavailable")}</p>;
  const textField = manualPrimaryText(draft);
  return (
    <section className="manual-task-editor" aria-labelledby="manual-task-editor-heading">
      <h3 id="manual-task-editor-heading">{t("taskSession.manual.heading")}</h3>
      <p className="quiet-text">{t("taskSession.manual.kind", { kind: draft.kind })}</p>
      <label>
        <span>{t("taskSession.manual.content")}</span>
        <textarea
          aria-label={t("taskSession.manual.content")}
          disabled={operation !== undefined}
          onChange={(event) => setDraft(replaceManualPrimaryText(draft, event.currentTarget.value))}
          value={textField}
        />
      </label>
      <p className="quiet-text">{t("creation.directCost")}</p>
      <div className="task-session-composer-actions">
        {detail.phase !== "running" ? null : (
          <button
            className="secondary-button secondary-button--danger"
            disabled={operation !== undefined}
            onClick={() => void run("cancelling", (current) =>
              onCancelLatestRun === undefined
                ? api.taskSession.cancel({
                expected_revision: current.revision,
                idempotency_key: newTaskSessionOperationId(),
                schema_version: 1,
                task_session_id: current.task_session_id,
              })
                : onCancelLatestRun(current))}
            type="button"
          >
            <Square aria-hidden="true" size={15} />
            {t("taskSession.action.cancel")}
          </button>
        )}
        <button
          className="secondary-button"
          disabled={operation !== undefined || JSON.stringify(draft) === JSON.stringify(detail.manual_draft)}
          onClick={() => void run("sending", (current) => api.taskSession.update({
            draft,
            expected_revision: current.revision,
            idempotency_key: newTaskSessionOperationId(),
            schema_version: 1,
            task_session_id: current.task_session_id,
          }))}
          type="button"
        >
          <Save aria-hidden="true" size={16} />
          {t("taskSession.manual.save")}
        </button>
        {onEditAndRerun === undefined ? null : (
          <button
            className="action-button"
            disabled={operation !== undefined || detail.phase === "running"}
            onClick={() => void (async () => {
              const changed = JSON.stringify(draft) !== JSON.stringify(detail.manual_draft);
              const current = changed
                ? await run("sending", (value) => api.taskSession.update({
                  draft,
                  expected_revision: value.revision,
                  idempotency_key: newTaskSessionOperationId(),
                  schema_version: 1,
                  task_session_id: value.task_session_id,
                }))
                : detail;
              if (current !== undefined) await onEditAndRerun(current);
            })()}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={16} />
            {t("taskSession.manual.editAndRerun")}
          </button>
        )}
      </div>
    </section>
  );
}

function manualPrimaryText(draft: ManualTaskCreationDraftV1): string {
  switch (draft.kind) {
    case "script": return draft.text;
    case "assets": return draft.intent;
    case "avatar": return draft.script;
    case "batch": return draft.topics;
    case "motion":
    case "transfer": return draft.prompt;
  }
}

function replaceManualPrimaryText(
  draft: ManualTaskCreationDraftV1,
  value: string,
): ManualTaskCreationDraftV1 {
  switch (draft.kind) {
    case "script": return { ...draft, text: value };
    case "assets": return { ...draft, intent: value };
    case "avatar": return { ...draft, script: value };
    case "batch": return { ...draft, topics: value };
    case "motion":
    case "transfer": return { ...draft, prompt: value };
  }
}
