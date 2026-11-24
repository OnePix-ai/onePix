import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sameResourceScope, type AssetVersionRefV1, type ProjectId, type ResourceScope } from "@onepix/domain";
import type { MaterialQueryV1, MaterialValueV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { ResourceLoadMore } from "./ResourceLoadMore.js";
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
interface MaterialTableProps {
  api: OnePixApi["taskResources"];
  scopes: readonly ResourceScope[];
  projectNames: ReadonlyMap<ProjectId, string>;
  refresh: number;
  selected: AssetVersionRefV1 | undefined;
  onSelect: (version: AssetVersionRefV1) => void;
  onCreate: () => void;
  onImport: () => void;
  available: boolean;
}

const materialKey = (version: AssetVersionRefV1) => JSON.stringify([version.scope, version.asset_id]);

export function MaterialTable({ api, scopes, projectNames, refresh, selected, onSelect, onCreate, onImport, available }: MaterialTableProps) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<MaterialQueryV1["kind"]>("all");
  const [source, setSource] = useState<MaterialQueryV1["source"]>("all");
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<CatalogView>();
  const scopesKey = JSON.stringify(scopes);
  const identity = useMemo<CatalogIdentity>(() => ({ api, scopes: JSON.parse(scopesKey), filter: { query, kind, source, page_size: 20 } }), [api, scopesKey, query, kind, source]);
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
      let data: MaterialList = existing ?? { items: [], next: { scopeIndex: 0 }, pendingDeletes: 0, lastScopePendingDeletes: 0 };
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
  const date = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const selectedKey = selected && materialKey(selected);

  return <section className="material-library">
    <div className="material-library-toolbar">
      <button className="action-button" onClick={onCreate} disabled={!available}>{t("materialLibrary.create")}</button>
      <button className="secondary-button" onClick={onImport} disabled={!available}>{t("materialLibrary.import")}</button>
      <button className="secondary-button" onClick={reload} disabled={!available}>{t("common.refresh")}</button>
    </div>
    <div className="material-library-filters">
      <label>{t("materialLibrary.search")}<input type="search" value={query} maxLength={256} onChange={event => setQuery(event.target.value)} /></label>
      <label>{t("materialLibrary.type")}<select value={kind} onChange={event => setKind(event.target.value as MaterialQueryV1["kind"])}>{(["all", "image", "audio", "video", "document", "subject"] as const).map(value => <option key={value} value={value}>{t(`materialLibrary.kind.${value}`)}</option>)}</select></label>
      <label>{t("materialLibrary.source")}<select value={source} onChange={event => setSource(event.target.value as MaterialQueryV1["source"])}>{(["all", "manual", "imported", "task"] as const).map(value => <option key={value} value={value}>{t(`materialLibrary.source.${value}`)}</option>)}</select></label>
    </div>
    {loading ? <p role="status">{t("common.loading")}</p> : failed ? <p role="alert">{t("materialLibrary.loadFailed")} <button className="secondary-button" onClick={reload}>{t("common.retry")}</button></p> : null}
    {result?.pendingDeletes ? <p role="status">{t("materialLibrary.pendingDeletes", { count: result.pendingDeletes })}</p> : null}
    <div className="material-table-scroll" aria-busy={loading || loadingMore}>
      <table className="material-table">
        <thead><tr>{(["name", "type", "source", "scope", "version", "references", "updated"] as const).map(key => <th key={key} scope="col">{t(key === "scope" ? "library.scope" : `materialLibrary.${key}`)}</th>)}</tr></thead>
        <tbody>{result?.items.map(row => {
          const key = materialKey(row.version);
          const scope = row.version.scope;
          const label = scope.kind === "global" ? t("library.scope.global")
            : projectNames.get(scope.project_id) ?? t("materials.removedProject", { id: scope.project_id });
          return <tr key={key} tabIndex={0} onClick={() => onSelect(row.version)} onKeyDown={event => {
            if (event.target === event.currentTarget && ["Enter", " "].includes(event.key)) { event.preventDefault(); onSelect(row.version); }
          }} data-selected={key === selectedKey}>
            <td><button type="button" className="material-name" tabIndex={-1} title={row.description || row.name}>{row.name}</button>{row.description ? <small>{row.description}</small> : null}</td>
            <td>{t(`materialLibrary.kind.${row.kind}`)}</td>
            <td>{t(`materialLibrary.source.${row.source}`)}</td>
            <td title={label}>{label}</td>
            <td>@{row.version.revision}</td><td>{row.reference_count}</td>
            <td>{row.updated_at ? date.format(new Date(row.updated_at)) : "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {!loading && !failed && result?.items.length === 0 ? <p className="material-empty" role="status">{t(query || kind !== "all" || source !== "all" ? "materialLibrary.noMatches" : "materialLibrary.empty")}</p> : null}
    <ResourceLoadMore loadMore={nextPage ? loadMore : undefined} loading={loadingMore} disabled={loading || failed || !available} error={current?.status === "append-failed" ? "load_failed" : undefined} />
  </section>;
}
