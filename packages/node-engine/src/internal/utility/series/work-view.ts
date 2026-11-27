import {z} from "zod";
import {seriesProductionOutputSchema} from "@onepix/pipelines";
import {assetPackageSchema,assetDefinitionSchema,resourceRefSchema,pipelineEventSchema,onePixErrorCodeSchema,seriesRunJournalSchema,type ArtifactRef,type PipelineEventV1,type ResourceRef,type SeriesRunNodeV1} from "@onepix/domain";
import {seriesProductionInputSchema,seriesDeliverySchema,type CreationStateV2} from "@onepix/application";
import {productionWorkViewSchema,productionContentSchema,seriesWorkViewSchema,type ProductionWorkViewV1} from "@onepix/contracts";
import {FileSeriesRunStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeSeriesHost} from "./host.js";
import type {NativeSeriesEpisodeSupplementResult} from "./episode-supplement-result.js";
import type {NativeSeriesEpisodeAdoption} from "./episode-adoption.js";
import type {NativeProductionWorkView} from "../short-drama/work-view.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
import {NativeProductionFiles,productionDigest} from "../short-drama/files.js";
const progress = z.object({
  kind: z.literal("production-node"),
  shot_id: z.string().min(1).max(128),
  operation: z.enum(["video", "lip-sync"]),
  completed_shots: z.number().int().min(0).max(128).optional(),
}).strict();

export function projectSeriesProgress(events: readonly PipelineEventV1[], shotIds: readonly string[]) {
  for (const event of [...events].reverse()) {
    if (event.type !== "stage.progress" || event.stage !== "produce_assets" || !event.detail) continue;
    let data;
    try { data = progress.parse(JSON.parse(event.detail)); } catch { continue; }
    const index = shotIds.indexOf(data.shot_id);
    if (index < 0 || (data.completed_shots !== undefined && data.completed_shots !== index)) continue;
    return {
      shot_id: data.shot_id, shot_number: index + 1, operation: data.operation,
      ...(data.completed_shots === undefined ? {} : {completed_shots: data.completed_shots, total_shots: shotIds.length}),
    };
  }
}
const empty=()=>({assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed" as const});
/** Bounded summaries and existing preview grants. No read method publishes data or resolves a model. */
export class NativeSeriesWorkView {
 readonly options:{host:NativeSeriesHost;children:NativeProductionWorkView;supplement?:Pick<NativeSeriesEpisodeSupplementResult,"readProjection">;adoption?:Pick<NativeSeriesEpisodeAdoption,"readProjection"|"verifyPreview">};
 constructor(options:NativeSeriesWorkView["options"]){this.options=options;}
 private async publishedShared(admission:CreationAdmissionV2,seriesId:string,reference:ResourceRef,signal:AbortSignal){
  if(reference.task_id!==admission.task_id)return undefined;
  const raw=await this.options.host.json(reference,signal).catch(()=>undefined);
  signal.throwIfAborted();
  const retained=seriesRunJournalSchema.safeParse(raw);
  if(!retained.success)return undefined;
  const {root,project_id,series_id,nodes}=retained.data;
  if(root.task_id!==admission.task_id||root.operation_id!==admission.operation_id||root.identity_digest!==admission.identity_digest||
     root.admission_digest!==productionDigest(admission)||project_id!==admission.project_id||series_id!==seriesId)return undefined;
  return nodes.find(node=>node.id==="shared_assets"&&node.pipeline_id==="asset-preparation");
 }
 private async original(id:string,signal:AbortSignal){const host=this.options.host,entry=host.options.entry(),state=await entry.sessions.get(id);if(!state||state.document.work_kind!=="series")return undefined;const operation=state.operations.findLast(row=>row.capability==="series-production");if(!operation)return undefined;const admission=await entry.admissions.get(operation.id);if(!admission||admission.task_session_id!==id||admission.document.id!==state.document.id||admission.scope!==state.session.scope||admission.project_id!==state.session.project_id||"kind"in admission.request||admission.request.pipeline_id!=="series-production")throw Error("series_view_original_scope");await host.authorize(admission,signal,"retain");if(admission.workspace_output_owner){const owner=await new FileWorkspaceOwnerStore(host.options.root).get(id);if(!owner||owner.revoked||owner.source_read_revoked||owner.original_sha256!==admission.workspace_output_owner.original_sha256)throw Error("series_view_scope_revoked");}return{admission,state,input:seriesProductionInputSchema.parse(admission.request.input)};}
 async read(id:string,signal:AbortSignal):Promise<ProductionWorkViewV1|undefined>{const current=await this.original(id,signal);if(!current)return undefined;const {admission,state,input}=current,host=this.options.host,entry=host.options.entry(),journal=await new FileSeriesRunStore(host.options.root).load(`series_run_${admission.identity_digest.slice(0,40)}`),root=empty() as z.infer<typeof productionContentSchema>,stages=new NativeProductionStageStore({admission,artifacts:host.options.artifacts,originalAdmission:task=>entry.originalAdmission(task)}),shared=await stages.read("series_shared",signal);
  const supplement=await this.options.supplement?.readProjection(admission,signal);
  const adoption=await this.options.adoption?.readProjection(admission,signal);
  if(supplement&&!journal?.nodes.some(node=>node.id===supplement.episode.node_id&&node.task_id===supplement.episode.task_id&&node.episode_id===supplement.episode.episode_id))throw Error("series_view_original_supplement");
  if(shared){const ref=resourceRefSchema.parse(shared),value=z.object({packages:z.array(z.object({package:resourceRefSchema}).passthrough()).max(32)}).passthrough().parse(await host.json(ref,signal)),files=new NativeProductionFiles({...host.options,task_id:admission.task_id,admit:async()=>{throw Error("series_view_readonly");}});for(const row of value.packages){const pkg=assetPackageSchema.parse(await host.json(row.package,signal)),definition=assetDefinitionSchema.parse(await host.json(pkg.definition,signal));if(pkg.task_id!==admission.task_id||!input.shared_assets.plan.assets.some(asset=>asset.definition.asset_id===pkg.asset_id))throw Error("series_view_asset_owner");for(const view of pkg.view_set.views)await files.readArtifact(view.media,signal);root.assets.push({id:pkg.asset_id,name:definition.name,views:pkg.view_set.views.map(view=>({id:view.id,angle:view.angle,artifact:view.media}))});}}
  const requested=new Set([...input.requested_episode_ids,...(adoption?.delivery.requested_episode_ids??[])]);
  const requested_episode_ids=input.manifest.order.filter(episode=>requested.has(episode));
  const episodes:z.infer<typeof seriesWorkViewSchema>["episodes"]=[];for(const episode_id of requested_episode_ids){const item=input.manifest.episodes.find(row=>row.episode_id===episode_id)!,node=journal?.nodes.find(row=>row.episode_id===episode_id);
   const accepted=adoption?.selected.get(episode_id),retained=adoption?.retained.get(episode_id),formal=accepted?.episode??retained?.episode;
   if(!node){const prior=retained?await entry.originalAdmission(retained.original_task_id):undefined;
    if(prior)await host.authority.resolve(prior,signal);
    const childSession=accepted?.proposal.child_task_session_id??prior?.task_session_id;
    episodes.push({episode_id,title:item.title,display_number:item.display_number,
     status:formal?.status??(journal?.nodes.some(row=>row.id==="shared_assets"&&["failed","blocked","cancelled"].includes(row.status))?"blocked":"planned"),
     ...(childSession?{task_session_id:childSession}:{}),
     ...(formal?.output?{task_id:formal.task_id,content:{...empty(),final_video:formal.output.final_video}}:{})});continue;}
   const recipe=input.episodes.find(row=>row.episode_id===episode_id)!.recipe;
   const originalTask=accepted?.proposal.child_original_task_id??node.task_id;
   const sessionId=accepted?.proposal.child_task_session_id??node.task_session_id,taskId=formal?.task_id??node.task_id;
   const child=await entry.originalAdmission(originalTask);let content:ProductionWorkViewV1|undefined,stage:import("@onepix/domain").PipelineStage|undefined,review_stage:import("@onepix/domain").CreationStage|undefined,detail:ReturnType<typeof projectSeriesProgress>;
   if(child){await host.authority.resolve(child,signal);if(child.task_session_id!==sessionId||child.series_parent?.node_id!==node.id)throw Error("series_view_original_child");content=await this.options.children.readAdmission(child,signal);const visibleRun=accepted?.episode.task_id??node.task_id,run=await entry.dependencies.tasks.loadRun(visibleRun),events=(await entry.dependencies.events?.read(visibleRun)??[]).flatMap(row=>row.kind==="pipeline"?[pipelineEventSchema.parse(row.event)]:[]),last=events.findLast(event=>event.type==="stage.started"||event.type==="stage.progress"||event.type==="stage.completed");if(last&&"stage"in last)stage=last.stage;if(run?.review)review_stage=run.review.stage;detail=projectSeriesProgress(events,recipe.shots.map(row=>row.shot_id));}
   if(formal?.output)content={...content??{schema_version:1,...empty()},final_video:formal.output.final_video};
   if(content&&adoption?.pendingAcceptance.has(episode_id)){
    const {final_video:_unaccepted,...creative}=content;
    content=creative;
   }
   episodes.push({episode_id,title:item.title,display_number:item.display_number,status:formal?.status??(supplement?.episode.node_id===node.id?supplement.episode.status:node.status),task_id:taskId,task_session_id:sessionId,...(stage?{stage}:{}),...(review_stage?{review_stage}:{}),...(detail?{progress:detail}:{}),...(content?{content:productionContentSchema.parse((({schema_version:_schema,series:_series,...value})=>value)(content))}:{})});}
  const provider=state.operations.flatMap(row=>row.provider_calls??[]),call_count=new Set([...(state.model_calls??[]).map(row=>row.call_id),...provider.map(row=>row.id)]).size,unknown_reserved_count=provider.filter(row=>["dispatched","unknown"].includes(row.status)).length,known=!state.model_calls?.length&&provider.every(row=>row.actual_cost_microunits!==undefined),cost=known?{kind:"known" as const,microunits:provider.reduce((n,row)=>n+(row.actual_cost_microunits??0),0)}:{kind:"unknown" as const};let delivery_status:z.infer<typeof seriesWorkViewSchema>["delivery_status"]=journal?.cancelled?"cancelled":journal?.active_media_node?"running":"preparing";
  let publishedEpisodes:z.infer<typeof seriesDeliverySchema>["episodes"]|undefined,publishedShared:SeriesRunNodeV1|undefined;
  const ref=state.document.work_kind==="series"?state.document.series.delivery:undefined;
  if(ref?.task_id===admission.task_id){
   const delivery=seriesDeliverySchema.parse(await host.json(ref,signal));
   const event=(await entry.dependencies.events?.read(admission.task_id))?.findLast(row=>row.kind==="pipeline"&&row.event.type==="pipeline.completed");
   if(event?.kind==="pipeline"&&event.event.type==="pipeline.completed"){
    const original=seriesProductionOutputSchema.parse(event.event.output);
    if(delivery.task_id!==admission.task_id||productionDigest(original.delivery_reference)!==productionDigest(ref)||productionDigest(original.delivery)!==productionDigest(delivery))throw Error("series_view_original_delivery");
    delivery_status=delivery.status;publishedEpisodes=delivery.episodes;
    publishedShared=await this.publishedShared(admission,input.series_id,delivery.journal,signal);
   }
  }
  if(supplement){if(delivery_status!=="partial")throw Error("series_view_original_supplement");delivery_status=supplement.delivery_status;}
  if(adoption)delivery_status=adoption.delivery.status;
  const deliveredEpisodes=adoption?.delivery.episodes??supplement?.episodes??publishedEpisodes;
  for(const episode of episodes){
   const delivered=deliveredEpisodes?.find(row=>row.episode_id===episode.episode_id);
   if(!delivered||episode.task_id&&episode.task_id!==delivered.task_id)continue;
   if(!adoption?.pendingAcceptance.has(episode.episode_id))episode.status=delivered.status;
   if(delivered.audio_gaps?.length)episode.audio_gaps=delivered.audio_gaps;
   if(delivered.status==="failed"){
    const code=onePixErrorCodeSchema.safeParse(delivered.reason);
    if(code.success)episode.failure_code=code.data;
   }
  }
  const shared_status=publishedShared?.status??journal?.nodes.find(row=>row.id==="shared_assets")?.status??(input.recovery&&shared?"succeeded":"not-started");
  const sharedCode=onePixErrorCodeSchema.safeParse(publishedShared?.status==="failed"?publishedShared.reason:undefined);
  const active=journal?.nodes.find(row=>row.id===journal.active_media_node)?.episode_id;return productionWorkViewSchema.parse({schema_version:1,...root,series:{series_id:input.series_id,title:input.manifest.title,current:this.current(state,admission),requested_episode_ids,shared_status,...(sharedCode.success?{shared_failure_code:sharedCode.data}:{}),delivery_status,...(active?{active_episode_id:active}:{}),allowance:{call_count,max_calls:state.parent_allowance?.max_calls??admission.budget.max_calls,unknown_reserved_count,cost},episodes}});
 }
 private current(state:CreationStateV2,admission:CreationAdmissionV2){return state.document.revision===admission.document.revision||state.document.work_kind==="series"&&state.document.revision===admission.document.revision+1&&state.document.series.delivery?.task_id===admission.task_id;}
 async verifyPreview(id:string,revision:number,artifact:ArtifactRef,signal:AbortSignal){const current=await this.original(id,signal);if(!current||![current.state.document.revision,current.admission.document.revision].includes(revision))return false;if(await this.options.adoption?.verifyPreview(current.admission,artifact,signal))return true;const view=await this.read(id,signal);if(!view)return false;const match=(ref:ArtifactRef)=>productionDigest(ref)===productionDigest(artifact);if(view.assets.some(asset=>asset.views.some(view=>match(view.artifact))))return true;const adoption=await this.options.adoption?.readProjection(current.admission,signal);for(const episode of view.series!.episodes){if(!episode.task_session_id||!episode.content)continue;const refs=[...episode.content.assets.flatMap(asset=>asset.views.map(view=>view.artifact)),...episode.content.boards.map(row=>row.artifact),...(episode.content.final_video?[episode.content.final_video]:[])];if(refs.some(match)){const state=await this.options.host.options.entry().sessions.get(episode.task_session_id),task=adoption?.selected.get(episode.episode_id)?.proposal.child_original_task_id??episode.task_id;const child=task?await this.options.host.options.entry().originalAdmission(task):undefined;return Boolean(state&&child&&await this.options.children.verifyAdmissionPreview(child,state.document.revision,artifact,signal));}}return false;}
}
