import "./materials.css";
import {MaterialTable} from "./MaterialTable.js";
import {MaterialDetail} from "./MaterialDetail.js";
import {nextMaterialOperation,type MaterialSelection} from "./material-client.js";
import {sameResourceScope,type AssetVersionRefV1,type ProjectId} from "@onepix/domain";
import type {ComponentProps,KeyboardEvent} from "react";
import {useEffect,useState,useMemo,useCallback} from "react";
import type {WorkspaceFileScopeV1} from "@onepix/contracts";
import {useI18n} from "../../localization/LocaleProvider.js";
import {RenderStyleWorkbench} from "../render-styles/RenderStyleWorkbench.js";
import type {SettingsScopeFilter} from "./ResourceSettingsData.js";

type Props=Omit<ComponentProps<typeof RenderStyleWorkbench>,"embedded"|"scopeFilter"> & {readonly initialAsset?: import("@onepix/domain").AssetVersionRefV1 | undefined};
type Category="files"|"styles";
const projectFilter=(id:ProjectId):SettingsScopeFilter=>`project:${id}`;
const globalScope={kind:"global"} as const;
/** A presentation grouping. Native style and file owners keep their own exact version and access contracts. */
export function MaterialWorkbench(props:Props):React.JSX.Element{
 const {t}=useI18n();
 const [category,setCategory]=useState<Category>(props.initialReference&&!props.initialAsset?"styles":"files");
 const initialScope=(props.initialAsset??props.initialReference)?.scope;
 const [scopeFilter,setScopeFilter]=useState<SettingsScopeFilter>(initialScope?.kind==="project"?projectFilter(initialScope.project_id):initialScope?"global":"all");
 const [catalogProjects,setCatalogProjects]=useState<readonly ProjectId[]>([]);
 const registeredProjectIds=props.projects.map(row=>row.project_id).join("|");
 useEffect(()=>{
  if(!props.utilityReady||!props.api.project.materialScopes)return;
  let active=true;
  void props.api.project.materialScopes().then(ids=>{if(active)setCatalogProjects(ids);}).catch(()=>undefined);
  return()=>{active=false;};
 },[props.api.project,props.utilityReady,registeredProjectIds]);
 const projects=props.projects.map(row=>({id:row.project_id,name:row.display_name}));
 const knownProjectIds=new Set(projects.map(project=>project.id));
 const detachedCandidates=new Set(catalogProjects);
 if(scopeFilter.startsWith("project:"))detachedCandidates.add(scopeFilter.slice("project:".length));
 if(category==="files")for(const id of detachedCandidates){
  if(!knownProjectIds.has(id))projects.push({id,name:t("materials.removedProject",{id})});
 }
 const projectId=projects.find(row=>projectFilter(row.id)===scopeFilter)?.id;
 const scope=useMemo<WorkspaceFileScopeV1>(()=>projectId?{kind:"project",project_id:projectId}:globalScope,[projectId]);
 const resolvedScope=projectId||scopeFilter==="global"?scopeFilter:"all";
 const listScopes:WorkspaceFileScopeV1[]=resolvedScope==="all"
  ?[globalScope,...projects.map(({id})=>({kind:"project" as const,project_id:id}))]
  :[scope];
 const selectCategory=(event:KeyboardEvent<HTMLButtonElement>)=>{
  if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
  event.preventDefault();const next=event.key==="Home"?"files":event.key==="End"?"styles":category==="files"?"styles":"files";setCategory(next);event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-category="${next}"]`)?.focus();
 };
 return <section className="workbench-band material-workbench" aria-labelledby="materials-heading"><div className="band-content render-style-content">
  <header className="library-workbench-heading"><h2 id="materials-heading">{t("materials.heading")}</h2><div className="library-filters material-scope-filter"><select className="library-control" aria-label={t("library.scope")} value={resolvedScope} onChange={event=>setScopeFilter(event.target.value as SettingsScopeFilter)}><option value="all">{t("materials.scope.all")}</option><option value="global">{t("library.scope.global")}</option>{projects.map(row=><option key={row.id} value={projectFilter(row.id)}>{row.name}</option>)}</select></div></header>
  <div role="tablist" aria-label={t("materials.categories")} className="segmented-choice material-categories">
   {(["files","styles"] as const).map(value=><button
    key={value} id={`material-category-${value}`} data-category={value} data-height="32" type="button"
    role="tab" aria-controls="material-category-content" aria-selected={category===value}
    tabIndex={category===value?0:-1} onKeyDown={selectCategory} onClick={()=>setCategory(value)}
   >{t(`materials.${value}`)}</button>)}
  </div>
  <div role="tabpanel" id="material-category-content" aria-labelledby={`material-category-${category}`}>
   {category==="styles"?<RenderStyleWorkbench {...props} embedded scopeFilter={resolvedScope}/>:<MaterialFiles key={resolvedScope} {...props} scope={scope} listScopes={listScopes} projectNames={new Map(projects.map(({id,name})=>[id,name]))}/>}
  </div>
 </div></section>;
}
function MaterialFiles({api,onDetailChange,scope,listScopes,projectNames,utilityReady,initialAsset}:Props&{scope:WorkspaceFileScopeV1;listScopes:readonly WorkspaceFileScopeV1[];projectNames:ReadonlyMap<ProjectId,string>}):React.JSX.Element{
 const {t}=useI18n();
 const [selected,setSelected]=useState<MaterialSelection|undefined>(()=>initialAsset&&listScopes.some(item=>sameResourceScope(initialAsset.scope,item))?{mode:"existing",version:initialAsset}:undefined),[refresh,setRefresh]=useState(0),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false);
 const detailScope=selected?.mode==="existing"?selected.version.scope:scope;
 const detailKey=selected?.mode==="existing"?JSON.stringify(selected.version):selected?.operation_id??"empty";
 const select=useCallback((version:AssetVersionRefV1)=>setSelected({mode:"existing",version}),[]),saved=useCallback((version:AssetVersionRefV1)=>{setSelected({mode:"existing",version});setRefresh(n=>n+1);},[]),deleted=useCallback(()=>{setSelected(undefined);setRefresh(n=>n+1);},[]);
 useEffect(()=>{onDetailChange(<MaterialDetail key={detailKey} api={api} scope={detailScope} selection={selected} onSelect={select} onSaved={saved} onDeleted={deleted}/>);return()=>onDetailChange(undefined);},[api,onDetailChange,detailKey,detailScope,selected,select,saved,deleted]);
 const pick=async()=>{setFailed(false);setBusy(true);try{if(!api.project.materialFiles)throw Error("material_files_unavailable");const operation_id=nextMaterialOperation(),value=await api.project.materialFiles({kind:"pick_import",scope,operation_id});if(value.kind==="picked")setSelected({mode:"import",operation_id,picked:value});}catch{setFailed(true);}finally{setBusy(false);}};
 return <>{failed?<p role="alert">{t("materialLibrary.importFailed")}</p>:null}{!utilityReady?<p role="status">{t("common.loading")}</p>:<MaterialTable api={api.taskResources} scopes={listScopes} projectNames={projectNames} refresh={refresh} selected={selected?.mode==="existing"?selected.version:undefined} onSelect={select} onCreate={()=>setSelected({mode:"create",operation_id:nextMaterialOperation()})} onImport={()=>void pick()} available={!busy}/>}</>;
}
