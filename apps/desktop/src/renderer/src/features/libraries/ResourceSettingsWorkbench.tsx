import { PinnedResourcePreview } from "./PinnedResourcePreview.js";

import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResourceScope } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import { LibraryWorkbench, scopeLabel, updatedLabel } from "./LibraryWorkbench.js";
import { ResourceSettingsEditor } from "./ResourceSettingsEditor.js";
import { ResourceLoadMore } from "./ResourceLoadMore.js";
import { ResourceDiagnostics } from "./ResourceDetailStatus.js";
import { resourceIdentityKey, settingsTarget, useSettingsResources, type ResourceSettingsProps, type SettingsScopeFilter, type SettingsRow } from "./ResourceSettingsData.js";
export function ResourceSettingsWorkbench(props: ResourceSettingsProps & {
  readonly kind: "knowledge" | "memory";
}) {
  const {
    api,
    kind,
    projects,
    onDetailChange,
    utilityReady
  } = props;
  const {
    t
  } = useI18n();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<SettingsScopeFilter>(props.initialReference?.scope.kind === "project" ? `project:${props.initialReference.scope.project_id}` : props.initialReference ? "global" : "all");
  const [origin, setOrigin] = useState<"all" | "system" | "user" | "agent">("all");
  const [updated, setUpdated] = useState("all");
  const [lifecycle, setLifecycle] = useState<"live" | "trashed" | "all">(props.initialReference ? "all" : "live");
  const [creating, setCreating] = useState<"memory" | "collection" | "document">();
  const [selectedCollection, setSelectedCollection] = useState<SettingsRow>();
  const collectionKey = selectedCollection ? resourceIdentityKey(selectedCollection.descriptor.ref) : undefined;
  const updatedAfter = useMemo(() => updated === "recent" ? new Date(Date.now() - 7 * 86400000).toISOString() : undefined, [updated]);
  const catalogFilters = { ...(origin === "all" ? {} : { origin }), ...(updatedAfter ? { updated_after: updatedAfter } : {}) };
  const data = useSettingsResources(props, kind, scope, search, lifecycle, { ...catalogFilters, ...(kind === "knowledge" ? { knowledge_subtype: "collection" as const } : {}) });
  const collectionReference = selectedCollection?.descriptor.ref;
  const documentData = useSettingsResources({ ...props, utilityReady: kind === "knowledge" && utilityReady }, "knowledge", scope, search, lifecycle, {
    ...catalogFilters, knowledge_subtype: "document",
    ...(collectionReference ? { knowledge_collection: { kind: "knowledge" as const, scope: collectionReference.scope, id: collectionReference.id } } : {})
  }, undefined, true);
  const collectionsPane = useRef<HTMLElement>(null);
  const documentsPane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (collectionsPane.current) collectionsPane.current.scrollTop = 0;
  }, [data.identity]);
  useLayoutEffect(() => {
    if (documentsPane.current) documentsPane.current.scrollTop = 0;
  }, [documentData.identity]);
  const importEpoch = useRef(0),
    importBusy = useRef(false);
  const importIdentity = useRef({
    api,
    scope
  });
  if (importIdentity.current.api !== api || importIdentity.current.scope !== scope) {
    importEpoch.current++;
    importBusy.current = false;
    importIdentity.current = {
      api,
      scope
    };
  }
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(false);
  useEffect(() => {
    setCreating(undefined);
    setSelectedCollection(undefined);
    setImportError(false);
    setImporting(false);
  }, [api, scope]);
  const filtered = data.records;
  const collections = filtered.filter(item => item.subtype === "collection");
  const activeCollection = selectedCollection ?? collections[0];
  const collectionTitle = collections.find(item => resourceIdentityKey(item.descriptor.ref) === collectionKey)?.descriptor.name ?? selectedCollection?.descriptor.name;
  const documents = documentData.records;
  const actualScope: ResourceScope = scope.startsWith("project:") ? {
    kind: "project",
    project_id: scope.slice(8)
  } : {
    kind: "global"
  };
  const selected = data.detail;
  const mutate: typeof data.mutate = async (targetScope, action) => {
    const saved = await data.mutate(targetScope, action);
    if (saved && kind === "knowledge") documentData.refresh();
    return saved;
  };
  const editorKind = creating ?? (selected && "subtype" in selected.body ? selected.body.subtype : "memory");
  const editor = creating || selected ? <ResourceSettingsEditor key={`${data.identity}:${creating ? `new:${creating}` : resourceIdentityKey(selected!.descriptor.ref)}`} api={api} projects={projects} kind={editorKind} {...creating || !selected ? {} : {
    record: selected
  }} scope={creating === "document" && activeCollection ? activeCollection.descriptor.ref.scope : actualScope} collections={collections} {...activeCollection ? {
    selectedCollection: activeCollection.descriptor.ref
  } : {}} busy={data.submitting || data.settling || data.pending.length > 0} mutate={mutate} onSaved={() => setCreating(undefined)} /> : <p className="library-detail-state">{t("library.detail.empty")}</p>;
  const select = (row: SettingsRow) => {
    setCreating(undefined);
    if (row.subtype === "collection") {
      setSelectedCollection(row);
    }
    data.select(resourceIdentityKey(row.descriptor.ref));
  };
  const row = (item: SettingsRow) => <div className="library-record-row" key={resourceIdentityKey(item.descriptor.ref)} role="listitem"><button className="library-row-select" aria-current={data.selected === resourceIdentityKey(item.descriptor.ref) ? "true" : undefined} aria-label={t(kind === "memory" ? "memory.select" : "knowledge.select", {
      name: item.descriptor.name
    })} type="button" onClick={() => select(item)}><span className="library-row-title">{item.descriptor.name}</span><span>{scopeLabel(item.descriptor.ref.scope, projects, t("library.scope.global"))}</span><span>{item.descriptor.system_protected ? t("library.origin.packaged") : item.descriptor.origin === "agent" ? t("library.origin.agentAdded") : t("library.origin.human")}{item.descriptor.default_bindings.length ? ` · ${t("resourceSettings.defaultBadge")}` : ""}</span><span>{item.descriptor.status.effective_ref ? t(item.descriptor.system_protected?"resourceSettings.builtinAvailable":"resourceSettings.available") : t("resourceSettings.candidate")}</span><time dateTime={item.descriptor.updated_at}>{updatedLabel(item.descriptor.updated_at)}</time></button></div>;
  const knowledgeList = <div className="knowledge-layout-region">
    <div className="knowledge-master-detail">
      <section className="knowledge-collections-pane" aria-label={t("knowledge.collections")} ref={collectionsPane} tabIndex={0}>
        <h3>{t("knowledge.collections")}</h3>
        <button
          className="knowledge-collection-select knowledge-all-documents"
          aria-current={!collectionKey ? "true" : undefined}
          type="button"
          onClick={() => { setSelectedCollection(undefined); }}
        >{t("resourceSettings.allDocuments")}</button>
        {data.error ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[data.error]} /></div> : data.loading ? <p className="library-detail-state" role="status">{t("common.loading")}</p> : <div className="library-record-list knowledge-collection-list" role="list" aria-label={t("knowledge.collections")}>
          {collections.map(item => <div className="knowledge-collection-row" role="listitem" key={resourceIdentityKey(item.descriptor.ref)}>
            <button
              className="knowledge-collection-select"
              aria-current={collectionKey === resourceIdentityKey(item.descriptor.ref) ? "true" : undefined}
              aria-label={t("knowledge.select", { name: item.descriptor.name })}
              title={`${item.descriptor.status.effective_ref ? t("resourceSettings.available") : t("resourceSettings.candidate")} · ${updatedLabel(item.descriptor.updated_at)}`}
              type="button"
              onClick={() => select(item)}
            >
              <span className="knowledge-collection-name">{item.descriptor.name}</span>
              <span className="knowledge-collection-meta">
                {scopeLabel(item.descriptor.ref.scope, projects, t("library.scope.global"))}
                {" · "}
                {item.descriptor.system_protected ? t("library.origin.packaged") : item.descriptor.origin === "agent" ? t("library.origin.agentAdded") : t("library.origin.human")}
                {item.descriptor.default_bindings.length ? ` · ${t("resourceSettings.defaultBadge")}` : ""}
              </span>
            </button>
          </div>)}
        </div>}
        <ResourceLoadMore loadMore={data.loadMore} loading={data.loadingMore} error={data.loadMoreError} disabled={data.loading || !utilityReady || data.submitting || data.settling} />
      </section>
      <section className="knowledge-documents-pane" aria-label={t("knowledge.documents")} ref={documentsPane} tabIndex={0}>
        <h3>{collectionTitle ?? t("knowledge.documents")}</h3>
        {documentData.error ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[documentData.error]} /></div> : documentData.loading ? <p className="library-detail-state" role="status">{t("common.loading")}</p> : documents.length ? <div className="library-record-list" role="list" aria-label={t("knowledge.documents")}>
          {documents.map(row)}
        </div> : <p className="library-detail-state">{t("library.empty")}</p>}
        <ResourceLoadMore loadMore={documentData.loadMore} loading={documentData.loadingMore} error={documentData.loadMoreError} disabled={documentData.loading || !utilityReady || data.submitting || data.settling} />
      </section>
    </div>
  </div>;
  const importFile = async (retainedScope?: ResourceScope) => {
    if (importBusy.current) return;
    importBusy.current = true;
    setImporting(true);
    setImportError(false);
    const epoch = importEpoch.current,
      targetScope = retainedScope ?? activeCollection?.descriptor.ref.scope ?? actualScope;
    try {
      const result = await api.importKnowledge({
        target: settingsTarget(targetScope),
        ...(activeCollection ? {
          collection_ref: {
            ...activeCollection.descriptor.ref,
            kind: "knowledge"
          }
        } : {})
      });
      if (epoch !== importEpoch.current) return;
      if (result.kind === "error") throw Error(result.code);
      data.refresh();
      documentData.refresh();
    } catch (failure) {
      if (epoch === importEpoch.current) {
        setImportError(true);
        data.setError(String(failure));
      }
    } finally {
      if (epoch === importEpoch.current) {
        importBusy.current = false;
        setImporting(false);
      }
    }
  };
  return <LibraryWorkbench heading={t(kind === "memory" ? "memory.heading" : "knowledge.heading")} description={t(kind === "memory" ? "memory.description" : "knowledge.workbenchDescription")} usageLabel={t(kind === "memory" ? "memory.contextBehavior" : "knowledge.contextBehavior")} onDetailChange={onDetailChange} detail={<><PinnedResourcePreview api={api} reference={props.initialReference} current={selected?.descriptor.ref}/>{editor}</>} detailIdentity={`${data.identity}:${creating ?? data.selected ?? "empty"}:${selected?.descriptor.ref.digest ?? ""}:${selected?.descriptor.state_revision ?? 0}:${data.submitting}:${data.settling}:${data.pending.length}`} {...data.error && kind === "memory" ? {
    error: data.error
  } : {}} loading={kind === "memory" && data.loading || !utilityReady} listIdentity={data.identity} listFooter={kind === "memory" ? <ResourceLoadMore loadMore={data.loadMore} loading={data.loadingMore} error={data.loadMoreError} disabled={data.loading || !utilityReady || data.submitting || data.settling} /> : undefined} onSearchChange={setSearch} search={search} actions={<><button className="action-button library-control" type="button" onClick={() => setCreating(kind === "memory" ? "memory" : "collection")}><Plus aria-hidden="true" size={15} />{t(kind === "memory" ? "memory.new" : "knowledge.new")}</button>{kind === "knowledge" ? <><button className="action-button library-control" type="button" onClick={() => setCreating("document")}>{t("knowledge.newDocument")}</button><button className="secondary-button library-control" type="button" disabled={importing} onClick={() => void importFile()}>{t(importError ? "resourceSettings.retryImport" : "resourceSettings.import")}</button></> : null}<button className="secondary-button library-control library-toolbar-refresh" type="button" disabled={data.loading || !utilityReady} onClick={() => { if (kind === "knowledge") { data.refresh(); documentData.refresh(); } else data.restart(); }} aria-label={t("resourceSettings.refresh")}><RefreshCw size={15} /></button></>} filters={<><select aria-label={t("library.scope")} className="library-control" value={scope} onChange={event => setScope(event.currentTarget.value as SettingsScopeFilter)}><option value="all">{t("library.scope.all")}</option><option value="global">{t("library.scope.global")}</option>{projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}</select><select aria-label={t("library.origin")} className="library-control" value={origin} onChange={event => setOrigin(event.currentTarget.value as typeof origin)}><option value="all">{t("library.origin.all")}</option><option value="user">{t("library.origin.human")}</option><option value="agent">{t("library.origin.agentAdded")}</option><option value="system">{t("library.origin.packaged")}</option></select><select aria-label={t("library.updated")} className="library-control" value={updated} onChange={event => setUpdated(event.currentTarget.value)}><option value="all">{t("library.updated.all")}</option><option value="recent">{t("library.updated.recent")}</option></select><select aria-label={t("resourceSettings.lifecycle")} className="library-control" value={lifecycle} onChange={event => setLifecycle(event.currentTarget.value as typeof lifecycle)}><option value="live">{t("resourceSettings.live")}</option><option value="trashed">{t("resourceSettings.trash")}</option><option value="all">{t("library.scope.all")}</option></select></>} list={<>{data.imports.map(importScope => <div role="alert" className="library-conflict" key={JSON.stringify(importScope)}><p>{t("resourceSettings.pendingImport")}</p><button className="secondary-button library-control" type="button" disabled={importing} onClick={() => void importFile(importScope)}>{t("resourceSettings.retryImport")}</button></div>)}{data.pending.map(operation => <div className="library-conflict" role="alert" key={JSON.stringify(operation.scope)}><p>{t("resourceSettings.pending")}: {operation.action.kind}</p><button className="secondary-button library-control" type="button" disabled={data.submitting || operation.running} onClick={() => void mutate(operation.scope, {
        kind: "retry"
      })}>{t("resourceSettings.retry")}</button></div>)}{kind === "memory" ? <div aria-label={t("memory.list")} className="library-record-list" role="list">{filtered.map(row)}</div> : knowledgeList}</>} />;
}
