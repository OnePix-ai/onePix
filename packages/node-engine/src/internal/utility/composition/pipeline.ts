import { createCreationCompositionDefinition,isCreationCompositionPipeline,type CreationCompositionPipelinePort } from "@onepix/pipelines/creation-composition";
import type { UtilityLocalPipelineTask } from "../runtime.js";
import type { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";
/** Mandatory real host port; registration stays local even when assembly is temporarily unavailable. */
export function createCreationCompositionLocalFactory(options:{port:()=>CreationCompositionPipelinePort|undefined;initializer:DesktopCreationTaskInitializer}){
 const owned=()=>{const port=options.port();if(!port)throw Error("Creation composition host assembly is unavailable");return port;};
 const composition:CreationCompositionPipelinePort={admit:(request,signal)=>owned().admit(request,signal),reconcile:(request,signal)=>owned().reconcile(request,signal),finalize:(request,signal)=>owned().finalize(request,signal)};
 const task:UtilityLocalPipelineTask={definition:createCreationCompositionDefinition(),services:{composition},recover:(run,request,signal)=>options.initializer.recover(run,request,signal,composition)};
 return{create:(id:string,version:string)=>isCreationCompositionPipeline(id,version)?task:undefined};
}
