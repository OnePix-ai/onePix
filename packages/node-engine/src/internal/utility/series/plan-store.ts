import {resourceRefSchema,type ResourceRef,type SeriesExecutionPlanV1} from "@onepix/domain";
import {sealSeriesExecutionPlan,canonicalCreationValue,productionValueDigest} from "@onepix/application";
import type {TaskResourceStore} from "@onepix/persistence";
import type {NativeProductionStageStore} from "../short-drama/records.js";
interface Options {task_id:string;resources:TaskResourceStore;stages:NativeProductionStageStore;authorize(signal:AbortSignal):Promise<void>;}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Only native stage attestations admit a prepared graph. An imported JSON resource is insufficient. */
export class NativeSeriesPlanStore {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async readJson(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw);await this.options.authorize(signal);if(reference.task_id!==this.options.task_id)throw Error("series_plan_resource_owner");const result=await this.options.resources.resolve(reference,signal);if(result.mediaType!=="application/json"||result.bytes.length>1_000_000)throw Error("series_plan_resource_bytes");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result.bytes)) as unknown;}
 async retain(raw:unknown,signal:AbortSignal){await this.options.authorize(signal);const value=await sealSeriesExecutionPlan(raw);if(value.root.task_id!==this.options.task_id)throw Error("series_plan_resource_owner");const reference=await this.options.resources.putJson(this.options.task_id,value,signal,()=>this.options.authorize(signal));await this.options.stages.retain(`series_plan_${value.phase}`,{reference,value},signal);return this.readOriginal(reference,signal);}
 async readOriginal(raw:ResourceRef,signal:AbortSignal):Promise<{reference:ResourceRef;value:SeriesExecutionPlanV1}>{const reference=resourceRefSchema.parse(raw),value=await sealSeriesExecutionPlan(await this.readJson(reference,signal)),proof=await this.options.stages.read(`series_plan_${value.phase}`,signal);if(!proof||!same(proof,{reference,value})||reference.digest!==await productionValueDigest(value,true)||value.root.task_id!==this.options.task_id)throw Error("series_plan_native_proof");return{reference,value};}
 async retained(phase:SeriesExecutionPlanV1["phase"],signal:AbortSignal){
  const original=await this.options.stages.read(`series_plan_${phase}`,signal) as {reference?:unknown}|undefined;
  if(!original)return undefined;
  const retained=await this.readOriginal(resourceRefSchema.parse(original.reference),signal);
  if(retained.value.phase!==phase)throw Error("series_plan_native_proof");
  return retained;
 }
 async forNode(id:string,signal:AbortSignal){for(const phase of ["production","preparation"] as const){const retained=await this.retained(phase,signal);if(retained?.value.nodes.some(row=>row.id===id))return retained;}throw Error("series_plan_original_node_missing");}
}
