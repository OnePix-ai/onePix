import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {useI18n} from "../../localization/LocaleProvider.js";
import {Paperclip} from "lucide-react";
import type {TaskResourceTarget} from "@onepix/contracts";
import type {ResourceDescriptor,TaskSourceSelections} from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import {AgentSkillPicker} from "./AgentSkillPicker.js";
import {buildTaskComposition,sourceIdentity} from "./task-source-composition.js";
import {AgentContextPicker,type AgentFileContextControls} from "./AgentContextPicker.js";
import {AgentFileReferences} from "./AgentFileReferences.js";
export function TaskSourceControls({api,target,selected,disabled=false,onChange,onValidityChange,fileContext}:{api:OnePixApi["taskResources"];target:TaskResourceTarget;selected:TaskSourceSelections;disabled?:boolean;onChange:(selected:TaskSourceSelections)=>void|Promise<void>;onValidityChange:(valid:boolean)=>void;fileContext?:AgentFileContextControls|undefined}){
 const {t}=useI18n();
 const [knowledgeValid,setKnowledgeValid]=useState(selected.knowledge.length===0),[skillsValid,setSkillsValid]=useState(selected.skills.length===0),[stylesValid,setStylesValid]=useState(!selected.style?.preset),[importing,setImporting]=useState(false),[error,setError]=useState<string>();
 const [collections,setCollections]=useState<ResourceDescriptor[]>([]),[chooseCollection,setChooseCollection]=useState(false);
 const generation=useRef(0),key=JSON.stringify(target);
 useLayoutEffect(()=>{generation.current++;setImporting(false);setError(undefined);setChooseCollection(false);setCollections([]);return()=>{generation.current++;};},[api,key]);
 useEffect(()=>onValidityChange(knowledgeValid&&skillsValid&&stylesValid&&!importing),[knowledgeValid,skillsValid,stylesValid,importing,onValidityChange]);
 const changeKnowledge=(knowledge:TaskSourceSelections["knowledge"])=>onChange(buildTaskComposition({...selected,knowledge,...(selected.context_attachments?{context_attachments:selected.context_attachments.filter(ref=>knowledge.some(item=>sourceIdentity(item)===sourceIdentity(ref)))}:{})}).source_selections);
 const importFile=async(collection?:ResourceDescriptor)=>{
  const token=generation.current;setImporting(true);setError(undefined);
  try{
   const result=await api.importKnowledge({target,...(collection?{collection_ref:{...collection.ref,kind:"knowledge" as const}}:{})});if(token!==generation.current)return;
   if(result.kind==="error"&&result.code==="collection_unavailable"){
    setChooseCollection(true);const found:ResourceDescriptor[]=[];let pages=0;const cursors=new Set<string>();let cursor:import("@onepix/domain").ResourceCatalogCursor|undefined;
    do{if(++pages>64)throw Error("Catalog limit");const page=await api.list({target,kind:"knowledge",...(cursor?{cursor}:{})});if(token!==generation.current)return;if(page.kind!=="list")throw Error("Catalog unavailable");
     for(const descriptor of page.page.items){try{const read=await api.read({target,page:{ref:descriptor.ref,source:{kind:"body"},offset:0,limit:65536}});if(token!==generation.current)return;if(read.kind==="read"&&read.page.completeness==="whole"&&JSON.parse(read.page.text).subtype==="collection"&&descriptor.origin==="user")found.push(descriptor);}catch{}}
     cursor=page.page.next_cursor;if(cursor){const cursorKey=JSON.stringify(cursor);if(cursors.has(cursorKey))throw Error("Catalog cursor repeated");cursors.add(cursorKey);}if(found.length>64)throw Error("Collection limit");
    }while(cursor);setCollections(found);setError("默认导入集合不可用，请选择一个有效集合后重试。原文件已保留。");return;
   }
   if(result.kind!=="import")throw Error("Import unavailable");
   if(result.descriptor){const ref={...result.descriptor.ref,kind:"knowledge" as const},has=(refs:TaskSourceSelections["knowledge"])=>refs.some(item=>sourceIdentity(item)===sourceIdentity(ref));await onChange(buildTaskComposition({...selected,knowledge:has(selected.knowledge)?selected.knowledge:[...selected.knowledge,ref],context_attachments:has(selected.context_attachments??[])?selected.context_attachments??[]:[...(selected.context_attachments??[]),ref]}).source_selections);setChooseCollection(false);}
  }catch{if(token===generation.current)setError("文件导入未完成，请重试；原文件已保留。");}finally{if(token===generation.current)setImporting(false);}
 };
 return <>{fileContext&&fileContext.api.captureFileForCreation?<AgentContextPicker context={fileContext} disabled={disabled||importing} importDisabled={selected.knowledge.length>=32} onImport={()=>{if(selected.knowledge.length<32)void importFile();}}/>:<button aria-label={t("agent.action.addContext")} className="agent-attachment-button" disabled={disabled||importing||selected.knowledge.length>=32} onClick={()=>void importFile()} title={t("agent.action.addContext")} type="button"><Paperclip aria-hidden="true" size={16}/>{t("agent.action.addContext")}</button>}
 {fileContext?<AgentFileReferences references={fileContext.references} disabled={disabled||importing} onRemove={fileContext.onRemove}/>:null}
 {selected.context_attachments?.length?<AgentSkillPicker resourceApi={api} target={target} kind="knowledge" selected={selected.context_attachments} tagsOnly disabled={disabled||importing} onChange={refs=>{const identities=new Set(refs.map(sourceIdentity)),retained=selected.knowledge.filter(ref=>!selected.context_attachments!.some(attachment=>sourceIdentity(attachment)===sourceIdentity(ref))||identities.has(sourceIdentity(ref)));void changeKnowledge(retained);}}/>:null}
 <AgentSkillPicker resourceApi={api} target={target} kind="knowledge" selected={selected.knowledge} hiddenTags={selected.context_attachments??[]} disabled={disabled||importing} onValidityChange={setKnowledgeValid} onChange={refs=>{if(refs.some(ref=>ref.kind!=="knowledge"))return;void changeKnowledge(refs.map(ref=>({...ref,kind:"knowledge" as const})));}}/>
 <AgentSkillPicker resourceApi={api} target={target} selected={selected.skills} disabled={disabled||importing} onValidityChange={setSkillsValid} onChange={refs=>{if(refs.some(ref=>ref.kind!=="skill"))return;void onChange(buildTaskComposition({...selected,skills:refs.map(ref=>({...ref,kind:"skill" as const}))}).source_selections);}}/>
 <AgentSkillPicker resourceApi={api} target={target} kind="style" selected={selected.style?.preset?[selected.style.preset]:[]} disabled={disabled||importing} onValidityChange={setStylesValid} onChange={refs=>{if(refs.some(ref=>ref.kind!=="style"))return;void onChange(buildTaskComposition({...selected,style:{schema_version:1,preset:refs[0]?{...refs[0],kind:"style" as const}:null}}).source_selections);}}/>
 {chooseCollection?<select aria-label="导入集合" value="" disabled={disabled||importing} onChange={event=>{const collection=collections.find(item=>sourceIdentity(item.ref)===event.target.value);if(collection)void importFile(collection);}}><option value="">选择导入集合</option>{collections.map(item=><option key={sourceIdentity(item.ref)} value={sourceIdentity(item.ref)}>{item.name}</option>)}</select>:null}
 {error?<p role="alert" className="inline-error">{error}</p>:null}</>;
}
