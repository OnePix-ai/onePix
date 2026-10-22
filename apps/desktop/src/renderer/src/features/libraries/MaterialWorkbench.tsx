import {PinnedAssetDetail} from "./PinnedAssetDetail.js";
import type {ComponentProps,KeyboardEvent} from "react";
import {useEffect,useState} from "react";
import type {ProjectFileNodeV1,WorkspaceFileScopeV1} from "@onepix/contracts";
import {useI18n} from "../../localization/LocaleProvider.js";
import {RenderStyleWorkbench} from "../render-styles/RenderStyleWorkbench.js";
import {ProjectFileTree} from "../projects/ProjectFileTree.js";
import {ProjectFilePreview} from "../projects/ProjectFilePreview.js";

type Props=Omit<ComponentProps<typeof RenderStyleWorkbench>,"embedded"|"scopeFilter"> & {readonly initialAsset?: import("@onepix/domain").AssetVersionRefV1 | undefined};
type Category="files"|"styles";
/** A presentation grouping. Native style and file owners keep their own exact version and access contracts. */
export function MaterialWorkbench(props:Props):React.JSX.Element{
 const {t}=useI18n();
 const [category,setCategory]=useState<Category>(props.initialAsset?"files":"styles");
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
function MaterialFiles({api,onDetailChange,scope,scopeRevision,available,utilityReady,initialAsset}:Props&{scope:WorkspaceFileScopeV1;scopeRevision:number|undefined;available:boolean}):React.JSX.Element{
 const {t}=useI18n();const [selected,setSelected]=useState<ProjectFileNodeV1>();const [openFailed,setOpenFailed]=useState(false);
 useEffect(()=>{onDetailChange(!selected&&initialAsset&&initialAsset.scope.kind===scope.kind&&(scope.kind!=="project"||initialAsset.scope.kind==="project"&&initialAsset.scope.project_id===scope.project_id)?<PinnedAssetDetail api={api.taskResources} reference={initialAsset}/>:<ProjectFilePreview api={api.project} node={selected} scope={scope}/>);return()=>onDetailChange(undefined);},[api.project,api.taskResources,initialAsset,onDetailChange,selected,scope.kind,scope.kind==="project"?scope.project_id:undefined]);
 return <div className="render-style-content"><div className="render-style-heading"><p>{t("materials.filesDescription")}</p><button className="secondary-button" disabled={!utilityReady||!available} type="button" onClick={()=>{setOpenFailed(false);void api.project.openFolder(scope).catch(()=>setOpenFailed(true));}}>{t("materials.openFolder")}</button></div>{openFailed?<p role="alert">{t("workspace.files.openFailed")}</p>:null}{!utilityReady?<p role="status">{t("common.loading")}</p>:!available?<p role="status">{t("materials.unavailable")}</p>:<ProjectFileTree api={api.project} scope={scope} scopeRevision={scopeRevision} selectedNodeId={selected?.node_id} onSelect={setSelected} onInvalidate={()=>setSelected(undefined)}/>}</div>;
}
