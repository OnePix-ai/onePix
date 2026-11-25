import {NativeProductionStageStore} from "./records.js";
import {resourceRefSchema} from "@onepix/domain";
import {imageGenerationRequestSchema,videoGenerationRequestSchema,type ImageGenerationRequest,type VideoGenerationRequest} from "@onepix/model-ports";
import {createHash} from "node:crypto";
import {z} from "zod";
import {artifactRecordSchema,taskIdSchema} from "@onepix/domain";
import {assetPreparationCapabilityId,canonicalCreationValue,shortDramaPipelineInputSchema,type ArtifactStore,type CreationStateV2} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import type {TaskProviderAccounting} from "../task-resource-usage.js";
import type {CreationProductionRequestAuthority} from "../task-session/creation-provider-accounting.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const nodeSchema=z.object({kind:z.enum(["asset-view","dialogue","storyboard","shot-video","lip-sync"]),node_id:z.string().min(1).max(128),input_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const recordSchema=z.object({schema_version:z.literal(1),kind:z.literal("production-request"),task_id:taskIdSchema,operation_id:z.string(),admission_digest:z.string().regex(/^[a-f0-9]{64}$/u),input_digest:z.string().regex(/^[a-f0-9]{64}$/u),node:nodeSchema,capability:z.string().min(1).max(32),snapshot_digest:z.string().regex(/^[a-f0-9]{64}$/u),request:z.record(z.string(),z.json()),image_edit_prompt_format:z.enum(["lf-multipart","full-prompt-multipart"]).optional()}).strict();
type Call=Parameters<TaskProviderAccounting["run"]>[0];
type AccountedCall=NonNullable<CreationStateV2["operations"][number]["provider_calls"]>[number];
type Node=z.infer<typeof nodeSchema>;
interface Options {artifacts:ArtifactStore;originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;}
/** Only native producers can retain these artifact transactions. Workspace JSON is never request authority. */
export class NativeProductionRequestOwner implements CreationProductionRequestAuthority {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private path(call:Pick<Call,"request"|"capability">){const request=z.object({task_id:taskIdSchema,correlation_id:z.string().min(1).max(256)}).parse(call.request);return {task_id:request.task_id,path:`production/requests/${digest({capability:call.capability,correlation_id:request.correlation_id})}.json`};}
 private async assertOriginal(admission:CreationAdmissionV2){
  if("kind"in admission.request||!["short-drama","asset-preparation"].includes(admission.request.pipeline_id)||admission.identity_digest!==digest(creationAdmissionIdentity(admission))||admission.input_digest!==digest(admission.request))throw Error("production_request_owner");
  const original=await this.options.originalAdmission(admission.task_id);if(!original||canonicalCreationValue(original)!==canonicalCreationValue(admission))throw Error("production_request_original_changed");
 }
 private async read(call:Pick<Call,"request"|"capability">,signal:AbortSignal){
  signal.throwIfAborted();const {task_id,path}=this.path(call),records=(await this.options.artifacts.list(task_id)).filter(row=>row.path===path);if(!records.length)return undefined;
  if(records.length!==1)throw Error("production_request_ambiguous");
  return (await this.readRecord(task_id,records[0],signal)).value;
 }
 private async readRecord(task_id:string,raw:unknown,signal:AbortSignal){
  signal.throwIfAborted();const record=artifactRecordSchema.parse(raw);
  if(record.task_id!==task_id||record.kind!=="production-request"||record.size>1_000_000)throw Error("production_request_record");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(task_id,record.path);
  if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)throw Error("production_request_digest");
  signal.throwIfAborted();const value=recordSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
  return {record,value};
 }
 async retain(admission:CreationAdmissionV2,node:Node,call:Call,signal:AbortSignal){
  signal.throwIfAborted();await this.assertOriginal(admission);const target=this.path(call);if(target.task_id!==admission.task_id)throw Error("production_request_owner");
  const image=call.capability==="image"?imageGenerationRequestSchema.safeParse(call.request):undefined;
  const openAiImageEdit=image?.success&&image.data.selection.provider_id==="openai-image"&&image.data.inputs.length>0;
  const value=recordSchema.parse({schema_version:1,kind:"production-request",task_id:admission.task_id,operation_id:admission.operation_id,admission_digest:admission.identity_digest,input_digest:admission.input_digest,node,capability:call.capability,snapshot_digest:digest(call.snapshot),request:call.request,
   ...(openAiImageEdit?{image_edit_prompt_format:"full-prompt-multipart"}:{})});
  if(admission.provider_snapshot?.digest!==value.snapshot_digest)throw Error("production_request_snapshot");
  const prior=await this.read(call,signal);
  if(prior){
   // Retain the original transport evidence on an exact checkpoint replay.
   const expected={...value};
   if(prior.image_edit_prompt_format===undefined)delete expected.image_edit_prompt_format;
   else if(openAiImageEdit&&prior.image_edit_prompt_format==="lf-multipart")expected.image_edit_prompt_format=prior.image_edit_prompt_format;
   if(canonicalCreationValue(prior)!==canonicalCreationValue(expected))throw Error("production_request_conflict");
   return;
  }
  const bytes=new TextEncoder().encode(canonicalCreationValue(value));if(bytes.byteLength>1_000_000)throw Error("production_request_capacity");
  await this.options.artifacts.put({...target,kind:"production-request",bytes,admit:async()=>{signal.throwIfAborted();await this.assertOriginal(admission);}});
 }
 async verifyRequest(admission:CreationAdmissionV2,state:CreationStateV2,call:Call,signal:AbortSignal){
  signal.throwIfAborted();await this.assertOriginal(admission);if(state.document.id!==admission.document.id)throw Error("production_request_owner");const value=await this.read(call,signal);if(!value)throw Error("production_request_missing");
  if(value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.admission_digest!==admission.identity_digest||value.input_digest!==admission.input_digest||value.capability!==call.capability||value.snapshot_digest!==digest(call.snapshot)||canonicalCreationValue(value.request)!==canonicalCreationValue(call.request))throw Error("production_request_mismatch");
 }
 /** A reused publication remains visibly distinct from an actual SDK dispatch. */
 async execution(admission:CreationAdmissionV2,request:unknown,signal:AbortSignal){const value=await new NativeProductionStageStore({...this.options,admission}).read(`call_reuse_${digest(request)}`,signal);if(value===undefined)return{kind:"generated" as const};const reference=resourceRefSchema.parse(value);if(reference.task_id!==admission.task_id)throw Error("production_reuse_proof_owner");return{kind:"reused" as const,proof:reference};}
 /** Read a node only from the immutable original request retained by a native producer. */
 async node(admission:CreationAdmissionV2,call:Pick<Call,"request"|"capability">,signal:AbortSignal){await this.assertOriginal(admission);const value=await this.read(call,signal);if(!value||value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.admission_digest!==admission.identity_digest||value.input_digest!==admission.input_digest||value.snapshot_digest!==admission.provider_snapshot?.digest||value.capability!==call.capability||digest(value.request)!==digest(call.request))throw Error("production_request_missing");return value.node;}
 async lookupNode(admission:CreationAdmissionV2,nodeId:string,capability:string,signal:AbortSignal){
  signal.throwIfAborted();await this.assertOriginal(admission);
  const records=(await this.options.artifacts.list(admission.task_id)).filter(row=>row.path.startsWith("production/requests/"));
  if(records.length>512)throw Error("production_request_capacity");
  let found:z.infer<typeof recordSchema>|undefined;
  for(const row of records){
   signal.throwIfAborted();
   if(row.kind!=="production-request"||row.size>1_000_000)throw Error("production_request_record");
   const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(row):await this.options.artifacts.get(admission.task_id,row.path);
   if(!bytes||bytes.length!==row.size||createHash("sha256").update(bytes).digest("hex")!==row.sha256)throw Error("production_request_digest");
   const value=recordSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
   if(value.node.node_id!==nodeId||value.capability!==capability)continue;
   await this.node(admission,value,signal);
   if(this.path(value).path!==row.path)throw Error("production_request_record");
   if(found)throw Error("production_request_original_node");
   found=value;
  }
  signal.throwIfAborted();return found;
 }
 async findNode(admission:CreationAdmissionV2,nodeId:string,capability:string,signal:AbortSignal){
  const found=await this.lookupNode(admission,nodeId,capability,signal);
  if(!found)throw Error("production_request_original_node");return found;
 }
 /** Recover the exact original task-owned image edit. Accounting and failure evidence retain their own owners. */
 legacyImageEditRequest(admission:CreationAdmissionV2,call:AccountedCall,signal:AbortSignal,nodeKind:"asset-view"|"storyboard"="asset-view"):Promise<ImageGenerationRequest>{
  return this.readImageRecoveryRequest(admission,call,signal,nodeKind,true);
 }
 imageRequestForRecovery(admission:CreationAdmissionV2,call:AccountedCall,signal:AbortSignal,nodeKind:"asset-view"|"storyboard"):Promise<ImageGenerationRequest>{
  return this.readImageRecoveryRequest(admission,call,signal,nodeKind,false);
 }
 /** Read the original asset label for an unresolved image. This grants no retry or transport access. */
 async pendingAssetImage(admission:CreationAdmissionV2,call:AccountedCall,signal:AbortSignal){
  if((call.status!=="dispatched"&&call.status!=="unknown")||"kind" in admission.request||admission.request.pipeline_id!=="short-drama")return undefined;
  const original=await this.readMatchingImageRequest(admission,call,signal,"asset-view",false);
  const input=shortDramaPipelineInputSchema.parse(admission.request.input).asset_preparation;
  if(canonicalCreationValue(input.image?.selection)!==canonicalCreationValue(original.request.selection))return undefined;
  const matches=input.plan.assets.flatMap(({definition,nodes})=>nodes.flatMap(node=>
   node.kind==="generate"&&assetPreparationCapabilityId(definition,node,digest)===original.node.node_id?[{name:definition.name,angle:node.angle}]:[]));
  return matches.length===1?matches[0]:undefined;
 }
 private async readImageRecoveryRequest(admission:CreationAdmissionV2,call:AccountedCall,signal:AbortSignal,nodeKind:"asset-view"|"storyboard",legacy:boolean):Promise<ImageGenerationRequest>{
  if(!(legacy&&call.status==="unknown"&&!call.result_ref||call.status==="failed"&&call.result_ref?.task_id===admission.task_id))throw Error("production_recovery_original_image_edit");
  return (await this.readMatchingImageRequest(admission,call,signal,nodeKind,legacy)).request;
 }
 private async readMatchingImageRequest(admission:CreationAdmissionV2,call:AccountedCall,signal:AbortSignal,nodeKind:"asset-view"|"storyboard",legacy:boolean):Promise<{node:Node;request:ImageGenerationRequest}>{
  signal.throwIfAborted();
  await this.assertOriginal(admission);
  const fail=():never=>{throw Error("production_recovery_original_image_edit");};
  const {task_id,operation_id,identity_digest,input_digest}=admission;
  if(call.capability!=="image"||call.provider_task_id!==task_id||call.production_revision||
     call.provider_snapshot_digest!==admission.provider_snapshot?.digest)return fail();
  const records=(await this.options.artifacts.list(task_id)).filter(row=>row.path.startsWith("production/requests/"));
  if(records.length>512)return fail();
  let original:{node:Node;request:ImageGenerationRequest}|undefined;
  for(const row of records){
   const {record,value}=await this.readRecord(task_id,row,signal);
   if(value.capability!=="image"||digest(value.request)!==call.request_digest)continue;
   const request=imageGenerationRequestSchema.safeParse(value.request);
   const wasSupported=value.image_edit_prompt_format==="full-prompt-multipart"||nodeKind==="asset-view"&&value.image_edit_prompt_format==="lf-multipart";
   if(original||!request.success||legacy&&(wasSupported||!request.data.inputs.length)||request.data.task_id!==task_id||
      request.data.selection.provider_id!=="openai-image"||value.node.kind!==nodeKind||
      value.task_id!==task_id||value.operation_id!==operation_id||value.input_digest!==input_digest||
      value.admission_digest!==identity_digest||value.snapshot_digest!==call.provider_snapshot_digest||
      this.path({capability:"image",request:request.data}).path!==record.path||
      `provider_${digest({task_id,capability:"image",correlation_id:request.data.correlation_id}).slice(0,48)}`!==call.id)return fail();
   original={node:value.node,request:request.data};
  }
  signal.throwIfAborted();
  return original??fail();
 }
 /** Resolve only a retained request matching the original operation's sole unresolved accounted call. */
 async request(admission:CreationAdmissionV2,state:CreationStateV2,mode:"live"|"recovery",active:VideoGenerationRequest|undefined,signal:AbortSignal){
  await this.assertOriginal(admission);signal.throwIfAborted();const fail=():never=>{throw Error("production_recovery_original_request");};
  if(state.session.task_session_id!==admission.task_session_id||state.document.id!==admission.document.id||mode==="live"&&!active)return fail();
  const operation=state.operations.find(row=>row.id===admission.operation_id),pending=state.operations.flatMap(row=>row.provider_calls??[]).filter(row=>row.provider_task_id===admission.task_id&&row.capability==="video"&&row.status!=="succeeded"&&row.status!=="failed"),call=pending[0];
  if(pending.length!==1||!call||call.status!=="unknown"||call.provider_snapshot_digest!==admission.provider_snapshot?.digest||!operation?.provider_calls?.some(row=>canonicalCreationValue(row)===canonicalCreationValue(call)))return fail();
  const records=(await this.options.artifacts.list(admission.task_id)).filter(row=>row.path.startsWith("production/requests/"));if(records.length>512)return fail();const matches:VideoGenerationRequest[]=[];
  for(const raw of records){const record=artifactRecordSchema.parse(raw);if(record.kind!=="production-request"||record.task_id!==admission.task_id||record.size>1_000_000)return fail();const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(admission.task_id,record.path);if(!bytes||bytes.length!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)return fail();const value=recordSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
   if(value.capability!=="video"||digest(value.request)!==call.request_digest)continue;
   const request=videoGenerationRequestSchema.parse(value.request),id=`provider_${digest({task_id:admission.task_id,capability:"video",correlation_id:request.correlation_id}).slice(0,48)}`;
   if(value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.admission_digest!==admission.identity_digest||value.input_digest!==admission.input_digest||value.snapshot_digest!==admission.provider_snapshot?.digest||!["shot-video","lip-sync"].includes(value.node.kind)||request.task_id!==admission.task_id||this.path({capability:"video",request}).path!==record.path||id!==call.id||active&&canonicalCreationValue(active)!==canonicalCreationValue(request))return fail();matches.push(request);
  }
  if(matches.length!==1)return fail();signal.throwIfAborted();return matches[0]!;
 }
 /** Recovery reads the same independently retained original request; it cannot invent a new submission. */
 async originalRequest(admission:CreationAdmissionV2,call:Call,signal:AbortSignal){await this.assertOriginal(admission);const value=await this.read(call,signal);if(!value||this.path(call).task_id!==admission.task_id||value.task_id!==admission.task_id||value.operation_id!==admission.operation_id||value.input_digest!==admission.input_digest||value.capability!==call.capability||value.admission_digest!==admission.identity_digest||value.snapshot_digest!==digest(call.snapshot))throw Error("production_request_missing");return value.request;}
}
