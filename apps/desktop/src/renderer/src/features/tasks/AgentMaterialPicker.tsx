import {useEffect, useState} from "react";
import {FolderOpen, Search, X} from "lucide-react";
import {
  MAX_CREATION_ASSET_REFERENCES, creationAssetReferenceKey, projectIdSchema,
  type AssetVersionRefV1, type ProjectId, type ResourceScope,
} from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {MaterialMatchTerms, MaterialSemanticSearch} from "../libraries/MaterialSemanticSearch.js";
import {useMaterialCatalog} from "../libraries/useMaterialCatalog.js";
import {TaskSourcePopover} from "./TaskSourcePopover.js";
import "./agent-material-picker.css";

export interface AgentMaterialPickerApi {
  readonly taskResources: OnePixApi["taskResources"];
  readonly project?: Pick<OnePixApi["project"], "list" | "materialScopes"> | undefined;
}

interface PickerProps {
  readonly api: AgentMaterialPickerApi;
  readonly currentProject?: string | undefined;
  readonly selected?: readonly AssetVersionRefV1[] | undefined;
  readonly disabled: boolean;
  readonly onChange: (references: AssetVersionRefV1[]) => void;
}

// Names are presentation metadata. Only exact version refs travel with the task.
const pickedNames = new WeakMap<AssetVersionRefV1, string>();

export function useMaterialReferenceLabels(
  api: AgentMaterialPickerApi,
  selected: readonly AssetVersionRefV1[] = [],
): ReadonlyMap<string, string> {
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(new Map());
  const selectionKey = JSON.stringify(selected.map(creationAssetReferenceKey));
  useEffect(() => {
    let active = true;
    const resolve = async () => {
      const names = new Map<string, string>();
      for (const ref of selected) {
        if (!active) return;
        const key = creationAssetReferenceKey(ref);
        let name = pickedNames.get(ref);
        if (!name) {
          try {
            // Read the stored manifest only, never the material body or file contents.
            const result = await api.taskResources.settings({
              target:{kind:"workspace", ...(ref.scope.kind === "project" && {project_id:ref.scope.project_id})},
              action:{kind:"read_asset", version:ref},
            });
            if (result.kind === "settings" && result.value.kind === "read_asset" &&
                creationAssetReferenceKey(result.value.version) === key) {
              name = result.value.manifest.name;
              pickedNames.set(ref, name);
            }
          } catch { /* Missing entries remain removable by their stored identity. */ }
        }
        if (name) names.set(key, name);
      }
      if (active) setLabels(names);
    };
    void resolve();
    return () => { active = false; };
  }, [api.taskResources, selectionKey]);
  return labels;
}

export function AgentMaterialPicker({api, currentProject, selected = [], disabled, onChange}: PickerProps) {
  const {t} = useI18n();
  const [draft, setDraft] = useState<readonly AssetVersionRefV1[]>([]);
  const label = t("creation.referenceMaterials");
  const apply = () => {
    if (selected.length !== draft.length || selected.some((ref, i) =>
      creationAssetReferenceKey(ref) !== creationAssetReferenceKey(draft[i]!))) onChange([...draft]);
  };
  return <div className="agent-skill-picker">
    <TaskSourcePopover sourceKind="material" key={currentProject} triggerLabel={label} label={label} icon={<FolderOpen aria-hidden size={16}/>}
      disabled={disabled} popupClassName="agent-material-picker" onOpen={() => setDraft(selected)} onClose={apply}>
      <MaterialChoices api={api} currentProject={currentProject} selected={draft} onChange={setDraft} />
    </TaskSourcePopover>
  </div>;
}

function MaterialChoices({api, currentProject, selected, onChange}: Omit<PickerProps, "disabled" | "selected"> & {
  selected: readonly AssetVersionRefV1[];
}) {
  const {t} = useI18n();
  const [projects, setProjects] = useState<ReadonlyMap<ProjectId, string>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [semantic, setSemantic] = useState(false);
  const [filter, setFilter] = useState("all");
  const currentId = projectIdSchema.safeParse(currentProject).data;
  useEffect(() => {
    let active = true;
    setFailed(false);
    const load = async () => {
      const [registered, retained] = await Promise.allSettled([
        Promise.resolve().then(() => api.project?.list?.()),
        Promise.resolve().then(() => api.project?.materialScopes?.()),
      ]);
      if (!active) return;
      const names = new Map<ProjectId, string>();
      if (registered.status === "fulfilled") {
        for (const row of registered.value ?? []) names.set(row.project_id, row.display_name);
      }
      if (retained.status === "fulfilled") {
        for (const id of retained.value ?? []) if (!names.has(id)) names.set(id, t("materials.removedProject", {id}));
      }
      setProjects(names);
      setFailed(registered.status === "rejected" || retained.status === "rejected");
    };
    void load();
    return () => { active = false; };
  }, [api.project, attempt, t]);

  const others = [...(projects ?? [])].filter(([id]) => id !== currentId);
  const currentName = [t("creation.materialCurrentProject"), currentId && projects?.get(currentId)].filter(Boolean).join(" · ");
  const scopes: ResourceScope[] = [{kind:"global"}];
  if (currentId) scopes.push({kind:"project", project_id:currentId});
  for (const [project_id] of others) scopes.push({kind:"project", project_id});
  const visible = filter === "all" ? scopes : scopes.filter(scope => (scope.kind === "global" ? "global" : scope.project_id) === filter);
  const checked = new Set(selected.map(creationAssetReferenceKey));
  const choice: ResultProps["choice"] = (version, name, kind, terms) => {
    const id = creationAssetReferenceKey(version);
    const {scope} = version;
    const location = scope.kind === "global" ? t("library.scope.global") :
      scope.project_id === currentId ? currentName : projects?.get(scope.project_id) ?? t("materials.removedProject", {id:scope.project_id});
    const toggle = () => {
      if (checked.has(id)) onChange(selected.filter(ref => creationAssetReferenceKey(ref) !== id));
      else if (selected.length < MAX_CREATION_ASSET_REFERENCES) {
        pickedNames.set(version, name);
        onChange([...selected, version]);
      }
    };
    const detail = `${location} · ${t("materialLibrary.version")} ${version.revision}`;
    return <label key={id} title={`${name} · ${detail}`}>
      <input type="checkbox" checked={checked.has(id)} onChange={toggle}
        disabled={!checked.has(id) && selected.length >= MAX_CREATION_ASSET_REFERENCES}/>
      <span><strong>{name}</strong><small>{detail}</small><MaterialMatchTerms terms={terms}/></span>
      {kind && <small>{kind}</small>}
    </label>;
  };
  return <>
    <div className="agent-material-picker__filters">
      <select aria-label={t("library.scope")} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">{t("library.scope.all")}</option>
        <option value="selected">{t("creation.materialSelected")}</option>
        <option value="global">{t("library.scope.global")}</option>
        {currentId && <option value={currentId}>{currentName}</option>}
        {!!others.length && <optgroup label={t("creation.materialOtherProjects")}>
          {others.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </optgroup>}
      </select>
      <div className="project-file-search">
        <Search aria-hidden size={14}/>
        <input type="search" autoFocus value={query} maxLength={256} aria-label={t("materialLibrary.search")}
          placeholder={t("materialLibrary.search")} onChange={event => setQuery(event.target.value)} />
        {query && <button type="button" className="icon-button" aria-label={t("workspace.files.clearSearch")}
          onClick={() => setQuery("")}><X aria-hidden size={14}/></button>}
      </div>
    </div>
    {filter !== "selected" && <MaterialSemanticSearch query={query} checked={semantic} onChange={setSemantic}/>}
    {failed && <div className="agent-skill-picker__state">
      <p role="alert" className="error-text">{t("creation.assetProjectError")}</p>
      <button type="button" className="secondary-button" onClick={() => setAttempt(n=>n+1)}>{t("common.retry")}</button>
    </div>}
    <div className="agent-material-picker__list">
      {filter === "selected" ? <SelectedMaterials api={api} refs={selected} query={query} choice={choice}/> :
        !projects ? <p role="status">{t("common.loading")}</p> :
        <MaterialResults api={api} scopes={visible} query={query} semantic={semantic} choice={choice}/>}
    </div>
    <div className="agent-material-picker__status">
      <span>{t("tasks.assets.selectedCount", {count:selected.length})} / {MAX_CREATION_ASSET_REFERENCES}</span>
      <span>{t("creation.materialApplyOnClose")}</span>
    </div>
  </>;
}

interface ResultProps {
  api: AgentMaterialPickerApi;
  query: string;
  choice: (version: AssetVersionRefV1, name: string, kind?: string, terms?: readonly string[]) => React.ReactNode;
}

function SelectedMaterials({api, refs, query, choice}: ResultProps & {refs: readonly AssetVersionRefV1[]}) {
  const {t} = useI18n();
  const labels = useMaterialReferenceLabels(api, refs);
  const rows = refs.map(ref => ({ref, name:labels.get(creationAssetReferenceKey(ref)) ?? ref.asset_id}))
    .filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  return rows.length ? rows.map(({ref,name}) => choice(ref,name)) : <p role="status">{t("materialLibrary.noMatches")}</p>;
}

function MaterialResults({api, scopes, query, semantic, choice}: ResultProps & {scopes: ResourceScope[]; semantic: boolean}) {
  const {t} = useI18n();
  const {result, loading, failed, reload, loadingMore, loadMore, appendFailed} =
    useMaterialCatalog(api.taskResources, scopes, {query, kind:"all", source:"all", match:semantic?"semantic":"literal"});
  if (loading) return <p role="status">{t("common.loading")}</p>;
  return <>
    {result?.items.map(row => choice(row.version, row.name, t(`materialLibrary.kind.${row.kind}`), row.match?.terms))}
    {failed || appendFailed ? <div className="agent-skill-picker__state">
      <p role="alert" className="error-text">{t("materialLibrary.loadFailed")}</p>
      <button className="secondary-button" type="button" onClick={failed ? reload : loadMore}>{t("common.retry")}</button>
    </div> : loadMore ? <button type="button" className="secondary-button" disabled={loadingMore} onClick={loadMore}>
      {t(loadingMore ? "common.loading" : "workspace.files.loadMore")}
    </button> : !result?.items.length && <p role="status">{t(query ? "materialLibrary.noMatches" : "materialLibrary.empty")}</p>}
  </>;
}
