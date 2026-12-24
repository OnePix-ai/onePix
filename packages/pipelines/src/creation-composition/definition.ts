import type { JsonObject,PipelineDefinition } from "@onepix/application";
import { creationCompositionContextSchema,creationCompositionInputSchema,creationCompositionOutputSchema,type CreationCompositionPipelineInput,type CreationCompositionPipelineOutput,type CreationCompositionPipelinePort } from "./contracts.js";
import type { z } from "zod";
export * from "./contracts.js";
type Context=z.infer<typeof creationCompositionContextSchema>&JsonObject;
type Output=CreationCompositionPipelineOutput&JsonObject;
export interface CreationCompositionPipelineServices { readonly composition:CreationCompositionPipelinePort; }
const context=(value:unknown)=>creationCompositionContextSchema.parse(value) as Context;

export function compositionCompletionOutput(output: CreationCompositionPipelineOutput): Output {
  return { ...output, evidence: { receipt_digest: output.receipt_ref.digest } };
}

export function createCreationCompositionDefinition():PipelineDefinition<CreationCompositionPipelineInput,Context,Output,CreationCompositionPipelineServices>{
 const retryPolicy={decide:()=>({retry:false as const})};
 return{id:"creation.compose",version:"1.0.0",inputSchema:creationCompositionInputSchema,contextSchema:{parse:context},outputSchema:{parse:v=>creationCompositionOutputSchema.parse(v) as Output},
 createContext:async(input,runtime)=>context({schema_version:1,task_id:runtime.taskId,input,admitted:false,receipt_ref:null,output:null}),
 // Full frame evidence remains in the finalized checkpoint and verified publication.
 buildResult:async value=>compositionCompletionOutput(creationCompositionOutputSchema.parse(value.output)),
 steps:[
 {id:"setup_environment",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{await services.composition.admit({task_id:value.task_id,input:value.input},signal);return context({...value,admitted:true});}},
 {id:"post_production",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{
  if(!value.admitted)throw Error("Composition original admission is missing");
  const result=await services.composition.reconcile({task_id:value.task_id,input:value.input},signal);
  if(result.status==="pending")throw{code:"TASK_INTERRUPTED",message:`Composition pending: ${result.stage}:${result.reason}`,retryable:true};
  if(result.receipt_ref.task_id!==value.task_id)throw Error("Composition publication belongs to another task");
  return context({...value,receipt_ref:result.receipt_ref});
 }},
 {id:"finalize",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{
  if(!value.receipt_ref)throw Error("Composition original receipt is missing");
  const output=creationCompositionOutputSchema.parse(await services.composition.finalize({task_id:value.task_id,input:value.input,receipt_ref:value.receipt_ref},signal));
  if(output.task_id!==value.task_id||JSON.stringify(output.receipt_ref)!==JSON.stringify(value.receipt_ref))throw Error("Composition finalized receipt differs");
  return context({...value,output});
 }},
 ]};
}
export { createFrameCutDefinition, frameCutOutputSchema, type FrameCutOutput } from "./frame-cuts.js";
