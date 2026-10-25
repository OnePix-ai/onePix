import { useLayoutEffect, useRef } from "react";

export interface FocusDrawerProps {
  readonly children: React.ReactNode;
  readonly label: string;
  readonly onClose: () => void;
  readonly open: boolean;
  readonly restoreFocusRef: React.RefObject<HTMLElement | null>;
  readonly side: "left" | "right";
}

function tabbableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(
    "button, input, select, textarea, a[href], [tabindex]",
  )].filter((element) => !element.hasAttribute("disabled") && element.tabIndex >= 0);
}

export function FocusDrawer({
  children,
  label,
  onClose,
  open,
  restoreFocusRef,
  side,
}: FocusDrawerProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const panel = panelRef.current;
    const first = panel === null ? undefined : tabbableElements(panel)[0];
    (first ?? panel)?.focus();

    return () => {
      previouslyFocusedRef.current = null;
      restoreFocusRef.current?.focus();
    };
  }, [open, restoreFocusRef]);

  if (!open) return null;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const fullscreen = document.fullscreenElement;
    if (fullscreen && event.currentTarget.contains(fullscreen)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;

    const panel = panelRef.current;
    if (panel === null) return;
    const elements = tabbableElements(panel);
    if (elements.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = elements[0]!;
    const last = elements[elements.length - 1]!;
    const active = document.activeElement;
    if (!elements.includes(active as HTMLElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="workspace-drawer-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-label={label}
        aria-modal="true"
        className={`workspace-drawer-panel workspace-drawer-panel--${side}`}
        onKeyDown={handleKeyDown}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}
