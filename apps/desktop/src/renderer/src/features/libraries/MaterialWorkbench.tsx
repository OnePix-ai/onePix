import "./materials.css";
import {MaterialTable} from "./MaterialTable.js";
import {MaterialDetail} from "./MaterialDetail.js";
import {nextMaterialOperation,type MaterialSelection} from "./material-client.js";
import {sameResourceScope,type AssetVersionRefV1} from "@onepix/domain";
import type {ComponentProps,KeyboardEvent} from "react";
import {useEffect,useState,useMemo,useCallback} from "react";
import type {WorkspaceFileScopeV1} from "@onepix/contracts";
import {useI18n} from "../../localization/LocaleProvider.js";
import {RenderStyleWorkbench} from "../render-styles/RenderStyleWorkbench.js";

type Props=Omit<ComponentProps<typeof RenderStyleWorkbench>,"embedded"|"scopeFilter"> & {readonly initialAsset?: import("@onepix/domain").AssetVersionRefV1 | undefined};
type Category="files"|"styles";
/** A presentation grouping. Native style and file owners keep their own exact version and access contracts. */
export function MaterialWorkbench(props:Props):React.JSX.Element{
 const {t}=useI18n();
 const [category,setCategory]=useState<Category>(props.initialReference&&!props.initialAsset?"styles":"files");
 const [scopeFilter,setScopeFilter]=useState((props.initialAsset??props.initialReference)?.scope.kind === "project" ? `project:${((props.initialAsset??props.initialReference)!.scope as {project_id:string}).project_id}` : "global");
 const project=props.projects.find(row=>`project:${row.project_id}`===scopeFilter);
 const scope:WorkspaceFileScopeV1=project?{kind:"project",project_id:project.project_id}:{kind:"global"};
 const resolvedScope=project?scopeFilter:"global";
 const selectCategory=(event:KeyboardEvent<HTMLButtonElement>)=>{
  if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
  event.preventDefault();const next=event.key==="Home"?"files":event.key==="End"?"styles":category==="files"?"styles":"files";setCategory(next);event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-category="${next}"]`)?.focus();
 };
 return <section className="workbench-band material-workbench" aria-labelledby="materials-heading"><div className="band-content render-style-content">
  <header className="library-workbench-heading"><h2 id="materials-heading">{t("materials.heading")}</h2><div className="library-filters material-scope-filter"><select className="library-control" aria-label={t("library.scope")} value={resolvedScope} onChange={event=>setScopeFilter(event.target.value)}><option value="global">{t("library.scope.global")}</option>{props.projects.map(row=><option key={row.project_id} value={`project:${row.project_id}`}>{row.display_name}</option>)}</select></div></header>
  <div role="tablist" aria-label={t("materials.categories")} className="material-categories">{(["files","styles"] as const).map(value=><button className="secondary-button" key={value} id={`material-category-${value}`} data-category={value} type="button" role="tab" aria-controls="material-category-content" aria-selected={category===value} tabIndex={category===value?0:-1} onKeyDown={selectCategory} onClick={()=>setCategory(value)}>{t(`materials.${value}`)}</button>)}</div>
  <div role="tabpanel" id="material-category-content" aria-labelledby={`material-category-${category}`}>
   {category==="styles"?<RenderStyleWorkbench {...props} embedded scopeFilter={resolvedScope as "global"|`project:${string}`}/>:<MaterialFiles key={`${resolvedScope}:${project?.revision??0}`} {...props} scope={scope} scopeRevision={project?.revision} available={!project||project.availability==="available"}/>}
  </div>
 </div></section>;
}
function MaterialFiles({api,onDetailChange,scope,available,utilityReady,initialAsset}:Props&{scope:WorkspaceFileScopeV1;scopeRevision:number|undefined;available:boolean}):React.JSX.Element{
 const {t}=useI18n();const stableScope=useMemo(()=>scope,[scope.kind,scope.kind==="project"?scope.project_id:undefined]);
 const [selected,setSelected]=useState<MaterialSelection|undefined>(()=>initialAsset&&sameResourceScope(initialAsset.scope,scope)?{mode:"existing",version:initialAsset}:undefined),[refresh,setRefresh]=useState(0),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false);
 const select=useCallback((version:AssetVersionRefV1)=>setSelected({mode:"existing",version}),[]),saved=useCallback((version:AssetVersionRefV1)=>{setSelected({mode:"existing",version});setRefresh(n=>n+1);},[]),deleted=useCallback(()=>{setSelected(undefined);setRefresh(n=>n+1);},[]);
 useEffect(()=>{onDetailChange(<MaterialDetail key={selected?.mode==="existing"?selected.version.digest:selected?.operation_id??"empty"} api={api} scope={stableScope} selection={selected} onSelect={select} onSaved={saved} onDeleted={deleted}/>);return()=>onDetailChange(undefined);},[api,onDetailChange,stableScope,selected,select,saved,deleted]);
 const pick=async()=>{setFailed(false);setBusy(true);try{if(!api.project.materialFiles)throw Error("material_files_unavailable");const operation_id=nextMaterialOperation(),value=await api.project.materialFiles({kind:"pick_import",scope:stableScope,operation_id});if(value.kind==="picked")setSelected({mode:"import",operation_id,picked:value});}catch{setFailed(true);}finally{setBusy(false);}};
 return <>{failed?<p role="alert">{t("materialLibrary.importFailed")}</p>:null}{!utilityReady?<p role="status">{t("common.loading")}</p>:!available?<p role="status">{t("materials.unavailable")}</p>:<MaterialTable api={api.taskResources} scope={stableScope} refresh={refresh} selected={selected?.mode==="existing"?selected.version:undefined} onSelect={select} onCreate={()=>setSelected({mode:"create",operation_id:nextMaterialOperation()})} onImport={()=>void pick()} available={!busy}/>}</>;
}
