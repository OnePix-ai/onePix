import { Plus, X } from "lucide-react";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../localization/LocaleProvider.js";

type Anchor = RefObject<HTMLButtonElement | null>;

/** Mount outside the scrolling composer. Keep selectors mounted even while
 * their entry points are hidden so stored attachments are always validated. */
export function ComposerPopover({ anchor, id, label, open, kind, onClose, children }: {
  anchor: Anchor; id: string; label: string; open: boolean; kind: "attachments" | "models";
  onClose(open: false): void; children: ReactNode;
}) {
  const { t } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const surface = panel.current;
    const button = anchor.current;
    if (!open || !surface || !button) return;
    function position() {
      const box = button!.getBoundingClientRect();
      const margin = 12, gap = 7;
      const above = box.top - margin - gap;
      const below = window.innerHeight - box.bottom - gap - margin;
      const up = above >= below;
      const element = surface!;
      const edge = kind === "attachments" ? box.left : box.right - element.offsetWidth;
      element.style.left = Math.max(margin, Math.min(edge, window.innerWidth - element.offsetWidth - margin)) + "px";
      element.style.maxHeight = Math.max(0, up ? above : below) + "px";
      element.style.top = up ? "auto" : box.bottom + gap + "px";
      element.style.bottom = up ? window.innerHeight - box.top + gap + "px" : "auto";
    }
    function dismiss(event: Event) {
      if (event.target instanceof Node && !button!.contains(event.target) && !surface!.contains(event.target)) onClose(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose(false);
      button!.focus({ preventScroll: true });
    }
    position();
    (surface.querySelector<HTMLElement>("button:not(:disabled)") ?? surface).focus({ preventScroll:true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    observer?.observe(surface);
    observer?.observe(button);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("keydown", escape);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open, anchor, kind, onClose]);
  return createPortal(<div id={id} aria-label={label} role="dialog" ref={panel} hidden={!open}
    className={"composer-popover composer-popover--" + kind} tabIndex={-1}>
    {kind === "models" && <header>
      <strong>{label}</strong>
      <button type="button" className="icon-button" aria-label={t("common.close")} onClick={()=>{
        onClose(false); anchor.current?.focus({ preventScroll: true });
      }}><X size={16} aria-hidden /></button>
    </header>}
    {children}
  </div>, document.body);
}

export type ComposerSource = "skill" | "material" | "shot";
export type SourceRequest = RefObject<Partial<Record<ComposerSource, () => void>>>;
const AttachmentMenu = createContext<{ anchor: Anchor; setOpen(open: boolean): void; sourceRequest:SourceRequest | undefined } | null>(null);
export function useAttachmentMenu() { return useContext(AttachmentMenu); }

export function ComposerAddMenu({ children, disabled, sourceRequest }: { children: ReactNode; disabled: boolean; sourceRequest?:SourceRequest }) {
  const { t } = useI18n();
  const label = t("agent.action.addAttachments");
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  return <>
    <button ref={anchor} className="composer-add-button" type="button" aria-label={label} title={label}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={id} disabled={disabled}
      onClick={() => setOpen(!open)}><Plus size={19} aria-hidden /></button>
    <ComposerPopover id={id} anchor={anchor} label={label} open={open} kind="attachments" onClose={setOpen}>
      <AttachmentMenu.Provider value={{anchor, setOpen, sourceRequest}}>{children}</AttachmentMenu.Provider>
    </ComposerPopover>
  </>;
}
