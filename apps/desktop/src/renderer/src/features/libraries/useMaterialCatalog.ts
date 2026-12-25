import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sameResourceScope, type AssetVersionRefV1, type ResourceScope } from "@onepix/domain";
import type { MaterialQueryV1, MaterialValueV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { requestMaterial } from "./material-client.js";

type CatalogPage = { scopeIndex: number; cursor?: NonNullable<MaterialQueryV1["cursor"]> };
type MaterialList = {
  items: Extract<MaterialValueV1, { kind: "page" }>["items"];
  next: CatalogPage | undefined;
  pendingDeletes: number;
  lastScopePendingDeletes: number;
};
type CatalogIdentity = { api: OnePixApi["taskResources"]; scopes: readonly ResourceScope[]; filter: Omit<MaterialQueryV1, "cursor"> };
type CatalogView = {
  identity: CatalogIdentity;
  data: MaterialList | undefined;
  status: "loading" | "appending" | "ready" | "failed" | "append-failed";
};

export const materialKey = (version: AssetVersionRefV1) => JSON.stringify([version.scope, version.asset_id]);

/** Shared scoped search, cursor verification, and snapshot refresh for the library and conversation picker. */
export function useMaterialCatalog(
  api: OnePixApi["taskResources"],
  scopes: readonly ResourceScope[],
  { query, kind, source, match }: Pick<MaterialQueryV1, "query" | "kind" | "source" | "match">,
  refresh = 0,
) {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<CatalogView>();
  const scopesKey = JSON.stringify(scopes);
  const semantic = match === "semantic" && !!query.trim();
  const identity = useMemo<CatalogIdentity>(() => ({
    api, scopes: JSON.parse(scopesKey),
    filter: {query, kind, source, page_size: 20, ...(semantic ? {match:"semantic"} : {})},
  }), [api, scopesKey, query, kind, source, semantic]);
  const lastResult = useRef<{ identity: CatalogIdentity; data: MaterialList } | undefined>(undefined);
  const append = useRef<((page: CatalogPage) => void) | undefined>(undefined);
  const current = view?.identity === identity ? view : undefined;
  const result = current?.data;
  const nextPage = result?.next;
  const loadMore = useCallback(() => { if (nextPage) append.current?.(nextPage); }, [nextPage]);

  useEffect(() => {
    const { api, scopes, filter } = identity;
    let active = true;
    let pending = false;
    let loaded = lastResult.current?.identity === identity ? lastResult.current.data : undefined;
    const readThrough = async (minimum: number, existing?: MaterialList, firstLoad = false) => {
      let data: MaterialList = existing ?? { items: [], next: scopes.length ? { scopeIndex: 0 } : undefined, pendingDeletes: 0, lastScopePendingDeletes: 0 };
      while (data.next) {
        const { scopeIndex, cursor } = data.next;
        const scope = scopes[scopeIndex]!;
        const page = await requestMaterial(api, scope, { kind: "list", filter: { ...filter, ...(cursor ? { cursor } : {}) } });
        if (!active) throw Error("material_request_stale");
        if (page.kind !== "page" || !sameResourceScope(page.scope, scope) || page.offset !== (cursor?.offset ?? 0) ||
          page.items.some(row => !sameResourceScope(row.version.scope, scope))) throw Error("material_page_mismatch");
        const continuation = page.next_cursor;
        if ((cursor && cursor.catalog_revision !== page.catalog_revision) || (continuation && (
          continuation.catalog_revision !== page.catalog_revision || continuation.offset !== page.offset + page.items.length ||
          continuation.offset <= page.offset || continuation.offset >= page.total_count || (cursor && cursor.query_digest !== continuation.query_digest)
        ))) throw Error("cursor_invalid");
        const items = [...data.items, ...page.items];
        if (new Set(items.map(row => materialKey(row.version))).size !== items.length) throw Error("cursor_invalid");
        const next = continuation ? { scopeIndex, cursor: continuation }
          : scopeIndex + 1 < scopes.length ? { scopeIndex: scopeIndex + 1 } : undefined;
        const lastScopePendingDeletes = page.pending_delete_count ?? 0;
        const pendingDeletes = data.pendingDeletes + lastScopePendingDeletes - (cursor ? data.lastScopePendingDeletes : 0);
        data = { items, next, pendingDeletes, lastScopePendingDeletes };
        if (items.length >= minimum || (firstLoad && continuation)) break;
      }
      return data;
    };
    const fetch = async (appendPage: boolean) => {
      if (!active || pending) return;
      pending = true;
      setView({ identity, data: loaded, status: appendPage ? "appending" : "loading" });
      const minimum = loaded ? loaded.items.length + (appendPage ? 1 : 0) : filter.page_size;
      try {
        let data: MaterialList;
        try {
          data = await readThrough(minimum, appendPage ? loaded : undefined, !loaded);
        } catch (failure) {
          if (!active || !appendPage || !(failure instanceof Error) || !["cursor_invalid", "cursor_expired"].includes(failure.message)) throw failure;
          // Re-read the loaded extent atomically so changed ordering cannot skip or duplicate rows.
          data = await readThrough(minimum);
        }
        if (!active) return;
        loaded = data;
        lastResult.current = { identity, data };
        setView({ identity, data, status: "ready" });
      } catch {
        if (active) setView({ identity, data: loaded, status: appendPage ? "append-failed" : "failed" });
      } finally {
        pending = false;
      }
    };
    append.current = page => { if (loaded?.next === page) void fetch(true); };
    void fetch(false);
    return () => { active = false; append.current = undefined; };
  }, [identity, refresh, attempt]);

  const loading = !current || current.status === "loading";
  const failed = current?.status === "failed";
  const loadingMore = current?.status === "appending";
  const reload = () => setAttempt(n => n + 1);
  return { result, loading, failed, loadingMore, loadMore: nextPage ? loadMore : undefined, reload,
    appendFailed: current?.status === "append-failed" };
}
