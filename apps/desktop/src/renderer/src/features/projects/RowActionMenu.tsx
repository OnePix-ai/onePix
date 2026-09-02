import { MoreHorizontal } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";

export interface RowAction {
  readonly danger: boolean;
  readonly disabled?: boolean;
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly run: () => void;
}

interface RowActionMenuProps {
  readonly actions: readonly RowAction[];
  readonly menuLabel: string;
  readonly triggerLabel: string;
  readonly triggerRef?: RefObject<HTMLButtonElement | null>;
}

export function RowActionMenu({
  actions,
  menuLabel,
  triggerLabel,
  triggerRef,
}: RowActionMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const menuRoot = useRef<HTMLSpanElement>(null);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const firstAction = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const buttonRef = triggerRef ?? localTrigger;

  useEffect(() => {
    if (open) firstAction.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (event.target instanceof Node && menuRoot.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
  }, [open]);

  const close = (): void => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <span className="row-action-menu" ref={menuRoot}>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={triggerLabel}
        className="icon-button row-action-trigger"
        onClick={() => setOpen((current) => !current)}
        ref={buttonRef}
        title={triggerLabel}
        type="button"
      >
        <MoreHorizontal aria-hidden="true" size={16} />
      </button>
      {open ? (
        <span
          aria-label={menuLabel}
          className="row-action-popover"
          id={menuId}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          role="menu"
        >
          {actions.map((action, index) => (
            <button
              aria-label={action.label}
              className={`icon-button${action.danger ? " danger-icon-button" : ""}`}
              disabled={action.disabled}
              key={action.label}
              onClick={() => {
                action.run();
                close();
              }}
              ref={index === 0 ? firstAction : undefined}
              role="menuitem"
              title={action.label}
              type="button"
            >
              {action.icon}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}
