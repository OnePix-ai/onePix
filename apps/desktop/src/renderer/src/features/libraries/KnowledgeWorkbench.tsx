import type {
  RendererLibraryDetailV1,
  RendererLibraryListQueryV1,
  RendererLibrarySummaryV1,
} from "@onepix/contracts";
import { Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  LibraryWorkbench,
  type LibrarySurfaceProps,
  mapWithLibraryConcurrency,
  scopeLabel,
  useLibraryData,
} from "./LibraryWorkbench.js";

type KnowledgeScope = "all" | "global" | `project:${string}`;
interface KnowledgeMutationTarget {
  readonly item: RendererLibrarySummaryV1;
  readonly operation: "delete" | "disable";
}

export function KnowledgeWorkbench({ api, onDetailChange, projects, utilityReady }: LibrarySurfaceProps): React.JSX.Element {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<KnowledgeScope>("all");
  const [selectedCollection, setSelectedCollection] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creatingDocument, setCreatingDocument] = useState(false);
  const [editingDocumentId, setEditingDocumentId] = useState<string>();
  const [mutationTarget, setMutationTarget] = useState<KnowledgeMutationTarget>();
  const [knowledgeDetails, setKnowledgeDetails] = useState<ReadonlyMap<string, RendererLibraryDetailV1>>(new Map());
  const [loadedDocumentIdentity, setLoadedDocumentIdentity] = useState<string>();
  const [detailsError, setDetailsError] = useState(false);
  const documentGeneration = useRef(0);
  const mutationTrigger = useRef<HTMLButtonElement>(null);
  const query = useMemo<RendererLibraryListQueryV1>(() => ({
    kind: "knowledge",
    limit: 100,
    offset: 0,
    ...(scope === "all" ? {} : scope === "global"
      ? { scope: { kind: "global" } }
      : { scope: { kind: "project", project_id: scope.slice(8) } }),
    ...(search.trim() === "" ? {} : { search: search.trim() }),
  }), [scope, search]);
  const data = useLibraryData(api, query, utilityReady);
  const items = data.page?.items ?? [];
  const collections = items.filter(({ kind }) => kind === "knowledge-collection");
  const allDocuments = items.filter(({ kind }) => kind === "knowledge-document");
  const documentIdentity = items.map(({ id, revision }) => `${id}@${revision}`).join("|");
  const activeCollection = selectedCollection ?? collections[0]?.id;
  const documents = loadedDocumentIdentity === documentIdentity
    ? allDocuments.filter(({ id }) => {
      const document = knowledgeDetails.get(id)?.record;
      return document?.kind === "knowledge-document" && document.collection_id === activeCollection;
    })
    : [];

  useEffect(() => {
    if (!utilityReady || items.length === 0) {
      setKnowledgeDetails(new Map());
      setDetailsError(false);
      setLoadedDocumentIdentity(documentIdentity);
      return;
    }
    const generation = ++documentGeneration.current;
    setDetailsError(false);
    void mapWithLibraryConcurrency(
      items,
      async ({ id }) => [id, await api.get(id)] as const,
      () => generation === documentGeneration.current,
    ).then(
      (entries) => {
        if (generation === documentGeneration.current) {
          setKnowledgeDetails(new Map(entries));
          setLoadedDocumentIdentity(documentIdentity);
        }
      },
      () => {
        if (generation === documentGeneration.current) {
          setKnowledgeDetails(new Map());
          setDetailsError(true);
          setLoadedDocumentIdentity(documentIdentity);
        }
      },
    );
    return () => { documentGeneration.current += 1; };
  }, [api, documentIdentity, utilityReady]);
  const record = data.detail?.record;
  const selectedDocumentCollection = record?.kind === "knowledge-document"
    ? knowledgeDetails.get(record.collection_id)?.record
    : undefined;
  const selectedDocumentRetrievable = record?.kind === "knowledge-document" &&
    record.status === "active" &&
    selectedDocumentCollection?.kind === "knowledge-collection" &&
    selectedDocumentCollection.status === "active" &&
    sameKnowledgeScope(record.scope, selectedDocumentCollection.scope);
  const activeCollectionRecord = activeCollection === undefined
    ? undefined
    : knowledgeDetails.get(activeCollection)?.record;
  const detail = creating
    ? <KnowledgeCollectionEditor api={api} onApplied={() => { setCreating(false); data.refresh(); }} projects={projects} translate={t} />
    : creatingDocument && activeCollection !== undefined
    ? (
      <KnowledgeDocumentEditor
        api={api}
        collectionId={activeCollection}
        {...(activeCollectionRecord?.scope === undefined
          ? {}
          : { collectionScope: activeCollectionRecord.scope })}
        onApplied={() => { setCreatingDocument(false); data.refresh(); }}
        translate={t}
      />
    )
    : record === undefined
    ? <p className="library-detail-state">{t("library.detail.empty")}</p>
    : record.kind === "knowledge-document"
    ? editingDocumentId === record.id && record.origin !== "packaged"
      ? (
        <KnowledgeDocumentEditor
          api={api}
          {...(activeCollectionRecord?.scope === undefined
            ? {}
            : { collectionScope: activeCollectionRecord.scope })}
          detail={data.detail}
          key={`${record.id}@${record.revision}`}
          onApplied={() => { setEditingDocumentId(undefined); data.refresh(); }}
          translate={t}
        />
      )
      : (
      <article className="library-document-detail">
        <h3>{record.display_name}</h3>
        <div className="library-badges"><span>{t(selectedDocumentRetrievable ? "knowledge.retrievable" : "knowledge.notRetrievable")}</span><span>{t("knowledge.citation")}</span></div>
        <p>{record.content}</p>
      </article>
      )
    : record.kind === "knowledge-collection"
    ? (
      <KnowledgeCollectionEditor
        api={api}
        detail={data.detail}
        editing={editing}
        key={`${record.id}@${record.revision}`}
        onApplied={() => { setEditing(false); data.refresh(); }}
        projects={projects}
        translate={t}
      />
    )
    : <p className="library-detail-state">{t("library.detail.empty")}</p>;

  return (
    <>
      <LibraryWorkbench
        actions={(
          <>
            <button className="action-button library-control" onClick={() => { setCreatingDocument(false); setCreating(true); }} type="button"><Plus aria-hidden="true" size={15} />{t("knowledge.new")}</button>
            <button
              className="secondary-button library-control"
              disabled={activeCollection === undefined || activeCollectionRecord?.status !== "active"}
              onClick={() => { setCreating(false); setEditing(false); setEditingDocumentId(undefined); setCreatingDocument(true); }}
              type="button"
            ><Plus aria-hidden="true" size={15} />{t("knowledge.newDocument")}</button>
          </>
        )}
        description={t("knowledge.workbenchDescription")}
        detail={detail}
        detailIdentity={creating
          ? "knowledge:new"
          : creatingDocument
          ? `knowledge:document:new:${activeCollection ?? "none"}`
          : record === undefined
          ? "knowledge:empty"
          : `${record.id}@${record.revision}:${editing || editingDocumentId === record.id ? "edit" : "view"}`}
        {...(data.error === undefined && !detailsError ? {} : { error: t("library.loadFailed") })}
        filters={(
          <select aria-label={t("library.scope")} className="library-control" onChange={(event) => setScope(event.currentTarget.value as KnowledgeScope)} value={scope}>
            <option value="all">{t("library.scope.all")}</option>
            <option value="global">{t("library.scope.global")}</option>
            {projects.map((project) => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
          </select>
        )}
        heading={t("knowledge.heading")}
        list={items.length === 0 || loadedDocumentIdentity !== documentIdentity ? null : (
          <div className="knowledge-lists">
            <section>
              <h3>{t("knowledge.collections")}</h3>
              <div aria-label={t("knowledge.collections")} className="library-record-list" role="list">
                {collections.map((item) => {
                  const itemDetail = knowledgeDetails.get(item.id)?.record;
                  const packagedBacked = item.origin === "packaged" ||
                    (itemDetail?.kind === "knowledge-collection" && itemDetail.packaged_ref !== undefined);
                  const restoreProjection = packagedBacked &&
                    (item.status === "disabled" || item.origin !== "packaged");
                  return (
                  <div className="library-record-row" key={item.id} role="listitem">
                    <button aria-current={activeCollection === item.id ? "true" : undefined} aria-label={t("knowledge.select", { name: item.display_name })} className="library-row-select" onClick={() => { setCreating(false); setCreatingDocument(false); setEditingDocumentId(undefined); setEditing(false); setSelectedCollection(item.id); data.select(item.id); }} type="button">
                      <span className="library-row-title">{item.display_name}</span>
                      <span>{collectionSourceLabel(item, knowledgeDetails.get(item.id), t)}</span>
                      <span>{scopeLabel(item.scope, projects, t("library.scope.global"))}</span>
                      <span>{item.version}</span>
                    </button>
                    {item.status === "disabled" ? null : (
                      <button aria-label={t("library.action.edit", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => { setCreating(false); setCreatingDocument(false); setEditingDocumentId(undefined); setEditing(true); setSelectedCollection(item.id); data.select(item.id); }} title={t("library.action.edit", { name: item.display_name })} type="button"><Pencil aria-hidden="true" size={15} /></button>
                    )}
                    {restoreProjection ? (
                      <button aria-label={t("knowledge.restore", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => void api.mutate({ expected_revision: item.revision, operation: "restore", record_id: item.id, schema_version: 1 }).then(data.refresh)} title={t("knowledge.restore", { name: item.display_name })} type="button"><RotateCcw aria-hidden="true" size={15} /></button>
                    ) : (
                      <button
                        aria-label={packagedBacked ? t("knowledge.disableNamed", { name: item.display_name }) : t("library.action.delete", { name: item.display_name })}
                        className="icon-button library-icon-button"
                        onClick={(event) => { mutationTrigger.current = event.currentTarget; setMutationTarget({ item, operation: packagedBacked ? "disable" : "delete" }); }}
                        title={packagedBacked ? t("knowledge.disableProjection") : t("library.action.delete", { name: item.display_name })}
                        type="button"
                      ><Trash2 aria-hidden="true" size={15} /></button>
                    )}
                  </div>
                  );
                })}
              </div>
            </section>
            <section>
              <h3>{t("knowledge.documents")}</h3>
              <div aria-label={t("knowledge.documents")} className="library-record-list" role="list">
                {documents.map((item) => (
                  <div className="library-record-row" key={item.id} role="listitem">
                    <button aria-current={data.selectedId === item.id ? "true" : undefined} aria-label={t("knowledge.select", { name: item.display_name })} className="library-row-select" onClick={() => { setCreating(false); setCreatingDocument(false); setEditingDocumentId(undefined); setEditing(false); data.select(item.id); }} type="button">
                      <span className="library-row-title">{item.display_name}</span>
                      <span>{item.origin === "packaged" ? t("knowledge.packaged") : t("library.origin.human")}</span>
                    </button>
                    {item.origin === "packaged" ? null : (
                      <>
                        <button aria-label={t("library.action.edit", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => { setCreating(false); setCreatingDocument(false); setEditing(false); setEditingDocumentId(item.id); data.select(item.id); }} title={t("library.action.edit", { name: item.display_name })} type="button"><Pencil aria-hidden="true" size={15} /></button>
                        <button aria-label={t("library.action.delete", { name: item.display_name })} className="icon-button library-icon-button" onClick={(event) => { mutationTrigger.current = event.currentTarget; setMutationTarget({ item, operation: "delete" }); }} title={t("library.action.delete", { name: item.display_name })} type="button"><Trash2 aria-hidden="true" size={15} /></button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
        loading={data.loading || (items.length > 0 && loadedDocumentIdentity !== documentIdentity)}
        onDetailChange={onDetailChange}
        onSearchChange={setSearch}
        search={search}
        usageLabel={t("knowledge.contextBehavior")}
      />
      {mutationTarget === undefined ? null : (
        <KnowledgeMutationDialog
          label={mutationTarget.operation === "disable" ? t("knowledge.disableNamed", { name: mutationTarget.item.display_name }) : t("library.action.delete", { name: mutationTarget.item.display_name })}
          onCancel={() => setMutationTarget(undefined)}
          triggerRef={mutationTrigger}
        >
          <p>{mutationTarget.operation === "disable" ? t("knowledge.disableNamed", { name: mutationTarget.item.display_name }) : t("library.action.delete", { name: mutationTarget.item.display_name })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setMutationTarget(undefined)} type="button">{t("common.cancel")}</button>
            <button className="danger-button library-control" onClick={() => {
              const target = mutationTarget;
              setMutationTarget(undefined);
              void api.mutate({ expected_revision: target.item.revision, operation: target.operation, record_id: target.item.id, schema_version: 1 }).then(data.refresh);
            }} type="button">{mutationTarget.operation === "disable" ? t("knowledge.disableConfirm") : t("memory.deleteConfirm")}</button>
          </div>
        </KnowledgeMutationDialog>
      )}
    </>
  );
}

interface KnowledgeCollectionEditorProps {
  readonly api: LibrarySurfaceProps["api"];
  readonly detail?: ReturnType<typeof useLibraryData>["detail"];
  readonly editing?: boolean;
  readonly onApplied: () => void;
  readonly projects: LibrarySurfaceProps["projects"];
  readonly translate: ReturnType<typeof useI18n>["t"];
}

function KnowledgeCollectionEditor({ api, detail, editing = true, onApplied, projects, translate: t }: KnowledgeCollectionEditorProps): React.JSX.Element {
  const record = detail?.record.kind === "knowledge-collection" ? detail.record : undefined;
  const [recordId, setRecordId] = useState(record?.id ?? "knowledge.");
  const [name, setName] = useState(record?.display_name ?? "");
  const [description, setDescription] = useState(record?.description ?? "");
  const [version, setVersion] = useState(record?.version ?? "1.0.0");
  const [scope, setScope] = useState<KnowledgeScope>(record?.scope.kind === "project" ? `project:${record.scope.project_id}` : "global");
  const [expectedRevision, setExpectedRevision] = useState<number | null>(record?.revision ?? null);
  const [conflictRevision, setConflictRevision] = useState<number>();
  const [conflictCurrent, setConflictCurrent] = useState<typeof record>();
  const [retryChoice, setRetryChoice] = useState(false);
  const packaged = record?.origin === "packaged" || record?.packaged_ref !== undefined;
  const save = async (): Promise<void> => {
    if (name.trim() === "") return;
    const result = await api.mutate({
      expected_revision: expectedRevision,
      operation: "upsert",
      record: {
        description,
        display_name: name,
        kind: "knowledge-collection",
        scope: scope === "global" ? { kind: "global" } : { kind: "project", project_id: scope.slice(8) },
        version,
      },
      record_id: recordId,
      schema_version: 1,
    });
    if (result.status === "conflict") {
      const current = result.current?.kind === "knowledge-collection"
        ? result.current
        : undefined;
      setConflictCurrent(current);
      setConflictRevision(current?.revision ?? 0);
      setExpectedRevision(current?.revision ?? null);
      setRetryChoice(false);
      return;
    }
    if (result.status === "applied") onApplied();
  };
  return (
    <form aria-label={t("knowledge.heading")} className="library-detail-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {packaged && editing ? <p className="library-notice">{t("knowledge.overrideNotice")}</p> : null}
      <label>{t("knowledge.id")}<input className="library-control" disabled={record !== undefined} onChange={(event) => setRecordId(event.currentTarget.value)} value={recordId} /></label>
      <label>{t("memory.name")}<input className="library-control" onChange={(event) => setName(event.currentTarget.value)} value={name} /></label>
      <label>{t("knowledge.description")}<textarea onChange={(event) => setDescription(event.currentTarget.value)} rows={5} value={description} /></label>
      <label>{t("skill.version")}<input className="library-control" onChange={(event) => setVersion(event.currentTarget.value)} value={version} /></label>
      <label>{t("library.scope")}<select className="library-control" onChange={(event) => setScope(event.currentTarget.value as KnowledgeScope)} value={scope}>
        <option value="global">{t("library.scope.global")}</option>
        {projects.map((project) => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
      </select></label>
      {conflictRevision === undefined ? null : (
        <div className="library-conflict" role="alert">
          <p>{t("memory.conflict", { revision: conflictRevision })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setRetryChoice(true)} type="button">{t("memory.keepDraft")}</button>
            <button className="secondary-button library-control" onClick={() => {
              if (conflictCurrent !== undefined) {
                setName(conflictCurrent.display_name);
                setDescription(conflictCurrent.description);
                setVersion(conflictCurrent.version);
                setScope(conflictCurrent.scope.kind === "project" ? `project:${conflictCurrent.scope.project_id}` : "global");
              }
              setRetryChoice(true);
            }} type="button">{t("memory.useCurrent")}</button>
          </div>
        </div>
      )}
      {editing ? <button className="action-button library-control" disabled={conflictRevision !== undefined && !retryChoice} type="submit">{conflictRevision === undefined ? packaged ? t("knowledge.createOverride") : t("common.save") : t("memory.retrySave")}</button> : null}
    </form>
  );
}

interface KnowledgeDocumentEditorProps {
  readonly api: LibrarySurfaceProps["api"];
  readonly collectionScope?: RendererLibraryDetailV1["record"]["scope"];
  readonly collectionId?: string;
  readonly detail?: ReturnType<typeof useLibraryData>["detail"];
  readonly onApplied: () => void;
  readonly translate: ReturnType<typeof useI18n>["t"];
}

function KnowledgeDocumentEditor({
  api,
  collectionScope,
  collectionId,
  detail,
  onApplied,
  translate: t,
}: KnowledgeDocumentEditorProps): React.JSX.Element {
  const record = detail?.record.kind === "knowledge-document" ? detail.record : undefined;
  const [recordId, setRecordId] = useState(record?.id ?? "knowledge.");
  const [name, setName] = useState(record?.display_name ?? "");
  const [content, setContent] = useState(record?.content ?? "");
  const inheritedScope = collectionScope ?? record?.scope ?? { kind: "global" as const };
  const [expectedRevision, setExpectedRevision] = useState<number | null>(record?.revision ?? null);
  const [conflictRevision, setConflictRevision] = useState<number>();
  const [conflictCurrent, setConflictCurrent] = useState<typeof record>();
  const [retryChoice, setRetryChoice] = useState(false);
  const save = async (): Promise<void> => {
    if (name.trim() === "" || content.trim() === "") return;
    const result = await api.mutate({
      expected_revision: expectedRevision,
      operation: "upsert",
      record: {
        collection_id: record?.collection_id ?? collectionId ?? "",
        content,
        display_name: name,
        kind: "knowledge-document",
        scope: inheritedScope,
      },
      record_id: recordId,
      schema_version: 1,
    });
    if (result.status === "conflict") {
      const current = result.current?.kind === "knowledge-document"
        ? result.current
        : undefined;
      setConflictCurrent(current);
      setConflictRevision(current?.revision ?? 0);
      setExpectedRevision(current?.revision ?? null);
      setRetryChoice(false);
      return;
    }
    if (result.status === "applied") onApplied();
  };
  return (
    <form aria-label={t("knowledge.documentDetails")} className="library-detail-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label>{t("knowledge.documentId")}<input className="library-control" disabled={record !== undefined} onChange={(event) => setRecordId(event.currentTarget.value)} value={recordId} /></label>
      <label>{t("knowledge.documentName")}<input className="library-control" onChange={(event) => setName(event.currentTarget.value)} value={name} /></label>
      <label>{t("knowledge.documentContent")}<textarea onChange={(event) => setContent(event.currentTarget.value)} rows={9} value={content} /></label>
      {conflictRevision === undefined ? null : (
        <div className="library-conflict" role="alert">
          <p>{t("memory.conflict", { revision: conflictRevision })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setRetryChoice(true)} type="button">{t("memory.keepDraft")}</button>
            <button className="secondary-button library-control" onClick={() => {
              if (conflictCurrent !== undefined) {
                setName(conflictCurrent.display_name);
                setContent(conflictCurrent.content);
              }
              setRetryChoice(true);
            }} type="button">{t("memory.useCurrent")}</button>
          </div>
        </div>
      )}
      <button className="action-button library-control" disabled={conflictRevision !== undefined && !retryChoice} type="submit">
        {conflictRevision === undefined ? t("knowledge.saveDocument") : t("memory.retrySave")}
      </button>
    </form>
  );
}

function KnowledgeMutationDialog({
  children,
  label,
  onCancel,
  triggerRef,
}: {
  readonly children: React.ReactNode;
  readonly label: string;
  readonly onCancel: () => void;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      triggerRef.current?.focus();
    };
  }, [triggerRef]);
  return (
    <dialog
      aria-label={label}
      className="library-dialog"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
          return;
        }
        if (event.key !== "Tab") return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const first = buttons[0];
        const last = buttons.at(-1);
        if (first === undefined || last === undefined) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
      ref={dialogRef}
    >
      {children}
    </dialog>
  );
}

function sameKnowledgeScope(
  left: RendererLibraryDetailV1["record"]["scope"],
  right: RendererLibraryDetailV1["record"]["scope"],
): boolean {
  return left.kind === right.kind &&
    (left.kind === "global" || (right.kind === "project" && left.project_id === right.project_id));
}

function collectionSourceLabel(
  item: RendererLibrarySummaryV1,
  detail: RendererLibraryDetailV1 | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const packagedBacked = item.origin === "packaged" ||
    (detail?.record.kind === "knowledge-collection" && detail.record.packaged_ref !== undefined);
  if (item.status === "disabled") {
    return t(packagedBacked ? "knowledge.disabledPackaged" : "library.status.disabled");
  }
  if (item.origin === "packaged") return t("knowledge.packaged");
  if (detail?.record.kind === "knowledge-collection" && detail.record.packaged_ref !== undefined) {
    return t("knowledge.localOverride");
  }
  return t("library.origin.human");
}
