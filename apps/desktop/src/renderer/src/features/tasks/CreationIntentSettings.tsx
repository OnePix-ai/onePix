import {DEFAULT_CREATION_ANALYSIS_LIMITS,type AssetVersionRefV1,type CreationAuthorizationV1} from "@onepix/domain";
import type {TaskConfigurationV2,TaskSessionDetailViewV1} from "@onepix/contracts";
import {useEffect,useRef,useState} from "react";


import {conversationCapabilities} from "./creation-defaults.js";
export interface CreationIntentOptions {
 mode:CreationAuthorizationV1["execution_policy"]["mode"];
 capabilities:CreationAuthorizationV1["capabilities"];
 materials:AssetVersionRefV1[];
}
function originalOptions(detail:TaskSessionDetailViewV1):CreationIntentOptions {
 // Recomposition belongs to the next explicit intent; retained capabilities stay unchanged.
 const existingWork=detail.kind==="manual"||detail.kind==="agent"&&detail.creation?.phase==="completed";
 const capabilities=existingWork&&detail.creation_capabilities&&!detail.creation_capabilities.includes("creation.compose")?[...detail.creation_capabilities,"creation.compose" as const]:detail.creation_capabilities;
 return {mode:detail.creation?.current_mode??"plan_review",capabilities:conversationCapabilities(capabilities),materials:detail.creation_assets?.references??[]};
}
export function useCreationIntentOptions(detail:TaskSessionDetailViewV1) {
 const [value,setValue]=useState(()=>originalOptions(detail));
 const [changed,setChanged]=useState(false);
 const original=JSON.stringify(originalOptions(detail)),owner=useRef(detail.task_session_id);
 useEffect(()=>{
  const taskChanged=owner.current!==detail.task_session_id;owner.current=detail.task_session_id;
  if(taskChanged){setValue(JSON.parse(original) as CreationIntentOptions);setChanged(false);}
  else if(!changed)setValue(JSON.parse(original) as CreationIntentOptions);
 },[detail.task_session_id,original,changed]);
 return {value,changed,update(next:CreationIntentOptions){setValue(next);setChanged(true);},submitted(){setChanged(true);},committed(){setChanged(false);}};
}
export function creationIntentAuthorization(detail:TaskSessionDetailViewV1,value:CreationIntentOptions,configuration:TaskConfigurationV2,selection:CreationIntentOptions["mode"]|"agent"):CreationAuthorizationV1 {
 const mode=selection==="agent"?value.mode:selection;
 return {schema_version:1,execution_policy:{mode,...(selection==="agent"&&mode==="interactive"&&detail.creation?.automatic_interval?{auto_advance_through:detail.creation.automatic_interval}:{})},capabilities:conversationCapabilities(value.capabilities),assets:{publish_global:true,read_project_ids:[],references:value.materials},
  analysis:detail.creation_analysis??{schema_version:1,modes:["vision","transcription","document","video"],limits:DEFAULT_CREATION_ANALYSIS_LIMITS},
  budget:{max_calls:configuration.max_calls,max_tool_calls:configuration.max_tool_calls,max_no_progress_retries:configuration.max_no_progress_retries}};
}
export function validCreationIntentOptions(value:CreationIntentOptions):boolean {return value.capabilities.length>0;}
