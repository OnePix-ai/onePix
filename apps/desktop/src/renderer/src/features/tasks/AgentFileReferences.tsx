import type {TaskAgentFileReference} from "@onepix/domain";
import {FileText,Folder,X} from "lucide-react";
import {useI18n} from "../../localization/LocaleProvider.js";

export function appendAgentFileReference(current:readonly TaskAgentFileReference[],reference:TaskAgentFileReference):TaskAgentFileReference[]{
  if(current.some(row=>row.id===reference.id||row.digest===reference.digest&&row.display_name===reference.display_name&&row.kind===reference.kind&&JSON.stringify(row.scope)===JSON.stringify(reference.scope)))return [...current];
  if(current.length>=16)throw Error("agent_file_reference_limit");
  return [...current,reference];
}

export function AgentFileReferences({references,disabled,onRemove}:{readonly references:readonly TaskAgentFileReference[];readonly disabled:boolean;readonly onRemove:(id:string)=>void}):React.JSX.Element|null{
  const {t}=useI18n();
  if(!references.length)return null;
  return <div className="agent-file-references" role="group" aria-label={t("agent.files.label")}>
    {references.map(reference=><span className="agent-file-reference" key={reference.id} title={reference.display_name}>
      {reference.kind==="directory"?<Folder aria-hidden="true" size={14}/>:<FileText aria-hidden="true" size={14}/>}<span>{reference.display_name}</span>
      <button className="icon-button" type="button" disabled={disabled} aria-label={t("agent.files.remove",{name:reference.display_name})} onClick={()=>onRemove(reference.id)}><X aria-hidden="true" size={14}/></button>
    </span>)}
  </div>;
}
