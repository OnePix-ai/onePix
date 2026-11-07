import {createHash} from "node:crypto";
import {z} from "zod";
import {taskIdSchema,type ResourceRef} from "@onepix/domain";
import {canonicalCreationValue,type CreationStateV2} from "@onepix/application";
import {providerFailureSchema,providerProfileIdSchema,type ProviderConfigSnapshot} from "@onepix/model-ports";

const digest=z.string().regex(/^[a-f0-9]{64}$/u);
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const selection=z.object({profile_id:providerProfileIdSchema,provider_id:providerFailureSchema.shape.provider_id,model_id:z.string().min(1).max(128)}).strict();
const owner=z.object({task_id:taskIdSchema,correlation_id:providerFailureSchema.shape.correlation_id,selection});
/** Host-written proof of rejection before transport; supplier errors cannot create this receipt. */
export const nativeProviderPreflightFailureReceiptSchema=z.object({
 schema_version:z.literal(1),kind:z.literal("creation-provider-local-failure"),call_id:z.string().min(1).max(128),
 request_digest:digest,provider_task_id:taskIdSchema,provider_snapshot_digest:digest,
 rejection:providerFailureSchema.omit({detail:true,retry_after_ms:true}).extend({
  schema_version:z.literal(1),kind:z.literal("native-provider-preflight-rejection"),disposition:z.literal("local-unsent"),
  capability:z.enum(["speech","image","video"]),profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),
  phase:z.literal("configure"),code:z.literal("CONFIG_INVALID"),retryable:z.literal(false),reason:z.literal("http-target-policy"),request_digest:digest,task_id:taskIdSchema,
 }).strict(),
}).strict();
export type CreationLocalUnsentResolver=(ref:ResourceRef,signal:AbortSignal)=>Promise<{bytes:Uint8Array}>;
type ProviderCall=NonNullable<CreationStateV2["operations"][number]["provider_calls"]>[number];

/** Observation only. A failed durable ledger and exact original identity are mandatory. */
export async function verifyCreationProviderLocalUnsent(input:{call:ProviderCall;snapshot:ProviderConfigSnapshot;resolve:CreationLocalUnsentResolver;request?:unknown},signal:AbortSignal):Promise<void>{
 const fail=():never=>{throw Error("creation_provider_local_unsent_unproven");},call=input.call;
 signal.throwIfAborted();
 if(call.status!=="failed"||!call.result_ref||call.result_ref.task_id!==call.provider_task_id||hash(input.snapshot)!==call.provider_snapshot_digest)fail();
 const resolved=await input.resolve(call.result_ref!,signal);
 if(resolved.bytes.byteLength>16384)fail();
 let receipt:z.infer<typeof nativeProviderPreflightFailureReceiptSchema>;
 try{receipt=nativeProviderPreflightFailureReceiptSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resolved.bytes)));}catch{return fail();}
 const rejection=receipt.rejection;
 if(receipt.call_id!==call.id||receipt.request_digest!==call.request_digest||receipt.provider_task_id!==call.provider_task_id||receipt.provider_snapshot_digest!==call.provider_snapshot_digest||
    rejection.request_digest!==call.request_digest||rejection.task_id!==call.provider_task_id||rejection.capability!==call.capability||
    call.id!==`provider_${hash({task_id:call.provider_task_id,capability:call.capability,correlation_id:rejection.correlation_id}).slice(0,48)}`)fail();
 const profiles=input.snapshot.profiles.filter(profile=>profile.enabled&&profile.profile_id===rejection.profile_id&&profile.provider_id===rejection.provider_id&&canonicalCreationValue(profile.adapter)===canonicalCreationValue(rejection.adapter));
 const models=profiles.length===1?profiles[0]!.models.filter(model=>model.verified&&model.model_id===rejection.model_id&&model.provider_id===rejection.provider_id&&canonicalCreationValue(model.adapter)===canonicalCreationValue(rejection.adapter)&&model.capabilities.includes(rejection.capability)):[];
 if(models.length!==1)fail();
 if(input.request!==undefined){
  let request:z.infer<typeof owner>;try{request=owner.parse(input.request);}catch{return fail();}
  if(hash(input.request)!==call.request_digest||request.task_id!==rejection.task_id||request.correlation_id!==rejection.correlation_id||request.selection.profile_id!==rejection.profile_id||request.selection.provider_id!==rejection.provider_id||request.selection.model_id!==rejection.model_id)fail();
 }
 signal.throwIfAborted();
}
