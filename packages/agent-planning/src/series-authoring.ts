import {z} from "zod";
import {bindSeriesScriptContext,canonicalCreationValue,compileEpisodeContext,createStoryStateSnapshot,type SeriesProductionInputV1} from "@onepix/application";

/** Ephemeral host authority; never accepted from candidate JSON or Renderer input. */
export interface SeriesAuthoringOwner {
 readonly work:SeriesProductionInputV1["work"];
 readonly fresh:boolean;
 check():Promise<void>;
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
export async function sealSeriesAuthoring(input:SeriesProductionInputV1,owner:SeriesAuthoringOwner|undefined):Promise<SeriesProductionInputV1>{
 if(!owner)seriesAuthoringIssue(["work"],"series_authoring_owner_required");
 await owner.check();
 if(canonicalCreationValue(owner.work)!==canonicalCreationValue(input.work))seriesAuthoringIssue(["work"],"series_authoring_work_changed");
 const result=structuredClone(input);
 for(const [index,row]of result.scripts.entries()){
  const episode=result.episodes.find(value=>value.episode_id===row.context.outline.episode_id);
  try{if(episode)row.context=bindSeriesScriptContext(row.context,episode.recipe);}catch(error){
   if(!(error instanceof Error)||error.message!=="series_script_slots_mismatch")throw error;
   seriesAuthoringIssue(["scripts",index,"context","script_slots"],error.message);
  }
  if(row.context.outline.expected_changes.some(target=>row.context.outline.forbidden_reveals.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","expected_changes"],"series_context_source_not_allowed");
  // A predecessor is compiled later from its actual committed output, never from a prediction.
  if(row.state_source==="predecessor"){
   const predecessor=result.scripts.find(value=>value.context.outline.episode_id===row.context.outline.predecessor_episode_id);
   if(predecessor?.context.outline.expected_changes.some(target=>target.kind==="fact"&&target.value.status==="unknown"&&row.context.outline.required_facts.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","required_facts"],"series_context_required_fact_missing");
   continue;
  }
  if(owner.fresh&&!row.retained_screenplay){
   row.context.input_state=await createStoryStateSnapshot(row.context.input_state.content);
   row.context.outline.input_state_digest=row.context.input_state.digest;
  }
  try{await compileEpisodeContext(row.context);}catch(error){
   if(!(error instanceof Error)||!Object.hasOwn(contextFields,error.message))throw error;
   seriesAuthoringIssue(["scripts",index,"context",...contextFields[error.message]!],error.message);
  }
 }
 await owner.check();return result;
}
