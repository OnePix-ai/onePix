import { ManagementAction } from "@onepix/dsh-integration/client";
import { PinnedResourcePreview } from "./PinnedResourcePreview.js";
import { Download, Plus, Upload } from "lucide-react";
import { CatalogRefresh } from "./CatalogControls.js";
import { useEffect, useRef, useState } from "react";
import type { ResourceRevisionRef, ResourceScope } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import "./materials.css";
import { LibraryWorkbench, scopeLabel } from "./LibraryWorkbench.js";
import { resourceIdentityKey, settingsTarget, useSettingsResources, type ResourceSettingsProps, type SettingsScopeFilter } from "./ResourceSettingsData.js";
import { TypedResourceEditor } from "./TypedResourceEditor.js";
import { PendingSettingsEffect } from "./PendingSettingsEffect.js";
import { ResourceLoadMore } from "./ResourceLoadMore.js";

const archiveErrorLabels = {
  invalid_archive: "skill.archiveInvalid",
  name_conflict: "skill.archiveConflict",
  unavailable: "skill.archiveUnavailable",
  io_failed: "skill.archiveIoFailed",
} as const satisfies Record<string, MessageKey>;

type ArchiveRequest =
  | { kind: "import"; scope: ResourceScope }
  | { kind: "export"; ref: ResourceRevisionRef & { kind: "skill" } };

/** Existing Skill page, backed by the creator's exact Skill Bundle V2 resource source. */
export function SkillWorkbench(props: ResourceSettingsProps): React.JSX.Element {
  const { api, projects, onDetailChange, utilityReady } = props;
  const { t, locale } = useI18n();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<SettingsScopeFilter>(props.initialReference?.scope.kind === "project" ? `project:${props.initialReference.scope.project_id}` : props.initialReference ? "global" : "all");
  const [origin, setOrigin] = useState<"all" | "system" | "user" | "agent">("all");
  const [lifecycle, setLifecycle] = useState<"live" | "trashed" | "all">(props.initialReference ? "all" : "live");
  const [creating, setCreating] = useState(false);
  const [archiveAction, setArchiveAction] = useState<ArchiveRequest["kind"]>();
  const [archiveFeedback, setArchiveFeedback] = useState<{ role: "alert" | "status"; label: MessageKey }>();
  const archiveInFlight = useRef<symbol | undefined>(undefined);
  const data = useSettingsResources(props, "skill", scope, search, lifecycle, origin === "all" ? {} : { origin });
  const archiveView = useRef({ api, identity: data.identity });
  archiveView.current = { api, identity: data.identity };
  useEffect(() => () => { archiveInFlight.current = undefined; }, []);

  const actualScope: ResourceScope = scope.startsWith("project:") ? { kind: "project", project_id: scope.slice(8) } : { kind: "global" };
  const selected = data.detail?.descriptor.ref.kind === "skill" ? data.detail : undefined;
  const selectedRef = selected?.descriptor.ref;
  const editorBusy = data.submitting || data.settling || data.pending.length > 0 || Boolean(data.recoveryUnsafe) || Boolean(data.recoveredEffect && !data.recoveredEffect.cancelled && data.recoveredEffect.phase !== "completed");
  const transferArchive = async (request: ArchiveRequest) => {
    if (!utilityReady || archiveInFlight.current) return;
    const token = Symbol();
    const view = archiveView.current;
    archiveInFlight.current = token;
    setArchiveAction(request.kind);
    setArchiveFeedback(undefined);
    try {
      const result = request.kind === "import"
        ? await api.importSkill({ target: settingsTarget(request.scope) })
        : await api.exportSkill({ ref: request.ref });
      if (archiveInFlight.current !== token || archiveView.current.api !== api || result.kind === "cancelled") return;
      if (result.kind === "error") {
        setArchiveFeedback({ role: "alert", label: archiveErrorLabels[result.code] });
        return;
      }
      if (result.kind === "import") {
        if (view.identity === archiveView.current.identity) {
          setCreating(false);
          data.select(resourceIdentityKey(result.descriptor.ref));
        }
        data.refresh();
      }
      setArchiveFeedback({ role: "status", label: result.kind === "import" ? "skill.archiveImported" : "skill.archiveExported" });
    } catch {
      if (archiveInFlight.current === token && archiveView.current.api === api) {
        setArchiveFeedback({ role: "alert", label: "skill.archiveIoFailed" });
      }
    } finally {
      if (archiveInFlight.current === token) {
        archiveInFlight.current = undefined;
        setArchiveAction(undefined);
      }
    }
  };
  const editor = creating || selected ? <TypedResourceEditor key={`${data.identity}:${creating ? "new" : resourceIdentityKey(selected!.descriptor.ref)}`} api={api} projects={projects} kind="skill" {...creating || !selected ? {} : { record: selected }} scope={creating ? actualScope : selected!.descriptor.ref.scope} busy={editorBusy || archiveAction === "import"} mutate={data.mutate} onSaved={() => setCreating(false)} /> : <p className="library-detail-state">{t("library.detail.empty")}</p>;
  const exportButton = !creating && selectedRef && resourceIdentityKey(selectedRef) === data.selected ? <ManagementAction className="library-control" type="button" disabled={!utilityReady || Boolean(archiveAction)} onClick={() => void transferArchive({ kind: "export", ref: { ...selectedRef, kind: "skill" } })}>
    <Download aria-hidden="true" size={15} />
    {t(archiveAction === "export" ? "skill.archiveExporting" : "skill.archiveExport")}
  </ManagementAction> : null;
  const actions = <>
    <ManagementAction primary className="library-control" type="button" onClick={() => setCreating(true)}><Plus aria-hidden="true" size={15} />{t("skill.new")}</ManagementAction>
    <ManagementAction className="library-control" type="button" disabled={!utilityReady || data.submitting || data.settling || Boolean(archiveAction)} onClick={() => void transferArchive({ kind: "import", scope: actualScope })}>
      <Upload aria-hidden="true" size={15} />
      {t(archiveAction === "import" ? "skill.archiveImporting" : "skill.archiveImport")}
    </ManagementAction>
    <CatalogRefresh label={t("resourceSettings.refresh")} disabled={data.loading || !utilityReady} onClick={data.restart} />
    {archiveFeedback && <span className={archiveFeedback.role === "alert" ? "library-error" : "library-notice"} role={archiveFeedback.role}>{t(archiveFeedback.label)}</span>}
  </>;
  const rows = data.records;
  const date = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return <LibraryWorkbench heading={t("skill.heading")} onDetailChange={onDetailChange} detail={<><PinnedResourcePreview api={api} reference={props.initialReference} current={selectedRef}/>{exportButton}{editor}</>} detailIdentity={`${data.identity}:${creating ? "new" : data.selected ?? "empty"}:${selectedRef?.digest ?? ""}:${selected?.descriptor.state_revision ?? 0}:${JSON.stringify([selected?.skill_trials ?? [],selected?.skill_trial_issues ?? []])}:${data.submitting}:${data.settling}:${data.pending.length}:${data.recoveredEffect?.phase ?? ""}:${data.recoveredEffect?.cancelled ?? ""}:${data.recoveryUnsafe ?? ""}:${utilityReady}:${archiveAction ?? ""}`} {...data.error ? { error: data.error } : {}} loading={data.loading || !utilityReady} listIdentity={data.identity} listFooter={<ResourceLoadMore loadMore={data.loadMore} loading={data.loadingMore} error={data.loadMoreError} disabled={data.loading || !utilityReady || data.submitting || data.settling} />} onSearchChange={setSearch} search={search}
    actions={actions}
    filters={<><select aria-label={t("library.scope")} className="library-control" value={scope} onChange={event => setScope(event.currentTarget.value as SettingsScopeFilter)}><option value="all">{t("library.scope.all")}</option><option value="global">{t("library.scope.global")}</option>{projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}</select><select aria-label={t("library.origin")} className="library-control" value={origin} onChange={event => setOrigin(event.currentTarget.value as typeof origin)}><option value="all">{t("library.origin.all")}</option><option value="user">{t("library.origin.human")}</option><option value="agent">{t("library.origin.agentAdded")}</option><option value="system">{t("library.origin.packaged")}</option></select><select aria-label={t("resourceSettings.lifecycle")} className="library-control" value={lifecycle} onChange={event => setLifecycle(event.currentTarget.value as typeof lifecycle)}><option value="live">{t("resourceSettings.live")}</option><option value="trashed">{t("resourceSettings.trash")}</option><option value="all">{t("library.scope.all")}</option></select></>}
    list={<>
      <table aria-label={t("skill.list")} className="material-table skill-table">
        <thead>
          <tr>
            <th scope="col">{t("resourceSettings.name")}</th>
            <th scope="col">{t("library.origin")}</th>
            <th scope="col">{t("library.scope")}</th>
            <th scope="col">{t("skill.version")}</th>
            <th scope="col">{t("renderStyles.table.status")}</th>
            <th scope="col">{t("library.updated")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ descriptor }) => {
            const key = resourceIdentityKey(descriptor.ref);
            const location = scopeLabel(descriptor.ref.scope, projects, t("library.scope.global"));
            const source = descriptor.system_protected ? t("library.origin.packaged")
              : descriptor.origin === "agent" ? t("library.origin.agentAdded") : t("library.origin.human");
            const status = descriptor.status.lifecycle === "trashed" ? t("resourceSettings.trash")
              : descriptor.status.effective_ref ? t(descriptor.system_protected ? "resourceSettings.builtinAvailable" : "resourceSettings.available")
              : t("resourceSettings.candidate");
            const updated = Date.parse(descriptor.updated_at);
            return <tr key={key} data-selected={data.selected === key}
              onClick={() => { setCreating(false); data.select(key); }}>
              <td>
                <button type="button" className="material-name library-row-select library-row-title"
                  aria-current={data.selected === key ? "true" : undefined}
                  aria-label={t("skill.select", { name: descriptor.name })} title={descriptor.name}>
                  {descriptor.name}
                </button>
                {descriptor.summary && <small title={descriptor.summary}>{descriptor.summary}</small>}
              </td>
              <td title={source}>{source}</td>
              <td title={location}>{location}</td>
              <td>@{descriptor.ref.revision}</td>
              <td title={status}>{status}</td>
              <td><time dateTime={descriptor.updated_at} title={descriptor.updated_at}>
                {Number.isFinite(updated) ? date.format(updated) : descriptor.updated_at}
              </time></td>
            </tr>;
          })}
        </tbody>
      </table>
      {data.pending.map(item => <PendingSettingsEffect key={JSON.stringify(item.scope)} api={api} scope={item.scope} action={item.action} running={data.submitting||item.running} {...(item.effectOperationId?{effectOperationId:item.effectOperationId}:{})} onRetry={()=>void data.mutate(item.scope,{kind:"retry"})} onChanged={data.restart}/>)}{selected && data.recoveredEffect && !data.pending.some(item=>item.effectOperationId===data.recoveredEffect?.effect_operation_id)?<PendingSettingsEffect key={data.recoveredEffect.effect_operation_id} api={api} scope={selected.descriptor.ref.scope} action={{kind:"lifecycle",resource_kind:"skill",action:"validate",id:selected.descriptor.ref.id,expected_revision:selected.descriptor.ref.revision,expected_state_revision:selected.descriptor.state_revision}} running={data.submitting} effectOperationId={data.recoveredEffect.effect_operation_id} initialStatus={data.recoveredEffect} recovered onRetry={()=>void data.mutate(selected.descriptor.ref.scope,{kind:"lifecycle",resource_kind:"skill",action:"validate",id:selected.descriptor.ref.id,expected_revision:selected.descriptor.ref.revision,expected_state_revision:selected.descriptor.state_revision})} onChanged={data.restart}/>:null}</>} />;
}
