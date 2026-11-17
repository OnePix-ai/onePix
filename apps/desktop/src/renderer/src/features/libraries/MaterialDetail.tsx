import {useEffect,useState,useRef} from "react";
import {sameResourceScope,type AssetVersionRefV1,type ResourceScope} from "@onepix/domain";
import {materialActionSchema,type MaterialActionV1,type MaterialValueV1,type MaterialFileValue} from "@onepix/contracts/materials";
import type {OnePixApi} from "../../../../preload/api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {nextMaterialOperation,requestMaterial,type MaterialSelection} from "./material-client.js";
type Detail=Extract<MaterialValueV1,{kind:"detail"}>;type Impact=Extract<MaterialValueV1,{kind:"impact"}>;
const exact=(a:AssetVersionRefV1,b:AssetVersionRefV1)=>a.asset_id===b.asset_id&&a.revision===b.revision&&a.digest===b.digest&&sameResourceScope(a.scope,b.scope);
export function MaterialDetail({api,scope,selection,onSelect,onSaved,onDeleted}:{api:OnePixApi;scope:ResourceScope;selection:MaterialSelection|undefined;onSelect:(version:AssetVersionRefV1)=>void;onSaved:(version:AssetVersionRefV1)=>void;onDeleted:()=>void}){
 const{t}=useI18n(),[detail,setDetail]=useState<Detail>(),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false),[name,setName]=useState(selection?.mode==="import"?selection.picked.name:""),[description,setDescription]=useState(""),[text,setText]=useState(""),[attempt,setAttempt]=useState(0),[impact,setImpact]=useState<Impact>(),[replacement,setReplacement]=useState<{operation_id:string;picked:Extract<MaterialFileValue,{kind:"picked"}>}>(),[pending,setPending]=useState<MaterialActionV1>(),[entryId,setEntryId]=useState<string>(),[preview,setPreview]=useState<Extract<MaterialFileValue,{kind:"preview"}>>(),[previewFailed,setPreviewFailed]=useState(false),[previewAttempt,setPreviewAttempt]=useState(0),[openFailed,setOpenFailed]=useState(false);
 const active=useRef(true);useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 useEffect(()=>{if(selection?.mode!=="existing")return;let current=true;setFailed(false);setDetail(undefined);void requestMaterial(api.taskResources,scope,{kind:"read",version:selection.version}).then(value=>{if(!current)return;if(value.kind!=="detail"||!exact(value.row.version,selection.version))throw Error("material_detail_version_mismatch");setDetail(value);setName(value.row.name);setDescription(value.row.description);setText(value.text??"");setEntryId(value.manifest.content.kind==="media"?value.manifest.content.entry_id:value.manifest.content.view_entry_ids[0]);}).catch(()=>{if(current)setFailed(true);});return()=>{current=false;};},[api.taskResources,scope,selection,attempt]);
 const entry=detail?.manifest.entries.find(row=>row.id===entryId),supported=entry&&(entry.media_type.startsWith("image/")||entry.media_type.startsWith("audio/")||entry.media_type==="video/mp4");
 useEffect(()=>{let current=true;setPreview(undefined);setPreviewFailed(false);if(!detail||detail.files_status!=="available"||!entry||!supported)return;
  void api.project.materialFiles?.({kind:"preview",scope,version:detail.row.version,entry_id:entry.id}).then(value=>{if(current&&value.kind==="preview")setPreview(value);}).catch(()=>{if(current)setPreviewFailed(true);});return()=>{current=false;};
 },[api.project,detail,entry,supported,scope,previewAttempt]);
 const historical=!!detail&&(!detail.current_version||!exact(detail.row.version,detail.current_version)),filesAvailable=!detail||detail.files_status==="available",editable=!!selection&&filesAvailable&&!historical&&!pending&&!busy;
 const submit=async(action:MaterialActionV1)=>{if(!materialActionSchema.safeParse(action).success){setFailed(true);return;}setBusy(true);setFailed(false);setPending(action);try{const result=await requestMaterial(api.taskResources,scope,action);if(!active.current)return;if(result.kind==="rejected"){setPending(undefined);setFailed(true);}else if(result.kind==="saved"){setPending(undefined);onSaved(result.version);}else if(result.kind==="deleted"){setPending(undefined);onDeleted();}else if(result.kind==="impact"){setPending(undefined);setImpact(result);}else throw Error("material_mutation_pending");}catch{if(active.current)setFailed(true);}finally{if(active.current)setBusy(false);}};
 const save=()=>{
  if(!selection)return;if(pending){void submit(pending);return;}const operation_id=replacement?.operation_id??(selection.mode==="existing"?nextMaterialOperation():selection.operation_id);
  const action:MaterialActionV1=selection.mode==="create"?{kind:"create",operation_id,name,description,text}:selection.mode==="import"?{kind:"import",operation_id,handle:selection.picked.handle,name,description}:{kind:"edit",operation_id,version:detail?.row.version??selection.version,name,description,...(replacement?{replacement_import:replacement.picked.handle}:detail?.text!==null&&text!==detail?.text?{text}:{})};void submit(action);
 };
 const open=async(kind:"open_folder"|"open_file")=>{
  if(!detail)return;
  setOpenFailed(false);
  try{
   if(!api.project.materialFiles)throw Error("material_files_unavailable");
   const version=detail.row.version;
   await api.project.materialFiles(kind==="open_folder"?{kind,scope,version}:{kind,scope,version,entry_id:entryId});
  }catch{if(active.current)setOpenFailed(true);}
 };
 const reloadCurrent=async()=>{
  if(!detail)return;setBusy(true);setFailed(false);try{
   const original=await requestMaterial(api.taskResources,scope,{kind:"read",version:detail.row.version});if(original.kind!=="detail"||!original.current_version)throw Error("material_current_missing");
   const fresh=exact(original.row.version,original.current_version)?original:await requestMaterial(api.taskResources,scope,{kind:"read",version:original.current_version});if(fresh.kind!=="detail")throw Error("material_current_missing");if(!active.current)return;
   if(name===detail.row.name)setName(fresh.row.name);if(description===detail.row.description)setDescription(fresh.row.description);if(text===(detail.text??""))setText(fresh.text??"");setDetail(fresh);setEntryId(fresh.manifest.content.kind==="media"?fresh.manifest.content.entry_id:fresh.manifest.content.view_entry_ids[0]);setReplacement(undefined);setPending(undefined);
  }catch{if(active.current)setFailed(true);}finally{if(active.current)setBusy(false);}
 };
 const repairLocation=async()=>{
  if(!detail)return;setBusy(true);setFailed(false);try{const result=await requestMaterial(api.taskResources,scope,{kind:"rebind",version:detail.row.version,expected_location_revision:detail.location_revision});if(result.kind!=="rebound"||!exact(result.version,detail.row.version))throw Error("material_rebind_failed");if(active.current)setAttempt(n=>n+1);}catch{if(active.current)setFailed(true);}finally{if(active.current)setBusy(false);}
 };
 const chooseReplacement=async()=>{setFailed(false);setBusy(true);try{if(!api.project.materialFiles)throw Error("material_files_unavailable");const operation_id=nextMaterialOperation(),value=await api.project.materialFiles({kind:"pick_import",scope,operation_id});if(active.current&&value.kind==="picked")setReplacement({operation_id,picked:value});}catch{if(active.current)setFailed(true);}finally{if(active.current)setBusy(false);}};
 const askDelete=async()=>{if(!detail)return;setBusy(true);setFailed(false);try{const value=await requestMaterial(api.taskResources,scope,{kind:"delete_impact",asset_id:detail.row.version.asset_id});if(active.current&&value.kind==="impact")setImpact(value);}catch{if(active.current)setFailed(true);}finally{if(active.current)setBusy(false);}};
 const changed=selection?.mode!=="existing"||!!replacement||name!==detail?.row.name||description!==detail?.row.description||detail?.text!==null&&text!==detail?.text;
 return <section className="material-detail">
  <header><strong>{selection?t(selection.mode==="create"?"materialLibrary.create":selection.mode==="import"?"materialLibrary.import":"materialLibrary.detail"):t("materialLibrary.choose")}</strong></header>
  {!selection?<p>{t("materialLibrary.chooseHint")}</p>:selection.mode==="existing"&&!detail?<p role={failed?"alert":"status"}>{t(failed?"materialLibrary.loadFailed":"common.loading")}{failed?<button className="secondary-button" onClick={()=>setAttempt(n=>n+1)}>{t("common.retry")}</button>:null}</p>:<>
   {detail?<><div className="material-detail-version"><label>{t("materialLibrary.version")}<select aria-label={t("materialLibrary.version")} value={detail.row.version.digest} onChange={event=>{const version=detail.versions.find(v=>v.digest===event.target.value);if(version)onSelect(version);}}>{detail.versions.map(version=><option key={version.digest} value={version.digest}>@{version.revision}</option>)}</select></label><small>{t(`materialLibrary.source.${detail.row.source}`)} · {t("materialLibrary.referenceCount",{count:detail.row.reference_count})}</small></div><code className="material-version-digest">{detail.row.version.digest}</code>{historical?<p role="status">{t("materialLibrary.historical")}</p>:null}</>:null}
   {detail&&detail.files_status!=="available"?<p role="status">{t(`materialLibrary.files.${detail.files_status}`)}{detail.files_status==="root-unbound"?<button className="secondary-button" disabled={busy||!!pending} onClick={()=>void repairLocation()}>{t("materialLibrary.repairLocation")}</button>:null}</p>:null}
   <label>{t("materialLibrary.name")}<input value={name} maxLength={256} disabled={!editable} onChange={event=>setName(event.target.value)}/></label><label>{t("materialLibrary.description")}<textarea rows={3} maxLength={4096} value={description} disabled={!editable} onChange={event=>setDescription(event.target.value)}/></label>
   {selection.mode==="create"||detail?.text!==null&&detail?.text!==undefined?<label>{t("materialLibrary.text")}<textarea rows={9} maxLength={262144} value={text} disabled={!editable||!!replacement} onChange={event=>setText(event.target.value)}/></label>:null}
   {selection.mode==="import"?<small>{selection.picked.name}</small>:null}
   {detail?.manifest.content.kind==="subject"?<label>{t("materialLibrary.mediaEntry")}<select value={entryId} onChange={event=>setEntryId(event.target.value)}>{detail.manifest.entries.filter(e=>e.metadata.kind!=="json").map(e=><option key={e.id} value={e.id}>{e.path}</option>)}</select></label>:null}
   {preview?.preview.kind==="media"?<div className="material-media-preview">{preview.preview.media_type.startsWith("audio/")?<audio controls src={preview.preview.url} onError={()=>setPreviewFailed(true)}/>:preview.preview.media_type==="video/mp4"?<video disablePictureInPicture controls src={preview.preview.url} onError={()=>setPreviewFailed(true)}/>:<img src={preview.preview.url} alt={name} onError={()=>setPreviewFailed(true)}/>}</div>:null}
   {previewFailed?<p role="alert">{t("materialLibrary.previewFailed")} <button className="secondary-button" onClick={()=>setPreviewAttempt(n=>n+1)}>{t("common.retry")}</button></p>:null}
   {replacement?<small role="status">{t("materialLibrary.replacement",{name:replacement.picked.name})}</small>:null}
   <div className="material-detail-actions"><button className="action-button" disabled={busy||historical||!filesAvailable||(!pending&&(!name.trim()||!changed||selection.mode==="create"&&!text.length))} onClick={save}>{t(pending?"materialLibrary.retryOriginal":selection.mode==="existing"?"materialLibrary.saveEdit":"materialLibrary.save")}</button>{detail?.manifest.content.kind==="media"?<button className="secondary-button" disabled={!editable} onClick={()=>void chooseReplacement()}>{t("materialLibrary.replace")}</button>:null}{detail?<button className="secondary-button material-delete-button" disabled={historical||busy||!!pending} onClick={()=>void askDelete()}>{t("materialLibrary.delete")}</button>:null}</div>
   {detail?<button className="secondary-button" disabled={busy} onClick={()=>void reloadCurrent()}>{t("materialLibrary.reload")}</button>:null}
   {pending?<p role="status">{t("materialLibrary.pending")}</p>:null}
  </>}
  {failed&&!(selection?.mode==="existing"&&!detail)?<p role="alert">{t("materialLibrary.saveFailed")}</p>:null}
  {selection?.mode==="existing"?<div className="material-detail-actions">
   <button className="secondary-button" disabled={!detail||!filesAvailable} onClick={()=>void open("open_file")}>{t("materialLibrary.openFile")}</button>
   <button className="secondary-button" disabled={!detail||!filesAvailable} onClick={()=>void open("open_folder")}>{t("materials.openFolder")}</button>
  </div>:null}
  {openFailed?<p role="alert">{t("workspace.files.openFailed")}</p>:null}
  {impact?<div className="material-delete-confirm" role="dialog" aria-label={t("materialLibrary.delete")}><strong>{t(impact.deletable?"materialLibrary.confirmDelete":"materialLibrary.cannotDelete")}</strong><p>{t(impact.blocking_task_count?"materialLibrary.blocked":impact.pending_publication_count?"materialLibrary.pendingPublication":impact.dependency_count?"materialLibrary.dependent":"materialLibrary.deleteWarning",{count:impact.blocking_task_count})}</p>{impact.tasks.length?<ul>{impact.tasks.map(task=><li key={task.task_id}>{task.display_title}</li>)}</ul>:null}{impact.restricted_count?<p>{t("materialLibrary.restricted",{count:impact.restricted_count})}</p>:null}<div className="material-detail-actions"><button className="secondary-button" disabled={busy} onClick={()=>setImpact(undefined)}>{t("common.cancel")}</button>{impact.deletable&&detail?<button className="secondary-button material-delete-button" disabled={busy||!!pending} onClick={()=>void submit({kind:"delete",operation_id:nextMaterialOperation(),version:detail.row.version})}>{t("materialLibrary.confirmDelete")}</button>:null}</div></div>:null}
 </section>;
}
