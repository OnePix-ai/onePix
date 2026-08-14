import { useEffect, useRef } from "react";

import type { WorkspacePanel } from "./workspace-state.js";

interface ActivePointer {
  cleanup(): void;
  readonly pointerId: number;
}

export interface WorkspaceResizeHandleProps {
  readonly label: string;
  readonly max: number;
  readonly min: number;
  onChange(value: number): void;
  onReset(): void;
  readonly panel: WorkspacePanel;
  readonly value: number;
}

export function WorkspaceResizeHandle({
  label,
  max,
  min,
  onChange,
  onReset,
  panel,
  value,
}: WorkspaceResizeHandleProps): React.JSX.Element {
  const handle = useRef<HTMLDivElement>(null);
  const activePointer = useRef<ActivePointer | undefined>(undefined);

  const finishPointer = (): void => {
    const active = activePointer.current;
    if (active === undefined) return;
    activePointer.current = undefined;
    active.cleanup();
  };

  useEffect(() => () => finishPointer(), []);

  const changeByVisualDelta = (delta: number): void => {
    onChange(panel === "sidebar" ? value + delta : value - delta);
  };

  return (
    <div
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={value}
      className={`workspace-resize-handle workspace-resize-handle--${panel}`}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          changeByVisualDelta(-step);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          changeByVisualDelta(step);
        } else if (event.key === "Home") {
          event.preventDefault();
          onChange(panel === "sidebar" ? min : max);
        } else if (event.key === "End") {
          event.preventDefault();
          onChange(panel === "sidebar" ? max : min);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onReset();
        }
      }}
      onPointerDown={(event) => {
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
          onChange(
            panel === "sidebar"
              ? startValue + visualDelta
              : startValue - visualDelta,
          );
        };
        const end = (pointerEvent: PointerEvent): void => {
          if (pointerEvent.pointerId === pointerId) finishPointer();
        };
        const cleanup = (): void => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          document.body.classList.remove("workspace-is-resizing");
          try {
            if (target.hasPointerCapture(pointerId)) {
              target.releasePointerCapture(pointerId);
            }
          } catch {
            // The element may already be detached during unmount.
          }
        };
        activePointer.current = { cleanup, pointerId };
        window.addEventListener("pointermove", move, { passive: false });
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
      }}
      ref={handle}
      role="separator"
      tabIndex={0}
      title={label}
    />
  );
}
