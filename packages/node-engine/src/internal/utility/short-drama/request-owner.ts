import {createHash} from "node:crypto";
import {z} from "zod";
import {artifactRecordSchema,taskIdSchema} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore,type CreationStateV2} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import type {TaskProviderAccounting} from "../task-resource-usage.js";
import type {CreationProductionRequestAuthority} from "../task-session/creation-provider-accounting.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const nodeSchema=z.object({kind:z.enum(["asset-view","dialogue","storyboard","shot-video","lip-sync"]),node_id:z.string().min(1).max(128),input_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const recordSchema=z.object({schema_version:z.literal(1),kind:z.literal("production-request"),task_id:taskIdSchema,operation_id:z.string(),admission_digest:z.string().regex(/^[a-f0-9]{64}$/u),input_digest:z.string().regex(/^[a-f0-9]{64}$/u),node:nodeSchema,capability:z.string().min(1).max(32),snapshot_digest:z.string().regex(/^[a-f0-9]{64}$/u),request:z.record(z.string(),z.json())}).strict();
type Call=Parameters<TaskProviderAccounting["run"]>[0];
type Node=z.infer<typeof nodeSchema>;
interface Options {artifacts:ArtifactStore;originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;}
/** Only native producers can retain these artifact transactions. Workspace JSON is never request authority. */
export class NativeProductionRequestOwner implements CreationProductionRequestAuthority {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private path(call:Call){const request=z.object({task_id:taskIdSchema,correlation_id:z.string().min(1).max(256)}).parse(call.request);return {task_id:request.task_id,path:`production/requests/${digest({capability:call.capability,correlation_id:request.correlation_id})}.json`};}
 private async assertOriginal(admission:CreationAdmissionV2){
  if("kind"in admission.request||!["short-drama","asset-preparation"].includes(admission.request.pipeline_id)||admission.identity_digest!==digest(creationAdmissionIdentity(admission))||admission.input_digest!==digest(admission.request))throw Error("production_request_owner");
  const original=await this.options.originalAdmission(admission.task_id);if(!original||canonicalCreationValue(original)!==canonicalCreationValue(admission))throw Error("production_request_original_changed");
 }
 private async read(call:Call,signal:AbortSignal){
  signal.throwIfAborted();const {task_id,path}=this.path(call),records=(await this.options.artifacts.list(task_id)).filter(row=>row.path===path);if(!records.length)return undefined;
  if(records.length!==1)throw Error("production_request_ambiguous");const record=artifactRecordSchema.parse(records[0]);
  if(record.task_id!==task_id||record.kind!=="production-request"||record.size>1_000_000)throw Error("production_request_record");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(task_id,path);
  if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)throw Error("production_request_digest");
  signal.throwIfAborted();return recordSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
 }
 async retain(admission:CreationAdmissionV2,node:Node,call:Call,signal:AbortSignal){
  signal.throwIfAborted();await this.assertOriginal(admission);const target=this.path(call);if(target.task_id!==admission.task_id)throw Error("production_request_owner");
  const value=recordSchema.parse({schema_version:1,kind:"production-request",task_id:admission.task_id,operation_id:admission.operation_id,admission_digest:admission.identity_digest,input_digest:admission.input_digest,node,capability:call.capability,snapshot_digest:digest(call.snapshot),request:call.request});
  if(admission.provider_snapshot?.digest!==value.snapshot_digest)throw Error("production_request_snapshot");
  const prior=await this.read(call,signal);if(prior){if(canonicalCreationValue(prior)!==canonicalCreationValue(value))throw Error("production_request_conflict");return;}
  const bytes=new TextEncoder().encode(canonicalCreationValue(value));if(bytes.byteLength>1_000_000)throw Error("production_request_capacity");
  await this.options.artifacts.put({...target,kind:"production-request",bytes,admit:async()=>{signal.throwIfAborted();await this.assertOriginal(admission);}});
 }
 async verifyRequest(admission:CreationAdmissionV2,state:CreationStateV2,call:Call,signal:AbortSignal){
  signal.throwIfAborted();await this.assertOriginal(admission);if(state.document.id!==admission.document.id)throw Error("production_request_owner");const value=await this.read(call,signal);if(!value)throw Error("production_request_missing");
  if(value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.admission_digest!==admission.identity_digest||value.input_digest!==admission.input_digest||value.capability!==call.capability||value.snapshot_digest!==digest(call.snapshot)||canonicalCreationValue(value.request)!==canonicalCreationValue(call.request))throw Error("production_request_mismatch");
 }
 /** Recovery reads the same independently retained original request; it cannot invent a new submission. */
 async originalRequest(admission:CreationAdmissionV2,call:Call,signal:AbortSignal){await this.assertOriginal(admission);const value=await this.read(call,signal);if(!value||this.path(call).task_id!==admission.task_id||value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.input_digest!==admission.input_digest||value.capability!==call.capability||value.admission_digest!==admission.identity_digest||value.snapshot_digest!==digest(call.snapshot))throw Error("production_request_missing");return value.request;}
}
