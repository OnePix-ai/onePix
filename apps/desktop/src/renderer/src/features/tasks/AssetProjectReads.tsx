import {useCallback,useEffect,useRef,useState} from "react";
import {FolderOpen} from "lucide-react";
import type {OnePixApi} from "../../../../preload/api.js";
import type {ProjectId} from "@onepix/domain";
import {useI18n} from "../../localization/LocaleProvider.js";
import {TaskSourcePopover} from "./TaskSourcePopover.js";

/** Explicit grants to other projects, using the same task source surface as resources. */
export function AssetProjectReads({api,currentProject,selected=[],disabled,onChange}:{
 api?:Pick<OnePixApi["project"],"list">|undefined;currentProject?:string|undefined;selected?:readonly ProjectId[]|undefined;disabled:boolean;onChange(ids:ProjectId[]):void;
}):React.JSX.Element|null {
 const {t}=useI18n();
 const [projects,setProjects]=useState<Awaited<ReturnType<OnePixApi["project"]["list"]>>>([]);
 const [state,setState]=useState<"loading"|"ready"|"error">("loading");
 const generation=useRef(0);
 const load=useCallback(async()=>{
  const token=++generation.current;setState("loading");setProjects([]);
  try{const rows=await api?.list();if(token!==generation.current)return;setProjects(rows??[]);setState("ready");}
  catch{if(token===generation.current)setState("error");}
 },[api]);
 useEffect(()=>{void load();return()=>{generation.current++;};},[load]);
 if(!api&&!selected.length)return null;
 const choices=projects.filter(row=>row.project_id!==currentProject),visible=selected.filter(id=>id!==currentProject);
 const missing=visible.filter(id=>!projects.some(row=>row.project_id===id));
 return <div className="agent-skill-picker"><TaskSourcePopover key={currentProject} triggerLabel={t("creation.assetProjectReads")} label={t("creation.assetProjectReads")} icon={<FolderOpen aria-hidden="true" size={16}/>} disabled={disabled}>
  {state==="loading"?<p role="status" className="quiet-text">{t("common.loading")}</p>:state==="error"?<div className="agent-skill-picker__state"><p role="alert" className="error-text">{t("creation.assetProjectError")}</p><button className="secondary-button" type="button" onClick={()=>void load()}>{t("common.retry")}</button></div>:<div className="agent-skill-picker__choices">
   {!choices.length&&!missing.length?<p className="quiet-text">{t("creation.assetProjectEmpty")}</p>:null}
   {choices.map(project=>{const checked=visible.includes(project.project_id),unavailable=project.availability!=="available";return <label key={project.project_id}><input type="checkbox" checked={checked} disabled={disabled||!checked&&(unavailable||visible.length>=8)} onChange={event=>onChange(event.currentTarget.checked?[...visible,project.project_id]:visible.filter(id=>id!==project.project_id))}/><span>{project.display_name}{unavailable?` · ${t("creation.assetProjectUnavailable")}`:""}</span></label>;})}
   {missing.map(id=><label key={id}><input type="checkbox" checked disabled={disabled} onChange={()=>onChange(visible.filter(value=>value!==id))}/><span>{t("creation.assetProjectUnavailable")}</span></label>)}
  </div>}
 </TaskSourcePopover></div>;
}
