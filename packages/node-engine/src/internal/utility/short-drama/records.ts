import {createHash} from "node:crypto";
import {z} from "zod";
import {artifactRecordSchema} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {productionDigest} from "./files.js";
const keySchema=z.string().regex(/^(?:reuse|call_reuse_[a-f0-9]{64}|series_shared|series_environment|series_script_bundle_[a-f0-9]{64}|series_plan_preparation|series_plan_production|series_scripts_[a-f0-9]{64}|series_inputs|series_delivery|composition-inputs|environment|screenplay|assets|dialogue|storyboards|snapshot-inputs|snapshot|videos|composition|final|local-delivery-recovery|publication_[a-f0-9]{64}|asset_sources_[a-f0-9]{64}|authored_audio_[a-f0-9]{64}|speech_[a-f0-9]{64}|board_[a-f0-9]{64}|plan_inputs_[a-f0-9]{64}|plan_snapshot_[a-f0-9]{64}|episode_supplement_[a-f0-9]{64})$/u),hash=z.string().regex(/^[a-f0-9]{64}$/u);
const envelope=z.object({schema_version:z.literal(1),kind:z.literal("production-stage"),key:keySchema,task_id:z.string(),operation_id:z.string(),admission_digest:hash,input_digest:hash,payload:z.json()}).strict();
interface Options {artifacts:ArtifactStore;admission:CreationAdmissionV2;originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;}
/** Immutable producer facts in the existing task artifact store; no scheduling, current selection or budget authority. */
export class NativeProductionStageStore {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private async original(signal:AbortSignal){signal.throwIfAborted();const admission=this.options.admission,original=await this.options.originalAdmission(admission.task_id);if(!original||productionDigest(original)!==productionDigest(admission)||admission.identity_digest!==productionDigest(creationAdmissionIdentity(admission))||admission.input_digest!==productionDigest(admission.request))throw Error("production_stage_original_owner");return admission;}
 private path(key:string){return `production/stages/${keySchema.parse(key)}.json`;}
 async read(key:string,signal:AbortSignal){
  const path=this.path(key),admission=await this.original(signal),rows=(await this.options.artifacts.list(admission.task_id)).filter(row=>row.path===path);if(!rows.length)return undefined;if(rows.length!==1)throw Error("production_stage_ambiguous");const row=artifactRecordSchema.parse(rows[0]);if(row.task_id!==admission.task_id||row.kind!=="production-stage"||row.size>1_000_000)throw Error("production_stage_record");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(row):await this.options.artifacts.get(admission.task_id,path);if(!bytes||bytes.length!==row.size||createHash("sha256").update(bytes).digest("hex")!==row.sha256)throw Error("production_stage_digest");const value=envelope.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
  if(value.key!==key||value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.admission_digest!==admission.identity_digest||value.input_digest!==admission.input_digest)throw Error("production_stage_original_owner");signal.throwIfAborted();return value.payload;
 }
 /** Reads current immutable evidence without recursively joining a task mutation queue. */
 async readSnapshot(key:string,signal:AbortSignal){
  const admission=await this.original(signal),read=this.options.artifacts.readSnapshot;if(!read)return this.read(key,signal);const value=await read.call(this.options.artifacts,admission.task_id,this.path(key));if(!value)return undefined;
  const artifacts:ArtifactStore={list:async()=>[value.record],get:async()=>value.bytes,getVerified:async()=>value.bytes,put:async()=>{throw Error("production_stage_readonly");}};
  return new NativeProductionStageStore({...this.options,artifacts}).read(key,signal);
 }
 async retain(key:string,payload:unknown,signal:AbortSignal){
  const path=this.path(key),admission=await this.original(signal),value=envelope.parse({schema_version:1,kind:"production-stage",key,task_id:admission.task_id,operation_id:admission.operation_id,admission_digest:admission.identity_digest,input_digest:admission.input_digest,payload}),prior=await this.read(key,signal);if(prior!==undefined){if(productionDigest(prior)!==productionDigest(value.payload))throw Error("production_stage_conflict");return;}
  const bytes=new TextEncoder().encode(canonicalCreationValue(value));if(bytes.length>1_000_000)throw Error("production_stage_limit");await this.options.artifacts.put({task_id:admission.task_id,path,kind:"production-stage",bytes,admit:async()=>{await this.original(signal);}});
 }
}
