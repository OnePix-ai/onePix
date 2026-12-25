import { VideoPlayer } from "../media/VideoPlayer.js";
import { LoaderCircle, RefreshCw, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../../localization/LocaleProvider.js";
import { AssistantMarkdown } from "../tasks/AssistantMarkdown.js";
import type { FilePreviewRequest } from "./useProjectFileActions.js";
import { StaticHtmlPreview } from "./StaticHtmlPreview.js";

interface ProjectFilePreviewProps {
  readonly label: string;
  readonly request: FilePreviewRequest;
  readonly onClose: () => void;
  readonly onRetry: () => void;
}

/** Mounted only on explicit preview. Native dialog supplies focus trapping and inert background. */
export function ProjectFilePreview({ label, request, onClose, onRetry }: ProjectFilePreviewProps): React.JSX.Element {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [failedGeneration, setFailedGeneration] = useState<number>();
  const preview = request.value;
  const failed = request.status === "error" || failedGeneration === request.generation;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previous = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      for (const media of dialog.querySelectorAll<HTMLMediaElement>("video, audio")) {
        media.pause();
        media.removeAttribute("src");
        media.load();
      }
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(":disabled")) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    // A retry button (or failed player) can disappear while it owns focus.
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.querySelector<HTMLButtonElement>("button")?.focus();
    }
  }, [request.generation, request.status, failedGeneration]);

  const retry = (
    <button aria-label={t("common.retry")} className="icon-button" onClick={onRetry} title={t("common.retry")} type="button">
      <RefreshCw aria-hidden="true" size={16} />
    </button>
  );

  return createPortal(
    <dialog
      aria-labelledby={titleId}
      aria-modal="true"
      className="project-file-preview-dialog"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={event => {
        // Portal events still bubble through an enclosing file drawer in React.
        event.stopPropagation();
        if (event.key === "Escape" && !document.fullscreenElement) {
          event.preventDefault();
          onClose();
        }
      }}
      ref={dialogRef}
    >
      <header className="project-file-preview-dialog-heading">
        <h2 id={titleId} title={label}>{label}</h2>
        <button aria-label={t("common.close")} className="icon-button" onClick={onClose} title={t("common.close")} type="button">
          <X aria-hidden="true" size={18} />
        </button>
      </header>
      <div className="project-file-preview-dialog-content">
        {request.status === "loading" ? (
          <div className="file-preview-state" role="status">
            <LoaderCircle aria-hidden="true" className="spin" size={16} />
            {t("workspace.files.previewLoading")}
          </div>
        ) : failed ? (
          <div className="file-panel-error" role="alert"><span>{t("workspace.files.previewFailed")}</span>{retry}</div>
        ) : preview?.kind === "html" ? (
          <StaticHtmlPreview
            html={preview.html}
            label={label}
            onClose={onClose}
            onError={() => setFailedGeneration(request.generation)}
          />
        ) : preview?.kind === "text" && /\.(?:md|markdown)$/iu.test(preview.label) ? (
          <MarkdownFilePreview key={request.generation} text={preview.text} />
        ) : preview?.kind === "text" ? (
          <>
            {preview.asset_summary ? <div className="file-preview-state" aria-label={t("assets.file.summary")}>
              <strong>{preview.asset_summary.name}</strong>
              <span>{t("assets.file.declaredViews", { count: preview.asset_summary.declared_views })}</span>
              <span>{t("assets.file.unverified")}</span>
              <span>{t(preview.asset_summary.assessment === "imported-claim" ? "assets.file.importedAssessment" : "assets.file.unassessed")}</span>
            </div> : null}
            <pre className="project-file-text-preview">{preview.text}</pre>
            {preview.truncated ? <p className="muted">{t("assets.file.truncated")}</p> : null}
          </>
        ) : preview?.kind !== "media" ? null : Date.parse(preview.expires_at) <= Date.now() ? (
          <div className="file-preview-state">{t("workspace.files.expired")}{retry}</div>
        ) : preview.media_type.startsWith("video/") ? (
          <VideoPlayer label={preview.label} onError={() => setFailedGeneration(request.generation)} src={preview.url} />
        ) : preview.media_type.startsWith("audio/") ? (
          <audio aria-label={preview.label} controls onError={() => setFailedGeneration(request.generation)} preload="metadata" src={preview.url} />
        ) : (
          <img alt={preview.label} onError={() => setFailedGeneration(request.generation)} src={preview.url} />
        )}
      </div>
    </dialog>, document.body,
  );
}

function MarkdownFilePreview({ text }: { readonly text: string }): React.JSX.Element {
  const { t } = useI18n();
  const [source, setSource] = useState(false);
  return <>
    <div className="segmented-choice project-markdown-modes" role="group" aria-label={t("workspace.files.markdownDisplay")}>
      <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>
        {t("workspace.files.markdownPreview")}
      </button>
      <button type="button" aria-pressed={source} onClick={() => setSource(true)}>
        {t("workspace.files.markdownSource")}
      </button>
    </div>
    {source ? (
      <pre className="project-file-text-preview project-markdown-source">{text}</pre>
    ) : (
      <article className="project-markdown-document"><AssistantMarkdown>{text}</AssistantMarkdown></article>
    )}
  </>;
}
