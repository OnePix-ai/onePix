import { useEffect, useRef } from "react";

import type { WorkspacePanel } from "./workspace-state.js";

interface ActivePointer {
  cleanup(): void;
  lastValue: number;
  readonly pointerId: number;
}

export interface WorkspaceResizeHandleProps {
  readonly disabled?: boolean;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  onChange(value: number): void;
  onCommit(value: number): void;
  onReset(): void;
  readonly panel: WorkspacePanel;
  readonly value: number;
}

export function WorkspaceResizeHandle({
  disabled = false,
  label,
  max,
  min,
  onChange,
  onCommit,
  onReset,
  panel,
  value,
}: WorkspaceResizeHandleProps): React.JSX.Element {
  const handle = useRef<HTMLDivElement>(null);
  const activePointer = useRef<ActivePointer | undefined>(undefined);

  const finishPointer = (commit = false): void => {
    const active = activePointer.current;
    if (active === undefined) return;
    activePointer.current = undefined;
    if (commit) onCommit(active.lastValue);
    active.cleanup();
  };

  useEffect(() => () => finishPointer(), []);

  const changeByVisualDelta = (delta: number): void => {
    const next = panel === "sidebar" ? value + delta : value - delta;
    onChange(next);
    onCommit(next);
  };

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={value}
      className={`workspace-resize-handle workspace-resize-handle--${panel}`}
      onDoubleClick={disabled ? undefined : onReset}
      onKeyDown={(event) => {
        if (disabled) return;
        const step = event.shiftKey ? 32 : 8;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          changeByVisualDelta(-step);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          changeByVisualDelta(step);
        } else if (event.key === "Home") {
          event.preventDefault();
          const next = panel === "sidebar" ? min : max;
          onChange(next);
          onCommit(next);
        } else if (event.key === "End") {
          event.preventDefault();
          const next = panel === "sidebar" ? max : min;
          onChange(next);
          onCommit(next);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onReset();
        }
      }}
      onPointerDown={(event) => {
        if (disabled) return;
        if (event.button !== 0 || activePointer.current !== undefined) return;
        event.preventDefault();
        const pointerId = event.pointerId;
        const startX = event.clientX;
        const startValue = value;
        const target = event.currentTarget;
        try {
          target.setPointerCapture(pointerId);
        } catch {
          // Global listeners still retain the drag when capture is unavailable.
        }
        document.body.classList.add("workspace-is-resizing");

        const move = (pointerEvent: PointerEvent): void => {
          if (pointerEvent.pointerId !== pointerId) return;
          pointerEvent.preventDefault();
          const visualDelta = pointerEvent.clientX - startX;
          const next = panel === "sidebar"
            ? startValue + visualDelta
            : startValue - visualDelta;
          const active = activePointer.current;
          if (active !== undefined) active.lastValue = next;
          onChange(next);
        };
        const commit = (pointerEvent: PointerEvent): void => {
          if (pointerEvent.pointerId === pointerId) finishPointer(true);
        };
        const cancel = (pointerEvent: PointerEvent): void => {
          if (pointerEvent.pointerId === pointerId) finishPointer(false);
        };
        const cleanup = (): void => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", commit);
          window.removeEventListener("pointercancel", cancel);
          document.body.classList.remove("workspace-is-resizing");
          try {
            if (target.hasPointerCapture(pointerId)) {
              target.releasePointerCapture(pointerId);
            }
          } catch {
            // The element may already be detached during unmount.
          }
        };
        activePointer.current = { cleanup, lastValue: startValue, pointerId };
        window.addEventListener("pointermove", move, { passive: false });
        window.addEventListener("pointerup", commit);
        window.addEventListener("pointercancel", cancel);
      }}
      ref={handle}
      role="separator"
      tabIndex={disabled ? -1 : 0}
      title={label}
    />
  );
}
