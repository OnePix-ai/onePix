import {createHash} from "node:crypto";
import {z} from "zod";
import {canonicalCreationValue,ResourceOwnerError,type ResourceAccessContext} from "@onepix/application";
import {resourceIdentitySchema,resourceRevisionRefSchema,type ResourceIdentity} from "@onepix/domain";
import {type ResourceToolkitOperation,type ResourceToolkitContext} from "@onepix/library-management";
import {FileResourceManagementStore} from "@onepix/persistence";
import type {CreationResourceExecution} from "../task-session/creation-runner-factory.js";
import {CreationManagementIntentError,creationManagementOperation,requireCreationManagementIntent,type CreationManagementRequest} from "./resource-management-intent.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const shape=z.object({action:z.string(),identity:resourceIdentitySchema.optional(),source:resourceRevisionRefSchema.optional(),enabled:z.boolean().optional(),change:z.object({slot:z.object({scope:resourceIdentitySchema.shape.scope,kind:resourceIdentitySchema.shape.kind,purpose:z.string()}).passthrough(),target:resourceRevisionRefSchema.nullable()}).passthrough().optional()}).passthrough();
/** The owner and its management admission share one slot, excluding mutable payload/direction. */
export function resourceManagementMutationSlot(commandId:string,raw:unknown):unknown{
 const input=shape.parse(raw),kind=commandId.split(".")[1]!;
 return input.action==="create"||input.action==="clone"?["author",kind]:input.action==="update"?["author",kind,"update",input.identity!.id]:[commandId,input.action,input.action==="set_default"?input.change!.slot:input.identity!];
}
interface Options {
 readonly root:string;
 current():{execution:CreationResourceExecution;signal:AbortSignal};
 resolveTarget(access:ResourceAccessContext,identity:ResourceIdentity):Promise<{name:string;ambiguous:boolean}|undefined>;
}
/** Production mutation boundary: lookup observes saved results or pure original owner receipts, never executes. */
export function wrapCreatorMutationOperation(options:Options,operation:ResourceToolkitOperation):ResourceToolkitOperation{
 const store=new FileResourceManagementStore(options.root);
 const invoke=async(raw:unknown,_context:ResourceToolkitContext,lookup:boolean):Promise<unknown>=>{
  const {execution,signal}=options.current();const check=async()=>{signal.throwIfAborted();await execution.revalidate();signal.throwIfAborted();};await check();
  const input=operation.inputSchema.parse(raw),intent=shape.parse(input),evidence=execution.management_evidence;
  const rejection=(error:CreationManagementIntentError)=>operation.outputSchema.parse({status:"error",error:{code:"scope_denied",message:error.message,conflicts:[],default_conflicts:[]}});
  if(!evidence)return rejection(new CreationManagementIntentError("creation_management_original_evidence_required"));
  const op=creationManagementOperation(evidence,resourceManagementMutationSlot(operation.id,input)),digest=hash(input);
  const prior=await store.get(op,lookup);await check();
  if(prior&&(prior.input_digest!==digest||prior.event_digest!==evidence.digest||prior.task_session_id!==execution.task_session_id))throw Error("resource_management_original_conflict");
  if(prior){
   if(!prior.authority)throw Error("resource_management_original_authority_missing");
   requireCreationManagementIntent(execution,prior.authority);
   const result=await store.result(op,operation.outputSchema,lookup);await check();if(result!==undefined)return result;
   if(lookup){
    if(!operation.lookup)return undefined;
    const original=await operation.lookup(input,{access:execution.access,mutation:{...execution.access,operation_id:op,timestamp:prior.timestamp}});await check();
    return original===undefined?undefined:operation.outputSchema.parse(original);
   }
  }else{
   // Absence of original admission is a complete, read-only lookup; no current-name resolution.
   if(lookup)return undefined;
   const target=intent.action==="set_default"?intent.change!.target:intent.action==="clone"?intent.source:intent.identity;
   const scope=intent.action==="set_default"?intent.change!.slot.scope:intent.identity!.scope;
   let authority:CreationManagementRequest={kind:operation.id.split(".")[1] as CreationManagementRequest["kind"],action:intent.action,scope,...(intent.action==="set_enabled"?{enabled:intent.enabled}:{}),...(intent.action==="set_default"?{default_mode:intent.change!.target===null?"clear" as const:"set" as const}:{})};
   try{
    // Check broad original action/direction before resolving any mutable target metadata.
    requireCreationManagementIntent(execution,{...authority,...(target&&intent.action!=="create"?{target:{id:target.id,scope:target.scope,name:target.id}}:{})});
   }catch(error){
    // Name-based target matching is deferred to the authoritative catalog below.
    if(!(error instanceof CreationManagementIntentError)||error.message!=="creation_management_target_not_identified")return error instanceof CreationManagementIntentError?rejection(error):Promise.reject(error);
   }
   if(target&&intent.action!=="create"){
    let found:Awaited<ReturnType<Options["resolveTarget"]>>;
    try{found=await options.resolveTarget(execution.access,{id:target.id,kind:target.kind,scope:target.scope});}catch(error){if(error instanceof ResourceOwnerError&&error.failure.code==="scope_denied")return rejection(new CreationManagementIntentError("creation_management_target_access_denied"));throw error;}await check();
    authority={...authority,target:{id:target.id,scope:target.scope,...(found?{name:found.name,name_ambiguous:found.ambiguous}:{})}};
   }
   try{requireCreationManagementIntent(execution,authority);}catch(error){if(error instanceof CreationManagementIntentError)return rejection(error);throw error;}
   await store.admit({schema_version:1,operation_id:op,task_session_id:execution.task_session_id,event_id:evidence.event_id,event_digest:evidence.digest,scope,input_digest:digest,timestamp:execution.action.timestamp,input:JSON.parse(JSON.stringify(input)),authority,sources:[]},check);
  }
  await check();
  const output=await operation.execute(input,{access:execution.access,mutation:{...execution.access,operation_id:op,timestamp:prior?.timestamp??execution.action.timestamp}});await check();
  // The owner explicitly marks uncertain storage/effects as requiring original recovery.
  if(output&&typeof output==="object"&&"status"in output&&output.status==="error"){
   if("error"in output&&(output.error as {code?:string}).code==="recovery_required")return operation.outputSchema.parse(output);
   // Retain the owner's finite business failure as this original result. Lookup
   // must not re-run a deletion/update after its dependencies or head later change.
   return store.complete(op,output,operation.outputSchema,check);
  }
  if(output&&typeof output==="object"&&"status"in output&&output.status==="ok"&&"value"in output&&(output.value as {settlement?:string})?.settlement==="pending")return output;
  return store.complete(op,output,operation.outputSchema,check);
 };
 return {...operation,execute:(input,context)=>invoke(input,context,false),lookup:(input,context)=>invoke(input,context,true)};
}
