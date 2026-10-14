import {z} from "zod";
import {canonicalCreationValue,creationAssetAnalysisInputSchema,creationMaterializationProofSchema,creationAssetAnalysisOutputSchema,creationAssetAnalysisEvidenceSchema,type CreationAssetAnalysisInput,type CreationAssetAnalysisOutput,type CreationAssetAnalysisPort,type JsonObject,type PipelineDefinition} from "@onepix/application";
import {taskIdSchema,sha256Schema} from "@onepix/domain";
const schema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,input:creationAssetAnalysisInputSchema,input_digest:sha256Schema,source:creationMaterializationProofSchema.nullable(),output:creationAssetAnalysisOutputSchema.nullable(),verified:z.boolean()}).strict().superRefine((value,ctx)=>{
 if(value.source&&(value.source.target.task_id!==value.task_id||canonicalCreationValue(value.source.source)!==canonicalCreationValue(value.input.source)))ctx.addIssue({code:"custom",message:"analysis_source_task_mismatch"});
 if(value.output&&(!value.source||value.output.task_id!==value.task_id||value.output.input_digest!==value.input_digest)||value.verified&&!value.output)ctx.addIssue({code:"custom",message:"analysis_output_identity_mismatch"});
});
type Context=z.infer<typeof schema>&JsonObject;
type Output=CreationAssetAnalysisOutput&JsonObject;
export interface AssetAnalysisPipelineServices {readonly analysis:CreationAssetAnalysisPort;}
export type AssetAnalysisDefinition=PipelineDefinition<CreationAssetAnalysisInput,Context,Output,AssetAnalysisPipelineServices>;
const context=(value:unknown)=>schema.parse(value) as Context;
const hash=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(value))))).map(byte=>byte.toString(16).padStart(2,"0")).join("");
export function createAssetAnalysisDefinition():AssetAnalysisDefinition{
 const retryPolicy={decide:()=>({retry:false as const})};
 return {id:"asset.analysis",version:"1.0.0",inputSchema:creationAssetAnalysisInputSchema,contextSchema:{parse:context},outputSchema:{parse:value=>creationAssetAnalysisOutputSchema.parse(value) as Output},
 createContext:async(input,runtime)=>context({schema_version:1,task_id:runtime.taskId,input,input_digest:await hash(input),source:null,output:null,verified:false}),
 buildResult:async value=>{if(!value.verified)throw Error("analysis_result_not_verified");return creationAssetAnalysisOutputSchema.parse(value.output) as Output;},
 steps:[
 {id:"setup_environment",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{signal.throwIfAborted();const source=await services.analysis.materialize(value.task_id,value.input,signal);return context({...value,source});}},
 {id:"analyze_assets",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{signal.throwIfAborted();if(!value.source)throw Error("analysis_materialization_missing");const output=await services.analysis.analyze(value.task_id,value.input,value.source,signal);return context({...value,output});}},
 {id:"finalize",version:"1.0.0",retryPolicy,execute:async(value,services,signal)=>{signal.throwIfAborted();if(!value.output||!value.source)throw Error("analysis_result_missing");const proof=creationAssetAnalysisEvidenceSchema.parse(await services.analysis.verify(value.task_id,value.input,value.output,signal));if(proof.task_id!==value.task_id||proof.input_digest!==value.input_digest||canonicalCreationValue(proof.source)!==canonicalCreationValue(value.source))throw Error("analysis_result_evidence_changed");return context({...value,verified:true});}},
 ]};
}
