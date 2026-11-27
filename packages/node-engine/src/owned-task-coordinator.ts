import {AsyncLocalStorage} from "node:async_hooks";
import {type Clock,type TaskCoordinator,type TaskStartOperation,type DefaultTaskCoordinator} from "@onepix/application";
import type {FsTaskStore} from "@onepix/persistence";
import type {TaskId,TaskRunV1} from "@onepix/domain";
import type {NativeExecutionOwnership} from "./execution-ownership.js";
interface Dependencies {ownership:Pick<NativeExecutionOwnership,"withTask"|"withTaskControl"|"verifyTask">;coordinator:Pick<DefaultTaskCoordinator,"startWithAcceptance"|"cancel"|"interrupt"|"resume">;tasks:Pick<FsTaskStore,"observeRunForRecovery"|"interruptObservedRun">;clock:Clock}
interface LocalOwner {scope:ReturnType<typeof AsyncLocalStorage.snapshot>;stopped?:Error;transition:Promise<void>;stop?:Promise<void>}
const busy=()=>Object.assign(Error("execution_busy"),{code:"EXECUTION_BUSY"});
const interrupted=()=>Object.assign(Error("execution_interrupted"),{code:"TASK_INTERRUPTED"});
/** Ownership adapter only: media execution and terminal accounting stay in the current coordinator. */
export class OwnedTaskCoordinator implements TaskCoordinator {
 readonly #lifetime=new AbortController();readonly #running=new Map<TaskId,Promise<void>>();readonly #held=new Map<TaskId,LocalOwner>();#closed=false;
 constructor(private readonly dependencies:Dependencies){}
 startWithAcceptance(...args:Parameters<DefaultTaskCoordinator["startWithAcceptance"]>):TaskStartOperation{
  let accept!:()=>void,reject!:(error:unknown)=>void;
  const accepted=new Promise<void>((resolve,fail)=>{accept=resolve;reject=fail;});void accepted.catch(()=>{});
  const completion=this.#owned(args[0],async()=>{const original=this.dependencies.coordinator.startWithAcceptance(...args);void original.accepted.then(accept,reject);await original.completion;});
  void completion.catch(reject);return {accepted,completion};
 }
 async start(...args:Parameters<TaskCoordinator["start"]>):Promise<void>{return this.startWithAcceptance(...args).completion;}
 /** Settle an abandoned run under its exact task lease without resuming or stopping a worker. */
 async interruptAbandoned(taskId:TaskId,authorize:(run:TaskRunV1,signal:AbortSignal)=>Promise<boolean>,signal:AbortSignal):Promise<boolean>{
  signal.throwIfAborted();
  const available=()=>!this.#closed&&!this.#running.has(taskId);
  if(!available())return false;
  let acquired=false;
  try{
   return await this.dependencies.ownership.withTask(taskId,signal,async active=>{
    acquired=true;
    if(!available())return false;
    const {tasks,ownership,clock}=this.dependencies;
    const original=await tasks.observeRunForRecovery(taskId);
    if(original?.run.status!=="running"||original.run.task_id!==taskId)return false;
    const verifyOriginal=()=>authorize(structuredClone(original.run),active);
    if(!await verifyOriginal())return false;
    let declined=false;
    const refuse=()=>{declined=true;throw Error("abandoned_run_authority_changed");};
    const assertActive=()=>{
     active.throwIfAborted();
     if(!available())refuse();
    };
    try{
     // The store authenticates the same bytes and file identity after each callback.
     await tasks.interruptObservedRun(original,clock.now().toISOString(),async()=>{
      assertActive();
      if(!await verifyOriginal())refuse();
      await ownership.verifyTask(taskId);
      assertActive();
     },assertActive);
     return true;
    }catch(error){
     if(declined)return false;
     throw error;
    }
   });
  }catch(error){
   if(!acquired&&error instanceof Error&&"code" in error&&error.code==="EXECUTION_BUSY")return false;
   throw error;
  }
 }
 async resume(taskId:TaskId):Promise<void>{return this.#owned(taskId,async(owner,signal)=>{
  const original=await this.dependencies.tasks.observeRunForRecovery(taskId);if(owner.stopped)throw owner.stopped;
  if(original?.run.status==="running"||original?.run.status==="pending"){
   owner.transition=this.dependencies.tasks.interruptObservedRun(original,this.dependencies.clock.now().toISOString(),async()=>{
    signal.throwIfAborted();if(owner.stopped)throw owner.stopped;
    await this.dependencies.ownership.verifyTask(taskId);
    signal.throwIfAborted();if(owner.stopped)throw owner.stopped;
   },()=>{signal.throwIfAborted();if(owner.stopped)throw owner.stopped;});
   await owner.transition;
  }
  signal.throwIfAborted();if(owner.stopped)throw owner.stopped;
  await this.dependencies.coordinator.resume(taskId);
 });}
 async cancel(taskId:TaskId):Promise<void>{
  const owner=this.#held.get(taskId);
  if(owner){
   // Validate the caller before entering the captured original scope: an old
   // callback must not stop a newer owner with the same task ID. The second
   // control validates that original scope and supplies an independent signal.
   return this.dependencies.ownership.withTaskControl(taskId,this.#lifetime.signal,()=>owner.scope(()=>this.dependencies.ownership.withTaskControl(taskId,this.#lifetime.signal,()=>this.#stop(taskId,owner,true))));
  }
  return this.#owned(taskId,()=>this.dependencies.coordinator.cancel(taskId));
 }
 async interrupt(taskId:TaskId):Promise<void>{const owner=this.#held.get(taskId);if(owner)await this.#stop(taskId,owner,false);}
 async interruptAll():Promise<readonly TaskId[]>{const tasks=[...this.#held.keys()];await Promise.all(tasks.map(id=>this.interrupt(id)));return tasks;}
 #stop(taskId:TaskId,owner:LocalOwner,cancel:boolean):Promise<void>{
  owner.stopped??=cancel?Object.assign(Error("execution_cancelled"),{code:"TASK_CANCELLED"}):interrupted();
  // Mark and abort synchronously for loss. Explicit cancel waits only for the
  // guarded transition so that its terminal cannot be overwritten by recovery.
  if(!cancel){owner.stop??=this.dependencies.coordinator.interrupt(taskId);}
  else owner.stop??=owner.transition.catch(()=>{}).then(()=>this.dependencies.coordinator.cancel(taskId));
  return owner.stop;
 }
 #owned(taskId:TaskId,operation:(owner:LocalOwner,signal:AbortSignal)=>Promise<void>):Promise<void>{
  if(this.#closed)return Promise.reject(interrupted());
  if(this.#running.has(taskId))return Promise.reject(busy());
  const result=this.dependencies.ownership.withTask(taskId,this.#lifetime.signal,async signal=>{
   const owner:LocalOwner={scope:AsyncLocalStorage.snapshot(),transition:Promise.resolve()};this.#held.set(taskId,owner);
   const abort=()=>{void this.#stop(taskId,owner,false).catch(()=>{});};signal.addEventListener("abort",abort,{once:true});
   try{signal.throwIfAborted();await operation(owner,signal);signal.throwIfAborted();if(owner.stopped)throw owner.stopped;}
   finally{try{await owner.stop;}finally{this.#held.delete(taskId);signal.removeEventListener("abort",abort);}}
  });this.#running.set(taskId,result);void result.finally(()=>{if(this.#running.get(taskId)===result)this.#running.delete(taskId);}).catch(()=>{});return result;
 }
 async settle(){while(this.#running.size)await Promise.allSettled([...this.#running.values()]);}
 async close(){this.#closed=true;await this.settle();}
}
