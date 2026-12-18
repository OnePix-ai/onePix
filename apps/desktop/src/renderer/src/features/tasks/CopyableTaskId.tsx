import { AlertCircle, Check, Copy, FolderSearch } from "lucide-react";
import { useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";

export function CopyableTaskId({ taskId, outputFolder, onLocate, cloudTask }: {
  readonly cloudTask?: boolean;
  readonly taskId: string;
  readonly outputFolder?: string;
  readonly onLocate?: (() => void) | undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const code = useRef<HTMLElement>(null);
  const [copyState, setCopyState] = useState<"copied" | "failed">();
  const copyLabel = t(cloudTask ? "history.copyCloudId" : outputFolder ? "workspace.task.copyId" : "history.copyRunId");
  const feedback = copyState === "copied" ? t("workspace.task.idCopied")
    : copyState === "failed" ? t("workspace.task.idCopyFailed") : undefined;
  const Icon = copyState === "copied" ? Check : copyState === "failed" ? AlertCircle : Copy;

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(taskId);
      setCopyState("copied");
    } catch {
      // Keep the visible ID selected if the renderer cannot write to the clipboard.
      const selection = window.getSelection();
      if (selection && code.current) {
        const range = document.createRange();
        range.selectNodeContents(code.current);
        selection.removeAllRanges();
        selection.addRange(range);
        try {
          if (document.execCommand?.("copy")) {
            setCopyState("copied");
            return;
          }
        } catch {
          // The selected text is available for a manual copy.
        }
      }
      setCopyState("failed");
    }
  };

  return (
    <div className="copyable-task-id">
      <code ref={code} title={outputFolder ?? taskId}>{taskId}</code>
      <button aria-label={copyLabel} className="icon-button" onClick={() => void copy()} title={feedback ?? copyLabel} type="button">
        <Icon aria-hidden="true" size={14} />
      </button>
      {onLocate ? (
        <button className="copyable-task-id__locate" onClick={onLocate} type="button">
          <FolderSearch aria-hidden="true" size={14} />
          {t("workspace.task.locateOutput")}
        </button>
      ) : null}
      <span aria-live="polite" className="sr-only">{feedback}</span>
    </div>
  );
}
