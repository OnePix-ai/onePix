import { X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../localization/LocaleProvider.js";

interface ConversationDetailsProps {
  readonly actions?: React.ReactNode;
  readonly children: React.ReactNode | ((close: () => void) => React.ReactNode);
  readonly ownerKey: string;
  readonly title: string;
  readonly summary?: string | undefined;
}

/** Conversation space stays fixed; detailed controls are mounted only on demand. */
export function ConversationDetails({ actions, children, ownerKey, title, summary }: ConversationDetailsProps): React.JSX.Element {
  const { t } = useI18n();
  const [openFor, setOpenFor] = useState<string>();
  const open = openFor === ownerKey;
  useLayoutEffect(() => { setOpenFor(undefined); }, [ownerKey]);
  const close = (): void => setOpenFor(undefined);
  return <section aria-label={title} className="conversation-detail-row">
    <strong title={title}>{title}</strong>
    {summary ? <span className="conversation-detail-summary" title={summary}>{summary}</span> : null}
    {actions ? <div className="conversation-detail-actions">{actions}</div> : null}
    <button aria-label={t("conversation.details.view", { title })} className="secondary-button" onClick={() => setOpenFor(ownerKey)} type="button">{t("conversation.details.viewShort")}</button>
    {open ? <DetailDialog onClose={close} title={title}>{typeof children === "function" ? children(close) : children}</DetailDialog> : null}
  </section>;
}

export function DetailDialog({ children, onClose, title }: { readonly children: React.ReactNode; readonly onClose: () => void; readonly title: string }): React.JSX.Element {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const requestClose = (): void => {
    // Existing work fields commit through onBlur; Escape must commit them too.
    const active = document.activeElement;
    if (active instanceof HTMLElement && ref.current?.contains(active) && active.matches("input, textarea, select")) active.blur();
    onClose();
  };
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      for (const media of dialog.querySelectorAll<HTMLMediaElement>("audio, video")) {
        media.pause();
        media.removeAttribute("src");
        media.load();
      }
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(":disabled")) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && (!dialog.contains(document.activeElement) || document.activeElement?.matches(":disabled"))) dialog.querySelector<HTMLButtonElement>("button")?.focus();
  });
  return createPortal(<dialog
    aria-labelledby={titleId} aria-modal="true" className="conversation-detail-dialog" ref={ref}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); requestClose(); }}
    onClick={event => { if (event.target === event.currentTarget) requestClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && !document.fullscreenElement) { event.preventDefault(); requestClose(); }
    }}
  >
    <header className="conversation-detail-dialog-heading"><h2 id={titleId}>{title}</h2><button aria-label={t("common.close")} className="icon-button" onClick={requestClose} title={t("common.close")} type="button"><X aria-hidden="true" size={18}/></button></header>
    <div className="conversation-detail-dialog-content">{children}</div>
  </dialog>, document.body);
}
