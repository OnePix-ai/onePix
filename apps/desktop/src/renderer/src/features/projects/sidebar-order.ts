export type SidebarOrder = Readonly<Record<string, readonly string[]>>;

export type SidebarOrderScope =
  | { readonly kind: "projects" }
  | { readonly kind: "project-tasks"; readonly projectId: string }
  | { readonly kind: "other-tasks" }
  | { readonly kind: "child-tasks"; readonly parentId: string };

export type SidebarDropPosition = "before" | "after";

const storageKey = "onepix.sidebar-order.v1";

export function sidebarOrderScopeKey(scope: SidebarOrderScope): string {
  if (scope.kind === "project-tasks") return JSON.stringify([scope.kind, scope.projectId]);
  if (scope.kind === "child-tasks") return JSON.stringify([scope.kind, scope.parentId]);
  return JSON.stringify([scope.kind]);
}

export function applySidebarOrder<T>(
  items: readonly T[], identity: (item: T) => string, order: SidebarOrder, scope: SidebarOrderScope,
): T[] {
  const saved = order[sidebarOrderScopeKey(scope)];
  if (!saved?.length) return [...items];

  const keyed = items.map(item => [identity(item), item] as const);
  const itemsById = new Map(keyed);
  const ranked = saved.filter(id => itemsById.has(id));
  const rankedIds = new Set(ranked);
  let rank = 0;
  // Reuse ranked slots so unranked and newly created siblings keep natural positions.
  return keyed.map(([id, item]) => rankedIds.has(id) ? itemsById.get(ranked[rank++]!)! : item);
}

export function moveSidebarSibling(
  order: SidebarOrder, scope: SidebarOrderScope, siblings: readonly string[], sourceId: string, targetId: string,
  position: SidebarDropPosition,
): SidebarOrder {
  const sourceIndex = siblings.indexOf(sourceId);
  const targetIndex = siblings.indexOf(targetId);
  if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) return order;

  const shiftedTarget = sourceIndex < targetIndex ? targetIndex - 1 : targetIndex;
  const insertionIndex = shiftedTarget + (position === "after" ? 1 : 0);
  if (sourceIndex === insertionIndex) return order;
  const moved = [...siblings];
  moved.splice(sourceIndex, 1);
  moved.splice(insertionIndex, 0, sourceId);

  const scopeKey = sidebarOrderScopeKey(scope);
  const loaded = new Set(siblings);
  let index = 0;
  // Across pagination only the loaded rows can be moved. Keep prior slots for the rest.
  const saved = (order[scopeKey] ?? []).map(id => loaded.has(id) ? moved[index++]! : id);
  return { ...order, [scopeKey]: [...saved, ...moved.slice(index)] };
}

export function readSidebarOrder(storage?: Pick<Storage, "getItem">): SidebarOrder {
  try {
    const saved: unknown = JSON.parse((storage ?? window.localStorage).getItem(storageKey) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    const orders: [string, readonly string[]][] = [];
    for (const [key, ids] of Object.entries(saved)) {
      if (Array.isArray(ids) && ids.every((id): id is string => typeof id === "string" && id.length > 0)) {
        orders.push([key, [...new Set(ids)]]);
      }
    }
    return Object.fromEntries(orders);
  } catch {
    return {};
  }
}

export function writeSidebarOrder(order: SidebarOrder, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? window.localStorage).setItem(storageKey, JSON.stringify(order));
  } catch { /* The current renderer still keeps its order when storage is unavailable. */ }
}
