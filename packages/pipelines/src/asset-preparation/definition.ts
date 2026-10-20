import type {z} from "zod";
import type {JsonObject,PipelineDefinition} from "@onepix/application";
import {assetPreparationContextSchema,assetPreparationPipelineInputSchema,assetPreparationPipelineOutputSchema,type AssetPreparationPipelineInputV1,type AssetPreparationPipelineOutputV1} from "./contracts.js";
import type {AssetPreparationPipelineServices} from "./services.js";
type Context=z.infer<typeof assetPreparationContextSchema>&JsonObject;
type Output=AssetPreparationPipelineOutputV1&JsonObject;
export type AssetPreparationDefinition=PipelineDefinition<AssetPreparationPipelineInputV1,Context,Output,AssetPreparationPipelineServices>;
const context=(value:unknown)=>assetPreparationContextSchema.parse(value) as Context;
export function createAssetPreparationDefinition(options:{provider_snapshot?:import("../standard/contracts.js").StandardProviderSnapshotTrace}={}):AssetPreparationDefinition {
 const retryPolicy={decide:()=>({retry:false as const})};
 return {id:"asset-preparation",version:"1.0.0",inputSchema:assetPreparationPipelineInputSchema,contextSchema:{parse:context},outputSchema:{parse:raw=>assetPreparationPipelineOutputSchema.parse(raw) as Output},
 createContext:async(input,runtime)=>context({schema_version:1,task_id:runtime.taskId,provider_snapshot:options.provider_snapshot??null,input,normalized_sources:null,packages:null,output:null,verified:false}),
 buildResult:async state=>{if(!state.verified)throw Error("asset_preparation_result_not_verified");return assetPreparationPipelineOutputSchema.parse(state.output) as Output;},
 afterCheckpoint:(checkpoint,services,signal)=>services.assets.afterCheckpoint?.(checkpoint,signal)??Promise.resolve(undefined),
 steps:[
 {id:"setup_environment",version:"1.0.0",retryPolicy,execute:async(state,services,signal)=>{signal.throwIfAborted();await services.assets.preflight(state.task_id,state.input,signal);return context(state);}},
 {id:"normalize_sources",version:"1.0.0",retryPolicy,execute:async(state,services,signal)=>{signal.throwIfAborted();const normalized_sources=await services.assets.normalize(state.task_id,state.input,signal);return context({...state,normalized_sources});}},
 {id:"prepare_assets",version:"1.0.0",retryPolicy,execute:async(state,services,signal)=>{signal.throwIfAborted();if(!state.normalized_sources)throw Error("asset_preparation_normalization_missing");const packages=await services.assets.prepare(state.task_id,state.input,state.normalized_sources,signal);return context({...state,packages});}},
 {id:"finalize",version:"1.0.0",retryPolicy,execute:async(state,services,signal)=>{signal.throwIfAborted();if(!state.packages)throw Error("asset_preparation_packages_missing");const output=assetPreparationPipelineOutputSchema.parse(await services.assets.deliver(state.task_id,state.input,state.packages,signal));await services.assets.verify(state.task_id,state.input,state.packages,output,signal);signal.throwIfAborted();return context({...state,output,verified:true});}},
 ]};
}
