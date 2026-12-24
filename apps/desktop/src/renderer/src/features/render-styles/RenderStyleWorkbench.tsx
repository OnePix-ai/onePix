import { PinnedResourcePreview } from "../libraries/PinnedResourcePreview.js";
import { ManagementAction } from "@onepix/dsh-integration/client";
import { Plus } from "lucide-react";
import { CatalogRefresh, CatalogSearch } from "../libraries/CatalogControls.js";
import { useEffect, useRef, useState } from "react";
import { isShortDramaCaptionStyle, type ResourceDescriptor, type ResourceScope } from "@onepix/domain";
import type { SettingsResourceAction } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { scopeLabel } from "../libraries/LibraryWorkbench.js";
import { resourceIdentityKey, useSettingsResources, type SettingsScopeFilter } from "../libraries/ResourceSettingsData.js";
import { TypedResourceEditor } from "../libraries/TypedResourceEditor.js";
import { PendingSettingsEffect } from "../libraries/PendingSettingsEffect.js";
import { ResourceLoadMore } from "../libraries/ResourceLoadMore.js";
import { emptyStyleAsset } from "./StyleAssetFields.js";
import type { StyleComponentType } from "@onepix/domain";


interface RenderStyleWorkbenchProps {
  readonly initialReference?: import("@onepix/domain").ResourceRevisionRef | undefined;
  readonly embedded?:boolean;
  readonly scopeFilter?:SettingsScopeFilter;
  readonly active: boolean;
  readonly api: OnePixApi;
  readonly projects: readonly import("@onepix/contracts").RendererProjectSummaryV1[];
  readonly onDetailChange: (detail: React.ReactNode | undefined) => void;
  readonly onUseStyle: (ref: import("@onepix/domain").StyleRevisionRef) => void;
  readonly useDisabled: boolean;
  readonly utilityReady: boolean;
}

function CreateStyleForm({selected,busy,mutate,onDone,onCancel}:{selected?:ResourceDescriptor;busy:boolean;mutate:(scope:ResourceScope,action:SettingsResourceAction)=>Promise<boolean>;onDone:()=>void;onCancel:()=>void}){
  const {t}=useI18n();
  const [newId,setNewId]=useState("");
  const [createType,setCreateType]=useState<"clone"|StyleComponentType>("clone");
  return <form className="library-detail-form" onSubmit={event=>{event.preventDefault();if(selected&&newId.trim())void mutate(selected.ref.scope,createType==="clone"?{kind:"clone",source:selected.ref,id:newId.trim()}:{kind:"save_style",id:newId.trim(),expected_revision:null,fields:{name:newId.trim(),summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},body:emptyStyleAsset(createType)}).then(saved=>{if(saved)onDone();});}}>
    <p>{selected?`${selected.name} @${selected.ref.revision}`:t("library.detail.empty")}</p>
    <label>{t("styleAssets.createType")}<select className="library-control" value={createType} disabled={busy} onChange={event=>setCreateType(event.target.value as typeof createType)}><option value="clone">{t("styleAssets.clone")}</option>{(["layout","brand","art","camera"] as const).map(type=><option value={type} key={type}>{t(`styleAssets.type.${type}`)}</option>)}</select></label>
    <label>{t("resourceSettings.cloneId")}<input className="library-control" value={newId} onChange={event=>setNewId(event.target.value)}/></label>
    <div className="library-dialog-actions"><button className="action-button library-control" disabled={!selected||!newId.trim()||busy} type="submit">{t("resourceSettings.clone")}</button>
    <button className="secondary-button library-control" type="button" onClick={onCancel}>{t("common.cancel")}</button></div>
  </form>;
}

/** Compact style catalog with the existing shared resource editor in the right pane. */
export function RenderStyleWorkbench({ initialReference,embedded=false,scopeFilter,active, api, projects, onDetailChange, onUseStyle, useDisabled, utilityReady }: RenderStyleWorkbenchProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const [search, setSearch] = useState("");
  const [localScope, setScope] = useState<SettingsScopeFilter>(initialReference?.scope.kind === "project" ? `project:${initialReference.scope.project_id}` : initialReference ? "global" : "all");
  const scope=scopeFilter??localScope;
  const [origin, setOrigin] = useState<"all" | "system" | "user" | "agent">("all");
  const [lifecycle, setLifecycle] = useState<"live" | "trashed" | "all">(initialReference ? "all" : "live");
  const [assetType,setAssetType]=useState<"all"|"preset"|StyleComponentType>(initialReference || embedded ? "all" : "preset");
  const [creating, setCreating] = useState(false);
  const data = useSettingsResources({ initialReference, api: api.taskResources, projects, onDetailChange, utilityReady }, "style", scope, search, lifecycle, origin === "all" ? {} : { origin }, assetType==="all"?undefined:assetType);
  const rows = data.records;
  const selected = data.detail?.descriptor.ref.kind === "style" ? data.detail : undefined;
  const detail = creating ? <CreateStyleForm {...selected?{selected:selected.descriptor}:{}} busy={data.submitting || Boolean(data.recoveryUnsafe)} mutate={data.mutate} onDone={()=>setCreating(false)} onCancel={()=>setCreating(false)}/> : selected ? <TypedResourceEditor key={`${data.identity}:${resourceIdentityKey(selected.descriptor.ref)}`} api={api.taskResources} projects={projects} kind="style" record={selected} scope={selected.descriptor.ref.scope} busy={data.submitting || data.settling || data.pending.length > 0 || Boolean(data.recoveryUnsafe) || Boolean(data.recoveredEffect && !data.recoveredEffect.cancelled && data.recoveredEffect.phase!=="completed")} mutate={data.mutate} onSaved={() => {}} {...active || useDisabled ? {} : { onUseStyle }} /> : <p className="library-detail-state">{t("library.detail.empty")}</p>;
  const publishedDetail = useRef<React.ReactNode>(detail); publishedDetail.current = <><PinnedResourcePreview api={api.taskResources} reference={initialReference} current={selected?.descriptor.ref}/>{detail}</>;
  const detailIdentity = `${data.identity}:${creating ? "new" : data.selected ?? "empty"}:${selected?.descriptor.ref.digest ?? ""}:${selected?.descriptor.state_revision ?? 0}:${data.submitting}:${data.settling}:${data.pending.length}:${data.recoveredEffect?.phase ?? ""}:${data.recoveredEffect?.cancelled ?? ""}:${data.recoveryUnsafe ?? ""}`;
  useEffect(() => { onDetailChange(publishedDetail.current); }, [detailIdentity, locale, onDetailChange]);
  useEffect(() => () => onDetailChange(undefined), [onDetailChange]);
  return <section aria-label={embedded?t("materials.styles"):undefined} aria-labelledby={embedded?undefined:"render-styles-heading"} className={embedded?"render-style-workbench":"render-style-workbench workbench-band"} data-testid="render-style-workbench" id="styles"><div className={embedded?"render-style-content":"band-content render-style-content"}>
    <header className="render-style-heading">
      {!embedded && <div>
        <p className="section-kicker">{t("renderStyles.kicker")}</p>
        <h2 id="render-styles-heading">{t("renderStyles.heading")}</h2>
        <p>{t("renderStyles.description")}</p>
      </div>}
      <div className="library-workbench-actions" role="group" aria-label={t("materials.styles")}>
        <ManagementAction primary className="library-control" type="button" disabled={!selected} onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" size={15} />{t("renderStyles.create")}
        </ManagementAction>
        <CatalogRefresh label={t("resourceSettings.refresh")} disabled={data.loading || !utilityReady} onClick={data.restart} />
      </div>
    </header>
    <div className="render-style-toolbar library-workbench-controls">
      <CatalogSearch showLabel label={t("renderStyles.search")} value={search} onChange={setSearch} />
      <div className="library-filters">
        {scopeFilter === undefined && <label>{t("library.scope")}
          <select aria-label={t("library.scope")} value={scope} onChange={event => setScope(event.target.value as SettingsScopeFilter)}>
            <option value="all">{t("library.scope.all")}</option>
            <option value="global">{t("library.scope.global")}</option>
            {projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
          </select>
        </label>}
        <label>{t("renderStyles.source.label")}
          <select aria-label={t("renderStyles.source.label")} value={origin} onChange={event => setOrigin(event.target.value as typeof origin)}>
            <option value="all">{t("renderStyles.source.all")}</option>
            <option value="system">{t("renderStyles.source.system")}</option>
            <option value="user">{t("library.origin.human")}</option>
            <option value="agent">{t("library.origin.agentAdded")}</option>
          </select>
        </label>
        <label>{t("resourceSettings.lifecycle")}
          <select aria-label={t("resourceSettings.lifecycle")} value={lifecycle} onChange={event => setLifecycle(event.target.value as typeof lifecycle)}>
            <option value="live">{t("resourceSettings.live")}</option>
            <option value="trashed">{t("resourceSettings.trash")}</option>
            <option value="all">{t("library.scope.all")}</option>
          </select>
        </label>
        <label>{t("styleAssets.filter")}
          <select aria-label={t("styleAssets.filter")} value={assetType} onChange={event => setAssetType(event.target.value as typeof assetType)}>
            <option value="all">{t("styleAssets.all")}</option>
            {(["preset", "layout", "brand", "art", "camera"] as const).map(type =>
              <option value={type} key={type}>{t(`styleAssets.type.${type}`)}</option>)}
          </select>
        </label>
      </div>
    </div>
    {data.error ? <p role="alert" className="render-style-state">{data.error}</p> : null}

    {data.loading || !utilityReady ? <p className="render-style-state" role="status">{t("common.loading")}</p> : <div className="render-style-table-scroll"><table aria-label={t("renderStyles.catalogLabel")} className="render-style-table">
      <colgroup><col className="render-style-column-name"/><col/><col/><col className="render-style-column-scope"/><col className="render-style-column-version"/><col className="render-style-column-status"/><col className="render-style-column-actions"/></colgroup>
      <thead><tr>{(["name","type","source","scope","version","status","actions"] as const).map(column=><th key={column} scope="col">{t(`renderStyles.table.${column}`)}</th>)}</tr></thead>
      <tbody>{rows.length ? rows.map(({descriptor})=>{
        const identity=resourceIdentityKey(descriptor.ref),selected=data.selected===identity;
        const select=()=>{setCreating(false);data.select(identity);};
        const scope=scopeLabel(descriptor.ref.scope,projects,t("library.scope.global"));
        const status=t(descriptor.status.effective_ref?(descriptor.system_protected?"resourceSettings.builtinAvailable":"resourceSettings.available"):"resourceSettings.candidate");
        const summary=descriptor.system_protected&&isShortDramaCaptionStyle(descriptor.ref.id)?t("styleAssets.shortDramaSummary"):descriptor.summary;
        return <tr key={identity} tabIndex={0} data-selected={selected} onClick={select} onKeyDown={event=>{if(event.target===event.currentTarget&&["Enter"," "].includes(event.key)){event.preventDefault();select();}}}>
          <td><button className="render-style-name" aria-label={t("renderStyles.selectNamed",{name:descriptor.name})} aria-pressed={selected} tabIndex={-1} type="button" title={descriptor.name}>{descriptor.name}</button>{summary?<small title={summary}>{summary}</small>:null}</td>
          <td>{t(`styleAssets.type.${descriptor.style_type??"preset"}`)}</td>
          <td>{t(descriptor.origin==="system"?"renderStyles.source.system":descriptor.origin==="agent"?"library.origin.agentAdded":"library.origin.human")}</td>
          <td title={scope}>{scope}</td><td>@{descriptor.ref.revision}</td><td title={status}>{status}</td>
          <td><button type="button" className="secondary-button" disabled={active || useDisabled || Boolean(descriptor.style_type && descriptor.style_type!=="preset") || !descriptor.status.effective_ref || descriptor.status.effective_ref.digest!==descriptor.ref.digest} onClick={event=>{event.stopPropagation();onUseStyle({...descriptor.ref,kind:"style"});}}>{t("renderStyles.use")}</button></td>
        </tr>;
      }) : <tr><td colSpan={7}><p className="render-style-empty">{t("renderStyles.noMatches")}</p></td></tr>}</tbody>
    </table></div>}
    {data.pending.map(item => <PendingSettingsEffect key={JSON.stringify(item.scope)} api={api.taskResources} scope={item.scope} action={item.action} running={data.submitting||item.running} {...(item.effectOperationId?{effectOperationId:item.effectOperationId}:{})} onRetry={()=>void data.mutate(item.scope,{kind:"retry"})} onChanged={data.restart}/>)}
    {selected && data.recoveredEffect && !data.pending.some(item=>item.effectOperationId===data.recoveredEffect?.effect_operation_id)?<PendingSettingsEffect key={data.recoveredEffect.effect_operation_id} api={api.taskResources} scope={selected.descriptor.ref.scope} action={{kind:"lifecycle",resource_kind:"style",action:"rebuild_projection",id:selected.descriptor.ref.id,expected_revision:selected.descriptor.ref.revision,expected_state_revision:selected.descriptor.state_revision}} running={data.submitting} effectOperationId={data.recoveredEffect.effect_operation_id} initialStatus={data.recoveredEffect} recovered onRetry={()=>void data.mutate(selected.descriptor.ref.scope,{kind:"lifecycle",resource_kind:"style",action:"rebuild_projection",id:selected.descriptor.ref.id,expected_revision:selected.descriptor.ref.revision,expected_state_revision:selected.descriptor.state_revision})} onChanged={data.restart}/>:null}
    <ResourceLoadMore loadMore={data.loadMore} loading={data.loadingMore} error={data.loadMoreError} disabled={data.loading || !utilityReady || data.submitting || data.settling} />
  </div></section>;
}
