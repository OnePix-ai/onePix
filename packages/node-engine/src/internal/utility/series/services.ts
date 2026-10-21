import {createSeriesProductionDefinition,type SeriesProductionServices,type SeriesProductionContextV1} from "@onepix/pipelines";
import {seriesProductionInputSchema,canonicalCreationValue,type SeriesDeliveryV1} from "@onepix/application";
import type {ResourceRef,PipelineCheckpointV1,PipelineReviewV1} from "@onepix/domain";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import type {NativeSeriesPreparationOwner} from "./preparation-owner.js";
import type {NativeSeriesExecutionOwner} from "./execution-owner.js";
import type {NativeSeriesDeliveryOwner} from "./delivery-owner.js";
import type {NativeProductionFiles} from "../short-drama/files.js";
interface Actors {files:NativeProductionFiles;preparation:NativeSeriesPreparationOwner;execution:NativeSeriesExecutionOwner;delivery:NativeSeriesDeliveryOwner;preflight(signal:AbortSignal):Promise<void>;assess(journal:ResourceRef,signal:AbortSignal):Promise<ResourceRef>;}
interface Options {create(taskId:string,lease:ProviderRegistryLease):Actors;afterCheckpoint?(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;}
/** One original kernel lifecycle. All effects are delegated to existing accounted/native owners. */
export function createUtilitySeriesProductionTaskServiceFactory(options:Options){return{create(lease:ProviderRegistryLease){const actors=new Map<string,Actors>();const owner=(context:SeriesProductionContextV1)=>{let value=actors.get(context.task_id);if(!value){value=options.create(context.task_id,lease);actors.set(context.task_id,value);}if(canonicalCreationValue(value.preparation.input)!==canonicalCreationValue(seriesProductionInputSchema.parse(context.input)))throw Error("series_service_original_input");return value;};
 const services:SeriesProductionServices={series:{
 preflight:async(context,signal)=>owner(context).preflight(signal),resolve:(context,signal)=>owner(context).preparation.resolve(signal),prepareScripts:(context,signal)=>owner(context).preparation.prepareScripts(signal),prepareSharedAssets:(context,signal)=>owner(context).preparation.prepareSharedAssets(context.resolved!,signal),materializeEpisodes:(context,signal)=>owner(context).preparation.materializeEpisodes(context.scripts!,context.shared_assets!,signal),sealEpisodeInputs:(context,signal)=>owner(context).preparation.seal(context.episodes!,signal),
 produceEpisodes:async(context,signal)=>{const value=owner(context),run=await value.execution.run(context.sealed!,signal),reference=await value.files.putJson(run.journal,signal);if(run.kind!=="settled")throw Object.assign(Error("Original episode operation is pending; resume its identity"),{code:"TASK_INTERRUPTED",journal:reference});return reference;},
 assess:(context,signal)=>owner(context).assess(context.journal!,signal),
 finalize:async(context,signal):Promise<SeriesDeliveryV1>=>{const value=owner(context),shared=await value.files.readJson(context.shared_assets!,signal) as {packages:Array<{adoption:ResourceRef}>};return value.delivery.finalize({series_id:context.input.series_id,requested_episode_ids:context.input.requested_episode_ids,journal:context.journal!,shared_assets:shared.packages.map(row=>row.adoption)},signal);},verify:async(context,output,signal)=>{await owner(context).delivery.verify(output,signal);},...(options.afterCheckpoint?{afterCheckpoint:options.afterCheckpoint}:{}),
 }};return{definition:createSeriesProductionDefinition(),lease,snapshot:lease.snapshot,services};}};}
