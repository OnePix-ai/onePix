import {z} from "zod";
import {bindSeriesScriptContext,canonicalCreationValue,compileEpisodeContext,createStoryStateSnapshot,seriesProductionInputSchema,type ProductionRouteSelection,type SeriesAudioCue,type SeriesProductionAuthoringInputV1,type SeriesProductionInputV1,type SeriesRetainedRetryInputV1} from "@onepix/application";
import type {OutputSpecV1,StoryStateSnapshotV1} from "@onepix/domain";

/** Ephemeral host authority; never accepted from candidate JSON or Renderer input. */
export interface SeriesAuthoringOwner {
 readonly work:SeriesProductionInputV1["work"];
 readonly fresh:boolean;
 readonly language?:string;
 check():Promise<void>;
 readRetainedInputState?(seriesId:string,episodeId:string):Promise<StoryStateSnapshotV1|undefined>;
 readRetainedRetryInput?():Promise<SeriesProductionInputV1>;
 readIterationAudio?(episodeId:string, output?:OutputSpecV1):Promise<readonly SeriesAudioCue[]|undefined>;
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
function applyRetryModelSelection<T extends ProductionRouteSelection>(retained:T,authored:{route_id?:string|undefined;selection?:ProductionRouteSelection["selection"]|undefined}|undefined):T{
 return authored?.route_id===retained.route_id&&authored.selection?{...retained,selection:authored.selection}:retained;
}
function retainedRetryAuthoring(draft:SeriesRetainedRetryInputV1,retained:SeriesProductionInputV1,work:SeriesProductionInputV1["work"]):SeriesProductionInputV1{
 const {image}=retained.shared_assets;
 return {
  ...retained,
  work,
  ...(draft.script_model?{script_model:draft.script_model}:{}),
  shared_assets:{...retained.shared_assets,...(image?{image:applyRetryModelSelection(image,draft.shared_assets?.image)}:{})},
  episodes:retained.episodes.map(episode=>{
   const proposal=draft.episodes?.find(row=>row.episode_id===episode.episode_id)?.recipe;
   if(!proposal)return episode;
   const {recipe}=episode,{video}=recipe;
   return {...episode,recipe:{
    ...recipe,
    storyboard:applyRetryModelSelection(recipe.storyboard,proposal.storyboard),
    video:{...applyRetryModelSelection(video,proposal.video),
     ...(video.postprocess?{postprocess:applyRetryModelSelection(video.postprocess,proposal.video?.postprocess)}:{}),
     ...(video.silent?{silent:applyRetryModelSelection(video.silent,proposal.video?.silent)}:{}),
     ...(video.fallback?{fallback:applyRetryModelSelection(video.fallback,proposal.video?.fallback)}:{}),
    },
   }};
  }),
 };
}
type SealedContext=SeriesProductionInputV1["scripts"][number]["context"];
type ScriptDraft=SeriesProductionAuthoringInputV1["scripts"][number];
function assertStoryConstraints(row:ScriptDraft,scripts:readonly ScriptDraft[],index:number){
 const {outline}=row.context;
 if(outline.expected_changes.some(target=>outline.forbidden_reveals.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","expected_changes"],"series_context_source_not_allowed");
 if(row.state_source==="predecessor"){
  const predecessor=scripts.find(value=>value.context.outline.episode_id===outline.predecessor_episode_id);
  if(predecessor?.context.outline.expected_changes.some(target=>target.kind==="fact"&&target.value.status==="unknown"&&outline.required_facts.includes(target.fact_id)))seriesAuthoringIssue(["scripts",index,"context","outline","required_facts"],"series_context_required_fact_missing");
 }
}
function bindScriptSlots(context:SealedContext,episode:SeriesProductionInputV1["episodes"][number]|undefined,index:number,options?:{readonly bindSpeakerRoles?:boolean}):SealedContext{
 if(!episode)return context;
 try{return bindSeriesScriptContext(context,episode.recipe,options);}catch(error){
  if(!(error instanceof Error)||error.message!=="series_script_slots_mismatch")throw error;
  seriesAuthoringIssue(["scripts",index,"context","script_slots"],error.message);
 }
}
async function verifyExplicitContext(context:SealedContext,index:number){
 try{await compileEpisodeContext(context);}catch(error){
  if(!(error instanceof Error)||!Object.hasOwn(contextFields,error.message))throw error;
  seriesAuthoringIssue(["scripts",index,"context",...contextFields[error.message]!],error.message);
 }
}
export async function sealSeriesRetryAuthoring(draft:SeriesRetainedRetryInputV1,owner:SeriesAuthoringOwner):Promise<SeriesProductionInputV1>{
 await owner.check();
 if(draft.work&&canonicalCreationValue(owner.work)!==canonicalCreationValue(draft.work))seriesAuthoringIssue(["work"],"series_authoring_work_changed");
 const retained=await owner.readRetainedRetryInput?.();
 if(!retained||retained.work.id!==owner.work.id||retained.work.revision>owner.work.revision)seriesAuthoringIssue(["work"],"series_authoring_retained_root_changed");
 if(retained.recovery)seriesAuthoringIssue(["recovery"],"series_authoring_retained_recovery_not_retryable");
 const input=seriesProductionInputSchema.parse({...retainedRetryAuthoring(draft,retained,owner.work),retain_previous_delivery:true});
 for(const [index,row]of input.scripts.entries()){
  const episode=input.episodes.find(value=>value.episode_id===row.context.outline.episode_id);
  const context=bindScriptSlots(row.context,episode,index);
  assertStoryConstraints(row,input.scripts,index);
  if(row.state_source==="explicit")await verifyExplicitContext(context,index);
 }
 await owner.check();
 return input;
}
export async function sealSeriesAuthoring(input:SeriesProductionAuthoringInputV1,owner:SeriesAuthoringOwner|undefined):Promise<SeriesProductionInputV1>{
 if(!owner)seriesAuthoringIssue(["work"],"series_authoring_owner_required");
 await owner.check();
 if(canonicalCreationValue(owner.work)!==canonicalCreationValue(input.work))seriesAuthoringIssue(["work"],"series_authoring_work_changed");
 const scripts:SeriesProductionInputV1["scripts"]=[];
 const episodes=await Promise.all(input.episodes.map(async(episode,index)=>{
  const inherited=await owner.readIterationAudio?.(episode.episode_id,episode.audio_cues===undefined?episode.recipe.output:undefined);
  for(const [cueIndex,cue] of (episode.audio_cues??[]).entries()){
   if(cue.source?.episode_version&&!inherited?.some(saved=>saved.role===cue.role&&canonicalCreationValue(saved.source)===canonicalCreationValue(cue.source))){
    seriesAuthoringIssue(["episodes",index,"audio_cues",cueIndex,"source"],"series_episode_iteration_audio_source");
   }
  }
  return episode.audio_cues===undefined&&inherited?.length ? {...episode,audio_cues:[...inherited]} : episode;
 }));
 for(const [index,draft]of input.scripts.entries()){
  const episode=input.episodes.find(value=>value.episode_id===draft.context.outline.episode_id);
  const input_state=await sealInputState(draft,owner,index);
  const language=draft.context.language??(draft.retained_screenplay?undefined:owner.language);
  const row={...draft,context:{...draft.context,...(language===undefined?{}:{language}),input_state,outline:{...draft.context.outline,input_state_digest:input_state.digest}}};
  row.context=bindScriptSlots(row.context,episode,index,{bindSpeakerRoles:true});
  scripts.push(row);
  assertStoryConstraints(row,input.scripts,index);
  // A predecessor is compiled later from its actual committed output, never from a prediction.
  if(row.state_source==="explicit")await verifyExplicitContext(row.context,index);
 }
 await owner.check();return seriesProductionInputSchema.parse({...input,episodes,scripts,
  ...(owner.readRetainedInputState?{retain_previous_delivery:true}:{}),
 });
}
