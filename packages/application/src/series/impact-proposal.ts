import {z} from "zod";
import {productionIdSchema as id,screenplaySchema,storyStateContentSchema,storyStateSnapshotSchema,productionVoiceSchema,type ScreenplayV1,type StoryStateSnapshotV1} from "@onepix/domain";
import {seriesConsumptionSchema,deriveSeriesImpact} from "./impact-service.js";
import {createStoryStateSnapshot} from "./story-state.js";
import {productionValueDigest} from "../creation/production-references.js";
import {canonicalCreationValue} from "../creation/canonical-value.js";
export const seriesImpactChangeSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("caption"),episode_id:id,shot_id:id,text:z.string().max(4096)}).strict(),
 z.object({kind:z.literal("utterance"),episode_id:id,utterance_id:id,text:z.string().min(1).max(4096)}).strict(),
 z.object({kind:z.literal("voice"),episode_id:id,role_id:id,voice:productionVoiceSchema}).strict(),
 z.object({kind:z.literal("story-state"),episode_id:id,content:storyStateContentSchema}).strict(),
 z.object({kind:z.literal("title"),episode_id:id,title:z.string().min(1).max(256)}).strict(),
]);
export const seriesImpactChangesSchema=z.array(seriesImpactChangeSchema).min(1).max(32);
export type SeriesImpactChangesV1=z.input<typeof seriesImpactChangesSchema>;
export interface SeriesImpactBaselineV1 {consumption:z.infer<typeof seriesConsumptionSchema>;scripts:Record<string,ScreenplayV1>;states:Record<string,StoryStateSnapshotV1>;captions:Record<string,Record<string,string>>;}
const inputSchema=z.object({baseline:z.object({consumption:seriesConsumptionSchema,scripts:z.record(id,screenplaySchema),states:z.record(id,storyStateSnapshotSchema),captions:z.record(id,z.record(id,z.string().max(4096)))}).strict(),changes:seriesImpactChangesSchema,repair_remaining:z.object({local:z.number().int().min(0).max(2),paid_rounds:z.number().int().min(0).max(1),media_nodes:z.number().int().min(0).max(3)}).strict().default({local:0,paid_rounds:0,media_nodes:0})}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Forecast only. Proposed graph/state digests are never published resources, commits or media authority. */
export async function forecastSeriesImpact(raw:{baseline:SeriesImpactBaselineV1;changes:SeriesImpactChangesV1;repair_remaining?:{local:number;paid_rounds:number;media_nodes:number}}){
 const {baseline,changes,repair_remaining}=inputSchema.parse(raw),before=baseline.consumption,after=structuredClone(before),seen=new Set<string>();
 for(const change of changes){const row=after.episodes.find(row=>row.episode_id===change.episode_id);if(!row)throw Error("series_proposal_episode");const key=`${change.episode_id}:${change.kind}:${"shot_id"in change?change.shot_id:"utterance_id"in change?change.utterance_id:"role_id"in change?change.role_id:""}`;if(seen.has(key))throw Error("series_proposal_duplicate");seen.add(key);
  if(change.kind==="title"){after.manifest.episodes.find(row=>row.episode_id===change.episode_id)!.title=change.title;continue;}
  if(change.kind==="caption"){if(baseline.captions[change.episode_id]?.[change.shot_id]===change.text)continue;const matches=row.production.dependencies.filter(dep=>dep.source_kind==="caption"&&dep.source_id===`caption_${change.shot_id}`);if(!matches.length)throw Error("series_proposal_caption");for(const dep of matches)dep.digest=await productionValueDigest({proposed_caption:change.text,original:dep.digest});}
  else if(change.kind==="utterance"){const line=baseline.scripts[change.episode_id]?.scenes.flatMap(row=>row.utterances).find(row=>row.utterance_id===change.utterance_id);if(!line)throw Error("series_proposal_utterance");if(line.text===change.text)continue;if(line.locked)throw Error("series_proposal_locked_utterance");const matches=row.production.dependencies.filter(dep=>dep.source_kind==="utterance"&&dep.source_id===line.utterance_id);if(!matches.length)throw Error("series_proposal_unconsumed_utterance");for(const dep of matches)dep.digest=await productionValueDigest({...line,text:change.text});const script=structuredClone(baseline.scripts[change.episode_id]!);script.revision++;script.scenes.flatMap(row=>row.utterances).find(row=>row.utterance_id===line.utterance_id)!.text=change.text;row.input.screenplay={id:script.id,revision:script.revision,digest:await productionValueDigest(script)};row.input.state_commit_digest=await productionValueDigest({kind:"proposed-wording-commit",original:row.input.state_commit_digest,screenplay:row.input.screenplay});}
  else if(change.kind==="voice"){const role=row.production.characters.find(role=>role.role_id===change.role_id);if(!role?.voice)throw Error("series_proposal_voice");if(same(role.voice,change.voice))continue;role.voice=change.voice;for(const dep of row.production.dependencies.filter(dep=>dep.source_kind==="voice"&&dep.source_id===change.role_id))dep.digest=await productionValueDigest(change.voice);}
  else{const original=baseline.states[change.episode_id];if(!original||change.content.series_id!==before.manifest.series_id||!same(await createStoryStateSnapshot(original.content),original))throw Error("series_proposal_state");for(const fact of original.content.facts.filter(row=>row.locked)){const next=change.content.facts.find(row=>row.fact_id===fact.fact_id);if(!next?.locked||!same(next.value,fact.value))throw Error("series_proposal_locked_state");}const proposed=await createStoryStateSnapshot(change.content);if(proposed.digest===original.digest)continue;row.input.output_state_digest=proposed.digest;row.input.state_commit_digest=await productionValueDigest({kind:"proposed-state-commit",original:row.input.state_commit_digest,output_state:proposed.digest});}
  const {digest:_digest,...body}=row.input;row.input.digest=await productionValueDigest(body);
 }
 return deriveSeriesImpact({schema_version:1,before,after,repair_remaining});
}
