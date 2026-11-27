import {AsyncLocalStorage} from "node:async_hooks";
import {mkdir,lstat,realpath} from "node:fs/promises";
import {join} from "node:path";
import {taskIdSchema,taskSessionIdSchema} from "@onepix/domain";
import type {CreationCommitAdmission} from "@onepix/application";
import {NativeFsGuardClient,type ProjectMutationLease} from "./internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "./internal/native-fs-guard/startup.js";
import {createOnePixUserDataLayoutFromRoot,onePixPathFlavorForPlatform} from "./internal/shared/onepix-user-data-layout.js";
interface Options {onePixRoot:string;nativeFsGuardResourcesRoot:string;executionMode:"development"|"packaged";onActivity?:(active:boolean)=>void}
interface Held {key:string;lease:ProjectMutationLease;signal:AbortSignal;active:boolean;children:Set<Promise<void>>;released:Promise<void>;closing?:Promise<void>}
/** A control shares the exact native owner while retaining its own cancellation scope. */
interface Scope {record:Held;signal:AbortSignal}
/** Actual nonblocking OS ownership; the existing task JSON remains the sole work/receipt authority. */
export class NativeExecutionOwnership {
 readonly #onActivity:((active:boolean)=>void)|undefined;#lastActivity=false;
 readonly #lifetimes=new Set<Promise<void>>();readonly #failures:unknown[]=[];
 readonly #root:string;readonly #client:NativeFsGuardClient;readonly #context=new AsyncLocalStorage<readonly Scope[]>();readonly #active=new Map<string,Held>();readonly #acquiring=new Map<string,Promise<void>>();
 constructor(options:Options){
  this.#onActivity=options.onActivity;
  const layout=createOnePixUserDataLayoutFromRoot(options.onePixRoot,onePixPathFlavorForPlatform(process.platform));this.#root=join(layout.dataRoot,"creation-execution-leases-v1");
  this.#client=new NativeFsGuardClient({executionMode:options.executionMode,leaseRoot:this.#root,resourcesRoot:options.nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)});
 }
 #activityChanged():void{
  const active=this.#lifetimes.size>0||this.#active.size>0||this.#acquiring.size>0;
  if(active===this.#lastActivity)return;this.#lastActivity=active;
  try{this.#onActivity?.(active);}catch{/* Observers cannot change execution ownership. */}
 }
 /** Return acceptance while retaining the exact original lifetime for command/shutdown joins. */
 untilAccepted<T>(operation:(accept:(value:T)=>void)=>Promise<unknown>):Promise<T>{
  const accepted=Promise.withResolvers<T>();let published=false;
  const lifetime=Promise.resolve().then(()=>operation(value=>{published=true;accepted.resolve(value);})).then(()=>{if(!published)accepted.reject(Error("execution_acceptance_missing"));},error=>{if(!published)accepted.reject(error);else this.#failures.push(error);});
  this.#lifetimes.add(lifetime);this.#activityChanged();void lifetime.finally(()=>{this.#lifetimes.delete(lifetime);this.#activityChanged();});return accepted.promise;
 }
 retain(operation:Promise<void>):void{
  const lifetime=operation.catch(error=>{this.#failures.push(error);});this.#lifetimes.add(lifetime);this.#activityChanged();void lifetime.finally(()=>{this.#lifetimes.delete(lifetime);this.#activityChanged();});
 }
 async settle():Promise<void>{while(this.#lifetimes.size)await Promise.all([...this.#lifetimes]);if(this.#failures.length)throw new AggregateError(this.#failures,"execution_lifetime_unresolved");}
 async verifyTask(id:string):Promise<void>{
  const key=taskIdSchema.parse(id),scope=this.#context.getStore()?.findLast(value=>value.record.key===key),record=scope?.record;
  if(!scope||!record?.active||this.#active.get(key)!==record)throw Error("execution_owner_expired");
  scope.signal.throwIfAborted();await record.lease.verifyActive();scope.signal.throwIfAborted();
  if(!record.active||this.#active.get(key)!==record)throw Error("execution_owner_expired");
 }
 /** Capture the original ALS records; a later same-key owner cannot authorize this callback. */
 admission():CreationCommitAdmission{
  const original=this.#context.getStore();if(!original?.length)throw Error("execution_owner_unavailable");
  const held=[...original],signal=AbortSignal.any(held.map(scope=>scope.signal));
  const assertActive=()=>{for(const scope of held){const record=scope.record;if(!record.active||this.#active.get(record.key)!==record)throw Error("execution_owner_expired");scope.signal.throwIfAborted();}};
  return Object.freeze({signal,assertActive,verify:async()=>{assertActive();for(const scope of held)await scope.record.lease.verifyActive();assertActive();}});
 }
 currentSignal():AbortSignal|undefined{return this.#context.getStore()?.at(-1)?.signal;}
 holdsSession(id:string):boolean{
  const key=taskSessionIdSchema.parse(id);
  return this.#context.getStore()?.some(scope=>scope.record.key===key&&scope.record.active)??false;
 }
 isTaskActive(id:string):boolean{
  const key=taskIdSchema.parse(id),owner=this.#active.get(key);
  return this.#acquiring.has(key)||!!owner?.active&&!owner.signal.aborted;
 }
 /** Join one known local lifetime. A subsequent write must still acquire its native lease. */
 async joinSession(id:string,signal:AbortSignal):Promise<void>{
  signal.throwIfAborted();
  const original=this.#active.get(taskSessionIdSchema.parse(id));
  if(!original)return;
  if(this.#context.getStore()?.some(scope=>scope.record===original))throw Error("execution_owner_join_reentrant");
  const cancelled=Promise.withResolvers<never>();
  const abort=()=>cancelled.reject(signal.reason);
  signal.addEventListener("abort",abort,{once:true});
  try{signal.throwIfAborted();await Promise.race([original.released,cancelled.promise]);signal.throwIfAborted();}
  finally{signal.removeEventListener("abort",abort);}
 }
 withTask<T>(id:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{return this.#run(taskIdSchema.parse(id),signal,operation);}
 withSession<T>(id:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{return this.#run(taskSessionIdSchema.parse(id),signal,operation);}
 withTaskControl<T>(id:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{return this.#control(taskIdSchema.parse(id),signal,operation);}
 withSessionControl<T>(id:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{return this.#control(taskSessionIdSchema.parse(id),signal,operation);}
 #assertScopes(scopes:readonly Scope[]):void{
  if(scopes.some(scope=>!scope.record.active||scope.record.lease.signal.aborted||this.#active.get(scope.record.key)!==scope.record))throw Error("execution_owner_expired");
 }
 async #control<T>(key:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  signal.throwIfAborted();
  const held=this.#context.getStore()??[];this.#assertScopes(held);
  const current=this.#active.get(key);
  if(current?.lease.signal.aborted){
   // Only a fresh external control can replace a lost owner. Its old callbacks
   // retain their expired records, even after a new owner for this key exists.
   if(this.#context.getStore()?.some(scope=>scope.record===current))throw Error("execution_owner_expired");
   await this.#close(current).catch(()=>undefined);
   signal.throwIfAborted();
   current.active=false;if(this.#active.get(key)===current)this.#active.delete(key);
   return this.#control(key,signal,operation);
  }
  if(!current?.active){
   const pending=this.#acquiring.get(key)??current?.released;
   if(pending){
    const cancelled=Promise.withResolvers<never>(),abort=()=>cancelled.reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    try{signal.throwIfAborted();await Promise.race([pending,cancelled.promise]);signal.throwIfAborted();}
    finally{signal.removeEventListener("abort",abort);}
    return this.#control(key,signal,operation);
   }
   return this.#run(key,signal,operation);
  }
  const settled=Promise.withResolvers<void>();current.children.add(settled.promise);
  try{await current.lease.verifyActive();this.#assertScopes(held);const active=AbortSignal.any([signal,current.lease.signal]);active.throwIfAborted();return await this.#context.run([{record:current,signal:active}],()=>operation(active));}
  finally{current.children.delete(settled.promise);settled.resolve();}
 }
 #close(record:Held):Promise<void>{return record.closing??=(async()=>{
  try{await record.lease.release();}
  catch(error){
   // Loss cleanup can already have disposed the opaque lease. Keep the original
   // native loss evidence instead of replacing it with spent-authority failure.
   record.lease.signal.throwIfAborted();throw error;
  }
 })();}
 async #run<T>(key:string,signal:AbortSignal,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  signal.throwIfAborted();const held=this.#context.getStore()??[];
  this.#assertScopes(held);
  const previous=held.findLast(value=>value.record.key===key);if(previous){
   const settled=Promise.withResolvers<void>();for(const parent of held)parent.record.children.add(settled.promise);
   try{await previous.record.lease.verifyActive();this.#assertScopes(held);const active=AbortSignal.any([previous.signal,signal]);active.throwIfAborted();return await this.#context.run([...held,{record:previous.record,signal:active}],()=>operation(active));}
   finally{for(const parent of held)parent.record.children.delete(settled.promise);settled.resolve();}
  }
  // Local controls may join this exact acquisition; writes still fail nonblockingly.
  if(this.#acquiring.has(key))throw Object.assign(Error("execution_busy"),{code:"EXECUTION_BUSY"});
  const acquiring=Promise.withResolvers<void>();this.#acquiring.set(key,acquiring.promise);this.#activityChanged();
  let lease:ProjectMutationLease,record:Held;
  const released=Promise.withResolvers<void>();
  try{
   await mkdir(this.#root,{mode:0o700}).catch(error=>{if(error?.code!=="EEXIST")throw error;});
   const stat=await lstat(this.#root);if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(this.#root)!==this.#root)throw Error("execution_root_changed");
   try{lease=await this.#client.acquireExecutionLease(key);}catch(error){if(error instanceof Error&&"code" in error&&error.code==="NATIVE_FS_GUARD_BUSY")throw Object.assign(Error("execution_busy"),{code:"EXECUTION_BUSY"});throw error;}
   record={key,lease,signal:AbortSignal.any([signal,lease.signal]),active:true,children:new Set(),released:released.promise};
   this.#active.set(key,record);
  }finally{this.#acquiring.delete(key);acquiring.resolve();this.#activityChanged();}
  const settled=Promise.withResolvers<void>();for(const parent of held)parent.record.children.add(settled.promise);
  try{return await this.#context.run([...held,{record,signal:record.signal}],async()=>{await lease.verifyActive();this.#assertScopes(held);record.signal.throwIfAborted();const result=await operation(record.signal);await lease.verifyActive();this.#assertScopes(held);return result;});}
  finally{
   try{while(record.children.size)await Promise.allSettled([...record.children]);}
   finally{record.active=false;try{await this.#close(record);}finally{if(this.#active.get(key)===record)this.#active.delete(key);this.#activityChanged();for(const parent of held)parent.record.children.delete(settled.promise);settled.resolve();released.resolve();}}
  }
 }
}
