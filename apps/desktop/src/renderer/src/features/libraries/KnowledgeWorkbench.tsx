import { ManagementAction } from "@onepix/dsh-integration/client";
import { PinnedResourcePreview } from "./PinnedResourcePreview.js";

import { Plus, Upload } from "lucide-react";
import { CatalogRefresh } from "./CatalogControls.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sameResourceScope, type ResourceRevisionRef, type ResourceScope } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import { LibraryWorkbench, scopeLabel, updatedLabel } from "./LibraryWorkbench.js";
import { ResourceSettingsEditor } from "./ResourceSettingsEditor.js";
import { ResourceLoadMore } from "./ResourceLoadMore.js";
import { ResourceDiagnostics } from "./ResourceDetailStatus.js";
import { resourceIdentityKey, settingsTarget, useSettingsResources, type ResourceSettingsProps, type SettingsScopeFilter, type SettingsRow } from "./ResourceSettingsData.js";
export function KnowledgeWorkbench(props: ResourceSettingsProps): React.JSX.Element {
  const {
    api,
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
  const [creating, setCreating] = useState<"collection" | "document">();
  const [selectedCollection, setSelectedCollection] = useState<{ ref: ResourceRevisionRef; name: string }>();
  const updatedAfter = useMemo(() => updated === "recent" ? new Date(Date.now() - 7 * 86400000).toISOString() : undefined, [updated]);
  const catalogFilters = { ...(origin === "all" ? {} : { origin }), ...(updatedAfter ? { updated_after: updatedAfter } : {}) };
  const data = useSettingsResources(props, "knowledge", scope, search, lifecycle, { ...catalogFilters, knowledge_subtype: "collection" });
  const selected = data.detail;
  const selectedBody = selected && data.selected === resourceIdentityKey(selected.descriptor.ref) ? selected.body : undefined;
  const collectionDetail = selectedBody && "subtype" in selectedBody && selectedBody.subtype === "collection" ? selected?.descriptor : undefined;
  const pinnedSelection = props.initialReference?.kind === "knowledge" && data.selected === resourceIdentityKey(props.initialReference);
  const pinnedCollection = pinnedSelection && selectedBody && "subtype" in selectedBody && selectedBody.subtype === "document" ? selectedBody.collection : undefined;
  const collections = data.records;
  const requestedCollection = collectionDetail?.ref ?? selectedCollection?.ref ?? pinnedCollection;
  const requestedCollectionKey = requestedCollection ? resourceIdentityKey(requestedCollection) : undefined;
  const activeCollection = requestedCollectionKey
    ? collections.find(item => resourceIdentityKey(item.descriptor.ref) === requestedCollectionKey)?.descriptor ?? collectionDetail
    : pinnedSelection ? undefined : collections[0]?.descriptor;
  const collectionReference = activeCollection?.ref ?? requestedCollection;
  const collectionKey = collectionReference ? resourceIdentityKey(collectionReference) : undefined;
  const collectionTitle = activeCollection?.name ?? selectedCollection?.name;
  const importBlocked = activeCollection && (activeCollection.system_protected || activeCollection.origin !== "user" || !activeCollection.status.effective_ref);
  const importHint = importBlocked ? t("resourceSettings.importCollectionRequired") : undefined;
  const searchDocuments = Boolean(search.trim()) && !pinnedSelection;
  const documentData = useSettingsResources({
    ...props,
    utilityReady: utilityReady && Boolean(collectionReference || searchDocuments),
  }, "knowledge", scope, search, lifecycle, {
    ...catalogFilters, knowledge_subtype: "document",
    ...(collectionReference ? { knowledge_collection: { kind: "knowledge" as const, scope: collectionReference.scope, id: collectionReference.id } } : {})
  }, undefined, true);
  const documents = collectionReference || searchDocuments ? documentData.records : [];
  const firstDocumentKey = documents[0] ? resourceIdentityKey(documents[0].descriptor.ref) : undefined;
  const automaticDetail = useRef<{ identity: string; key: string | undefined } | undefined>(undefined);
  useEffect(() => {
    if (creating || selectedCollection || pinnedSelection) return;
    const previous = automaticDetail.current;
    if (data.selected && data.selected !== collectionKey && data.selected !== previous?.key) return;
    if (previous?.identity === documentData.identity && previous.key === data.selected && data.selected !== collectionKey) return;
    const next = firstDocumentKey ?? collectionKey;
    automaticDetail.current = { identity: documentData.identity, key: next };
    if (next === data.selected) return;
    data.select(next);
  }, [collectionKey, creating, data.select, data.selected, documentData.identity, firstDocumentKey, pinnedSelection, selectedCollection]);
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
  const [importFailure, setImportFailure] = useState<{ scope: ResourceScope; message: string }>();
  useEffect(() => {
    setCreating(undefined);
    setSelectedCollection(undefined);
    setImportFailure(undefined);
    setImporting(false);
  }, [api, scope]);
  const actualScope: ResourceScope = scope.startsWith("project:") ? {
    kind: "project",
    project_id: scope.slice(8)
  } : {
    kind: "global"
  };
  const mutate: typeof data.mutate = async (targetScope, action) => {
    const saved = await data.mutate(targetScope, action);
    if (saved) documentData.refresh();
    return saved;
  };
  const editorKind = creating ?? (selected && "subtype" in selected.body ? selected.body.subtype : "collection");
  const editor = creating || selected ? <ResourceSettingsEditor key={`${data.identity}:${creating ? `new:${creating}` : resourceIdentityKey(selected!.descriptor.ref)}`} api={api} projects={projects} kind={editorKind} {...creating || !selected ? {} : {
    record: selected
  }} scope={creating === "document" && collectionReference ? collectionReference.scope : actualScope} collections={collections} {...collectionReference ? {
    selectedCollection: collectionReference
  } : {}} busy={data.submitting || data.settling || data.pending.length > 0} mutate={mutate} onSaved={() => setCreating(undefined)} /> : <p className="library-detail-state">{t("library.detail.empty")}</p>;
  const select = (row: SettingsRow) => {
    setCreating(undefined);
    if (row.subtype === "collection") {
      setSelectedCollection(row.descriptor);
    } else if (collectionReference && (!selectedCollection || resourceIdentityKey(selectedCollection.ref) !== collectionKey)) {
      setSelectedCollection({ ref: collectionReference, name: collectionTitle ?? collectionReference.id });
    }
    data.select(resourceIdentityKey(row.descriptor.ref));
  };
  const row = (item: SettingsRow) => <div className="library-record-row" key={resourceIdentityKey(item.descriptor.ref)} role="listitem"><button className="library-row-select" aria-current={data.selected === resourceIdentityKey(item.descriptor.ref) ? "true" : undefined} aria-label={t("knowledge.select", {
      name: item.descriptor.name
    })} type="button" onClick={() => select(item)}><span className="library-row-title">{item.descriptor.name}</span><span>{scopeLabel(item.descriptor.ref.scope, projects, t("library.scope.global"))}</span><span>{item.descriptor.system_protected ? t("library.origin.packaged") : item.descriptor.origin === "agent" ? t("library.origin.agentAdded") : t("library.origin.human")}{item.descriptor.default_bindings.length ? ` · ${t("resourceSettings.defaultBadge")}` : ""}</span><span>{item.descriptor.status.effective_ref ? t(item.descriptor.system_protected?"resourceSettings.builtinAvailable":"resourceSettings.available") : t("resourceSettings.candidate")}</span><time dateTime={item.descriptor.updated_at}>{updatedLabel(item.descriptor.updated_at)}</time></button></div>;
  const knowledgeList = <div className="knowledge-layout-region">
    <div className="knowledge-master-detail">
      <section className="knowledge-collections-pane" aria-label={t("knowledge.collections")} ref={collectionsPane} tabIndex={0}>
        <h3>{t("knowledge.collections")}</h3>
        {data.error ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[data.error]} /></div> : null}
        {data.loading ? <p className="library-detail-state" role="status">{t("common.loading")}</p> : collections.length ? <div className="library-record-list knowledge-collection-list" role="list" aria-label={t("knowledge.collections")}>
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
        </div> : <p className="library-detail-state">{t("library.empty")}</p>}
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
  const importFile = async () => {
    const targetCollection = activeCollection?.status.effective_ref ?? collectionReference;
    if (importBusy.current || !targetCollection || importBlocked) return;
    importBusy.current = true;
    setImporting(true);
    setImportFailure(undefined);
    const epoch = importEpoch.current;
    try {
      const result = await api.importKnowledge({
        target: settingsTarget(targetCollection.scope),
        collection_ref: { ...targetCollection, kind: "knowledge" },
      });
      if (epoch !== importEpoch.current) return;
      if (result.kind === "error") throw Error(result.code);
      data.refresh();
      documentData.refresh();
    } catch (failure) {
      if (epoch === importEpoch.current) {
        setImportFailure({ scope: targetCollection.scope, message: failure instanceof Error ? failure.message : String(failure) });
      }
    } finally {
      if (epoch === importEpoch.current) {
        importBusy.current = false;
        setImporting(false);
      }
    }
  };
  const importError = collectionReference && importFailure && sameResourceScope(importFailure.scope, collectionReference.scope) ? importFailure.message : undefined;
  const retainedImport = collectionReference && data.imports.some(item => sameResourceScope(item, collectionReference.scope));
  return <LibraryWorkbench
    heading={t("knowledge.heading")}
    description={t("knowledge.workbenchDescription")}
    usageLabel={t("knowledge.contextBehavior")}
    onDetailChange={onDetailChange}
    detail={<><PinnedResourcePreview api={api} reference={props.initialReference} current={selected?.descriptor.ref} />{editor}</>}
    detailIdentity={`${data.identity}:${creating ?? data.selected ?? "empty"}:${selected?.descriptor.ref.digest ?? ""}:${selected?.descriptor.state_revision ?? 0}:${data.submitting}:${data.settling}:${data.pending.length}`}
    loading={!utilityReady}
    listIdentity={data.identity}
    onSearchChange={setSearch}
    search={search}
    actions={<>
      <ManagementAction primary className="library-control" type="button" onClick={() => setCreating("collection")}>
        <Plus aria-hidden="true" size={15} />{t("knowledge.new")}
      </ManagementAction>
      <ManagementAction className="library-control" type="button" onClick={() => setCreating("document")}>{t("knowledge.newDocument")}</ManagementAction>
      <ManagementAction className="library-control" type="button" disabled={importing || !collectionReference || importBlocked} title={importHint} onClick={() => void importFile()}>
        <Upload aria-hidden="true" size={15} />{t(importError || retainedImport ? "resourceSettings.retryImport" : "resourceSettings.import")}
      </ManagementAction>
      <CatalogRefresh label={t("resourceSettings.refresh")} disabled={data.loading || !utilityReady} onClick={() => {
        data.refresh();
        documentData.refresh();
      }} />
    </>}
    filters={<>
      <select aria-label={t("library.scope")} className="library-control" value={scope} onChange={event => setScope(event.currentTarget.value as SettingsScopeFilter)}>
        <option value="all">{t("library.scope.all")}</option>
        <option value="global">{t("library.scope.global")}</option>
        {projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
      </select>
      <select aria-label={t("library.origin")} className="library-control" value={origin} onChange={event => setOrigin(event.currentTarget.value as typeof origin)}>
        <option value="all">{t("library.origin.all")}</option>
        <option value="user">{t("library.origin.human")}</option>
        <option value="agent">{t("library.origin.agentAdded")}</option>
        <option value="system">{t("library.origin.packaged")}</option>
      </select>
      <select aria-label={t("library.updated")} className="library-control" value={updated} onChange={event => setUpdated(event.currentTarget.value)}>
        <option value="all">{t("library.updated.all")}</option>
        <option value="recent">{t("library.updated.recent")}</option>
      </select>
      <select aria-label={t("resourceSettings.lifecycle")} className="library-control" value={lifecycle} onChange={event => setLifecycle(event.currentTarget.value as typeof lifecycle)}>
        <option value="live">{t("resourceSettings.live")}</option>
        <option value="trashed">{t("resourceSettings.trash")}</option>
        <option value="all">{t("library.scope.all")}</option>
      </select>
    </>}
    list={<>
      {importError ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[importError]} /></div> : null}
      {importHint && !importError ? <p className="library-detail-state">{importHint}</p> : null}
      {retainedImport && !importError ? <div role="status" className="library-conflict"><p>{t("resourceSettings.pendingImport")}</p></div> : null}
      {data.pending.map(operation => <div className="library-conflict" role="alert" key={JSON.stringify(operation.scope)}>
        <p>{t("resourceSettings.pending")}: {operation.action.kind}</p>
        <ManagementAction className="library-control" type="button" disabled={data.submitting || operation.running} onClick={() => void mutate(operation.scope, { kind: "retry" })}>{t("resourceSettings.retry")}</ManagementAction>
      </div>)}
      {knowledgeList}
    </>}
  />;
}
