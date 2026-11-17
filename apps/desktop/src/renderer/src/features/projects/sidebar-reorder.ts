import { createContext, useEffect, useRef, useState, type DragEvent, type HTMLAttributes } from "react";

import {
  applySidebarOrder,
  moveSidebarSibling,
  readSidebarOrder,
  sidebarOrderScopeKey,
  writeSidebarOrder,
  type SidebarDropPosition,
  type SidebarOrderScope,
} from "./sidebar-order.js";

export interface SidebarReorderBinding {
  readonly handle: HTMLAttributes<HTMLElement>;
  readonly target: HTMLAttributes<HTMLDivElement> & { readonly "data-sidebar-drop"?: SidebarDropPosition };
}

type DragRow = { readonly scope: string; readonly id: string };
type DropRow = DragRow & { readonly position: SidebarDropPosition };
const dragType = "application/x-onepix-sidebar-order";

function dropPosition(event: DragEvent<HTMLElement>): SidebarDropPosition {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? "before" : "after";
}

export function useSidebarReordering() {
  const [order, setOrder] = useState(readSidebarOrder);
  const [dropRow, setDropRow] = useState<DropRow>();
  const dragged = useRef<DragRow | undefined>(undefined);
  useEffect(() => { writeSidebarOrder(order); }, [order]);

  function finishDrag() {
    dragged.current = undefined;
    setDropRow(undefined);
  }

  function arrange<T>(items: readonly T[], identity: (item: T) => string, scope: SidebarOrderScope) {
    const ordered = applySidebarOrder(items, identity, order, scope);
    const ids = ordered.map(identity);
    const scopeKey = sidebarOrderScopeKey(scope);
    const move = (source: string, target: string, position: SidebarDropPosition) =>
      setOrder(current => moveSidebarSibling(current, scope, ids, source, target, position));

    function binding(id: string): SidebarReorderBinding | undefined {
      if (ids.length < 2) return undefined;
      const dropSource = () => {
        const source = dragged.current;
        return source?.scope === scopeKey && source.id !== id && ids.includes(source.id) ? source : undefined;
      };
      const shownDrop = dropRow?.scope === scopeKey && dropRow.id === id ? dropRow.position : undefined;
      return {
        handle: {
          "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
          draggable: true,
          onDragStart(event) {
            event.dataTransfer.setData(dragType, id);
            event.dataTransfer.effectAllowed = "move";
            dragged.current = { scope: scopeKey, id };
          },
          onDragEnd: finishDrag,
          onKeyDown(event) {
            if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const position = event.key === "ArrowUp" ? "before" : event.key === "ArrowDown" ? "after" : undefined;
            if (!position) return;
            event.preventDefault();
            const target = ids[ids.indexOf(id) + (position === "before" ? -1 : 1)];
            if (target) move(id, target, position);
          },
        },
        target: {
          ...(shownDrop ? { "data-sidebar-drop": shownDrop } : {}),
          onDragOver(event) {
            if (!dropSource()) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const position = dropPosition(event);
            setDropRow(current => current?.scope === scopeKey && current.id === id && current.position === position
              ? current : { scope: scopeKey, id, position });
          },
          onDragLeave(event) {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDropRow(current => current?.scope === scopeKey && current.id === id ? undefined : current);
          },
          onDrop(event) {
            const source = dropSource();
            if (!source) return;
            event.preventDefault();
            event.stopPropagation();
            move(source.id, id, dropPosition(event));
            finishDrag();
          },
        },
      };
    }
    return { items: ordered, binding };
  }

  return { arrange };
}

export const SidebarReorderingContext = createContext<ReturnType<typeof useSidebarReordering> | undefined>(undefined);
