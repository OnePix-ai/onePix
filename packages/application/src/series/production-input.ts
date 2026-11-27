import {z} from "zod";
import {creationAudioTrackSchema,creationDeliveryOutput,deliveryFpsSchema,episodeOutlineSchema,productionHumanRecordLocatorSchema,seriesManifestSchema,seriesBibleSchema,productionIdSchema,productionRevisionRefSchema,episodeInputSnapshotSchema,storyStateSnapshotSchema,taskIdSchema,resourceRefSchema,seriesAudioCueLimit,seriesAudioCueRoleSchema} from "@onepix/domain";
import {assetPreparationPipelineInputSchema,productionRouteSelectionSchema,shortDramaPipelineInputSchema} from "../creation/production-input.js";
import {capabilitySelectionSchema} from "../capability.js";
import {seriesScriptInputSchema} from "./script-contracts.js";
import {validateProductionAuthoring} from "../creation/production-authoring-validation.js";
import {compositionClockFits} from "../creation/composition-capacity.js";
const {work:_work,screenplay:_script,asset_preparation:_assets,dialogue_recovery:_dialogueRecovery,retained_export:_retainedExport,...recipe}=shortDramaPipelineInputSchema.shape;
const script=seriesScriptInputSchema.shape.episodes.element;
const audioClip=creationAudioTrackSchema.shape.clips.element.shape;
const audioTrackPrefix="series_audio_";
const episodeVersionSchema=z.strictObject({task_id:taskIdSchema,work:productionRevisionRefSchema});
const audioCueSchema=z.strictObject({
 id:productionIdSchema.max(128-audioTrackPrefix.length),
 role:seriesAudioCueRoleSchema,
 description:z.string().min(1).max(512).refine(value=>value.trim().length>0),
 start_frame:audioClip.start_frame,
 duration_frames:audioClip.duration_frames,
 source_in_frame:audioClip.source_in_frame.optional(),
 gain:audioClip.gain.positive().optional(),
 fade_in_frames:audioClip.fade_in_frames,
 fade_out_frames:audioClip.fade_out_frames,
 source:z.strictObject({...audioClip.artifact.shape,episode_version:episodeVersionSchema.optional()}).optional().describe("Exact logical audio artifact from the series work or the pinned episode version. Use the saved episode_version only on an inherited source."),
});
export type SeriesAudioCue=z.infer<typeof audioCueSchema>;
export function seriesAudioCueTrackId(cueId: string): string { return `${audioTrackPrefix}${cueId}`; }
const seriesEpisodeProductionSchema=z.strictObject({
 episode_id:seriesManifestSchema.shape.series_id,
 recipe:z.object(recipe).strict(),
 entity_bindings:episodeInputSnapshotSchema.shape.entity_bindings,
 delivery_fps:deliveryFpsSchema.optional().describe("Final episode playback rate. The recipe output clock and all authored frame indices stay unchanged."),
 audio_cues:z.array(audioCueSchema).max(seriesAudioCueLimit).optional().describe("Requested background music and sound effects on this episode's frame clock, including cues still waiting for an audio source."),
});
const seriesProductionStructureSchema=z.object({schema_version:z.literal(1),work:productionRevisionRefSchema,series_id:seriesManifestSchema.shape.series_id,dependencies:z.array(z.object({from:seriesManifestSchema.shape.series_id,to:seriesManifestSchema.shape.series_id,kind:z.enum(["story","media","quality"])}).strict()).max(132).optional(),script_model:capabilitySelectionSchema.optional(),single_episode_acceptance:productionHumanRecordLocatorSchema.optional(),manifest:seriesManifestSchema,bible:seriesBibleSchema,requested_episode_ids:z.array(seriesManifestSchema.shape.series_id).min(1).max(12),max_input_bytes:z.number().int().min(1024).max(65536).default(32768),repair_limits:z.object({local:z.literal(2),paid_rounds:z.union([z.literal(0),z.literal(1)]),media_nodes:z.literal(3)}).strict(),scripts:z.array(script).min(1).max(12),shared_assets:assetPreparationPipelineInputSchema.omit({work:true}),episodes:z.array(seriesEpisodeProductionSchema).min(1).max(12)}).strict().extend({
 recovery:z.object({schema_version:z.literal(1),original_task_id:taskIdSchema,approval:resourceRefSchema}).strict().optional(),
 retain_previous_delivery:z.literal(true).optional(),
});
const draftOutline=z.strictObject({...episodeOutlineSchema.shape,input_state_digest:episodeOutlineSchema.shape.input_state_digest.optional()}).refine(outline=>episodeOutlineSchema.safeParse({...outline,input_state_digest:outline.input_state_digest??"0".repeat(64)}).success,"series_outline_conflict");
const draftScript=script.extend({context:script.shape.context.extend({outline:draftOutline,input_state:storyStateSnapshotSchema.partial({digest:true}).optional()})});
const seriesProductionAuthoringStructureSchema=seriesProductionStructureSchema.omit({retain_previous_delivery:true}).extend({scripts:z.array(draftScript).min(1).max(12)});
function validateAudioCues(episode:z.output<typeof seriesEpisodeProductionSchema>,index:number,context:z.RefinementCtx){
 const ids=new Set<string>();
 for(const [cueIndex,cue] of (episode.audio_cues??[]).entries()){
  const fail=(field:keyof SeriesAudioCue,message:string)=>context.addIssue({code:"custom",path:["episodes",index,"audio_cues",cueIndex,field],message});
  if(ids.has(cue.id))fail("id","series_audio_cue_duplicate");
  ids.add(cue.id);
  if(cue.start_frame+cue.duration_frames>episode.recipe.output.duration_frames)fail("duration_frames","series_audio_cue_outside_episode");
  if(!Number.isSafeInteger((cue.source_in_frame??0)+cue.duration_frames))fail("source_in_frame","series_audio_cue_source_range");
  if((cue.fade_in_frames??0)+(cue.fade_out_frames??0)>cue.duration_frames)fail("fade_out_frames","series_audio_cue_fade_range");
 }
}
function deliveryClockFits(episode:z.output<typeof seriesEpisodeProductionSchema>):boolean{
 try{
  const minimumFrames=episode.recipe.shots.reduce((frames,shot)=>frames+(shot.duration_frames??1),0);
  const output=creationDeliveryOutput({brief:{output:{...episode.recipe.output,duration_frames:minimumFrames}},delivery_fps:episode.delivery_fps});
  return compositionClockFits(output.duration_frames,output.fps);
 }catch(error){
  if(error instanceof z.ZodError)return false;
  throw error;
 }
}
function validateSeriesProduction(v:z.output<typeof seriesProductionAuthoringStructureSchema>,c:z.RefinementCtx){
 const unique=(ids:string[])=>new Set(ids).size===ids.length,requested=v.requested_episode_ids,scriptIds=v.scripts.map(row=>row.context.outline.episode_id),episodeIds=v.episodes.map(row=>row.episode_id),fail=(message:string)=>c.addIssue({code:"custom",message});
 for(const [index,episode] of v.episodes.entries()){
  validateProductionAuthoring(episode.recipe,v.shared_assets.plan.assets,v.shared_assets.plan.publish,(message,path)=>c.addIssue({code:"custom",message,path:path[0]==="asset_preparation"?["shared_assets",...path.slice(1)]:["episodes",index,"recipe",...path]}));
  validateAudioCues(episode,index,c);
  if(episode.delivery_fps&&!deliveryClockFits(episode))c.addIssue({code:"custom",path:["episodes",index,"delivery_fps"],message:"series_episode_delivery_clock_capacity"});
 }
 if(v.manifest.series_id!==v.series_id||v.bible.series_id!==v.series_id||!unique(requested)||!unique(scriptIds)||!unique(episodeIds)||requested.some(id=>!v.manifest.order.includes(id)||!scriptIds.includes(id)||!episodeIds.includes(id))||episodeIds.some(id=>!requested.includes(id))||v.scripts.some(row=>row.context.bible.series_id!==v.series_id||JSON.stringify(row.context.bible)!==JSON.stringify(v.bible)||row.context.max_input_bytes!==v.max_input_bytes))fail("series_input_scope");
 const edges=v.dependencies??[];if(new Set(edges.map(row=>JSON.stringify(row))).size!==edges.length||edges.some(row=>!requested.includes(row.from)||!requested.includes(row.to)||requested.indexOf(row.from)>=requested.indexOf(row.to)))fail("series_input_dependency_scope");
 const needed=new Set(requested);for(let pass=0;pass<v.scripts.length;pass++)for(const script of v.scripts)if(needed.has(script.context.outline.episode_id)&&script.state_source==="predecessor"&&script.context.outline.predecessor_episode_id)needed.add(script.context.outline.predecessor_episode_id);if(scriptIds.some(id=>!needed.has(id)))fail("series_input_unused_script");
 if(v.scripts.some(row=>!row.retained_screenplay)&&!v.script_model)fail("series_script_model_selection_required");
 if(!v.shared_assets.plan.publish||v.shared_assets.plan.assets.some(row=>row.definition.scope.kind==="project"?row.definition.scope.project_id!==v.manifest.project_id:!row.sources.length||row.nodes.some(node=>node.kind!=="adopt")||row.sources.some(source=>source.origin.kind!=="asset-version"||source.origin.version.scope.kind!=="global"||source.subject.kind!=="single"||source.subject.authority!=="verified-source")))fail("series_shared_project_publication_required");
 for(const row of v.scripts)if(row.state_source==="predecessor"&&(!row.context.outline.predecessor_episode_id||scriptIds.indexOf(row.context.outline.predecessor_episode_id)>=scriptIds.indexOf(row.context.outline.episode_id)||!scriptIds.includes(row.context.outline.predecessor_episode_id)))fail("series_input_predecessor");
}
/** Model drafts can leave host-owned checkpoints for admission to bind. */
export const seriesProductionAuthoringInputSchema=seriesProductionAuthoringStructureSchema.superRefine(validateSeriesProduction);
export type SeriesProductionAuthoringInputV1=z.infer<typeof seriesProductionAuthoringInputSchema>;

/** Optional model proposals for an authenticated retry of an already admitted recipe. */
const modelRoute=productionRouteSelectionSchema.optional();
export const seriesRetainedRetryInputSchema=z.object({
 schema_version:z.literal(1),
 work:productionRevisionRefSchema.optional(),
 script_model:capabilitySelectionSchema.optional(),
 shared_assets:z.object({image:modelRoute}).optional(),
 episodes:z.array(z.object({
  episode_id:seriesManifestSchema.shape.series_id,
  recipe:z.object({
   storyboard:modelRoute,
   video:z.object({
    ...productionRouteSelectionSchema.partial().shape,
    postprocess:modelRoute,silent:modelRoute,fallback:modelRoute,
   }).optional(),
  }),
 })).max(12).optional(),
});
export type SeriesRetainedRetryInputV1=z.infer<typeof seriesRetainedRetryInputSchema>;
/** Native preparation consumes strictly sealed authoring. */
export const seriesProductionInputSchema=seriesProductionStructureSchema.superRefine(validateSeriesProduction);
export type SeriesProductionInputV1=z.infer<typeof seriesProductionInputSchema>;
