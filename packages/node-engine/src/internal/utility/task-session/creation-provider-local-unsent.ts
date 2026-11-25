import {createHash} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {z} from "zod";
import {taskIdSchema,type ResourceRef} from "@onepix/domain";
import {canonicalCreationValue,type CreationStateV2} from "@onepix/application";
import {imageGenerationRequestSchema,ProviderOperationError,providerFailureSchema,providerLocalConfigurationIssueSchema,providerProfileIdSchema,type ImageGenerationRequest,type ProviderConfigSnapshot} from "@onepix/model-ports";
import {arkVideoRateLimitReasonSchema,hasLegacyOpenAiImageMultipartPromptLineFeed,hasLegacyOpenAiImageMultipartPromptOverflow} from "@onepix/provider-adapters";

const digest=z.string().regex(/^[a-f0-9]{64}$/u);
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const selection=z.object({profile_id:providerProfileIdSchema,provider_id:providerFailureSchema.shape.provider_id,model_id:z.string().min(1).max(128)}).strict();
const owner=z.object({task_id:taskIdSchema,correlation_id:providerFailureSchema.shape.correlation_id,selection});
const legacyMultipartReason=z.enum(["legacy-openai-image-multipart-line-feed","legacy-openai-image-multipart-overflow"]);
type LegacyMultipartReason=z.infer<typeof legacyMultipartReason>;
const openAiImageReason=z.union([providerLocalConfigurationIssueSchema,z.literal("openai-image-request-configuration")]);
/** Host-written proof of rejection before transport; supplier errors cannot create this receipt. */
export const nativeProviderPreflightFailureReceiptSchema=z.object({
 schema_version:z.literal(1),kind:z.literal("creation-provider-local-failure"),call_id:z.string().min(1).max(128),
 request_digest:digest,provider_task_id:taskIdSchema,provider_snapshot_digest:digest,
 rejection:providerFailureSchema.omit({detail:true,retry_after_ms:true}).extend({
  schema_version:z.literal(1),kind:z.literal("native-provider-preflight-rejection"),disposition:z.literal("local-unsent"),
  capability:z.enum(["speech","image","video"]),profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),
  phase:z.literal("configure"),code:z.literal("CONFIG_INVALID"),retryable:z.literal(false),reason:z.union([z.literal("http-target-policy"),legacyMultipartReason,openAiImageReason]),request_digest:digest,task_id:taskIdSchema,
 }).strict(),
}).strict();
export const arkVideoRateLimitReceiptSchema=nativeProviderPreflightFailureReceiptSchema.extend({
 kind:z.literal("creation-provider-submit-failure"),
 rejection:providerFailureSchema.omit({detail:true}).extend({
  schema_version:z.literal(1),kind:z.literal("ark-video-submit-rejection"),http_status:z.literal(429),failure_class:z.literal("quota"),
  limit_reason:arkVideoRateLimitReasonSchema.optional().catch(undefined),
  phase:z.literal("submit"),code:z.literal("RATE_LIMITED"),retryable:z.literal(true),
  provider_id:z.enum(["volcengine-agent-plan","volcengine-ark"]),profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),
  request_digest:digest,task_id:taskIdSchema,
 }).strict(),
}).strict();
const retryableReceiptSchema=z.discriminatedUnion("kind",[nativeProviderPreflightFailureReceiptSchema,arkVideoRateLimitReceiptSchema]);
export type CreationLocalUnsentResolver=(ref:ResourceRef,signal:AbortSignal)=>Promise<{bytes:Uint8Array}>;
type ProviderCall=NonNullable<CreationStateV2["operations"][number]["provider_calls"]>[number];

/** The caller must authenticate the stopped native run and independently retained request. */
export function legacyOpenAiImageMultipartFailure(call:ProviderCall,snapshot:ProviderConfigSnapshot,request:ImageGenerationRequest,reason:LegacyMultipartReason){
 const {selection,task_id,correlation_id}=request,adapter={id:"openai-image",version:"1.0.0"};
 const profile=snapshot.profiles.find(row=>row.enabled&&row.profile_id===selection.profile_id&&row.provider_id===adapter.id&&canonicalCreationValue(row.adapter)===canonicalCreationValue(adapter));
 const refused=reason==="legacy-openai-image-multipart-overflow"?hasLegacyOpenAiImageMultipartPromptOverflow(request):hasLegacyOpenAiImageMultipartPromptLineFeed(request);
 if(call.capability!=="image"||selection.provider_id!==adapter.id||call.provider_task_id!==task_id||hash(snapshot)!==call.provider_snapshot_digest||
    call.request_digest!==hash(request)||call.id!==`provider_${hash({task_id,capability:"image",correlation_id}).slice(0,48)}`||
    !refused||!profile?.models.some(model=>model.verified&&model.model_id===selection.model_id&&
      model.provider_id===adapter.id&&canonicalCreationValue(model.adapter)===canonicalCreationValue(adapter)&&model.capabilities.includes("image")))throw Error("creation_provider_local_unsent_unproven");
 return nativeProviderPreflightFailureReceiptSchema.parse({schema_version:1,kind:"creation-provider-local-failure",call_id:call.id,request_digest:call.request_digest,
  provider_task_id:task_id,provider_snapshot_digest:call.provider_snapshot_digest,rejection:{schema_version:1,kind:"native-provider-preflight-rejection",
   disposition:"local-unsent",capability:"image",adapter,...selection,correlation_id,phase:"configure",code:"CONFIG_INVALID",retryable:false,
   reason,request_digest:call.request_digest,task_id}});
}

/** Observation only. A failed durable ledger and exact original identity are mandatory. */
type RejectionVerification = {call:ProviderCall;snapshot:ProviderConfigSnapshot;resolve:CreationLocalUnsentResolver;request?:unknown;expectedLegacyReason?:LegacyMultipartReason;expectedOpenAiImage?:true};
export function verifyCreationProviderLocalUnsent(input:RejectionVerification,signal:AbortSignal):Promise<void>{
 return verifyOriginalRejection(input,signal,nativeProviderPreflightFailureReceiptSchema);
}
export function observeCreationVideoRateLimit(input:RejectionVerification,signal:AbortSignal):Promise<void>{
 return verifyOriginalRejection(input,signal,arkVideoRateLimitReceiptSchema);
}
export function verifyCreationProviderRetryableRejection(input:RejectionVerification,signal:AbortSignal,now:()=>number):Promise<void>{
 return verifyOriginalRejection(input,signal,retryableReceiptSchema,now);
}
async function verifyOriginalRejection(input:RejectionVerification,signal:AbortSignal,schema:z.ZodType<z.infer<typeof retryableReceiptSchema>>,now?:()=>number):Promise<void>{
 const fail=():never=>{throw Error("creation_provider_local_unsent_unproven");},call=input.call;
 signal.throwIfAborted();
 if(call.status!=="failed"||!call.result_ref||call.result_ref.task_id!==call.provider_task_id||hash(input.snapshot)!==call.provider_snapshot_digest)fail();
 const resolved=await input.resolve(call.result_ref!,signal);
 if(resolved.bytes.byteLength>16384)fail();
 let receipt:z.infer<typeof retryableReceiptSchema>;
 try{receipt=schema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resolved.bytes)));}catch{return fail();}
 const rejection=receipt.rejection;
 const capability=rejection.kind==="ark-video-submit-rejection"?"video":rejection.capability;
 if(receipt.call_id!==call.id||receipt.request_digest!==call.request_digest||receipt.provider_task_id!==call.provider_task_id||receipt.provider_snapshot_digest!==call.provider_snapshot_digest||
    rejection.request_digest!==call.request_digest||rejection.task_id!==call.provider_task_id||capability!==call.capability||
    call.id!==`provider_${hash({task_id:call.provider_task_id,capability:call.capability,correlation_id:rejection.correlation_id}).slice(0,48)}`)fail();
 const profiles=input.snapshot.profiles.filter(profile=>profile.enabled&&profile.profile_id===rejection.profile_id&&profile.provider_id===rejection.provider_id&&canonicalCreationValue(profile.adapter)===canonicalCreationValue(rejection.adapter));
 const models=profiles.length===1?profiles[0]!.models.filter(model=>model.verified&&model.model_id===rejection.model_id&&model.provider_id===rejection.provider_id&&canonicalCreationValue(model.adapter)===canonicalCreationValue(rejection.adapter)&&model.capabilities.includes(capability)):[];
 if(models.length!==1)fail();
 if(input.expectedLegacyReason&&(rejection.kind!=="native-provider-preflight-rejection"||rejection.reason!==input.expectedLegacyReason))return fail();
 const openAiImage=rejection.kind==="native-provider-preflight-rejection"&&openAiImageReason.safeParse(rejection.reason).success;
 if(input.expectedOpenAiImage&&!openAiImage)return fail();
 if(openAiImage&&(capability!=="image"||rejection.provider_id!=="openai-image"||rejection.adapter.id!=="openai-image"||
    rejection.adapter.version!=="1.0.0"||!imageGenerationRequestSchema.safeParse(input.request).success))return fail();
 const legacy=rejection.kind==="native-provider-preflight-rejection"?legacyMultipartReason.safeParse(rejection.reason).data:undefined;
 if(legacy){
  const request=imageGenerationRequestSchema.safeParse(input.request);
  if(!request.success||canonicalCreationValue(legacyOpenAiImageMultipartFailure(call,input.snapshot,request.data,legacy))!==canonicalCreationValue(receipt))return fail();
 }
 if(input.request!==undefined){
  let request:z.infer<typeof owner>;try{request=owner.parse(input.request);}catch{return fail();}
  if(hash(input.request)!==call.request_digest||request.task_id!==rejection.task_id||request.correlation_id!==rejection.correlation_id||request.selection.profile_id!==rejection.profile_id||request.selection.provider_id!==rejection.provider_id||request.selection.model_id!==rejection.model_id)fail();
 }
 if(now && rejection.kind==="ark-video-submit-rejection" && rejection.retry_after_ms){
  const remaining=Date.parse(call.updated_at)+rejection.retry_after_ms-now();
  if(remaining>0){
   if(remaining>profiles[0]!.limits.total_timeout_ms || remaining>2_147_483_647){
    throw new ProviderOperationError({adapter:rejection.adapter,code:"RATE_LIMITED",phase:"submit",retryable:true,
     correlation_id:rejection.correlation_id,provider_id:rejection.provider_id,model_id:rejection.model_id,detail:"Video provider rate limit exceeded",retry_after_ms:Math.ceil(remaining)});
   }
   await sleep(remaining,undefined,{signal});
  }
 }
 signal.throwIfAborted();
}
