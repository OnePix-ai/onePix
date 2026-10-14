import {expect,it} from "vitest";
import {OwnedTaskCoordinator} from "../src/owned-task-coordinator.js";
import type {FsTaskStore} from "@onepix/persistence";
const taskId=`task_${"a".repeat(26)}`;
const emptyTasks={observeRunForRecovery:async()=>undefined,interruptObservedRun:async()=>{}};
it("rejects an explicit recovery check owned by another host before reading or changing its run",async()=>{
 let observed=0,dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async()=>{throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});}},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;}},tasks:{observeRunForRecovery:async()=>{observed++;return undefined;},interruptObservedRun:async()=>{throw Error("foreign mutation");}},clock:{now:()=>new Date()}});
 await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(observed).toBe(0);expect(dispatched).toBe(0);
});
it("rejects a second recovery check while this host still owns the original resume",async()=>{
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;entered.resolve();await release.promise;}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.resume(taskId);await entered.promise;await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(dispatched).toBe(1);release.resolve();await original;
});
it("does not report kernel acceptance or dispatch when another host owns the task",async()=>{
 let dispatched=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async()=>{throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});}},coordinator:{startWithAcceptance(){dispatched=true;return{accepted:Promise.resolve(),completion:Promise.resolve()};},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const result=coordinator.startWithAcceptance(taskId,{} as never);
 await expect(result.accepted).rejects.toMatchObject({code:"EXECUTION_BUSY"});await expect(result.completion).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(dispatched).toBe(false);
});
it("cannot cancel a foreign task while its own acquisition is pending",async()=>{
 let cancelled=0;let refuse!:(e:unknown)=>void;
 const pending=new Promise<never>((_,reject)=>{refuse=reject;});
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async()=>pending},coordinator:{startWithAcceptance(){throw Error("foreign dispatch");},cancel:async()=>{cancelled++;},interrupt:async()=>{},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);
 await expect(coordinator.cancel(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(cancelled).toBe(0);
 refuse(Object.assign(Error("busy"),{code:"EXECUTION_BUSY"}));await expect(original.completion).rejects.toMatchObject({code:"EXECUTION_BUSY"});
});
it("preserves explicit cancellation during an orphan's original observation",async()=>{
 const read=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let state:any={task_id:taskId,status:"running",updated_at:"original"},dispatches=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{state={...state,status:"cancelled"};},interrupt:async()=>{},resume:async()=>{dispatches++;}},tasks:{observeRunForRecovery:async()=>{const original={run:structuredClone(state)};read.resolve();await release.promise;return original as Awaited<ReturnType<FsTaskStore["observeRunForRecovery"]>>;},interruptObservedRun:async()=>{throw Error("cancelled observation must not write");}},clock:{now:()=>new Date()}});
 const result=coordinator.resume(taskId);void result.catch(()=>{});await read.promise;
 const cancelled=coordinator.cancel(taskId);release.resolve();await cancelled;await expect(result).rejects.toMatchObject({code:"TASK_CANCELLED"});
 expect(state.status).toBe("cancelled");expect(dispatches).toBe(0);
});
it("close joins accepted work without cancelling it or releasing its ownership early",async()=>{
 const release=Promise.withResolvers<void>();let cancelled=0,interrupted=0,leaseReleased=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async(_id,signal,operation)=>{try{return await operation(signal);}finally{leaseReleased=true;}}},coordinator:{startWithAcceptance(){return{accepted:Promise.resolve(),completion:release.promise};},cancel:async()=>{cancelled++;},interrupt:async()=>{interrupted++;},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);await original.accepted;
 let closed=false;const closing=coordinator.close().then(()=>{closed=true;});await Promise.resolve();
 expect(closed).toBe(false);expect(leaseReleased).toBe(false);expect(cancelled).toBe(0);expect(interrupted).toBe(0);
 release.resolve();await original.completion;await closing;expect(leaseReleased).toBe(true);
});
it("ownership loss targets interruption and joins the original worker before lease release",async()=>{
 const loss=new AbortController(),release=Promise.withResolvers<void>();let cancelled=0,interrupts=0,leaseReleased=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{loss.signal.throwIfAborted();},withTask:async(_id,_signal,operation)=>{try{return await operation(loss.signal);}finally{leaseReleased=true;}}},coordinator:{startWithAcceptance(){return{accepted:Promise.resolve(),completion:release.promise};},cancel:async()=>{cancelled++;},interrupt:async()=>{interrupts++;await release.promise;},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);void original.completion.catch(()=>{});await original.accepted;
 loss.abort(Object.assign(Error("lease lost"),{code:"EXECUTION_OWNER_EXPIRED"}));await Promise.resolve();expect(interrupts).toBe(1);expect(cancelled).toBe(0);expect(leaseReleased).toBe(false);
 release.resolve();await expect(original.completion).rejects.toMatchObject({code:"EXECUTION_OWNER_EXPIRED"});expect(leaseReleased).toBe(true);
});
it("guarded original refusal prevents any kernel resume",async()=>{
 let dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;}},tasks:{observeRunForRecovery:async()=>({run:{status:"running"}} as Awaited<ReturnType<FsTaskStore["observeRunForRecovery"]>>),interruptObservedRun:async()=>{throw Object.assign(Error("changed bytes"),{code:"STORAGE_FAILED"});}},clock:{now:()=>new Date()}});
 await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"STORAGE_FAILED"});expect(dispatched).toBe(0);
});
