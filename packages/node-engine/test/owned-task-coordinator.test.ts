import {mkdtemp,mkdir,realpath,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {afterEach,expect,it} from "vitest";
import {DefaultTaskCoordinator,type TaskStore} from "@onepix/application";
import {FsCheckpointStore,FsEventStore,FsTaskStore} from "@onepix/persistence";
import type {TaskEventRecordV1,TaskRunV1} from "@onepix/domain";
import {OwnedTaskCoordinator} from "../src/owned-task-coordinator.js";
import {NativeExecutionOwnership} from "../src/execution-ownership.js";
import {createOnePixUserDataLayoutFromRoot,onePixPathFlavorForPlatform} from "../src/internal/shared/onepix-user-data-layout.js";
const taskId=`task_${"a".repeat(26)}`;
const withTaskControl:NativeExecutionOwnership["withTaskControl"]=async(_id,signal,operation)=>operation(signal);
const emptyTasks={observeRunForRecovery:async()=>undefined,interruptObservedRun:async()=>{}};
const homes:string[]=[];
afterEach(async()=>{for(const home of homes.splice(0))await rm(home,{recursive:true,force:true});});
it.each(["authorized","declined at commit","changed bytes"] as const)("interrupts only the authenticated abandoned run (%s) without dispatch",async mode=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),"onepix-owned-orphan-"))); homes.push(directory);
 const tasks=new FsTaskStore(directory),at="2026-11-01T00:00:00.000Z",now="2026-11-02T00:00:00.000Z";
 const run:TaskRunV1={schema_version:1,task_id:taskId,pipeline_id:"creation.compose",pipeline_version:"1.0.0",provider_invocation_scope:"agent-interactive",
  status:"running",created_at:at,updated_at:at,origin:{kind:"creation",operation_id:"compose-original",task_session_id:`task_session_${"s".repeat(26)}`}};
 await tasks.saveRun(run);
 const checkpoints=new FsCheckpointStore(directory);
 await checkpoints.save({schema_version:1,task_id:taskId,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,
  request_sha256:"b".repeat(64),completed_stage:"setup_environment",next_stage:"post_production",
  context:{},external_task_refs:{},updated_at:at});
 let lease=false,checks=0;
 const unexpected=()=>{throw Error("must not dispatch or stop a worker");};
 const coordinator=new OwnedTaskCoordinator({tasks,clock:{now:()=>new Date(now)},
  ownership:{withTaskControl,verifyTask:async id=>{expect(id).toBe(taskId);expect(lease).toBe(true);},
   withTask:async(id,active,operation)=>{expect(id).toBe(taskId);lease=true;try{return await operation(active);}finally{lease=false;}}},
  coordinator:{startWithAcceptance:unexpected,cancel:unexpected,interrupt:unexpected,resume:unexpected},
 });
 const interrupt=coordinator.interruptAbandoned(taskId,async(original,active)=>{
  expect(lease).toBe(true);expect(active.aborted).toBe(false);expect(original).toEqual(run);
  // The real composition admission rereads its checkpoint even inside the
  // guarded replacement of run.json. Both stores serialize by task ID.
  const proof = await Promise.race([checkpoints.load(taskId),new Promise<never>((_,reject)=>{
   setTimeout(()=>reject(Error("recovery_checkpoint_deadlock")),1500).unref();
  })]);
  expect(proof?.next_stage).toBe("post_production");
  if(++checks===2&&mode==="changed bytes")await writeFile(join(directory,taskId,"run.json"),JSON.stringify({...run,updated_at:now}));
  return mode!=="declined at commit"||checks===1;
 },new AbortController().signal);
 if(mode==="changed bytes")await expect(interrupt).rejects.toMatchObject({code:"STORAGE_FAILED"});
 else await expect(interrupt).resolves.toBe(mode==="authorized");
 expect(checks).toBeGreaterThan(1);
 expect(await tasks.loadRun(taskId)).toEqual({...run,status:mode==="authorized"?"interrupted":"running",updated_at:mode==="declined at commit"?at:now});
});

it.each(["local","foreign"] as const)("does not inspect or interrupt a live %s owner",async mode=>{
 const active=new AbortController().signal,release=Promise.withResolvers<void>();
 const unexpected=()=>{throw Error("must not read or stop a live worker");};
 const coordinator=new OwnedTaskCoordinator({clock:{now:()=>new Date()},
  ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>{
   if(mode==="foreign")throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});return operation(signal);
  }},
  tasks:{observeRunForRecovery:unexpected,interruptObservedRun:unexpected},
  coordinator:{startWithAcceptance:()=>({accepted:Promise.resolve(),completion:release.promise}),cancel:unexpected,interrupt:unexpected,resume:unexpected},
 });
 const original=mode==="local"?coordinator.startWithAcceptance(taskId,{} as never):undefined;
 try{
  await original?.accepted;
  await expect(coordinator.interruptAbandoned(taskId,unexpected,active)).resolves.toBe(false);
 }finally{release.resolve();await original?.completion;}
});

it.each(["external","session"] as const)("commits cancellation from an independent %s caller under the running native task owner",async caller=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),"onepix-owned-cancel-")));homes.push(home);
 const onePixRoot=join(home,".onepix"),layout=createOnePixUserDataLayoutFromRoot(onePixRoot,onePixPathFlavorForPlatform(process.platform));
 await mkdir(layout.dataRoot,{recursive:true});
 const ownership=new NativeExecutionOwnership({onePixRoot,executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 const tasks=new FsTaskStore(join(layout.dataRoot,"tasks")),events=new FsEventStore(join(layout.dataRoot,"tasks"));
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>(),published:TaskEventRecordV1[]=[];
 const clock={now:()=>new Date("2026-11-03T00:00:00.000Z")};
 const guardedTasks:TaskStore={
  listInterrupted:()=>tasks.listInterrupted(),loadMetadata:id=>tasks.loadMetadata(id),loadRun:id=>tasks.loadRun(id),loadStoryboard:id=>tasks.loadStoryboard(id),
  saveMetadata:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveMetadata(id,value);},
  saveRun:async run=>{await ownership.verifyTask(run.task_id);await tasks.saveRun(run);},
  saveStoryboard:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveStoryboard(id,value);},
  saveConfigSnapshot:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveConfigSnapshot(id,value);},
  markUnfinishedInterrupted:async()=>{throw Error("global recovery must not run");},
 };
 const core=new DefaultTaskCoordinator({clock,taskStore:guardedTasks,eventJournal:{read:id=>events.read(id),append:async(id,payload)=>{await ownership.verifyTask(id);return events.append(id,payload);}},publisher:{publish:async record=>{await ownership.verifyTask(record.task_id);published.push(record);}},execution:{
  start:async()=>{entered.resolve();await finish.promise;return {status:"failed",error:{code:"WORKFLOW_FAILED",message:"Late worker failure",retryable:false}};},
  cancel:async()=>{},interrupt:async()=>{},resume:async()=>{throw Error("must not resume");},
 }});
 const coordinator=new OwnedTaskCoordinator({ownership,coordinator:core,tasks,clock});
 const original=coordinator.startWithAcceptance(taskId,{schema_version:1,pipeline_id:"asset-based",pipeline_version:"1.0.0",input:{files:["/media/clip.mov"]}});
 const completed=original.completion.catch(error=>error);
 await original.accepted;await entered.promise;
 try{
  if(caller==="session")await ownership.withSessionControl(`task_session_${"b".repeat(26)}`,new AbortController().signal,()=>coordinator.cancel(taskId));
  else await coordinator.cancel(taskId);
  expect(await tasks.loadRun(taskId)).toMatchObject({status:"cancelled",error:{code:"TASK_CANCELLED"}});
  const foreign=new NativeExecutionOwnership({onePixRoot,executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
  await expect(foreign.withTask(taskId,new AbortController().signal,async()=>{throw Error("original worker still owns its task");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 }finally{finish.resolve();await completed;await coordinator.settle();}
 expect(await completed).toMatchObject({code:"TASK_CANCELLED"});
 expect(await tasks.loadRun(taskId)).toMatchObject({status:"cancelled",error:{code:"TASK_CANCELLED"}});
 expect((await events.read(taskId)).map(record=>record.kind==="pipeline"?record.event.type:record.kind)).toEqual(["pipeline.cancelled"]);
 expect(published.map(record=>record.kind==="pipeline"?record.event.type:record.kind)).toEqual(["pipeline.cancelled"]);
});
it.each(["task","session"] as const)("rejects an obsolete %s callback without stopping a newer same-key native owner",async caller=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),"onepix-owned-stale-cancel-")));homes.push(home);
 const onePixRoot=join(home,".onepix");await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot,onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const ownership=new NativeExecutionOwnership({onePixRoot,executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 const firstFinish=Promise.withResolvers<void>(),nextFinish=Promise.withResolvers<void>(),invokeObsolete=Promise.withResolvers<void>();
 let starts=0,cancels=0,obsolete:Promise<void>|undefined;
 const registerObsolete=()=>{obsolete=invokeObsolete.promise.then(()=>coordinator.cancel(taskId));void obsolete.catch(()=>{});};
 const coordinator=new OwnedTaskCoordinator({ownership,tasks:emptyTasks,clock:{now:()=>new Date()},coordinator:{
  startWithAcceptance(){
   if(starts++===0&&caller==="task")registerObsolete();
   return {accepted:Promise.resolve(),completion:starts===1?firstFinish.promise:nextFinish.promise};
  },
  cancel:async()=>{cancels++;await ownership.verifyTask(taskId);},interrupt:async()=>{},resume:async()=>{},
 }});
 if(caller==="session")await ownership.withSession(`task_session_${"b".repeat(26)}`,new AbortController().signal,async()=>{registerObsolete();});
 const first=coordinator.startWithAcceptance(taskId,{} as never);await first.accepted;firstFinish.resolve();await first.completion;
 const next=coordinator.startWithAcceptance(taskId,{} as never),nextResult=next.completion.catch(error=>error);await next.accepted;
 try{invokeObsolete.resolve();await expect(obsolete).rejects.toThrow("execution_owner_expired");expect(cancels).toBe(0);}
 finally{nextFinish.resolve();await nextResult;await coordinator.settle();}
 expect(await nextResult).toBeUndefined();
});
it("rejects an explicit recovery check owned by another host before reading or changing its run",async()=>{
 let observed=0,dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async()=>{throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});}},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;}},tasks:{observeRunForRecovery:async()=>{observed++;return undefined;},interruptObservedRun:async()=>{throw Error("foreign mutation");}},clock:{now:()=>new Date()}});
 await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(observed).toBe(0);expect(dispatched).toBe(0);
});
it("rejects a second recovery check while this host still owns the original resume",async()=>{
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;entered.resolve();await release.promise;}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.resume(taskId);await entered.promise;await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(dispatched).toBe(1);release.resolve();await original;
});
it("does not report kernel acceptance or dispatch when another host owns the task",async()=>{
 let dispatched=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async()=>{throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});}},coordinator:{startWithAcceptance(){dispatched=true;return{accepted:Promise.resolve(),completion:Promise.resolve()};},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const result=coordinator.startWithAcceptance(taskId,{} as never);
 await expect(result.accepted).rejects.toMatchObject({code:"EXECUTION_BUSY"});await expect(result.completion).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(dispatched).toBe(false);
});
it("cannot cancel a foreign task while its own acquisition is pending",async()=>{
 let cancelled=0;let refuse!:(e:unknown)=>void;
 const pending=new Promise<never>((_,reject)=>{refuse=reject;});
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async()=>pending},coordinator:{startWithAcceptance(){throw Error("foreign dispatch");},cancel:async()=>{cancelled++;},interrupt:async()=>{},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);
 await expect(coordinator.cancel(taskId)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(cancelled).toBe(0);
 refuse(Object.assign(Error("busy"),{code:"EXECUTION_BUSY"}));await expect(original.completion).rejects.toMatchObject({code:"EXECUTION_BUSY"});
});
it("preserves explicit cancellation during an orphan's original observation",async()=>{
 const read=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let state:any={task_id:taskId,status:"running",updated_at:"original"},dispatches=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{state={...state,status:"cancelled"};},interrupt:async()=>{},resume:async()=>{dispatches++;}},tasks:{observeRunForRecovery:async()=>{const original={run:structuredClone(state)};read.resolve();await release.promise;return original as Awaited<ReturnType<FsTaskStore["observeRunForRecovery"]>>;},interruptObservedRun:async()=>{throw Error("cancelled observation must not write");}},clock:{now:()=>new Date()}});
 const result=coordinator.resume(taskId);void result.catch(()=>{});await read.promise;
 const cancelled=coordinator.cancel(taskId);release.resolve();await cancelled;await expect(result).rejects.toMatchObject({code:"TASK_CANCELLED"});
 expect(state.status).toBe("cancelled");expect(dispatches).toBe(0);
});
it("joins the guarded recovery transition before one cancellation terminal despite repeated requests",async()=>{
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let state="running",cancels=0,dispatches=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{cancels++;state="cancelled";},interrupt:async()=>{},resume:async()=>{dispatches++;}},tasks:{
  observeRunForRecovery:async()=>({run:{status:"running"}} as Awaited<ReturnType<FsTaskStore["observeRunForRecovery"]>>),
  interruptObservedRun:async(_observation,_timestamp,admit,assertActive)=>{entered.resolve();await release.promise;await admit();assertActive();state="interrupted";},
 },clock:{now:()=>new Date()}});
 const original=coordinator.resume(taskId);void original.catch(()=>{});await entered.promise;
 const first=coordinator.cancel(taskId),second=coordinator.cancel(taskId);await Promise.resolve();
 expect(cancels).toBe(0);expect(state).toBe("running");
 release.resolve();await Promise.all([first,second]);await expect(original).rejects.toMatchObject({code:"TASK_CANCELLED"});
 expect(cancels).toBe(1);expect(state).toBe("cancelled");expect(dispatches).toBe(0);
});
it("close joins accepted work without cancelling it or releasing its ownership early",async()=>{
 const release=Promise.withResolvers<void>();let cancelled=0,interrupted=0,leaseReleased=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>{try{return await operation(signal);}finally{leaseReleased=true;}}},coordinator:{startWithAcceptance(){return{accepted:Promise.resolve(),completion:release.promise};},cancel:async()=>{cancelled++;},interrupt:async()=>{interrupted++;},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);await original.accepted;
 let closed=false;const closing=coordinator.close().then(()=>{closed=true;});await Promise.resolve();
 expect(closed).toBe(false);expect(leaseReleased).toBe(false);expect(cancelled).toBe(0);expect(interrupted).toBe(0);
 release.resolve();await original.completion;await closing;expect(leaseReleased).toBe(true);
});
it("ownership loss targets interruption and joins the original worker before lease release",async()=>{
 const loss=new AbortController(),release=Promise.withResolvers<void>();let cancelled=0,interrupts=0,leaseReleased=false;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{loss.signal.throwIfAborted();},withTask:async(_id,_signal,operation)=>{try{return await operation(loss.signal);}finally{leaseReleased=true;}}},coordinator:{startWithAcceptance(){return{accepted:Promise.resolve(),completion:release.promise};},cancel:async()=>{cancelled++;},interrupt:async()=>{interrupts++;await release.promise;},resume:async()=>{}},tasks:emptyTasks,clock:{now:()=>new Date()}});
 const original=coordinator.startWithAcceptance(taskId,{} as never);void original.completion.catch(()=>{});await original.accepted;
 loss.abort(Object.assign(Error("lease lost"),{code:"EXECUTION_OWNER_EXPIRED"}));await Promise.resolve();expect(interrupts).toBe(1);expect(cancelled).toBe(0);expect(leaseReleased).toBe(false);
 release.resolve();await expect(original.completion).rejects.toMatchObject({code:"EXECUTION_OWNER_EXPIRED"});expect(leaseReleased).toBe(true);
});
it("guarded original refusal prevents any kernel resume",async()=>{
 let dispatched=0;
 const coordinator=new OwnedTaskCoordinator({ownership:{withTaskControl,verifyTask:async()=>{},withTask:async(_id,signal,operation)=>operation(signal)},coordinator:{startWithAcceptance(){throw Error("unexpected");},cancel:async()=>{},interrupt:async()=>{},resume:async()=>{dispatched++;}},tasks:{observeRunForRecovery:async()=>({run:{status:"running"}} as Awaited<ReturnType<FsTaskStore["observeRunForRecovery"]>>),interruptObservedRun:async()=>{throw Object.assign(Error("changed bytes"),{code:"STORAGE_FAILED"});}},clock:{now:()=>new Date()}});
 await expect(coordinator.resume(taskId)).rejects.toMatchObject({code:"STORAGE_FAILED"});expect(dispatched).toBe(0);
});
