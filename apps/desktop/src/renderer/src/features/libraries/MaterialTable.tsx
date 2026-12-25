import { ManagementAction } from "@onepix/dsh-integration/client";
import { Plus, Upload } from "lucide-react";
import { CatalogRefresh, CatalogSearch } from "./CatalogControls.js";
import { useState } from "react";
import type { AssetVersionRefV1, ProjectId, ResourceScope } from "@onepix/domain";
import type { MaterialQueryV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { ResourceLoadMore } from "./ResourceLoadMore.js";
import { MaterialMatchTerms, MaterialSemanticSearch } from "./MaterialSemanticSearch.js";
import { materialKey, useMaterialCatalog } from "./useMaterialCatalog.js";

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

export function MaterialTable({ api, scopes, projectNames, refresh, selected, onSelect, onCreate, onImport, available }: MaterialTableProps) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [semantic, setSemantic] = useState(false);
  const [kind, setKind] = useState<MaterialQueryV1["kind"]>("all");
  const [source, setSource] = useState<MaterialQueryV1["source"]>("all");
  const { result, loading, failed, loadingMore, loadMore, reload, appendFailed } =
    useMaterialCatalog(api, scopes, { query, kind, source, match: semantic ? "semantic" : "literal" }, refresh);
  const date = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const selectedKey = selected && materialKey(selected);

  return <section className="material-library">
    <div className="library-workbench-actions" role="group" aria-label={t("materials.files")}>
      <ManagementAction primary className="library-control" onClick={onCreate} disabled={!available}>
        <Plus aria-hidden="true" size={15} />{t("materialLibrary.create")}
      </ManagementAction>
      <ManagementAction className="library-control" onClick={onImport} disabled={!available}>
        <Upload aria-hidden="true" size={15} />{t("materialLibrary.import")}
      </ManagementAction>
      <CatalogRefresh label={t("common.refresh")} onClick={reload} disabled={!available} />
    </div>
    <div className="material-library-filters library-workbench-controls">
      <CatalogSearch showLabel label={t("materialLibrary.search")} value={query} maxLength={256} onChange={setQuery} />
      <div className="library-filters">
        <label>{t("materialLibrary.type")}<select value={kind} onChange={event => setKind(event.target.value as MaterialQueryV1["kind"])}>{(["all", "image", "audio", "video", "document", "subject"] as const).map(value => <option key={value} value={value}>{t(`materialLibrary.kind.${value}`)}</option>)}</select></label>
        <label>{t("materialLibrary.source")}<select value={source} onChange={event => setSource(event.target.value as MaterialQueryV1["source"])}>{(["all", "manual", "imported", "task"] as const).map(value => <option key={value} value={value}>{t(`materialLibrary.source.${value}`)}</option>)}</select></label>
      </div>
    </div>
    <MaterialSemanticSearch query={query} checked={semantic} onChange={setSemantic} />
    {loading ? <p role="status">{t("common.loading")}</p> : failed ? <p role="alert">{t("materialLibrary.loadFailed")} <ManagementAction onClick={reload}>{t("common.retry")}</ManagementAction></p> : null}
    {result?.pendingDeletes ? <p role="status">{t("materialLibrary.pendingDeletes", { count: result.pendingDeletes })}</p> : null}
    {failed && !result?.items.length ? null : <div className="material-table-scroll" aria-busy={loading || loadingMore}>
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
            <td>
              <button type="button" className="material-name" tabIndex={-1} title={row.description || row.name}>{row.name}</button>
              {row.description ? <small>{row.description}</small> : null}
              <MaterialMatchTerms terms={row.match?.terms} />
            </td>
            <td>{t(`materialLibrary.kind.${row.kind}`)}</td>
            <td>{t(`materialLibrary.source.${row.source}`)}</td>
            <td title={label}>{label}</td>
            <td>@{row.version.revision}</td><td>{row.reference_count}</td>
            <td>{row.updated_at ? date.format(new Date(row.updated_at)) : "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {!loading && !failed && result?.items.length === 0 ? <p className="material-empty" role="status">{t(query || kind !== "all" || source !== "all" ? "materialLibrary.noMatches" : "materialLibrary.empty")}</p> : null}
    <ResourceLoadMore loadMore={loadMore} loading={loadingMore} disabled={loading || failed || !available} error={appendFailed ? "load_failed" : undefined} />
  </section>;
}
