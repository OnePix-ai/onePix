import type {
  RendererLibraryDetailV1,
  RendererLibraryListQueryV1,
  RendererLibrarySummaryV1,
} from "@onepix/contracts";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  draftIdentity,
  LibraryWorkbench,
  type LibrarySurfaceProps,
  mapWithLibraryConcurrency,
  scopeLabel,
  updatedLabel,
  useLibraryData,
} from "./LibraryWorkbench.js";

type OriginFilter = "agent-created" | "all" | "human-created";
type ScopeFilter = "all" | "global" | `project:${string}`;

export function MemoryWorkbench({
  api,
  onDetailChange,
  projects,
  utilityReady,
}: LibrarySurfaceProps): React.JSX.Element {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState<OriginFilter>("all");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [updated, setUpdated] = useState<"all" | "recent">("all");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<RendererLibrarySummaryV1>();
  const [detailRevision, setDetailRevision] = useState(0);
  const [audits, setAudits] = useState<ReadonlyMap<string, RendererLibraryDetailV1["audit"]>>(new Map());
  const [auditError, setAuditError] = useState(false);
  const [loadedAuditIdentity, setLoadedAuditIdentity] = useState<string>();
  const auditGeneration = useRef(0);
  const query = useMemo<RendererLibraryListQueryV1>(() => ({
    kind: "memory",
    limit: 100,
    offset: 0,
    ...(origin === "all" ? {} : { origin }),
    ...(scope === "all"
      ? {}
      : scope === "global"
      ? { scope: { kind: "global" } }
      : { scope: { kind: "project", project_id: scope.slice(8) } }),
    ...(search.trim() === "" ? {} : { search: search.trim() }),
  }), [origin, scope, search]);
  const data = useLibraryData(api, query, utilityReady);
  const recentBoundary = Date.now() - 7 * 24 * 60 * 60 * 1_000;
  const items = (data.page?.items ?? []).filter((item) =>
    updated === "all" || Date.parse(item.updated_at) >= recentBoundary
  );
  const agentItems = items.filter(({ origin: itemOrigin }) => itemOrigin === "agent-created");
  const auditIdentity = agentItems.map(({ id, revision: itemRevision }) => `${id}@${itemRevision}`).join("|");
  useEffect(() => {
    const generation = ++auditGeneration.current;
    setAuditError(false);
    if (!utilityReady || agentItems.length === 0) {
      setAudits(new Map());
      setLoadedAuditIdentity(auditIdentity);
      return;
    }
    void mapWithLibraryConcurrency(
      agentItems,
      async ({ id }) => [id, await api.history(id)] as const,
      () => generation === auditGeneration.current,
    ).then(
      (entries) => {
        if (generation === auditGeneration.current) {
          setAudits(new Map(entries));
          setLoadedAuditIdentity(auditIdentity);
        }
      },
      () => {
        if (generation === auditGeneration.current) {
          setAudits(new Map());
          setAuditError(true);
          setLoadedAuditIdentity(auditIdentity);
        }
      },
    );
    return () => { auditGeneration.current += 1; };
  }, [api, auditIdentity, utilityReady]);
  const selectedDetail = data.detail?.record.kind === "memory" ? data.detail : undefined;
  const detail = creating
    ? (
      <MemoryEditor
        api={api}
        editorKey="new"
        onApplied={data.refresh}
        onClose={() => setCreating(false)}
        projects={projects}
        translate={t}
      />
    )
    : selectedDetail === undefined
    ? <p className="library-detail-state">{t("library.detail.empty")}</p>
    : (
      <MemoryEditor
        api={api}
        detail={selectedDetail}
        editorKey={`${draftIdentity(selectedDetail.record)}:${editingId === selectedDetail.record.id ? "edit" : "view"}`}
        key={draftIdentity(selectedDetail.record)}
        onApplied={data.refresh}
        onStateChange={() => setDetailRevision((value) => value + 1)}
        projects={projects}
        translate={t}
      />
    );

  return (
    <>
      <LibraryWorkbench
        actions={(
          <button className="action-button library-control" onClick={() => setCreating(true)} type="button">
            <Plus aria-hidden="true" size={15} />
            {t("memory.new")}
          </button>
        )}
        description={t("memory.description")}
        detail={<div data-detail-revision={detailRevision}>{detail}</div>}
        detailIdentity={creating
          ? `memory:new:${detailRevision}`
          : selectedDetail === undefined
          ? "memory:empty"
          : `memory:${selectedDetail.record.id}@${selectedDetail.record.revision}:${editingId === selectedDetail.record.id ? "edit" : "view"}:${detailRevision}`}
        {...(data.error === undefined && !auditError ? {} : { error: t("library.loadFailed") })}
        filters={(
          <>
            <select aria-label={t("library.scope")} className="library-control" onChange={(event) => setScope(event.currentTarget.value as ScopeFilter)} value={scope}>
              <option value="all">{t("library.scope.all")}</option>
              <option value="global">{t("library.scope.global")}</option>
              {projects.map((project) => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
            </select>
            <select aria-label={t("library.origin")} className="library-control" onChange={(event) => setOrigin(event.currentTarget.value as OriginFilter)} value={origin}>
              <option value="all">{t("library.origin.all")}</option>
              <option value="human-created">{t("library.origin.human")}</option>
              <option value="agent-created">{t("library.origin.agentAdded")}</option>
            </select>
            <select aria-label={t("library.updated")} className="library-control" onChange={(event) => setUpdated(event.currentTarget.value as "all" | "recent")} value={updated}>
              <option value="all">{t("library.updated.all")}</option>
              <option value="recent">{t("library.updated.recent")}</option>
            </select>
          </>
        )}
        heading={t("memory.heading")}
        list={items.length === 0 ? null : (
          <div aria-label={t("memory.list")} className="library-record-list" role="list">
            {items.map((item) => {
              const originLabel = memoryOriginLabel(item, audits.get(item.id), t);
              return (
                <div className="library-record-row" key={item.id} role="listitem">
                  <button aria-current={data.selectedId === item.id ? "true" : undefined} aria-label={t("memory.select", { name: item.display_name })} className="library-row-select" onClick={() => { setCreating(false); data.select(item.id); }} type="button">
                    <span className="library-row-title">{item.display_name}</span>
                    <span>{scopeLabel(item.scope, projects, t("library.scope.global"))}</span>
                    <span>{originLabel}</span>
                    <time dateTime={item.updated_at}>{updatedLabel(item.updated_at)}</time>
                  </button>
                  <button aria-label={t("library.action.edit", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => { setCreating(false); setEditingId(item.id); data.select(item.id); }} title={t("library.action.edit", { name: item.display_name })} type="button"><Pencil aria-hidden="true" size={15} /></button>
                  <button aria-label={t("library.action.delete", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => setDeleteTarget(item)} title={t("library.action.delete", { name: item.display_name })} type="button"><Trash2 aria-hidden="true" size={15} /></button>
                </div>
              );
            })}
          </div>
        )}
        loading={data.loading || (agentItems.length > 0 && loadedAuditIdentity !== auditIdentity)}
        onDetailChange={onDetailChange}
        onSearchChange={setSearch}
        search={search}
        usageLabel={t("memory.contextBehavior")}
      />
      {deleteTarget === undefined ? null : (
        <div aria-label={t("library.action.delete", { name: deleteTarget.display_name })} aria-modal="true" className="library-dialog" role="dialog">
          <p>{t("library.action.delete", { name: deleteTarget.display_name })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setDeleteTarget(undefined)} type="button">{t("common.cancel")}</button>
            <button className="danger-button library-control" onClick={() => {
              const target = deleteTarget;
              setDeleteTarget(undefined);
              void api.mutate({ expected_revision: target.revision, operation: "delete", record_id: target.id, schema_version: 1 }).then(data.refresh);
            }} type="button">{t("memory.deleteConfirm")}</button>
          </div>
        </div>
      )}
    </>
  );
}

interface MemoryEditorProps {
  readonly api: LibrarySurfaceProps["api"];
  readonly detail?: RendererLibraryDetailV1;
  readonly editorKey: string;
  readonly onApplied: () => void;
  readonly onClose?: () => void;
  readonly onStateChange?: () => void;
  readonly projects: LibrarySurfaceProps["projects"];
  readonly translate: ReturnType<typeof useI18n>["t"];
}

function MemoryEditor({ api, detail, editorKey, onApplied, onClose, onStateChange, projects, translate: t }: MemoryEditorProps): React.JSX.Element {
  const record = detail?.record.kind === "memory" ? detail.record : undefined;
  const [recordId, setRecordId] = useState(record?.id ?? "memory.");
  const [name, setName] = useState(record?.name ?? "");
  const [content, setContent] = useState(record?.content ?? "");
  const [scope, setScope] = useState<ScopeFilter>(record?.scope.kind === "project" ? `project:${record.scope.project_id}` : "global");
  const [expectedRevision, setExpectedRevision] = useState<number | null>(record?.revision ?? null);
  const [conflictRevision, setConflictRevision] = useState<number>();
  const [conflictCurrent, setConflictCurrent] = useState<typeof record>();
  const [retryChoice, setRetryChoice] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async (): Promise<void> => {
    if (saving || name.trim() === "" || content.trim() === "") return;
    setSaving(true);
    try {
      const result = await api.mutate({
        expected_revision: expectedRevision,
        operation: "upsert",
        record: {
          content,
          kind: "memory",
          name,
          scope: scope === "global"
            ? { kind: "global" }
            : { kind: "project", project_id: scope.slice(8) },
        },
        record_id: recordId,
        schema_version: 1,
      });
      if (result.status === "conflict") {
        const current = result.current?.kind === "memory" ? result.current : undefined;
        setConflictRevision(current?.revision ?? 0);
        setConflictCurrent(current);
        setExpectedRevision(current?.revision ?? null);
        setRetryChoice(false);
        onStateChange?.();
      } else if (result.status === "applied") {
        setConflictRevision(undefined);
        onApplied();
        onClose?.();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form aria-label={t("memory.details")} className="library-detail-form" data-draft-key={editorKey} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {record === undefined ? <label>{t("memory.id")}<input className="library-control" onChange={(event) => setRecordId(event.currentTarget.value)} required value={recordId} /></label> : null}
      <label>{t("memory.name")}<input className="library-control" onChange={(event) => setName(event.currentTarget.value)} required value={name} /></label>
      <label>{t("memory.content")}<textarea onChange={(event) => setContent(event.currentTarget.value)} required rows={9} value={content} /></label>
      <label>{t("library.scope")}<select className="library-control" onChange={(event) => setScope(event.currentTarget.value as ScopeFilter)} value={scope}>
        <option value="global">{t("library.scope.global")}</option>
        {projects.map((project) => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
      </select></label>
      {conflictRevision === undefined ? null : (
        <div className="library-conflict" role="alert">
          <p>{t("memory.conflict", { revision: conflictRevision })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setRetryChoice(true)} type="button">{t("memory.keepDraft")}</button>
            <button className="secondary-button library-control" onClick={() => {
              const current = conflictCurrent;
              if (current !== undefined) {
                setName(current.name);
                setContent(current.content);
                setScope(current.scope.kind === "project" ? `project:${current.scope.project_id}` : "global");
              }
              setRetryChoice(true);
            }} type="button">{t("memory.useCurrent")}</button>
          </div>
        </div>
      )}
      <button className="action-button library-control" disabled={saving || (conflictRevision !== undefined && !retryChoice)} type="submit">
        {conflictRevision === undefined ? t("memory.save") : t("memory.retrySave")}
      </button>
    </form>
  );
}

function memoryOriginLabel(
  summary: RendererLibrarySummaryV1,
  audit: RendererLibraryDetailV1["audit"] | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (summary.origin === "human-created") return t("library.origin.human");
  if (summary.origin === "packaged") return t("library.origin.packaged");
  const updatedByAgent = audit?.some(({ action, actor, previous_digest: previousDigest, result }) =>
    action === "upsert" &&
    actor === "agent" &&
    previousDigest !== null &&
    (result === "applied" || result === "approval-required")
  ) ?? false;
  return updatedByAgent
    ? t("library.origin.agentUpdated")
    : t("library.origin.agentAdded");
}
