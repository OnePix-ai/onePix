import type {
  ProjectFolderSelectionV1,
  RendererProjectSummaryV1,
} from "@onepix/contracts";
import { FolderPlus, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

interface CreateProjectDialogProps {
  readonly api: OnePixApi["project"];
  readonly expired: boolean;
  readonly onCancel: () => void;
  readonly onCreated: (project: RendererProjectSummaryV1) => void;
  readonly onPickAgain: () => void;
  readonly selection: ProjectFolderSelectionV1 | undefined;
}

export function CreateProjectDialog({
  api,
  expired,
  onCancel,
  onCreated,
  onPickAgain,
  selection,
}: CreateProjectDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const [draft, setDraft] = useState(selection?.derived_display_name ?? "");
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);

  useEffect(() => cancelRef.current?.focus(), []);
  useEffect(() => {
    setDraft(selection?.derived_display_name ?? "");
    setError(undefined);
    inFlight.current = false;
    setSubmitting(false);
  }, [selection]);

  const create = async (): Promise<void> => {
    if (selection === undefined || inFlight.current) return;
    const displayName = draft.trim();
    if (displayName.length === 0) {
      setError(t("workspace.project.createFailed"));
      inputRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      onCreated(await api.create(selection.selection_id, displayName));
    } catch (candidate) {
      const code = errorCode(candidate);
      if (code === "PROJECT_INVALID_SELECTION") {
        setError(t("workspace.project.selectionExpired"));
      } else if (code === "PROJECT_NAME_CONFLICT") {
        setError(t("workspace.project.nameConflict"));
        inputRef.current?.focus();
      } else {
        setError(t("workspace.project.createFailed"));
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const selectionExpired = expired || (
    selection === undefined && error !== undefined
  ) || error === t("workspace.project.selectionExpired");

  return (
    <dialog aria-labelledby="create-project-title" className="compact-dialog" open>
      <div className="compact-dialog-heading">
        <FolderPlus aria-hidden="true" size={18} />
        <h2 id="create-project-title">{t("workspace.project.create")}</h2>
      </div>
      {selectionExpired ? (
        <>
          <p className="inline-error" role="alert">
            {t("workspace.project.selectionExpired")}
          </p>
          <div className="compact-dialog-actions">
            <button
              className="secondary-button"
              onClick={onCancel}
              ref={cancelRef}
              type="button"
            >
              {t("workspace.project.createCancel")}
            </button>
            <button className="action-button" onClick={onPickAgain} type="button">
              <RotateCcw aria-hidden="true" size={15} />
              {t("workspace.project.pickAgain")}
            </button>
          </div>
        </>
      ) : selection === undefined ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <>
          <label className="compact-field">
            <span>{t("workspace.project.name")}</span>
            <input
              aria-label={t("workspace.project.name")}
              disabled={submitting}
              maxLength={128}
              onChange={(event) => setDraft(event.currentTarget.value)}
              ref={inputRef}
              value={draft}
            />
          </label>
          {error === undefined ? null : (
            <p className="inline-error" role="alert">{error}</p>
          )}
          <div className="compact-dialog-actions">
            <button
              className="secondary-button"
              disabled={submitting}
              onClick={onCancel}
              ref={cancelRef}
              type="button"
            >
              {t("workspace.project.createCancel")}
            </button>
            <button
              className="action-button"
              disabled={submitting || draft.trim().length === 0}
              onClick={() => void create()}
              type="button"
            >
              {t("workspace.project.createConfirm")}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

function errorCode(value: unknown): string | undefined {
  return value !== null && typeof value === "object" && "code" in value &&
      typeof value.code === "string"
    ? value.code
    : undefined;
}
