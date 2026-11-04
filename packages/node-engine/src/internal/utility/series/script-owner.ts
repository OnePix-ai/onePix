import {z} from "zod";
import {seriesScriptModelResultSchema,type SeriesScriptModelInputV1} from "@onepix/agent-contracts";
import {screenplaySchema,resourceRefSchema} from "@onepix/domain";
import {compileEpisodeContext,verifyEpisodeContext,applyStoryState,productionValueDigest,canonicalCreationValue,type EpisodeContextInputV1,type SeriesProductionInputV1} from "@onepix/application";
import {seriesScriptInputSchema as inputSchema,seriesPreparedScriptsSchema as preparedSchema,type SeriesScriptInputV1,type SeriesPreparedScriptsV1,type SeriesScriptPort} from "@onepix/application";
export type {SeriesScriptInputV1,SeriesPreparedScriptsV1,SeriesScriptPort} from "@onepix/application";
/** Shared pure request identity for preparation and wording cold reads. Slots are authoring constraints, never canonical dialogue. */
export function buildSeriesScriptRequest(input:SeriesProductionInputV1,providerSnapshotDigest:string):SeriesScriptInputV1{
 return inputSchema.parse({schema_version:1,series_id:input.series_id,provider_snapshot_digest:providerSnapshotDigest,episodes:input.scripts.map(row=>{
  const episode=input.episodes.find(value=>value.episode_id===row.context.outline.episode_id);if(!episode)return row;
  const role_ids=episode.recipe.characters.map(value=>value.role_id),ids=episode.recipe.shots.flatMap(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id)),slots=row.context.script_slots;
  if(new Set(ids).size!==ids.length||slots&&(slots.role_ids.length!==role_ids.length||slots.role_ids.some(role=>!role_ids.includes(role))||slots.utterances.length!==ids.length||slots.utterances.some((slot,index)=>slot.utterance_id!==ids[index]||slot.role_id!==undefined&&!role_ids.includes(slot.role_id))))throw Error("series_script_slots_mismatch");
  return{...row,context:{...row.context,script_slots:slots??{role_ids,utterances:ids.map(utterance_id=>({utterance_id}))}}};
 })});
}
const modelResultSchema=seriesScriptModelResultSchema;
interface Options {
 authorize(input:SeriesScriptInputV1,signal:AbortSignal):Promise<void>;
 /** Assembly supplies the original accounted model owner. This port receives only this compiled body. */
 model:{prepare(input:SeriesScriptModelInputV1,signal:AbortSignal):Promise<unknown>};
 retained:{read(key:string,signal:AbortSignal):Promise<unknown|undefined>;save(value:SeriesPreparedScriptsV1,signal:AbortSignal):Promise<void>};
 scripts?:{read(reference:z.infer<typeof resourceRefSchema>,signal:AbortSignal):Promise<unknown>};
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Seals every selected script/state before media dispatch; never forwards a root transcript. */
export class NativeSeriesScriptOwner implements SeriesScriptPort {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async prepare(raw:SeriesScriptInputV1,signal:AbortSignal):Promise<SeriesPreparedScriptsV1>{
  const input=inputSchema.parse(raw),input_digest=await productionValueDigest(input),ids=input.episodes.map(row=>row.context.outline.episode_id);if(new Set(ids).size!==ids.length||input.episodes.some(row=>row.context.bible.series_id!==input.series_id))throw Error("series_script_scope");await this.options.authorize(input,signal);const previous=await this.options.retained.read(input_digest,signal),cached=previous===undefined?undefined:preparedSchema.parse(previous);if(cached){const {digest,...body}=cached;if(cached.input_digest!==input_digest||cached.series_id!==input.series_id||cached.episodes.length!==ids.length||digest!==await productionValueDigest(body))throw Error("series_script_retained_changed");}
  const episodes:SeriesPreparedScriptsV1["episodes"]=[];
  for(const [index,row]of input.episodes.entries()){
   signal.throwIfAborted();await this.options.authorize(input,signal);let context:EpisodeContextInputV1=row.context;if(row.state_source==="predecessor"){const predecessor=episodes.find(value=>value.episode_id===row.context.outline.predecessor_episode_id);if(!predecessor)throw Error("series_script_predecessor_missing");context={...row.context,input_state:predecessor.commit.output_state,outline:{...row.context.outline,input_state_digest:predecessor.commit.output_state.digest}};}
   const pack=await compileEpisodeContext(context);await verifyEpisodeContext(pack);let result:z.infer<typeof modelResultSchema>;
   if(cached){const original=cached.episodes[index]!;if(original.episode_id!==ids[index]||!same(original.context,pack))throw Error("series_script_retained_changed");result={screenplay:original.screenplay,requires:original.commit.requires,changes:original.commit.changes};}
   else if(row.retained_screenplay){if(!this.options.scripts)throw Error("series_script_original_reader_required");const original=await this.options.scripts.read(row.retained_screenplay,signal);result={screenplay:screenplaySchema.parse(original),requires:row.requires,changes:row.changes};}
   else result=modelResultSchema.parse(await this.options.model.prepare({schema_version:1,max_input_bytes:pack.max_input_bytes,series_id:input.series_id,episode_id:pack.episode_id,body:pack.body,body_digest:pack.body_digest,provider_snapshot_digest:input.provider_snapshot_digest,input_digest},signal));
   if(cached&&row.retained_screenplay){if(!this.options.scripts)throw Error("series_script_original_reader_required");const original=screenplaySchema.parse(await this.options.scripts.read(row.retained_screenplay,signal));if(!same(original,result.screenplay)||!same(row.requires,result.requires)||!same(row.changes,result.changes))throw Error("series_script_retained_changed");}
   if(context.script_slots){const slots=context.script_slots,roles=result.screenplay.roles.map(row=>row.role_id),lines=result.screenplay.scenes.flatMap(scene=>scene.utterances);if(roles.length!==slots.role_ids.length||roles.some(role=>!slots.role_ids.includes(role))||lines.length!==slots.utterances.length||lines.some((line,index)=>{const slot=slots.utterances[index];return!slot||slot.utterance_id!==line.utterance_id||slot.role_id!==undefined&&slot.role_id!==line.role_id;}))throw Error("series_script_slots_mismatch");}
   if(!row.retained_screenplay&&result.screenplay.source_map)throw Error("series_script_source_map_requires_owned_seal");
   if(result.changes.some(change=>change.kind==="audience"&&change.after&&context.outline.forbidden_reveals.includes(change.fact_id))||result.requires.some(requirement=>requirement.kind==="knowledge"&&context.outline.forbidden_reveals.includes(requirement.fact_id)&&requirement.value.status==="known"))throw Error("series_script_forbidden_reveal");
   const commit=await applyStoryState({schema_version:1,episode_id:pack.episode_id,input_state:context.input_state,screenplay:result.screenplay,changes:result.changes,requires:result.requires});for(const target of context.outline.expected_changes??[]){const content=commit.output_state.content,actual=target.kind==="fact"?content.facts.find(row=>row.fact_id===target.fact_id)?.value:target.kind==="knowledge"?content.knowledge.find(row=>row.entity_id===target.entity_id&&row.fact_id===target.fact_id)?.value??{status:"unknown"}:content.audience.find(row=>row.fact_id===target.fact_id)?.revealed??false;if(!same(actual,target.kind==="audience"?target.revealed:target.value))throw Error("series_script_expected_state");}const entry={episode_id:pack.episode_id,context:pack,screenplay:result.screenplay,commit};if(cached&&!same(entry,cached.episodes[index]))throw Error("series_script_retained_changed");episodes.push(entry);
  }
  const body={schema_version:1 as const,series_id:input.series_id,input_digest,episodes},output=preparedSchema.parse({...body,digest:await productionValueDigest(body)});await this.options.authorize(input,signal);signal.throwIfAborted();if(!cached)await this.options.retained.save(output,signal);return output;
 }
}
