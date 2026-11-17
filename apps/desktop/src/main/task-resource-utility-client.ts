import { isSettingsResourceMutation, utilityCommandSchema,taskResourceInputSchema,taskResourceUtilityEventSchema,type TaskResourceInput,type TaskResourceResult,type TaskResourceTarget,type UtilityEvent } from "@onepix/contracts";
import {sameResourceScope,type ResourceScope} from "@onepix/domain";
import {AgentDocumentGrantReader} from "./agent-document-import-service.js";
import type {UtilityClientSupervisor} from "./utility-client-supervisor.js";
// Process-monotonic transport identities are never reused across client or utility generations.
let requestSequence = 0n;
export class TaskResourceUtilityClient {
 #ready = false;
 #disposed = false;
 readonly #pending=new Map<string,{kind:TaskResourceInput["kind"];finish:(error:Error|undefined,value?:TaskResourceResult)=>void}>();
 readonly #settings = new Map<string, { input: Extract<TaskResourceInput, {kind:"settings"}>; scope: ResourceScope; operation_id: string; timestamp: string; running: boolean }>();
 readonly #remove:(()=>void)[];
 /** An unknown import result keeps its original host operation and bytes for retry. */
 readonly #imports=new Map<string,{input:TaskResourceInput;scope:ResourceScope;operation_id:string;timestamp:string;collectionBlocked?:boolean}>();
 constructor(readonly dependencies:{supervisor:UtilityClientSupervisor;reader:Pick<AgentDocumentGrantReader,"select"|"read"|"revoke">;resolve:(target:TaskResourceTarget,signal:AbortSignal)=>Promise<ResourceScope>;resolveMaterial?:(target:TaskResourceTarget,signal:AbortSignal)=>Promise<ResourceScope>;nextId:()=>string;now:()=>string}){
  this.#remove=[dependencies.supervisor.subscribe(event=>this.#event(event)),dependencies.supervisor.onGenerationReady(()=>{if(!this.#disposed)this.#ready=true;}),dependencies.supervisor.onGenerationDisposed(()=>{this.#ready=false;for(const pending of [...this.#pending.values()])pending.finish(Error("recovery_required"));})];
 }
 dispose(){this.#disposed=true;this.#ready=false;this.#remove.forEach(remove=>remove());for(const pending of [...this.#pending.values()])pending.finish(Error("recovery_required"));}
 async invoke(input:Exclude<TaskResourceInput,{kind:"import"}>|{kind:"import";target:TaskResourceTarget;collection_ref?:import("@onepix/domain").ResourceRevisionRef|undefined},signal:AbortSignal):Promise<TaskResourceResult>{
  if(input.kind!=="import")input=taskResourceInputSchema.parse(input) as Exclude<TaskResourceInput,{kind:"import"}>;
  const resolveScope = input.kind === "settings" && (input.action.kind === "material" || input.action.kind === "read_asset")
   ? this.dependencies.resolveMaterial ?? this.dependencies.resolve : this.dependencies.resolve;
  const target=structuredClone(input.target),scope=await resolveScope(target,signal);signal.throwIfAborted();
  const check=async()=>{signal.throwIfAborted();if(!sameResourceScope(scope,await resolveScope(target,signal)))throw Error("scope_denied");signal.throwIfAborted();};
  if(input.kind==="settings" && input.action.kind!=="material" && (isSettingsResourceMutation(input.action) || input.action.kind==="pending" || input.action.kind==="retry")) return this.#invokeSettings(input,scope,signal,check);
  let operation_id=`resource_operation_${this.dependencies.nextId()}`,timestamp=this.dependencies.now();
  let payload:TaskResourceInput;
  const key=JSON.stringify(target);
  if(input.kind==="import"){
   const previous=this.#imports.get(key);
   if (previous) {
    if (!sameResourceScope(scope, previous.scope)) throw Error("scope_denied");
    payload = previous.input;
    operation_id = previous.operation_id;
    timestamp = previous.timestamp;
    if (previous.collectionBlocked && payload.kind === "import" && input.collection_ref) {
     // Keep document identity even if another original attempt races this known rejection.
     // Utility reconciles any existing admission before considering the replacement target.
     payload = { ...payload, collection_ref: { ...input.collection_ref, kind: "knowledge" } };
     this.#imports.set(key, { input: payload, scope, operation_id, timestamp });
    }
   }
   else{
    if(this.#imports.size>=16)throw Error("recovery_required");
    const grant=await this.dependencies.reader.select(signal);
    if(!grant){await check();return {kind:"import",descriptor:null};}
    try{await check();const file=await this.dependencies.reader.read(grant,signal);await check();payload={kind:"import",target,...(input.collection_ref?{collection_ref:{...input.collection_ref,kind:"knowledge" as const}}:{}),source:{display_name:file.display_name,base64:Buffer.from(file.bytes).toString("base64")}};}finally{await this.dependencies.reader.revoke(grant);}
    payload=taskResourceInputSchema.parse(payload);
    this.#imports.set(key,{input:payload,scope,operation_id,timestamp});
   }
  }else payload=structuredClone(input);
  await check();
  const result = await this.#request({ input: payload, scope, operation_id, timestamp }, signal);
  await check();
  if(input.kind==="settings"&&input.action.kind==="cancel_effect"&&result.kind==="settings"&&result.value.kind==="effect_status"&&result.value.cancelled){
    const pending=this.#settings.get(key);
    if(pending?.operation_id===input.action.effect_operation_id)this.#settings.delete(key);
  }
  if(input.kind==="import"){
    if (result.kind === "error") {
     if (result.code === "import_source_invalid") this.#imports.delete(key);
     const pending = this.#imports.get(key);
     if (pending && result.code === "collection_unavailable") pending.collectionBlocked = true;
    } else {
     this.#imports.delete(key);
    }
  }
  return result;
 }
 async #invokeSettings(input: Extract<TaskResourceInput,{kind:"settings"}>, scope: ResourceScope, signal: AbortSignal, check:()=>Promise<void>): Promise<TaskResourceResult> {
  const key=JSON.stringify(input.target);
  const previous=this.#settings.get(key);
  if(previous&&!sameResourceScope(previous.scope,scope))throw Error("scope_denied");
  if(input.action.kind==="pending") {
   await check();
   const effect=previous?.input.action.kind==="lifecycle"&&((previous.input.action.resource_kind==="skill"&&previous.input.action.action==="validate")||(previous.input.action.resource_kind==="style"&&previous.input.action.action==="rebuild_projection"));
   return {kind:"settings",value:{kind:"pending",action:previous?.input.action??null,running:previous?.running??false,...(effect?{effect_operation_id:previous!.operation_id}:{}),...(this.#imports.has(key)?{import_pending:true}:{})}};
  }
  if(previous&&(previous.running||input.action.kind!=="retry"))throw Error("operation_conflict");
  if(!previous&&input.action.kind==="retry")throw Error("not_found");
  if(!previous&&this.#settings.size>=16)throw Error("recovery_required");
  const operation=previous??{input:structuredClone(input),scope:structuredClone(scope),operation_id:`resource_operation_${this.dependencies.nextId()}`,timestamp:this.dependencies.now(),running:false};
  operation.running=true;
  this.#settings.set(key,operation);
  try {
   await check();
   const response=await this.#request({input:operation.input,scope:operation.scope,operation_id:operation.operation_id,timestamp:operation.timestamp},signal);
   await check();
   if(response.kind==="settings"&&response.value.kind!=="mutation"&&response.value.kind!=="system_preparation"&&response.value.kind!=="style_preview_preparation")throw Error("recovery_required");
   // Unknown completion and unsettled effects retain the original immutable action.
   if(this.#settings.get(key)===operation&&(response.kind==="error"?response.code!=="recovery_required":response.kind==="settings"&&(response.value.kind==="mutation"&&response.value.outcome.settlement!=="pending"||(response.value.kind==="system_preparation"||response.value.kind==="style_preview_preparation")&&response.value.state!=="pending")))this.#settings.delete(key);
   return response;
  } finally {operation.running=false;}
 }
 #request(input:{input:TaskResourceInput;scope:ResourceScope;operation_id:string;timestamp:string},signal:AbortSignal):Promise<TaskResourceResult>{
  if(!this.#ready||this.#disposed||this.#pending.size>=64)return Promise.reject(Error("recovery_required"));
  const request_id=`task_resource_request_${(++requestSequence).toString(36).padStart(26,"0")}`;
  const command=utilityCommandSchema.parse({...input,schema_version:1,request_id,type:"task-resources.request"});
  return new Promise((resolve,reject)=>{
   const finish=(error:Error|undefined,value?:TaskResourceResult)=>{if(!this.#pending.delete(request_id))return;clearTimeout(timer);signal.removeEventListener("abort",cancel);if(error)reject(error);else if(value)resolve(value);else reject(Error("recovery_required"));};
   const cancel=()=>{finish(Error("recovery_required"));try{this.dependencies.supervisor.request({schema_version:1,request_id,timestamp:input.timestamp,type:"task-resources.cancel"});}catch{}};
   const action=input.input.kind==="settings"?input.input.action:undefined;
   const effect=action?.kind==="lifecycle"&&((action.resource_kind==="skill"&&action.action==="validate")||(action.resource_kind==="style"&&action.action==="rebuild_projection"));
   const timeoutMs=action?.kind==="prepare_style_preview"?330000:action?.kind==="prepare_system"?270000:effect?action.resource_kind==="skill"?330000:240000:120000;
   const timer=setTimeout(cancel,timeoutMs);this.#pending.set(request_id,{finish,kind:input.input.kind});signal.addEventListener("abort",cancel,{once:true});
   try{this.dependencies.supervisor.request(command);}catch{finish(Error("recovery_required"));}if(signal.aborted)cancel();
  });
 }
 #event(event:UtilityEvent){if(this.#disposed||!event.type.startsWith("task-resources."))return;const pending=this.#pending.get(event.request_id);if(!pending)return;const parsed=taskResourceUtilityEventSchema.safeParse(event);if(!parsed.success){pending.finish(Error(pending.kind==="settings"?"recovery_required":"validation_failed"));return;}if(parsed.data.type==="task-resources.result"&&pending.kind==="settings"&&parsed.data.result.kind!=="error"&&parsed.data.result.kind!=="settings"){pending.finish(Error("recovery_required"));return;}if(parsed.data.type==="task-resources.failed")pending.finish(undefined,{kind:"error",code:parsed.data.code});else pending.finish(undefined,parsed.data.result.kind!=="error"&&parsed.data.result.kind!==pending.kind?{kind:"error",code:"validation_failed"}:parsed.data.result);}
}
