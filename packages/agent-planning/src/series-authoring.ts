import {z} from "zod";
import {bindSeriesScriptContext,canonicalCreationValue,compileEpisodeContext,createStoryStateSnapshot,seriesProductionInputSchema,type ProductionRouteSelection,type SeriesProductionAuthoringInputV1,type SeriesProductionInputV1} from "@onepix/application";
import type {StoryStateSnapshotV1} from "@onepix/domain";

/** Ephemeral host authority; never accepted from candidate JSON or Renderer input. */
export interface SeriesAuthoringOwner {
 readonly work:SeriesProductionInputV1["work"];
 readonly fresh:boolean;
 check():Promise<void>;
 readRetainedInputState?(seriesId:string,episodeId:string):Promise<StoryStateSnapshotV1|undefined>;
 readRetainedRetryInput?():Promise<SeriesProductionInputV1>;
}
const contextFields:Readonly<Record<string,readonly string[]>>={
 series_context_state_checkpoint:["input_state","digest"],
 series_context_required_fact_missing:["outline","required_facts"],
 series_context_entity_missing:["entity_ids"],
 series_context_rule_missing:["rule_ids"],
 series_context_source_not_allowed:["selected_source_span_ids"],
 series_context_duplicate_selection:[],
 series_context_required_bytes:["max_input_bytes"],
};
export function seriesAuthoringIssue(path:(string|number)[],message:string):never{
 throw new z.ZodError([{code:"custom",path,message}]);
}
async function sealInputState(row:SeriesProductionAuthoringInputV1["scripts"][number],owner:SeriesAuthoringOwner,index:number):Promise<StoryStateSnapshotV1>{
 const {input_state:state,outline}=row.context,location=["scripts",index,"context","input_state"];
 if(row.state_source==="predecessor"){
  // Runtime replaces this unused input with the actual predecessor commit before compiling the context.
  return createStoryStateSnapshot(state?.content??{schema_version:1,series_id:outline.series_id,story_time:{anchor:"predecessor",offset_minutes:0},facts:[],knowledge:[],audience:[],entity_states:[]});
 }
 if(owner.readRetainedInputState){
  const retained=await owner.readRetainedInputState(outline.series_id,outline.episode_id);
  if(!retained||canonicalCreationValue(await createStoryStateSnapshot(retained.content))!==canonicalCreationValue(retained)||
     (state&&(canonicalCreationValue(await createStoryStateSnapshot(state.content))!==canonicalCreationValue(retained)||state.digest!==undefined&&state.digest!==retained.digest))||
     (outline.input_state_digest!==undefined&&outline.input_state_digest!==retained.digest)){
   seriesAuthoringIssue(location,"series_context_state_checkpoint");
  }
  return retained;
 }
 if(!state)seriesAuthoringIssue(location,"series_context_state_checkpoint");
 if(owner.fresh&&!row.retained_screenplay)return createStoryStateSnapshot(state.content);
 if(!state.digest||outline.input_state_digest!==state.digest)seriesAuthoringIssue([...location,"digest"],"series_context_state_checkpoint");
 return {...state,digest:state.digest};
}
function applyRetryModelSelection<T extends ProductionRouteSelection>(retained:T,authored:ProductionRouteSelection|undefined):T{
 return authored?.route_id===retained.route_id?{...retained,selection:authored.selection}:retained;
}
function retainedRetryAuthoring(draft:SeriesProductionAuthoringInputV1,retained:SeriesProductionInputV1):SeriesProductionAuthoringInputV1{
 if(retained.recovery)seriesAuthoringIssue(["recovery"],"series_authoring_retained_recovery_not_retryable");
 const {image}=retained.shared_assets;
 return {
  ...retained,
  work:draft.work,
  ...(draft.script_model?{script_model:draft.script_model}:{}),
  shared_assets:{...retained.shared_assets,...(image?{image:applyRetryModelSelection(image,draft.shared_assets.image)}:{})},
  episodes:retained.episodes.map(episode=>{
   const proposal=draft.episodes.find(row=>row.episode_id===episode.episode_id)?.recipe;
   if(!proposal)return episode;
   const {recipe}=episode,{video}=recipe;
   return {...episode,recipe:{
    ...recipe,
    storyboard:applyRetryModelSelection(recipe.storyboard,proposal.storyboard),
    video:{...applyRetryModelSelection(video,proposal.video),
     ...(video.postprocess?{postprocess:applyRetryModelSelection(video.postprocess,proposal.video.postprocess)}:{}),
     ...(video.silent?{silent:applyRetryModelSelection(video.silent,proposal.video.silent)}:{}),
     ...(video.fallback?{fallback:applyRetryModelSelection(video.fallback,proposal.video.fallback)}:{}),
    },
   }};
  }),
 };
}
export async function sealSeriesAuthoring(draft:SeriesProductionAuthoringInputV1,owner:SeriesAuthoringOwner|undefined):Promise<SeriesProductionInputV1>{
 if(!owner)seriesAuthoringIssue(["work"],"series_authoring_owner_required");
 await owner.check();
 if(canonicalCreationValue(owner.work)!==canonicalCreationValue(draft.work))seriesAuthoringIssue(["work"],"series_authoring_work_changed");
 const input=owner.readRetainedRetryInput?retainedRetryAuthoring(draft,await owner.readRetainedRetryInput()):draft;
 const scripts:SeriesProductionInputV1["scripts"]=[];
 for(const [index,draft]of input.scripts.entries()){
  const episode=input.episodes.find(value=>value.episode_id===draft.context.outline.episode_id);
  const input_state=await sealInputState(draft,owner,index);
  const row={...draft,context:{...draft.context,input_state,outline:{...draft.context.outline,input_state_digest:input_state.digest}}};
  try{if(episode)row.context=bindSeriesScriptContext(row.context,episode.recipe);}catch(error){
   if(!(error instanceof Error)||error.message!=="series_script_slots_mismatch")throw error;
   seriesAuthoringIssue(["scripts",index,"context","script_slots"],error.message);
  }
  scripts.push(row);
  if(row.context.outline.expected_changes.some(target=>row.context.outline.forbidden_reveals.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","expected_changes"],"series_context_source_not_allowed");
  // A predecessor is compiled later from its actual committed output, never from a prediction.
  if(row.state_source==="predecessor"){
   const predecessor=input.scripts.find(value=>value.context.outline.episode_id===row.context.outline.predecessor_episode_id);
   if(predecessor?.context.outline.expected_changes.some(target=>target.kind==="fact"&&target.value.status==="unknown"&&row.context.outline.required_facts.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","required_facts"],"series_context_required_fact_missing");
   continue;
  }
  try{await compileEpisodeContext(row.context);}catch(error){
   if(!(error instanceof Error)||!Object.hasOwn(contextFields,error.message))throw error;
   seriesAuthoringIssue(["scripts",index,"context",...contextFields[error.message]!],error.message);
  }
 }
 await owner.check();return seriesProductionInputSchema.parse({...input,scripts});
}
