import {AssetProjectReads} from "./AssetProjectReads.js";
import type {OnePixApi} from "../../../../preload/api.js";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,type CreationAuthorizationV1} from "@onepix/domain";
import type {TaskConfigurationV2,TaskSessionDetailViewV1} from "@onepix/contracts";
import {useEffect,useRef,useState} from "react";
import {TaskCreationControls,type TaskCreationMode} from "./TaskCreationControls.js";

import {conversationCapabilities} from "./creation-defaults.js";
export interface CreationIntentOptions {
 mode:TaskCreationMode;
 capabilities:CreationAuthorizationV1["capabilities"];
 research:boolean;
 readProjectIds?:import("@onepix/domain").ProjectId[];
}
function originalOptions(detail:TaskSessionDetailViewV1):CreationIntentOptions {
 // Recomposition belongs to the next explicit intent; retained capabilities stay unchanged.
 const existingWork=detail.kind==="manual"||detail.kind==="agent"&&detail.creation?.phase==="completed";
 const capabilities=existingWork&&detail.creation_capabilities&&!detail.creation_capabilities.includes("creation.compose")?[...detail.creation_capabilities,"creation.compose" as const]:detail.creation_capabilities;
 return {mode:detail.creation?.current_mode??"plan_review",capabilities:conversationCapabilities(capabilities),research:true,readProjectIds:detail.creation_assets?.read_project_ids??[]};
}
export function useCreationIntentOptions(detail:TaskSessionDetailViewV1) {
 const [value,setValue]=useState(()=>originalOptions(detail));
 const [changed,setChanged]=useState(false);
 const original=JSON.stringify(originalOptions(detail)),owner=useRef(detail.task_session_id);
 useEffect(()=>{
  const taskChanged=owner.current!==detail.task_session_id;owner.current=detail.task_session_id;
  if(taskChanged){setValue(JSON.parse(original) as CreationIntentOptions);setChanged(false);}
  else if(!changed)setValue(current=>({...JSON.parse(original) as CreationIntentOptions,research:current.research}));
 },[detail.task_session_id,original,changed]);
 return {value,changed,update(next:CreationIntentOptions){setValue(next);setChanged(true);},submitted(){setChanged(true);},committed(){setChanged(false);}};
}
export function creationIntentAuthorization(detail:TaskSessionDetailViewV1,value:CreationIntentOptions,configuration:TaskConfigurationV2):CreationAuthorizationV1 {
 return {schema_version:1,execution_policy:{mode:value.mode,...(value.mode==="interactive"&&detail.creation?.automatic_interval?{auto_advance_through:detail.creation.automatic_interval}:{})},capabilities:conversationCapabilities(value.capabilities),assets:{publish_global:true,read_project_ids:value.readProjectIds??[]},
  analysis:detail.creation_analysis??{schema_version:1,modes:["vision","transcription","document","video"],limits:DEFAULT_CREATION_ANALYSIS_LIMITS},
  budget:{max_calls:configuration.max_calls,max_tool_calls:configuration.max_tool_calls,max_no_progress_retries:configuration.max_no_progress_retries,cost_policy:configuration.cost_policy}};
}
export function validCreationIntentOptions(value:CreationIntentOptions):boolean {return value.capabilities.length>0;}
export function CreationIntentSettings({value,disabled,onChange,projectApi,currentProject}:{projectApi?:OnePixApi["project"]|undefined;currentProject?:string|undefined;value:CreationIntentOptions;disabled:boolean;onChange(value:CreationIntentOptions):void}):React.JSX.Element {
 return <><TaskCreationControls mode={value.mode} research={value.research} disabled={disabled}
  onModeChange={mode=>onChange({...value,mode})} onResearchChange={research=>onChange({...value,research})}/><AssetProjectReads api={projectApi} currentProject={currentProject} selected={value.readProjectIds} disabled={disabled} onChange={readProjectIds=>onChange({...value,readProjectIds})}/></>;
}
