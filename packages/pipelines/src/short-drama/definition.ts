import type {JsonObject,PipelineDefinition} from "@onepix/application";
import {shortDramaContextSchema,shortDramaPipelineInputSchema,shortDramaPipelineOutputSchema,shortDramaPreparedSchema,shortDramaProducedSchema,type ShortDramaContextV2,type ShortDramaPipelineInputV2,type ShortDramaPipelineOutputV1} from "./contracts.js";
import type {ShortDramaPipelineServices} from "./services.js";
type Context=ShortDramaContextV2&JsonObject;
type Output=ShortDramaPipelineOutputV1&JsonObject;
export type ShortDramaDefinition=PipelineDefinition<ShortDramaPipelineInputV2,Context,Output,ShortDramaPipelineServices>;
const parse=(value:unknown)=>shortDramaContextSchema.parse(value) as Context;
function retainedExport(services:ShortDramaPipelineServices){
 const recovery=services.drama.retainedExport;
 if(!recovery)throw Error("drama_retained_export_authority_required");
 return recovery;
}
export function createShortDramaDefinition(options:{provider_snapshot?:import("zod").z.infer<typeof import("../standard/contracts.js").standardProviderSnapshotTraceSchema>}={}):ShortDramaDefinition{
 const retryPolicy={decide:()=>({retry:false as const})};
 const retained=(id:import("@onepix/domain").PipelineStage,field:"screenplay"|"assets"|"dialogue"|"storyboards"|"composition",method:"resolveScreenplay"|"prepareAssets"|"synthesizeDialogue"|"planStoryboards"|"postProduction",requires:readonly (keyof ShortDramaContextV2)[])=>({id,version:"1.0.0" as const,retryPolicy,execute:async(state:Context,services:ShortDramaPipelineServices,signal:AbortSignal,runtime:import("@onepix/application").PipelineStepRuntime)=>{
  signal.throwIfAborted();
  if(state.input.retained_export)return method==="postProduction"?parse({...state,composition:await retainedExport(services).produce(state,signal)}):state;
  if(requires.some(key=>state[key]===null))throw Error(`drama_stage_dependency_missing:${id}`);
  return parse({...state,[field]:await services.drama[method](state,signal,runtime)});
 }});
 return{id:"short-drama",version:"1.0.0",inputSchema:shortDramaPipelineInputSchema,contextSchema:{parse},outputSchema:{parse:value=>shortDramaPipelineOutputSchema.parse(value) as Output},createContext:async(input,runtime)=>parse({schema_version:2,task_id:runtime.taskId,input,provider_snapshot:options.provider_snapshot??null,production_preparation:null,production_plan:null,production_work:null,inventory:[],screenplay:null,assets:null,dialogue:null,storyboards:null,snapshot:null,videos:null,composition:null,output:null,verified:false}),buildResult:async state=>{if(!state.verified)throw Error("drama_delivery_not_verified");return shortDramaPipelineOutputSchema.parse(state.output) as Output;},afterCheckpoint:(checkpoint,services,signal)=>shortDramaPipelineInputSchema.parse(checkpoint.context.input).retained_export?Promise.resolve(undefined):services.drama.afterCheckpoint?.(checkpoint,signal)??Promise.resolve(undefined),steps:[
 {id:"setup_environment",version:"1.0.0",retryPolicy,execute:async(state,services,signal,runtime)=>{
  signal.throwIfAborted();
  if(state.input.retained_export){await retainedExport(services).preflight(state,signal);return state;}
  return parse({...state,...await services.drama.preflight(state,signal,runtime)});
 }},
 retained("resolve_screenplay","screenplay","resolveScreenplay",[]),retained("prepare_assets","assets","prepareAssets",["screenplay"]),retained("synthesize_dialogue","dialogue","synthesizeDialogue",["screenplay","assets"]),retained("plan_storyboards","storyboards","planStoryboards",["screenplay","assets","dialogue"]),{id:"prepare_production",version:"1.0.0",retryPolicy,execute:async(state,services,signal,runtime)=>{signal.throwIfAborted();if(state.input.retained_export)return state;if(!state.storyboards)throw Error("drama_stage_dependency_missing:prepare_production");return parse({...state,...shortDramaPreparedSchema.parse(await services.drama.prepareProduction(state,signal,runtime))});}},
 {id:"produce_assets",version:"1.0.0",retryPolicy,execute:async(state,services,signal,runtime)=>{signal.throwIfAborted();if(state.input.retained_export)return state;if(!state.snapshot||!state.production_preparation)throw Error("drama_stage_dependency_missing:produce_assets");return parse({...state,...shortDramaProducedSchema.parse(await services.drama.produceAssets(state,signal,runtime))});}},retained("post_production","composition","postProduction",["snapshot","videos"]),
 {id:"finalize",version:"1.0.0",retryPolicy,execute:async(state,services,signal,runtime)=>{
  signal.throwIfAborted();
  if(!state.composition)throw Error("drama_composition_missing");
  if(state.input.retained_export){
   const output=shortDramaPipelineOutputSchema.parse(await retainedExport(services).finalize(state,signal));
   signal.throwIfAborted();return parse({...state,snapshot:output.snapshot,production_work:output.work,output,inventory:output.inventory,verified:true});
  }
  if(!state.snapshot)throw Error("drama_composition_missing");
  const output=shortDramaPipelineOutputSchema.parse(await services.drama.finalize(state,signal,runtime));
  await services.drama.verify(state,output,signal,runtime);
  signal.throwIfAborted();return parse({...state,output,inventory:output.inventory,verified:true});
 }},
 ]};
}
