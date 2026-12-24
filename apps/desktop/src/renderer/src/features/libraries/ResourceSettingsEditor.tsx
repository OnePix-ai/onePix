import { ManagementAction, ManagementInput } from "@onepix/dsh-integration/client";
import { useEffect, useRef, useState } from "react";
import { sameResourceRevision, type ResourceDescriptor, type ResourceRevisionRef, type ResourceScope } from "@onepix/domain";
import type { SettingsResourceAction } from "@onepix/contracts";
import { useI18n } from "../../localization/LocaleProvider.js";
import { readSettingsBody, settingsCall, type ResourceSettingsProps, type SettingsRecord, type SettingsRow } from "./ResourceSettingsData.js";
import { ResourceDetailStatus, ResourceDiagnostics, resourceDetailLabel } from "./ResourceDetailStatus.js";
interface Props extends Pick<ResourceSettingsProps, "api" | "projects"> {
  readonly kind: "collection" | "document";
  readonly record?: SettingsRecord;
  readonly scope: ResourceScope;
  readonly collections: readonly SettingsRow[];
  readonly selectedCollection?: ResourceRevisionRef;
  readonly busy: boolean;
  readonly mutate: (scope: ResourceScope, action: SettingsResourceAction) => Promise<boolean>;
  readonly onSaved: () => void;
}
export function ResourceSettingsEditor({
  api,
  projects,
  kind,
  record,
  scope: initialScope,
  collections,
  selectedCollection,
  busy: requestBusy,
  mutate,
  onSaved
}: Props) {
  const {
    t
  } = useI18n();
  const [base, setBase] = useState(record?.descriptor);
  const [id, setId] = useState(record?.descriptor.ref.id ?? `knowledge.user-${Date.now().toString(36)}`);
  const [name, setName] = useState(record?.descriptor.name ?? "");
  const [summary, setSummary] = useState(record?.descriptor.summary ?? "");
  const [condition, setCondition] = useState(record?.descriptor.applicability.condition ?? "");
  const [content, setContent] = useState(record && "description" in record.body ? record.body.description : "");
  const [scope, setScope] = useState<ResourceScope>(record?.descriptor.ref.scope ?? initialScope);
  const [collection, setCollection] = useState<ResourceRevisionRef | undefined>(record && "collection" in record.body ? record.body.collection : selectedCollection);
  const [documentBase, setDocumentBase] = useState(record);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [loadingText, setLoadingText] = useState(kind === "document" && !!record);
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<ResourceRevisionRef[]>();
  const [historyText, setHistoryText] = useState<string>();
  const [historyRef, setHistoryRef] = useState<ResourceRevisionRef>();
  const [cloneId, setCloneId] = useState("");
  const generation = useRef(0);
  const busy = requestBusy || Boolean(!dirty && record && base && (record.descriptor.ref.digest !== base.ref.digest || record.descriptor.state_revision !== base.state_revision));
  const locked = Boolean(base?.system_protected || base && !base.allowed_operations.includes("update"));
  const loadValues = () => {
    if (!record) return;
    setBase(record.descriptor);
    setDocumentBase(record);
    setName(record.descriptor.name);
    setSummary(record.descriptor.summary);
    setCondition(record.descriptor.applicability.condition);
    if ("description" in record.body) setContent(record.body.description);
    if ("collection" in record.body) setCollection(record.body.collection);
  };
  useEffect(() => {
    // A committed input event can precede this render's passive hydration.
    if (!dirtyRef.current) loadValues();
  }, [record]);
  useEffect(() => {
    const epoch = ++generation.current;
    const record = documentBase;
    if (!record || !("subtype" in record.body) || record.body.subtype !== "document") return;
    const body = record.body;
    setLoadingText(true);
    void (async () => {
      const texts: string[] = [];
      for (const section of body.sections) {
        let offset = 0,
          text = "";
        for (let pages = 0; pages < 64; pages++) {
          const value = await settingsCall(api, record.descriptor.ref.scope, {
            kind: "read_section",
            ref: {
              ...record.descriptor.ref,
              kind: "knowledge"
            },
            section_id: section.id,
            offset,
            limit: 65536
          });
          if (epoch !== generation.current) return;
          if (value.kind !== "read_section") throw Error("recovery_required");
          text += value.page.text;
          if (value.page.next_offset === undefined) break;
          if (value.page.next_offset <= offset || pages === 63) throw Error("cursor_invalid");
          offset = value.page.next_offset;
        }
        texts.push(text);
      }
      if (epoch === generation.current) setContent(texts.join("\n\n"));
    })().catch(failure => {
      if (epoch === generation.current) setError(String(failure));
    }).finally(() => {
      if (epoch === generation.current) setLoadingText(false);
    });
    return () => {
      generation.current++;
    };
  }, [api, documentBase]);
  const changed = (update: () => void) => {
    dirtyRef.current = true;
    setDirty(true);
    update();
  };
  const save = async () => {
    if (busy || locked || loadingText) return;
    const fields = {
      name,
      summary,
      applicability: {
        ...(base?.applicability ?? {
          stages: [],
          tags: [],
          languages: [],
          condition: ""
        }),
        condition
      }
    };
    const common = {
      id,
      fields,
      expected_revision: base?.ref.revision ?? null
    };
    const action: SettingsResourceAction | undefined = kind === "collection" ? {
      ...common,
      kind: "save_collection",
      description: content
    } : collection ? {
      ...common,
      kind: "save_document",
      collection: {
        ...collection,
        kind: "knowledge"
      },
      text: content
    } : undefined;
    if (!action) {
      setError(t("resourceSettings.chooseCollection"));
      return;
    }
    if (await mutate(scope, action)) {
      dirtyRef.current = false;
      setDirty(false);
      onSaved();
    }
  };
  const identity = base && {
    kind: "knowledge" as const,
    id: base.ref.id,
    scope: base.ref.scope
  };
  const lifecycle = async (action: "validate" | "rebuild_projection" | "trash" | "restore") => {
    if (!base) return;
    await mutate(scope, {
      kind: "lifecycle",
      resource_kind: "knowledge",
      id,
      expected_revision: base.ref.revision,
      expected_state_revision: base.state_revision,
      action
    });
  };
  const readHistory = async () => {
    if (!identity) return;
    const epoch = generation.current;
    try {
      const refs: ResourceRevisionRef[] = [];
      let cursor: Extract<SettingsResourceAction, {
        kind: "history";
      }>["cursor"];
      for (let page = 0; page < 128; page++) {
        const result = await settingsCall(api, scope, {
          kind: "history",
          identity,
          ...(cursor ? {
            cursor
          } : {})
        });
        if (epoch !== generation.current) return;
        if (result.kind !== "history") throw Error("recovery_required");
        refs.push(...result.page.items);
        if (!result.page.next_cursor) break;
        if (cursor && result.page.next_cursor.offset <= cursor.offset || page === 127) throw Error("cursor_invalid");
        cursor = result.page.next_cursor;
      }
      setHistory(refs);
    } catch (failure) {
      if (epoch === generation.current) setError(String(failure));
    }
  };
  const operation = (value: ResourceDescriptor["allowed_operations"][number]) => base?.allowed_operations.includes(value) ?? false;
  const changeDefault = async (target: ResourceRevisionRef | null) => {
    const epoch = generation.current;
    const displayed = target === null ? base?.default_bindings.find(binding => binding.purpose === "creation" && binding.kind === base.ref.kind) : undefined;
    try {
      const value = await settingsCall(api, scope, {
        kind: "get_default",
        resource_kind: "knowledge"
      });
      if (epoch !== generation.current) return;
      if (value.kind !== "get_default") throw Error("recovery_required");
      if (target === null && (!displayed || !displayed.target || !value.binding?.target || value.binding.revision !== displayed.revision || !sameResourceRevision(value.binding.target, displayed.target))) throw Error("revision_conflict");
      await mutate(scope, {
        kind: "set_default",
        resource_kind: "knowledge",
        expected_revision: target === null ? displayed!.revision : value.binding?.revision ?? null,
        target: target ? {
          ...target,
          kind: "knowledge"
        } : null
      });
    } catch (failure) {
      if (epoch === generation.current) setError(String(failure));
    }
  };
  return <form className="library-detail-form" aria-label={t("knowledge.documentDetails")} onSubmit={event => {
    event.preventDefault();
    void save();
  }}>
    {base ? <ResourceDetailStatus descriptor={base}>
      {record && "source" in record.body ? <p>{resourceDetailLabel(t, "knowledgeOrigin", record.body.source.origin.kind)} · {resourceDetailLabel(t, "usage", record.body.source.usage.state)} · {record.body.sections.length} {t("resourceSettings.sections")}</p> : null}
    </ResourceDetailStatus> : null}
    {!base ? <label>{t("knowledge.id")}<ManagementInput className="library-control" value={id} required onChange={event => changed(() => setId(event.currentTarget.value))} /></label> : null}
    <label>{t("resourceSettings.name")}<ManagementInput className="library-control" value={name} required disabled={locked || busy} onChange={event => changed(() => setName(event.currentTarget.value))} /></label>
    <label>{t(kind === "collection" ? "knowledge.description" : "knowledge.documentContent")}<textarea rows={9} value={content} required={kind !== "collection"} disabled={locked || busy || loadingText} onChange={event => changed(() => setContent(event.currentTarget.value))} /></label>
    <label>{t("resourceSettings.summary")}<ManagementInput className="library-control" value={summary} disabled={locked || busy} onChange={event => changed(() => setSummary(event.currentTarget.value))} /></label>
    <label>{t("resourceSettings.applicability")}<ManagementInput className="library-control" value={condition} disabled={locked || busy} onChange={event => changed(() => setCondition(event.currentTarget.value))} /></label>
    <label>{t("library.scope")}<select className="library-control" value={scope.kind === "global" ? "global" : `project:${scope.project_id}`} disabled={Boolean(base) || busy} onChange={event => changed(() => setScope(event.currentTarget.value === "global" ? {
        kind: "global"
      } : {
        kind: "project",
        project_id: event.currentTarget.value.slice(8)
      }))}><option value="global">{t("library.scope.global")}</option>{projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}</select></label>
    {kind === "document" ? <label>{t("knowledge.collections")}<select className="library-control" disabled={locked || busy} value={collection ? JSON.stringify(collection) : ""} onChange={event => changed(() => setCollection(event.currentTarget.value ? JSON.parse(event.currentTarget.value) : undefined))}><option value="">{t("resourceSettings.chooseCollection")}</option>{collection && !collections.some(item => JSON.stringify(item.descriptor.ref) === JSON.stringify(collection)) ? <option value={JSON.stringify(collection)}>{collection.id} @{collection.revision}</option> : null}{collections.map(item => <option key={JSON.stringify(item.descriptor.ref)} value={JSON.stringify(item.descriptor.ref)}>{item.descriptor.name} @{item.descriptor.ref.revision}</option>)}</select></label> : null}
    {error ? <div role="alert"><ResourceDiagnostics issues={[error]} /></div> : null}
    {dirty && record && base && (base.ref.digest !== record.descriptor.ref.digest || base.state_revision !== record.descriptor.state_revision) ? <div className="library-conflict" role="alert"><p>{t("resourceSettings.changed")}</p><ManagementAction className="library-control" type="button" onClick={() => setBase(record.descriptor)}>{t("resourceSettings.keepDraft")}</ManagementAction><ManagementAction className="library-control" type="button" onClick={() => {
        dirtyRef.current = false;
        setDirty(false);
        loadValues();
      }}>{t("resourceSettings.useCurrent")}</ManagementAction></div> : null}
    <div className="library-dialog-actions">
      {!locked ? <ManagementAction primary className="library-control" disabled={busy || loadingText} type="submit">{t(kind === "document" ? "knowledge.saveDocument" : "common.save")}</ManagementAction> : null}
      {!base?.system_protected && operation("validate") ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("validate")}>{t("resourceSettings.validate")}</ManagementAction> : null}
      {operation("rebuild_projection") ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("rebuild_projection")}>{t("resourceSettings.reindex")}</ManagementAction> : null}
      {!base?.system_protected && operation("set_enabled") && base ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void mutate(scope, {
        kind: "set_enabled",
        resource_kind: "knowledge",
        id,
        expected_revision: base.ref.revision,
        expected_state_revision: base.state_revision,
        enabled: !base.status.requested_enabled
      })}>{t(base.status.requested_enabled ? "resourceSettings.disable" : "resourceSettings.enable")}</ManagementAction> : null}
      {operation("trash") && base?.status.lifecycle === "live" ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("trash")}>{t("resourceSettings.trash")}</ManagementAction> : null}
      {operation("restore") ? <ManagementAction className="library-control" type="button" disabled={busy} onClick={() => void lifecycle("restore")}>{t("resourceSettings.restore")}</ManagementAction> : null}
      {base ? <ManagementAction className="library-control" type="button" disabled={busy} onClick={() => void readHistory()}>{t("resourceSettings.history")}</ManagementAction> : null}
      {operation("set_default") && base?.status.effective_ref ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void changeDefault(base.status.effective_ref!)}>{t("resourceSettings.default")}</ManagementAction> : null}
      {base?.default_bindings.length ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void changeDefault(null)}>{t("resourceSettings.clearDefault")}</ManagementAction> : null}
    </div>
    {operation("clone") && base ? <div className="library-dialog-actions library-clone-actions"><label>{t("resourceSettings.cloneId")}<ManagementInput className="library-control" value={cloneId} onChange={event => setCloneId(event.currentTarget.value)} /></label><ManagementAction className="library-control" type="button" disabled={busy || !cloneId.trim()} onClick={() => void mutate(scope, {
        kind: "clone",
        id: cloneId,
        source: {
          ...base.ref,
          kind: "knowledge"
        }
      })}>{t("resourceSettings.clone")}</ManagementAction></div> : null}
    {history ? <div><h3>{t("resourceSettings.history")}</h3>{history.map(ref => <ManagementAction className="library-control" key={ref.digest} type="button" onClick={() => void readSettingsBody(api, ref).then(body => {
        setHistoryRef(ref);
        setHistoryText(JSON.stringify(body, null, 2));
      }).catch(failure => setError(String(failure)))}>{ref.revision} · {ref.digest.slice(0, 12)}</ManagementAction>)}{historyText ? <pre>{historyText}</pre> : null}{historyRef && base && !locked ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void mutate(scope, {
        kind: "restore_version",
        resource_kind: "knowledge",
        id,
        expected_revision: base.ref.revision,
        expected_state_revision: base.state_revision,
        source: {
          ...historyRef,
          kind: "knowledge"
        }
      })}>{t("resourceSettings.restoreVersion")}</ManagementAction> : null}</div> : null}
  </form>;
}
